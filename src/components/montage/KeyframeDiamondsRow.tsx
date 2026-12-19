import React, { useRef, useState } from 'react';
import type { KeyframeTrackMap } from '../../types/project';
import {
  KEYFRAME_PROPERTY_LABELS,
  collectAllKeyframeTimes
} from '../../core/keyframeEngine';

interface KeyframeDiamondsRowProps {
  keyframes?: KeyframeTrackMap;
  durationSec: number;
  timelineStartSec: number;
  currentTimeSec: number;
  onSeekTime: (timelineTimeSec: number) => void;
  onMoveKeyframeGroup?: (fromLocalSec: number, toLocalSec: number) => void;
  onRemoveKeyframeGroup?: (localSec: number) => void;
}

/**
 * Renders interactive CapCut-style turquoise diamond keyframe markers inside a selected
 * V1 clip or V2 overlay bar on the timeline. Supports tap-to-seek, drag-to-retime, and
 * double-click to remove.
 */
export function KeyframeDiamondsRow({
  keyframes,
  durationSec,
  timelineStartSec,
  currentTimeSec,
  onSeekTime,
  onMoveKeyframeGroup,
  onRemoveKeyframeGroup
}: KeyframeDiamondsRowProps) {
  const markers = collectAllKeyframeTimes(keyframes);
  const trackRef = useRef<HTMLDivElement>(null);
  const [draggingFromSec, setDraggingFromSec] = useState<number | null>(null);
  const [previewSec, setPreviewSec] = useState<number | null>(null);

  if (markers.length === 0 || durationSec <= 0) return null;

  const localNow = currentTimeSec - timelineStartSec;

  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>, markerSec: number) => {
    e.stopPropagation();
    if (!onMoveKeyframeGroup) return;
    setDraggingFromSec(markerSec);
    setPreviewSec(markerSec);
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (draggingFromSec === null || !trackRef.current) return;
    e.stopPropagation();
    const rect = trackRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    setPreviewSec(Math.round(ratio * durationSec * 100) / 100);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (draggingFromSec === null) return;
    e.stopPropagation();
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    if (previewSec !== null && Math.abs(previewSec - draggingFromSec) > 0.02) {
      onMoveKeyframeGroup?.(draggingFromSec, previewSec);
      onSeekTime(timelineStartSec + previewSec);
    } else {
      onSeekTime(timelineStartSec + draggingFromSec);
    }
    setDraggingFromSec(null);
    setPreviewSec(null);
  };

  return (
    <div
      ref={trackRef}
      aria-label="Klatki kluczowe segmentu"
      className="absolute inset-x-0 bottom-0.5 h-3.5 pointer-events-none z-20"
    >
      {markers.map((marker) => {
        const displaySec =
          draggingFromSec !== null && Math.abs(draggingFromSec - marker.timeSec) < 0.01 && previewSec !== null
            ? previewSec
            : marker.timeSec;
        const pct = Math.max(1.5, Math.min(98.5, (displaySec / durationSec) * 100));
        const isActive = Math.abs(localNow - marker.timeSec) <= 0.07;
        const propSummary = marker.properties.map((p) => KEYFRAME_PROPERTY_LABELS[p]).join(', ');

        return (
          <button
            key={`${marker.timeSec}-${marker.properties.join('-')}`}
            type="button"
            title={`Keyframe (${displaySec.toFixed(2)} s): ${propSummary} — przeciągnij, aby przesunąć; kliknij dwukrotnie, aby usunąć`}
            aria-label={`Klatka kluczowa w ${displaySec.toFixed(2)} s: ${propSummary}`}
            onPointerDown={(e) => handlePointerDown(e, marker.timeSec)}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={() => {
              setDraggingFromSec(null);
              setPreviewSec(null);
            }}
            onClick={(e) => {
              e.stopPropagation();
              onSeekTime(timelineStartSec + marker.timeSec);
            }}
            onDoubleClick={(e) => {
              e.stopPropagation();
              onRemoveKeyframeGroup?.(marker.timeSec);
            }}
            style={{ left: `${pct}%` }}
            className="pointer-events-auto absolute top-1/2 -translate-x-1/2 -translate-y-1/2 w-3.5 h-3.5 flex items-center justify-center cursor-ew-resize group touch-none"
          >
            <span
              className={`w-2 h-2 rotate-45 block transition-transform group-hover:scale-125 ${
                isActive
                  ? 'bg-[#2DD4DF] border border-white shadow-[0_0_6px_rgba(45,212,223,0.9)] scale-115'
                  : 'bg-[#00C2CB] border border-[#071618]'
              }`}
            />
          </button>
        );
      })}
    </div>
  );
}
