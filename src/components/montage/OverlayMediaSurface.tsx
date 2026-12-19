import React, { useRef, useState } from 'react';
import type { ChromaKeyConfig, ColorAdjustments, MaskConfig, MediaClip, OverlayItem } from '../../types/project';
import { requiresCompositingWebgl } from '../../core/compositingEngine';
import { ColorPreviewCanvas } from './ColorPreviewCanvas';

const NOOP_GRADE: ColorAdjustments = {
  brightness: 100,
  contrast: 100,
  saturation: 100,
  warmth: 0,
  vignette: 0,
  glow: 0
};

interface OverlayMediaSurfaceProps {
  overlay: OverlayItem;
  clip: MediaClip;
  src: string;
  isMuted: boolean;
  timeSec: number;
  isPlaying: boolean;
  effectiveMask?: MaskConfig | null;
  chromaKey?: ChromaKeyConfig | null;
  registerVideoRef: (id: string, el: HTMLVideoElement | null) => void;
}

/**
 * Renders a V2 PiP or B-roll media layer with optional live WebGL Chroma Key & feathered Mask
 * (matching the offline WebCodecs export shader pixel-for-pixel).
 */
export function OverlayMediaSurface({
  overlay,
  clip,
  src,
  isMuted,
  timeSec,
  isPlaying,
  effectiveMask,
  chromaKey,
  registerVideoRef
}: OverlayMediaSurfaceProps) {
  const imgRef = useRef<HTMLImageElement | null>(null);
  const vidRef = useRef<HTMLVideoElement | null>(null);
  const [webglReady, setWebglReady] = useState(false);

  const needsWebgl = requiresCompositingWebgl(chromaKey, effectiveMask);

  return (
    <div className="relative w-full h-full">
      {clip.type === 'image' ? (
        <img
          ref={imgRef}
          src={src}
          alt={overlay.name}
          draggable={false}
          className="w-full h-full object-cover pointer-events-none"
          style={{ opacity: needsWebgl && webglReady ? 0 : 1 }}
        />
      ) : (
        <video
          ref={(el) => {
            vidRef.current = el;
            registerVideoRef(overlay.id, el);
          }}
          src={src}
          playsInline
          preload="metadata"
          muted={isMuted || Boolean(overlay.muted)}
          className="w-full h-full object-cover pointer-events-none"
          style={{ opacity: needsWebgl && webglReady ? 0 : 1 }}
        />
      )}

      {needsWebgl && (clip.type === 'image' || clip.type === 'video') && (
        <ColorPreviewCanvas
          sourceRef={
            clip.type === 'image'
              ? (imgRef as React.RefObject<HTMLVideoElement | HTMLImageElement | null>)
              : (vidRef as React.RefObject<HTMLVideoElement | HTMLImageElement | null>)
          }
          activeSourceUrl={src}
          clipType={clip.type}
          grade={NOOP_GRADE}
          lut={null}
          lutStrength={0}
          timeSec={timeSec}
          isPlaying={isPlaying}
          fitClass="object-cover"
          transformStyle="none"
          opacity={1}
          chromaKey={chromaKey}
          mask={effectiveMask}
          bypassGrade={true}
          onWebglStateChange={setWebglReady}
        />
      )}
    </div>
  );
}
