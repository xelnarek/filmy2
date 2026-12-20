import React, { useRef, useState } from 'react';
import {
  Scissors,
  Copy,
  Trash2,
  Plus,
  ZoomIn,
  ZoomOut,
  Music,
  Mic,
  Type,
  Smartphone,
  ArrowLeftToLine,
  ArrowRightToLine,
  Blend,
  Wand2,
  Layers,
  Zap,
  Magnet,
  Bookmark
} from 'lucide-react';
import type {
  AspectRatioMode,
  AudioTrackItem,
  MediaClip,
  OverlayItem,
  ProjectState,
  TextLayer,
  TimelineItem,
  TransitionType
} from '../../types/project';
import {
  formatTimeSimple,
  type AudioTrackEditMode,
  type SubtitleEditMode,
  type TimelineTrimEdge
} from '../../core/timelineEngine';
import type { BpmBeatGrid } from '../../core/audioAnalyzer';
import type { BeatMarker, BeatMarkerSensitivity } from '../../core/beatMarkers';
import { getOrCreateSfxWavUrl } from '../../core/sfxLibrary';
import { buildWaveformKey } from '../../core/waveformCache';
import { usePinchZoom } from '../../hooks/usePinchZoom';
import { WaveformCanvas } from './WaveformCanvas';
import { ClipFadeHandles } from './ClipFadeHandles';
import { TransitionPopover } from './TransitionPopover';
import { KeyframeDiamondsRow } from './KeyframeDiamondsRow';
import { hasAnyKeyframes } from '../../core/keyframeEngine';

interface MontageTimelineProps {
  project: ProjectState;
  clipMap: Map<string, MediaClip>;
  displayItems: TimelineItem[];
  displayOverlays: OverlayItem[];
  displayDuration: number;
  displayCurrentTime: number;
  displayAudioTracks: AudioTrackItem[];
  displaySubtitles: TextLayer[];
  selectedItemId: string | null;
  selectedOverlayId: string | null;
  timelineZoom: number;
  trackMinWidthPx: number;
  timeRulerTicks: number[];
  isScrubbingRuler: boolean;
  draggedIdx: number | null;
  dragOverIdx: number | null;
  videoTrackRef: React.RefObject<HTMLDivElement | null>;
  overlayTrackRef: React.RefObject<HTMLDivElement | null>;
  subtitleTrackRef: React.RefObject<HTMLDivElement | null>;
  audioTrackLaneRef: React.RefObject<HTMLDivElement | null>;
  aspectMode: AspectRatioMode;
  targetFps: number;
  onZoomChange: (zoom: number) => void;
  onSelectItem: (id: string, seekStart?: number) => void;
  onSelectOverlay: (id: string, seekStart?: number) => void;
  onSeekPointer: (clientX: number, rect: DOMRect) => void;
  onSetScrubbing: (scrubbing: boolean) => void;
  onSplitAtPlayhead: () => void;
  onTrimStartToPlayhead: () => void;
  onTrimEndToPlayhead: () => void;
  onDuplicateSelected: () => void;
  onDeleteSelected: () => void;
  onImportClick: () => void;
  onOpenSmartMontage?: () => void;
  onOpenTemplates?: () => void;
  onChangeAspectRatio: (ratio: AspectRatioMode) => void;
  onSwitchSequence: (seqId: string) => void;
  onOpenNewSequence: () => void;
  onDuplicateAsReels: () => void;
  onDeleteSequence: (seqId: string) => void;
  onOpenOverlaysTab: () => void;
  onOpenSubtitlesTab: () => void;
  onOpenAudioTab: () => void;
  onSetDraggedIdx: (idx: number | null) => void;
  onSetDragOverIdx: (idx: number | null) => void;
  onDropReorder: (from: number, to: number) => void;
  onBeginTrim: (e: React.PointerEvent<HTMLDivElement>, item: TimelineItem, clip: MediaClip, edge: TimelineTrimEdge) => void;
  onPreviewTrim: (e: React.PointerEvent<HTMLDivElement>) => void;
  onFinishTrim: (e: React.PointerEvent<HTMLDivElement>, commit: boolean) => void;
  onNudgeTrim: (e: React.KeyboardEvent<HTMLDivElement>, item: TimelineItem, clip: MediaClip, edge: TimelineTrimEdge) => void;
  onBeginOverlay: (e: React.PointerEvent<HTMLDivElement>, overlay: OverlayItem, mode: SubtitleEditMode) => void;
  onPreviewOverlay: (e: React.PointerEvent<HTMLDivElement>) => void;
  onFinishOverlay: (e: React.PointerEvent<HTMLDivElement>, commit: boolean) => void;
  onNudgeOverlay: (e: React.KeyboardEvent<HTMLDivElement>, overlay: OverlayItem, mode: SubtitleEditMode) => void;
  onBeginSubtitle: (e: React.PointerEvent<HTMLDivElement>, layer: TextLayer, mode: SubtitleEditMode) => void;
  onPreviewSubtitle: (e: React.PointerEvent<HTMLDivElement>) => void;
  onFinishSubtitle: (e: React.PointerEvent<HTMLDivElement>, commit: boolean) => void;
  onNudgeSubtitle: (e: React.KeyboardEvent<HTMLDivElement>, layer: TextLayer, mode: SubtitleEditMode) => void;
  onBeginAudio: (e: React.PointerEvent<HTMLDivElement>, track: AudioTrackItem, mode: AudioTrackEditMode) => void;
  onPreviewAudio: (e: React.PointerEvent<HTMLDivElement>) => void;
  onFinishAudio: (e: React.PointerEvent<HTMLDivElement>, commit: boolean) => void;
  onNudgeAudio: (e: React.KeyboardEvent<HTMLDivElement>, track: AudioTrackItem, mode: AudioTrackEditMode) => void;
  onSeekTime: (timeSec: number) => void;
  isTrimmingItemId: string | null;
  activeOverlayId: string | null;
  activeSubtitleId: string | null;
  waveformPeaksByUrl?: Record<string, number[]>;
  bpmGrid?: BpmBeatGrid | null;
  beatMarkers?: BeatMarker[];
  showBeatMarkers?: boolean;
  onToggleShowBeatMarkers?: () => void;
  beatSensitivity?: BeatMarkerSensitivity;
  onChangeBeatSensitivity?: (sensitivity: BeatMarkerSensitivity) => void;
  beatSnapEnabled?: boolean;
  onToggleBeatSnap?: () => void;
  snapEnabled?: boolean;
  onToggleSnap?: () => void;
  snapGuideTimeSec?: number | null;
  onUpdateItemFade?: (itemId: string, fadeIn: number, fadeOut: number) => void;
  onUpdateAudioFade?: (trackId: string, fadeIn: number, fadeOut: number) => void;
  onUpdateTransition?: (itemId: string, transitionIn: TransitionType, durationSec: number) => void;
  onMoveItemKeyframeGroup?: (itemId: string, fromLocalSec: number, toLocalSec: number) => void;
  onRemoveItemKeyframeGroup?: (itemId: string, localSec: number) => void;
  onMoveOverlayKeyframeGroup?: (overlayId: string, fromLocalSec: number, toLocalSec: number) => void;
  onRemoveOverlayKeyframeGroup?: (overlayId: string, localSec: number) => void;
}

export function MontageTimeline({
  project,
  clipMap,
  displayItems,
  displayOverlays,
  displayDuration,
  displayCurrentTime,
  displayAudioTracks,
  displaySubtitles,
  selectedItemId,
  selectedOverlayId,
  timelineZoom,
  trackMinWidthPx,
  timeRulerTicks,
  isScrubbingRuler,
  draggedIdx,
  dragOverIdx,
  videoTrackRef,
  overlayTrackRef,
  subtitleTrackRef,
  audioTrackLaneRef,
  aspectMode,
  targetFps,
  onZoomChange,
  onSelectItem,
  onSelectOverlay,
  onSeekPointer,
  onSetScrubbing,
  onSplitAtPlayhead,
  onTrimStartToPlayhead,
  onTrimEndToPlayhead,
  onDuplicateSelected,
  onDeleteSelected,
  onImportClick,
  onOpenSmartMontage,
  onOpenTemplates,
  onChangeAspectRatio,
  onSwitchSequence,
  onOpenNewSequence,
  onDuplicateAsReels,
  onDeleteSequence,
  onOpenOverlaysTab,
  onOpenSubtitlesTab,
  onOpenAudioTab,
  onSetDraggedIdx,
  onSetDragOverIdx,
  onDropReorder,
  onBeginTrim,
  onPreviewTrim,
  onFinishTrim,
  onNudgeTrim,
  onBeginOverlay,
  onPreviewOverlay,
  onFinishOverlay,
  onNudgeOverlay,
  onBeginSubtitle,
  onPreviewSubtitle,
  onFinishSubtitle,
  onNudgeSubtitle,
  onBeginAudio,
  onPreviewAudio,
  onFinishAudio,
  onNudgeAudio,
  onSeekTime,
  isTrimmingItemId,
  activeOverlayId,
  activeSubtitleId,
  waveformPeaksByUrl = {},
  bpmGrid = null,
  beatMarkers = [],
  showBeatMarkers = true,
  onToggleShowBeatMarkers,
  beatSensitivity = 'medium',
  onChangeBeatSensitivity,
  beatSnapEnabled = true,
  onToggleBeatSnap,
  snapEnabled = true,
  onToggleSnap,
  snapGuideTimeSec = null,
  onUpdateItemFade,
  onUpdateAudioFade,
  onUpdateTransition,
  onMoveItemKeyframeGroup,
  onRemoveItemKeyframeGroup,
  onMoveOverlayKeyframeGroup,
  onRemoveOverlayKeyframeGroup
}: MontageTimelineProps) {
  const scrollTracksRef = useRef<HTMLDivElement>(null);
  const [openTransitionItemId, setOpenTransitionItemId] = useState<string | null>(null);
  const [fadePreviewById, setFadePreviewById] = useState<Record<string, { fadeIn: number; fadeOut: number }>>({});
  const longPressTimerRef = useRef<number | null>(null);
  const longPressDragIdxRef = useRef<number | null>(null);
  const touchLongPressStartRef = useRef<{ x: number; y: number } | null>(null);
  const suppressNextTrackClickRef = useRef(false);
  const [touchReorderIdx, setTouchReorderIdx] = useState<number | null>(null);

  usePinchZoom({
    ref: scrollTracksRef,
    zoom: timelineZoom,
    minZoom: 100,
    maxZoom: 300,
    onZoomChange
  });

  const snapGuidePct =
    snapGuideTimeSec !== null && displayDuration > 0
      ? Math.max(0, Math.min(100, (snapGuideTimeSec / displayDuration) * 100))
      : null;

  const playheadPct = displayDuration > 0 ? Math.min(100, (displayCurrentTime / displayDuration) * 100) : 0;
  const hasSelected = Boolean(selectedItemId);
  const hasSelectedAny = Boolean(selectedItemId || selectedOverlayId);
  const canDeleteSeq = project.sequences.length > 1;

  const timelineScaleDuration = Math.max(
    displayDuration,
    ...displayOverlays.map((ov) => ov.timelineStart + ov.duration),
    ...displayAudioTracks.map((tr) => tr.timelineStart + tr.duration),
    ...displaySubtitles.map((sub) => sub.timelineStart + sub.duration),
    displayDuration > 0 ? 0 : 10
  );

  // Assign overlapping V2 overlays to compact non-overlapping horizontal sub-lanes
  const overlayLanes: OverlayItem[][] = [];
  const sortedOverlays = [...displayOverlays].sort((a, b) => a.timelineStart - b.timelineStart);
  for (const ov of sortedOverlays) {
    let placed = false;
    for (const lane of overlayLanes) {
      const last = lane[lane.length - 1];
      if (last.timelineStart + last.duration <= ov.timelineStart + 0.01) {
        lane.push(ov);
        placed = true;
        break;
      }
    }
    if (!placed) overlayLanes.push([ov]);
  }
  const overlayLaneCount = Math.max(1, overlayLanes.length);

  return (
    <section
      aria-label="Oś czasu montażu"
      className="studio-card shrink-0 bg-[#121518] border border-white/[0.06] rounded-2xl p-2 sm:p-2.5 space-y-1.5 sm:space-y-2"
    >
      {/* Top Timeline Toolbar: 1 sleek row on mobile, full controls on desktop */}
      <div
        data-testid="timeline-toolbar"
        className="flex items-center justify-between gap-1.5 pb-1.5 sm:pb-2 border-b border-white/[0.06]"
      >
        {/* Sequences + Aspect */}
        <div className="flex items-center gap-1 sm:gap-1.5 min-w-0 flex-1 lg:flex-initial">
          <select
            value={project.activeSequenceId}
            onChange={(e) => onSwitchSequence(e.target.value)}
            aria-label="Aktywna sekwencja"
            className="toolbar-select h-9 lg:h-8 pl-2 pr-6 rounded-lg bg-[#0a0c0e] border border-white/[0.06] text-xs font-medium text-[#F5F7FA] max-w-[165px] min-w-0 flex-1 sm:flex-initial focus:border-[#C7A16B] focus:outline-none cursor-pointer"
          >
            {project.sequences.map((seq) => (
              <option key={seq.id} value={seq.id}>
                {seq.name}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={onOpenNewSequence}
            title="Nowa sekwencja"
            aria-label="Nowa sekwencja"
            className="h-9 w-9 sm:w-auto lg:h-8 sm:px-2.5 rounded-lg bg-[#1b2025] hover:bg-[#232930] border border-white/[0.06] text-[#F5F7FA] text-xs font-medium flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
          >
            <Plus className="w-3.5 h-3.5 text-[#C7A16B]" />
            <span className="hidden sm:inline">Nowa</span>
          </button>

          {aspectMode !== '9:16' && displayItems.length > 0 && (
            <button
              type="button"
              onClick={onDuplicateAsReels}
              title="Sklonuj aktywną sekwencję do pionowego formatu 9:16"
              className="hidden sm:flex h-9 lg:h-8 px-2.5 rounded-lg bg-[#1b2025] hover:bg-[#232930] border border-white/[0.06] text-[#F1D3A0] text-xs font-medium items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
            >
              <Smartphone className="w-3.5 h-3.5" />
              <span>9:16</span>
            </button>
          )}

          {canDeleteSeq && (
            <button
              type="button"
              onClick={() => onDeleteSequence(project.activeSequenceId)}
              title="Usuń bieżącą sekwencję"
              aria-label="Usuń bieżącą sekwencję"
              className="h-9 w-9 lg:h-8 lg:w-8 flex items-center justify-center rounded-lg text-[#A9B3C1] hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer shrink-0 transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}

          <select
            value={aspectMode}
            onChange={(e) => onChangeAspectRatio(e.target.value as AspectRatioMode)}
            aria-label="Proporcje kadru"
            className="toolbar-select h-9 lg:h-8 pl-2 pr-6 rounded-lg bg-[#0a0c0e] border border-white/[0.06] text-xs font-mono tabular-nums text-[#F5F7FA] focus:border-[#C7A16B] focus:outline-none cursor-pointer shrink-0"
          >
            <option value="16:9">16:9</option>
            <option value="9:16">9:16</option>
            <option value="1:1">1:1</option>
            <option value="4:3">4:3</option>
          </select>

          {onOpenTemplates && (
            <button
              type="button"
              onClick={onOpenTemplates}
              title="Wybierz szybki szablon formatu i FPS"
              className="hidden lg:flex h-8 px-2.5 rounded-lg bg-[#1b2025] hover:bg-[#232930] border border-white/[0.06] text-[#F5F7FA] text-xs font-medium items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
            >
              <Bookmark className="w-3.5 h-3.5 text-[#C7A16B]" />
              <span>Formaty</span>
            </button>
          )}

          <span className="hidden xl:inline text-[11px] font-mono tabular-nums text-[#7B8696] pl-1 whitespace-nowrap">
            {targetFps} FPS
          </span>

          {onToggleSnap && (
            <button
              type="button"
              onClick={onToggleSnap}
              aria-pressed={snapEnabled}
              aria-label={snapEnabled ? 'Wyłącz przyciąganie (Magnes)' : 'Włącz przyciąganie (Magnes)'}
              title={
                snapEnabled
                  ? 'Przyciąganie do cięć, warstw i markerów włączone'
                  : 'Przyciąganie wyłączone (swobodne przesuwanie)'
              }
              className={`h-9 w-9 sm:w-auto lg:h-8 sm:px-2 rounded-lg border text-[11px] font-medium flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
                snapEnabled
                  ? 'bg-[#C7A16B]/15 border-[#C7A16B]/45 text-[#F1D3A0] font-semibold'
                  : 'bg-[#0a0c0e] border-white/[0.06] text-[#8E99AA] hover:text-white'
              }`}
            >
              <Magnet className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">Magnes</span>
            </button>
          )}

          {bpmGrid && onToggleBeatSnap && (
            <button
              type="button"
              onClick={onToggleBeatSnap}
              aria-pressed={beatSnapEnabled}
              title={
                beatSnapEnabled
                  ? `Przyciąganie do rytmu ${bpmGrid.bpm} BPM włączone`
                  : `Przyciąganie do rytmu ${bpmGrid.bpm} BPM wyłączone`
              }
              className={`h-11 lg:h-8 px-2 rounded-lg border text-[11px] font-mono tabular-nums flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
                beatSnapEnabled
                  ? 'bg-[#D6A75F]/[0.16] border-[#D6A75F]/45 text-[#F4CC86] font-semibold'
                  : 'bg-[#0a0c0e] border-white/[0.06] text-[#8E99AA] hover:text-white'
              }`}
            >
              <span>{bpmGrid.bpm} BPM</span>
            </button>
          )}

          {bpmGrid && onToggleShowBeatMarkers && (
            <button
              type="button"
              onClick={onToggleShowBeatMarkers}
              aria-pressed={showBeatMarkers}
              aria-label={showBeatMarkers ? 'Ukryj kropki beatów' : 'Pokaż kropki beatów'}
              title={showBeatMarkers ? 'Kropki beatów widoczne na ścieżce audio' : 'Kropki beatów ukryte'}
              className={`h-11 lg:h-8 px-2 rounded-lg border text-[11px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
                showBeatMarkers
                  ? 'bg-[#D6A75F]/[0.16] border-[#D6A75F]/45 text-[#F4CC86]'
                  : 'bg-[#0a0c0e] border-white/[0.06] text-[#8E99AA] hover:text-white'
              }`}
            >
              <span
                aria-hidden="true"
                className={`w-1.5 h-1.5 rounded-full ${
                  showBeatMarkers ? 'bg-[#D6A75F]' : 'bg-[#6B7685]'
                }`}
              />
              <span className="hidden sm:inline">Beaty</span>
            </button>
          )}

          {bpmGrid && showBeatMarkers && onChangeBeatSensitivity && (
            <button
              type="button"
              onClick={() => {
                const next: BeatMarkerSensitivity =
                  beatSensitivity === 'low'
                    ? 'medium'
                    : beatSensitivity === 'medium'
                      ? 'high'
                      : 'low';
                onChangeBeatSensitivity(next);
              }}
              aria-label={`Czułość kropek beatów: ${
                beatSensitivity === 'low'
                  ? 'Niska'
                  : beatSensitivity === 'medium'
                    ? 'Średnia'
                    : 'Wysoka'
              }`}
              title="Zmień czułość kropek beatów (Niska / Średnia / Wysoka)"
              className="h-11 lg:h-8 px-2 rounded-lg bg-[#0a0c0e] hover:bg-[#1b2025] border border-white/[0.06] text-[10px] font-medium text-[#A9B3C1] hover:text-white cursor-pointer whitespace-nowrap shrink-0 transition-colors"
            >
              {beatSensitivity === 'low'
                ? 'Niska'
                : beatSensitivity === 'medium'
                  ? 'Średnia'
                  : 'Wysoka'}
            </button>
          )}
        </div>

        {/* Segment Actions + Zoom (desktop only — mobile uses contextual bottom CapCut bar) */}
        <div className="hidden lg:flex flex-wrap items-center justify-end gap-1.5 shrink-0">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onSplitAtPlayhead}
              disabled={!hasSelected}
              title="Rozdziel klip w miejscu kursora (S)"
              aria-label="Rozdziel klip"
              className="h-11 lg:h-8 px-2.5 rounded-lg bg-[#1b2025] hover:bg-[#232930] border border-white/[0.06] disabled:opacity-35 text-[#F5F7FA] text-xs font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors"
            >
              <Scissors className="w-3.5 h-3.5 text-[#C7A16B]" />
              <span>Rozdziel</span>
            </button>

            <button
              type="button"
              onClick={onTrimStartToPlayhead}
              disabled={!hasSelected}
              title="Przytnij początek do kursora (Q)"
              aria-label="Przytnij początek do kursora"
              className="hidden sm:flex h-11 w-11 lg:h-8 lg:w-8 items-center justify-center rounded-lg bg-[#1b2025] hover:bg-[#232930] border border-white/[0.06] disabled:opacity-35 text-[#F5F7FA] cursor-pointer transition-colors"
            >
              <ArrowLeftToLine className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={onTrimEndToPlayhead}
              disabled={!hasSelected}
              title="Przytnij koniec do kursora (W)"
              aria-label="Przytnij koniec do kursora"
              className="hidden sm:flex h-11 w-11 lg:h-8 lg:w-8 items-center justify-center rounded-lg bg-[#1b2025] hover:bg-[#232930] border border-white/[0.06] disabled:opacity-35 text-[#F5F7FA] cursor-pointer transition-colors"
            >
              <ArrowRightToLine className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={onDuplicateSelected}
              disabled={!hasSelectedAny}
              title="Duplikuj zaznaczony element (Ctrl+D)"
              aria-label="Duplikuj klip"
              className="h-11 w-11 lg:h-8 lg:w-8 flex items-center justify-center rounded-lg bg-[#1b2025] hover:bg-[#232930] border border-white/[0.06] disabled:opacity-35 text-[#F5F7FA] cursor-pointer transition-colors"
            >
              <Copy className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={onDeleteSelected}
              disabled={!hasSelectedAny}
              title="Usuń zaznaczony element (Delete)"
              aria-label="Usuń klip"
              className="h-11 w-11 lg:h-8 lg:w-8 flex items-center justify-center rounded-lg bg-[#1b2025] hover:bg-rose-500/20 border border-white/[0.06] disabled:opacity-35 text-[#A9B3C1] hover:text-rose-300 cursor-pointer transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            {onOpenSmartMontage && (
              <button
                type="button"
                onClick={onOpenSmartMontage}
                title="Inteligentny Montażysta AI"
                className="hidden lg:flex h-8 px-2.5 rounded-lg bg-[#1b2025] hover:bg-[#232930] border border-[#C7A16B]/35 text-[#F1D3A0] text-xs font-semibold items-center gap-1 active:scale-95 cursor-pointer whitespace-nowrap transition-all"
              >
                <Wand2 className="w-3.5 h-3.5 shrink-0" />
                <span>Auto AI</span>
              </button>
            )}

            <button
              type="button"
              onClick={onOpenAudioTab}
              title="Dodaj muzykę, lektora lub SFX na ścieżkę A1"
              className="lg:hidden h-11 px-2.5 rounded-lg bg-[#1b2025] hover:bg-[#232930] border border-[#D6A75F]/35 text-[#F4CC86] text-xs font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors"
            >
              <Music className="w-3.5 h-3.5 shrink-0" />
              <span>+ Audio</span>
            </button>

            <button
              type="button"
              onClick={onImportClick}
              title="Dodaj plik na oś czasu"
              className="h-11 lg:h-8 px-2.5 rounded-lg bg-[#C7A16B] hover:bg-[#F1D3A0] text-[#1C160D] text-xs font-bold flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors"
            >
              <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
              <span>Plik</span>
            </button>

            <div className="hidden md:flex items-center bg-[#0a0c0e] border border-white/[0.06] rounded-lg px-0.5">
              <button
                type="button"
                onClick={() => onZoomChange(Math.max(100, timelineZoom - 25))}
                aria-label="Oddal oś czasu"
                className="w-7 h-7 flex items-center justify-center text-[#A9B3C1] hover:text-white cursor-pointer"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onZoomChange(100)}
                disabled={timelineZoom === 100}
                title="Dopasuj całą oś czasu do szerokości ekranu"
                aria-label="Dopasuj powiększenie osi czasu"
                className="text-[11px] font-mono tabular-nums text-[#F5F7FA] hover:text-[#F1D3A0] disabled:hover:text-[#F5F7FA] w-10 text-center cursor-pointer disabled:cursor-default"
              >
                {timelineZoom}%
              </button>
              <button
                type="button"
                onClick={() => onZoomChange(Math.min(300, timelineZoom + 25))}
                aria-label="Powiększ oś czasu"
                className="w-7 h-7 flex items-center justify-center text-[#A9B3C1] hover:text-white cursor-pointer"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
            </div>
            {timelineZoom !== 100 && (
              <button
                type="button"
                onClick={() => onZoomChange(100)}
                title="Dopasuj całą oś do okna"
                className="hidden lg:inline-flex h-8 px-2 rounded-lg bg-[#1b2025] hover:bg-[#232930] border border-white/[0.06] text-[11px] font-medium text-[#F1D3A0] items-center cursor-pointer whitespace-nowrap"
              >
                Dopasuj
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Multi-Track Area with pinned Desktop Track Label Rail */}
      <div className="flex items-stretch gap-1.5 min-w-0">
        {/* Desktop Track Labels (pinned while tracks scroll horizontally) */}
        <div
          aria-hidden="true"
          className="hidden sm:flex flex-col gap-1.5 w-9 shrink-0 select-none pb-1"
        >
          {displayDuration > 0 && <div className="h-6" />}
          <div className="flex flex-col gap-1">
            {Array.from({ length: overlayLaneCount }).map((_, idx) => (
              <div
                key={`v2_rail_${idx}`}
                className={`${
                  displayOverlays.length === 0 ? 'h-[30px]' : 'h-8'
                } rounded-md bg-[#0a0c0e] border border-white/[0.06] border-l-2 border-l-violet-400/75 flex items-center justify-center text-[10px] font-mono font-semibold text-violet-300`}
              >
                {overlayLaneCount > 1 ? `V2.${idx + 1}` : 'V2'}
              </div>
            ))}
          </div>
          <div className="h-16 sm:h-[72px] rounded-md bg-[#0a0c0e] border border-white/[0.06] border-l-2 border-l-[#C7A16B]/80 flex items-center justify-center text-[10px] font-mono font-semibold text-[#F1D3A0]">
            V1
          </div>
          <div
            className={`${
              displaySubtitles.length === 0 ? 'h-[30px]' : 'h-8'
            } rounded-md bg-[#0a0c0e] border border-white/[0.06] border-l-2 border-l-amber-400/75 flex items-center justify-center text-[10px] font-mono font-semibold text-amber-300`}
          >
            T1
          </div>
          <div className="flex flex-col gap-1">
            {displayAudioTracks.length === 0 ? (
              <div className="h-[30px] rounded-md bg-[#0a0c0e] border border-white/[0.06] border-l-2 border-l-[#B99A6B]/75 flex items-center justify-center text-[10px] font-mono font-semibold text-[#D6A75F]">
                A1
              </div>
            ) : (
              displayAudioTracks.map((track, idx) => (
                <div
                  key={track.id}
                  className={`h-8 rounded-md bg-[#0a0c0e] border border-white/[0.06] border-l-2 flex items-center justify-center text-[10px] font-mono font-semibold ${
                    track.trackType === 'voiceover'
                      ? 'text-[#F1D3A0] border-l-[#C7A16B]/80'
                      : track.trackType === 'sfx'
                        ? 'text-violet-300 border-l-violet-400/75'
                        : 'text-[#D6A75F] border-l-[#B99A6B]/75'
                  }`}
                >
                  {track.trackType === 'sfx' ? 'SFX' : `A${idx + 1}`}
                </div>
              ))
            )}
          </div>
        </div>

        {/* Scrollable Tracks (supports 2-finger pinch-to-zoom on mobile) */}
        <div
          ref={scrollTracksRef}
          className="relative flex-1 min-w-0 overflow-x-auto overflow-y-hidden custom-scrollbar pb-1 space-y-1.5 select-none touch-pan-x"
        >
          {/* Time Ruler */}
          {displayDuration > 0 && (
            <div
              role="slider"
              tabIndex={0}
              aria-label="Kursor czasu na osi montażu"
              aria-valuemin={0}
              aria-valuemax={Number(displayDuration.toFixed(2))}
              aria-valuenow={Number(displayCurrentTime.toFixed(2))}
              style={{ width: `${timelineZoom}%`, minWidth: `${trackMinWidthPx}px` }}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture?.(e.pointerId);
                onSetScrubbing(true);
                onSeekPointer(e.clientX, e.currentTarget.getBoundingClientRect());
              }}
              onPointerMove={(e) => {
                if (!isScrubbingRuler) return;
                onSeekPointer(e.clientX, e.currentTarget.getBoundingClientRect());
              }}
              onPointerUp={(e) => {
                if (isScrubbingRuler) {
                  e.currentTarget.releasePointerCapture?.(e.pointerId);
                  onSetScrubbing(false);
                }
              }}
              onPointerCancel={() => onSetScrubbing(false)}
              className="relative h-6 bg-[#0a0c0e] rounded-md border border-white/[0.06] cursor-ew-resize overflow-hidden touch-none"
            >
              {timeRulerTicks.map((t) => (
                <div
                  key={t}
                  style={{ left: `${(t / displayDuration) * 100}%` }}
                  className="absolute top-0 bottom-0 flex flex-col justify-between pointer-events-none"
                >
                  <span
                    className={`text-[10px] font-mono tabular-nums text-[#A9B3C1] pt-0.5 leading-none ${
                      t === 0 ? 'pl-2.5' : 'pl-1'
                    }`}
                  >
                    {formatTimeSimple(t)}
                  </span>
                  <span className="w-px h-1.5 bg-white/20" />
                </div>
              ))}
              {bpmGrid &&
                bpmGrid.beats.map((bt) => {
                  const isBar = bpmGrid.bars.includes(bt);
                  return (
                    <div
                      key={`ruler_bpm_${bt}`}
                      aria-hidden="true"
                      style={{ left: `${(bt / displayDuration) * 100}%` }}
                      className={`absolute bottom-0 w-px pointer-events-none ${
                        isBar ? 'h-2.5 bg-[#D6A75F]/75' : 'h-1.5 bg-[#D6A75F]/30'
                      }`}
                    />
                  );
                })}
              <div
                className="absolute top-0 bottom-0 w-0.5 bg-[#C7A16B] pointer-events-none z-10"
                style={{ left: `${playheadPct}%` }}
              >
                <span className="block w-3 h-2.5 -ml-[5px] bg-[#C7A16B] rounded-b-sm" />
              </div>
            </div>
          )}

          {/* Track V2: PiP, B-roll, Lower-Thirds & Stickers */}
          <div
            ref={overlayTrackRef}
            data-testid="overlay-timeline-track"
            style={
              displayItems.length > 0 || displayOverlays.length > 0
                ? { width: `${timelineZoom}%`, minWidth: `${trackMinWidthPx}px` }
                : { width: '100%' }
            }
            className="space-y-1 relative"
          >
            {displayOverlays.length === 0 ? (
              <div className="h-[28px] sm:h-[30px] relative rounded-lg bg-[#0a0c0e] border border-violet-400/20 overflow-hidden flex items-center">
                <button
                  type="button"
                  onClick={onOpenOverlaysTab}
                  className="w-full h-full px-2.5 flex items-center gap-1.5 text-[11px] text-[#A9B3C1] hover:text-white cursor-pointer truncate"
                >
                  <Layers className="w-3 h-3 text-violet-300 shrink-0" />
                  <span className="sm:hidden truncate">V2 — PiP, nakładki, naklejki</span>
                  <span className="hidden sm:inline truncate">
                    Warstwa V2 — dodaj PiP, B-roll, napis dolny lub naklejkę
                  </span>
                </button>
              </div>
            ) : (
              overlayLanes.map((lane, laneIdx) => (
                <div
                  key={`v2_lane_${laneIdx}`}
                  className="h-8 relative rounded-lg bg-[#0a0c0e] border border-white/[0.06] overflow-hidden"
                >
                  {lane.map((ov) => {
                    const leftPct = (ov.timelineStart / timelineScaleDuration) * 100;
                    const widthPct = (ov.duration / timelineScaleDuration) * 100;
                    const isSelectedOv = selectedOverlayId === ov.id || activeOverlayId === ov.id;
                    const maxStart = Math.max(0, timelineScaleDuration - ov.duration);
                    const maxDur = Math.max(0.4, timelineScaleDuration - ov.timelineStart);

                    return (
                      <div
                        key={ov.id}
                        style={{ left: `${leftPct}%`, width: `max(${widthPct}%, 72px)` }}
                        title={`${ov.name} (${formatTimeSimple(ov.timelineStart)} – ${formatTimeSimple(ov.timelineStart + ov.duration)})`}
                        className={`absolute inset-y-0.5 rounded bg-[#221a33] border transition-colors overflow-hidden ${
                          isSelectedOv
                            ? 'border-violet-300 ring-1 ring-violet-400/70 z-10'
                            : 'border-violet-400/45 hover:border-violet-300'
                        }`}
                      >
                        <div
                          role="slider"
                          tabIndex={0}
                          aria-label={`Przytnij początek nakładki ${ov.name}`}
                          aria-valuemin={0}
                          aria-valuemax={ov.timelineStart + ov.duration - 0.4}
                          aria-valuenow={ov.timelineStart}
                          onPointerDown={(event) => onBeginOverlay(event, ov, 'trim-start')}
                          onPointerMove={onPreviewOverlay}
                          onPointerUp={(event) => onFinishOverlay(event, true)}
                          onPointerCancel={(event) => onFinishOverlay(event, false)}
                          onLostPointerCapture={(event) => {
                            if (activeOverlayId === ov.id) onFinishOverlay(event, false);
                          }}
                          onKeyDown={(event) => onNudgeOverlay(event, ov, 'trim-start')}
                          onClick={(event) => event.stopPropagation()}
                          className="absolute inset-y-0 left-0 w-3 z-20 cursor-ew-resize touch-none flex items-center justify-center"
                        >
                          <span className="w-0.5 h-3.5 rounded-full bg-violet-300/80" />
                        </div>

                        <div
                          role="slider"
                          tabIndex={0}
                          aria-label={`Przesuń nakładkę ${ov.name}`}
                          aria-valuemin={0}
                          aria-valuemax={maxStart}
                          aria-valuenow={ov.timelineStart}
                          onPointerDown={(event) => onBeginOverlay(event, ov, 'move')}
                          onPointerMove={onPreviewOverlay}
                          onPointerUp={(event) => onFinishOverlay(event, true)}
                          onPointerCancel={(event) => onFinishOverlay(event, false)}
                          onLostPointerCapture={(event) => {
                            if (activeOverlayId === ov.id) onFinishOverlay(event, false);
                          }}
                          onKeyDown={(event) => onNudgeOverlay(event, ov, 'move')}
                          onClick={(event) => {
                            event.stopPropagation();
                            onSelectOverlay(ov.id, ov.timelineStart);
                          }}
                          className="absolute inset-y-0 left-3 right-3 flex items-center gap-1 px-1 cursor-grab active:cursor-grabbing touch-none overflow-hidden"
                        >
                          {hasAnyKeyframes(ov.keyframes) && (
                            <span
                              aria-label="Zawiera klatki kluczowe"
                              className="w-1.5 h-1.5 rotate-45 bg-[#F1D3A0] shrink-0"
                            />
                          )}
                          <span className="text-[10px] font-medium text-violet-100 truncate select-none pointer-events-none">
                            {ov.name}
                          </span>
                        </div>

                        {selectedOverlayId === ov.id && hasAnyKeyframes(ov.keyframes) && (
                          <KeyframeDiamondsRow
                            keyframes={ov.keyframes}
                            durationSec={ov.duration}
                            timelineStartSec={ov.timelineStart}
                            currentTimeSec={displayCurrentTime}
                            onSeekTime={onSeekTime}
                            onMoveKeyframeGroup={
                              onMoveOverlayKeyframeGroup
                                ? (from, to) => onMoveOverlayKeyframeGroup(ov.id, from, to)
                                : undefined
                            }
                            onRemoveKeyframeGroup={
                              onRemoveOverlayKeyframeGroup
                                ? (at) => onRemoveOverlayKeyframeGroup(ov.id, at)
                                : undefined
                            }
                          />
                        )}

                        <div
                          role="slider"
                          tabIndex={0}
                          aria-label={`Przytnij koniec nakładki ${ov.name}`}
                          aria-valuemin={0.4}
                          aria-valuemax={maxDur}
                          aria-valuenow={ov.duration}
                          onPointerDown={(event) => onBeginOverlay(event, ov, 'trim-end')}
                          onPointerMove={onPreviewOverlay}
                          onPointerUp={(event) => onFinishOverlay(event, true)}
                          onPointerCancel={(event) => onFinishOverlay(event, false)}
                          onLostPointerCapture={(event) => {
                            if (activeOverlayId === ov.id) onFinishOverlay(event, false);
                          }}
                          onKeyDown={(event) => onNudgeOverlay(event, ov, 'trim-end')}
                          onClick={(event) => event.stopPropagation()}
                          className="absolute inset-y-0 right-0 w-3 z-20 cursor-ew-resize touch-none flex items-center justify-center"
                        >
                          <span className="w-0.5 h-3.5 rounded-full bg-violet-300/80" />
                        </div>
                      </div>
                    );
                  })}
                </div>
              ))
            )}
            {displayDuration > 0 && (
              <div
                className="absolute top-0 bottom-0 w-0.5 bg-[#C7A16B] pointer-events-none z-20"
                style={{ left: `${playheadPct}%` }}
              />
            )}
          </div>

          {/* Track V1: Video & Images — graphite lane with warm selected state. */}
          <div
            data-testid="video-timeline-track"
            ref={videoTrackRef}
            style={
              displayItems.length > 0
                ? { width: `${timelineZoom}%`, minWidth: `${trackMinWidthPx}px` }
                : { width: '100%' }
            }
            onClick={(e) => {
              // A horizontal finger swipe scrolls the timeline; only a tap seeks.
              if (suppressNextTrackClickRef.current) {
                suppressNextTrackClickRef.current = false;
                return;
              }
              onSeekPointer(e.clientX, e.currentTarget.getBoundingClientRect());
            }}
            onTouchMove={(e) => {
              // Cancel a pending long press as soon as the finger moves: a swipe must
              // remain a native scroll, not turn into an accidental clip reorder.
              if (e.touches.length !== 1) {
                if (longPressDragIdxRef.current === null && longPressTimerRef.current !== null) {
                  window.clearTimeout(longPressTimerRef.current);
                  longPressTimerRef.current = null;
                  touchLongPressStartRef.current = null;
                }
                return;
              }
              if (longPressDragIdxRef.current === null) {
                const origin = touchLongPressStartRef.current;
                const touch = e.touches[0];
                if (origin && Math.hypot(touch.clientX - origin.x, touch.clientY - origin.y) > 9) {
                  if (longPressTimerRef.current !== null) {
                    window.clearTimeout(longPressTimerRef.current);
                    longPressTimerRef.current = null;
                  }
                  touchLongPressStartRef.current = null;
                }
                return;
              }
              const trackRect = e.currentTarget.getBoundingClientRect();
              const relX = Math.max(0, Math.min(1, (e.touches[0].clientX - trackRect.left) / Math.max(1, trackRect.width)));
              const targetIdx = Math.min(
                displayItems.length - 1,
                Math.max(0, Math.floor(relX * displayItems.length))
              );
              if (dragOverIdx !== targetIdx) onSetDragOverIdx(targetIdx);
            }}
            onTouchEnd={() => {
              if (longPressTimerRef.current !== null) {
                window.clearTimeout(longPressTimerRef.current);
                longPressTimerRef.current = null;
              }
              touchLongPressStartRef.current = null;
              if (longPressDragIdxRef.current !== null) {
                suppressNextTrackClickRef.current = true;
                window.setTimeout(() => {
                  suppressNextTrackClickRef.current = false;
                }, 400);
                const from = longPressDragIdxRef.current;
                const to = dragOverIdx;
                longPressDragIdxRef.current = null;
                setTouchReorderIdx(null);
                onSetDraggedIdx(null);
                onSetDragOverIdx(null);
                if (to !== null && to !== from) {
                  onDropReorder(from, to);
                }
              }
            }}
            className={`relative ${
              displayItems.length === 0 ? 'h-12 sm:h-[72px]' : 'h-14 sm:h-[72px]'
            } bg-[#0a0c0e] rounded-lg border border-[#C7A16B]/20 overflow-visible flex cursor-pointer`}
          >
            {displayItems.length === 0 ? (
              <div className="w-full h-full px-3 flex items-center justify-center text-center text-xs text-[#7B8696] truncate">
                <span className="sm:hidden">V1 — dodaj wideo lub zdjęcie</span>
                <span className="hidden sm:inline">Brak ujęć (V1) — dodaj plik powyżej</span>
              </div>
            ) : (
              displayItems.map((item, idx) => {
                const clip = clipMap.get(item.clipId);
                const widthPct =
                  displayDuration > 0 ? (item.duration / displayDuration) * 100 : 100 / displayItems.length;
                const isSelected = item.id === selectedItemId;
                const isTrimming = isTrimmingItemId === item.id;
                const isTouchDragging = touchReorderIdx === idx;
                const trimEdges: TimelineTrimEdge[] =
                  clip?.type === 'video' ? ['start', 'end'] : clip?.type === 'image' ? ['end'] : [];
                const hasLeftHandle = trimEdges.includes('start');
                const hasRightHandle = trimEdges.includes('end');
                const hasTransition = item.transitionIn !== 'cut' || item.transitionOut !== 'cut';
                const fadePreview = fadePreviewById[item.id];
                const effectiveFadeIn = fadePreview ? fadePreview.fadeIn : item.fadeIn || 0;
                const effectiveFadeOut = fadePreview ? fadePreview.fadeOut : item.fadeOut || 0;
                const wfKey =
                  clip?.type === 'video' && clip.hasAudio && !item.muted && clip.objectUrl
                    ? buildWaveformKey({
                        id: clip.id,
                        url: clip.objectUrl,
                        sizeBytes: clip.size,
                        durationSec: clip.duration
                      })
                    : '';
                const prevItem = idx > 0 ? displayItems[idx - 1] : null;
                const maxTransDur = prevItem
                  ? Math.max(0.3, Math.min(prevItem.duration, item.duration) * 0.45)
                  : 1.5;

                return (
                  <div
                    key={item.id}
                    draggable
                    onDragStart={(e) => {
                      e.stopPropagation();
                      onSetDraggedIdx(idx);
                      e.dataTransfer.setData('text/plain', String(idx));
                    }}
                    onDragOver={(e) => {
                      e.preventDefault();
                      if (dragOverIdx !== idx) onSetDragOverIdx(idx);
                    }}
                    onDragLeave={() => onSetDragOverIdx(null)}
                    onDrop={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      const from = Number(e.dataTransfer.getData('text/plain'));
                      onSetDraggedIdx(null);
                      onSetDragOverIdx(null);
                      if (!Number.isNaN(from) && from !== idx) {
                        onDropReorder(from, idx);
                      }
                    }}
                    onTouchStart={(e) => {
                      if (e.touches.length !== 1) return;
                      if (longPressTimerRef.current !== null) {
                        window.clearTimeout(longPressTimerRef.current);
                      }
                      touchLongPressStartRef.current = {
                        x: e.touches[0].clientX,
                        y: e.touches[0].clientY
                      };
                      longPressTimerRef.current = window.setTimeout(() => {
                        touchLongPressStartRef.current = null;
                        longPressDragIdxRef.current = idx;
                        setTouchReorderIdx(idx);
                        onSetDraggedIdx(idx);
                        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
                          try {
                            navigator.vibrate(15);
                          } catch {}
                        }
                      }, 300);
                    }}
                    onTouchCancel={() => {
                      if (longPressTimerRef.current !== null) {
                        window.clearTimeout(longPressTimerRef.current);
                        longPressTimerRef.current = null;
                      }
                      touchLongPressStartRef.current = null;
                      longPressDragIdxRef.current = null;
                      setTouchReorderIdx(null);
                    }}
                    style={{ width: `${widthPct}%`, minWidth: '78px' }}
                    className={`h-full shrink-0 relative border-r border-[#0a0c0e] overflow-visible transition-colors first:rounded-l-lg last:rounded-r-lg ${
                      draggedIdx === idx || isTouchDragging ? 'opacity-65 scale-[0.98] z-20' : ''
                    } ${
                      dragOverIdx === idx ? 'ring-2 ring-inset ring-[#F4CC86]' : ''
                    } ${
                      isSelected
                        ? 'ring-2 ring-inset ring-[#C7A16B] z-10 bg-[#44331F]'
                        : 'bg-[#2A241D]/95'
                    }`}
                  >
                    {/* Quick "+" Transition Button between adjacent V1 clips */}
                    {idx > 0 && onUpdateTransition && (
                      <div className="absolute -left-2.5 top-1/2 -translate-y-1/2 z-40">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setOpenTransitionItemId((cur) => (cur === item.id ? null : item.id));
                          }}
                          title={
                            item.transitionIn !== 'cut'
                              ? `Zmień przejście (${item.transitionDuration.toFixed(1)}s)`
                              : 'Dodaj przejście między ujęciami'
                          }
                          aria-label={`Przejście między ujęciem ${idx} a ${idx + 1}`}
                          className={`w-5 h-5 rounded-md border flex items-center justify-center shadow-md cursor-pointer transition-transform hover:scale-110 ${
                            item.transitionIn !== 'cut'
                              ? 'bg-[#C7A16B] border-white text-[#1C160D]'
                              : 'bg-[#121518] border-white/25 text-[#F5F7FA] hover:border-[#C7A16B] hover:text-[#F1D3A0]'
                          }`}
                        >
                          {item.transitionIn !== 'cut' ? (
                            <Blend className="w-3 h-3" />
                          ) : (
                            <Plus className="w-3 h-3 stroke-[2.5]" />
                          )}
                        </button>
                        {openTransitionItemId === item.id && (
                          <TransitionPopover
                            value={item.transitionIn}
                            durationSec={item.transitionDuration}
                            maxDurationSec={maxTransDur}
                            title={`#${idx} → #${idx + 1}`}
                            onSelect={(nextType, nextDur) => {
                              onUpdateTransition(item.id, nextType, nextDur);
                            }}
                            onClose={() => setOpenTransitionItemId(null)}
                          />
                        )}
                      </div>
                    )}

                    <div className="absolute inset-0 overflow-hidden rounded-[inherit]">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectItem(item.id, item.timelineStart);
                        }}
                        className={`absolute inset-0 w-full h-full text-left flex flex-col justify-between overflow-hidden cursor-grab active:cursor-grabbing ${
                          isSelected && hasAnyKeyframes(item.keyframes) ? 'pt-1 pb-4' : 'py-1.5'
                        } ${
                          hasLeftHandle ? 'pl-4' : 'pl-2'
                        } ${hasRightHandle ? 'pr-4' : 'pr-2'}`}
                        aria-label={`Ujęcie ${idx + 1}: ${clip?.name || 'Ujęcie'}, ${formatTimeSimple(item.duration)}`}
                      >
                        {clip?.thumbnailUrl && (
                          <div
                            className={`absolute inset-0 bg-cover ${
                              clip.orientation === 'portrait' ? 'bg-[position:50%_30%]' : 'bg-center'
                            } opacity-45 pointer-events-none`}
                            style={{ backgroundImage: `url(${clip.thumbnailUrl})` }}
                          />
                        )}
                        <div className="absolute inset-0 bg-gradient-to-t from-black/88 via-black/30 to-black/62 pointer-events-none" />

                        {wfKey && clip && (() => {
                          const totalClipDur = Math.max(0.2, clip.duration || item.sourceEnd || 1);
                          const startRatio = Math.max(0, Math.min(0.98, item.sourceStart / totalClipDur));
                          const endRatio = Math.max(startRatio + 0.02, Math.min(1, item.sourceEnd / totalClipDur));
                          return (
                            <WaveformCanvas
                              waveformKey={wfKey}
                              startRatio={startRatio}
                              endRatio={endRatio}
                              color="#F1D3A0"
                              align="bottom"
                              fadeInSec={effectiveFadeIn}
                              fadeOutSec={effectiveFadeOut}
                              durationSec={item.duration}
                              className="absolute bottom-0 inset-x-0 h-[44%] w-full pointer-events-none opacity-75"
                            />
                          );
                        })()}

                        <div className="relative z-10 flex items-center justify-between gap-1 text-[10px] font-mono tabular-nums">
                          <span className="text-white font-semibold flex items-center gap-1">
                            <span>#{idx + 1}</span>
                            {hasTransition && (
                              <Blend
                                className="w-2.5 h-2.5 text-[#F1D3A0] shrink-0"
                                aria-label="Ma przejście"
                              />
                            )}
                            {hasAnyKeyframes(item.keyframes) && (
                              <span
                                aria-label="Zawiera klatki kluczowe"
                                className="w-1.5 h-1.5 rotate-45 bg-[#F1D3A0] shrink-0"
                              />
                            )}
                          </span>
                          <span className="text-[#F1D3A0] font-semibold shrink-0">
                            {formatTimeSimple(item.duration)}
                          </span>
                        </div>

                        <p className="relative z-10 text-[11px] font-medium text-white truncate">
                          {clip?.name || 'Ujęcie'}
                        </p>
                      </button>

                      {/* Keyframe diamond markers inside selected V1 clip */}
                      {isSelected && hasAnyKeyframes(item.keyframes) && (
                        <KeyframeDiamondsRow
                          keyframes={item.keyframes}
                          durationSec={item.duration}
                          timelineStartSec={item.timelineStart}
                          currentTimeSec={displayCurrentTime}
                          onSeekTime={onSeekTime}
                          onMoveKeyframeGroup={
                            onMoveItemKeyframeGroup
                              ? (from, to) => onMoveItemKeyframeGroup(item.id, from, to)
                              : undefined
                          }
                          onRemoveKeyframeGroup={
                            onRemoveItemKeyframeGroup
                              ? (at) => onRemoveItemKeyframeGroup(item.id, at)
                              : undefined
                          }
                        />
                      )}

                      {/* Upper-corner Fade In / Fade Out handles on video clips */}
                      {clip?.type === 'video' && onUpdateItemFade && (
                        <ClipFadeHandles
                          durationSec={item.duration}
                          fadeInSec={effectiveFadeIn}
                          fadeOutSec={effectiveFadeOut}
                          label={clip.name}
                          accentColor="#F1D3A0"
                          onChangeFade={(fi, fo, commit) => {
                            if (commit) {
                              setFadePreviewById((prev) => {
                                const next = { ...prev };
                                delete next[item.id];
                                return next;
                              });
                              onUpdateItemFade(item.id, fi, fo);
                            } else {
                              setFadePreviewById((prev) => ({
                                ...prev,
                                [item.id]: { fadeIn: fi, fadeOut: fo }
                              }));
                            }
                          }}
                        />
                      )}

                      {/* Touch-friendly trim handles safely inset from label text */}
                      {clip &&
                        trimEdges.map((edge) => (
                          <div
                            key={edge}
                            role="slider"
                            tabIndex={0}
                            aria-label={`Przytnij ${edge === 'start' ? 'początek' : 'koniec'} klipu ${clip.name}`}
                            aria-valuemin={0}
                            aria-valuemax={clip.type === 'image' ? 20 : clip.duration}
                            aria-valuenow={edge === 'start' ? item.sourceStart : item.sourceEnd}
                            title={`Przeciągnij, aby przyciąć ${edge === 'start' ? 'początek' : 'koniec'}`}
                            onPointerDown={(event) => onBeginTrim(event, item, clip, edge)}
                            onPointerMove={onPreviewTrim}
                            onPointerUp={(event) => onFinishTrim(event, true)}
                            onPointerCancel={(event) => onFinishTrim(event, false)}
                            onLostPointerCapture={(event) => {
                              if (isTrimming) onFinishTrim(event, false);
                            }}
                            onKeyDown={(event) => onNudgeTrim(event, item, clip, edge)}
                            onClick={(event) => event.stopPropagation()}
                            className={`absolute top-0 bottom-0 z-30 w-4 cursor-ew-resize touch-none flex items-center justify-center ${
                              edge === 'start' ? 'left-0' : 'right-0'
                            }`}
                          >
                            <span
                              className={`w-1 h-7 rounded-full transition-colors ${
                                isTrimming || isSelected ? 'bg-[#C7A16B]' : 'bg-white/35 hover:bg-[#C7A16B]'
                              }`}
                            />
                          </div>
                        ))}
                    </div>
                  </div>
                );
              })
            )}

            {displayDuration > 0 && bpmGrid &&
              bpmGrid.bars.map((bt) => (
                <div
                  key={`v1_bpm_${bt}`}
                  aria-hidden="true"
                  style={{ left: `${(bt / displayDuration) * 100}%` }}
                  className="absolute top-0 bottom-0 w-px bg-[#D6A75F]/20 pointer-events-none z-10"
                />
              ))}

            {displayDuration > 0 && (
              <div
                className="absolute top-0 bottom-0 w-0.5 bg-[#C7A16B] pointer-events-none z-20"
                style={{ left: `${playheadPct}%` }}
              />
            )}
          </div>

          {/* Track T1: Interactive Subtitles Lane (move + trim start/end) */}
          <div
            ref={subtitleTrackRef}
            data-testid="subtitle-timeline-track"
            style={
              displayItems.length > 0 || displaySubtitles.length > 0
                ? { width: `${timelineZoom}%`, minWidth: `${trackMinWidthPx}px` }
                : { width: '100%' }
            }
            className={`${
              displaySubtitles.length === 0
                ? 'h-[28px] sm:h-[30px] border-amber-400/20'
                : 'h-8 border-white/[0.06]'
            } relative rounded-lg bg-[#0a0c0e] border overflow-hidden flex items-center`}
          >
            {displaySubtitles.length === 0 ? (
              <button
                type="button"
                onClick={onOpenSubtitlesTab}
                className="w-full h-full px-2.5 flex items-center gap-1.5 text-[11px] text-[#A9B3C1] hover:text-white cursor-pointer truncate"
              >
                <Type className="w-3 h-3 text-amber-300 shrink-0" />
                <span className="sm:hidden truncate">T1 — napisy ręcznie lub AI</span>
                <span className="hidden sm:inline truncate">Napisy (T1) — dodaj ręcznie lub z dźwięku</span>
              </button>
            ) : (
              displaySubtitles.map((sub) => {
                const leftPct = displayDuration > 0 ? (sub.timelineStart / displayDuration) * 100 : 0;
                const widthPct = displayDuration > 0 ? (sub.duration / displayDuration) * 100 : 12;
                const isEditingSub = activeSubtitleId === sub.id;
                const maxStart = Math.max(0, displayDuration - sub.duration);
                const maxDur = Math.max(0.4, displayDuration - sub.timelineStart);
                return (
                  <div
                    key={sub.id}
                    style={{ left: `${leftPct}%`, width: `max(${widthPct}%, 52px)` }}
                    title={`${sub.text} (${formatTimeSimple(sub.timelineStart)} – ${formatTimeSimple(sub.timelineStart + sub.duration)})`}
                    className={`absolute inset-y-0.5 rounded bg-[#2b2112] border transition-colors overflow-hidden ${
                      isEditingSub
                        ? 'border-amber-300 ring-1 ring-amber-400/60 z-10'
                        : 'border-amber-400/45 hover:border-amber-300'
                    }`}
                  >
                    {/* Left trim handle */}
                    <div
                      role="slider"
                      tabIndex={0}
                      aria-label={`Przytnij początek napisu: ${sub.text}`}
                      aria-valuemin={0}
                      aria-valuemax={sub.timelineStart + sub.duration - 0.4}
                      aria-valuenow={sub.timelineStart}
                      onPointerDown={(event) => onBeginSubtitle(event, sub, 'trim-start')}
                      onPointerMove={onPreviewSubtitle}
                      onPointerUp={(event) => onFinishSubtitle(event, true)}
                      onPointerCancel={(event) => onFinishSubtitle(event, false)}
                      onLostPointerCapture={(event) => {
                        if (isEditingSub) onFinishSubtitle(event, false);
                      }}
                      onKeyDown={(event) => onNudgeSubtitle(event, sub, 'trim-start')}
                      onClick={(event) => event.stopPropagation()}
                      className="absolute inset-y-0 left-0 w-3 z-20 cursor-ew-resize touch-none flex items-center justify-center"
                    >
                      <span className="w-0.5 h-3.5 rounded-full bg-amber-200/75" />
                    </div>

                    {/* Move handle */}
                    <div
                      role="slider"
                      tabIndex={0}
                      aria-label={`Przesuń napis: ${sub.text}`}
                      aria-valuemin={0}
                      aria-valuemax={maxStart}
                      aria-valuenow={sub.timelineStart}
                      onPointerDown={(event) => onBeginSubtitle(event, sub, 'move')}
                      onPointerMove={onPreviewSubtitle}
                      onPointerUp={(event) => onFinishSubtitle(event, true)}
                      onPointerCancel={(event) => onFinishSubtitle(event, false)}
                      onLostPointerCapture={(event) => {
                        if (isEditingSub) onFinishSubtitle(event, false);
                      }}
                      onKeyDown={(event) => onNudgeSubtitle(event, sub, 'move')}
                      className="absolute inset-y-0 left-3 right-3 flex items-center px-0.5 cursor-grab active:cursor-grabbing touch-none overflow-hidden"
                    >
                      <span className="text-[10px] font-medium text-amber-100 truncate select-none pointer-events-none">
                        {sub.text}
                      </span>
                    </div>

                    {/* Right trim handle */}
                    <div
                      role="slider"
                      tabIndex={0}
                      aria-label={`Przytnij koniec napisu: ${sub.text}`}
                      aria-valuemin={0.4}
                      aria-valuemax={maxDur}
                      aria-valuenow={sub.duration}
                      onPointerDown={(event) => onBeginSubtitle(event, sub, 'trim-end')}
                      onPointerMove={onPreviewSubtitle}
                      onPointerUp={(event) => onFinishSubtitle(event, true)}
                      onPointerCancel={(event) => onFinishSubtitle(event, false)}
                      onLostPointerCapture={(event) => {
                        if (isEditingSub) onFinishSubtitle(event, false);
                      }}
                      onKeyDown={(event) => onNudgeSubtitle(event, sub, 'trim-end')}
                      onClick={(event) => event.stopPropagation()}
                      className="absolute inset-y-0 right-0 w-3 z-20 cursor-ew-resize touch-none flex items-center justify-center"
                    >
                      <span className="w-0.5 h-3.5 rounded-full bg-amber-200/75" />
                    </div>
                  </div>
                );
              })
            )}
            {displayDuration > 0 && (
              <div
                className="absolute top-0 bottom-0 w-0.5 bg-[#C7A16B] pointer-events-none z-20"
                style={{ left: `${playheadPct}%` }}
              />
            )}
          </div>

          {/* Track A1/A2: Music & Voiceover Lanes */}
          <div
            ref={audioTrackLaneRef}
            style={
              displayItems.length > 0 || displayAudioTracks.length > 0
                ? { width: `${timelineZoom}%`, minWidth: `${trackMinWidthPx}px` }
                : { width: '100%' }
            }
            className="space-y-1 relative"
          >
            {displayAudioTracks.length === 0 ? (
              <button
                type="button"
                onClick={onOpenAudioTab}
                className="w-full h-[28px] sm:h-[30px] px-2.5 rounded-lg bg-[#0a0c0e] border border-dashed border-[#D6A75F]/30 flex items-center gap-1.5 text-[11px] text-[#A9B3C1] hover:text-white cursor-pointer"
              >
                <Music className="w-3 h-3 text-[#D6A75F] shrink-0" />
                <span className="sm:hidden truncate">A1 — muzyka, lektor, SFX</span>
                <span className="hidden sm:inline truncate">Audio (A1/A2) — dodaj muzykę lub nagraj lektora</span>
              </button>
            ) : (
              displayAudioTracks.map((track) => {
                const sourceDuration = track.sourceDuration || track.duration;
                const leftPct = (track.timelineStart / timelineScaleDuration) * 100;
                const widthPct = (track.duration / timelineScaleDuration) * 100;
                const maxStart = Math.max(0, timelineScaleDuration - track.duration);
                const isVoice = track.trackType === 'voiceover';
                const isSfx = track.trackType === 'sfx';

                return (
                  <div
                    key={track.id}
                    className="h-8 relative rounded-lg border border-white/[0.06] bg-[#0a0c0e] overflow-hidden"
                  >
                    <div
                      style={{ left: `${leftPct}%`, width: `max(${widthPct}%, 78px)` }}
                      className={`absolute inset-y-0 rounded-md border overflow-hidden ${
                        isVoice
                          ? 'bg-[#4A3924]/95 border-[#D6A75F]/55 text-[#FBE4BA]'
                          : isSfx
                            ? 'bg-violet-950/90 border-violet-400/50 text-violet-100'
                            : 'bg-[#3C3024]/95 border-[#B99A6B]/40 text-[#EBD7B8]'
                      } ${track.muted ? 'opacity-45' : ''}`}
                    >
                      {!track.muted && (() => {
                        const url = track.objectUrl || (track.sfxId ? getOrCreateSfxWavUrl(track.sfxId) : '');
                        if (!url) return null;
                        const wfKey = buildWaveformKey({
                          id: track.mediaClipId || track.sfxId || track.id,
                          url,
                          durationSec: track.sourceDuration || track.duration
                        });
                        const srcDur = Math.max(0.2, track.sourceDuration || track.duration);
                        const ratio = Math.max(0.05, Math.min(1, track.duration / srcDur));
                        const fadePrev = fadePreviewById[track.id];
                        const waveColor = isVoice ? '#F1D3A0' : isSfx ? '#C4B5FD' : '#C9A97A';
                        return (
                          <WaveformCanvas
                            waveformKey={wfKey}
                            startRatio={0}
                            endRatio={ratio}
                            color={waveColor}
                            align="center"
                            fadeInSec={fadePrev ? fadePrev.fadeIn : track.fadeIn}
                            fadeOutSec={fadePrev ? fadePrev.fadeOut : track.fadeOut}
                            durationSec={track.duration}
                            className="absolute inset-0 w-full h-full pointer-events-none opacity-60"
                          />
                        );
                      })()}

                      {onUpdateAudioFade && (() => {
                        const fadePrev = fadePreviewById[track.id];
                        const accent = isVoice ? '#F1D3A0' : isSfx ? '#C4B5FD' : '#C9A97A';
                        return (
                          <ClipFadeHandles
                            durationSec={track.duration}
                            fadeInSec={fadePrev ? fadePrev.fadeIn : track.fadeIn}
                            fadeOutSec={fadePrev ? fadePrev.fadeOut : track.fadeOut}
                            label={track.name}
                            accentColor={accent}
                            onChangeFade={(fi, fo, commit) => {
                              if (commit) {
                                setFadePreviewById((prev) => {
                                  const next = { ...prev };
                                  delete next[track.id];
                                  return next;
                                });
                                onUpdateAudioFade(track.id, fi, fo);
                              } else {
                                setFadePreviewById((prev) => ({
                                  ...prev,
                                  [track.id]: { fadeIn: fi, fadeOut: fo }
                                }));
                              }
                            }}
                          />
                        );
                      })()}

                      <div
                        role="slider"
                        tabIndex={0}
                        aria-label={`Przesuń ścieżkę audio ${track.name}`}
                        aria-valuemin={0}
                        aria-valuemax={maxStart}
                        aria-valuenow={track.timelineStart}
                        onPointerDown={(event) => onBeginAudio(event, track, 'move')}
                        onPointerMove={onPreviewAudio}
                        onPointerUp={(event) => onFinishAudio(event, true)}
                        onPointerCancel={(event) => onFinishAudio(event, false)}
                        onLostPointerCapture={(event) => onFinishAudio(event, false)}
                        onKeyDown={(event) => onNudgeAudio(event, track, 'move')}
                        className="relative z-10 h-full pr-5 flex items-center gap-1.5 px-2 cursor-grab active:cursor-grabbing touch-none"
                      >
                        {isVoice ? (
                          <Mic className="w-3.5 h-3.5 text-[#F1D3A0] shrink-0" />
                        ) : isSfx ? (
                          <Zap className="w-3.5 h-3.5 text-violet-300 shrink-0" />
                        ) : (
                          <Music className="w-3.5 h-3.5 text-[#D6A75F] shrink-0" />
                        )}
                        <span className="truncate text-[11px] font-medium drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]">
                          {track.name}
                        </span>
                      </div>

                      <div
                        role="slider"
                        tabIndex={0}
                        aria-label={`Przytnij koniec ${track.name}`}
                        aria-valuemin={0.5}
                        aria-valuemax={sourceDuration}
                        aria-valuenow={track.duration}
                        onPointerDown={(event) => onBeginAudio(event, track, 'trim')}
                        onPointerMove={onPreviewAudio}
                        onPointerUp={(event) => onFinishAudio(event, true)}
                        onPointerCancel={(event) => onFinishAudio(event, false)}
                        onLostPointerCapture={(event) => onFinishAudio(event, false)}
                        onKeyDown={(event) => onNudgeAudio(event, track, 'trim')}
                        className="absolute inset-y-0 right-0 w-4 cursor-ew-resize touch-none flex items-center justify-center"
                      >
                        <span className="w-1 h-4 rounded-full bg-white/40" />
                      </div>
                    </div>
                  </div>
                );
              })
            )}

            {displayDuration > 0 && showBeatMarkers && beatMarkers.length > 0 &&
              beatMarkers.map((marker) => {
                const isStrong = marker.strength >= 0.78;
                return (
                  <div
                    key={`audio_beat_dot_${marker.timestamp}`}
                    aria-hidden="true"
                    data-testid="beat-marker-dot"
                    style={{ left: `${(marker.timestamp / timelineScaleDuration) * 100}%` }}
                    className="absolute top-0 bottom-0 -translate-x-1/2 pointer-events-none z-10 flex flex-col items-center justify-start pt-0.5"
                  >
                    <span
                      className={`rounded-full ${
                        isStrong
                          ? 'w-2 h-2 bg-[#F4CC86] shadow-[0_0_6px_rgba(244,204,134,0.42)]'
                          : 'w-1.5 h-1.5 bg-[#D6A75F]/75'
                      }`}
                    />
                    <span
                      className={`w-px flex-1 ${
                        isStrong ? 'bg-[#D6A75F]/35' : 'bg-[#D6A75F]/15'
                      }`}
                    />
                  </div>
                );
              })}

            {displayDuration > 0 && showBeatMarkers && beatMarkers.length === 0 && bpmGrid &&
              bpmGrid.beats.map((bt) => {
                const isBar = bpmGrid.bars.includes(bt);
                return (
                  <div
                    key={`audio_bpm_${bt}`}
                    aria-hidden="true"
                    style={{ left: `${(bt / timelineScaleDuration) * 100}%` }}
                    className={`absolute top-0 bottom-0 w-px pointer-events-none z-10 ${
                      isBar ? 'bg-[#D6A75F]/35' : 'bg-[#D6A75F]/15'
                    }`}
                  />
                );
              })}

            {displayDuration > 0 && (
              <div
                className="absolute top-0 bottom-0 w-0.5 bg-[#C7A16B] pointer-events-none z-20"
                style={{ left: `${playheadPct}%` }}
              />
            )}
          </div>

          {/* Global Snap Guide Vertical Line */}
          {snapGuidePct !== null && (
            <div
              aria-hidden="true"
              data-testid="snap-guide-line"
              style={{
                width: `${timelineZoom}%`,
                minWidth: `${trackMinWidthPx}px`
              }}
              className="absolute inset-y-0 left-0 pointer-events-none z-30"
            >
              <div
                style={{ left: `${snapGuidePct}%` }}
                className="absolute top-0 bottom-0 w-px bg-amber-300 shadow-[0_0_8px_rgba(252,211,77,0.85)]"
              />
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
