import React from 'react';
import { ChevronLeft, ChevronRight, RotateCcw } from 'lucide-react';
import type { KeyframeEasing, KeyframeProperty, KeyframeTrackMap } from '../../types/project';
import {
  KEYFRAME_EASING_OPTIONS,
  findAdjacentKeyframeTimes
} from '../../core/keyframeEngine';

interface KeyframeDiamondButtonProps {
  keyframes?: KeyframeTrackMap;
  property: KeyframeProperty;
  localTimeSec: number;
  label: string;
  onToggle: () => void;
  onSeekLocal?: (timeSec: number) => void;
  compact?: boolean;
}

/**
 * Compact CapCut-style diamond toggle + optional prev/next keyframe jump arrows.
 */
export function KeyframeDiamondButton({
  keyframes,
  property,
  localTimeSec,
  label,
  onToggle,
  onSeekLocal,
  compact = false
}: KeyframeDiamondButtonProps) {
  const { prev, current, next } = findAdjacentKeyframeTimes(keyframes, property, localTimeSec);
  const hasCurrent = Boolean(current);
  const hasAny = Boolean(prev || current || next);

  return (
    <div className="inline-flex items-center gap-0.5 shrink-0">
      {!compact && hasAny && onSeekLocal && (
        <button
          type="button"
          onClick={() => prev && onSeekLocal(prev.timeSec)}
          disabled={!prev}
          aria-label={`Poprzednia klatka kluczowa: ${label}`}
          title="Poprzednia klatka kluczowa"
          className="w-5 h-5 rounded flex items-center justify-center text-[#94A0B2] hover:text-white disabled:opacity-25 cursor-pointer"
        >
          <ChevronLeft className="w-3 h-3 stroke-[2]" />
        </button>
      )}
      <button
        type="button"
        onClick={onToggle}
        aria-pressed={hasCurrent}
        aria-label={
          hasCurrent
            ? `Usuń klatkę kluczową: ${label}`
            : `Dodaj klatkę kluczową: ${label}`
        }
        title={
          hasCurrent
            ? `Usuń keyframe w ${localTimeSec.toFixed(2)} s`
            : `Dodaj keyframe w ${localTimeSec.toFixed(2)} s`
        }
        className={`w-6 h-6 lg:w-5 lg:h-5 rounded flex items-center justify-center transition-colors cursor-pointer ${
          hasCurrent
            ? 'text-[#2DD4DF] bg-[#00C2CB]/18'
            : hasAny
              ? 'text-[#00C2CB]/80 hover:text-[#2DD4DF] hover:bg-white/[0.06]'
              : 'text-[#6E7A8B] hover:text-white hover:bg-white/[0.06]'
        }`}
      >
        <span
          aria-hidden="true"
          className={`w-2 h-2 rotate-45 block transition-transform ${
            hasCurrent
              ? 'bg-[#2DD4DF] border border-[#2DD4DF] scale-110'
              : hasAny
                ? 'border-[1.5px] border-[#00C2CB] bg-[#00C2CB]/25'
                : 'border-[1.5px] border-current'
          }`}
        />
      </button>
      {!compact && hasAny && onSeekLocal && (
        <button
          type="button"
          onClick={() => next && onSeekLocal(next.timeSec)}
          disabled={!next}
          aria-label={`Następna klatka kluczowa: ${label}`}
          title="Następna klatka kluczowa"
          className="w-5 h-5 rounded flex items-center justify-center text-[#94A0B2] hover:text-white disabled:opacity-25 cursor-pointer"
        >
          <ChevronRight className="w-3 h-3 stroke-[2]" />
        </button>
      )}
    </div>
  );
}

interface StudioSliderProps {
  label: string;
  ariaLabel?: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  defaultValue?: number;
  formatValue?: (val: number) => string;
  onChange: (nextVal: number) => void;
  /** Optional keyframe control right beside the label. */
  keyframe?: {
    keyframes?: KeyframeTrackMap;
    property: KeyframeProperty;
    localTimeSec: number;
    onToggle: () => void;
    onSeekLocal?: (timeSec: number) => void;
  };
}

/**
 * CapCut Pro precision slider with optional zero-detent marker, double-click reset,
 * tabular-nums readout, and inline keyframe diamond toggle.
 */
export function StudioSlider({
  label,
  ariaLabel,
  value,
  min,
  max,
  step = 1,
  defaultValue,
  formatValue,
  onChange,
  keyframe
}: StudioSliderProps) {
  const showZeroDetent = defaultValue !== undefined && defaultValue > min && defaultValue < max;
  const zeroPct = showZeroDetent ? ((defaultValue! - min) / (max - min)) * 100 : 0;
  const isModified = defaultValue !== undefined && Math.abs(value - defaultValue) > step * 0.25;

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2 min-h-[20px]">
        <div className="flex items-center gap-1 min-w-0">
          <span className="text-[11px] font-medium text-[#B2BCCB] truncate">{label}</span>
          {isModified && defaultValue !== undefined && (
            <button
              type="button"
              onClick={() => onChange(defaultValue)}
              title={`Przywróć ${label.toLowerCase()} (${formatValue ? formatValue(defaultValue) : defaultValue})`}
              aria-label={`Resetuj: ${label}`}
              className="w-4 h-4 rounded flex items-center justify-center text-[#7E8A9B] hover:text-[#2DD4DF] cursor-pointer shrink-0"
            >
              <RotateCcw className="w-2.5 h-2.5 stroke-[2]" />
            </button>
          )}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <span className="font-mono tabular-nums text-[11px] text-[#E6EBF2]">
            {formatValue ? formatValue(value) : value}
          </span>
          {keyframe && (
            <KeyframeDiamondButton
              keyframes={keyframe.keyframes}
              property={keyframe.property}
              localTimeSec={keyframe.localTimeSec}
              label={label}
              onToggle={keyframe.onToggle}
              onSeekLocal={keyframe.onSeekLocal}
              compact
            />
          )}
        </div>
      </div>
      <div className="relative flex items-center">
        {showZeroDetent && (
          <span
            aria-hidden="true"
            className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-[1.5px] h-2.5 bg-white/35 rounded-full pointer-events-none"
            style={{ left: `${zeroPct}%` }}
          />
        )}
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          aria-label={ariaLabel || label}
          onDoubleClick={() => {
            if (defaultValue !== undefined) onChange(defaultValue);
          }}
          onChange={(e) => onChange(parseFloat(e.target.value))}
          className="w-full relative z-10 cursor-pointer"
        />
      </div>
    </div>
  );
}

interface EasingSelectorProps {
  value: KeyframeEasing;
  onChange: (easing: KeyframeEasing) => void;
}

export function KeyframeEasingSelector({ value, onChange }: EasingSelectorProps) {
  return (
    <div className="space-y-1">
      <span className="text-[11px] font-medium text-[#A9B3C1] block">Krzywa animacji</span>
      <div className="grid grid-cols-5 gap-1">
        {KEYFRAME_EASING_OPTIONS.map((opt) => (
          <button
            key={opt.id}
            type="button"
            title={opt.label}
            onClick={() => onChange(opt.id)}
            className={`h-8 lg:h-7 rounded-md text-[10.5px] font-semibold transition-colors cursor-pointer ${
              value === opt.id
                ? 'bg-[#00C2CB] text-[#051416]'
                : 'bg-[#1b2025] text-[#B2BCCB] hover:text-white hover:bg-[#232930]'
            }`}
          >
            {opt.shortLabel}
          </button>
        ))}
      </div>
    </div>
  );
}
