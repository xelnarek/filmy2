import React, { useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  Clock,
  Eye,
  EyeOff,
  Film,
  Image as ImageIcon,
  RefreshCw,
  Repeat2,
  Send,
  Shuffle,
  Sparkles,
  Volume2,
  Wand2
} from 'lucide-react';
import type {
  ColorGradePreset,
  MediaClip,
  SubtitleStyle
} from '../../types/project';
import {
  getSmartMontagePlannedDuration,
  type SmartMontageApplyToggles,
  type SmartMontagePlan
} from '../../core/smartMontage';
import { STUDIO_COLOR_PRESETS } from '../../core/colorPresets';
import { formatTimeSimple } from '../../core/timelineEngine';

interface StoryboardPreviewProps {
  plan: SmartMontagePlan;
  allClips: MediaClip[];
  targetDurationSec: number;
  isBusy: boolean;
  fallbackNotice?: string;
  validationWarnings?: string[];
  applyToggles: SmartMontageApplyToggles;
  feedback: string;
  onFeedbackChange: (next: string) => void;
  onRefineWithFeedback: () => void;
  onToggleApplyOption: (key: keyof SmartMontageApplyToggles) => void;
  onChangeTargetDuration: (sec: number) => void;
  onRegenerateVariant: () => void;
  onMoveClip: (index: number, delta: -1 | 1) => void;
  onShiftMoment: (index: number) => void;
  onCycleTransition: (index: number) => void;
  onChangeClipSpeed: (index: number, speed: number) => void;
  onReplaceClip: (index: number, nextClipId: string) => void;
  onToggleSkipClip: (index: number) => void;
  onSelectColorPreset: (preset: ColorGradePreset) => void;
  onSelectSubtitleStyle: (style: SubtitleStyle) => void;
  onBack: () => void;
  onApplyToTimeline: () => void;
}

const TARGET_DURATION_CHIPS: Array<{ sec: number; label: string }> = [
  { sec: 0, label: 'Auto' },
  { sec: 15, label: '15s' },
  { sec: 30, label: '30s' },
  { sec: 60, label: '60s' },
  { sec: 120, label: '2m' }
];

const SUBTITLE_STYLE_READONLY_OPTIONS: Array<{ id: SubtitleStyle; label: string }> = [
  { id: 'tiktok_bounce', label: 'TikTok Pop' },
  { id: 'reel_glow', label: 'Reels Glow' },
  { id: 'youtube_block', label: 'Shorts' },
  { id: 'karaoke', label: 'Karaoke' },
  { id: 'cinematic', label: 'Kinowy' },
  { id: 'minimal', label: 'Minimal' }
];

const TRANSITION_LABELS_PL: Record<string, string> = {
  cut: 'Cięcie',
  dissolve: 'Rozpuszczenie',
  fade: 'Przenikanie',
  light_leak: 'Błysk światła',
  dip_black: 'Czerń',
  dip_white: 'Biel',
  blur: 'Rozmycie',
  slide: 'Przesunięcie'
};

const SPEED_CHIPS = [0.5, 1, 1.5, 2] as const;

const TAG_BADGE_CLASSES: Record<string, string> = {
  Hook: 'bg-[#00C2CB]/20 border-[#00C2CB]/50 text-[#2DD4DF]',
  Ulubione: 'bg-amber-500/20 border-amber-400/50 text-amber-200',
  'Pod beat': 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200',
  'Bez ciszy': 'bg-sky-500/20 border-sky-400/50 text-sky-200',
  'Ostry kadr': 'bg-violet-500/20 border-violet-400/50 text-violet-200',
  Finał: 'bg-rose-500/20 border-rose-400/50 text-rose-200',
  Gemini: 'bg-indigo-500/20 border-indigo-400/50 text-indigo-200',
  Narracja: 'bg-white/[0.08] border-white/[0.14] text-[#D1D8E3]'
};

function formatShotCountPl(count: number): string {
  if (count === 1) return '1 ujęcie';
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) {
    return `${count} ujęcia`;
  }
  return `${count} ujęć`;
}

export function StoryboardPreview({
  plan,
  allClips,
  targetDurationSec,
  isBusy,
  fallbackNotice,
  validationWarnings = [],
  applyToggles,
  feedback,
  onFeedbackChange,
  onRefineWithFeedback,
  onToggleApplyOption,
  onChangeTargetDuration,
  onRegenerateVariant,
  onMoveClip,
  onShiftMoment,
  onCycleTransition,
  onChangeClipSpeed,
  onReplaceClip,
  onToggleSkipClip,
  onSelectColorPreset,
  onSelectSubtitleStyle,
  onBack,
  onApplyToTimeline
}: StoryboardPreviewProps) {
  const [swappingIndex, setSwappingIndex] = useState<number | null>(null);
  const clipMap = new Map(allClips.map((c) => [c.id, c]));
  const plannedDur = getSmartMontagePlannedDuration(plan);
  const activeCount = plan.clips.filter((c) => !c.skipped).length;
  const firstActiveIdx = plan.clips.findIndex((c) => !c.skipped);

  return (
    <div className="flex flex-col flex-1 min-h-0 overflow-x-hidden">
      {/* Scrollable Storyboard Content */}
      <div className="flex-1 min-h-0 overflow-y-auto studio-scroll p-3 sm:p-4 space-y-3 overflow-x-hidden">
        {/* Top Bar: Planned Duration vs Target + New Variant + Live AI Refine */}
        <div className="rounded-xl bg-[#0e1116] border border-white/[0.08] p-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                <Clock className="w-3.5 h-3.5 text-[#00C2CB] shrink-0" />
                <span className="font-mono tabular-nums">
                  {formatTimeSimple(plannedDur)}
                  {targetDurationSec > 0 ? ` / ${formatTimeSimple(targetDurationSec)}` : ' (Auto)'}
                </span>
                <span className="text-[#7B8696] font-normal">· {formatShotCountPl(activeCount)}</span>
              </div>
              <p className="text-[11px] text-[#A9B3C1] line-clamp-2 mt-0.5">{plan.summary}</p>
            </div>
            <button
              type="button"
              disabled={isBusy}
              onClick={onRegenerateVariant}
              className="min-h-[44px] px-3 rounded-lg bg-[#00C2CB]/15 hover:bg-[#00C2CB]/25 border border-[#00C2CB]/45 text-[#2DD4DF] text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-40 shrink-0 transition-colors"
            >
              <Shuffle className={`w-3.5 h-3.5 ${isBusy ? 'animate-spin' : ''}`} />
              <span>Inny wariant</span>
            </button>
          </div>

          <div className="flex items-center gap-1 overflow-x-auto pb-0.5 no-scrollbar">
            {TARGET_DURATION_CHIPS.map((chip) => {
              const active = targetDurationSec === chip.sec;
              return (
                <button
                  key={chip.sec}
                  type="button"
                  onClick={() => onChangeTargetDuration(chip.sec)}
                  className={`min-h-[36px] px-2.5 rounded-lg text-[11px] font-mono tabular-nums border cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
                    active
                      ? 'bg-[#00C2CB]/20 border-[#00C2CB]/60 text-[#2DD4DF] font-semibold'
                      : 'bg-[#15191f] border-white/[0.06] text-[#A9B3C1] hover:text-white'
                  }`}
                >
                  {chip.label}
                </button>
              );
            })}
            {plan.includeSfxAccents && (
              <span className="ml-auto inline-flex items-center gap-1 px-2 py-1 rounded-md bg-emerald-500/12 border border-emerald-400/30 text-[10px] font-medium text-emerald-200 whitespace-nowrap shrink-0">
                <Volume2 className="w-3 h-3" />
                SFX kluczowe
              </span>
            )}
          </div>

          {/* Inline AI Prompt Refinement */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (feedback.trim() && !isBusy) onRefineWithFeedback();
            }}
            className="flex items-center gap-1.5 pt-1 border-t border-white/[0.06]"
          >
            <Wand2 className="w-3.5 h-3.5 text-[#00C2CB] shrink-0" />
            <input
              type="text"
              value={feedback}
              onChange={(e) => onFeedbackChange(e.target.value)}
              disabled={isBusy}
              placeholder="Popraw plan przez AI (np. „szybsze cięcia, slow-mo w 2 ujęciu”)..."
              aria-label="Popraw plan montażu przez AI"
              className="flex-1 min-w-0 h-9 px-2.5 rounded-lg bg-[#080a0d] border border-white/[0.06] text-xs text-white placeholder:text-[#7B8696] focus:border-[#00C2CB] focus:outline-none disabled:opacity-50"
            />
            <button
              type="submit"
              disabled={!feedback.trim() || isBusy}
              className="h-9 px-3 rounded-lg bg-[#1b2025] hover:bg-[#00C2CB] hover:text-[#071618] disabled:opacity-40 border border-white/[0.08] text-xs font-semibold text-[#F5F7FA] flex items-center gap-1 cursor-pointer shrink-0 transition-colors"
            >
              <Send className="w-3 h-3" />
              <span className="hidden sm:inline">Popraw</span>
            </button>
          </form>
        </div>

        {/* Fallback or Validation Notices */}
        {fallbackNotice && (
          <div className="rounded-lg bg-amber-500/12 border border-amber-400/35 px-3 py-2 text-[11px] text-amber-100 leading-snug">
            {fallbackNotice}
          </div>
        )}
        {validationWarnings.length > 0 && (
          <div className="rounded-lg bg-sky-500/10 border border-sky-400/30 px-3 py-2 space-y-0.5">
            {validationWarnings.map((w, i) => (
              <p key={i} className="text-[11px] text-sky-100 leading-snug">
                • {w}
              </p>
            ))}
          </div>
        )}

        {/* Quick Style Selectors */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div className="rounded-xl bg-[#0e1116] border border-white/[0.06] p-2.5 space-y-1.5">
            <span className="text-[11px] font-semibold text-[#A9B3C1] flex items-center gap-1">
              <Sparkles className="w-3 h-3 text-[#00C2CB]" />
              Motyw koloru
            </span>
            <div className="flex flex-wrap gap-1">
              {STUDIO_COLOR_PRESETS.map((preset) => {
                const active = plan.colorPreset === preset.legacyPreset;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => onSelectColorPreset(preset.legacyPreset)}
                    className={`min-h-[34px] px-2 rounded-md text-[10px] font-medium border flex items-center gap-1.5 cursor-pointer transition-colors ${
                      active
                        ? 'bg-[#00C2CB]/18 border-[#00C2CB]/60 text-white font-semibold'
                        : 'bg-[#15191f] border-white/[0.06] text-[#A9B3C1] hover:text-white'
                    }`}
                  >
                    <span className={`w-2.5 h-2.5 rounded-full bg-gradient-to-tr ${preset.swatch} shrink-0`} />
                    <span>{preset.name}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="rounded-xl bg-[#0e1116] border border-white/[0.06] p-2.5 space-y-1.5">
            <span className="text-[11px] font-semibold text-[#A9B3C1]">Styl napisów</span>
            <div className="flex flex-wrap gap-1">
              {SUBTITLE_STYLE_READONLY_OPTIONS.map((opt) => {
                const active = plan.subtitleStyle === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onSelectSubtitleStyle(opt.id)}
                    className={`min-h-[34px] px-2 rounded-md text-[10px] font-medium border cursor-pointer transition-colors ${
                      active
                        ? 'bg-[#00C2CB]/18 border-[#00C2CB]/60 text-[#2DD4DF] font-semibold'
                        : 'bg-[#15191f] border-white/[0.06] text-[#A9B3C1] hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Apply Scope Toggles */}
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              ['applyOrderAndCuts', 'Kolejność i cięcia'],
              ['applyTransitions', 'Przejścia / SFX'],
              ['applyCards', 'Karty i napisy'],
              ['applyColorAndFormat', 'Kolor i format']
            ] as Array<[keyof SmartMontageApplyToggles, string]>
          ).map(([key, label]) => {
            const on = applyToggles[key];
            return (
              <button
                key={key}
                type="button"
                aria-pressed={on}
                onClick={() => onToggleApplyOption(key)}
                className={`min-h-[34px] px-2.5 rounded-lg text-[11px] font-medium border flex items-center gap-1 cursor-pointer transition-colors ${
                  on
                    ? 'bg-[#00C2CB]/15 border-[#00C2CB]/45 text-[#2DD4DF]'
                    : 'bg-[#121518] border-white/[0.06] text-[#7B8696]'
                }`}
              >
                <Check className={`w-3 h-3 ${on ? 'opacity-100' : 'opacity-25'}`} />
                <span>{label}</span>
              </button>
            );
          })}
        </div>

        {/* Storyboard Shot Cards */}
        <div className="space-y-2">
          {plan.clips.map((shot, idx) => {
            const clip = clipMap.get(shot.clipId);
            const speed = Math.max(0.25, shot.speed || 1);
            const dur = Math.max(0.2, (shot.sourceEnd - shot.sourceStart) / speed);
            const tag = shot.reasonTag || (idx === 0 ? 'Hook' : 'Narracja');
            const badgeClass = TAG_BADGE_CLASSES[tag] || TAG_BADGE_CLASSES.Narracja;
            const isSwapping = swappingIndex === idx;
            const isFirstActive = idx === firstActiveIdx;
            const transLabel = TRANSITION_LABELS_PL[shot.transitionIn] || shot.transitionIn;

            return (
              <div
                key={`${shot.clipId}_${idx}_${shot.sourceStart}`}
                className={`rounded-xl border p-2.5 transition-opacity ${
                  shot.skipped
                    ? 'bg-[#0b0d10]/70 border-white/[0.05] opacity-55'
                    : 'bg-[#121518] border-white/[0.08]'
                }`}
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  {/* Thumbnail */}
                  <div className="relative w-16 h-12 sm:w-20 sm:h-14 rounded-lg overflow-hidden bg-[#07090b] shrink-0 flex items-center justify-center">
                    {clip?.thumbnailUrl ? (
                      <img
                        src={clip.thumbnailUrl}
                        alt={clip.name}
                        className="w-full h-full object-cover"
                      />
                    ) : clip?.type === 'image' ? (
                      <ImageIcon className="w-4 h-4 text-[#7B8696]" />
                    ) : (
                      <Film className="w-4 h-4 text-[#7B8696]" />
                    )}
                    <span className="absolute top-1 left-1 px-1 rounded bg-black/75 text-[10px] font-mono tabular-nums text-white">
                      #{idx + 1}
                    </span>
                  </div>

                  {/* Metadata + Quick Transition & Speed */}
                  <div className="flex-1 min-w-0 space-y-1">
                    <div className="flex items-center justify-between gap-1.5 min-w-0">
                      <p className={`text-xs font-semibold truncate ${shot.skipped ? 'line-through text-[#8E99AA]' : 'text-white'}`}>
                        {clip?.name || shot.clipId}
                      </p>
                      <span className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold whitespace-nowrap shrink-0 ${badgeClass}`}>
                        {tag}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-mono tabular-nums text-[#A9B3C1]">
                      <span>
                        {shot.sourceStart.toFixed(1)}–{shot.sourceEnd.toFixed(1)}s
                      </span>
                      <span className="text-[#2DD4DF] font-semibold">({dur.toFixed(1)}s)</span>
                      {!shot.skipped && !isFirstActive && (
                        <button
                          type="button"
                          onClick={() => onCycleTransition(idx)}
                          title="Zmień przejście wejścia"
                          className="font-sans px-1.5 py-0.5 rounded bg-[#1b2025] hover:bg-[#232930] border border-white/[0.08] text-[10px] text-[#E2E8F0] cursor-pointer transition-colors"
                        >
                          Przejście: {transLabel}
                        </button>
                      )}
                      {shot.skipped && <span className="text-amber-300 font-sans">Pominięte</span>}
                    </div>
                    {shot.reason && (
                      <p className="text-[11px] text-[#7B8696] truncate">{shot.reason}</p>
                    )}

                    {/* Per-shot Speed Pills (video only) */}
                    {clip?.type === 'video' && !shot.skipped && (
                      <div className="flex items-center gap-1 pt-0.5">
                        <span className="text-[10px] text-[#7B8696] mr-0.5">Tempo:</span>
                        {SPEED_CHIPS.map((sp) => {
                          const active = Math.abs(speed - sp) < 0.05;
                          return (
                            <button
                              key={sp}
                              type="button"
                              onClick={() => onChangeClipSpeed(idx, sp)}
                              className={`px-1.5 h-6 rounded text-[10px] font-mono tabular-nums cursor-pointer transition-colors ${
                                active
                                  ? 'bg-[#00C2CB]/20 text-[#2DD4DF] border border-[#00C2CB]/55 font-semibold'
                                  : 'bg-[#0b0e12] text-[#94A0B2] border border-white/[0.06] hover:text-white'
                              }`}
                            >
                              {sp}×
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>

                {/* Touch-Friendly 44x44 Action Bar */}
                <div className="mt-2 pt-2 border-t border-white/[0.06] grid grid-cols-5 gap-1">
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => onMoveClip(idx, -1)}
                    aria-label="Przesuń w górę"
                    title="W górę"
                    className="min-h-[44px] rounded-lg bg-[#1b2025] hover:bg-[#232930] disabled:opacity-30 text-[#F5F7FA] flex items-center justify-center cursor-pointer"
                  >
                    <ArrowUp className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    disabled={idx === plan.clips.length - 1}
                    onClick={() => onMoveClip(idx, 1)}
                    aria-label="Przesuń w dół"
                    title="W dół"
                    className="min-h-[44px] rounded-lg bg-[#1b2025] hover:bg-[#232930] disabled:opacity-30 text-[#F5F7FA] flex items-center justify-center cursor-pointer"
                  >
                    <ArrowDown className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    disabled={clip?.type !== 'video' || shot.skipped}
                    onClick={() => onShiftMoment(idx)}
                    aria-label="Inny moment w tym klipie"
                    title="Inny moment"
                    className="min-h-[44px] px-1 rounded-lg bg-[#1b2025] hover:bg-[#232930] disabled:opacity-30 text-[#2DD4DF] text-[10px] font-medium flex flex-col items-center justify-center gap-0.5 cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span className="leading-none">Moment</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSwappingIndex(isSwapping ? null : idx)}
                    aria-label="Podmień klip"
                    title="Podmień"
                    className={`min-h-[44px] px-1 rounded-lg text-[10px] font-medium flex flex-col items-center justify-center gap-0.5 cursor-pointer ${
                      isSwapping
                        ? 'bg-[#00C2CB]/20 border border-[#00C2CB]/55 text-[#2DD4DF]'
                        : 'bg-[#1b2025] hover:bg-[#232930] text-[#F5F7FA]'
                    }`}
                  >
                    <Repeat2 className="w-3.5 h-3.5" />
                    <span className="leading-none">Podmień</span>
                  </button>
                  <button
                    type="button"
                    disabled={!shot.skipped && activeCount <= 1}
                    onClick={() => onToggleSkipClip(idx)}
                    aria-label={shot.skipped ? 'Przywróć ujęcie' : 'Pomiń ujęcie'}
                    title={shot.skipped ? 'Przywróć' : 'Pomiń'}
                    className={`min-h-[44px] px-1 rounded-lg text-[10px] font-medium flex flex-col items-center justify-center gap-0.5 disabled:opacity-30 cursor-pointer ${
                      shot.skipped
                        ? 'bg-emerald-500/18 border border-emerald-400/45 text-emerald-200'
                        : 'bg-[#1b2025] hover:bg-[#232930] text-[#A9B3C1]'
                    }`}
                  >
                    {shot.skipped ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                    <span className="leading-none">{shot.skipped ? 'Przywróć' : 'Pomiń'}</span>
                  </button>
                </div>

                {/* Inline Library Swap Picker */}
                {isSwapping && (
                  <div className="mt-2 pt-2 border-t border-white/[0.06] space-y-1.5">
                    <p className="text-[11px] font-medium text-[#A9B3C1]">
                      Wybierz inny materiał z biblioteki:
                    </p>
                    <div className="grid grid-cols-2 gap-1.5 max-h-36 overflow-y-auto studio-scroll">
                      {allClips
                        .filter((c) => c.id !== shot.clipId)
                        .map((alt) => (
                          <button
                            key={alt.id}
                            type="button"
                            onClick={() => {
                              onReplaceClip(idx, alt.id);
                              setSwappingIndex(null);
                            }}
                            className="min-h-[44px] px-2 rounded-lg bg-[#0b0e12] hover:bg-[#00C2CB]/15 border border-white/[0.08] hover:border-[#00C2CB]/50 text-left flex items-center gap-2 cursor-pointer min-w-0"
                          >
                            <div className="w-8 h-6 rounded overflow-hidden bg-black shrink-0">
                              {alt.thumbnailUrl && (
                                <img src={alt.thumbnailUrl} alt="" className="w-full h-full object-cover" />
                              )}
                            </div>
                            <span className="text-[11px] text-white truncate">{alt.name}</span>
                          </button>
                        ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Sticky Footer Actions */}
      <div className="shrink-0 border-t border-white/[0.08] bg-[#0d1014] p-3 flex items-center gap-2">
        <button
          type="button"
          onClick={onBack}
          className="min-h-[44px] px-3.5 rounded-xl bg-[#1b2025] hover:bg-[#232930] border border-white/[0.08] text-[#F5F7FA] text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Wróć</span>
        </button>
        <button
          type="button"
          disabled={activeCount === 0 || isBusy}
          onClick={onApplyToTimeline}
          className="flex-1 min-h-[44px] px-4 rounded-xl bg-[#00C2CB] hover:bg-[#2DD4DF] disabled:opacity-40 text-[#061517] text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
        >
          <Check className="w-4 h-4" />
          <span>Zastosuj na oś czasu ({formatShotCountPl(activeCount)})</span>
        </button>
      </div>
    </div>
  );
}
