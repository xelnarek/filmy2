import type {
  AspectRatioMode,
  ColorAdjustments,
  ColorGradePreset,
  FitMode,
  KenBurnsPreset,
  LetterboxMode,
  MediaClip,
  ProjectState,
  SubtitleStyle,
  TextLayer,
  TimelineItem,
  TitleEntranceStyle,
  TransitionType
} from '../types/project';
import {
  COLOR_GRADE_PRESETS,
  getSubtitleStylePalette,
  resequenceTimelineItems,
  roundTime
} from './timelineEngine.ts';
import {
  arrangeNarrativeSequence,
  buildPrimaryReasonTag,
  pickCardTemplateForPacing,
  pickKeyMomentSfxAccents,
  scoreClipCandidateWindows,
  type SmartMontageReasonTag,
  type SmartMontageWindowSample
} from './smartMontageScoring.ts';
import {
  pickPreferredAudioFadeSec,
  type TimeRangeSec
} from './silenceDetector.ts';
import {
  snapCutToStrongBeat,
  type BeatMarker
} from './beatMarkers.ts';
import { TITLE_CARD_TEMPLATES } from './overlayTemplates.ts';
import { createSfxAudioTrackItem } from './sfxLibrary.ts';

export type SmartMontagePacing = 'dynamic' | 'balanced' | 'calm' | 'vlog';

export interface SmartMontageFrame {
  label: string;
  mimeType: string;
  dataBase64: string;
}

export interface SmartMontageClipVisualInsight {
  /** Heuristic visual quality score from 0 to 1 (exposure, contrast, detail and color balance). */
  score: number;
  /** Timestamp of the strongest sampled video frame, in source seconds. */
  bestTimeSec: number;
  frameCount: number;
  /** Per-frame metrics for scored time-window selection. */
  samples?: SmartMontageWindowSample[];
}

export async function analyzeSmartMontageFrames(
  frames: SmartMontageFrame[]
): Promise<SmartMontageClipVisualInsight | null> {
  if (!Array.isArray(frames) || frames.length === 0 || typeof document === 'undefined') return null;

  const scoreFrame = (frame: SmartMontageFrame): Promise<SmartMontageWindowSample | null> =>
    new Promise((resolve) => {
      const image = new Image();
      const timeout = window.setTimeout(() => resolve(null), 2200);
      image.onload = () => {
        window.clearTimeout(timeout);
        try {
          const width = 64;
          const height = Math.max(32, Math.round(width * (image.naturalHeight / Math.max(1, image.naturalWidth))));
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const context = canvas.getContext('2d', { willReadFrequently: true });
          if (!context) {
            resolve(null);
            return;
          }
          context.drawImage(image, 0, 0, width, height);
          const pixels = context.getImageData(0, 0, width, height).data;
          let totalLuma = 0;
          let totalLumaSquared = 0;
          let totalSaturation = 0;
          let totalEdges = 0;
          let samples = 0;
          const lumaAt = (x: number, y: number): number => {
            const index = (y * width + x) * 4;
            const red = pixels[index] / 255;
            const green = pixels[index + 1] / 255;
            const blue = pixels[index + 2] / 255;
            const high = Math.max(red, green, blue);
            const low = Math.min(red, green, blue);
            totalSaturation += high <= 0.001 ? 0 : (high - low) / high;
            const luma = red * 0.2126 + green * 0.7152 + blue * 0.0722;
            totalLuma += luma;
            totalLumaSquared += luma * luma;
            samples++;
            return luma;
          };

          const grid: number[][] = [];
          for (let y = 0; y < height; y++) {
            const row: number[] = [];
            for (let x = 0; x < width; x++) row.push(lumaAt(x, y));
            grid.push(row);
          }
          for (let y = 0; y < height - 1; y++) {
            for (let x = 0; x < width - 1; x++) {
              totalEdges += Math.abs(grid[y][x] - grid[y][x + 1]) + Math.abs(grid[y][x] - grid[y + 1][x]);
            }
          }

          if (samples === 0) {
            resolve(null);
            return;
          }
          const mean = totalLuma / samples;
          const variance = Math.max(0, totalLumaSquared / samples - mean * mean);
          const deviation = Math.sqrt(variance);
          const edgeMean = totalEdges / Math.max(1, (width - 1) * (height - 1) * 2);
          const saturationMean = totalSaturation / samples;
          const exposureScore = Math.max(0, 1 - Math.abs(mean - 0.48) / 0.48);
          const contrastScore = Math.min(1, deviation / 0.22);
          const detailScore = Math.min(1, edgeMean / 0.12);
          const colorScore = Math.max(0, 1 - Math.abs(saturationMean - 0.38) / 0.62);
          const score = clamp(
            exposureScore * 0.3 + contrastScore * 0.24 + detailScore * 0.36 + colorScore * 0.1,
            0,
            1,
            0.5
          );
          const timeMatch = frame.label.match(/^(\d+(?:\.\d+)?)s$/i);
          resolve({
            timeSec: timeMatch ? Number(timeMatch[1]) : 0,
            exposure: Math.round(exposureScore * 1000) / 1000,
            contrast: Math.round(contrastScore * 1000) / 1000,
            sharpness: Math.round(detailScore * 1000) / 1000,
            score: Math.round(score * 1000) / 1000
          });
        } catch {
          resolve(null);
        }
      };
      image.onerror = () => {
        window.clearTimeout(timeout);
        resolve(null);
      };
      image.src = `data:${frame.mimeType || 'image/jpeg'};base64,${frame.dataBase64}`;
    });

  const scored = (await Promise.all(frames.map(scoreFrame))).filter(
    (item): item is SmartMontageWindowSample => item !== null
  );
  if (scored.length === 0) return null;
  const best = scored.reduce((winner, item) => item.score > winner.score ? item : winner);
  return {
    score: Math.round(best.score * 1000) / 1000,
    bestTimeSec: Math.max(0, best.timeSec),
    frameCount: scored.length,
    samples: scored
  };
}

export interface SmartMontageClipInput {
  id: string;
  name: string;
  type: 'video' | 'image';
  duration: number;
  width: number;
  height: number;
  orientation: 'landscape' | 'portrait' | 'square';
  aspectRatio?: AspectRatioMode;
  hasAudio: boolean;
  isFavorite?: boolean;
  frames?: SmartMontageFrame[];
}

export interface SmartMontageCurrentTimelineItem {
  id: string;
  clipId: string;
  name: string;
  timelineStart: number;
  duration: number;
  sourceStart: number;
  sourceEnd: number;
  speed: number;
  volume: number;
  muted: boolean;
  scale: number;
  rotation: 0 | 90 | 180 | 270;
  fitMode: FitMode;
  transitionIn: TransitionType;
  transitionOut: TransitionType;
}

export type OverlayPosition = 'top' | 'center' | 'bottom';

export interface SmartMontageClipPlan {
  clipId: string;
  sourceStart: number;
  sourceEnd: number;
  speed: number;
  volume?: number;
  scale?: number;
  rotation?: 0 | 90 | 180 | 270;
  fitMode?: FitMode;
  transitionIn: TransitionType;
  transitionOut?: TransitionType;
  transitionDuration: number;
  kenBurns: KenBurnsPreset;
  muted?: boolean;
  colorAdjustments?: Partial<ColorAdjustments>;
  overlayText?: string;
  overlayPosition?: OverlayPosition;
  overlayStyle?: SubtitleStyle;
  overlayColor?: string;
  reason?: string;
  reasonTag?: SmartMontageReasonTag;
  skipped?: boolean;
  audioFadeSec?: number;
}

export interface SmartMontageCardPlan {
  enabled: boolean;
  text: string;
  subtitle?: string;
  duration: number;
  animation: TitleEntranceStyle;
  templateId?: string;
}

export interface SmartMontagePlan {
  summary: string;
  aspectRatio: AspectRatioMode;
  fitMode: FitMode;
  letterbox: LetterboxMode;
  colorPreset: ColorGradePreset;
  colorAdjustments?: Partial<ColorAdjustments>;
  subtitleStyle: SubtitleStyle;
  targetFps?: 24 | 30 | 60;
  watermarkText?: string;
  audioDucking?: boolean;
  muteOriginalAudio?: boolean;
  seed?: number;
  includeSfxAccents?: boolean;
  cardTemplateId?: string;
  introCard: SmartMontageCardPlan;
  outroCard: SmartMontageCardPlan;
  clips: SmartMontageClipPlan[];
}

export interface SmartMontageApplyToggles {
  applyOrderAndCuts: boolean;
  applyTransitions: boolean;
  applyCards: boolean;
  applyColorAndFormat: boolean;
}

export interface SanitizeSmartMontageOptions {
  targetDurationSec?: number;
  forcedIntroText?: string;
  forcedOutroText?: string;
  includeCards?: boolean;
  includeTransitions?: boolean;
  includeColor?: boolean;
  musicBpm?: number;
  includeSfxAccents?: boolean;
  cardTemplateId?: string;
  seed?: number;
}

const VALID_ASPECTS = new Set<AspectRatioMode>(['16:9', '9:16', '1:1', '4:3']);
const VALID_FITS = new Set<FitMode>(['fit', 'fill', 'blur']);
const VALID_LETTERBOX = new Set<LetterboxMode>(['none', '1.85:1', '2.39:1']);
const VALID_TRANSITIONS = new Set<TransitionType>([
  'cut',
  'fade',
  'dissolve',
  'dip_black',
  'dip_white',
  'light_leak'
]);
const VALID_KEN_BURNS = new Set<KenBurnsPreset>(['none', 'zoom_in', 'zoom_out', 'pan_left', 'pan_right']);
const VALID_COLOR_PRESETS = new Set<ColorGradePreset>([
  'none',
  'cinematic_warm',
  'teal_orange',
  'beauty_glow',
  'nordic_frost',
  'vintage_35mm',
  'moody_noir',
  'vibrant_pop'
]);
const VALID_SUB_STYLES = new Set<SubtitleStyle>([
  'standard',
  'cinematic',
  'karaoke',
  'minimal',
  'tiktok_bounce',
  'reel_glow',
  'youtube_block'
]);
const VALID_CARD_ANIM = new Set<TitleEntranceStyle>([
  'none',
  'fade_in',
  'slide_up',
  'typewriter',
  'pop_scale',
  'zoom_fade'
]);
const VALID_ROTATIONS = new Set<0 | 90 | 180 | 270>([0, 90, 180, 270]);
const VALID_OVERLAY_POS = new Set<OverlayPosition>(['top', 'center', 'bottom']);

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

function asCleanText(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function parseColorAdjustments(raw: unknown): Partial<ColorAdjustments> | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const adj = raw as Record<string, unknown>;
  const out: Partial<ColorAdjustments> = {};
  if (adj.brightness !== undefined) out.brightness = Math.round(clamp(adj.brightness, 50, 150, 100));
  if (adj.contrast !== undefined) out.contrast = Math.round(clamp(adj.contrast, 50, 160, 100));
  if (adj.saturation !== undefined) out.saturation = Math.round(clamp(adj.saturation, 0, 200, 100));
  if (adj.warmth !== undefined) out.warmth = Math.round(clamp(adj.warmth, -50, 50, 0));
  if (adj.vignette !== undefined) out.vignette = Math.round(clamp(adj.vignette, 0, 100, 0));
  if (adj.glow !== undefined) out.glow = Math.round(clamp(adj.glow, 0, 100, 0));
  return Object.keys(out).length > 0 ? out : undefined;
}

function parseHexColor(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return /^#[0-9a-fA-F]{3,8}$/.test(trimmed) ? trimmed : undefined;
}

/**
 * Validates, clamps, and refines an untrusted AI montage plan JSON payload against real clips.
 * Guarantees safe durations, valid transitions, existing clip IDs, target duration pacing, and explicit cards.
 */
export function sanitizeSmartMontagePlan(
  raw: unknown,
  clips: Array<Pick<MediaClip, 'id' | 'type' | 'duration'>>,
  fallbackAspect: AspectRatioMode = '16:9',
  options: SanitizeSmartMontageOptions = {}
): SmartMontagePlan {
  const clipById = new Map(clips.map((c) => [c.id, c]));
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};

  const aspectRatio: AspectRatioMode = VALID_ASPECTS.has(src.aspectRatio as AspectRatioMode)
    ? (src.aspectRatio as AspectRatioMode)
    : fallbackAspect;
  const fitMode: FitMode = VALID_FITS.has(src.fitMode as FitMode)
    ? (src.fitMode as FitMode)
    : aspectRatio === '9:16'
      ? 'fill'
      : 'fit';
  const letterbox: LetterboxMode =
    options.includeColor === false
      ? 'none'
      : VALID_LETTERBOX.has(src.letterbox as LetterboxMode)
        ? (src.letterbox as LetterboxMode)
        : 'none';
  const colorPreset: ColorGradePreset =
    options.includeColor === false
      ? 'none'
      : VALID_COLOR_PRESETS.has(src.colorPreset as ColorGradePreset)
        ? (src.colorPreset as ColorGradePreset)
        : 'none';
  const subtitleStyle: SubtitleStyle = VALID_SUB_STYLES.has(src.subtitleStyle as SubtitleStyle)
    ? (src.subtitleStyle as SubtitleStyle)
    : 'cinematic';

  const colorAdjustments =
    options.includeColor === false ? undefined : parseColorAdjustments(src.colorAdjustments);

  const rawFps = Number(src.targetFps);
  const targetFps: 24 | 30 | 60 | undefined =
    rawFps === 24 || rawFps === 30 || rawFps === 60 ? rawFps : undefined;
  const watermarkText =
    typeof src.watermarkText === 'string' ? asCleanText(src.watermarkText, 60) : undefined;
  const audioDucking = typeof src.audioDucking === 'boolean' ? src.audioDucking : undefined;

  const parseCard = (
    rawCard: unknown,
    defaultAnim: TitleEntranceStyle,
    forcedText?: string
  ): SmartMontageCardPlan => {
    if (options.includeCards === false) {
      return { enabled: false, text: '', duration: 2.4, animation: defaultAnim };
    }
    const obj = rawCard && typeof rawCard === 'object' ? (rawCard as Record<string, unknown>) : {};
    const aiText = asCleanText(obj.text, 120);
    const explicitText = asCleanText(forcedText, 120);
    const text = explicitText || aiText;
    const subtitle = asCleanText(obj.subtitle, 140);
    const enabled = (Boolean(obj.enabled) || explicitText.length > 0) && text.length > 0;
    return {
      enabled,
      text,
      subtitle: subtitle || undefined,
      duration: roundTime(clamp(obj.duration, 0.8, 15, 2.5)),
      animation: VALID_CARD_ANIM.has(obj.animation as TitleEntranceStyle)
        ? (obj.animation as TitleEntranceStyle)
        : defaultAnim
    };
  };

  const muteOriginalAudio = Boolean(src.muteOriginalAudio);

  const rawClips = Array.isArray(src.clips) ? src.clips : [];
  const plannedClips: SmartMontageClipPlan[] = [];
  for (const entry of rawClips) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    const clipId = typeof item.clipId === 'string' ? item.clipId : '';
    const clip = clipById.get(clipId);
    if (!clip) continue;

    const maxDur = clip.type === 'image' ? 60 : Math.max(0.5, clip.duration || 3);
    const speed = clip.type === 'image' ? 1 : roundTime(clamp(item.speed, 0.25, 4.0, 1));
    let sourceStart =
      clip.type === 'image' ? 0 : roundTime(clamp(item.sourceStart, 0, Math.max(0, maxDur - 0.5), 0));
    const defaultEnd = clip.type === 'image' ? Math.min(4, maxDur) : Math.min(maxDur, sourceStart + 6);
    let sourceEnd = roundTime(clamp(item.sourceEnd, sourceStart + 0.5, maxDur, defaultEnd));
    if (sourceEnd - sourceStart < 0.5) {
      sourceStart = Math.max(0, maxDur - 0.5);
      sourceEnd = maxDur;
    }

    const isFirst = plannedClips.length === 0;
    const rawTrans = item.transitionIn as TransitionType;
    const transitionIn: TransitionType =
      options.includeTransitions !== false && !isFirst && VALID_TRANSITIONS.has(rawTrans)
        ? rawTrans
        : 'cut';
    const rawTransOut = item.transitionOut as TransitionType;
    const transitionOut: TransitionType | undefined =
      options.includeTransitions !== false && VALID_TRANSITIONS.has(rawTransOut)
        ? rawTransOut
        : undefined;
    const maxTransDur = Math.min(2.5, ((sourceEnd - sourceStart) / speed) * 0.45);
    const transitionDuration =
      transitionIn === 'cut' && (!transitionOut || transitionOut === 'cut')
        ? 0.5
        : roundTime(clamp(item.transitionDuration, 0.2, Math.max(0.25, maxTransDur), 0.5));
    const kenBurns: KenBurnsPreset =
      VALID_KEN_BURNS.has(item.kenBurns as KenBurnsPreset)
        ? (item.kenBurns as KenBurnsPreset)
        : clip.type === 'image'
          ? 'zoom_in'
          : 'none';
    const volume =
      item.volume !== undefined ? roundTime(clamp(item.volume, 0, 1.5, 1)) : undefined;
    const scale =
      item.scale !== undefined ? roundTime(clamp(item.scale, 1, 3.0, 1)) : undefined;
    const rawRot = Number(item.rotation) as 0 | 90 | 180 | 270;
    const rotation = VALID_ROTATIONS.has(rawRot) ? rawRot : undefined;
    const clipFitMode = VALID_FITS.has(item.fitMode as FitMode) ? (item.fitMode as FitMode) : undefined;
    const clipColor =
      options.includeColor === false ? undefined : parseColorAdjustments(item.colorAdjustments);
    const overlayText =
      options.includeCards === false ? undefined : asCleanText(item.overlayText, 120) || undefined;
    const overlayPosition = VALID_OVERLAY_POS.has(item.overlayPosition as OverlayPosition)
      ? (item.overlayPosition as OverlayPosition)
      : undefined;
    const overlayStyle = VALID_SUB_STYLES.has(item.overlayStyle as SubtitleStyle)
      ? (item.overlayStyle as SubtitleStyle)
      : undefined;
    const overlayColor = parseHexColor(item.overlayColor);

    const reasonTagRaw = asCleanText(item.reasonTag, 32);
    const validReasonTags = new Set<SmartMontageReasonTag>([
      'Hook',
      'Finał',
      'Ulubione',
      'Ostry kadr',
      'Bez ciszy',
      'Pod beat',
      'Narracja',
      'Gemini'
    ]);
    const reasonTag = validReasonTags.has(reasonTagRaw as SmartMontageReasonTag)
      ? (reasonTagRaw as SmartMontageReasonTag)
      : undefined;

    plannedClips.push({
      clipId,
      sourceStart,
      sourceEnd,
      speed,
      volume,
      scale,
      rotation,
      fitMode: clipFitMode,
      transitionIn,
      transitionOut,
      transitionDuration,
      kenBurns,
      muted: typeof item.muted === 'boolean' ? item.muted : muteOriginalAudio || undefined,
      colorAdjustments: clipColor,
      overlayText,
      overlayPosition,
      overlayStyle,
      overlayColor,
      reasonTag,
      reason: asCleanText(item.reason, 160) || undefined
    });
  }

  // Fallback to all provided clips in original order if model returned empty array
  if (plannedClips.length === 0) {
    clips.forEach((clip, idx) => {
      const end = clip.type === 'image' ? 3.5 : Math.max(0.5, Math.min(clip.duration || 3.5, 12));
      plannedClips.push({
        clipId: clip.id,
        sourceStart: 0,
        sourceEnd: roundTime(end),
        speed: 1,
        transitionIn: options.includeTransitions === false || idx === 0 ? 'cut' : 'dissolve',
        transitionDuration: 0.45,
        kenBurns: clip.type === 'image' ? 'zoom_in' : 'none'
      });
    });
  }

  // Subtle music beat alignment when a music BPM track is present
  const musicBpm = options.musicBpm;
  if (musicBpm && Number.isFinite(musicBpm) && musicBpm >= 40 && musicBpm <= 240) {
    const beatSec = 60 / musicBpm;
    for (const p of plannedClips) {
      const clip = clipById.get(p.clipId);
      if (!clip) continue;
      const curOutDur = (p.sourceEnd - p.sourceStart) / Math.max(0.25, p.speed);
      const beats = Math.max(2, Math.round(curOutDur / beatSec));
      const desiredOutDur = beats * beatSec;
      const maxSource = clip.type === 'image' ? 60 : Math.max(0.6, clip.duration || 3);
      const desiredEnd = roundTime(p.sourceStart + desiredOutDur * p.speed);
      if (desiredEnd >= p.sourceStart + 0.6 && desiredEnd <= maxSource) {
        p.sourceEnd = desiredEnd;
      }
    }
  }

  // Enforce requested targetDurationSec proportionally if AI missed target by > 18%
  const targetDur = options.targetDurationSec;
  if (targetDur && Number.isFinite(targetDur) && targetDur >= 3 && plannedClips.length > 0) {
    const currentDur = plannedClips.reduce(
      (sum, p) => sum + (p.sourceEnd - p.sourceStart) / Math.max(0.25, p.speed),
      0
    );
    if (currentDur > 0 && Math.abs(currentDur - targetDur) / targetDur > 0.18) {
      const ratio = targetDur / currentDur;
      for (const p of plannedClips) {
        const clip = clipById.get(p.clipId);
        if (!clip) continue;
        const maxSource = clip.type === 'image' ? 60 : Math.max(0.8, clip.duration || 3);
        const curOut = (p.sourceEnd - p.sourceStart) / Math.max(0.25, p.speed);
        const nextOut = Math.max(0.8, curOut * ratio);
        const center = (p.sourceStart + p.sourceEnd) / 2;
        const halfSrc = (nextOut * p.speed) / 2;
        let nextStart = clip.type === 'image' ? 0 : roundTime(Math.max(0, center - halfSrc));
        let nextEnd = roundTime(Math.min(maxSource, nextStart + nextOut * p.speed));
        if (nextEnd - nextStart < 0.6) {
          nextStart = Math.max(0, maxSource - 0.6);
          nextEnd = maxSource;
        }
        p.sourceStart = nextStart;
        p.sourceEnd = nextEnd;
      }
    }
  }

  const rawCardTplId = asCleanText(src.cardTemplateId, 60);
  const resolvedCardTplId =
    rawCardTplId && TITLE_CARD_TEMPLATES.some((t) => t.id === rawCardTplId)
      ? rawCardTplId
      : options.cardTemplateId && TITLE_CARD_TEMPLATES.some((t) => t.id === options.cardTemplateId)
        ? options.cardTemplateId
        : undefined;
  const includeSfxAccents =
    typeof src.includeSfxAccents === 'boolean'
      ? src.includeSfxAccents
      : options.includeSfxAccents;
  const seed =
    typeof src.seed === 'number' && Number.isFinite(src.seed)
      ? Math.max(1, Math.round(src.seed))
      : options.seed;

  return {
    summary: asCleanText(src.summary, 400) || 'Propozycja automatycznego montażu dopasowana do Twoich klipów.',
    aspectRatio,
    fitMode,
    letterbox,
    colorPreset,
    colorAdjustments,
    subtitleStyle,
    targetFps,
    watermarkText,
    audioDucking,
    muteOriginalAudio,
    seed,
    includeSfxAccents,
    cardTemplateId: resolvedCardTplId,
    introCard: parseCard(src.introCard, 'fade_in', options.forcedIntroText),
    outroCard: parseCard(src.outroCard, 'fade_in', options.forcedOutroText),
    clips: plannedClips
  };
}

/**
 * Computes total planned duration in seconds across all planned clips.
 */
export function getSmartMontagePlannedDuration(plan: SmartMontagePlan): number {
  return roundTime(
    plan.clips.reduce((sum, item) => {
      if (item.skipped) return sum;
      const speed = Math.max(0.25, item.speed || 1);
      return sum + Math.max(0.2, (item.sourceEnd - item.sourceStart) / speed);
    }, 0)
  );
}

/**
 * Applies a validated SmartMontagePlan onto a ProjectState immutably (safe for Undo/Redo).
 */
export function applySmartMontagePlan(
  project: ProjectState,
  plan: SmartMontagePlan,
  toggles: SmartMontageApplyToggles
): ProjectState {
  const clipMap = new Map(project.mediaLibrary.map((c) => [c.id, c]));
  const baseFit: FitMode = toggles.applyColorAndFormat ? plan.fitMode : project.settings.fitMode;

  let nextItems: TimelineItem[] = [];
  if (toggles.applyOrderAndCuts) {
    nextItems = plan.clips
      .filter((p) => !p.skipped && clipMap.has(p.clipId))
      .map((p, idx) => {
        const dur = roundTime(Math.max(0.25, (p.sourceEnd - p.sourceStart) / Math.max(0.25, p.speed || 1)));
        const existing = project.timelineItems.find((it) => it.clipId === p.clipId);
        const edgeFade = p.audioFadeSec && p.audioFadeSec > 0 ? p.audioFadeSec : undefined;
        return {
          id: existing ? existing.id : `ti_ai_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 5)}`,
          clipId: p.clipId,
          trackId: 'v1',
          sourceStart: p.sourceStart,
          sourceEnd: p.sourceEnd,
          timelineStart: 0,
          duration: dur,
          speed: p.speed || 1,
          volume: p.volume ?? existing?.volume ?? 1,
          muted: typeof p.muted === 'boolean' ? p.muted : Boolean(plan.muteOriginalAudio || existing?.muted),
          fitMode: p.fitMode ?? baseFit,
          scale: p.scale ?? existing?.scale ?? 1,
          panX: existing?.panX,
          panY: existing?.panY,
          kenBurns: p.kenBurns,
          rotation: p.rotation ?? existing?.rotation ?? 0,
          transitionIn: toggles.applyTransitions ? (idx === 0 ? 'cut' : p.transitionIn) : existing?.transitionIn ?? 'cut',
          transitionOut: toggles.applyTransitions
            ? (p.transitionOut ?? existing?.transitionOut ?? 'cut')
            : existing?.transitionOut ?? 'cut',
          transitionDuration: toggles.applyTransitions ? p.transitionDuration : existing?.transitionDuration ?? 0.5,
          fadeIn: edgeFade ?? existing?.fadeIn,
          fadeOut: edgeFade ?? existing?.fadeOut,
          colorAdjustments:
            toggles.applyColorAndFormat && p.colorAdjustments
              ? { ...(existing?.colorAdjustments || {}), ...p.colorAdjustments }
              : existing?.colorAdjustments,
          titleCard: undefined,
          outroCard: undefined
        };
      });
    // Ensure unique IDs in case AI reused the same clip twice for multiple highlights
    const seen = new Set<string>();
    nextItems = nextItems.map((item, idx) => {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        return item;
      }
      const uniqueId = `ti_ai_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`;
      seen.add(uniqueId);
      return { ...item, id: uniqueId };
    });
  } else {
    nextItems = project.timelineItems.map((item, idx) => {
      const planned = plan.clips[idx] || plan.clips.find((p) => p.clipId === item.clipId);
      const nextSpeed = planned?.speed || item.speed || 1;
      const nextDur =
        planned && nextSpeed !== item.speed
          ? roundTime(Math.max(0.25, (item.sourceEnd - item.sourceStart) / Math.max(0.25, nextSpeed)))
          : item.duration;
      return {
        ...item,
        speed: nextSpeed,
        duration: nextDur,
        volume: planned?.volume ?? item.volume,
        fitMode: planned?.fitMode ?? (toggles.applyColorAndFormat ? plan.fitMode : item.fitMode),
        scale: planned?.scale ?? item.scale,
        rotation: planned?.rotation ?? item.rotation,
        kenBurns: planned?.kenBurns ?? item.kenBurns,
        muted: typeof planned?.muted === 'boolean' ? planned.muted : item.muted,
        transitionIn:
          toggles.applyTransitions && planned
            ? idx === 0
              ? 'cut'
              : planned.transitionIn
            : item.transitionIn,
        transitionOut:
          toggles.applyTransitions && planned?.transitionOut
            ? planned.transitionOut
            : item.transitionOut,
        transitionDuration:
          toggles.applyTransitions && planned ? planned.transitionDuration : item.transitionDuration,
        colorAdjustments:
          toggles.applyColorAndFormat && planned?.colorAdjustments
            ? { ...(item.colorAdjustments || {}), ...planned.colorAdjustments }
            : item.colorAdjustments
      };
    });
  }

  nextItems = resequenceTimelineItems(nextItems, true);

  if (toggles.applyCards && nextItems.length > 0) {
    const chosenTpl =
      TITLE_CARD_TEMPLATES.find((t) => t.id === (plan.cardTemplateId || plan.introCard.templateId)) ||
      TITLE_CARD_TEMPLATES[0];
    if (plan.introCard.enabled && plan.introCard.text) {
      const first = nextItems[0];
      nextItems[0] = {
        ...first,
        titleCard: {
          enabled: true,
          text: plan.introCard.text,
          subtitle: plan.introCard.subtitle,
          duration: Math.min(plan.introCard.duration, Math.max(0.8, first.duration * 0.85)),
          backgroundColor: chosenTpl.backgroundColor,
          animation: plan.introCard.animation,
          templateStyle: chosenTpl.templateStyle,
          accentColor: chosenTpl.accentColor
        }
      };
    }
    if (plan.outroCard.enabled && plan.outroCard.text) {
      const lastIdx = nextItems.length - 1;
      const last = nextItems[lastIdx];
      nextItems[lastIdx] = {
        ...last,
        outroCard: {
          enabled: true,
          text: plan.outroCard.text,
          subtitle: plan.outroCard.subtitle,
          duration: Math.min(plan.outroCard.duration, Math.max(0.8, last.duration * 0.85)),
          backgroundColor: chosenTpl.backgroundColor,
          animation: plan.outroCard.animation,
          templateStyle: chosenTpl.templateStyle,
          accentColor: chosenTpl.accentColor
        }
      };
    }
  }

  // Generate optional per-clip chapter/caption overlays while preserving spoken AI subtitles
  let nextTextLayers: TextLayer[] = project.textLayers;
  if (toggles.applyCards) {
    const preservedSpokenLayers = project.textLayers.filter((l) => !l.id.startsWith('tl_ai_card_'));
    const cardOverlays: TextLayer[] = [];
    nextItems.forEach((item, idx) => {
      const planned = plan.clips[idx];
      if (!planned?.overlayText) return;
      const style = planned.overlayStyle || plan.subtitleStyle || 'cinematic';
      const palette = getSubtitleStylePalette(style, planned.overlayColor);
      const posY =
        planned.overlayPosition === 'top'
          ? 0.16
          : planned.overlayPosition === 'center'
            ? 0.5
            : 0.82;
      cardOverlays.push({
        id: `tl_ai_card_${Date.now()}_${idx}`,
        text: planned.overlayText,
        style,
        animation: 'fade_in',
        timelineStart: roundTime(item.timelineStart + Math.min(0.25, item.duration * 0.1)),
        duration: roundTime(Math.max(0.8, Math.min(6.0, item.duration * 0.78))),
        positionY: posY,
        fontSize: 30,
        color: palette.textColor,
        backgroundColor: palette.backgroundColor
      });
    });
    if (cardOverlays.length > 0) {
      nextTextLayers = [...preservedSpokenLayers, ...cardOverlays].sort(
        (a, b) => a.timelineStart - b.timelineStart
      );
    }
  }

  let nextSettings = project.settings;
  if (toggles.applyColorAndFormat) {
    const presetObj = COLOR_GRADE_PRESETS[plan.colorPreset] || COLOR_GRADE_PRESETS.none;
    nextSettings = {
      ...project.settings,
      aspectRatio: plan.aspectRatio,
      fitMode: plan.fitMode,
      letterbox: plan.letterbox,
      colorPreset: plan.colorPreset,
      colorGrade: {
        ...presetObj.adjustments,
        ...(plan.colorAdjustments || {})
      },
      ...(plan.targetFps ? { targetFps: plan.targetFps } : {}),
      ...(typeof plan.audioDucking === 'boolean' ? { audioDucking: plan.audioDucking } : {}),
      ...(plan.watermarkText !== undefined && plan.watermarkText.length > 0
        ? { watermarkText: plan.watermarkText }
        : {})
    };
  }

  let nextAudioTracks = project.audioTracks || [];
  if (toggles.applyTransitions && plan.includeSfxAccents && nextItems.length > 0) {
    const preservedAudio = nextAudioTracks.filter((tr) => !tr.id.startsWith('sfx_ai_montage_'));
    const totalDur = nextItems.reduce((sum, it) => Math.max(sum, it.timelineStart + it.duration), 0);
    const pacingHint =
      plan.targetFps === 60 ? 'dynamic' : plan.letterbox === '1.85:1' ? 'calm' : 'balanced';
    const accents = pickKeyMomentSfxAccents(
      nextItems.map((it) => it.timelineStart),
      totalDur,
      pacingHint
    );
    const sfxTracks = accents.map((acc) => {
      const created = createSfxAudioTrackItem(acc.sfxPreset, acc.timelineStartSec);
      return {
        ...created,
        id: `sfx_ai_montage_${acc.role}_${Date.now()}`,
        volume: acc.volume
      };
    });
    nextAudioTracks = [...preservedAudio, ...sfxTracks];
  }

  return {
    ...project,
    settings: nextSettings,
    timelineItems: nextItems,
    overlayItems: project.overlayItems || [],
    audioTracks: nextAudioTracks,
    textLayers: nextTextLayers
  };
}

/**
 * Browser helper: extracts lightweight JPEG keyframes (max 384px wide) from selected clips
 * so mobile devices never have to upload massive raw video files for AI montage planning.
 */
export async function extractClipKeyframes(
  clip: MediaClip,
  maxWidth = 384
): Promise<SmartMontageFrame[]> {
  if (typeof document === 'undefined') return [];

  const drawDataUrlToFrame = (dataUrl: string, label: string): SmartMontageFrame | null => {
    const comma = dataUrl.indexOf(',');
    if (comma < 0) return null;
    const base64 = dataUrl.slice(comma + 1);
    if (base64.length < 24) return null;
    return { label, mimeType: 'image/jpeg', dataBase64: base64 };
  };

  const downscaleImageUrl = async (url: string, label: string): Promise<SmartMontageFrame | null> => {
    return new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      const timer = window.setTimeout(() => resolve(null), 3500);
      img.onload = () => {
        window.clearTimeout(timer);
        try {
          const scale = Math.min(1, maxWidth / Math.max(1, img.naturalWidth || maxWidth));
          const w = Math.max(64, Math.round((img.naturalWidth || maxWidth) * scale));
          const h = Math.max(64, Math.round((img.naturalHeight || maxWidth) * scale));
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(null);
            return;
          }
          ctx.drawImage(img, 0, 0, w, h);
          resolve(drawDataUrlToFrame(canvas.toDataURL('image/jpeg', 0.65), label));
        } catch {
          resolve(null);
        }
      };
      img.onerror = () => {
        window.clearTimeout(timer);
        resolve(null);
      };
      img.src = url;
    });
  };

  if (clip.type === 'image') {
    const src = clip.thumbnailUrl || clip.objectUrl;
    if (!src) return [];
    const frame = await downscaleImageUrl(src, 'zdjęcie');
    return frame ? [frame] : [];
  }

  const videoUrl = clip.objectUrl;
  if (!videoUrl || clip.duration <= 0) {
    if (clip.thumbnailUrl) {
      const frame = await downscaleImageUrl(clip.thumbnailUrl, 'miniatura');
      return frame ? [frame] : [];
    }
    return [];
  }

  const timestamps =
    clip.duration >= 12
      ? [clip.duration * 0.1, clip.duration * 0.35, clip.duration * 0.65, clip.duration * 0.88]
      : clip.duration >= 5
        ? [clip.duration * 0.15, clip.duration * 0.5, clip.duration * 0.85]
        : [clip.duration * 0.2, clip.duration * 0.8];

  return new Promise((resolve) => {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.crossOrigin = 'anonymous';
    const frames: SmartMontageFrame[] = [];
    let settled = false;

    const cleanup = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(hardTimer);
      video.removeAttribute('src');
      video.load();
    };

    const hardTimer = window.setTimeout(() => {
      cleanup();
      resolve(frames);
    }, 7500);

    const grabCurrentFrame = (label: string): SmartMontageFrame | null => {
      try {
        const vw = video.videoWidth || clip.width || maxWidth;
        const vh = video.videoHeight || clip.height || Math.round((maxWidth * 9) / 16);
        const scale = Math.min(1, maxWidth / Math.max(1, vw));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(64, Math.round(vw * scale));
        canvas.height = Math.max(64, Math.round(vh * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        return drawDataUrlToFrame(canvas.toDataURL('image/jpeg', 0.62), label);
      } catch {
        return null;
      }
    };

    const grabAt = (timeSec: number): Promise<SmartMontageFrame | null> =>
      new Promise((res) => {
        const targetTime = Math.max(0, Math.min(Math.max(0, clip.duration - 0.05), timeSec));
        const label = `${targetTime.toFixed(1)}s`;
        if (Math.abs(video.currentTime - targetTime) < 0.02 && video.readyState >= 2) {
          requestAnimationFrame(() => res(grabCurrentFrame(label)));
          return;
        }
        const t = window.setTimeout(() => {
          res(video.readyState >= 2 ? grabCurrentFrame(label) : null);
        }, 2000);
        video.addEventListener(
          'seeked',
          () => {
            window.clearTimeout(t);
            res(grabCurrentFrame(label));
          },
          { once: true }
        );
        try {
          video.currentTime = targetTime;
        } catch {
          window.clearTimeout(t);
          res(null);
        }
      });

    video.onloadeddata = async () => {
      for (const ts of timestamps) {
        const frame = await grabAt(ts);
        if (frame) frames.push(frame);
      }
      cleanup();
      resolve(frames);
    };

    video.onerror = async () => {
      cleanup();
      if (clip.thumbnailUrl) {
        const fb = await downscaleImageUrl(clip.thumbnailUrl, 'miniatura');
        resolve(fb ? [fb] : []);
      } else {
        resolve([]);
      }
    };

    video.src = videoUrl;
  });
}

export interface LocalSmartMontageOptions {
  prompt?: string;
  pacing?: SmartMontagePacing;
  targetAspectRatio?: AspectRatioMode;
  targetDurationSec?: number;
  introText?: string;
  outroText?: string;
  includeCards?: boolean;
  includeTransitions?: boolean;
  includeColor?: boolean;
  muteOriginalAudio?: boolean;
  subtitleStyle?: SubtitleStyle;
  hasMusicTrack?: boolean;
  musicBpm?: number;
  musicDurationSec?: number;
  beatSync?: boolean;
  boostFavorites?: boolean;
  trimSilence?: boolean;
  includeSfxAccents?: boolean;
  seed?: number;
  beatMarkers?: readonly BeatMarker[];
  speechSegmentsByClipId?: Record<string, TimeRangeSec[]>;
  visualAnalysis?: Record<string, SmartMontageClipVisualInsight>;
}

/**
 * 100% free, deterministic & offline AI Smart Montage generator.
 * Analyzes clips, pacing, musical rhythm (BPM beat-sync), favorite priority,
 * and framing without sending any data to external servers or requiring API keys.
 */
export function generateLocalSmartMontagePlan(
  clips: MediaClip[],
  currentTimeline?: SmartMontageCurrentTimelineItem[],
  options: LocalSmartMontageOptions = {}
): SmartMontagePlan {
  if (clips.length === 0) {
    throw new Error('Brak klipów do automatycznego montażu.');
  }

  const promptText = (options.prompt || '').toLowerCase();
  let pacing: SmartMontagePacing = options.pacing || 'balanced';

  // Intelligent pacing detection from prompt keywords
  if (/tiktok|rolka|reels|shorts|szybki|szybciej|krótsze ujęcia|więcej cięć|teledysk|dynamic/i.test(promptText)) {
    pacing = 'dynamic';
  } else if (/vlog|podróż|travel|dziennik|relacja/i.test(promptText)) {
    pacing = 'vlog';
  } else if (/spokojny|spokojniej|wolniej|dłuższe ujęcia|relaks|cinema|kinow|pejzaż/i.test(promptText)) {
    pacing = 'calm';
  }

  const targetAspect = options.targetAspectRatio || '16:9';
  const boostFavorites = options.boostFavorites ?? true;
  const trimSilence = options.trimSilence ?? true;
  const beatSync = options.beatSync ?? Boolean(options.hasMusicTrack && options.musicBpm);

  // 1. Score clips and arrange a seeded Hook -> Middle -> Finale narrative arc
  const visualScores = options.visualAnalysis || {};
  const hasVisualAnalysis = Object.keys(visualScores).length > 0;
  const clipScoreMap: Record<string, number> = {};
  for (const clip of clips) {
    clipScoreMap[clip.id] = clamp(
      visualScores[clip.id]?.score,
      0,
      1,
      clip.isFavorite ? 0.65 : 0.5
    );
  }
  let orderedClips = arrangeNarrativeSequence(clips, clipScoreMap, {
    boostFavorites,
    seed: options.seed
  });

  // When the user requests a short cut, prefer the strongest material rather than
  // squeezing dozens of shots into unreadable sub-second flashes.
  const requestedIntro = options.introText?.trim() || (options.prompt || '').trim();
  const requestedOutro = options.outroText?.trim() || 'Dziękuję za oglądanie';
  const cardTime = options.includeCards
    ? (requestedIntro ? 2.5 : 0) + (requestedOutro ? 2.5 : 0)
    : 0;
  if (options.targetDurationSec && options.targetDurationSec > 0) {
    const availableForClips = Math.max(0.8, options.targetDurationSec - cardTime);
    // Keep a small runtime margin so proportional scaling never creates sub-0.8s flashes.
    const practicalMaxClipCount = Math.max(1, Math.floor(availableForClips / 0.9));
    if (orderedClips.length > practicalMaxClipCount) {
      orderedClips = orderedClips.slice(0, practicalMaxClipCount);
    }
  }

  // 2. Compute cut durations per clip based on pacing or musical beats
  const bpm = options.musicBpm && options.musicBpm >= 50 && options.musicBpm <= 220 ? options.musicBpm : 120;
  const beatSec = 60 / bpm;

  const baseDurations: number[] = orderedClips.map((clip, idx) => {
    if (beatSync && options.hasMusicTrack) {
      if (pacing === 'dynamic') {
        // Alternate between 2 beats (~1.0s) and 4 beats (~2.0s) for punchy rhythm
        return idx % 3 === 0 ? beatSec * 2 : beatSec * 4;
      }
      if (pacing === 'vlog') {
        return idx % 2 === 0 ? beatSec * 6 : beatSec * 8;
      }
      if (pacing === 'calm') {
        return beatSec * 12;
      }
      // balanced: 8 beats (~4s at 120bpm)
      return beatSec * 8;
    }

    if (pacing === 'dynamic') return 1.8 + (idx % 3) * 0.35; // 1.8s - 2.5s
    if (pacing === 'vlog') return 3.0 + (idx % 2) * 1.2;     // 3.0s - 4.2s
    if (pacing === 'calm') return 5.0 + (idx % 3) * 0.8;     // 5.0s - 6.6s
    return 3.2 + (idx % 2) * 0.8;                           // balanced 3.2s - 4.0s
  });

  // Scale the selected shots to the requested runtime while keeping each readable.
  if (options.targetDurationSec && options.targetDurationSec > 0) {
    const totalRaw = baseDurations.reduce((acc, d) => acc + d, 0);
    const availableForClips = Math.max(0.8, options.targetDurationSec - cardTime);
    const scale = totalRaw > 0 ? availableForClips / totalRaw : 1;
    for (let i = 0; i < baseDurations.length; i++) {
      baseDurations[i] = Math.max(0.8, baseDurations[i] * scale);
    }
  }

  // 3. Ken Burns and transitions cycles
  const kenBurnsOptions: KenBurnsPreset[] =
    pacing === 'dynamic'
      ? ['zoom_in', 'zoom_out', 'zoom_in', 'pan_left']
      : ['zoom_in', 'pan_right', 'zoom_out', 'pan_left'];

  const transitionsCycle: TransitionType[] =
    pacing === 'dynamic'
      ? ['cut', 'light_leak', 'cut', 'dip_white', 'cut']
      : pacing === 'calm'
        ? ['dissolve', 'fade', 'dissolve']
        : ['cut', 'dissolve', 'cut', 'fade'];

  // 4. Color grading preset. Explicit user direction has priority over the pacing default.
  const colorPreset: ColorGradePreset =
    /nordic|mroźn|lodow|chłodn|zimn|niebiesk|blue/i.test(promptText)
      ? 'nordic_frost'
      : /retro|analog|vintage|35\s?mm|taśm/i.test(promptText)
        ? 'vintage_35mm'
        : /noir|mrocz|ciemny|nocn|dramatyczn/i.test(promptText)
          ? 'moody_noir'
          : /ciepł|złot|zachód słońca|sunset|warm/i.test(promptText)
            ? 'cinematic_warm'
            : /żyw|soczyst|intensywn|mocne kolory|vibrant/i.test(promptText)
              ? 'vibrant_pop'
              : pacing === 'dynamic'
                ? 'vibrant_pop'
                : pacing === 'vlog'
                  ? 'teal_orange'
                  : 'cinematic_warm';

  // 5. Subtitle Style
  const subtitleStyle: SubtitleStyle =
    options.subtitleStyle ||
    (targetAspect === '9:16'
      ? pacing === 'dynamic'
        ? 'tiktok_bounce'
        : 'reel_glow'
      : 'cinematic');

  // 6. Score candidate time windows (exposure, contrast, sharpness, silence avoidance, beat-sync)
  const usedRangesByClip = new Map<string, TimeRangeSec[]>();
  const edgeFadeSec = trimSilence ? pickPreferredAudioFadeSec(20) : 0;
  let runningTimelineSec = 0;

  const plannedClips: SmartMontageClipPlan[] = orderedClips.map((clip, idx) => {
    let rawDur = baseDurations[idx];
    let beatSnapped = false;

    if (beatSync && options.beatMarkers && options.beatMarkers.length > 0 && rawDur >= 1.1) {
      const snap = snapCutToStrongBeat(runningTimelineSec + rawDur, options.beatMarkers, {
        minStrength: 0.65,
        maxShiftSec: 0.38,
        minAllowedSec: runningTimelineSec + 0.85
      });
      if (snap.snapped) {
        rawDur = Math.max(0.85, snap.timeSec - runningTimelineSec);
        beatSnapped = true;
      }
    }

    const insight = visualScores[clip.id];
    const existing = currentTimeline?.find((item) => item.clipId === clip.id);
    const maxAvailable = Math.max(0.5, clip.duration || 0.5);
    const rangeStart =
      clip.type === 'video' && existing ? clamp(existing.sourceStart, 0, maxAvailable, 0) : 0;
    const rangeEnd =
      clip.type === 'video' && existing
        ? clamp(existing.sourceEnd, rangeStart + 0.5, maxAvailable, maxAvailable)
        : maxAvailable;

    const candidates = scoreClipCandidateWindows({
      clip,
      targetDurationSec: rawDur,
      targetAspectRatio: targetAspect,
      bestVisualTimeSec: insight?.bestTimeSec,
      visualScore: insight?.score,
      windowSamples: insight?.samples,
      speechSegments: options.speechSegmentsByClipId?.[clip.id],
      trimSilence,
      boostFavorites,
      rangeStart,
      rangeEnd
    });

    const usedRanges = usedRangesByClip.get(clip.id) || [];
    const chosenWin =
      candidates.find((w) =>
        usedRanges.every((u) => Math.min(w.endSec, u.end) - Math.max(w.startSec, u.start) <= 0.25)
      ) || candidates[0];

    const sourceStart = chosenWin ? chosenWin.startSec : 0;
    const sourceEnd = chosenWin ? chosenWin.endSec : roundTime(Math.min(maxAvailable, rawDur));
    usedRanges.push({ start: sourceStart, end: sourceEnd });
    usedRangesByClip.set(clip.id, usedRanges);

    const shotDur = Math.max(0.5, sourceEnd - sourceStart);
    runningTimelineSec += shotDur;

    const tags = [...(chosenWin?.tags || [])];
    if (beatSnapped) tags.push('Pod beat');
    const reasonTag = buildPrimaryReasonTag(tags, idx, orderedClips.length);

    const fitMode: FitMode =
      targetAspect === '9:16' && clip.orientation === 'landscape'
        ? 'fill'
        : 'fit';

    const transitionIn: TransitionType =
      idx === 0
        ? 'cut'
        : options.includeTransitions
          ? transitionsCycle[idx % transitionsCycle.length]
          : 'cut';

    const transitionDuration =
      pacing === 'dynamic' ? 0.25 : pacing === 'calm' ? 0.6 : 0.4;

    const kenBurns = kenBurnsOptions[idx % kenBurnsOptions.length];

    let overlayText: string | undefined = undefined;
    const isCommandPrompt = Boolean(
      options.prompt &&
        /przytnij|przyspiesz|zwolnij|obr[óo][ćc]|wycisz|napisy|kolor|ch[łl]odn|ciep[łl]|ciemniej|ja[śs]niej|pasy|eksport|zr[óo]b|zmie[ńn]|ustaw|dodaj|usu[ńn]|wygeneruj|ok\.\s*\d+/i.test(
          options.prompt
        )
    );
    if (idx === 0 && options.prompt && !isCommandPrompt && options.prompt.length < 32) {
      overlayText = options.prompt;
    }

    const requestedSlowMo = /slow[\s-]?mo|zwoln|spowoln|0\.5x/i.test(promptText);
    const requestedSpeedRamp = /timelapse|przyspiesz|1\.5x|2x/i.test(promptText);
    const shotSpeed =
      clip.type === 'image'
        ? 1.0
        : requestedSlowMo && idx % 2 === 1
          ? 0.75
          : requestedSpeedRamp
            ? 1.5
            : 1.0;

    return {
      clipId: clip.id,
      sourceStart: roundTime(sourceStart),
      sourceEnd: roundTime(sourceEnd),
      speed: shotSpeed,
      fitMode,
      transitionIn,
      transitionDuration,
      kenBurns,
      muted: options.muteOriginalAudio ?? false,
      audioFadeSec: clip.type === 'video' && edgeFadeSec > 0 ? edgeFadeSec : undefined,
      overlayText,
      overlayStyle: subtitleStyle,
      reasonTag,
      reason:
        idx === 0
          ? hasVisualAnalysis
            ? 'Najwyżej oceniony kadr — otwarcie filmu (Hook)'
            : 'Mocne ujęcie otwierające (Hook)'
          : beatSnapped
            ? 'Cięcie dopasowane do mocnego beatu muzyki'
            : idx === orderedClips.length - 1
              ? 'Ujęcie zamykające (Finał)'
              : clip.isFavorite
                ? 'Wyróżniony ulubiony moment'
                : tags.includes('Bez ciszy')
                  ? 'Wybrano aktywny fragment mowy bez ciszy'
                  : hasVisualAnalysis
                    ? 'Wybrane po ocenie ekspozycji, kontrastu i ostrości'
                    : 'Rozwinięcie narracji'
    };
  });

  const promptTitleCandidate =
    options.prompt &&
    options.prompt.length <= 38 &&
    !/przytnij|przyspiesz|zwolnij|obr[óo][ćc]|wycisz|napisy|kolor|ch[łl]odn|ciep[łl]|ciemniej|ja[śs]niej|pasy|eksport|zr[óo]b|zmie[ńn]|ustaw|dodaj|usu[ńn]|wygeneruj|ok\.\s*\d+/i.test(
      options.prompt
    )
      ? options.prompt
      : '';
  const introText = options.introText || (options.includeCards ? promptTitleCandidate : '');
  const outroText = options.outroText || (options.includeCards ? 'Dziękuję za oglądanie' : '');
  const cardTemplate = pickCardTemplateForPacing(pacing, targetAspect);

  const rawPlan: SmartMontagePlan = {
    summary: `Lokalny reżyser: ${pacing === 'dynamic' ? 'Dynamiczny TikTok / Reels' : pacing === 'vlog' ? 'Kinowy Vlog' : pacing === 'calm' ? 'Spokojny' : 'Zrównoważony'} · ${orderedClips.length} ujęć${clips.length > orderedClips.length ? ` z ${clips.length} wybranych materiałów` : ''}${hasVisualAnalysis ? ' · analiza klatek' : ''}${beatSync && options.hasMusicTrack ? ' · beat-sync' : ''}.`,
    aspectRatio: targetAspect,
    fitMode: targetAspect === '9:16' ? 'fill' : 'fit',
    letterbox: targetAspect === '16:9' && pacing === 'calm' ? '1.85:1' : 'none',
    colorPreset,
    subtitleStyle,
    targetFps: pacing === 'dynamic' ? 60 : 30,
    audioDucking: true,
    muteOriginalAudio: options.muteOriginalAudio ?? false,
    seed: options.seed ?? 1,
    includeSfxAccents: Boolean(options.includeSfxAccents),
    cardTemplateId: cardTemplate.id,
    introCard: {
      enabled: Boolean(options.includeCards && introText),
      text: introText,
      subtitle: options.includeCards && introText ? 'Kapi-Studio' : undefined,
      duration: 2.5,
      animation: cardTemplate.animation,
      templateId: cardTemplate.id
    },
    outroCard: {
      enabled: Boolean(options.includeCards && outroText),
      text: outroText,
      subtitle: undefined,
      duration: 2.5,
      animation: cardTemplate.animation,
      templateId: cardTemplate.id
    },
    clips: plannedClips
  };

  const sanitized = sanitizeSmartMontagePlan(rawPlan, orderedClips, targetAspect, {
    targetDurationSec: options.targetDurationSec,
    forcedIntroText: options.introText,
    forcedOutroText: options.outroText,
    includeCards: options.includeCards,
    includeTransitions: options.includeTransitions,
    includeColor: options.includeColor,
    musicBpm: options.musicBpm
  });

  // Preserve scoring metadata stripped by generic sanitizer
  return {
    ...sanitized,
    seed: options.seed ?? 1,
    includeSfxAccents: Boolean(options.includeSfxAccents),
    cardTemplateId: cardTemplate.id,
    clips: sanitized.clips.map((c, idx) => ({
      ...c,
      reasonTag: plannedClips[idx]?.reasonTag || buildPrimaryReasonTag([], idx, sanitized.clips.length),
      audioFadeSec: plannedClips[idx]?.audioFadeSec
    }))
  };
}

