import type { TransitionType } from '../types/project.ts';

export interface TransitionFrameVisual {
  opacity: number;
  transform: string;
  filter: string;
  clipPath?: string;
  zIndex: number;
}

export interface TransitionPreviewState {
  progress: number;
  type: TransitionType;
  clipA: TransitionFrameVisual;
  clipB: TransitionFrameVisual;
  overlayColor?: string;
}

/**
 * Computes deterministic visual transforms for a 2-clip transition preview.
 * progress is normalized between 0 (fully on Clip A) and 1 (fully on Clip B).
 */
export function getTransitionPreviewFrames(
  type: TransitionType,
  progress: number
): TransitionPreviewState {
  const p = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0));
  // Smooth cubic ease-in-out
  const smooth = p * p * (3 - 2 * p);

  const defaultClipA: TransitionFrameVisual = {
    opacity: 1,
    transform: 'none',
    filter: 'none',
    zIndex: 1
  };
  const defaultClipB: TransitionFrameVisual = {
    opacity: 1,
    transform: 'none',
    filter: 'none',
    zIndex: 2
  };

  switch (type) {
    case 'cut': {
      const isPastCut = p >= 0.5;
      return {
        progress: p,
        type,
        clipA: { ...defaultClipA, opacity: isPastCut ? 0 : 1, zIndex: 1 },
        clipB: { ...defaultClipB, opacity: isPastCut ? 1 : 0, zIndex: 2 }
      };
    }

    case 'fade':
    case 'dissolve': {
      return {
        progress: p,
        type,
        clipA: { ...defaultClipA, opacity: 1 - smooth, zIndex: 1 },
        clipB: { ...defaultClipB, opacity: smooth, zIndex: 2 }
      };
    }

    case 'zoom': {
      const scaleA = 1 + smooth * 0.35;
      const scaleB = 0.8 + smooth * 0.2;
      return {
        progress: p,
        type,
        clipA: {
          ...defaultClipA,
          opacity: Math.max(0, 1 - smooth * 1.1),
          transform: `scale(${scaleA.toFixed(3)})`,
          zIndex: 1
        },
        clipB: {
          ...defaultClipB,
          opacity: Math.min(1, smooth * 1.2),
          transform: `scale(${scaleB.toFixed(3)})`,
          zIndex: 2
        }
      };
    }

    case 'slide': {
      const shiftA = -smooth * 100;
      const shiftB = (1 - smooth) * 100;
      return {
        progress: p,
        type,
        clipA: {
          ...defaultClipA,
          transform: `translateX(${shiftA.toFixed(2)}%)`,
          zIndex: 1
        },
        clipB: {
          ...defaultClipB,
          transform: `translateX(${shiftB.toFixed(2)}%)`,
          zIndex: 2
        }
      };
    }

    case 'wipe': {
      const wipePct = smooth * 100;
      return {
        progress: p,
        type,
        clipA: { ...defaultClipA, zIndex: 1 },
        clipB: {
          ...defaultClipB,
          clipPath: `inset(0 0 0 ${Math.max(0, 100 - wipePct).toFixed(1)}%)`,
          zIndex: 2
        }
      };
    }

    case 'blur': {
      const blurA = smooth * 16;
      const blurB = (1 - smooth) * 16;
      return {
        progress: p,
        type,
        clipA: {
          ...defaultClipA,
          opacity: 1 - smooth,
          filter: blurA > 0.5 ? `blur(${blurA.toFixed(1)}px)` : 'none',
          zIndex: 1
        },
        clipB: {
          ...defaultClipB,
          opacity: smooth,
          filter: blurB > 0.5 ? `blur(${blurB.toFixed(1)}px)` : 'none',
          zIndex: 2
        }
      };
    }

    case 'dip_black': {
      const dipPeak = p < 0.5 ? p * 2 : (1 - p) * 2;
      const isPastHalf = p >= 0.5;
      return {
        progress: p,
        type,
        clipA: { ...defaultClipA, opacity: isPastHalf ? 0 : 1, zIndex: 1 },
        clipB: { ...defaultClipB, opacity: isPastHalf ? 1 : 0, zIndex: 2 },
        overlayColor: `rgba(0, 0, 0, ${Math.min(1, dipPeak * 1.1).toFixed(3)})`
      };
    }

    case 'dip_white': {
      const dipPeak = p < 0.5 ? p * 2 : (1 - p) * 2;
      const isPastHalf = p >= 0.5;
      return {
        progress: p,
        type,
        clipA: { ...defaultClipA, opacity: isPastHalf ? 0 : 1, zIndex: 1 },
        clipB: { ...defaultClipB, opacity: isPastHalf ? 1 : 0, zIndex: 2 },
        overlayColor: `rgba(255, 255, 255, ${Math.min(1, dipPeak * 1.25).toFixed(3)})`
      };
    }

    case 'light_leak': {
      const dipPeak = p < 0.5 ? p * 2 : (1 - p) * 2;
      return {
        progress: p,
        type,
        clipA: { ...defaultClipA, opacity: 1 - smooth, zIndex: 1 },
        clipB: { ...defaultClipB, opacity: smooth, zIndex: 2 },
        overlayColor: `radial-gradient(circle at 60% 40%, rgba(251, 191, 36, ${(dipPeak * 0.85).toFixed(
          3
        )}), rgba(234, 88, 12, ${(dipPeak * 0.45).toFixed(3)}), transparent 70%)`
      };
    }

    default:
      return {
        progress: p,
        type,
        clipA: defaultClipA,
        clipB: defaultClipB
      };
  }
}

/**
 * Calculates timeline seek target and preview duration so the user can
 * play through the cut directly on the main preview stage.
 */
export function calculateTimelineTransitionScrub(
  itemTimelineStart: number,
  transitionDurationSec = 0.5,
  preRollSec = 0.8
): { seekTime: number; playDuration: number } {
  const safePre = Math.max(0.3, Math.min(2, preRollSec));
  const safeTrans = Math.max(0.2, Math.min(3, transitionDurationSec));
  const seekTime = Math.max(0, itemTimelineStart - safePre);
  const playDuration = safePre + safeTrans + 0.6;
  return { seekTime, playDuration };
}
