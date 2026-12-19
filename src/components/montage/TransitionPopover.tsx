import React, { useEffect, useRef, useState } from 'react';
import { Blend, X, Play, Sparkles } from 'lucide-react';
import type { TransitionType } from '../../types/project';
import {
  QUICK_TRANSITION_OPTIONS,
  TRANSITION_DURATION_PRESETS
} from '../../core/timelineSnap';
import {
  getTransitionPreviewFrames,
  calculateTimelineTransitionScrub
} from '../../core/transitionPreview';

interface TransitionPopoverProps {
  /** Currently applied transition on the incoming clip. */
  value: TransitionType;
  /** Current transition duration in seconds. */
  durationSec: number;
  /** Max allowed duration based on adjacent clip lengths. */
  maxDurationSec: number;
  /** Anchor label (e.g. "Między #1 i #2"). */
  title: string;
  /** Timeline start time of the target clip to allow scrubbing on main timeline. */
  clipTimelineStart?: number;
  onSelect: (type: TransitionType, durationSec: number) => void;
  onPreviewTimeline?: (seekTimeSec: number) => void;
  onClose: () => void;
}

/**
 * Compact inline transition picker opened from the "+" button between adjacent V1 clips,
 * featuring real-time looping preview and direct timeline play-through.
 */
export function TransitionPopover({
  value,
  durationSec,
  maxDurationSec,
  title,
  clipTimelineStart,
  onSelect,
  onPreviewTimeline,
  onClose
}: TransitionPopoverProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [hoveredType, setHoveredType] = useState<TransitionType | null>(null);
  const [previewProgress, setPreviewProgress] = useState(0);

  const activePreviewType = hoveredType || value;
  const safeMax = Math.max(0.3, Math.min(2.5, maxDurationSec));
  const clampedDur = Math.max(0.2, Math.min(safeMax, durationSec || 0.5));

  // Dismiss on pointerdown outside or Escape
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose]);

  // Real-time animation loop for the transition preview (loops smoothly every 2.4s)
  useEffect(() => {
    let animId: number;
    let startTimestamp: number | null = null;
    const cycleMs = 2400;

    const frame = (timestamp: number) => {
      if (startTimestamp === null) startTimestamp = timestamp;
      const elapsed = (timestamp - startTimestamp) % cycleMs;
      // 0 to 400ms: pause on A, 400 to 1800ms: transition, 1800 to 2400ms: pause on B
      let norm = 0;
      if (elapsed < 350) {
        norm = 0;
      } else if (elapsed > 1850) {
        norm = 1;
      } else {
        norm = (elapsed - 350) / 1500;
      }
      setPreviewProgress(norm);
      animId = requestAnimationFrame(frame);
    };

    animId = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(animId);
  }, []);

  const previewFrames = getTransitionPreviewFrames(activePreviewType, previewProgress);

  const handleTimelineScrub = () => {
    if (typeof clipTimelineStart === 'number' && onPreviewTimeline) {
      const { seekTime } = calculateTimelineTransitionScrub(clipTimelineStart, clampedDur);
      onPreviewTimeline(seekTime);
    }
  };

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={`Wybór przejścia ${title}`}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      className="fixed sm:absolute z-[70] left-1/2 bottom-20 sm:bottom-full sm:mb-2 -translate-x-1/2 w-[min(94vw,320px)] rounded-2xl bg-[#121518] border border-white/[0.14] shadow-[0_20px_50px_rgba(0,0,0,0.8)] p-3.5 space-y-3 text-xs"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 pb-2 border-b border-white/[0.06]">
        <div className="flex items-center gap-1.5 min-w-0">
          <Blend className="w-4 h-4 text-[#00C2CB] shrink-0" />
          <span className="font-semibold text-white truncate">Przejście wideo · {title}</span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Zamknij wybór przejścia"
          className="w-7 h-7 rounded-md flex items-center justify-center text-[#A9B3C1] hover:text-white hover:bg-white/[0.06] cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Real-time Visual Transition Preview Stage */}
      <div className="relative rounded-xl overflow-hidden bg-[#07090b] border border-white/[0.08] p-2 space-y-1.5">
        <div className="flex items-center justify-between text-[11px]">
          <div className="flex items-center gap-1 text-[#A9B3C1]">
            <Sparkles className="w-3 h-3 text-[#2DD4DF]" />
            <span>Podgląd na żywo:</span>
            <strong className="text-white font-medium">
              {QUICK_TRANSITION_OPTIONS.find((o) => o.value === activePreviewType)?.shortLabel ||
                'Cięcie'}
            </strong>
          </div>
          {typeof clipTimelineStart === 'number' && onPreviewTimeline && (
            <button
              type="button"
              onClick={handleTimelineScrub}
              title="Odtwórz przejście na głównej osi czasu"
              className="px-2 py-0.5 rounded bg-[#00C2CB]/15 hover:bg-[#00C2CB]/25 text-[#2DD4DF] text-[10px] font-semibold flex items-center gap-1 cursor-pointer transition-colors"
            >
              <Play className="w-2.5 h-2.5 fill-current" />
              <span>Na osi</span>
            </button>
          )}
        </div>

        {/* Animated 2-clip stage */}
        <div className="relative h-20 rounded-lg overflow-hidden bg-[#0d1013] border border-white/[0.06] flex items-center justify-center">
          {/* Clip A (Outgoing) */}
          <div
            className="absolute inset-0 flex flex-col items-center justify-center bg-gradient-to-br from-[#1e293b] to-[#0f172a] text-sky-200 pointer-events-none transition-none"
            style={{
              opacity: previewFrames.clipA.opacity,
              transform: previewFrames.clipA.transform,
              filter: previewFrames.clipA.filter,
              clipPath: previewFrames.clipA.clipPath,
              zIndex: previewFrames.clipA.zIndex
            }}
          >
            <span className="text-[10px] uppercase tracking-wider font-semibold opacity-75">Kadr A</span>
            <span className="text-xs font-bold text-white">Poprzednie ujęcie</span>
          </div>

          {/* Clip B (Incoming) */}
          <div
            className="absolute inset-0 flex flex-col items-center justify-center bg-gradient-to-br from-[#064e3b] to-[#06201a] text-emerald-200 pointer-events-none transition-none"
            style={{
              opacity: previewFrames.clipB.opacity,
              transform: previewFrames.clipB.transform,
              filter: previewFrames.clipB.filter,
              clipPath: previewFrames.clipB.clipPath,
              zIndex: previewFrames.clipB.zIndex
            }}
          >
            <span className="text-[10px] uppercase tracking-wider font-semibold opacity-75">Kadr B</span>
            <span className="text-xs font-bold text-[#2DD4DF]">Następne ujęcie</span>
          </div>

          {/* Overlay effect layer (for dip_black, dip_white, light_leak) */}
          {previewFrames.overlayColor && (
            <div
              className="absolute inset-0 pointer-events-none z-10 transition-none"
              style={{ background: previewFrames.overlayColor }}
            />
          )}

          {/* Mini progress tracker */}
          <div className="absolute bottom-1 inset-x-2 h-1 rounded-full bg-black/40 overflow-hidden z-20">
            <div
              className="h-full bg-[#00C2CB] transition-none"
              style={{ width: `${(previewProgress * 100).toFixed(0)}%` }}
            />
          </div>
        </div>
      </div>

      {/* Grid of Transition Options */}
      <div className="grid grid-cols-3 gap-1.5 max-h-48 overflow-y-auto studio-scroll pr-0.5">
        {QUICK_TRANSITION_OPTIONS.map((opt) => {
          const active = value === opt.value || (opt.value === 'dissolve' && value === 'fade');
          return (
            <button
              key={opt.value}
              type="button"
              title={opt.description}
              onMouseEnter={() => setHoveredType(opt.value)}
              onMouseLeave={() => setHoveredType(null)}
              onClick={() => {
                onSelect(opt.value, clampedDur);
                setHoveredType(null);
              }}
              className={`min-h-[40px] px-2 py-1.5 rounded-lg text-left transition-all cursor-pointer flex flex-col justify-center ${
                active
                  ? 'bg-[#00C2CB] text-[#071618] font-bold shadow-sm'
                  : 'bg-[#1b2025] text-[#F5F7FA] hover:bg-[#232930] hover:border-white/[0.12] border border-transparent'
              }`}
            >
              <span className="block text-[11px] leading-tight truncate">{opt.shortLabel}</span>
              <span
                className={`block text-[9px] truncate ${
                  active ? 'text-[#062426]' : 'text-[#8894A6]'
                }`}
              >
                {opt.value === 'cut' ? 'Natychmiast' : `${clampedDur.toFixed(1)}s`}
              </span>
            </button>
          );
        })}
      </div>

      {/* Duration Control for non-cut transitions */}
      {value !== 'cut' && (
        <div className="space-y-1.5 pt-2 border-t border-white/[0.06]">
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-[#A9B3C1]">Czas trwania przejścia</span>
            <span className="font-mono tabular-nums text-[#2DD4DF] font-semibold">
              {clampedDur.toFixed(1)} s
            </span>
          </div>
          <input
            type="range"
            min={0.2}
            max={Number(safeMax.toFixed(1))}
            step={0.1}
            value={clampedDur}
            aria-label="Czas trwania przejścia"
            onChange={(e) => onSelect(value, parseFloat(e.target.value))}
            className="w-full cursor-pointer accent-[#00C2CB]"
          />
          <div className="flex items-center gap-1">
            {TRANSITION_DURATION_PRESETS.filter((p) => p <= safeMax + 0.05).map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => onSelect(value, Math.min(safeMax, preset))}
                className={`flex-1 h-7 rounded-md font-mono tabular-nums text-[10px] cursor-pointer transition-colors ${
                  Math.abs(clampedDur - preset) < 0.06
                    ? 'bg-[#00C2CB]/20 text-[#2DD4DF] border border-[#00C2CB]/45 font-semibold'
                    : 'bg-[#0a0c0e] text-[#A9B3C1] border border-white/[0.06] hover:text-white'
                }`}
              >
                {preset.toFixed(1)}s
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
