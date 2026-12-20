import React, { useRef, useState } from 'react';
import { RotateCw } from 'lucide-react';

export interface TransformHandlesProps {
  /** Normalized center position (0..1) inside the preview frame. */
  x: number;
  y: number;
  /** Width fraction (0.1..1.0) of preview frame. */
  widthPct: number;
  /** Current rotation angle in degrees (-180..180). */
  rotationDeg: number;
  /** Label shown in tooltip & aria-labels. */
  label: string;
  /** Reference container rect provider. */
  frameBoxRef: React.RefObject<HTMLDivElement | null>;
  /** Called during/at end of scale drag. */
  onScaleChange: (nextWidthPct: number) => void;
  /** Called during/at end of rotation drag. */
  onRotationChange: (nextRotationDeg: number) => void;
  /** Optional subtitle font-size scaling callback (if omitted, uses widthPct). */
  isSubtitle?: boolean;
}

type HandleMode = 'scale' | 'rotate';

/**
 * Interactive corner-scale, top-rotation knob, and center dot rendered over the selected
 * V2 overlay (PiP, sticker, lower third) or subtitle in MontagePreviewStage.
 */
export function PreviewTransformHandles({
  x,
  y,
  widthPct,
  rotationDeg,
  label,
  frameBoxRef,
  onScaleChange,
  onRotationChange,
  isSubtitle = false
}: TransformHandlesProps) {
  const [activeMode, setActiveMode] = useState<HandleMode | null>(null);
  const dragRef = useRef<{
    mode: HandleMode;
    centerX: number;
    centerY: number;
    startDist: number;
    startWidthPct: number;
    startAngleDeg: number;
    startRotationDeg: number;
  } | null>(null);

  const beginHandle = (e: React.PointerEvent<HTMLButtonElement>, mode: HandleMode) => {
    e.stopPropagation();
    const boxRect = frameBoxRef.current?.getBoundingClientRect();
    if (!boxRect || boxRect.width <= 0 || boxRect.height <= 0) return;

    const centerX = boxRect.left + boxRect.width * x;
    const centerY = boxRect.top + boxRect.height * y;
    const dx = e.clientX - centerX;
    const dy = e.clientY - centerY;
    const startDist = Math.max(18, Math.hypot(dx, dy));
    const startAngleDeg = (Math.atan2(dy, dx) * 180) / Math.PI;

    dragRef.current = {
      mode,
      centerX,
      centerY,
      startDist,
      startWidthPct: widthPct,
      startAngleDeg,
      startRotationDeg: rotationDeg
    };
    setActiveMode(mode);
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  const moveHandle = (e: React.PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    e.stopPropagation();
    const dx = e.clientX - drag.centerX;
    const dy = e.clientY - drag.centerY;

    if (drag.mode === 'scale') {
      const dist = Math.max(12, Math.hypot(dx, dy));
      const ratio = dist / drag.startDist;
      const clamped = Math.max(0.12, Math.min(0.98, Math.round(drag.startWidthPct * ratio * 1000) / 1000));
      onScaleChange(clamped);
    } else {
      const currentAngle = (Math.atan2(dy, dx) * 180) / Math.PI;
      let nextRot = drag.startRotationDeg + (currentAngle - drag.startAngleDeg);
      // Normalize to -180..180 and softly snap near 0 / ±90 / ±180
      while (nextRot > 180) nextRot -= 360;
      while (nextRot < -180) nextRot += 360;
      for (const cardinal of [-180, -90, 0, 90, 180]) {
        if (Math.abs(nextRot - cardinal) <= 3.5) {
          nextRot = cardinal;
          break;
        }
      }
      onRotationChange(Math.round(nextRot));
    }
  };

  const endHandle = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!dragRef.current) return;
    e.stopPropagation();
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    dragRef.current = null;
    setActiveMode(null);
  };

  const cornerClass =
    'absolute w-4 h-4 rounded-full bg-white border-2 border-[#D6A75F] shadow-[0_1px_6px_rgba(0,0,0,0.65)] touch-none cursor-nwse-resize z-50 hover:scale-125 transition-transform';

  return (
    <>
      {/* Center crosshair dot */}
      <span
        aria-hidden="true"
        className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-2 h-2 rounded-full bg-[#D6A75F] ring-2 ring-black/60 pointer-events-none z-50"
      />

      {/* Top rotation handle */}
      <div className="absolute left-1/2 -top-7 -translate-x-1/2 flex flex-col items-center z-50">
        <button
          type="button"
          onPointerDown={(e) => beginHandle(e, 'rotate')}
          onPointerMove={moveHandle}
          onPointerUp={endHandle}
          onPointerCancel={endHandle}
          onClick={(e) => e.stopPropagation()}
          title={`Obróć: ${label}`}
          aria-label={`Obróć: ${label}`}
          className="w-5 h-5 rounded-full bg-[#D6A75F] border border-white text-[#1D160D] flex items-center justify-center shadow-[0_2px_6px_rgba(0,0,0,0.6)] cursor-grab active:cursor-grabbing touch-none"
        >
          <RotateCw className="w-2.5 h-2.5 stroke-[2.5]" />
        </button>
        <span className="w-px h-2 bg-[#D6A75F]/80 pointer-events-none" />
      </div>

      {/* Corner scale handles */}
      <button
        type="button"
        onPointerDown={(e) => beginHandle(e, 'scale')}
        onPointerMove={moveHandle}
        onPointerUp={endHandle}
        onPointerCancel={endHandle}
        onClick={(e) => e.stopPropagation()}
        title={isSubtitle ? `Skaluj napis: ${label}` : `Zmień rozmiar: ${label}`}
        aria-label={`Skaluj lewy górny róg: ${label}`}
        className={`${cornerClass} -top-2 -left-2`}
      />
      <button
        type="button"
        onPointerDown={(e) => beginHandle(e, 'scale')}
        onPointerMove={moveHandle}
        onPointerUp={endHandle}
        onPointerCancel={endHandle}
        onClick={(e) => e.stopPropagation()}
        title={isSubtitle ? `Skaluj napis: ${label}` : `Zmień rozmiar: ${label}`}
        aria-label={`Skaluj prawy górny róg: ${label}`}
        className={`${cornerClass} -top-2 -right-2 cursor-nesw-resize`}
      />
      <button
        type="button"
        onPointerDown={(e) => beginHandle(e, 'scale')}
        onPointerMove={moveHandle}
        onPointerUp={endHandle}
        onPointerCancel={endHandle}
        onClick={(e) => e.stopPropagation()}
        title={isSubtitle ? `Skaluj napis: ${label}` : `Zmień rozmiar: ${label}`}
        aria-label={`Skaluj lewy dolny róg: ${label}`}
        className={`${cornerClass} -bottom-2 -left-2 cursor-nesw-resize`}
      />
      <button
        type="button"
        onPointerDown={(e) => beginHandle(e, 'scale')}
        onPointerMove={moveHandle}
        onPointerUp={endHandle}
        onPointerCancel={endHandle}
        onClick={(e) => e.stopPropagation()}
        title={isSubtitle ? `Skaluj napis: ${label}` : `Zmień rozmiar: ${label}`}
        aria-label={`Skaluj prawy dolny róg: ${label}`}
        className={`${cornerClass} -bottom-2 -right-2`}
      />

      {/* Live readout chip while transforming */}
      {activeMode && (
        <div
          aria-live="polite"
          className="absolute -bottom-7 left-1/2 -translate-x-1/2 whitespace-nowrap px-1.5 py-0.5 rounded bg-black/85 border border-[#D6A75F]/50 font-mono tabular-nums text-[10px] text-[#F4CC86] pointer-events-none z-50"
        >
          {activeMode === 'rotate' ? `${rotationDeg}°` : `${Math.round(widthPct * 100)}%`}
        </div>
      )}
    </>
  );
}
