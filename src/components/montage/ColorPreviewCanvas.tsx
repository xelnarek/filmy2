import React, { useEffect, useRef } from 'react';
import type {
  BlendMode,
  ChromaKeyConfig,
  ColorAdjustments,
  MaskConfig
} from '../../types/project';
import type { ParsedCubeLut } from '../../core/lutParser';
import { blendModeToCssMixBlend } from '../../core/compositingEngine';
import {
  acquireSharedPreviewColorGrader,
  releaseSharedPreviewColorGrader,
  type WebglColorGrader
} from '../../core/webglColorGrader';

interface ColorPreviewCanvasProps {
  sourceRef: React.RefObject<HTMLVideoElement | HTMLImageElement | null>;
  activeSourceUrl: string;
  clipType: 'video' | 'image';
  grade: ColorAdjustments;
  itemOverride?: Partial<ColorAdjustments>;
  lut: ParsedCubeLut | null;
  lutStrength: number;
  timeSec: number;
  isPlaying: boolean;
  fitClass: string;
  transformStyle: string;
  opacity: number;
  blendMode?: BlendMode;
  blendStrength?: number;
  chromaKey?: ChromaKeyConfig | null;
  mask?: MaskConfig | null;
  bypassGrade?: boolean;
  onWebglStateChange?: (ready: boolean) => void;
}

/**
 * Lightweight synchronized WebGL canvas overlay for preview color grading, 3D LUTs,
 * Chroma Key, and feathered Masks. Reuses the single shared preview WebGL context
 * (never allocates a context per frame) and yields cleanly on fallback/context loss.
 */
export function ColorPreviewCanvas({
  sourceRef,
  activeSourceUrl,
  clipType,
  grade,
  itemOverride,
  lut,
  lutStrength,
  timeSec,
  isPlaying,
  fitClass,
  transformStyle,
  opacity,
  blendMode = 'normal',
  blendStrength = 100,
  chromaKey = null,
  mask = null,
  bypassGrade = false,
  onWebglStateChange
}: ColorPreviewCanvasProps) {
  const displayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const graderRef = useRef<WebglColorGrader | null>(null);

  useEffect(() => {
    const grader = acquireSharedPreviewColorGrader();
    graderRef.current = grader;
    onWebglStateChange?.(Boolean(grader && grader.backend !== 'canvas2d'));
    return () => {
      graderRef.current = null;
      releaseSharedPreviewColorGrader();
    };
  }, [onWebglStateChange]);

  useEffect(() => {
    let rafId = 0;
    let cancelled = false;

    const drawOnce = () => {
      if (cancelled) return;
      const grader = graderRef.current;
      const outCanvas = displayCanvasRef.current;
      const srcEl = sourceRef.current;
      if (!grader || !outCanvas || !srcEl || grader.backend === 'canvas2d') {
        onWebglStateChange?.(false);
        return;
      }

      let srcW = 0;
      let srcH = 0;
      if (clipType === 'video' && srcEl instanceof HTMLVideoElement) {
        if (srcEl.readyState < 2) {
          onWebglStateChange?.(false);
          return;
        }
        srcW = srcEl.videoWidth;
        srcH = srcEl.videoHeight;
      } else if (srcEl instanceof HTMLImageElement) {
        if (!srcEl.complete || srcEl.naturalWidth <= 0) {
          onWebglStateChange?.(false);
          return;
        }
        srcW = srcEl.naturalWidth;
        srcH = srcEl.naturalHeight;
      }
      if (srcW <= 0 || srcH <= 0) return;

      // Cap live preview grading surface at 1280px long side for smooth mobile 60 FPS playback;
      // export always grades at full target resolution (up to 4K).
      const maxEdge = 1280;
      const scale = Math.min(1, maxEdge / Math.max(srcW, srcH));
      const tw = Math.max(2, Math.round(srcW * scale));
      const th = Math.max(2, Math.round(srcH * scale));

      const ok = grader.render({
        source: srcEl,
        width: tw,
        height: th,
        grade,
        itemOverride,
        lut,
        lutStrength,
        timeSec,
        chromaKey,
        mask,
        bypassGrade
      });
      if (!ok) {
        onWebglStateChange?.(false);
        return;
      }

      if (outCanvas.width !== tw || outCanvas.height !== th) {
        outCanvas.width = tw;
        outCanvas.height = th;
      }
      const ctx2d = outCanvas.getContext('2d');
      if (!ctx2d) {
        onWebglStateChange?.(false);
        return;
      }
      ctx2d.clearRect(0, 0, tw, th);
      ctx2d.drawImage(grader.canvas as CanvasImageSource, 0, 0, tw, th);
      onWebglStateChange?.(true);
    };

    const loop = () => {
      if (cancelled) return;
      drawOnce();
      if (isPlaying && clipType === 'video') {
        rafId = requestAnimationFrame(loop);
      }
    };

    loop();

    const el = sourceRef.current;
    const onMediaReady = () => drawOnce();
    if (el && clipType === 'video') {
      el.addEventListener('seeked', onMediaReady);
      el.addEventListener('loadeddata', onMediaReady);
    } else if (el && clipType === 'image') {
      el.addEventListener('load', onMediaReady);
    }

    return () => {
      cancelled = true;
      if (rafId) cancelAnimationFrame(rafId);
      if (el && clipType === 'video') {
        el.removeEventListener('seeked', onMediaReady);
        el.removeEventListener('loadeddata', onMediaReady);
      } else if (el && clipType === 'image') {
        el.removeEventListener('load', onMediaReady);
      }
    };
  }, [
    sourceRef,
    activeSourceUrl,
    clipType,
    grade,
    itemOverride,
    lut,
    lutStrength,
    timeSec,
    isPlaying,
    chromaKey,
    mask,
    bypassGrade,
    onWebglStateChange
  ]);

  const effectiveOpacity =
    blendMode !== 'normal' ? opacity * (Math.max(0, Math.min(100, blendStrength)) / 100) : opacity;

  return (
    <canvas
      ref={displayCanvasRef}
      aria-hidden="true"
      className={`absolute inset-0 z-[15] w-full h-full ${fitClass} pointer-events-none select-none`}
      style={{
        transform: transformStyle,
        opacity: effectiveOpacity,
        mixBlendMode: blendModeToCssMixBlend(blendMode)
      }}
    />
  );
}
