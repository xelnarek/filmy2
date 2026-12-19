import React, { useState } from 'react';
import {
  Sliders,
  Sparkles,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  RotateCw,
  Trash2,
  Copy,
  Volume2,
  VolumeX,
  RotateCcw,
  Layers,
  X,
  Blend,
  Unlink,
  Plus,
  Wand2,
  PanelRightClose
} from 'lucide-react';
import type {
  AspectRatioMode,
  BlendMode,
  CardTemplateStyle,
  ChromaKeyConfig,
  FitMode,
  KenBurnsPreset,
  KeyframeEasing,
  KeyframeProperty,
  LetterboxMode,
  LowerThirdVariant,
  MaskConfig,
  MediaClip,
  OverlayAnimation,
  OverlayItem,
  ProjectSettings,
  TimelineItem,
  TitleEntranceStyle,
  TransitionType
} from '../../types/project';
import {
  TITLE_CARD_TEMPLATES,
  createCardOverlayFromTemplate
} from '../../core/overlayTemplates';
import { formatTimeSimple } from '../../core/timelineEngine';
import {
  collectAllKeyframeTimes,
  evaluateOverlayItemKeyframes,
  evaluateTimelineItemKeyframes,
  hasKeyframesForProperty
} from '../../core/keyframeEngine';
import { StudioSlider, KeyframeEasingSelector } from '../common/StudioSlider';
import { CompositingPanel } from './CompositingPanel';

interface ClipInspectorProps {
  selectedItem: TimelineItem | null;
  selectedClip: MediaClip | null;
  selectedOverlay?: OverlayItem | null;
  selectedOverlayClip?: MediaClip | null;
  canMovePrev: boolean;
  canMoveNext: boolean;
  projectSettings?: ProjectSettings;
  onUpdateItem: (id: string, updates: Partial<TimelineItem>) => void;
  onDeleteItem: (id: string) => void;
  onDuplicateItem: (id: string) => void;
  onMoveOrder: (direction: 'prev' | 'next') => void;
  onApplyDurationToAllImages: (durationSec: number) => void;
  onApplyTransitionToAll?: (transitionIn: TransitionType, transitionDuration: number) => void;
  onDetachAudio?: () => void;
  onChangeAspectRatio?: (ratio: AspectRatioMode) => void;
  onUpdateSettings?: (updates: Partial<ProjectSettings>) => void;
  onOpenSmartMontage?: () => void;
  onImportClick?: () => void;
  onUpdateOverlay?: (id: string, updates: Partial<OverlayItem>) => void;
  onDeleteOverlay?: (id: string) => void;
  onDuplicateOverlay?: (id: string) => void;
  onClearSelectedOverlay?: () => void;
  localTimeSec?: number;
  eyedropperActive?: boolean;
  onToggleEyedropper?: () => void;
  onSeekLocal?: (timeSec: number) => void;
  onToggleItemKeyframe?: (itemId: string, property: KeyframeProperty, currentValue: number) => void;
  onUpdateItemKeyframeEasing?: (itemId: string, localTimeSec: number, easing: KeyframeEasing) => void;
  onToggleOverlayKeyframe?: (overlayId: string, property: KeyframeProperty, currentValue: number) => void;
  onUpdateOverlayKeyframeEasing?: (overlayId: string, localTimeSec: number, easing: KeyframeEasing) => void;
  onEditingMaskChange?: (active: boolean) => void;
  requestedSection?: 'basic' | 'comp' | 'fx' | null;
  requestedSectionKey?: number;
  onCollapsePanel?: () => void;
}

function InspectorAccordion({
  title,
  children,
  defaultOpen = false
}: {
  title: string;
  children: React.ReactNode;
  defaultOpen?: boolean;
}) {
  return (
    <details
      open={defaultOpen}
      className="group overflow-hidden rounded-xl border border-white/[0.07] bg-[#0a0c0e]/45"
    >
      <summary className="flex min-h-[42px] list-none cursor-pointer items-center justify-between gap-2 px-3 py-2 text-[11px] font-semibold text-[#D4DCE7] transition-colors hover:bg-white/[0.03] [&::-webkit-details-marker]:hidden">
        <span>{title}</span>
        <ChevronDown className="h-4 w-4 shrink-0 text-[#8490A2] transition-transform group-open:rotate-180" />
      </summary>
      <div className="space-y-3 px-3 pb-3 pt-1 text-xs">{children}</div>
    </details>
  );
}

const TRANSITION_OPTIONS: Array<{ value: TransitionType; label: string }> = [
  { value: 'cut', label: 'Brak (Cięcie)' },
  { value: 'fade', label: 'Płynne wejście' },
  { value: 'dissolve', label: 'Przenikanie (Crossfade)' },
  { value: 'blur', label: 'Rozmycie (Blur)' },
  { value: 'slide', label: 'Przesunięcie (Slide)' },
  { value: 'dip_black', label: 'Zanikanie do czerni' },
  { value: 'dip_white', label: 'Błysk bieli' },
  { value: 'light_leak', label: 'Refleks filmowy' }
];

const KEN_BURNS_OPTIONS: Array<{ value: KenBurnsPreset; label: string }> = [
  { value: 'zoom_in', label: 'Przybliżenie (Ken Burns)' },
  { value: 'zoom_out', label: 'Oddalenie' },
  { value: 'pan_left', label: 'Panorama w lewo' },
  { value: 'pan_right', label: 'Panorama w prawo' },
  { value: 'none', label: 'Bez ruchu (Statyczny)' }
];

const CARD_STYLE_OPTIONS: Array<{ value: CardTemplateStyle; label: string }> = [
  { value: 'cinema_bar', label: 'Kinowe linie' },
  { value: 'tiktok_hook', label: 'TikTok Hook' },
  { value: 'glass_badge', label: 'Szklana karta' },
  { value: 'editorial_card', label: 'Karta edytorska' },
  { value: 'split_accent', label: 'Podzielona linia' },
  { value: 'neon_burst', label: 'Dynamiczny błysk' },
  { value: 'minimal', label: 'Minimalistyczna' }
];

const CARD_ANIM_OPTIONS: Array<{ value: TitleEntranceStyle; label: string }> = [
  { value: 'zoom_fade', label: 'Zoom + wygaszenie' },
  { value: 'slide_up', label: 'Wysunięcie z dołu' },
  { value: 'pop_scale', label: 'Sprężyste powiększenie' },
  { value: 'typewriter', label: 'Pisanie literowe' },
  { value: 'fade_in', label: 'Płynne pojawienie' },
  { value: 'none', label: 'Bez animacji' }
];

const OVERLAY_ANIM_OPTIONS: Array<{ value: OverlayAnimation; label: string }> = [
  { value: 'fade', label: 'Płynne wejście' },
  { value: 'slide_up', label: 'Wysunięcie z dołu' },
  { value: 'slide_left', label: 'Wjazd z boku' },
  { value: 'pop', label: 'Sprężysty wyskok' },
  { value: 'none', label: 'Statyczna' }
];

export function ClipInspector({
  selectedItem,
  selectedClip,
  selectedOverlay,
  selectedOverlayClip,
  canMovePrev,
  canMoveNext,
  projectSettings,
  onUpdateItem,
  onDeleteItem,
  onDuplicateItem,
  onMoveOrder,
  onApplyDurationToAllImages,
  onApplyTransitionToAll,
  onDetachAudio,
  onChangeAspectRatio,
  onUpdateSettings,
  onOpenSmartMontage,
  onImportClick,
  onUpdateOverlay,
  onDeleteOverlay,
  onDuplicateOverlay,
  onClearSelectedOverlay,
  localTimeSec = 0,
  eyedropperActive = false,
  onToggleEyedropper,
  onSeekLocal,
  onToggleItemKeyframe,
  onUpdateItemKeyframeEasing,
  onToggleOverlayKeyframe,
  onUpdateOverlayKeyframeEasing,
  onEditingMaskChange,
  requestedSection = null,
  requestedSectionKey = 0,
  onCollapsePanel
}: ClipInspectorProps) {
  const [section, setSection] = useState<'basic' | 'comp' | 'fx'>('basic');
  const [ovSection, setOvSection] = useState<'basic' | 'comp'>('basic');

  React.useEffect(() => {
    if (requestedSection) {
      setSection(requestedSection);
      setOvSection(requestedSection === 'comp' ? 'comp' : 'basic');
    }
  }, [requestedSection, requestedSectionKey]);

  const activeMaskEditing = Boolean(
    selectedOverlay
      ? ovSection === 'comp' && selectedOverlay.mask && selectedOverlay.mask.shape !== 'none'
      : selectedItem && section === 'comp' && selectedItem.mask && selectedItem.mask.shape !== 'none'
  );
  React.useEffect(() => {
    onEditingMaskChange?.(activeMaskEditing);
  }, [activeMaskEditing, onEditingMaskChange]);

  if (selectedOverlay && onUpdateOverlay) {
    const ovLocalTime = Math.max(0, Math.min(selectedOverlay.duration, localTimeSec));
    const ovEval = evaluateOverlayItemKeyframes(selectedOverlay, ovLocalTime);
    const ovKfGroups = collectAllKeyframeTimes(selectedOverlay.keyframes);
    const ovCurrentKfGroup = ovKfGroups.find((g) => Math.abs(g.timeSec - ovLocalTime) <= 0.06) || null;
    const toggleOvKf = (prop: KeyframeProperty, value: number) =>
      onToggleOverlayKeyframe?.(selectedOverlay.id, prop, value);
    const kindLabel =
      selectedOverlay.kind === 'pip'
        ? 'Obraz w obrazie (PiP)'
        : selectedOverlay.kind === 'broll'
          ? 'Nakładka B-roll'
          : selectedOverlay.kind === 'lower_third'
            ? 'Napis dolny'
            : 'Naklejka';

    return (
      <div className="h-full bg-[#121518] border border-white/[0.06] rounded-xl flex flex-col overflow-hidden">
        <div className="h-11 px-2 border-b border-white/[0.06] flex items-center justify-between gap-1 shrink-0">
          <div className="flex items-center gap-0.5 min-w-0">
            <button
              type="button"
              onClick={() => setOvSection('basic')}
              className={`px-2 h-8 rounded-lg text-[11px] font-medium flex items-center gap-1 cursor-pointer transition-colors whitespace-nowrap ${
                ovSection === 'basic'
                  ? 'bg-[#1b2025] text-[#F1D3A0] font-semibold'
                  : 'text-[#A9B3C1] hover:text-white'
              }`}
            >
              <Layers className="w-3.5 h-3.5 shrink-0" />
              <span>Warstwa V2</span>
            </button>
            <button
              type="button"
              onClick={() => setOvSection('comp')}
              className={`px-2 h-8 rounded-lg text-[11px] font-medium flex items-center gap-1 cursor-pointer transition-colors whitespace-nowrap ${
                ovSection === 'comp'
                  ? 'bg-[#1b2025] text-[#F1D3A0] font-semibold'
                  : 'text-[#A9B3C1] hover:text-white'
              }`}
            >
              <Blend className="w-3.5 h-3.5 shrink-0" />
              <span>Kompozycja</span>
            </button>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {onCollapsePanel && (
              <button
                type="button"
                onClick={onCollapsePanel}
                title="Zwiń inspektor"
                aria-label="Zwiń inspektor"
                className="w-8 h-8 rounded-lg flex items-center justify-center text-[#8490A2] hover:text-white hover:bg-white/[0.06] cursor-pointer"
              >
                <PanelRightClose className="w-4 h-4" />
              </button>
            )}
            {onClearSelectedOverlay && (
              <button
                type="button"
                onClick={onClearSelectedOverlay}
                title="Wróć do ustawień klipu V1"
                aria-label="Zamknij inspekcję nakładki"
                className="w-8 h-8 rounded-lg flex items-center justify-center text-[#A9B3C1] hover:text-white hover:bg-white/[0.06] cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-3.5 custom-scrollbar text-xs">
          <div className="pb-2.5 border-b border-white/[0.06]">
            <p className="font-semibold text-white truncate">{selectedOverlay.name}</p>
            <p className="text-[11px] text-[#A9B3C1] font-mono tabular-nums mt-0.5">
              {kindLabel} · {formatTimeSimple(selectedOverlay.timelineStart)} –{' '}
              {formatTimeSimple(selectedOverlay.timelineStart + selectedOverlay.duration)}
            </p>
          </div>

          {ovSection === 'comp' ? (
            <>
              <CompositingPanel
                blendMode={selectedOverlay.blendMode}
                blendStrength={selectedOverlay.blendStrength}
                mask={ovEval.mask || selectedOverlay.mask}
                chromaKey={selectedOverlay.chromaKey}
                keyframes={selectedOverlay.keyframes}
                localTimeSec={ovLocalTime}
                eyedropperActive={eyedropperActive}
                onToggleEyedropper={onToggleEyedropper}
                onUpdateBlend={(blendMode: BlendMode, blendStrength: number) =>
                  onUpdateOverlay(selectedOverlay.id, { blendMode, blendStrength })
                }
                onUpdateMask={(mask: MaskConfig | undefined) =>
                  onUpdateOverlay(selectedOverlay.id, { mask })
                }
                onUpdateChromaKey={(chromaKey: ChromaKeyConfig | undefined) =>
                  onUpdateOverlay(selectedOverlay.id, { chromaKey })
                }
                onToggleKeyframe={toggleOvKf}
                onSeekLocal={onSeekLocal}
              />
              {ovCurrentKfGroup && onUpdateOverlayKeyframeEasing && (
                <div className="pt-3 border-t border-white/[0.06]">
                  <KeyframeEasingSelector
                    value={ovCurrentKfGroup.easing}
                    onChange={(easing) =>
                      onUpdateOverlayKeyframeEasing(selectedOverlay.id, ovLocalTime, easing)
                    }
                  />
                </div>
              )}
            </>
          ) : (
            <>

          {(selectedOverlay.kind === 'lower_third' || selectedOverlay.kind === 'sticker') && (
            <InspectorAccordion title="Treść i styl" defaultOpen>
          {selectedOverlay.kind === 'lower_third' && (
            <div className="space-y-2">
              <label className="text-[#A9B3C1] font-medium block">Tekst belki</label>
              <input
                type="text"
                value={selectedOverlay.titleText || ''}
                onChange={(e) => onUpdateOverlay(selectedOverlay.id, { titleText: e.target.value })}
                placeholder="Imię lub tytuł"
                aria-label="Tekst główny napisu dolnego"
                className="w-full h-9 px-2.5 rounded-lg bg-[#0a0c0e] border border-white/[0.06] text-white focus:border-[#C7A16B] focus:outline-none"
              />
              <input
                type="text"
                value={selectedOverlay.subtitleText || ''}
                onChange={(e) => onUpdateOverlay(selectedOverlay.id, { subtitleText: e.target.value })}
                placeholder="Podpis / rola"
                aria-label="Podpis napisu dolnego"
                className="w-full h-9 px-2.5 rounded-lg bg-[#0a0c0e] border border-white/[0.06] text-white focus:border-[#C7A16B] focus:outline-none"
              />
              <div className="grid grid-cols-3 gap-1">
                {(
                  [
                    { id: 'modern_bar', label: 'Belka' },
                    { id: 'glass_pill', label: 'Panel' },
                    { id: 'editorial_tag', label: 'Edytor' }
                  ] as Array<{ id: LowerThirdVariant; label: string }>
                ).map((v) => (
                  <button
                    key={v.id}
                    type="button"
                    onClick={() => onUpdateOverlay(selectedOverlay.id, { lowerThirdVariant: v.id })}
                    className={`h-8 rounded-md text-[11px] font-medium cursor-pointer ${
                      (selectedOverlay.lowerThirdVariant || 'modern_bar') === v.id
                        ? 'bg-[#C7A16B] text-[#1C160D] font-bold'
                        : 'bg-[#1b2025] text-[#F5F7FA] hover:bg-[#232930]'
                    }`}
                  >
                    {v.label}
                  </button>
                ))}
              </div>
              <div className="flex items-center justify-between gap-2 pt-1">
                <span className="text-[#A9B3C1]">Kolor akcentu</span>
                <input
                  type="color"
                  value={selectedOverlay.accentColor || '#C7A16B'}
                  onChange={(e) => onUpdateOverlay(selectedOverlay.id, { accentColor: e.target.value })}
                  aria-label="Kolor akcentu napisu dolnego"
                  className="w-9 h-7 rounded bg-transparent border border-white/15 cursor-pointer"
                />
              </div>
            </div>
          )}

          {selectedOverlay.kind === 'sticker' && (
            <div className="space-y-2">
              <label className="text-[#A9B3C1] font-medium block">Tekst naklejki</label>
              <input
                type="text"
                value={selectedOverlay.stickerLabel || selectedOverlay.name}
                onChange={(e) =>
                  onUpdateOverlay(selectedOverlay.id, {
                    stickerLabel: e.target.value,
                    name: e.target.value || selectedOverlay.name
                  })
                }
                aria-label="Etykieta naklejki"
                className="w-full h-9 px-2.5 rounded-lg bg-[#0a0c0e] border border-white/[0.06] text-white focus:border-[#C7A16B] focus:outline-none"
              />
            </div>
          )}
            </InspectorAccordion>
          )}

          {/* Timing */}
          <InspectorAccordion title="Czas na osi" defaultOpen>
          <div className="space-y-2">
            <div className="flex justify-between">
              <span className="text-[#A9B3C1]">Czas startu</span>
              <span className="font-mono tabular-nums text-white">
                {selectedOverlay.timelineStart.toFixed(1)}s
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={Math.max(10, Number((selectedOverlay.timelineStart + 20).toFixed(0)))}
              step={0.1}
              value={selectedOverlay.timelineStart}
              aria-label="Początek nakładki na osi"
              onChange={(e) =>
                onUpdateOverlay(selectedOverlay.id, { timelineStart: parseFloat(e.target.value) })
              }
              className="w-full cursor-pointer"
            />

            <div className="flex justify-between">
              <span className="text-[#A9B3C1]">Czas trwania</span>
              <span className="font-mono tabular-nums text-[#C7A16B] font-semibold">
                {selectedOverlay.duration.toFixed(1)}s
              </span>
            </div>
            <input
              type="range"
              min={0.4}
              max={30}
              step={0.1}
              value={selectedOverlay.duration}
              aria-label="Czas trwania nakładki"
              onChange={(e) =>
                onUpdateOverlay(selectedOverlay.id, { duration: parseFloat(e.target.value) })
              }
              className="w-full cursor-pointer"
            />
          </div>
          </InspectorAccordion>

          {/* Position, Size, Rotation & Opacity with Keyframes */}
          <InspectorAccordion title="Pozycja i wygląd" defaultOpen>
          <div className="space-y-2.5">
            <StudioSlider
              label="Szerokość na kadrze"
              ariaLabel="Rozmiar nakładki"
              value={Math.round(ovEval.widthPct * 100)}
              min={12}
              max={100}
              defaultValue={selectedOverlay.kind === 'pip' ? 32 : 100}
              formatValue={(v) => `${v}%`}
              onChange={(v) => {
                const nextW = v / 100;
                onUpdateOverlay(selectedOverlay.id, { widthPct: nextW });
                if (hasKeyframesForProperty(selectedOverlay.keyframes, 'widthPct')) {
                  toggleOvKf('widthPct', nextW);
                }
              }}
              keyframe={{
                keyframes: selectedOverlay.keyframes,
                property: 'widthPct',
                localTimeSec: ovLocalTime,
                onToggle: () => toggleOvKf('widthPct', ovEval.widthPct),
                onSeekLocal
              }}
            />

            <StudioSlider
              label="Pozycja X"
              ariaLabel="Pozycja pozioma nakładki"
              value={Math.round(ovEval.x * 100)}
              min={5}
              max={95}
              defaultValue={50}
              formatValue={(v) => `${v}%`}
              onChange={(v) => {
                const nextX = v / 100;
                onUpdateOverlay(selectedOverlay.id, { x: nextX });
                if (hasKeyframesForProperty(selectedOverlay.keyframes, 'x')) {
                  toggleOvKf('x', nextX);
                }
              }}
              keyframe={{
                keyframes: selectedOverlay.keyframes,
                property: 'x',
                localTimeSec: ovLocalTime,
                onToggle: () => toggleOvKf('x', ovEval.x),
                onSeekLocal
              }}
            />

            <StudioSlider
              label="Pozycja Y"
              ariaLabel="Pozycja pionowa nakładki"
              value={Math.round(ovEval.y * 100)}
              min={5}
              max={95}
              defaultValue={50}
              formatValue={(v) => `${v}%`}
              onChange={(v) => {
                const nextY = v / 100;
                onUpdateOverlay(selectedOverlay.id, { y: nextY });
                if (hasKeyframesForProperty(selectedOverlay.keyframes, 'y')) {
                  toggleOvKf('y', nextY);
                }
              }}
              keyframe={{
                keyframes: selectedOverlay.keyframes,
                property: 'y',
                localTimeSec: ovLocalTime,
                onToggle: () => toggleOvKf('y', ovEval.y),
                onSeekLocal
              }}
            />

            <StudioSlider
              label="Obrót"
              ariaLabel="Obrót nakładki"
              value={Math.round(ovEval.rotation)}
              min={-180}
              max={180}
              defaultValue={0}
              formatValue={(v) => `${v}°`}
              onChange={(v) => {
                onUpdateOverlay(selectedOverlay.id, { rotation: v });
                if (hasKeyframesForProperty(selectedOverlay.keyframes, 'rotation')) {
                  toggleOvKf('rotation', v);
                }
              }}
              keyframe={{
                keyframes: selectedOverlay.keyframes,
                property: 'rotation',
                localTimeSec: ovLocalTime,
                onToggle: () => toggleOvKf('rotation', ovEval.rotation),
                onSeekLocal
              }}
            />

            <StudioSlider
              label="Krycie"
              ariaLabel="Przezroczystość nakładki"
              value={Math.round(ovEval.opacity * 100)}
              min={0}
              max={100}
              defaultValue={100}
              formatValue={(v) => `${v}%`}
              onChange={(v) => {
                const nextOp = v / 100;
                onUpdateOverlay(selectedOverlay.id, { opacity: nextOp });
                if (hasKeyframesForProperty(selectedOverlay.keyframes, 'opacity')) {
                  toggleOvKf('opacity', nextOp);
                }
              }}
              keyframe={{
                keyframes: selectedOverlay.keyframes,
                property: 'opacity',
                localTimeSec: ovLocalTime,
                onToggle: () => toggleOvKf('opacity', ovEval.opacity),
                onSeekLocal
              }}
            />

            {ovCurrentKfGroup && onUpdateOverlayKeyframeEasing && (
              <div className="pt-1.5 border-t border-white/[0.06]">
                <KeyframeEasingSelector
                  value={ovCurrentKfGroup.easing}
                  onChange={(easing) =>
                    onUpdateOverlayKeyframeEasing(selectedOverlay.id, ovLocalTime, easing)
                  }
                />
              </div>
            )}

            {(selectedOverlay.kind === 'pip' || selectedOverlay.kind === 'broll') && (
              <>
                <div className="flex justify-between">
                  <span className="text-[#A9B3C1]">Zaokrąglenie rogów</span>
                  <span className="font-mono tabular-nums text-white">
                    {selectedOverlay.borderRadius}px
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={32}
                  value={selectedOverlay.borderRadius}
                  aria-label="Zaokrąglenie rogów nakładki"
                  onChange={(e) =>
                    onUpdateOverlay(selectedOverlay.id, {
                      borderRadius: parseInt(e.target.value, 10)
                    })
                  }
                  className="w-full cursor-pointer"
                />
              </>
            )}

            <div className="space-y-1 pt-1">
              <label htmlFor="ov-anim" className="text-[#A9B3C1] block">
                Animacja pojawienia
              </label>
              <select
                id="ov-anim"
                value={selectedOverlay.animation}
                onChange={(e) =>
                  onUpdateOverlay(selectedOverlay.id, {
                    animation: e.target.value as OverlayAnimation
                  })
                }
                className="w-full h-9 px-2.5 rounded-lg bg-[#0a0c0e] border border-white/[0.06] text-white focus:border-[#C7A16B] focus:outline-none"
              >
                {OVERLAY_ANIM_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
          </InspectorAccordion>

          {/* Audio controls for video PiP / B-roll */}
          {selectedOverlayClip?.type === 'video' && selectedOverlayClip.hasAudio && (
            <InspectorAccordion title="Audio nakładki">
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[#A9B3C1]">Dźwięk nakładki</span>
                <button
                  type="button"
                  onClick={() =>
                    onUpdateOverlay(selectedOverlay.id, { muted: !selectedOverlay.muted })
                  }
                  className="inline-flex items-center gap-1 text-[11px] text-[#F5F7FA] hover:text-[#C7A16B] cursor-pointer"
                >
                  {selectedOverlay.muted ? (
                    <VolumeX className="w-3.5 h-3.5" />
                  ) : (
                    <Volume2 className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {selectedOverlay.muted
                      ? 'Wyciszony'
                      : `${Math.round((selectedOverlay.volume ?? 0.75) * 100)}%`}
                  </span>
                </button>
              </div>
              <input
                type="range"
                min={0}
                max={150}
                value={selectedOverlay.muted ? 0 : Math.round((selectedOverlay.volume ?? 0.75) * 100)}
                aria-label="Głośność nakładki wideo"
                onChange={(e) =>
                  onUpdateOverlay(selectedOverlay.id, {
                    muted: false,
                    volume: parseInt(e.target.value, 10) / 100
                  })
                }
                className="w-full cursor-pointer"
              />
            </div>
            </InspectorAccordion>
          )}

          {/* Actions */}
          <div className="grid grid-cols-2 gap-1.5 pt-3 border-t border-white/[0.06]">
            {onDuplicateOverlay && (
              <button
                type="button"
                onClick={() => onDuplicateOverlay(selectedOverlay.id)}
                className="h-9 rounded-lg bg-[#1b2025] hover:bg-[#232930] text-[#F5F7FA] text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>Duplikuj</span>
              </button>
            )}
            {onDeleteOverlay && (
              <button
                type="button"
                onClick={() => onDeleteOverlay(selectedOverlay.id)}
                className="h-9 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Usuń</span>
              </button>
            )}
          </div>
            </>
          )}
        </div>
      </div>
    );
  }

  if (!selectedItem || !selectedClip) {
    return (
      <div className="h-full bg-[#121518] border border-white/[0.06] rounded-xl flex flex-col overflow-hidden">
        <div className="h-11 px-3 border-b border-white/[0.06] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Sliders className="w-3.5 h-3.5 text-[#C7A16B]" />
            <span className="text-xs font-semibold text-white">Projekt i kadr</span>
          </div>
          {onCollapsePanel && (
            <button
              type="button"
              onClick={onCollapsePanel}
              title="Zwiń inspektor"
              aria-label="Zwiń inspektor"
              className="w-8 h-8 rounded-lg flex items-center justify-center text-[#8490A2] hover:text-white hover:bg-white/[0.06] cursor-pointer"
            >
              <PanelRightClose className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-4 custom-scrollbar text-xs">
          {projectSettings && onChangeAspectRatio && onUpdateSettings ? (
            <>
              <div className="space-y-1.5">
                <span className="text-[11px] font-medium text-[#A9B3C1] block">Proporcje kadru</span>
                <div className="grid grid-cols-4 gap-1">
                  {(['16:9', '9:16', '1:1', '4:3'] as AspectRatioMode[]).map((ratio) => (
                    <button
                      key={ratio}
                      type="button"
                      onClick={() => onChangeAspectRatio(ratio)}
                      className={`h-8 rounded-lg font-mono tabular-nums text-[11px] font-semibold cursor-pointer transition-colors ${
                        projectSettings.aspectRatio === ratio
                          ? 'bg-[#C7A16B] text-[#1C160D]'
                          : 'bg-[#0a0c0e] border border-white/[0.06] text-[#A9B3C1] hover:text-white'
                      }`}
                    >
                      {ratio}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5 pt-2.5 border-t border-white/[0.06]">
                <span className="text-[11px] font-medium text-[#A9B3C1] block">Domyślne kadrowanie</span>
                <div className="grid grid-cols-3 gap-1">
                  {(['fit', 'fill', 'blur'] as FitMode[]).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => onUpdateSettings({ fitMode: mode })}
                      className={`h-8 rounded-lg text-[11px] font-medium cursor-pointer transition-colors ${
                        projectSettings.fitMode === mode
                          ? 'bg-[#C7A16B] text-[#1C160D] font-bold'
                          : 'bg-[#0a0c0e] border border-white/[0.06] text-[#A9B3C1] hover:text-white'
                      }`}
                    >
                      {mode === 'fit' ? 'Dopasuj' : mode === 'fill' ? 'Wypełnij' : 'Rozmyj'}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 pt-2.5 border-t border-white/[0.06]">
                <div className="space-y-1">
                  <span className="text-[11px] text-[#A9B3C1] block">Klatkaż (FPS)</span>
                  <div className="grid grid-cols-3 gap-1">
                    {([24, 30, 60] as const).map((fps) => (
                      <button
                        key={fps}
                        type="button"
                        onClick={() => onUpdateSettings({ targetFps: fps })}
                        className={`h-8 rounded-md font-mono text-[11px] font-semibold cursor-pointer ${
                          projectSettings.targetFps === fps
                            ? 'bg-[#C7A16B]/20 border border-[#C7A16B] text-[#F1D3A0]'
                            : 'bg-[#0a0c0e] border border-white/[0.06] text-[#A9B3C1] hover:text-white'
                        }`}
                      >
                        {fps}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="space-y-1">
                  <label htmlFor="insp-empty-lb" className="text-[11px] text-[#A9B3C1] block">
                    Pasy kinowe
                  </label>
                  <select
                    id="insp-empty-lb"
                    value={projectSettings.letterbox}
                    onChange={(e) => onUpdateSettings({ letterbox: e.target.value as LetterboxMode })}
                    className="w-full h-8 px-2 rounded-md bg-[#0a0c0e] border border-white/[0.06] text-[11px] text-white"
                  >
                    <option value="none">Brak</option>
                    <option value="1.85:1">1.85:1</option>
                    <option value="2.39:1">2.39:1</option>
                  </select>
                </div>
              </div>

              <div className="pt-3 border-t border-white/[0.06] space-y-2">
                {onOpenSmartMontage && (
                  <button
                    type="button"
                    onClick={onOpenSmartMontage}
                    className="w-full h-9 rounded-lg bg-[#C7A16B]/15 hover:bg-[#C7A16B]/25 border border-[#C7A16B]/40 text-[#F1D3A0] font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Wand2 className="w-3.5 h-3.5" />
                    <span>Auto-Montaż AI</span>
                  </button>
                )}
                {onImportClick && (
                  <button
                    type="button"
                    onClick={onImportClick}
                    className="w-full h-9 rounded-lg bg-[#1b2025] hover:bg-[#232930] border border-white/[0.06] text-[#F5F7FA] font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5 text-[#C7A16B]" />
                    <span>Dodaj pliki na oś</span>
                  </button>
                )}
                <p className="text-[11px] text-[#7B8696] leading-relaxed text-center pt-1">
                  Kliknij ujęcie na osi czasu, aby edytować jego tempo, kadr, przejścia i maski.
                </p>
              </div>
            </>
          ) : (
            <div className="py-8 text-center space-y-2">
              <p className="font-semibold text-white">Brak zaznaczonego ujęcia</p>
              <p className="text-[11px] text-[#A9B3C1]">
                Kliknij klip na osi czasu, aby zmienić jego czas, kadr, przejście lub planszę tytułową.
              </p>
            </div>
          )}
        </div>
      </div>
    );
  }

  const isImage = selectedClip.type === 'image';
  const speed = selectedItem.speed || 1;
  const fullVideoDuration = Math.max(0.5, Number((selectedClip.duration / speed).toFixed(2)));
  const isTrimmedVideo =
    !isImage &&
    (selectedItem.sourceStart > 0.05 || Math.abs(selectedItem.duration - fullVideoDuration) > 0.15);
  const itemLocalTime = Math.max(0, Math.min(selectedItem.duration, localTimeSec));
  const itemEval = evaluateTimelineItemKeyframes(selectedItem, itemLocalTime);
  const itemKfGroups = collectAllKeyframeTimes(selectedItem.keyframes);
  const itemCurrentKfGroup =
    itemKfGroups.find((g) => Math.abs(g.timeSec - itemLocalTime) <= 0.06) || null;
  const toggleItemKf = (prop: KeyframeProperty, value: number) =>
    onToggleItemKeyframe?.(selectedItem.id, prop, value);

  return (
    <div className="h-full bg-[#121518] border border-white/[0.06] rounded-xl flex flex-col overflow-hidden">
      <div className="h-11 px-1.5 border-b border-white/[0.06] flex items-center justify-between gap-1 shrink-0">
        <div className="flex items-center gap-0.5 min-w-0">
          <button
            type="button"
            onClick={() => setSection('basic')}
            className={`px-2 h-8 rounded-lg text-[11px] font-medium flex items-center gap-1 cursor-pointer transition-colors whitespace-nowrap ${
              section === 'basic'
                ? 'bg-[#1b2025] text-[#F1D3A0] font-semibold'
                : 'text-[#A9B3C1] hover:text-white'
            }`}
          >
            <Sliders className="w-3.5 h-3.5 shrink-0" />
            <span>Klip</span>
          </button>
          <button
            type="button"
            onClick={() => setSection('comp')}
            className={`px-2 h-8 rounded-lg text-[11px] font-medium flex items-center gap-1 cursor-pointer transition-colors whitespace-nowrap ${
              section === 'comp'
                ? 'bg-[#1b2025] text-[#F1D3A0] font-semibold'
                : 'text-[#A9B3C1] hover:text-white'
            }`}
          >
            <Blend className="w-3.5 h-3.5 shrink-0" />
            <span>Komp.</span>
          </button>
          <button
            type="button"
            onClick={() => setSection('fx')}
            className={`px-2 h-8 rounded-lg text-[11px] font-medium flex items-center gap-1 cursor-pointer transition-colors whitespace-nowrap ${
              section === 'fx'
                ? 'bg-[#1b2025] text-[#F1D3A0] font-semibold'
                : 'text-[#A9B3C1] hover:text-white'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5 shrink-0" />
            <span>Efekty</span>
          </button>
        </div>

        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => onMoveOrder('prev')}
            disabled={!canMovePrev}
            aria-label="Przesuń ujęcie w lewo"
            className="w-8 h-8 flex items-center justify-center rounded-lg text-[#A9B3C1] hover:text-white hover:bg-white/[0.06] disabled:opacity-30 cursor-pointer"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => onMoveOrder('next')}
            disabled={!canMoveNext}
            aria-label="Przesuń ujęcie w prawo"
            className="w-8 h-8 flex items-center justify-center rounded-lg text-[#A9B3C1] hover:text-white hover:bg-white/[0.06] disabled:opacity-30 cursor-pointer"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
          {onCollapsePanel && (
            <button
              type="button"
              onClick={onCollapsePanel}
              title="Zwiń inspektor"
              aria-label="Zwiń inspektor"
              className="w-8 h-8 flex items-center justify-center rounded-lg text-[#8490A2] hover:text-white hover:bg-white/[0.06] cursor-pointer"
            >
              <PanelRightClose className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-4 custom-scrollbar text-xs">
        <div className="pb-2.5 border-b border-white/[0.06]">
          <p className="font-semibold text-white truncate">{selectedClip.name}</p>
          <p className="text-[11px] text-[#A9B3C1] font-mono tabular-nums mt-0.5">
            {isImage ? 'Zdjęcie' : 'Wideo'} · {selectedClip.width}×{selectedClip.height} ·{' '}
            {formatTimeSimple(selectedItem.duration)}
          </p>
        </div>

        {section === 'basic' ? (
          <div className="space-y-4">
            <InspectorAccordion title="Czas i prędkość" defaultOpen>
            {/* Duration */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label htmlFor="inspector-duration" className="text-[#A9B3C1] font-medium">
                  Czas trwania
                </label>
                <span className="font-mono tabular-nums text-[#C7A16B] font-semibold">
                  {selectedItem.duration.toFixed(1)}s
                </span>
              </div>
              <input
                id="inspector-duration"
                type="range"
                min={0.5}
                max={isImage ? 120 : Math.max(1, Number(((selectedClip.duration - selectedItem.sourceStart) / speed).toFixed(2)))}
                step={0.1}
                value={selectedItem.duration}
                onChange={(e) => {
                  const nextDur = parseFloat(e.target.value);
                  onUpdateItem(selectedItem.id, {
                    duration: nextDur,
                    sourceEnd: Number((selectedItem.sourceStart + nextDur * speed).toFixed(2))
                  });
                }}
                className="w-full cursor-pointer"
              />
              {isImage && (
                <button
                  type="button"
                  onClick={() => onApplyDurationToAllImages(selectedItem.duration)}
                  className="text-[11px] text-[#C7A16B] hover:underline cursor-pointer"
                >
                  Zastosuj {selectedItem.duration.toFixed(1)}s do wszystkich zdjęć
                </button>
              )}
              {isTrimmedVideo && (
                <button
                  type="button"
                  onClick={() =>
                    onUpdateItem(selectedItem.id, {
                      sourceStart: 0,
                      sourceEnd: selectedClip.duration,
                      duration: fullVideoDuration
                    })
                  }
                  className="inline-flex items-center gap-1 text-[11px] text-[#C7A16B] hover:underline cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Przywróć pełny klip</span>
                </button>
              )}
            </div>

            {/* Speed (for video) */}
            {!isImage && (
              <div className="space-y-2 pt-3 border-t border-white/[0.06]">
                <div className="flex items-center justify-between">
                  <label htmlFor="inspector-speed" className="text-[#A9B3C1] font-medium">
                    Prędkość
                  </label>
                  <span className="font-mono tabular-nums text-white">{speed.toFixed(2)}×</span>
                </div>
                <input
                  id="inspector-speed"
                  type="range"
                  min={0.25}
                  max={4}
                  step={0.05}
                  value={speed}
                  onChange={(e) => {
                    const nextSpeed = parseFloat(e.target.value);
                    const sourceSpan = Math.max(0.2, selectedItem.sourceEnd - selectedItem.sourceStart);
                    onUpdateItem(selectedItem.id, {
                      speed: nextSpeed,
                      duration: Number((sourceSpan / nextSpeed).toFixed(2))
                    });
                  }}
                  className="w-full cursor-pointer"
                />
                <div className="grid grid-cols-5 gap-1">
                  {([0.5, 0.75, 1, 1.5, 2] as const).map((preset) => {
                    const active = Math.abs(speed - preset) < 0.03;
                    return (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => {
                          const sourceSpan = Math.max(0.2, selectedItem.sourceEnd - selectedItem.sourceStart);
                          onUpdateItem(selectedItem.id, {
                            speed: preset,
                            duration: Number((sourceSpan / preset).toFixed(2))
                          });
                        }}
                        className={`h-7 rounded-md font-mono text-[10.5px] font-semibold cursor-pointer transition-colors ${
                          active
                            ? 'bg-[#C7A16B]/20 border border-[#C7A16B] text-[#F1D3A0]'
                            : 'bg-[#0a0c0e] border border-white/[0.06] text-[#A9B3C1] hover:text-white'
                        }`}
                      >
                        {preset}×
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            </InspectorAccordion>

            {/* Audio volume & Detach Audio (for video) */}
            {!isImage && selectedClip.hasAudio && (
              <InspectorAccordion title="Audio klipu">
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[#A9B3C1] font-medium">Głośność klipu</span>
                  <button
                    type="button"
                    onClick={() => onUpdateItem(selectedItem.id, { muted: !selectedItem.muted })}
                    className="inline-flex items-center gap-1 text-[11px] text-[#F5F7FA] hover:text-[#C7A16B] cursor-pointer"
                  >
                    {selectedItem.muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                    <span>{selectedItem.muted ? 'Wyciszony' : `${Math.round(selectedItem.volume * 100)}%`}</span>
                  </button>
                </div>
                <input
                  type="range"
                  min={0}
                  max={150}
                  value={selectedItem.muted ? 0 : Math.round(selectedItem.volume * 100)}
                  aria-label="Głośność klipu"
                  onChange={(e) =>
                    onUpdateItem(selectedItem.id, {
                      muted: false,
                      volume: parseInt(e.target.value, 10) / 100
                    })
                  }
                  className="w-full cursor-pointer"
                />
                {onDetachAudio && (
                  <button
                    type="button"
                    onClick={onDetachAudio}
                    className="w-full h-8 rounded-lg bg-[#0a0c0e] hover:bg-[#1b2025] border border-white/[0.06] text-[11px] font-medium text-[#F1D3A0] flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                  >
                    <Unlink className="w-3.5 h-3.5" />
                    <span>Odłącz audio na ścieżkę A2</span>
                  </button>
                )}
              </div>
              </InspectorAccordion>
            )}

            {/* Fade In / Fade Out for video clips */}
            {!isImage && (
              <InspectorAccordion title="Wygaszanie">
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-[#A9B3C1]">Fade In</span>
                    <span className="font-mono tabular-nums text-white">
                      {(selectedItem.fadeIn || 0).toFixed(1)}s
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={Math.max(0.5, Number((selectedItem.duration * 0.45).toFixed(1)))}
                    step={0.1}
                    value={Math.min(selectedItem.duration * 0.45, selectedItem.fadeIn || 0)}
                    aria-label="Zanikanie wejścia klipu (Fade In)"
                    onChange={(e) =>
                      onUpdateItem(selectedItem.id, { fadeIn: parseFloat(e.target.value) })
                    }
                    className="w-full cursor-pointer"
                  />
                </div>
                <div className="space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-[#A9B3C1]">Fade Out</span>
                    <span className="font-mono tabular-nums text-white">
                      {(selectedItem.fadeOut || 0).toFixed(1)}s
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={Math.max(0.5, Number((selectedItem.duration * 0.45).toFixed(1)))}
                    step={0.1}
                    value={Math.min(selectedItem.duration * 0.45, selectedItem.fadeOut || 0)}
                    aria-label="Zanikanie wyjścia klipu (Fade Out)"
                    onChange={(e) =>
                      onUpdateItem(selectedItem.id, { fadeOut: parseFloat(e.target.value) })
                    }
                    className="w-full cursor-pointer"
                  />
                </div>
              </div>
              </InspectorAccordion>
            )}

            {/* Framing, Ken Burns & Rotation */}
            <InspectorAccordion title="Kadr i ruch">
            <div className="space-y-2.5">
              <p className="text-[#A9B3C1] font-medium">Kadrowanie, ruch i obrót</p>
              <div className="grid grid-cols-3 gap-1.5">
                {(['fit', 'fill', 'blur'] as FitMode[]).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => onUpdateItem(selectedItem.id, { fitMode: mode })}
                    className={`h-8 rounded-lg text-[11px] font-medium cursor-pointer transition-colors ${
                      selectedItem.fitMode === mode
                        ? 'bg-[#C7A16B] text-[#1C160D] font-bold'
                        : 'bg-[#1b2025] text-[#F5F7FA] hover:bg-[#232930]'
                    }`}
                  >
                    {mode === 'fit' ? 'Dopasuj' : mode === 'fill' ? 'Wypełnij' : 'Rozmyj'}
                  </button>
                ))}
              </div>

              <div className="space-y-1.5 pt-1">
                <label htmlFor="inspector-ken-burns" className="text-[#A9B3C1] block">
                  Ruch kadru (Ken Burns)
                </label>
                <select
                  id="inspector-ken-burns"
                  value={selectedItem.kenBurns ?? (isImage ? 'zoom_in' : 'none')}
                  onChange={(e) =>
                    onUpdateItem(selectedItem.id, { kenBurns: e.target.value as KenBurnsPreset })
                  }
                  className="w-full h-9 px-2.5 rounded-lg bg-[#0a0c0e] border border-white/[0.06] text-white focus:border-[#C7A16B] focus:outline-none"
                >
                  {KEN_BURNS_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <StudioSlider
                label="Powiększenie"
                ariaLabel="Powiększenie kadru"
                value={Number(itemEval.scale.toFixed(2))}
                min={0.5}
                max={3}
                step={0.05}
                defaultValue={1}
                formatValue={(v) => `${v.toFixed(2)}×`}
                onChange={(nextScale) => {
                  onUpdateItem(selectedItem.id, { scale: nextScale });
                  if (hasKeyframesForProperty(selectedItem.keyframes, 'scale')) {
                    toggleItemKf('scale', nextScale);
                  }
                }}
                keyframe={{
                  keyframes: selectedItem.keyframes,
                  property: 'scale',
                  localTimeSec: itemLocalTime,
                  onToggle: () => toggleItemKf('scale', itemEval.scale),
                  onSeekLocal
                }}
              />

              <StudioSlider
                label="Pozycja X"
                ariaLabel="Przesunięcie poziome kadru"
                value={Math.round(itemEval.panX * 100)}
                min={-50}
                max={50}
                step={1}
                defaultValue={0}
                formatValue={(v) => `${v}%`}
                onChange={(v) => {
                  const nextX = v / 100;
                  onUpdateItem(selectedItem.id, { panX: nextX });
                  if (hasKeyframesForProperty(selectedItem.keyframes, 'x')) {
                    toggleItemKf('x', nextX);
                  }
                }}
                keyframe={{
                  keyframes: selectedItem.keyframes,
                  property: 'x',
                  localTimeSec: itemLocalTime,
                  onToggle: () => toggleItemKf('x', itemEval.panX),
                  onSeekLocal
                }}
              />

              <StudioSlider
                label="Pozycja Y"
                ariaLabel="Przesunięcie pionowe kadru"
                value={Math.round(itemEval.panY * 100)}
                min={-50}
                max={50}
                step={1}
                defaultValue={0}
                formatValue={(v) => `${v}%`}
                onChange={(v) => {
                  const nextY = v / 100;
                  onUpdateItem(selectedItem.id, { panY: nextY });
                  if (hasKeyframesForProperty(selectedItem.keyframes, 'y')) {
                    toggleItemKf('y', nextY);
                  }
                }}
                keyframe={{
                  keyframes: selectedItem.keyframes,
                  property: 'y',
                  localTimeSec: itemLocalTime,
                  onToggle: () => toggleItemKf('y', itemEval.panY),
                  onSeekLocal
                }}
              />

              <StudioSlider
                label="Krycie"
                ariaLabel="Krycie klipu"
                value={Math.round(itemEval.opacity * 100)}
                min={0}
                max={100}
                step={1}
                defaultValue={100}
                formatValue={(v) => `${v}%`}
                onChange={(v) => {
                  const nextOp = v / 100;
                  onUpdateItem(selectedItem.id, { opacity: nextOp });
                  if (hasKeyframesForProperty(selectedItem.keyframes, 'opacity')) {
                    toggleItemKf('opacity', nextOp);
                  }
                }}
                keyframe={{
                  keyframes: selectedItem.keyframes,
                  property: 'opacity',
                  localTimeSec: itemLocalTime,
                  onToggle: () => toggleItemKf('opacity', itemEval.opacity),
                  onSeekLocal
                }}
              />

              {itemCurrentKfGroup && onUpdateItemKeyframeEasing && (
                <div className="pt-1.5 border-t border-white/[0.06]">
                  <KeyframeEasingSelector
                    value={itemCurrentKfGroup.easing}
                    onChange={(easing) =>
                      onUpdateItemKeyframeEasing(selectedItem.id, itemLocalTime, easing)
                    }
                  />
                </div>
              )}

              <p className="text-[10px] leading-snug text-[#7B8696]">
                Przeciągnij kadr na podglądzie lub użyj ◆ do animacji klatek kluczowych.
              </p>

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    onUpdateItem(selectedItem.id, {
                      rotation: ((selectedItem.rotation + 90) % 360) as 0 | 90 | 180 | 270
                    })
                  }
                  className="h-9 rounded-lg bg-[#1b2025] hover:bg-[#232930] text-[#F5F7FA] text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <RotateCw className="w-3.5 h-3.5 text-[#C7A16B]" />
                  <span>Obróć ({Math.round(selectedItem.rotation)}°)</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onUpdateItem(selectedItem.id, {
                      scale: 1,
                      panX: 0,
                      panY: 0,
                      opacity: 1,
                      rotation: 0
                    })
                  }
                  className="h-9 rounded-lg bg-[#0a0c0e] hover:bg-[#1b2025] border border-white/[0.06] text-[#A9B3C1] hover:text-white text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Resetuj kadr</span>
                </button>
              </div>
            </div>
            </InspectorAccordion>

            {/* Actions */}
            <div className="grid grid-cols-2 gap-1.5 pt-3 border-t border-white/[0.06]">
              <button
                type="button"
                onClick={() => onDuplicateItem(selectedItem.id)}
                className="h-9 rounded-lg bg-[#1b2025] hover:bg-[#232930] text-[#F5F7FA] text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>Duplikuj</span>
              </button>
              <button
                type="button"
                onClick={() => onDeleteItem(selectedItem.id)}
                className="h-9 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Usuń</span>
              </button>
            </div>
          </div>
        ) : section === 'comp' ? (
          <div className="space-y-4">
            <CompositingPanel
              blendMode={selectedItem.blendMode}
              blendStrength={selectedItem.blendStrength}
              mask={itemEval.mask || selectedItem.mask}
              chromaKey={selectedItem.chromaKey}
              keyframes={selectedItem.keyframes}
              localTimeSec={itemLocalTime}
              eyedropperActive={eyedropperActive}
              onToggleEyedropper={onToggleEyedropper}
              onUpdateBlend={(blendMode: BlendMode, blendStrength: number) =>
                onUpdateItem(selectedItem.id, { blendMode, blendStrength })
              }
              onUpdateMask={(mask: MaskConfig | undefined) =>
                onUpdateItem(selectedItem.id, { mask })
              }
              onUpdateChromaKey={(chromaKey: ChromaKeyConfig | undefined) =>
                onUpdateItem(selectedItem.id, { chromaKey })
              }
              onToggleKeyframe={toggleItemKf}
              onSeekLocal={onSeekLocal}
            />
            {itemCurrentKfGroup && onUpdateItemKeyframeEasing && (
              <div className="pt-3 border-t border-white/[0.06]">
                <KeyframeEasingSelector
                  value={itemCurrentKfGroup.easing}
                  onChange={(easing) =>
                    onUpdateItemKeyframeEasing(selectedItem.id, itemLocalTime, easing)
                  }
                />
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            <div className="space-y-2">
              <label htmlFor="trans-in" className="text-[#A9B3C1] font-medium block">
                Przejście wejścia
              </label>
              <select
                id="trans-in"
                value={selectedItem.transitionIn}
                onChange={(e) =>
                  onUpdateItem(selectedItem.id, { transitionIn: e.target.value as TransitionType })
                }
                className="w-full h-9 px-2.5 rounded-lg bg-[#0a0c0e] border border-white/[0.06] text-white focus:border-[#C7A16B] focus:outline-none"
              >
                {TRANSITION_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-2">
              <label htmlFor="trans-out" className="text-[#A9B3C1] font-medium block">
                Przejście wyjścia
              </label>
              <select
                id="trans-out"
                value={selectedItem.transitionOut}
                onChange={(e) =>
                  onUpdateItem(selectedItem.id, { transitionOut: e.target.value as TransitionType })
                }
                className="w-full h-9 px-2.5 rounded-lg bg-[#0a0c0e] border border-white/[0.06] text-white focus:border-[#C7A16B] focus:outline-none"
              >
                {TRANSITION_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <div className="flex justify-between">
                <span className="text-[#A9B3C1]">Czas przejścia</span>
                <span className="font-mono tabular-nums text-white">
                  {selectedItem.transitionDuration.toFixed(1)}s
                </span>
              </div>
              <input
                type="range"
                min={0.2}
                max={4}
                step={0.1}
                value={selectedItem.transitionDuration}
                onChange={(e) =>
                  onUpdateItem(selectedItem.id, { transitionDuration: parseFloat(e.target.value) })
                }
                className="w-full cursor-pointer"
              />
              {onApplyTransitionToAll && (
                <button
                  type="button"
                  onClick={() =>
                    onApplyTransitionToAll(selectedItem.transitionIn, selectedItem.transitionDuration)
                  }
                  className="w-full h-8 mt-1 rounded-lg bg-[#C7A16B]/12 hover:bg-[#C7A16B]/22 border border-[#C7A16B]/35 text-[#F1D3A0] text-[11px] font-semibold cursor-pointer transition-colors"
                >
                  Zastosuj przejście wejścia do wszystkich ujęć
                </button>
              )}
            </div>

            {/* Title card */}
            <div className="pt-3 border-t border-white/[0.06] space-y-2.5">
              <label className="flex items-center justify-between cursor-pointer">
                <span className="text-[#F5F7FA] font-medium">Plansza tytułowa (Intro)</span>
                <input
                  type="checkbox"
                  checked={Boolean(selectedItem.titleCard?.enabled)}
                  onChange={(e) =>
                    onUpdateItem(selectedItem.id, {
                      titleCard: {
                        enabled: e.target.checked,
                        text: selectedItem.titleCard?.text || 'Tytuł sceny',
                        subtitle: selectedItem.titleCard?.subtitle || '',
                        duration: selectedItem.titleCard?.duration || 2.0,
                        backgroundColor:
                          selectedItem.titleCard?.backgroundColor || 'rgba(11, 13, 18, 0.78)',
                        accentColor: selectedItem.titleCard?.accentColor || '#C7A16B',
                        animation: selectedItem.titleCard?.animation || 'zoom_fade',
                        templateStyle: selectedItem.titleCard?.templateStyle || 'cinema_bar'
                      }
                    })
                  }
                  className="accent-[#C7A16B] w-4 h-4 cursor-pointer"
                />
              </label>
              {selectedItem.titleCard?.enabled && (
                <div className="space-y-2">
                  <div className="grid grid-cols-2 gap-1">
                    {TITLE_CARD_TEMPLATES.map((tpl) => (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={() =>
                          onUpdateItem(selectedItem.id, {
                            titleCard: createCardOverlayFromTemplate(
                              tpl,
                              'intro',
                              selectedItem.titleCard?.text,
                              selectedItem.titleCard?.subtitle,
                              selectedItem.titleCard?.duration || 2.5
                            )
                          })
                        }
                        className={`h-7 px-2 rounded-md text-[10.5px] font-medium truncate cursor-pointer ${
                          selectedItem.titleCard?.templateStyle === tpl.templateStyle &&
                          selectedItem.titleCard?.animation === tpl.animation
                            ? 'bg-[#C7A16B]/20 border border-[#C7A16B] text-[#F1D3A0]'
                            : 'bg-[#0a0c0e] border border-white/[0.06] text-[#A9B3C1] hover:text-white'
                        }`}
                      >
                        {tpl.name}
                      </button>
                    ))}
                  </div>
                  <input
                    type="text"
                    value={selectedItem.titleCard.text}
                    onChange={(e) =>
                      onUpdateItem(selectedItem.id, {
                        titleCard: { ...selectedItem.titleCard!, text: e.target.value }
                      })
                    }
                    placeholder="Tekst główny"
                    aria-label="Tekst planszy tytułowej"
                    className="w-full h-9 px-2.5 rounded-lg bg-[#0a0c0e] border border-white/[0.06] text-white placeholder:text-[#7B8696] focus:border-[#C7A16B] focus:outline-none"
                  />
                  <input
                    type="text"
                    value={selectedItem.titleCard.subtitle || ''}
                    onChange={(e) =>
                      onUpdateItem(selectedItem.id, {
                        titleCard: { ...selectedItem.titleCard!, subtitle: e.target.value }
                      })
                    }
                    placeholder="Podtytuł (opcjonalnie)"
                    aria-label="Podtytuł planszy tytułowej"
                    className="w-full h-9 px-2.5 rounded-lg bg-[#0a0c0e] border border-white/[0.06] text-white placeholder:text-[#7B8696] focus:border-[#C7A16B] focus:outline-none"
                  />
                  <div className="grid grid-cols-2 gap-1.5">
                    <select
                      value={selectedItem.titleCard.templateStyle || 'cinema_bar'}
                      aria-label="Styl planszy tytułowej"
                      onChange={(e) =>
                        onUpdateItem(selectedItem.id, {
                          titleCard: {
                            ...selectedItem.titleCard!,
                            templateStyle: e.target.value as CardTemplateStyle
                          }
                        })
                      }
                      className="h-8 px-2 rounded-lg bg-[#0a0c0e] border border-white/[0.06] text-[11px] text-white"
                    >
                      {CARD_STYLE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    <select
                      value={selectedItem.titleCard.animation || 'zoom_fade'}
                      aria-label="Animacja planszy tytułowej"
                      onChange={(e) =>
                        onUpdateItem(selectedItem.id, {
                          titleCard: {
                            ...selectedItem.titleCard!,
                            animation: e.target.value as TitleEntranceStyle
                          }
                        })
                      }
                      className="h-8 px-2 rounded-lg bg-[#0a0c0e] border border-white/[0.06] text-[11px] text-white"
                    >
                      {CARD_ANIM_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px]">
                      <span className="text-[#A9B3C1]">Czas planszy</span>
                      <span className="font-mono tabular-nums text-white">
                        {selectedItem.titleCard.duration.toFixed(1)}s
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[#A9B3C1]">Kolor akcentu</span>
                      <input
                        type="color"
                        value={selectedItem.titleCard.accentColor || '#C7A16B'}
                        aria-label="Kolor akcentu planszy tytułowej"
                        onChange={(e) =>
                          onUpdateItem(selectedItem.id, {
                            titleCard: {
                              ...selectedItem.titleCard!,
                              accentColor: e.target.value
                            }
                          })
                        }
                        className="w-8 h-6 rounded bg-transparent border border-white/15 cursor-pointer"
                      />
                    </div>
                    <input
                      type="range"
                      min={0.5}
                      max={Math.max(0.5, Number(selectedItem.duration.toFixed(1)))}
                      step={0.1}
                      value={Math.min(selectedItem.titleCard.duration, selectedItem.duration)}
                      aria-label="Czas trwania planszy tytułowej"
                      onChange={(e) =>
                        onUpdateItem(selectedItem.id, {
                          titleCard: {
                            ...selectedItem.titleCard!,
                            duration: parseFloat(e.target.value)
                          }
                        })
                      }
                      className="w-full cursor-pointer"
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Outro card */}
            <div className="pt-3 border-t border-white/[0.06] space-y-2.5">
              <label className="flex items-center justify-between cursor-pointer">
                <span className="text-[#F5F7FA] font-medium">Plansza końcowa (Outro)</span>
                <input
                  type="checkbox"
                  checked={Boolean(selectedItem.outroCard?.enabled)}
                  onChange={(e) =>
                    onUpdateItem(selectedItem.id, {
                      outroCard: {
                        enabled: e.target.checked,
                        text: selectedItem.outroCard?.text || 'Dziękujemy za obejrzenie',
                        subtitle: selectedItem.outroCard?.subtitle || '',
                        duration: selectedItem.outroCard?.duration || 2.0,
                        backgroundColor:
                          selectedItem.outroCard?.backgroundColor || 'rgba(11, 13, 18, 0.8)',
                        accentColor: selectedItem.outroCard?.accentColor || '#C7A16B',
                        animation: selectedItem.outroCard?.animation || 'slide_up',
                        templateStyle: selectedItem.outroCard?.templateStyle || 'editorial_card'
                      }
                    })
                  }
                  className="accent-[#C7A16B] w-4 h-4 cursor-pointer"
                />
              </label>
              {selectedItem.outroCard?.enabled && (
                <div className="space-y-2">
                  <div className="grid grid-cols-2 gap-1">
                    {TITLE_CARD_TEMPLATES.map((tpl) => (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={() =>
                          onUpdateItem(selectedItem.id, {
                            outroCard: createCardOverlayFromTemplate(
                              tpl,
                              'outro',
                              selectedItem.outroCard?.text,
                              selectedItem.outroCard?.subtitle,
                              selectedItem.outroCard?.duration || 2.5
                            )
                          })
                        }
                        className={`h-7 px-2 rounded-md text-[10.5px] font-medium truncate cursor-pointer ${
                          selectedItem.outroCard?.templateStyle === tpl.templateStyle &&
                          selectedItem.outroCard?.animation === tpl.animation
                            ? 'bg-[#C7A16B]/20 border border-[#C7A16B] text-[#F1D3A0]'
                            : 'bg-[#0a0c0e] border border-white/[0.06] text-[#A9B3C1] hover:text-white'
                        }`}
                      >
                        {tpl.name}
                      </button>
                    ))}
                  </div>
                  <input
                    type="text"
                    value={selectedItem.outroCard.text}
                    onChange={(e) =>
                      onUpdateItem(selectedItem.id, {
                        outroCard: { ...selectedItem.outroCard!, text: e.target.value }
                      })
                    }
                    placeholder="Tekst końcowy"
                    aria-label="Tekst planszy końcowej"
                    className="w-full h-9 px-2.5 rounded-lg bg-[#0a0c0e] border border-white/[0.06] text-white placeholder:text-[#7B8696] focus:border-[#C7A16B] focus:outline-none"
                  />
                  <input
                    type="text"
                    value={selectedItem.outroCard.subtitle || ''}
                    onChange={(e) =>
                      onUpdateItem(selectedItem.id, {
                        outroCard: { ...selectedItem.outroCard!, subtitle: e.target.value }
                      })
                    }
                    placeholder="Podpis (opcjonalnie)"
                    aria-label="Podpis planszy końcowej"
                    className="w-full h-9 px-2.5 rounded-lg bg-[#0a0c0e] border border-white/[0.06] text-white placeholder:text-[#7B8696] focus:border-[#C7A16B] focus:outline-none"
                  />
                  <div className="grid grid-cols-2 gap-1.5">
                    <select
                      value={selectedItem.outroCard.templateStyle || 'editorial_card'}
                      aria-label="Styl planszy końcowej"
                      onChange={(e) =>
                        onUpdateItem(selectedItem.id, {
                          outroCard: {
                            ...selectedItem.outroCard!,
                            templateStyle: e.target.value as CardTemplateStyle
                          }
                        })
                      }
                      className="h-8 px-2 rounded-lg bg-[#0a0c0e] border border-white/[0.06] text-[11px] text-white"
                    >
                      {CARD_STYLE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    <select
                      value={selectedItem.outroCard.animation || 'slide_up'}
                      aria-label="Animacja planszy końcowej"
                      onChange={(e) =>
                        onUpdateItem(selectedItem.id, {
                          outroCard: {
                            ...selectedItem.outroCard!,
                            animation: e.target.value as TitleEntranceStyle
                          }
                        })
                      }
                      className="h-8 px-2 rounded-lg bg-[#0a0c0e] border border-white/[0.06] text-[11px] text-white"
                    >
                      {CARD_ANIM_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px]">
                      <span className="text-[#A9B3C1]">Czas planszy</span>
                      <span className="font-mono tabular-nums text-white">
                        {selectedItem.outroCard.duration.toFixed(1)}s
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[#A9B3C1]">Kolor akcentu</span>
                      <input
                        type="color"
                        value={selectedItem.outroCard.accentColor || '#C7A16B'}
                        aria-label="Kolor akcentu planszy końcowej"
                        onChange={(e) =>
                          onUpdateItem(selectedItem.id, {
                            outroCard: {
                              ...selectedItem.outroCard!,
                              accentColor: e.target.value
                            }
                          })
                        }
                        className="w-8 h-6 rounded bg-transparent border border-white/15 cursor-pointer"
                      />
                    </div>
                    <input
                      type="range"
                      min={0.5}
                      max={Math.max(0.5, Number(selectedItem.duration.toFixed(1)))}
                      step={0.1}
                      value={Math.min(selectedItem.outroCard.duration, selectedItem.duration)}
                      aria-label="Czas trwania planszy końcowej"
                      onChange={(e) =>
                        onUpdateItem(selectedItem.id, {
                          outroCard: {
                            ...selectedItem.outroCard!,
                            duration: parseFloat(e.target.value)
                          }
                        })
                      }
                      className="w-full cursor-pointer"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
