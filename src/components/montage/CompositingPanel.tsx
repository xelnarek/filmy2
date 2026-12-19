import React from 'react';
import {
  Blend,
  Pipette,
  RotateCcw,
  Scissors,
  SlidersHorizontal
} from 'lucide-react';
import type {
  BlendMode,
  ChromaKeyConfig,
  KeyframeEasing,
  KeyframeProperty,
  KeyframeTrackMap,
  MaskConfig,
  MaskShape
} from '../../types/project';
import {
  BLEND_MODE_OPTIONS,
  CHROMA_PRESET_COLORS,
  DEFAULT_CHROMA_KEY_CONFIG,
  DEFAULT_MASK_CONFIG,
  MASK_SHAPE_OPTIONS,
  clampChromaKeyConfig,
  clampMaskConfig
} from '../../core/compositingEngine';
import { StudioSlider } from '../common/StudioSlider';

interface CompositingPanelProps {
  blendMode?: BlendMode;
  blendStrength?: number;
  mask?: MaskConfig;
  chromaKey?: ChromaKeyConfig;
  keyframes?: KeyframeTrackMap;
  localTimeSec: number;
  eyedropperActive?: boolean;
  onToggleEyedropper?: () => void;
  onUpdateBlend: (blendMode: BlendMode, blendStrength: number) => void;
  onUpdateMask: (mask: MaskConfig | undefined) => void;
  onUpdateChromaKey: (chromaKey: ChromaKeyConfig | undefined) => void;
  onToggleKeyframe: (property: KeyframeProperty, value: number) => void;
  onSeekLocal?: (timeSec: number) => void;
  defaultEasing?: KeyframeEasing;
}

function MaskShapeGlyph({ shape }: { shape: MaskShape }) {
  const stroke = 'currentColor';
  switch (shape) {
    case 'linear':
      return (
        <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke={stroke} strokeWidth="1.75">
          <line x1="3" y1="12" x2="21" y2="12" />
          <path d="M5 12h14v7H5z" fill="currentColor" fillOpacity="0.24" stroke="none" />
        </svg>
      );
    case 'mirror':
      return (
        <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke={stroke} strokeWidth="1.75">
          <line x1="3" y1="7" x2="21" y2="7" />
          <line x1="3" y1="17" x2="21" y2="17" />
          <rect x="3" y="7" width="18" height="10" fill="currentColor" fillOpacity="0.22" stroke="none" />
        </svg>
      );
    case 'circle':
      return (
        <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke={stroke} strokeWidth="1.75">
          <circle cx="12" cy="12" r="7.5" fill="currentColor" fillOpacity="0.16" />
        </svg>
      );
    case 'rect':
      return (
        <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke={stroke} strokeWidth="1.75">
          <rect x="4" y="6" width="16" height="12" rx="2.5" fill="currentColor" fillOpacity="0.16" />
        </svg>
      );
    case 'strip':
      return (
        <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke={stroke} strokeWidth="1.75">
          <rect x="3" y="9" width="18" height="6" rx="1" fill="currentColor" fillOpacity="0.22" />
        </svg>
      );
    case 'star':
      return (
        <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke={stroke} strokeWidth="1.7">
          <polygon
            points="12,3.5 14.5,9.2 20.6,9.8 15.9,13.9 17.3,20 12,16.8 6.7,20 8.1,13.9 3.4,9.8 9.5,9.2"
            fill="currentColor"
            fillOpacity="0.18"
            strokeLinejoin="round"
          />
        </svg>
      );
    default:
      return (
        <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke={stroke} strokeWidth="1.75">
          <rect x="4" y="4" width="16" height="16" rx="3" strokeDasharray="3 2.5" />
        </svg>
      );
  }
}

/**
 * CapCut Pro Compositing panel: Blend Modes, Vector/Feathered Masks (with keyframe toggles),
 * and Green/Blue-screen Chroma Key with eyedropper & spill suppression.
 */
export function CompositingPanel({
  blendMode = 'normal',
  blendStrength = 100,
  mask,
  chromaKey,
  keyframes,
  localTimeSec,
  eyedropperActive = false,
  onToggleEyedropper,
  onUpdateBlend,
  onUpdateMask,
  onUpdateChromaKey,
  onToggleKeyframe,
  onSeekLocal
}: CompositingPanelProps) {
  const safeMask = clampMaskConfig(mask);
  const safeChroma = clampChromaKeyConfig(chromaKey);
  const hasActiveMask = safeMask.shape !== 'none';

  const setMaskField = (patch: Partial<MaskConfig>) => {
    const next = clampMaskConfig({ ...safeMask, ...patch });
    onUpdateMask(next.shape === 'none' ? undefined : next);
  };

  const setChromaField = (patch: Partial<ChromaKeyConfig>) => {
    const next = clampChromaKeyConfig({ ...safeChroma, ...patch });
    onUpdateChromaKey(next);
  };

  return (
    <div className="space-y-4 text-xs">
      {/* 1. Blend Mode */}
      <section className="space-y-2.5 pb-3 border-b border-white/[0.06]">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-white font-semibold">
            <Blend className="w-3.5 h-3.5 text-[#00C2CB] stroke-[1.8]" />
            <span>Tryb mieszania</span>
          </div>
          {blendMode !== 'normal' && (
            <button
              type="button"
              onClick={() => onUpdateBlend('normal', 100)}
              className="text-[11px] text-[#94A0B2] hover:text-[#2DD4DF] inline-flex items-center gap-1 cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Resetuj</span>
            </button>
          )}
        </div>
        <select
          value={blendMode}
          aria-label="Tryb mieszania warstwy"
          onChange={(e) => onUpdateBlend(e.target.value as BlendMode, blendStrength)}
          className="w-full h-9 px-2.5 rounded-lg bg-[#0a0c0e] border border-white/[0.08] text-white text-xs focus:border-[#00C2CB] focus:outline-none cursor-pointer"
        >
          {BLEND_MODE_OPTIONS.map((opt) => (
            <option key={opt.id} value={opt.id}>
              {opt.label}
            </option>
          ))}
        </select>
        {blendMode !== 'normal' && (
          <StudioSlider
            label="Siła mieszania"
            value={Math.round(blendStrength)}
            min={0}
            max={100}
            step={1}
            defaultValue={100}
            formatValue={(v) => `${v}%`}
            onChange={(v) => onUpdateBlend(blendMode, v)}
          />
        )}
      </section>

      {/* 2. Masking */}
      <section className="space-y-2.5 pb-3 border-b border-white/[0.06]">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-white font-semibold">
            <Scissors className="w-3.5 h-3.5 text-[#00C2CB] stroke-[1.8]" />
            <span>Maska</span>
          </div>
          {hasActiveMask && (
            <button
              type="button"
              onClick={() => onUpdateMask(undefined)}
              className="text-[11px] text-[#94A0B2] hover:text-[#2DD4DF] inline-flex items-center gap-1 cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Wyłącz</span>
            </button>
          )}
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          {MASK_SHAPE_OPTIONS.filter((opt) => opt.id !== 'none').map((opt) => {
            const active = safeMask.shape === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  if (active) {
                    onUpdateMask(undefined);
                    return;
                  }
                  setMaskField({
                    shape: opt.id,
                    ...(safeMask.shape === 'none'
                      ? { ...DEFAULT_MASK_CONFIG, shape: opt.id }
                      : {})
                  });
                }}
                aria-pressed={active}
                className={`min-h-[48px] px-1.5 rounded-lg flex flex-col items-center justify-center gap-1 text-[10.5px] font-medium border transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#00C2CB]/16 border-[#00C2CB]/60 text-[#2DD4DF]'
                    : 'bg-[#1b2025] border-white/[0.06] text-[#B2BCCB] hover:text-white hover:bg-[#232930]'
                }`}
              >
                <MaskShapeGlyph shape={opt.id} />
                <span className="leading-none whitespace-nowrap">{opt.label}</span>
              </button>
            );
          })}
        </div>

        {hasActiveMask && (
          <div className="space-y-2.5 pt-1">
            <label className="flex items-center justify-between gap-2 text-[11px] text-[#CBD5E1] cursor-pointer">
              <span>Odwróć maskę (wytnij środek)</span>
              <input
                type="checkbox"
                checked={safeMask.invert}
                onChange={(e) => setMaskField({ invert: e.target.checked })}
                className="w-4 h-4 cursor-pointer"
              />
            </label>

            <StudioSlider
              label="Pozycja X"
              ariaLabel="Pozycja pozioma maski"
              value={Math.round(safeMask.x * 100)}
              min={0}
              max={100}
              defaultValue={50}
              formatValue={(v) => `${v}%`}
              onChange={(v) => setMaskField({ x: v / 100 })}
              keyframe={{
                keyframes,
                property: 'maskX',
                localTimeSec,
                onToggle: () => onToggleKeyframe('maskX', safeMask.x),
                onSeekLocal
              }}
            />

            <StudioSlider
              label="Pozycja Y"
              ariaLabel="Pozycja pionowa maski"
              value={Math.round(safeMask.y * 100)}
              min={0}
              max={100}
              defaultValue={50}
              formatValue={(v) => `${v}%`}
              onChange={(v) => setMaskField({ y: v / 100 })}
              keyframe={{
                keyframes,
                property: 'maskY',
                localTimeSec,
                onToggle: () => onToggleKeyframe('maskY', safeMask.y),
                onSeekLocal
              }}
            />

            {safeMask.shape !== 'linear' && (
              <>
                <StudioSlider
                  label="Szerokość"
                  ariaLabel="Skala pozioma maski"
                  value={Math.round(safeMask.scaleX * 100)}
                  min={10}
                  max={180}
                  defaultValue={68}
                  formatValue={(v) => `${v}%`}
                  onChange={(v) => setMaskField({ scaleX: v / 100 })}
                  keyframe={{
                    keyframes,
                    property: 'maskScale',
                    localTimeSec,
                    onToggle: () => onToggleKeyframe('maskScale', 1),
                    onSeekLocal
                  }}
                />
                <StudioSlider
                  label="Wysokość"
                  ariaLabel="Skala pionowa maski"
                  value={Math.round(safeMask.scaleY * 100)}
                  min={10}
                  max={180}
                  defaultValue={68}
                  formatValue={(v) => `${v}%`}
                  onChange={(v) => setMaskField({ scaleY: v / 100 })}
                />
              </>
            )}

            <StudioSlider
              label="Obrót"
              ariaLabel="Obrót maski"
              value={Math.round(safeMask.rotation)}
              min={-180}
              max={180}
              defaultValue={0}
              formatValue={(v) => `${v}°`}
              onChange={(v) => setMaskField({ rotation: v })}
            />

            {safeMask.shape === 'rect' && (
              <StudioSlider
                label="Zaokrąglenie"
                ariaLabel="Zaokrąglenie rogów maski"
                value={Math.round(safeMask.cornerRadius)}
                min={0}
                max={100}
                defaultValue={18}
                formatValue={(v) => `${v}%`}
                onChange={(v) => setMaskField({ cornerRadius: v })}
              />
            )}

            <StudioSlider
              label="Zmiękczenie"
              ariaLabel="Zmiękczenie krawędzi maski"
              value={Math.round(safeMask.feather)}
              min={0}
              max={100}
              defaultValue={12}
              formatValue={(v) => `${v}%`}
              onChange={(v) => setMaskField({ feather: v })}
              keyframe={{
                keyframes,
                property: 'maskFeather',
                localTimeSec,
                onToggle: () => onToggleKeyframe('maskFeather', safeMask.feather),
                onSeekLocal
              }}
            />
          </div>
        )}
      </section>

      {/* 3. Chroma Key */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-white font-semibold">
            <SlidersHorizontal className="w-3.5 h-3.5 text-[#00C2CB] stroke-[1.8]" />
            <span>Chroma Key</span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={safeChroma.enabled}
            onClick={() => {
              const nextEnabled = !safeChroma.enabled;
              setChromaField({
                ...(!nextEnabled || chromaKey ? {} : DEFAULT_CHROMA_KEY_CONFIG),
                enabled: nextEnabled
              });
            }}
            className={`h-6 px-2.5 rounded-md text-[10.5px] font-semibold transition-colors cursor-pointer ${
              safeChroma.enabled
                ? 'bg-[#00C2CB] text-[#051416]'
                : 'bg-[#1b2025] text-[#94A0B2] hover:text-white'
            }`}
          >
            {safeChroma.enabled ? 'Włączony' : 'Wyłączony'}
          </button>
        </div>

        {safeChroma.enabled && (
          <div className="space-y-2.5">
            <div className="flex items-center gap-2">
              <input
                type="color"
                value={safeChroma.colorHex}
                aria-label="Kolor kluczowania Chroma Key"
                onChange={(e) => setChromaField({ colorHex: e.target.value })}
                className="w-9 h-8 rounded-md bg-transparent border border-white/15 cursor-pointer shrink-0"
              />
              <span className="font-mono tabular-nums text-[11px] text-[#E6EBF2] uppercase flex-1">
                {safeChroma.colorHex}
              </span>
              {onToggleEyedropper && (
                <button
                  type="button"
                  onClick={onToggleEyedropper}
                  aria-pressed={eyedropperActive}
                  className={`h-8 px-2.5 rounded-lg text-[11px] font-medium inline-flex items-center gap-1.5 border transition-colors cursor-pointer ${
                    eyedropperActive
                      ? 'bg-[#00C2CB] text-[#051416] border-[#2DD4DF]'
                      : 'bg-[#1b2025] text-[#E6EBF2] border-white/[0.08] hover:border-[#00C2CB]/50'
                  }`}
                >
                  <Pipette className="w-3.5 h-3.5 stroke-[1.9]" />
                  <span>{eyedropperActive ? 'Kliknij kadr' : 'Pipeta'}</span>
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              {CHROMA_PRESET_COLORS.map((preset) => (
                <button
                  key={preset.hex}
                  type="button"
                  title={preset.label}
                  onClick={() => setChromaField({ colorHex: preset.hex })}
                  className={`flex-1 h-7 rounded-md border flex items-center justify-center gap-1 text-[10px] font-medium transition-colors cursor-pointer ${
                    safeChroma.colorHex.toLowerCase() === preset.hex.toLowerCase()
                      ? 'border-[#2DD4DF] bg-[#00C2CB]/14 text-white'
                      : 'border-white/[0.08] bg-[#1b2025] text-[#A9B3C1] hover:text-white'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className="w-2.5 h-2.5 rounded-sm border border-white/25 shrink-0"
                    style={{ backgroundColor: preset.hex }}
                  />
                  <span className="truncate">{preset.label}</span>
                </button>
              ))}
            </div>

            <StudioSlider
              label="Tolerancja"
              ariaLabel="Tolerancja koloru Chroma Key"
              value={Math.round(safeChroma.similarity)}
              min={1}
              max={90}
              defaultValue={34}
              formatValue={(v) => `${v}%`}
              onChange={(v) => setChromaField({ similarity: v })}
            />
            <StudioSlider
              label="Gładkość krawędzi"
              ariaLabel="Gładkość krawędzi Chroma Key"
              value={Math.round(safeChroma.smoothness)}
              min={1}
              max={80}
              defaultValue={18}
              formatValue={(v) => `${v}%`}
              onChange={(v) => setChromaField({ smoothness: v })}
            />
            <StudioSlider
              label="Redukcja poświaty"
              ariaLabel="Redukcja poświaty zieleni i błękitu"
              value={Math.round(safeChroma.spill)}
              min={0}
              max={100}
              defaultValue={45}
              formatValue={(v) => `${v}%`}
              onChange={(v) => setChromaField({ spill: v })}
            />
          </div>
        )}
      </section>
    </div>
  );
}
