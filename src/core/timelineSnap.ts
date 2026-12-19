import type {
  AudioTrackItem,
  OverlayItem,
  TextLayer,
  TimelineItem,
  TransitionType
} from '../types/project.ts';
import type { BpmBeatGrid } from './audioAnalyzer.ts';

export type SnapTargetKind =
  | 'origin'
  | 'cut'
  | 'overlay'
  | 'subtitle'
  | 'audio'
  | 'marker'
  | 'beat';

export interface SnapTarget {
  timeSec: number;
  kind: SnapTargetKind;
  key: string;
}

export interface SnapResult {
  timeSec: number;
  snapped: boolean;
  guideTimeSec: number | null;
  targetKind: SnapTargetKind | null;
  targetKey: string | null;
}

export interface CollectSnapTargetsInput {
  timelineItems?: readonly TimelineItem[];
  overlayItems?: readonly OverlayItem[];
  textLayers?: readonly TextLayer[];
  audioTracks?: readonly AudioTrackItem[];
  markersSec?: readonly number[];
  bpmGrid?: BpmBeatGrid | null;
  beatSnapEnabled?: boolean;
  excludeItemId?: string | null;
  excludeOverlayId?: string | null;
  excludeSubtitleId?: string | null;
  excludeAudioId?: string | null;
}

function round3(value: number): number {
  return Math.round(Math.max(0, value) * 1000) / 1000;
}

/**
 * Collects snap points from V1 cuts, V2 overlays, T1 subtitles, A1/A2 audio edges,
 * optional markers, and BPM beats.
 */
export function collectTimelineSnapTargets(input: CollectSnapTargetsInput): SnapTarget[] {
  const targets: SnapTarget[] = [{ timeSec: 0, kind: 'origin', key: 'origin:0' }];

  for (const item of input.timelineItems || []) {
    if (item.id === input.excludeItemId) continue;
    const start = round3(item.timelineStart);
    const end = round3(item.timelineStart + item.duration);
    targets.push(
      { timeSec: start, kind: 'cut', key: `cut:${item.id}:s` },
      { timeSec: end, kind: 'cut', key: `cut:${item.id}:e` }
    );
  }

  for (const ov of input.overlayItems || []) {
    if (ov.id === input.excludeOverlayId) continue;
    targets.push(
      { timeSec: round3(ov.timelineStart), kind: 'overlay', key: `ov:${ov.id}:s` },
      { timeSec: round3(ov.timelineStart + ov.duration), kind: 'overlay', key: `ov:${ov.id}:e` }
    );
  }

  for (const sub of input.textLayers || []) {
    if (sub.id === input.excludeSubtitleId) continue;
    targets.push(
      { timeSec: round3(sub.timelineStart), kind: 'subtitle', key: `sub:${sub.id}:s` },
      { timeSec: round3(sub.timelineStart + sub.duration), kind: 'subtitle', key: `sub:${sub.id}:e` }
    );
  }

  for (const tr of input.audioTracks || []) {
    if (tr.id === input.excludeAudioId) continue;
    targets.push(
      { timeSec: round3(tr.timelineStart), kind: 'audio', key: `au:${tr.id}:s` },
      { timeSec: round3(tr.timelineStart + tr.duration), kind: 'audio', key: `au:${tr.id}:e` }
    );
  }

  (input.markersSec || []).forEach((m, idx) => {
    if (Number.isFinite(m) && m >= 0) {
      targets.push({ timeSec: round3(m), kind: 'marker', key: `mk:${idx}:${round3(m)}` });
    }
  });

  if (input.beatSnapEnabled && input.bpmGrid) {
    input.bpmGrid.beats.forEach((bt) => {
      if (Number.isFinite(bt) && bt >= 0) {
        targets.push({ timeSec: round3(bt), kind: 'beat', key: `bt:${round3(bt)}` });
      }
    });
  }

  return targets;
}

/**
 * Finds the nearest snap target within thresholdSec. When multiple targets coincide,
 * structural cuts take precedence over beats/audio edges.
 */
const KIND_PRIORITY: Record<SnapTargetKind, number> = {
  origin: 0,
  cut: 1,
  marker: 2,
  overlay: 3,
  subtitle: 4,
  audio: 5,
  beat: 6
};

export function findSnapTarget(
  candidateSec: number,
  targets: readonly SnapTarget[],
  thresholdSec = 0.16,
  enabled = true
): SnapResult {
  const safeCandidate = round3(candidateSec);
  if (!enabled || targets.length === 0 || thresholdSec <= 0) {
    return {
      timeSec: safeCandidate,
      snapped: false,
      guideTimeSec: null,
      targetKind: null,
      targetKey: null
    };
  }

  let best: SnapTarget | null = null;
  let bestDiff = thresholdSec + 1e-9;

  for (const target of targets) {
    if (!Number.isFinite(target.timeSec)) continue;
    const diff = Math.abs(safeCandidate - target.timeSec);
    if (diff > thresholdSec) continue;
    if (
      !best ||
      diff < bestDiff - 0.005 ||
      (Math.abs(diff - bestDiff) <= 0.005 && KIND_PRIORITY[target.kind] < KIND_PRIORITY[best.kind])
    ) {
      best = target;
      bestDiff = diff;
    }
  }

  if (!best) {
    return {
      timeSec: safeCandidate,
      snapped: false,
      guideTimeSec: null,
      targetKind: null,
      targetKey: null
    };
  }

  const snappedTime = round3(best.timeSec);
  return {
    timeSec: snappedTime,
    snapped: true,
    guideTimeSec: snappedTime,
    targetKind: best.kind,
    targetKey: best.key
  };
}

/**
 * Edge-triggered haptic pulse for mobile snapping: fires navigator.vibrate(10)
 * strictly ONCE when entering a new snap target key (never spams while dragging).
 */
export function shouldFireSnapHaptic(prevKey: string | null, nextKey: string | null): boolean {
  return Boolean(nextKey && nextKey !== prevKey);
}

export function triggerSnapHaptic(
  prevKey: string | null,
  nextKey: string | null,
  vibrateFn?: (ms: number) => void
): boolean {
  if (!shouldFireSnapHaptic(prevKey, nextKey)) return false;
  if (vibrateFn) {
    vibrateFn(10);
    return true;
  }
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate(10);
    } catch {
      // ignore unsupported vibration API
    }
  }
  return true;
}

/**
 * Clamps fade-in / fade-out duration to at most 45% of clip length so fades never invert.
 */
export function clampClipFade(fadeSec: number, durationSec: number): number {
  if (!Number.isFinite(fadeSec) || !Number.isFinite(durationSec) || durationSec <= 0) return 0;
  const maxFade = Math.max(0, durationSec * 0.45);
  return round3(Math.max(0, Math.min(maxFade, fadeSec)));
}

/**
 * Shared linear fade gain envelope [0..1] for video clips on V1 and audio tracks on A1/A2.
 */
export function computeClipFadeGain(
  durationSec: number,
  fadeInSec: number | undefined,
  fadeOutSec: number | undefined,
  elapsedSec: number
): number {
  if (!Number.isFinite(elapsedSec) || !Number.isFinite(durationSec) || durationSec <= 0) return 1;
  if (elapsedSec < 0 || elapsedSec > durationSec) return 0;

  const fi = fadeInSec && fadeInSec > 0.04 ? Math.min(fadeInSec, durationSec * 0.45) : 0;
  const fo = fadeOutSec && fadeOutSec > 0.04 ? Math.min(fadeOutSec, durationSec * 0.45) : 0;
  const gainIn = fi > 0 ? Math.min(1, elapsedSec / fi) : 1;
  const remaining = Math.max(0, durationSec - elapsedSec);
  const gainOut = fo > 0 ? Math.min(1, remaining / fo) : 1;
  return Math.max(0, Math.min(1, Math.min(gainIn, gainOut)));
}

export interface TransitionOptionMeta {
  value: TransitionType;
  label: string;
  shortLabel: string;
  description: string;
}

export const QUICK_TRANSITION_OPTIONS: readonly TransitionOptionMeta[] = [
  { value: 'cut', label: 'Brak (Cięcie)', shortLabel: 'Cięcie', description: 'Natychmiastowa zmiana ujęcia' },
  { value: 'dissolve', label: 'Przenikanie (Crossfade)', shortLabel: 'Crossfade', description: 'Płynne przenikanie kadrów' },
  { value: 'blur', label: 'Rozmycie (Blur)', shortLabel: 'Blur', description: 'Miękkie rozogniskowanie przejścia' },
  { value: 'slide', label: 'Przesunięcie (Slide)', shortLabel: 'Slide', description: 'Dynamiczny wjazd kadru z boku' },
  { value: 'dip_black', label: 'Zanikanie do czerni', shortLabel: 'Do czerni', description: 'Klasyczne filmowe ściemnienie' },
  { value: 'dip_white', label: 'Błysk bieli', shortLabel: 'Biel', description: 'Jasne rozbłyskowe przejście' },
  { value: 'light_leak', label: 'Refleks filmowy', shortLabel: 'Refleks', description: 'Ciepły błysk optyczny' }
];

export const TRANSITION_DURATION_PRESETS = [0.3, 0.5, 0.8, 1.2, 1.8] as const;

export function getTransitionLabelPl(type: TransitionType): string {
  if (type === 'fade') return 'Płynne wejście';
  return QUICK_TRANSITION_OPTIONS.find((opt) => opt.value === type)?.shortLabel || 'Cięcie';
}

export function clampTransitionDuration(durationSec: number, clipDurationSec: number): number {
  const maxSafe = Math.max(0.2, Math.min(4, clipDurationSec * 0.45));
  return round3(Math.max(0.2, Math.min(maxSafe, Number.isFinite(durationSec) ? durationSec : 0.5)));
}

export interface ExtendedTransitionVisual {
  opacity: number;
  overlayColor?: string;
  blurPx?: number;
  translateXPct?: number;
}

/**
 * Computes CSS-friendly visual transform/filter hints for preview transitions including
 * blur & slide while staying 100% compatible with existing exporter fields.
 */
export function computeExtendedTransitionVisual(
  item: TimelineItem | undefined,
  currentTime: number
): ExtendedTransitionVisual {
  if (!item) return { opacity: 1 };
  const offset = Math.max(0, currentTime - item.timelineStart);
  const remaining = Math.max(0, item.duration - offset);
  const dur = Math.min(item.transitionDuration || 0.5, item.duration * 0.45);
  if (dur <= 0.01) return { opacity: 1 };

  let activeType: TransitionType = 'cut';
  let progress = 0;
  let isOut = false;

  if (item.transitionIn !== 'cut' && offset < dur) {
    activeType = item.transitionIn;
    progress = 1 - offset / dur;
    isOut = false;
  } else if (item.transitionOut !== 'cut' && remaining < dur) {
    activeType = item.transitionOut;
    progress = 1 - remaining / dur;
    isOut = true;
  }

  if (activeType === 'cut' || progress <= 0.01) {
    return { opacity: 1 };
  }

  const smooth = progress * progress * (3 - 2 * progress);
  if (activeType === 'blur') {
    return {
      opacity: Math.max(0.35, 1 - smooth * 0.45),
      blurPx: Number((smooth * 18).toFixed(1))
    };
  }
  if (activeType === 'slide') {
    const dir = isOut ? -1 : 1;
    return {
      opacity: Math.max(0.4, 1 - smooth * 0.35),
      translateXPct: Number((dir * smooth * 28).toFixed(2))
    };
  }
  if (activeType === 'dip_white') {
    return { opacity: 1, overlayColor: `rgba(255, 255, 255, ${smooth.toFixed(3)})` };
  }
  if (activeType === 'light_leak') {
    return {
      opacity: 1,
      overlayColor: `radial-gradient(circle at 65% 35%, rgba(251, 191, 36, ${(smooth * 0.78).toFixed(
        3
      )}), rgba(234, 88, 12, ${(smooth * 0.42).toFixed(3)}), transparent 75%)`
    };
  }
  if (activeType === 'fade' || activeType === 'dissolve' || activeType === 'dip_black') {
    return { opacity: 1, overlayColor: `rgba(0, 0, 0, ${smooth.toFixed(3)})` };
  }
  return { opacity: 1 };
}
