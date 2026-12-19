/**
 * Pure immutable Storyboard editing helpers for Smart Montage plans.
 * Supports reordering, "Inny moment" (next best non-overlapping window),
 * clip swapping, and skip/restore without touching the main timeline until applied.
 */

import type { MediaClip } from '../types/project.ts';
import type {
  SmartMontageClipVisualInsight,
  SmartMontagePlan
} from './smartMontage.ts';
import {
  pickNextBestNonOverlappingWindow,
  scoreClipCandidateWindows
} from './smartMontageScoring.ts';
import type { TimeRangeSec } from './silenceDetector.ts';

function normalizeFirstTransition(plan: SmartMontagePlan, nextClips: SmartMontagePlan['clips']): SmartMontagePlan {
  const firstActiveIdx = nextClips.findIndex((c) => !c.skipped);
  return {
    ...plan,
    clips: nextClips.map((c, idx) => ({
      ...c,
      transitionIn: idx === firstActiveIdx ? 'cut' : c.transitionIn
    }))
  };
}

export function moveStoryboardClip(
  plan: SmartMontagePlan,
  index: number,
  delta: -1 | 1
): SmartMontagePlan {
  const target = index + delta;
  if (index < 0 || index >= plan.clips.length || target < 0 || target >= plan.clips.length) {
    return plan;
  }
  const next = [...plan.clips];
  const [moved] = next.splice(index, 1);
  next.splice(target, 0, moved);
  return normalizeFirstTransition(plan, next);
}

export function toggleSkipStoryboardClip(
  plan: SmartMontagePlan,
  index: number
): SmartMontagePlan {
  const item = plan.clips[index];
  if (!item) return plan;
  const activeCount = plan.clips.filter((c) => !c.skipped).length;
  // Never let the user skip the very last remaining active shot
  if (!item.skipped && activeCount <= 1) return plan;

  const next = plan.clips.map((c, idx) =>
    idx === index ? { ...c, skipped: !c.skipped } : c
  );
  return normalizeFirstTransition(plan, next);
}

export function replaceStoryboardClip(
  plan: SmartMontagePlan,
  index: number,
  newClip: MediaClip
): SmartMontagePlan {
  const item = plan.clips[index];
  if (!item) return plan;

  const desiredLen = Math.max(0.8, item.sourceEnd - item.sourceStart);
  const newDur = Math.max(0.8, newClip.duration || desiredLen);
  const cutLen = newClip.type === 'image' ? Math.min(60, desiredLen) : Math.min(newDur, desiredLen);
  const start = newClip.type === 'video' && newDur > cutLen + 0.8 ? 0.35 : 0;
  const end = Math.round(Math.min(newClip.type === 'image' ? 60 : newDur, start + cutLen) * 1000) / 1000;

  const next = plan.clips.map((c, idx) =>
    idx === index
      ? {
          ...c,
          clipId: newClip.id,
          sourceStart: Math.round(start * 1000) / 1000,
          sourceEnd: end,
          speed: newClip.type === 'image' ? 1 : c.speed,
          reason: `Podmieniono na „${newClip.name}”`,
          reasonTag: newClip.isFavorite ? ('Ulubione' as const) : ('Narracja' as const)
        }
      : c
  );
  return normalizeFirstTransition(plan, next);
}

export function shiftStoryboardClipMoment(
  plan: SmartMontagePlan,
  index: number,
  clip: MediaClip,
  options?: {
    visualInsight?: SmartMontageClipVisualInsight;
    speechSegments?: readonly TimeRangeSec[];
    trimSilence?: boolean;
  }
): SmartMontagePlan {
  const item = plan.clips[index];
  if (!item || clip.type !== 'video') return plan;

  const cutLen = Math.max(0.8, item.sourceEnd - item.sourceStart);
  const windows = scoreClipCandidateWindows({
    clip,
    targetDurationSec: cutLen,
    targetAspectRatio: plan.aspectRatio,
    bestVisualTimeSec: options?.visualInsight?.bestTimeSec,
    visualScore: options?.visualInsight?.score,
    windowSamples: options?.visualInsight?.samples,
    speechSegments: options?.speechSegments,
    trimSilence: options?.trimSilence ?? true
  });

  // Exclude every range already used for this clip (including the current one)
  const excludedRanges: TimeRangeSec[] = plan.clips
    .filter((c, idx) => !c.skipped && c.clipId === clip.id && (idx === index || true))
    .map((c) => ({ start: c.sourceStart, end: c.sourceEnd }));

  const picked = pickNextBestNonOverlappingWindow(
    windows,
    excludedRanges,
    item.sourceStart,
    clip.duration || cutLen,
    cutLen
  );
  if (!picked) return plan;

  const next = plan.clips.map((c, idx) =>
    idx === index
      ? {
          ...c,
          sourceStart: picked.startSec,
          sourceEnd: picked.endSec,
          reason: 'Wybrano kolejne najlepsze ujęcie w klipie',
          reasonTag: picked.tags[0] || c.reasonTag || 'Ostry kadr'
        }
      : c
  );
  return normalizeFirstTransition(plan, next);
}

const STORYBOARD_TRANSITION_CYCLE = [
  'cut',
  'dissolve',
  'fade',
  'light_leak',
  'dip_black'
] as const;

export function cycleStoryboardTransition(
  plan: SmartMontagePlan,
  index: number
): SmartMontagePlan {
  const item = plan.clips[index];
  if (!item) return plan;
  const firstActiveIdx = plan.clips.findIndex((c) => !c.skipped);
  if (index === firstActiveIdx) return plan;

  const curIdx = STORYBOARD_TRANSITION_CYCLE.indexOf(
    item.transitionIn as (typeof STORYBOARD_TRANSITION_CYCLE)[number]
  );
  const nextTrans =
    STORYBOARD_TRANSITION_CYCLE[(curIdx + 1) % STORYBOARD_TRANSITION_CYCLE.length];

  const next = plan.clips.map((c, idx) =>
    idx === index
      ? {
          ...c,
          transitionIn: nextTrans,
          transitionDuration: nextTrans === 'cut' ? 0.3 : c.transitionDuration || 0.45
        }
      : c
  );
  return normalizeFirstTransition(plan, next);
}

export function updateStoryboardClipSpeed(
  plan: SmartMontagePlan,
  index: number,
  speed: number,
  clipType?: 'video' | 'image' | 'audio'
): SmartMontagePlan {
  const item = plan.clips[index];
  if (!item || clipType === 'image') return plan;
  const clamped = Math.max(0.25, Math.min(4.0, Math.round(speed * 100) / 100));
  const next = plan.clips.map((c, idx) =>
    idx === index
      ? {
          ...c,
          speed: clamped
        }
      : c
  );
  return normalizeFirstTransition(plan, next);
}

