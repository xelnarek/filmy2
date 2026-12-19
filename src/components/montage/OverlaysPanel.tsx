import React, { useRef, useState } from 'react';
import {
  Film,
  Image as ImageIcon,
  Layers,
  PictureInPicture2,
  Plus,
  Sparkles,
  Tag,
  Type,
  Upload
} from 'lucide-react';
import type { MediaClip, OverlayItem, OverlayKind, ProjectState } from '../../types/project';
import {
  LOWER_THIRD_PRESETS,
  STICKER_PRESETS,
  TITLE_CARD_TEMPLATES,
  type TitleCardTemplatePreset
} from '../../core/overlayTemplates';
import { formatTimeSimple } from '../../core/timelineEngine';
import { useStudioToast } from '../common/ToastContext';

interface OverlaysPanelProps {
  project: ProjectState;
  currentTime: number;
  onAddOverlayItem: (item: OverlayItem) => void;
  onImportOverlayFiles: (files: FileList | File[], mode: 'pip' | 'broll') => Promise<void>;
  onApplyCardTemplate: (preset: TitleCardTemplatePreset, mode: 'intro' | 'outro') => void;
  onSelectOverlay?: (id: string) => void;
}

type OverlaysSubTab = 'pip' | 'graphics' | 'cards';

export function OverlaysPanel({
  project,
  currentTime,
  onAddOverlayItem,
  onImportOverlayFiles,
  onApplyCardTemplate,
  onSelectOverlay
}: OverlaysPanelProps) {
  const toast = useStudioToast();
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const [subTab, setSubTab] = useState<OverlaysSubTab>('pip');
  const [visualMode, setVisualMode] = useState<'pip' | 'broll'>('pip');
  const visualClips = project.mediaLibrary.filter((c) => c.type === 'video' || c.type === 'image');

  const handleAddMediaOverlay = (clip: MediaClip, mode: 'pip' | 'broll') => {
    const id = `ov_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const defaultDur = clip.type === 'image' ? 3.5 : Math.min(8, Math.max(1.5, clip.duration || 3));
    const item: OverlayItem = {
      id,
      kind: mode as OverlayKind,
      name: mode === 'pip' ? `PiP: ${clip.name}` : `B-roll: ${clip.name}`,
      clipId: clip.id,
      timelineStart: Number(Math.max(0, currentTime).toFixed(2)),
      duration: Number(defaultDur.toFixed(2)),
      sourceStart: 0,
      x: mode === 'pip' ? 0.76 : 0.5,
      y: mode === 'pip' ? 0.72 : 0.5,
      widthPct: mode === 'pip' ? 0.3 : 1.0,
      opacity: 1,
      borderRadius: mode === 'pip' ? 14 : 0,
      borderColor: mode === 'pip' ? 'rgba(255,255,255,0.28)' : 'transparent',
      muted: mode === 'pip',
      volume: 0.75,
      animation: mode === 'pip' ? 'pop' : 'fade'
    };
    onAddOverlayItem(item);
    onSelectOverlay?.(id);
    toast.showSuccess(
      mode === 'pip'
        ? `Dodano nakładkę PiP „${clip.name}” na warstwę V2.`
        : `Dodano przebitkę B-roll „${clip.name}” na warstwę V2.`
    );
  };

  const handleAddLowerThird = (presetId: string) => {
    const preset = LOWER_THIRD_PRESETS.find((p) => p.id === presetId) || LOWER_THIRD_PRESETS[0];
    const id = `ov_lt_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
    const item: OverlayItem = {
      id,
      kind: 'lower_third',
      name: preset.name,
      timelineStart: Number(Math.max(0, currentTime).toFixed(2)),
      duration: 3.5,
      x: 0.34,
      y: 0.82,
      widthPct: 0.48,
      opacity: 1,
      borderRadius: 12,
      animation: preset.animation,
      titleText: preset.defaultTitle,
      subtitleText: preset.defaultSubtitle,
      accentColor: preset.accentColor,
      lowerThirdVariant: preset.variant
    };
    onAddOverlayItem(item);
    onSelectOverlay?.(id);
    toast.showSuccess(`Dodano „${preset.name}” na warstwę V2.`);
  };

  const handleAddSticker = (stickerId: string) => {
    const preset = STICKER_PRESETS.find((s) => s.id === stickerId) || STICKER_PRESETS[0];
    const id = `ov_st_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
    const item: OverlayItem = {
      id,
      kind: 'sticker',
      name: preset.name,
      timelineStart: Number(Math.max(0, currentTime).toFixed(2)),
      duration: 2.5,
      x: 0.82,
      y: 0.16,
      widthPct: preset.defaultWidthPct,
      opacity: 1,
      borderRadius: 16,
      animation: 'pop',
      stickerId: preset.id,
      stickerLabel: preset.label,
      accentColor: preset.accentColor
    };
    onAddOverlayItem(item);
    onSelectOverlay?.(id);
    toast.showSuccess(`Dodano naklejkę „${preset.label}” na warstwę V2.`);
  };

  return (
    <div className="space-y-3.5">
      <input
        ref={uploadInputRef}
        type="file"
        multiple
        accept="video/*,image/*,.mp4,.mov,.webm,.jpg,.jpeg,.png,.webp"
        onChange={(e) => {
          if (e.target.files?.length) {
            void onImportOverlayFiles(e.target.files, visualMode);
          }
          e.target.value = '';
        }}
        className="hidden"
      />

      {/* Segmented Sub-Tab Switcher */}
      <div
        role="tablist"
        aria-label="Sekcje nakładek"
        className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[#0a0c0e] border border-white/[0.06]"
      >
        {(
          [
            { id: 'pip', label: 'PiP / B-roll' },
            { id: 'graphics', label: 'Belki i Naklejki' },
            { id: 'cards', label: `Plansze (${TITLE_CARD_TEMPLATES.length})` }
          ] as const
        ).map((tab) => {
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setSubTab(tab.id)}
              className={`min-h-[36px] px-1.5 rounded-lg text-[11px] font-semibold cursor-pointer transition-colors truncate ${
                active
                  ? 'bg-[#1b2025] text-[#F1D3A0] border border-white/[0.06]'
                  : 'text-[#A9B3C1] hover:text-white border border-transparent'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* SUB-TAB 1: PiP & B-roll */}
      {subTab === 'pip' && (
        <section className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-[#F5F7FA] flex items-center gap-1.5">
              <PictureInPicture2 className="w-3.5 h-3.5 text-[#C7A16B]" />
              <span>Nakładka wideo/foto (V2)</span>
            </h3>
            <div className="grid grid-cols-2 rounded-lg bg-[#0a0c0e] border border-white/[0.06] p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setVisualMode('pip')}
                className={`px-2 h-6 rounded-md font-medium cursor-pointer transition-colors ${
                  visualMode === 'pip'
                    ? 'bg-[#C7A16B] text-[#1C160D] font-bold'
                    : 'text-[#A9B3C1] hover:text-white'
                }`}
              >
                PiP
              </button>
              <button
                type="button"
                onClick={() => setVisualMode('broll')}
                className={`px-2 h-6 rounded-md font-medium cursor-pointer transition-colors ${
                  visualMode === 'broll'
                    ? 'bg-[#C7A16B] text-[#1C160D] font-bold'
                    : 'text-[#A9B3C1] hover:text-white'
                }`}
              >
                B-roll
              </button>
            </div>
          </div>

          <button
            type="button"
            onClick={() => uploadInputRef.current?.click()}
            className="w-full min-h-[40px] px-3 rounded-lg bg-[#C7A16B]/15 hover:bg-[#C7A16B]/25 border border-[#C7A16B]/40 text-[#F1D3A0] text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>
              {visualMode === 'pip' ? 'Wgraj wideo/zdjęcie jako PiP' : 'Wgraj przebitkę B-roll'}
            </span>
          </button>

          {visualClips.length === 0 ? (
            <p className="text-[11px] text-[#7B8696] py-3 text-center">
              Dodaj najpierw wideo lub zdjęcia do projektu, aby użyć ich na warstwie V2.
            </p>
          ) : (
            <div className="grid grid-cols-2 gap-1.5">
              {visualClips.map((clip) => (
                <button
                  key={clip.id}
                  type="button"
                  onClick={() => handleAddMediaOverlay(clip, visualMode)}
                  className="group text-left rounded-lg overflow-hidden bg-[#1b2025] border border-white/[0.06] hover:border-[#C7A16B]/70 transition-colors cursor-pointer"
                >
                  <div className="relative aspect-video bg-[#0a0c0e] flex items-center justify-center overflow-hidden">
                    {clip.thumbnailUrl ? (
                      <img
                        src={clip.thumbnailUrl}
                        alt={clip.name}
                        className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                      />
                    ) : clip.type === 'image' ? (
                      <ImageIcon className="w-4 h-4 text-[#7B8696]" />
                    ) : (
                      <Film className="w-4 h-4 text-[#7B8696]" />
                    )}
                    <span className="absolute bottom-1 right-1 text-[10px] font-mono tabular-nums text-white bg-black/75 px-1 rounded">
                      {formatTimeSimple(clip.duration)}
                    </span>
                  </div>
                  <div className="px-2 py-1 flex items-center justify-between gap-1">
                    <p className="text-[10.5px] font-medium text-[#F5F7FA] truncate">{clip.name}</p>
                    <Plus className="w-3 h-3 text-[#C7A16B] shrink-0" />
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      {/* SUB-TAB 2: Lower Thirds & Vector Stickers */}
      {subTab === 'graphics' && (
        <div className="space-y-4">
          <section className="space-y-2">
            <h3 className="text-xs font-semibold text-[#F5F7FA] flex items-center gap-1.5">
              <Type className="w-3.5 h-3.5 text-[#C7A16B]" />
              <span>Animowane napisy dolne</span>
            </h3>
            <div className="space-y-1.5">
              {LOWER_THIRD_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => handleAddLowerThird(preset.id)}
                  className="w-full text-left p-2.5 rounded-lg bg-[#0a0c0e] border border-white/[0.06] hover:border-[#C7A16B]/60 flex items-center justify-between gap-2 cursor-pointer transition-colors"
                >
                  <div className="min-w-0 flex items-center gap-2">
                    <span
                      className="w-1 h-7 rounded-full shrink-0"
                      style={{ backgroundColor: preset.accentColor }}
                    />
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-white truncate">{preset.name}</p>
                      <p className="text-[10.5px] text-[#A9B3C1] truncate">{preset.description}</p>
                    </div>
                  </div>
                  <Plus className="w-3.5 h-3.5 text-[#C7A16B] shrink-0" />
                </button>
              ))}
            </div>
          </section>

          <section className="space-y-2 pt-3 border-t border-white/[0.06]">
            <h3 className="text-xs font-semibold text-[#F5F7FA] flex items-center gap-1.5">
              <Tag className="w-3.5 h-3.5 text-[#C7A16B]" />
              <span>Naklejki i plakietki</span>
            </h3>
            <div className="grid grid-cols-2 gap-1.5">
              {STICKER_PRESETS.map((st) => (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => handleAddSticker(st.id)}
                  className="min-h-[38px] px-2.5 rounded-lg bg-[#0a0c0e] border border-white/[0.06] hover:border-[#C7A16B]/60 flex items-center justify-between gap-1.5 cursor-pointer transition-colors"
                >
                  <span
                    className="text-[10.5px] font-bold px-2 py-0.5 rounded-full truncate"
                    style={{
                      backgroundColor: st.bgColor,
                      color: st.textColor,
                      border: `1px solid ${st.accentColor}`
                    }}
                  >
                    {st.label}
                  </span>
                  <Plus className="w-3 h-3 text-[#C7A16B] shrink-0" />
                </button>
              ))}
            </div>
          </section>
        </div>
      )}

      {/* SUB-TAB 3: Intro / Outro Title Card Templates */}
      {subTab === 'cards' && (
        <section className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-[#F5F7FA] flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-[#C7A16B]" />
              <span>Szablony plansz Intro i Outro</span>
            </h3>
          </div>
          <div className="space-y-2">
            {TITLE_CARD_TEMPLATES.map((tpl) => (
              <div
                key={tpl.id}
                className="p-2.5 rounded-xl bg-[#0a0c0e] border border-white/[0.06] hover:border-white/[0.16] transition-colors space-y-2"
              >
                <div
                  className="relative h-14 rounded-lg overflow-hidden border border-white/10 flex flex-col items-center justify-center px-3 text-center"
                  style={{ backgroundColor: tpl.backgroundColor }}
                >
                  {tpl.templateStyle === 'neon_burst' && (
                    <div
                      aria-hidden="true"
                      className="absolute inset-0 pointer-events-none"
                      style={{
                        background: `radial-gradient(circle, ${tpl.accentColor}30 0%, transparent 70%)`
                      }}
                    />
                  )}
                  {tpl.templateStyle === 'editorial_card' && (
                    <span
                      className="absolute left-2 top-2 bottom-2 w-1 rounded-full"
                      style={{ backgroundColor: tpl.accentColor }}
                    />
                  )}
                  {tpl.templateStyle === 'tiktok_hook' && (
                    <span
                      className="px-1.5 py-px rounded-full text-[8px] font-black uppercase text-[#07090D] mb-0.5"
                      style={{ backgroundColor: tpl.accentColor }}
                    >
                      UWAGA
                    </span>
                  )}
                  {tpl.templateStyle === 'cinema_bar' && (
                    <span
                      className="w-10 h-0.5 rounded-full mb-1"
                      style={{ backgroundColor: tpl.accentColor }}
                    />
                  )}
                  <span className="relative text-[11px] font-extrabold text-white truncate max-w-full leading-tight">
                    {tpl.defaultIntroText}
                  </span>
                  {(tpl.templateStyle === 'split_accent' || tpl.templateStyle === 'neon_burst') && (
                    <span
                      className="w-12 h-0.5 rounded-full my-0.5"
                      style={{ backgroundColor: tpl.accentColor }}
                    />
                  )}
                  <span
                    className="relative text-[9px] font-medium truncate max-w-full"
                    style={{ color: tpl.templateStyle === 'tiktok_hook' ? '#E2E8F0' : tpl.accentColor }}
                  >
                    {tpl.defaultIntroSubtitle}
                  </span>
                  <span className="absolute top-1 right-1 text-[9px] font-semibold px-1.5 py-px rounded bg-black/60 text-[#CBD5E1] border border-white/10">
                    {tpl.tag}
                  </span>
                </div>

                <div className="min-w-0">
                  <p className="text-xs font-semibold text-white truncate">{tpl.name}</p>
                  <p className="text-[10.5px] text-[#A9B3C1] truncate">{tpl.description}</p>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => onApplyCardTemplate(tpl, 'intro')}
                    disabled={project.timelineItems.length === 0}
                    className="h-8 rounded-md bg-[#1b2025] hover:bg-[#232930] disabled:opacity-35 text-[#F5F7FA] text-[11px] font-semibold flex items-center justify-center gap-1 cursor-pointer transition-colors"
                  >
                    <Layers className="w-3 h-3 text-[#C7A16B]" />
                    <span>Ustaw Intro</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onApplyCardTemplate(tpl, 'outro')}
                    disabled={project.timelineItems.length === 0}
                    className="h-8 rounded-md bg-[#1b2025] hover:bg-[#232930] disabled:opacity-35 text-[#F5F7FA] text-[11px] font-semibold flex items-center justify-center gap-1 cursor-pointer transition-colors"
                  >
                    <Layers className="w-3 h-3 text-[#F1D3A0]" />
                    <span>Ustaw Outro</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
