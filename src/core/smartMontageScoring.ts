/**
 * Smart Montage AI scoring, candidate window selection, narrative arc builder,
 * card template matcher, and restrained key-moment SFX accent selector.
 * Pure TypeScript module (Node-testable, zero DOM dependencies).
 */

import type { AspectRatioMode, MediaClip } from '../types/project.ts';
import {
  TITLE_CARD_TEMPLATES,
  type TitleCardTemplatePreset
} from './overlayTemplates.ts';
import { SFX_LIBRARY, type SfxPreset } from './sfxLibrary.ts';
import {
  computeSpeechOverlapRatio,
  type TimeRangeSec
} from './silenceDetector.ts';

export const MAX_LOCAL_SMART_MONTAGE_CLIPS = 12;

export type SmartMontageReasonTag =
  | 'Hook'
  | 'Ulubione'
  | 'Pod beat'
  | 'Bez ciszy'
  | 'Ostry kadr'
  | 'Finał'
  | 'Gemini'
  | 'Narracja';

export interface SmartMontageWindowSample {
  timeSec: number;
  exposure: number; // 0..1
  contrast: number; // 0..1
  sharpness: number; // 0..1
  score: number; // 0..1 combined visual score
}

export interface ClipCandidateWindow {
  startSec: number;
  endSec: number;
  score: number;
  tags: SmartMontageReasonTag[];
  speechRatio: number;
  sharpnessScore: number;
}

export interface ScoreWindowsInput {
  clip: Pick<MediaClip, 'id' | 'type' | 'duration' | 'aspectRatio' | 'orientation' | 'hasAudio' | 'isFavorite'>;
  targetDurationSec: number;
  targetAspectRatio: AspectRatioMode;
  bestVisualTimeSec?: number;
  visualScore?: number;
  windowSamples?: readonly SmartMontageWindowSample[];
  speechSegments?: readonly TimeRangeSec[];
  trimSilence?: boolean;
  boostFavorites?: boolean;
  rangeStart?: number;
  rangeEnd?: number;
}

export interface PlannedSfxAccent {
  role: 'hook' | 'climax' | 'finale';
  sfxPreset: SfxPreset;
  timelineStartSec: number;
  volume: number;
}

/** Deterministic PRNG (Mulberry32) so seed always yields reproducible montage variants. */
export function createSeededRng(seed: number): () => number {
  let state = (Math.floor(seed) || 1) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function round3(val: number): number {
  return Math.round(val * 1000) / 1000;
}

function clamp01(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(0, Math.min(1, val));
}

function rangesOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number, minOverlapSec = 0.2): boolean {
  const overlap = Math.min(aEnd, bEnd) - Math.max(aStart, bStart);
  return overlap > minOverlapSec;
}

/**
 * Computes safe usable margins inside a video clip, avoiding shaky/dark start/stop edges.
 */
export function getSafeEdgeTrimSec(clipDurationSec: number, type: 'video' | 'image'): number {
  if (type === 'image' || !Number.isFinite(clipDurationSec)) return 0;
  if (clipDurationSec <= 2.2) return 0;
  // Trim typical 0.35s–0.45s camera start/stop shake, capped at 8% of clip duration
  return round3(Math.min(0.45, clipDurationSec * 0.08));
}

function aspectMatchScore(
  clipAspect: AspectRatioMode | undefined,
  clipOrientation: MediaClip['orientation'],
  targetAspect: AspectRatioMode
): number {
  if (clipAspect && clipAspect === targetAspect) return 1.0;
  const targetPortrait = targetAspect === '9:16';
  const targetLandscape = targetAspect === '16:9' || targetAspect === '4:3';
  if (targetPortrait && clipOrientation === 'portrait') return 0.92;
  if (targetLandscape && clipOrientation === 'landscape') return 0.92;
  if (clipOrientation === 'square') return 0.72;
  return 0.45;
}

/**
 * Divides a clip into scored candidate time windows using exposure, contrast, sharpness,
 * favorite flag, aspect-ratio match, and silence avoidance (for speech clips).
 */
export function scoreClipCandidateWindows(input: ScoreWindowsInput): ClipCandidateWindow[] {
  const { clip, targetAspectRatio } = input;
  const maxDur = Math.max(0.5, clip.duration || 0.5);

  if (clip.type === 'image') {
    const dur = round3(Math.min(60, Math.max(0.8, input.targetDurationSec)));
    const tags: SmartMontageReasonTag[] = [];
    if (clip.isFavorite && input.boostFavorites !== false) tags.push('Ulubione');
    if ((input.visualScore ?? 0) >= 0.72) tags.push('Ostry kadr');
    return [
      {
        startSec: 0,
        endSec: dur,
        score: clamp01(
          (input.visualScore ?? 0.6) * 0.65 +
            aspectMatchScore(clip.aspectRatio, clip.orientation, targetAspectRatio) * 0.2 +
            (clip.isFavorite && input.boostFavorites !== false ? 0.15 : 0)
        ),
        tags,
        speechRatio: 1,
        sharpnessScore: clamp01(input.visualScore ?? 0.6)
      }
    ];
  }

  const edgeTrim = getSafeEdgeTrimSec(maxDur, 'video');
  const rawRangeStart = Number.isFinite(input.rangeStart) ? Math.max(0, input.rangeStart!) : 0;
  const rawRangeEnd = Number.isFinite(input.rangeEnd)
    ? Math.min(maxDur, Math.max(rawRangeStart + 0.5, input.rangeEnd!))
    : maxDur;

  const usableStart =
    rawRangeEnd - rawRangeStart > input.targetDurationSec + edgeTrim * 2
      ? rawRangeStart + edgeTrim
      : rawRangeStart;
  const usableEnd =
    rawRangeEnd - rawRangeStart > input.targetDurationSec + edgeTrim * 2
      ? rawRangeEnd - edgeTrim
      : rawRangeEnd;
  const usableSpan = Math.max(0.5, usableEnd - usableStart);
  const cutLen = Math.min(usableSpan, Math.max(0.8, input.targetDurationSec));

  const maxStart = Math.max(usableStart, usableEnd - cutLen);
  const stepSec = Math.max(0.6, Math.min(cutLen * 0.65, usableSpan / 6));
  const candidateStarts: number[] = [];

  for (let s = usableStart; s <= maxStart + 0.01; s += stepSec) {
    candidateStarts.push(round3(Math.min(maxStart, s)));
    if (candidateStarts.length >= 16) break;
  }
  if (candidateStarts.length === 0) {
    candidateStarts.push(round3(usableStart));
  }

  // Always inject a window centered around the strongest analyzed visual frame
  if (Number.isFinite(input.bestVisualTimeSec)) {
    const centered = Math.max(
      usableStart,
      Math.min(maxStart, input.bestVisualTimeSec! - cutLen / 2)
    );
    const rounded = round3(centered);
    if (!candidateStarts.some((s) => Math.abs(s - rounded) < 0.25)) {
      candidateStarts.push(rounded);
    }
  }

  const aspectScore = aspectMatchScore(clip.aspectRatio, clip.orientation, targetAspectRatio);
  const favBonus = clip.isFavorite && input.boostFavorites !== false ? 0.14 : 0;
  const hasSpeechMap = Boolean(clip.hasAudio && input.speechSegments && input.speechSegments.length > 0 && input.trimSilence !== false);
  const samples = input.windowSamples || [];

  const windows: ClipCandidateWindow[] = candidateStarts.map((startSec) => {
    const endSec = round3(Math.min(usableEnd, startSec + cutLen));
    const center = (startSec + endSec) / 2;

    // Visual quality from sampled frames inside or nearest to this window
    let visualScore = clamp01(input.visualScore ?? 0.52);
    let sharpnessScore = visualScore;
    if (samples.length > 0) {
      const inWindow = samples.filter((s) => s.timeSec >= startSec - 0.35 && s.timeSec <= endSec + 0.35);
      const chosen = inWindow.length > 0 ? inWindow : [samples.reduce((best, s) => (Math.abs(s.timeSec - center) < Math.abs(best.timeSec - center) ? s : best))];
      const avgExposure = chosen.reduce((a, b) => a + b.exposure, 0) / chosen.length;
      const avgContrast = chosen.reduce((a, b) => a + b.contrast, 0) / chosen.length;
      const avgSharp = chosen.reduce((a, b) => a + b.sharpness, 0) / chosen.length;
      sharpnessScore = avgSharp;
      visualScore = clamp01(avgExposure * 0.3 + avgContrast * 0.28 + avgSharp * 0.42);
    } else if (Number.isFinite(input.bestVisualTimeSec)) {
      // Favor windows close to the strongest sampled frame
      const distRatio = Math.min(1, Math.abs(center - input.bestVisualTimeSec!) / Math.max(1, maxDur * 0.5));
      const proximity = 1 - distRatio;
      visualScore = clamp01(visualScore * (0.68 + 0.32 * proximity));
      sharpnessScore = visualScore;
    }

    // Penalize windows touching extreme start/stop edges if clip is long enough
    const edgePenalty =
      maxDur > 3.0 && (startSec < 0.25 || endSec > maxDur - 0.25) ? 0.14 : 0;

    // Silence avoidance for speech clips
    const speechRatio = hasSpeechMap
      ? computeSpeechOverlapRatio(startSec, endSec, input.speechSegments)
      : 1;
    const silenceScore = hasSpeechMap ? speechRatio : 0.85;

    const total = clamp01(
      visualScore * 0.46 +
        silenceScore * 0.22 +
        aspectScore * 0.14 +
        favBonus -
        edgePenalty
    );

    const tags: SmartMontageReasonTag[] = [];
    if (clip.isFavorite && input.boostFavorites !== false) tags.push('Ulubione');
    if (hasSpeechMap && speechRatio >= 0.72) tags.push('Bez ciszy');
    if (sharpnessScore >= 0.68) tags.push('Ostry kadr');

    return {
      startSec,
      endSec,
      score: round3(total),
      tags,
      speechRatio: round3(speechRatio),
      sharpnessScore: round3(sharpnessScore)
    };
  });

  windows.sort((a, b) => b.score - a.score || a.startSec - b.startSec);
  return windows;
}

/**
 * Picks the next highest-scored non-overlapping window inside a clip for Storyboard "Inny moment".
 * Falls back cleanly to a shifted window if the clip is too short for strictly disjoint ranges.
 */
export function pickNextBestNonOverlappingWindow(
  windows: readonly ClipCandidateWindow[],
  excludedRanges: readonly TimeRangeSec[],
  currentStartSec: number,
  clipDurationSec: number,
  cutLenSec: number
): ClipCandidateWindow | null {
  if (!windows.length) return null;

  // Prefer strictly non-overlapping top-scored candidate
  const disjoint = windows.find(
    (w) =>
      Math.abs(w.startSec - currentStartSec) > 0.2 &&
      excludedRanges.every((ex) => !rangesOverlap(w.startSec, w.endSec, ex.start, ex.end, 0.25))
  );
  if (disjoint) return disjoint;

  // Next fallback: any candidate shifted meaningfully away from currentStartSec
  const shifted = windows.find((w) => Math.abs(w.startSec - currentStartSec) >= Math.max(0.6, cutLenSec * 0.4));
  if (shifted) return shifted;

  // Last resort for very short clips: wrap safely while respecting clip edges
  const maxStart = Math.max(0, clipDurationSec - cutLenSec);
  if (maxStart <= 0.15) return windows[0];
  const nextStart =
    currentStartSec + Math.max(0.6, cutLenSec * 0.6) <= maxStart
      ? currentStartSec + Math.max(0.6, cutLenSec * 0.6)
      : 0;
  return {
    ...windows[0],
    startSec: round3(nextStart),
    endSec: round3(Math.min(clipDurationSec, nextStart + cutLenSec))
  };
}

/**
 * Arranges clips into a Hook -> Middle -> Finale narrative arc with seeded variety,
 * preventing identical consecutive clips whenever at least 2 distinct clips exist.
 */
export function arrangeNarrativeSequence(
  clips: readonly MediaClip[],
  clipScores: Record<string, number>,
  options: { boostFavorites: boolean; seed?: number }
): MediaClip[] {
  if (clips.length <= 1) return [...clips];

  const rng = createSeededRng(options.seed ?? 1);
  const rank = (c: MediaClip): number => {
    const base = clipScores[c.id] ?? 0.5;
    const fav = options.boostFavorites && c.isFavorite ? 0.2 : 0;
    // Small seeded tie-breaker keeps top quality while creating meaningful variants
    const jitter = (options.seed && options.seed !== 1) ? (rng() - 0.5) * 0.14 : 0;
    return base + fav + jitter;
  };

  const sorted = [...clips].sort((a, b) => rank(b) - rank(a) || a.name.localeCompare(b.name));
  const hook = sorted[0];
  const finale = sorted.length >= 2 ? sorted[1] : undefined;
  const middle = sorted.slice(finale ? 2 : 1);

  // Shuffle middle subtly using the seed so "Inny wariant" refreshes narrative rhythm
  if (options.seed && options.seed !== 1 && middle.length > 1) {
    for (let i = middle.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = middle[i];
      middle[i] = middle[j];
      middle[j] = tmp;
    }
  }

  const ordered = finale ? [hook, ...middle, finale] : [hook, ...middle];

  // Guarantee no two adjacent clips share the same ID when possible
  for (let i = 1; i < ordered.length; i++) {
    if (ordered[i].id === ordered[i - 1].id) {
      const swapIdx = ordered.findIndex((c, idx) => idx > i && c.id !== ordered[i - 1].id);
      if (swapIdx !== -1) {
        const tmp = ordered[i];
        ordered[i] = ordered[swapIdx];
        ordered[swapIdx] = tmp;
      }
    }
  }

  return ordered;
}

/**
 * Picks a matching intro/outro template preset from existing overlayTemplates.ts.
 */
export function pickCardTemplateForPacing(
  pacing: 'dynamic' | 'balanced' | 'calm' | 'vlog',
  aspectRatio: AspectRatioMode
): TitleCardTemplatePreset {
  if (aspectRatio === '9:16' && pacing === 'dynamic') {
    return TITLE_CARD_TEMPLATES.find((t) => t.id === 'tpl_card_tiktok_hook') || TITLE_CARD_TEMPLATES[0];
  }
  if (aspectRatio === '9:16') {
    return TITLE_CARD_TEMPLATES.find((t) => t.id === 'tpl_card_glass_badge') || TITLE_CARD_TEMPLATES[0];
  }
  if (pacing === 'vlog') {
    return TITLE_CARD_TEMPLATES.find((t) => t.id === 'tpl_card_split_accent') || TITLE_CARD_TEMPLATES[0];
  }
  if (pacing === 'dynamic') {
    return TITLE_CARD_TEMPLATES.find((t) => t.id === 'tpl_card_neon_burst') || TITLE_CARD_TEMPLATES[0];
  }
  return TITLE_CARD_TEMPLATES.find((t) => t.id === 'tpl_card_cinema_bar') || TITLE_CARD_TEMPLATES[0];
}

/**
 * Restrained SFX accent selector — places accents ONLY on key narrative moments:
 * Hook (start), climax (~70-75% mark), and finale (outro). Never spams every cut.
 */
export function pickKeyMomentSfxAccents(
  clipTimelineStarts: readonly number[],
  totalDurationSec: number,
  pacing: 'dynamic' | 'balanced' | 'calm' | 'vlog'
): PlannedSfxAccent[] {
  if (!clipTimelineStarts.length || totalDurationSec < 2) return [];
  const findSfx = (id: string): SfxPreset =>
    SFX_LIBRARY.find((s) => s.id === id) || SFX_LIBRARY[0];

  const accents: PlannedSfxAccent[] = [];

  // 1. Hook opening accent
  accents.push({
    role: 'hook',
    sfxPreset: findSfx(pacing === 'dynamic' ? 'sfx_cinematic_boom' : 'sfx_whoosh_soft'),
    timelineStartSec: 0,
    volume: pacing === 'calm' ? 0.42 : 0.62
  });

  // 2. Climax accent (only when there are >= 4 clips so short edits stay clean)
  if (clipTimelineStarts.length >= 4) {
    const climaxIdx = Math.max(1, Math.min(clipTimelineStarts.length - 2, Math.floor(clipTimelineStarts.length * 0.7)));
    accents.push({
      role: 'climax',
      sfxPreset: findSfx(pacing === 'dynamic' ? 'sfx_swoosh_fast' : 'sfx_riser'),
      timelineStartSec: round3(Math.max(0.5, clipTimelineStarts[climaxIdx] - (pacing === 'dynamic' ? 0.1 : 1.0))),
      volume: pacing === 'calm' ? 0.35 : 0.52
    });
  }

  // 3. Finale accent near the final cut
  if (clipTimelineStarts.length >= 2 && totalDurationSec >= 5) {
    const lastStart = clipTimelineStarts[clipTimelineStarts.length - 1];
    accents.push({
      role: 'finale',
      sfxPreset: findSfx('sfx_chime'),
      timelineStartSec: round3(Math.max(0.5, lastStart)),
      volume: 0.4
    });
  }

  return accents;
}

/**
 * Formats the Polish short tag label for Storyboard cards.
 */
export function buildPrimaryReasonTag(
  tags: readonly SmartMontageReasonTag[] | undefined,
  index: number,
  total: number
): SmartMontageReasonTag {
  if (index === 0) return 'Hook';
  if (tags && tags.includes('Gemini')) return 'Gemini';
  if (tags && tags.includes('Ulubione')) return 'Ulubione';
  if (tags && tags.includes('Pod beat')) return 'Pod beat';
  if (tags && tags.includes('Bez ciszy')) return 'Bez ciszy';
  if (tags && tags.includes('Ostry kadr')) return 'Ostry kadr';
  if (index === total - 1 && total >= 2) return 'Finał';
  return 'Narracja';
}
