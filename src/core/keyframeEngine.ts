import type {
  KeyframeEasing,
  KeyframePoint,
  KeyframeProperty,
  KeyframeTrackMap,
  MaskConfig,
  OverlayItem,
  TimelineItem
} from '../types/project.ts';

export const KEYFRAME_EPSILON_SEC = 0.06;

export const KEYFRAME_EASING_OPTIONS: Array<{
  id: KeyframeEasing;
  label: string;
  shortLabel: string;
}> = [
  { id: 'linear', label: 'Liniowa', shortLabel: 'Lin' },
  { id: 'ease_in', label: 'Przyspieszenie', shortLabel: 'In' },
  { id: 'ease_out', label: 'Hamowanie', shortLabel: 'Out' },
  { id: 'ease_in_out', label: 'Płynna (S-Curve)', shortLabel: 'S' },
  { id: 'spring', label: 'Sprężysta', shortLabel: 'Spr' }
];

export const KEYFRAME_PROPERTY_LABELS: Record<KeyframeProperty, string> = {
  x: 'Pozycja X',
  y: 'Pozycja Y',
  scale: 'Skala',
  rotation: 'Obrót',
  opacity: 'Krycie',
  widthPct: 'Rozmiar',
  volume: 'Głośność',
  maskX: 'Maska X',
  maskY: 'Maska Y',
  maskScale: 'Skala maski',
  maskFeather: 'Zmiękczenie maski'
};

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * Evaluates normalized progress t (0..1) using CapCut-style easing curves.
 */
export function applyKeyframeEasing(t: number, easing: KeyframeEasing): number {
  const x = Math.max(0, Math.min(1, t));
  if (x === 0) return 0;
  if (x === 1) return 1;
  switch (easing) {
    case 'ease_in':
      return x * x * x;
    case 'ease_out':
      return 1 - Math.pow(1 - x, 3);
    case 'ease_in_out':
      return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
    case 'spring': {
      // Smooth overshoot settle (no runaway oscillation)
      const c1 = 1.70158;
      const c3 = c1 + 1;
      return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
    }
    case 'linear':
    default:
      return x;
  }
}

export function sortKeyframes(points: readonly KeyframePoint[] | undefined): KeyframePoint[] {
  if (!points || points.length === 0) return [];
  return [...points]
    .filter((pt) => Number.isFinite(pt.timeSec) && Number.isFinite(pt.value))
    .sort((a, b) => a.timeSec - b.timeSec);
}

/**
 * Evaluates the interpolated value of a single animated property at local item time.
 */
export function evaluateKeyframeValue(
  keyframes: KeyframeTrackMap | undefined,
  property: KeyframeProperty,
  localTimeSec: number,
  fallbackValue: number
): number {
  const points = sortKeyframes(keyframes?.[property]);
  if (points.length === 0) return fallbackValue;
  if (points.length === 1) return points[0].value;

  const t = Math.max(0, localTimeSec);
  if (t <= points[0].timeSec) return points[0].value;
  const last = points[points.length - 1];
  if (t >= last.timeSec) return last.value;

  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    if (t >= a.timeSec && t <= b.timeSec) {
      const span = Math.max(0.0001, b.timeSec - a.timeSec);
      const rawProgress = (t - a.timeSec) / span;
      const eased = applyKeyframeEasing(rawProgress, a.easing || 'linear');
      return a.value + (b.value - a.value) * eased;
    }
  }
  return last.value;
}

export function hasKeyframesForProperty(
  keyframes: KeyframeTrackMap | undefined,
  property: KeyframeProperty
): boolean {
  return Boolean(keyframes?.[property] && keyframes[property]!.length > 0);
}

export function hasAnyKeyframes(keyframes: KeyframeTrackMap | undefined): boolean {
  if (!keyframes) return false;
  return Object.values(keyframes).some((arr) => Array.isArray(arr) && arr.length > 0);
}

export function upsertKeyframe(
  keyframes: KeyframeTrackMap | undefined,
  property: KeyframeProperty,
  localTimeSec: number,
  value: number,
  easing: KeyframeEasing = 'ease_in_out',
  toleranceSec = KEYFRAME_EPSILON_SEC
): KeyframeTrackMap {
  const safeTime = round3(Math.max(0, localTimeSec));
  const safeValue = round3(value);
  const existing = sortKeyframes(keyframes?.[property]);
  const matchIdx = existing.findIndex((pt) => Math.abs(pt.timeSec - safeTime) <= toleranceSec);

  let nextList: KeyframePoint[];
  if (matchIdx >= 0) {
    nextList = existing.map((pt, idx) =>
      idx === matchIdx ? { ...pt, value: safeValue, easing: easing || pt.easing } : pt
    );
  } else {
    const id = `kf_${property}_${Math.round(safeTime * 1000)}_${Math.random().toString(36).slice(2, 6)}`;
    nextList = [...existing, { id, timeSec: safeTime, value: safeValue, easing }];
  }

  return {
    ...(keyframes || {}),
    [property]: sortKeyframes(nextList)
  };
}

export function removeKeyframeAtTime(
  keyframes: KeyframeTrackMap | undefined,
  property: KeyframeProperty,
  localTimeSec: number,
  toleranceSec = KEYFRAME_EPSILON_SEC
): KeyframeTrackMap | undefined {
  if (!keyframes?.[property]) return keyframes;
  const remaining = sortKeyframes(keyframes[property]).filter(
    (pt) => Math.abs(pt.timeSec - localTimeSec) > toleranceSec
  );
  const next: KeyframeTrackMap = { ...keyframes };
  if (remaining.length === 0) {
    delete next[property];
  } else {
    next[property] = remaining;
  }
  return Object.keys(next).length === 0 ? undefined : next;
}

export function updateKeyframeEasingAtTime(
  keyframes: KeyframeTrackMap | undefined,
  property: KeyframeProperty,
  localTimeSec: number,
  easing: KeyframeEasing,
  toleranceSec = KEYFRAME_EPSILON_SEC
): KeyframeTrackMap | undefined {
  if (!keyframes?.[property]) return keyframes;
  const updated = sortKeyframes(keyframes[property]).map((pt) =>
    Math.abs(pt.timeSec - localTimeSec) <= toleranceSec ? { ...pt, easing } : pt
  );
  return {
    ...keyframes,
    [property]: updated
  };
}

export function moveKeyframeTimeGroup(
  keyframes: KeyframeTrackMap | undefined,
  fromTimeSec: number,
  toTimeSec: number,
  maxDurationSec: number,
  toleranceSec = KEYFRAME_EPSILON_SEC
): KeyframeTrackMap | undefined {
  if (!keyframes) return undefined;
  const clampedTo = round3(Math.max(0, Math.min(Math.max(0.1, maxDurationSec), toTimeSec)));
  const next: KeyframeTrackMap = {};
  for (const [prop, list] of Object.entries(keyframes) as Array<[KeyframeProperty, KeyframePoint[] | undefined]>) {
    if (!list || list.length === 0) continue;
    const mapped = list.map((pt) =>
      Math.abs(pt.timeSec - fromTimeSec) <= toleranceSec ? { ...pt, timeSec: clampedTo } : pt
    );
    // Deduplicate if dragged directly on top of another keyframe
    const deduped: KeyframePoint[] = [];
    for (const pt of sortKeyframes(mapped)) {
      const existing = deduped.findIndex((d) => Math.abs(d.timeSec - pt.timeSec) <= 0.015);
      if (existing >= 0) deduped[existing] = pt;
      else deduped.push(pt);
    }
    next[prop] = sortKeyframes(deduped);
  }
  return Object.keys(next).length === 0 ? undefined : next;
}

export function removeKeyframeTimeGroup(
  keyframes: KeyframeTrackMap | undefined,
  timeSec: number,
  toleranceSec = KEYFRAME_EPSILON_SEC
): KeyframeTrackMap | undefined {
  if (!keyframes) return undefined;
  const next: KeyframeTrackMap = {};
  for (const [prop, list] of Object.entries(keyframes) as Array<[KeyframeProperty, KeyframePoint[] | undefined]>) {
    if (!list || list.length === 0) continue;
    const remaining = list.filter((pt) => Math.abs(pt.timeSec - timeSec) > toleranceSec);
    if (remaining.length > 0) next[prop] = sortKeyframes(remaining);
  }
  return Object.keys(next).length === 0 ? undefined : next;
}

export function findAdjacentKeyframeTimes(
  keyframes: KeyframeTrackMap | undefined,
  property: KeyframeProperty,
  localTimeSec: number,
  toleranceSec = KEYFRAME_EPSILON_SEC
): { prev: KeyframePoint | null; current: KeyframePoint | null; next: KeyframePoint | null } {
  const points = sortKeyframes(keyframes?.[property]);
  let prev: KeyframePoint | null = null;
  let current: KeyframePoint | null = null;
  let next: KeyframePoint | null = null;

  for (const pt of points) {
    if (Math.abs(pt.timeSec - localTimeSec) <= toleranceSec) {
      current = pt;
    } else if (pt.timeSec < localTimeSec - toleranceSec) {
      prev = pt;
    } else if (pt.timeSec > localTimeSec + toleranceSec && !next) {
      next = pt;
    }
  }
  return { prev, current, next };
}

/**
 * Returns deduplicated sorted marker timestamps (local offset seconds) across all properties,
 * used to render diamond keyframe markers on the timeline track.
 */
export function collectAllKeyframeTimes(
  keyframes: KeyframeTrackMap | undefined,
  mergeToleranceSec = 0.05
): Array<{ timeSec: number; properties: KeyframeProperty[]; easing: KeyframeEasing }> {
  if (!keyframes) return [];
  const raw: Array<{ timeSec: number; property: KeyframeProperty; easing: KeyframeEasing }> = [];
  for (const [prop, list] of Object.entries(keyframes) as Array<[KeyframeProperty, KeyframePoint[] | undefined]>) {
    if (!list) continue;
    for (const pt of sortKeyframes(list)) {
      raw.push({ timeSec: pt.timeSec, property: prop, easing: pt.easing });
    }
  }
  raw.sort((a, b) => a.timeSec - b.timeSec);

  const groups: Array<{ timeSec: number; properties: KeyframeProperty[]; easing: KeyframeEasing }> = [];
  for (const entry of raw) {
    const last = groups[groups.length - 1];
    if (last && Math.abs(last.timeSec - entry.timeSec) <= mergeToleranceSec) {
      if (!last.properties.includes(entry.property)) last.properties.push(entry.property);
    } else {
      groups.push({
        timeSec: round3(entry.timeSec),
        properties: [entry.property],
        easing: entry.easing
      });
    }
  }
  return groups;
}

export function evaluateAnimatedMask(
  mask: MaskConfig | undefined,
  keyframes: KeyframeTrackMap | undefined,
  localTimeSec: number
): MaskConfig | undefined {
  if (!mask || mask.shape === 'none') return mask;
  const x = Math.max(0, Math.min(1, evaluateKeyframeValue(keyframes, 'maskX', localTimeSec, mask.x)));
  const y = Math.max(0, Math.min(1, evaluateKeyframeValue(keyframes, 'maskY', localTimeSec, mask.y)));
  const baseScale = evaluateKeyframeValue(keyframes, 'maskScale', localTimeSec, 1);
  const ratio = hasKeyframesForProperty(keyframes, 'maskScale') ? baseScale : 1;
  const feather = Math.max(
    0,
    Math.min(100, evaluateKeyframeValue(keyframes, 'maskFeather', localTimeSec, mask.feather))
  );

  return {
    ...mask,
    x,
    y,
    scaleX: Math.max(0.05, Math.min(2.5, mask.scaleX * ratio)),
    scaleY: Math.max(0.05, Math.min(2.5, mask.scaleY * ratio)),
    feather
  };
}

export interface EvaluatedTimelineItemState {
  scale: number;
  panX: number;
  panY: number;
  rotation: number;
  opacity: number;
  volume: number;
  mask?: MaskConfig;
}

export function evaluateTimelineItemKeyframes(
  item: TimelineItem,
  localTimeSec: number
): EvaluatedTimelineItemState {
  const kf = item.keyframes;
  const baseOpacity = item.opacity ?? 1;
  return {
    scale: Math.max(0.2, Math.min(4, evaluateKeyframeValue(kf, 'scale', localTimeSec, item.scale || 1))),
    panX: Math.max(-100, Math.min(100, evaluateKeyframeValue(kf, 'x', localTimeSec, item.panX ?? 0))),
    panY: Math.max(-100, Math.min(100, evaluateKeyframeValue(kf, 'y', localTimeSec, item.panY ?? 0))),
    rotation: evaluateKeyframeValue(kf, 'rotation', localTimeSec, item.rotation || 0),
    opacity: Math.max(0, Math.min(1, evaluateKeyframeValue(kf, 'opacity', localTimeSec, baseOpacity))),
    volume: Math.max(0, Math.min(2, evaluateKeyframeValue(kf, 'volume', localTimeSec, item.volume))),
    mask: evaluateAnimatedMask(item.mask, kf, localTimeSec)
  };
}

export interface EvaluatedOverlayState {
  x: number;
  y: number;
  widthPct: number;
  rotation: number;
  opacity: number;
  volume: number;
  mask?: MaskConfig;
}

export function evaluateOverlayItemKeyframes(
  overlay: OverlayItem,
  localTimeSec: number
): EvaluatedOverlayState {
  const kf = overlay.keyframes;
  const baseWidthPct = overlay.widthPct;
  const hasScale = hasKeyframesForProperty(kf, 'scale');
  const scaleFactor = hasScale
    ? Math.max(0.15, Math.min(3.5, evaluateKeyframeValue(kf, 'scale', localTimeSec, 1)))
    : 1;
  const animatedWidthPct = hasKeyframesForProperty(kf, 'widthPct')
    ? evaluateKeyframeValue(kf, 'widthPct', localTimeSec, baseWidthPct)
    : baseWidthPct * scaleFactor;

  return {
    x: Math.max(-0.5, Math.min(1.5, evaluateKeyframeValue(kf, 'x', localTimeSec, overlay.x))),
    y: Math.max(-0.5, Math.min(1.5, evaluateKeyframeValue(kf, 'y', localTimeSec, overlay.y))),
    widthPct: Math.max(0.05, Math.min(1.5, animatedWidthPct)),
    rotation: evaluateKeyframeValue(kf, 'rotation', localTimeSec, overlay.rotation ?? 0),
    opacity: Math.max(0, Math.min(1, evaluateKeyframeValue(kf, 'opacity', localTimeSec, overlay.opacity))),
    volume: Math.max(0, Math.min(2, evaluateKeyframeValue(kf, 'volume', localTimeSec, overlay.volume ?? 0.75))),
    mask: evaluateAnimatedMask(overlay.mask, kf, localTimeSec)
  };
}
