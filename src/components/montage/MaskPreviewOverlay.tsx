import React, { useRef } from 'react';
import { RotateCw } from 'lucide-react';
import type { MaskConfig } from '../../types/project';

interface MaskPreviewOverlayProps {
  mask: MaskConfig;
  frameBoxRef: React.RefObject<HTMLDivElement | null>;
  onUpdateMask: (patch: Partial<MaskConfig>) => void;
}

/**
 * Interactive dashed vector outline rendered on the preview stage when editing a mask.
 * Automatically hidden during playback and never rendered into video exports.
 */
export function MaskPreviewOverlay({
  mask,
  frameBoxRef,
  onUpdateMask
}: MaskPreviewOverlayProps) {
  const dragRef = useRef<{
    mode: 'move' | 'scale' | 'rotate';
    startX: number;
    startY: number;
    baseX: number;
    baseY: number;
    baseScaleX: number;
    baseScaleY: number;
    baseRot: number;
    centerX: number;
    centerY: number;
    startAngle: number;
    rectW: number;
    rectH: number;
  } | null>(null);

  if (!mask || mask.shape === 'none') return null;

  const begin = (e: React.PointerEvent<HTMLElement>, mode: 'move' | 'scale' | 'rotate') => {
    e.stopPropagation();
    const rect = frameBoxRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    const centerX = rect.left + mask.x * rect.width;
    const centerY = rect.top + mask.y * rect.height;
    dragRef.current = {
      mode,
      startX: e.clientX,
      startY: e.clientY,
      baseX: mask.x,
      baseY: mask.y,
      baseScaleX: mask.scaleX,
      baseScaleY: mask.scaleY,
      baseRot: mask.rotation,
      centerX,
      centerY,
      startAngle: (Math.atan2(e.clientY - centerY, e.clientX - centerX) * 180) / Math.PI,
      rectW: rect.width,
      rectH: rect.height
    };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  const move = (e: React.PointerEvent<HTMLElement>) => {
    const d = dragRef.current;
    if (!d) return;
    e.stopPropagation();
    if (d.mode === 'move') {
      const nx = Math.max(0, Math.min(1, d.baseX + (e.clientX - d.startX) / d.rectW));
      const ny = Math.max(0, Math.min(1, d.baseY + (e.clientY - d.startY) / d.rectH));
      onUpdateMask({ x: Math.round(nx * 1000) / 1000, y: Math.round(ny * 1000) / 1000 });
    } else if (d.mode === 'scale') {
      const dx = ((e.clientX - d.startX) * 2) / d.rectW;
      const dy = ((e.clientY - d.startY) * 2) / d.rectH;
      onUpdateMask({
        scaleX: Math.max(0.1, Math.min(1.8, Math.round((d.baseScaleX + dx) * 100) / 100)),
        scaleY: Math.max(0.1, Math.min(1.8, Math.round((d.baseScaleY + dy) * 100) / 100))
      });
    } else {
      const angle = (Math.atan2(e.clientY - d.centerY, e.clientX - d.centerX) * 180) / Math.PI;
      let nextRot = d.baseRot + (angle - d.startAngle);
      while (nextRot > 180) nextRot -= 360;
      while (nextRot < -180) nextRot += 360;
      if (Math.abs(nextRot) <= 3) nextRot = 0;
      onUpdateMask({ rotation: Math.round(nextRot) });
    }
  };

  const end = (e: React.PointerEvent<HTMLElement>) => {
    if (!dragRef.current) return;
    e.stopPropagation();
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    dragRef.current = null;
  };

  const isLinear = mask.shape === 'linear';
  const wPct = isLinear ? 140 : Math.max(8, Math.min(180, mask.scaleX * 100));
  const hPct =
    isLinear
      ? 0
      : mask.shape === 'strip'
        ? mask.scaleY * 36
        : mask.shape === 'mirror'
          ? mask.scaleY * 55
          : Math.max(8, Math.min(180, mask.scaleY * 100));

  return (
    <div
      aria-label="Uchwyty maski na podglądzie"
      className="absolute inset-0 z-30 pointer-events-none overflow-hidden"
    >
      <div
        onPointerDown={(e) => begin(e, 'move')}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
        style={{
          left: `${mask.x * 100}%`,
          top: `${mask.y * 100}%`,
          width: `${wPct}%`,
          height: isLinear ? '2px' : `${hPct}%`,
          transform: `translate(-50%, -50%) rotate(${mask.rotation}deg)`,
          borderRadius: mask.shape === 'circle' ? '50%' : mask.shape === 'rect' ? `${Math.round(mask.cornerRadius * 0.4)}px` : '0px'
        }}
        className={`pointer-events-auto absolute cursor-move touch-none ${
          isLinear
            ? 'bg-[#2DD4DF] shadow-[0_0_8px_rgba(45,212,223,0.75)]'
            : 'border-[1.5px] border-dashed border-[#2DD4DF] bg-[#00C2CB]/[0.06] shadow-[0_0_0_1px_rgba(0,0,0,0.45)]'
        }`}
      >
        {/* Center drag handle */}
        <span
          aria-hidden="true"
          className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-2.5 h-2.5 rounded-full bg-[#2DD4DF] border border-[#071618] pointer-events-none"
        />

        {/* Rotation knob */}
        <button
          type="button"
          onPointerDown={(e) => begin(e, 'rotate')}
          onPointerMove={move}
          onPointerUp={end}
          onPointerCancel={end}
          aria-label="Obróć maskę"
          title="Obróć maskę"
          className="absolute left-1/2 -top-6 -translate-x-1/2 w-5 h-5 rounded-full bg-[#00C2CB] border border-white text-[#071618] flex items-center justify-center cursor-grab active:cursor-grabbing touch-none"
        >
          <RotateCw className="w-2.5 h-2.5 stroke-[2.4]" />
        </button>

        {/* Bottom-right scale handle */}
        {!isLinear && (
          <button
            type="button"
            onPointerDown={(e) => begin(e, 'scale')}
            onPointerMove={move}
            onPointerUp={end}
            onPointerCancel={end}
            aria-label="Skaluj maskę"
            title="Przeciągnij, aby zmienić rozmiar maski"
            className="absolute -bottom-2 -right-2 w-4 h-4 rounded-full bg-white border-2 border-[#00C2CB] cursor-nwse-resize touch-none"
          />
        )}
      </div>
    </div>
  );
}
