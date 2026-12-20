import React, { useRef, useState } from 'react';
import { clampClipFade } from '../../core/timelineSnap';

interface ClipFadeHandlesProps {
  /** Total displayed clip/track duration in seconds. */
  durationSec: number;
  /** Current fade-in duration in seconds. */
  fadeInSec: number;
  /** Current fade-out duration in seconds. */
  fadeOutSec: number;
  /** Clip label for accessibility. */
  label: string;
  /** Accent color of the fade curve overlay. */
  accentColor?: string;
  /** Reference to the clip container element (to measure pixel width). */
  containerRef?: React.RefObject<HTMLDivElement | null>;
  /** Called during/at end of fade drag with clamped seconds. */
  onChangeFade: (fadeInSec: number, fadeOutSec: number, commit: boolean) => void;
}

/**
 * Upper-corner Fade In / Fade Out drag handles with a crisp diagonal fade envelope line.
 */
export function ClipFadeHandles({
  durationSec,
  fadeInSec,
  fadeOutSec,
  label,
  accentColor = '#F4CC86',
  onChangeFade
}: ClipFadeHandlesProps) {
  const [draggingEdge, setDraggingEdge] = useState<'in' | 'out' | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{
    edge: 'in' | 'out';
    startX: number;
    widthPx: number;
    baseFade: number;
    lastVal: number;
  } | null>(null);

  const safeDur = Math.max(0.2, durationSec || 1);
  const safeIn = clampClipFade(fadeInSec, safeDur);
  const safeOut = clampClipFade(fadeOutSec, safeDur);
  const inPct = (safeIn / safeDur) * 100;
  const outPct = (safeOut / safeDur) * 100;

  const begin = (e: React.PointerEvent<HTMLButtonElement>, edge: 'in' | 'out') => {
    e.stopPropagation();
    const widthPx = Math.max(40, rootRef.current?.getBoundingClientRect().width || 120);
    const baseFade = edge === 'in' ? safeIn : safeOut;
    dragRef.current = { edge, startX: e.clientX, widthPx, baseFade, lastVal: baseFade };
    setDraggingEdge(edge);
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  const move = (e: React.PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    e.stopPropagation();
    const dx = e.clientX - drag.startX;
    const deltaSec = (dx / drag.widthPx) * safeDur * (drag.edge === 'in' ? 1 : -1);
    const nextVal = clampClipFade(drag.baseFade + deltaSec, safeDur);
    drag.lastVal = nextVal;
    if (drag.edge === 'in') {
      onChangeFade(nextVal, safeOut, false);
    } else {
      onChangeFade(safeIn, nextVal, false);
    }
  };

  const end = (e: React.PointerEvent<HTMLButtonElement>, commit: boolean) => {
    const drag = dragRef.current;
    if (!drag) return;
    e.stopPropagation();
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    if (commit) {
      if (drag.edge === 'in') onChangeFade(drag.lastVal, safeOut, true);
      else onChangeFade(safeIn, drag.lastVal, true);
    }
    dragRef.current = null;
    setDraggingEdge(null);
  };

  return (
    <div ref={rootRef} className="absolute inset-0 pointer-events-none z-25">
      {/* Visible fade envelope SVG overlay */}
      {(inPct > 0.5 || outPct > 0.5) && (
        <svg
          aria-hidden="true"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          className="absolute inset-0 w-full h-full pointer-events-none"
        >
          {inPct > 0.5 && (
            <>
              <polygon points={`0,0 ${inPct},0 0,100`} fill="rgba(0,0,0,0.48)" />
              <line
                x1="0"
                y1="100"
                x2={inPct}
                y2="0"
                stroke={accentColor}
                strokeWidth="2"
                vectorEffect="non-scaling-stroke"
              />
            </>
          )}
          {outPct > 0.5 && (
            <>
              <polygon points={`100,0 ${100 - outPct},0 100,100`} fill="rgba(0,0,0,0.48)" />
              <line
                x1={100 - outPct}
                y1="0"
                x2="100"
                y2="100"
                stroke={accentColor}
                strokeWidth="2"
                vectorEffect="non-scaling-stroke"
              />
            </>
          )}
        </svg>
      )}

      {/* Upper-left Fade In handle */}
      <button
        type="button"
        title={`Zanikanie wejścia (Fade In): ${safeIn.toFixed(1)}s`}
        aria-label={`Fade In klipu ${label}`}
        onPointerDown={(e) => begin(e, 'in')}
        onPointerMove={move}
        onPointerUp={(e) => end(e, true)}
        onPointerCancel={(e) => end(e, false)}
        onClick={(e) => e.stopPropagation()}
        style={{ left: `calc(${Math.min(44, inPct)}% + 1px)` }}
        className={`pointer-events-auto absolute top-0.5 w-3 h-3 rounded-full border border-white/85 shadow-sm cursor-ew-resize touch-none transition-transform hover:scale-125 ${
          draggingEdge === 'in' ? 'scale-125 bg-white' : 'bg-[#0a0c0e]/85'
        }`}
      />

      {/* Upper-right Fade Out handle */}
      <button
        type="button"
        title={`Zanikanie wyjścia (Fade Out): ${safeOut.toFixed(1)}s`}
        aria-label={`Fade Out klipu ${label}`}
        onPointerDown={(e) => begin(e, 'out')}
        onPointerMove={move}
        onPointerUp={(e) => end(e, true)}
        onPointerCancel={(e) => end(e, false)}
        onClick={(e) => e.stopPropagation()}
        style={{ right: `calc(${Math.min(44, outPct)}% + 1px)` }}
        className={`pointer-events-auto absolute top-0.5 w-3 h-3 rounded-full border border-white/85 shadow-sm cursor-ew-resize touch-none transition-transform hover:scale-125 ${
          draggingEdge === 'out' ? 'scale-125 bg-white' : 'bg-[#0a0c0e]/85'
        }`}
      />

      {/* Live readout while dragging fade */}
      {draggingEdge && (
        <div className="absolute bottom-1 left-1/2 -translate-x-1/2 px-1.5 py-0.5 rounded bg-black/85 border border-white/15 font-mono tabular-nums text-[9px] text-white whitespace-nowrap">
          {draggingEdge === 'in' ? `Fade In: ${safeIn.toFixed(1)}s` : `Fade Out: ${safeOut.toFixed(1)}s`}
        </div>
      )}
    </div>
  );
}
