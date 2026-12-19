import React, { useRef, useState } from 'react';
import { AlertTriangle, Columns2, RotateCcw, Trash2, Upload } from 'lucide-react';
import type { ColorAdjustments, ColorGradePreset, LutMetadata } from '../../types/project';
import {
  NEUTRAL_COLOR_ADJUSTMENTS,
  STUDIO_COLOR_PRESETS,
  clampColorAdjustments
} from '../../core/colorPresets';
import { MAX_LUT_FILE_BYTES, parseCubeLut } from '../../core/lutParser';
import {
  deleteLocalLutFile,
  primeParsedLutCache,
  saveLocalLutFile
} from '../../core/lutStorage';
import { useStudioToast } from '../common/ToastContext';

interface ColorPanelProps {
  colorPreset: ColorGradePreset;
  colorGrade: ColorAdjustments;
  lut?: LutMetadata;
  missingLocalLut?: boolean;
  bypassColorGrade?: boolean;
  onToggleBypassColorGrade?: () => void;
  onSelectPreset: (preset: ColorGradePreset) => void;
  onUpdateGrade: (updates: Partial<ColorAdjustments>) => void;
  onUpdateLut?: (lut: LutMetadata | undefined) => void;
}

interface ColorSliderDef {
  key: keyof ColorAdjustments;
  label: string;
  min: number;
  max: number;
  unit?: string;
  defaultValue: number;
}

const SLIDERS: ColorSliderDef[] = [
  { key: 'strength', label: 'Siła efektu / presetu', min: 0, max: 100, unit: '%', defaultValue: 100 },
  { key: 'exposure', label: 'Ekspozycja', min: -100, max: 100, defaultValue: 0 },
  { key: 'contrast', label: 'Kontrast', min: 50, max: 160, unit: '%', defaultValue: 100 },
  { key: 'highlights', label: 'Światła', min: -100, max: 100, defaultValue: 0 },
  { key: 'shadows', label: 'Cienie', min: -100, max: 100, defaultValue: 0 },
  { key: 'warmth', label: 'Temperatura', min: -50, max: 50, defaultValue: 0 },
  { key: 'tint', label: 'Tint (Zieleń / Magenta)', min: -50, max: 50, defaultValue: 0 },
  { key: 'saturation', label: 'Nasycenie', min: 0, max: 200, unit: '%', defaultValue: 100 },
  { key: 'vignette', label: 'Winieta', min: 0, max: 100, unit: '%', defaultValue: 0 },
  { key: 'grain', label: 'Lekkie ziarno', min: 0, max: 100, unit: '%', defaultValue: 0 }
];

type ColorSubTab = 'presets' | 'adjust';

export function ColorPanel({
  colorPreset,
  colorGrade,
  lut,
  missingLocalLut = false,
  bypassColorGrade = false,
  onToggleBypassColorGrade,
  onSelectPreset,
  onUpdateGrade,
  onUpdateLut
}: ColorPanelProps) {
  const toast = useStudioToast();
  const lutInputRef = useRef<HTMLInputElement>(null);
  const [subTab, setSubTab] = useState<ColorSubTab>('presets');
  const [lutError, setLutError] = useState('');
  const [isImportingLut, setIsImportingLut] = useState(false);

  const clamped = clampColorAdjustments(colorGrade);

  const handleApplyStudioPreset = (presetId: string) => {
    const preset = STUDIO_COLOR_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    onSelectPreset(preset.legacyPreset);
    onUpdateGrade({ ...preset.adjustments });
  };

  const handleResetAll = () => {
    onSelectPreset('none');
    onUpdateGrade({ ...NEUTRAL_COLOR_ADJUSTMENTS });
    if (lut) {
      onUpdateLut?.({ ...lut, strength: 100 });
    }
  };

  const handleLutFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setLutError('');
    if (file.size > MAX_LUT_FILE_BYTES) {
      setLutError(
        `Plik „${file.name}” jest za duży (maks. ${Math.round(MAX_LUT_FILE_BYTES / (1024 * 1024))} MB).`
      );
      return;
    }

    setIsImportingLut(true);
    try {
      const rawText = await file.text();
      const parsed = parseCubeLut(rawText, {
        fallbackTitle: file.name,
        byteLength: file.size
      });
      const lutId = `lut_${Date.now()}_${parsed.hash}`;
      await saveLocalLutFile(lutId, rawText);
      primeParsedLutCache(lutId, parsed);
      if (lut?.id && lut.id !== lutId) {
        await deleteLocalLutFile(lut.id).catch(() => {});
      }
      onUpdateLut?.({
        id: lutId,
        name: parsed.title,
        hash: parsed.hash,
        size: parsed.size,
        strength: lut?.strength ?? 80
      });
      toast.showSuccess(`Zaimportowano LUT „${parsed.title}” (${parsed.size}³).`);
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : 'Nie udało się wczytać pliku LUT (.cube).';
      setLutError(message);
    } finally {
      setIsImportingLut(false);
    }
  };

  const handleRemoveLut = async () => {
    if (lut?.id) {
      await deleteLocalLutFile(lut.id).catch(() => {});
    }
    onUpdateLut?.(undefined);
    setLutError('');
    toast.showInfo('Usunięto aktywny plik LUT.');
  };

  return (
    <div className="space-y-3.5">
      <input
        ref={lutInputRef}
        type="file"
        accept=".cube,text/plain"
        onChange={handleLutFileChange}
        className="hidden"
      />

      {/* Persistent Top Actions: Przed/Po + Reset */}
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onToggleBypassColorGrade}
          disabled={!onToggleBypassColorGrade}
          aria-pressed={bypassColorGrade}
          className={`min-h-[38px] px-3 rounded-lg text-xs font-semibold flex items-center gap-1.5 border cursor-pointer transition-colors disabled:opacity-45 ${
            bypassColorGrade
              ? 'bg-amber-400/20 border-amber-400/55 text-amber-200'
              : 'bg-[#1b2025] hover:bg-[#232930] border-white/[0.06] text-[#F5F7FA]'
          }`}
        >
          <Columns2 className="w-3.5 h-3.5 shrink-0" />
          <span>{bypassColorGrade ? 'Podgląd: PRZED' : 'Przed / Po'}</span>
        </button>

        <button
          type="button"
          onClick={handleResetAll}
          className="inline-flex items-center gap-1 text-[11px] text-[#A9B3C1] hover:text-[#00C2CB] cursor-pointer transition-colors min-h-[38px] px-2"
        >
          <RotateCcw className="w-3 h-3" />
          <span>Resetuj</span>
        </button>
      </div>

      {/* Segmented Sub-Tab Switcher */}
      <div
        role="tablist"
        aria-label="Sekcje koloru"
        className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[#0a0c0e] border border-white/[0.06]"
      >
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'presets'}
          onClick={() => setSubTab('presets')}
          className={`min-h-[36px] px-2 rounded-lg text-[11px] font-semibold cursor-pointer transition-colors ${
            subTab === 'presets'
              ? 'bg-[#1b2025] text-[#2DD4DF] border border-white/[0.06]'
              : 'text-[#A9B3C1] hover:text-white border border-transparent'
          }`}
        >
          Presety i LUT
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'adjust'}
          onClick={() => setSubTab('adjust')}
          className={`min-h-[36px] px-2 rounded-lg text-[11px] font-semibold cursor-pointer transition-colors ${
            subTab === 'adjust'
              ? 'bg-[#1b2025] text-[#2DD4DF] border border-white/[0.06]'
              : 'text-[#A9B3C1] hover:text-white border border-transparent'
          }`}
        >
          Korekta ({SLIDERS.length})
        </button>
      </div>

      {subTab === 'presets' ? (
        <div className="space-y-4">
          {/* Curated WebGL Presets */}
          <section className="space-y-2">
            <h3 className="text-xs font-semibold text-[#F5F7FA]">Presety filmowe (WebGL)</h3>
            <div className="grid grid-cols-2 gap-1.5">
              {STUDIO_COLOR_PRESETS.map((preset) => {
                const isActive = colorPreset === preset.legacyPreset;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    title={preset.description}
                    aria-pressed={isActive}
                    onClick={() => handleApplyStudioPreset(preset.id)}
                    className={`text-left p-2 rounded-lg transition-colors cursor-pointer border space-y-1.5 ${
                      isActive
                        ? 'bg-[#00C2CB]/15 border-[#00C2CB] text-white'
                        : 'bg-[#1b2025] border-white/[0.06] hover:border-white/20 text-[#F5F7FA]'
                    }`}
                  >
                    <div
                      aria-hidden="true"
                      className={`h-2.5 w-full rounded-sm bg-gradient-to-r ${preset.swatch}`}
                    />
                    <div className="text-xs font-semibold truncate">{preset.name}</div>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Local 3D LUT (.cube) Import */}
          <section className="space-y-2 pt-3 border-t border-white/[0.06]">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-[#F5F7FA]">LUT 3D (.cube)</h3>
              <button
                type="button"
                disabled={isImportingLut}
                onClick={() => lutInputRef.current?.click()}
                className="min-h-[34px] px-2.5 rounded-lg bg-[#00C2CB]/15 hover:bg-[#00C2CB]/25 border border-[#00C2CB]/45 text-[#2DD4DF] text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
              >
                <Upload className="w-3 h-3" />
                <span>{isImportingLut ? 'Wczytuję…' : 'Importuj .cube'}</span>
              </button>
            </div>

            {lutError && (
              <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-2.5 py-2 text-[11px] text-rose-200 flex items-start gap-2">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>{lutError}</span>
              </div>
            )}

            {lut ? (
              <div className="rounded-lg bg-[#0a0c0e] border border-white/[0.06] p-2.5 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-white truncate">{lut.name}</p>
                    <p className="text-[10px] font-mono text-[#7B8696]">
                      {lut.size}³ · lokalny OPFS/IDB
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleRemoveLut()}
                    aria-label="Usuń plik LUT"
                    className="w-7 h-7 rounded-md flex items-center justify-center text-[#A9B3C1] hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>

                {missingLocalLut && (
                  <div className="rounded-md border border-amber-400/35 bg-amber-500/10 px-2 py-1 text-[10.5px] text-amber-200 flex items-center gap-1.5">
                    <AlertTriangle className="w-3 h-3 shrink-0" />
                    <span>Brak lokalnego LUT — wyświetlany obraz neutralny</span>
                  </div>
                )}

                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px]">
                    <label htmlFor="color-lut-strength" className="text-[#A9B3C1]">
                      Siła LUT
                    </label>
                    <span className="font-mono tabular-nums text-[#2DD4DF] font-semibold">
                      {lut.strength}%
                    </span>
                  </div>
                  <input
                    id="color-lut-strength"
                    type="range"
                    min={0}
                    max={100}
                    value={lut.strength}
                    onChange={(e) =>
                      onUpdateLut?.({
                        ...lut,
                        strength: parseInt(e.target.value, 10)
                      })
                    }
                    className="w-full cursor-pointer"
                  />
                </div>
              </div>
            ) : (
              <p className="text-[11px] text-[#7B8696] leading-snug">
                Plik `.cube` zapisuje się lokalnie w pamięci przeglądarki (nie obciąża synchronizacji w chmurze).
              </p>
            )}
          </section>
        </div>
      ) : (
        /* Precision WebGL Sliders */
        <section className="space-y-3">
          <div className="space-y-2.5">
            {SLIDERS.map((s) => {
              const value = clamped[s.key];
              return (
                <div key={s.key} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <label htmlFor={`color-${s.key}`} className="text-[#A9B3C1]">
                      {s.label}
                    </label>
                    <span className="font-mono tabular-nums text-[11px] text-[#F5F7FA]">
                      {s.min < 0 && value > 0 ? `+${value}` : value}
                      {s.unit || ''}
                    </span>
                  </div>
                  <input
                    id={`color-${s.key}`}
                    type="range"
                    min={s.min}
                    max={s.max}
                    value={value}
                    onChange={(e) =>
                      onUpdateGrade({ [s.key]: parseInt(e.target.value, 10) })
                    }
                    className="w-full cursor-pointer"
                  />
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
