import React, { useState, useEffect, useRef, useMemo, useCallback, useSyncExternalStore } from 'react';
import { Blend, ChevronLeft, ChevronRight, Copy, Maximize, Palette, Trash2, Wand2, X } from 'lucide-react';
import type {
  AspectRatioMode,
  AudioTrackItem,
  ColorAdjustments,
  ColorGradePreset,
  KeyframeEasing,
  KeyframeProperty,
  MaskConfig,
  MediaClip,
  OverlayItem,
  ProjectSettings,
  ProjectState,
  TextLayer,
  TimelineItem
} from '../../types/project';
import {
  computeColorFilterCss,
  computeTimeRulerTicks,
  editAudioTrackInTimeline,
  editOverlayInTimeline,
  editSubtitleInTimeline,
  getAudioTrackFadeGain,
  getSoloAudioTrackIds,
  getTotalTimelineDuration,
  resequenceTimelineItems,
  trimTimelineItemAtEdge,
  type AudioTrackEditMode,
  type SubtitleEditMode,
  type TimelineTrimEdge
} from '../../core/timelineEngine';
import {
  createCardOverlayFromTemplate,
  type TitleCardTemplatePreset
} from '../../core/overlayTemplates';
import { computeBpmBeatMarkers } from '../../core/audioAnalyzer';
import {
  buildBeatMarkersFromGrid,
  filterBeatMarkersForView,
  type BeatMarkerSensitivity
} from '../../core/beatMarkers';
import {
  buildDuckSpeechWindows,
  detectSpeechWindowsFromAudioBuffer,
  evaluateDuckGainAtTime
} from '../../core/audioDucking';
import type { SpeechWindow } from '../../core/audioExtractor';
import { getOrCreateSfxWavUrl } from '../../core/sfxLibrary';
import { buildWaveformKey, ensureWaveformPeaks } from '../../core/waveformCache';
import {
  collectTimelineSnapTargets,
  computeClipFadeGain,
  computeExtendedTransitionVisual,
  findSnapTarget,
  triggerSnapHaptic
} from '../../core/timelineSnap';
import { useTimelineShortcuts } from '../../hooks/useTimelineShortcuts';
import {
  getPreviewSourceUrl,
  getProxySnapshotVersion,
  isPreviewProxyEnabled,
  subscribeProxyStore,
  syncProjectProxies
} from '../../core/proxyManager';
import type { ParsedCubeLut } from '../../core/lutParser';
import { loadParsedLocalLut } from '../../core/lutStorage';
import { MontagePreviewStage } from './MontagePreviewStage';
import { MontageTimeline } from './MontageTimeline';
import { ResourceBrowser, type ResourcePanelTab } from './ResourceBrowser';
import { ClipInspector } from './ClipInspector';
import { DesktopPanelSplitter } from './DesktopPanelSplitter';
import { MobileCapCutBar, type MobileCapCutSheet } from './MobileCapCutBar';
import { useStudioToast } from '../common/ToastContext';
import {
  DEFAULT_CHROMA_KEY_CONFIG,
  clampChromaKeyConfig,
  clampMaskConfig
} from '../../core/compositingEngine';
import {
  findAdjacentKeyframeTimes,
  hasKeyframesForProperty,
  moveKeyframeTimeGroup,
  removeKeyframeAtTime,
  removeKeyframeTimeGroup,
  updateKeyframeEasingAtTime,
  upsertKeyframe
} from '../../core/keyframeEngine';

const PANEL_VISIBILITY_KEY = 'kapi_panel_visibility_v1';

function loadSavedPanelVisibility(): { left: boolean; right: boolean } {
  if (typeof window === 'undefined') return { left: false, right: false };
  try {
    const raw = window.localStorage.getItem(PANEL_VISIBILITY_KEY);
    if (!raw) return { left: false, right: false };
    const parsed = JSON.parse(raw) as { left?: unknown; right?: unknown };
    return {
      left: parsed.left === true,
      right: parsed.right === true
    };
  } catch {
    return { left: false, right: false };
  }
}

const PANEL_WIDTHS_KEY = 'kapi_panel_widths_v1';
function loadSavedPanelWidths(): { left: number; right: number } {
  if (typeof window === 'undefined') return { left: 300, right: 276 };
  try {
    const raw = window.localStorage.getItem(PANEL_WIDTHS_KEY);
    if (!raw) return { left: 300, right: 276 };
    const parsed = JSON.parse(raw) as { left?: number; right?: number };
    return {
      left: Math.max(232, Math.min(440, Number(parsed.left) || 300)),
      right: Math.max(244, Math.min(380, Number(parsed.right) || 276))
    };
  } catch {
    return { left: 300, right: 276 };
  }
}

interface MontageViewProps {
  project: ProjectState;
  isImporting: boolean;
  onImportFiles: (files: FileList | File[]) => Promise<void>;
  onUpdateTimelineItem: (id: string, updates: Partial<TimelineItem>) => void;
  onReplaceTimelineItems: (items: TimelineItem[]) => void;
  onDeleteTimelineItem: (id: string) => void;
  onDuplicateTimelineItem: (id: string) => void;
  onMoveTimelineItemOrder: (fromIndex: number, toIndex: number) => void;
  onSplitTimelineItem: (id: string, timelineTimeSec: number) => boolean;
  onTrimToPlayhead: (id: string, playheadSec: number, edge: 'start' | 'end') => boolean;
  onAddClipsToTimeline: (clips: MediaClip[]) => void;
  onAddAudioTrack: (track: AudioTrackItem) => void;
  onUpdateAudioTrack: (id: string, updates: Partial<AudioTrackItem>) => void;
  onRemoveAudioTrack: (id: string) => void;
  onSaveTextLayers: (layers: TextLayer[]) => void;
  onAddOverlayItem: (item: OverlayItem) => void;
  onUpdateOverlayItem: (id: string, updates: Partial<OverlayItem>) => void;
  onRemoveOverlayItem: (id: string) => void;
  onDuplicateOverlayItem: (id: string) => void;
  onImportOverlayFiles: (
    files: FileList | File[],
    mode: 'pip' | 'broll',
    startTimeSec: number
  ) => Promise<OverlayItem[]>;
  onSelectColorPreset: (preset: ColorGradePreset) => void;
  onUpdateColorGrade: (updates: Partial<ColorAdjustments>) => void;
  onChangeAspectRatio: (ratio: AspectRatioMode) => void;
  onCreateSequence: (name: string, aspectRatio: AspectRatioMode) => void;
  onSwitchSequence: (sequenceId: string) => void;
  onDuplicateSequenceAsReels: () => void;
  onDeleteSequence: (sequenceId: string) => boolean;
  onUpdatePreviewVolume: (volume: number) => void;
  onUpdateSettings: (updates: Partial<ProjectSettings>) => void;
  onOpenSmartMontage?: () => void;
  onOpenTemplates?: () => void;
  onOpenExport?: () => void;
}

function useIsDesktop(): boolean {
  const [isDesktop, setIsDesktop] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(min-width: 1024px)').matches
      : true
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(min-width: 1024px)');
    const onChange = (event: MediaQueryListEvent) => setIsDesktop(event.matches);
    setIsDesktop(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  return isDesktop;
}

interface TrimDragState {
  item: TimelineItem;
  clip: MediaClip;
  edge: TimelineTrimEdge;
  startX: number;
  secondsPerPixel: number;
}

interface AudioDragState {
  track: AudioTrackItem;
  mode: AudioTrackEditMode;
  startX: number;
  secondsPerPixel: number;
}

interface SubtitleDragState {
  layer: TextLayer;
  mode: SubtitleEditMode;
  startX: number;
  secondsPerPixel: number;
  moved: boolean;
}

interface OverlayDragState {
  overlay: OverlayItem;
  mode: SubtitleEditMode;
  startX: number;
  secondsPerPixel: number;
  moved: boolean;
}

export function MontageView({
  project,
  onImportFiles,
  onUpdateTimelineItem,
  onReplaceTimelineItems,
  onDeleteTimelineItem,
  onDuplicateTimelineItem,
  onMoveTimelineItemOrder,
  onSplitTimelineItem,
  onTrimToPlayhead,
  onAddClipsToTimeline,
  onAddAudioTrack,
  onUpdateAudioTrack,
  onRemoveAudioTrack,
  onSaveTextLayers,
  onAddOverlayItem,
  onUpdateOverlayItem,
  onRemoveOverlayItem,
  onDuplicateOverlayItem,
  onImportOverlayFiles,
  onSelectColorPreset,
  onUpdateColorGrade,
  onChangeAspectRatio,
  onCreateSequence,
  onSwitchSequence,
  onDuplicateSequenceAsReels,
  onDeleteSequence,
  onUpdatePreviewVolume,
  onUpdateSettings,
  onOpenSmartMontage,
  onOpenTemplates,
  onOpenExport
}: MontageViewProps) {
  const toast = useStudioToast();
  const isDesktop = useIsDesktop();

  const clipMap = useMemo(
    () => new Map<string, MediaClip>(project.mediaLibrary.map((c) => [c.id, c])),
    [project.mediaLibrary]
  );
  const sortedItems = useMemo(
    () => [...project.timelineItems].sort((a, b) => a.timelineStart - b.timelineStart),
    [project.timelineItems]
  );
  const totalDuration = useMemo(() => getTotalTimelineDuration(sortedItems), [sortedItems]);
  const soloAudioTrackIds = useMemo(
    () => getSoloAudioTrackIds(project.audioTracks),
    [project.audioTracks]
  );
  const hasSoloAudioTracks = soloAudioTrackIds.size > 0;

  const [resourceTab, setResourceTab] = useState<ResourcePanelTab>('media');
  const [mobileSheet, setMobileSheet] = useState<MobileCapCutSheet>(null);
  const [mobileClipBarActive, setMobileClipBarActive] = useState(false);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(sortedItems[0]?.id || null);
  const [selectedOverlayId, setSelectedOverlayId] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [volume, setVolume] = useState(project.settings.previewVolume ?? 0.9);
  const [isMuted, setIsMuted] = useState(false);
  const [timelineZoom, setTimelineZoom] = useState(100);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isScrubbingRuler, setIsScrubbingRuler] = useState(false);
  const [draggedIdx, setDraggedIdx] = useState<number | null>(null);
  const [dragOverIdx, setDragOverIdx] = useState<number | null>(null);
  const [isNewSeqOpen, setIsNewSeqOpen] = useState(false);
  const [newSeqName, setNewSeqName] = useState('');
  const [newSeqAspect, setNewSeqAspect] = useState<AspectRatioMode>('16:9');
  const [trimPreview, setTrimPreview] = useState<{
    itemId: string;
    updates: Pick<TimelineItem, 'sourceStart' | 'sourceEnd' | 'duration'>;
  } | null>(null);
  const [audioPreview, setAudioPreview] = useState<{
    trackId: string;
    updates: Pick<AudioTrackItem, 'timelineStart' | 'duration' | 'sourceDuration'>;
  } | null>(null);
  const [subtitlePreview, setSubtitlePreview] = useState<{
    layerId: string;
    updates: Pick<TextLayer, 'timelineStart' | 'duration'>;
  } | null>(null);
  const [overlayPreview, setOverlayPreview] = useState<{
    overlayId: string;
    updates: Pick<OverlayItem, 'timelineStart' | 'duration'>;
  } | null>(null);

  const quickImportRef = useRef<HTMLInputElement>(null);
  const playerBoxRef = useRef<HTMLDivElement>(null);
  const videoTrackRef = useRef<HTMLDivElement>(null);
  const overlayTrackRef = useRef<HTMLDivElement>(null);
  const subtitleTrackRef = useRef<HTMLDivElement>(null);
  const audioTrackLaneRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const trimDragRef = useRef<TrimDragState | null>(null);
  const audioDragRef = useRef<AudioDragState | null>(null);
  const subtitleDragRef = useRef<SubtitleDragState | null>(null);
  const overlayDragRef = useRef<OverlayDragState | null>(null);
  const audioElsRef = useRef<Map<string, HTMLAudioElement>>(new Map());
  const rafRef = useRef<number | null>(null);
  const lastTickRef = useRef<number>(0);
  const lastUiTickRef = useRef<number>(0);
  const playbackTimeRef = useRef(0);
  const lastLoadedSrcRef = useRef<string>('');
  const lastSnapKeyRef = useRef<string | null>(null);
  const snapGuideClearTimerRef = useRef<number | null>(null);
  const [beatSnapEnabled, setBeatSnapEnabled] = useState(true);
  const [showBeatMarkers, setShowBeatMarkers] = useState(true);
  const [beatSensitivity, setBeatSensitivity] = useState<BeatMarkerSensitivity>('medium');
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [snapGuideTimeSec, setSnapGuideTimeSec] = useState<number | null>(null);
  const [trimFeedback, setTrimFeedback] = useState<{ label: string; timeSec: number } | null>(null);
  const [bypassColorGrade, setBypassColorGrade] = useState(false);
  const [activeLut, setActiveLut] = useState<ParsedCubeLut | null>(null);
  const [missingLocalLut, setMissingLocalLut] = useState(false);
  const [eyedropperActive, setEyedropperActive] = useState(false);
  const [editingMask, setEditingMask] = useState(false);
  const [requestedInspectorSection, setRequestedInspectorSection] = useState<'basic' | 'comp' | 'fx' | null>(null);
  const [requestedInspectorKey, setRequestedInspectorKey] = useState(0);
  const [panelWidths, setPanelWidths] = useState<{ left: number; right: number }>(loadSavedPanelWidths);
  const [collapsedPanels, setCollapsedPanels] = useState<{ left: boolean; right: boolean }>(
    loadSavedPanelVisibility
  );

  useEffect(() => {
    try {
      window.localStorage.setItem(PANEL_WIDTHS_KEY, JSON.stringify(panelWidths));
      window.localStorage.setItem(PANEL_VISIBILITY_KEY, JSON.stringify(collapsedPanels));
    } catch {}
  }, [panelWidths, collapsedPanels]);

  useEffect(() => {
    if (!mobileSheet) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMobileSheet(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileSheet]);

  const lutMetaId = project.settings.lut?.id;
  const lutMetaHash = project.settings.lut?.hash;
  useEffect(() => {
    let cancelled = false;
    if (!lutMetaId || !lutMetaHash) {
      setActiveLut(null);
      setMissingLocalLut(false);
      return;
    }
    void loadParsedLocalLut(lutMetaId, lutMetaHash).then((loaded) => {
      if (cancelled) return;
      setActiveLut(loaded);
      setMissingLocalLut(!loaded);
    });
    return () => {
      cancelled = true;
    };
  }, [lutMetaId, lutMetaHash]);

  useEffect(() => {
    setVolume(project.settings.previewVolume ?? 0.9);
  }, [project.settings.previewVolume]);

  useEffect(() => {
    if (sortedItems.length === 0) {
      if (selectedItemId !== null) setSelectedItemId(null);
    } else if (!selectedItemId || !sortedItems.some((i) => i.id === selectedItemId)) {
      setSelectedItemId(sortedItems[0].id);
    }
  }, [sortedItems, selectedItemId]);

  useEffect(() => {
    if (selectedOverlayId && !(project.overlayItems || []).some((ov) => ov.id === selectedOverlayId)) {
      setSelectedOverlayId(null);
    }
  }, [project.overlayItems, selectedOverlayId]);

  useEffect(() => {
    if (totalDuration === 0) {
      setCurrentTime(0);
      setIsPlaying(false);
    } else if (currentTime > totalDuration) {
      setCurrentTime(Math.max(0, totalDuration - 0.05));
    }
  }, [totalDuration, currentTime]);

  const selectedItem = sortedItems.find((i) => i.id === selectedItemId) || null;
  const selectedClip = selectedItem ? clipMap.get(selectedItem.clipId) || null : null;
  const selectedIdx = sortedItems.findIndex((i) => i.id === selectedItemId);

  const displayItems = useMemo(() => {
    if (!trimPreview) return sortedItems;
    return resequenceTimelineItems(
      sortedItems.map((item) =>
        item.id === trimPreview.itemId ? { ...item, ...trimPreview.updates } : item
      ),
      true
    );
  }, [sortedItems, trimPreview]);

  const displayDuration = useMemo(() => getTotalTimelineDuration(displayItems), [displayItems]);
  const displayCurrentTime = Math.min(currentTime, displayDuration);
  const displayAudioTracks = useMemo(
    () =>
      project.audioTracks.map((track) =>
        track.id === audioPreview?.trackId ? { ...track, ...audioPreview.updates } : track
      ),
    [project.audioTracks, audioPreview]
  );
  const displaySubtitles = useMemo(
    () =>
      project.textLayers.map((layer) =>
        layer.id === subtitlePreview?.layerId ? { ...layer, ...subtitlePreview.updates } : layer
      ),
    [project.textLayers, subtitlePreview]
  );
  const displayOverlays = useMemo(
    () =>
      (project.overlayItems || []).map((ov) =>
        ov.id === overlayPreview?.overlayId ? { ...ov, ...overlayPreview.updates } : ov
      ),
    [project.overlayItems, overlayPreview]
  );

  const selectedOverlay = useMemo(
    () => displayOverlays.find((ov) => ov.id === selectedOverlayId) || null,
    [displayOverlays, selectedOverlayId]
  );
  const selectedOverlayClip = useMemo(
    () => (selectedOverlay?.clipId ? clipMap.get(selectedOverlay.clipId) || null : null),
    [selectedOverlay, clipMap]
  );

  const activeOverlays = useMemo(
    () =>
      displayOverlays.filter(
        (ov) => currentTime >= ov.timelineStart && currentTime < ov.timelineStart + ov.duration
      ),
    [displayOverlays, currentTime]
  );

  const activeBpmTrack = useMemo(
    () =>
      displayAudioTracks.find((t) => !t.muted && t.trackType === 'music' && (t.bpm || 0) > 0) ||
      displayAudioTracks.find((t) => !t.muted && (t.bpm || 0) > 0) ||
      null,
    [displayAudioTracks]
  );

  const bpmGrid = useMemo(
    () =>
      activeBpmTrack?.bpm && displayDuration > 0
        ? computeBpmBeatMarkers(activeBpmTrack.bpm, displayDuration, activeBpmTrack.timelineStart)
        : null,
    [activeBpmTrack?.bpm, activeBpmTrack?.timelineStart, displayDuration]
  );

  const allBeatMarkers = useMemo(() => buildBeatMarkersFromGrid(bpmGrid), [bpmGrid]);

  const visibleBeatMarkers = useMemo(
    () =>
      filterBeatMarkersForView(allBeatMarkers, displayDuration, timelineZoom, beatSensitivity),
    [allBeatMarkers, displayDuration, timelineZoom, beatSensitivity]
  );

  // Populate bounded LRU waveform peak cache (decodes each file once; zoom/scrub slices from cache)
  useEffect(() => {
    for (const item of project.timelineItems) {
      const clip = clipMap.get(item.clipId);
      if (clip?.type === 'video' && clip.hasAudio && clip.objectUrl) {
        const key = buildWaveformKey({
          id: clip.id,
          url: clip.objectUrl,
          sizeBytes: clip.size,
          durationSec: clip.duration
        });
        void ensureWaveformPeaks(key, clip.objectUrl, {
          sizeBytes: clip.size,
          durationSec: clip.duration
        });
      }
    }
    for (const track of project.audioTracks) {
      const url = track.objectUrl || (track.sfxId ? getOrCreateSfxWavUrl(track.sfxId) : '');
      if (!url) continue;
      const key = buildWaveformKey({
        id: track.mediaClipId || track.sfxId || track.id,
        url,
        durationSec: track.sourceDuration || track.duration
      });
      void ensureWaveformPeaks(key, url, {
        durationSec: track.sourceDuration || track.duration
      });
    }
  }, [project.timelineItems, project.audioTracks, clipMap]);

  const snapTargets = useMemo(
    () =>
      collectTimelineSnapTargets({
        timelineItems: sortedItems,
        overlayItems: project.overlayItems || [],
        textLayers: project.textLayers,
        audioTracks: project.audioTracks,
        bpmGrid,
        beatSnapEnabled
      }),
    [sortedItems, project.overlayItems, project.textLayers, project.audioTracks, bpmGrid, beatSnapEnabled]
  );

  const flashSnapGuide = useCallback((guideTime: number | null, targetKey: string | null) => {
    if (snapGuideClearTimerRef.current !== null) {
      window.clearTimeout(snapGuideClearTimerRef.current);
      snapGuideClearTimerRef.current = null;
    }
    if (guideTime !== null && targetKey) {
      triggerSnapHaptic(lastSnapKeyRef.current, targetKey);
      lastSnapKeyRef.current = targetKey;
      setSnapGuideTimeSec(guideTime);
      snapGuideClearTimerRef.current = window.setTimeout(() => {
        setSnapGuideTimeSec(null);
        snapGuideClearTimerRef.current = null;
      }, 650);
    } else {
      lastSnapKeyRef.current = null;
      setSnapGuideTimeSec(null);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (snapGuideClearTimerRef.current !== null) {
        window.clearTimeout(snapGuideClearTimerRef.current);
      }
    };
  }, []);

  const activeItem = useMemo(() => {
    if (sortedItems.length === 0) return undefined;
    return (
      sortedItems.find(
        (item) => currentTime >= item.timelineStart && currentTime < item.timelineStart + item.duration
      ) || sortedItems[sortedItems.length - 1]
    );
  }, [sortedItems, currentTime]);

  const proxyVersion = useSyncExternalStore(
    subscribeProxyStore,
    getProxySnapshotVersion,
    getProxySnapshotVersion
  );
  const usePreviewProxy = isPreviewProxyEnabled(project.settings);

  useEffect(() => {
    syncProjectProxies(project.mediaLibrary, usePreviewProxy);
  }, [project.mediaLibrary, usePreviewProxy]);

  const activeClip = activeItem ? clipMap.get(activeItem.clipId) : undefined;
  const activeSourceUrl = useMemo(
    () => getPreviewSourceUrl(activeClip, usePreviewProxy),
    [activeClip, usePreviewProxy, proxyVersion]
  );

  const activeSubs = useMemo(
    () =>
      displaySubtitles.filter(
        (tl) => currentTime >= tl.timelineStart && currentTime < tl.timelineStart + tl.duration
      ),
    [displaySubtitles, currentTime]
  );

  const activeTitleCard = useMemo(() => {
    if (!activeItem?.titleCard?.enabled) return null;
    const offset = currentTime - activeItem.timelineStart;
    return offset >= 0 && offset < activeItem.titleCard.duration ? activeItem.titleCard : null;
  }, [activeItem, currentTime]);

  const activeOutroCard = useMemo(() => {
    if (!activeItem?.outroCard?.enabled) return null;
    const offset = currentTime - activeItem.timelineStart;
    return offset >= Math.max(0, activeItem.duration - activeItem.outroCard.duration)
      ? activeItem.outroCard
      : null;
  }, [activeItem, currentTime]);

  const transitionVisual = useMemo(
    () => computeExtendedTransitionVisual(activeItem, currentTime),
    [activeItem, currentTime]
  );
  const combinedFilterCss = useMemo(
    () => computeColorFilterCss(project.settings.colorGrade, activeItem?.colorAdjustments),
    [project.settings.colorGrade, activeItem?.colorAdjustments]
  );
  const timeRulerTicks = useMemo(
    () => computeTimeRulerTicks(displayDuration, timelineZoom),
    [displayDuration, timelineZoom]
  );
  const trackMinWidthPx = Math.max(560, sortedItems.length * 76);

  const handleSeek = useCallback(
    (timeSec: number) => {
      const clamped = Math.max(0, Math.min(totalDuration || 0, timeSec));
      playbackTimeRef.current = clamped;
      setCurrentTime(clamped);
    },
    [totalDuration]
  );

  // Playback loop (30 Hz UI updates, native media playback)
  useEffect(() => {
    if (!isPlaying) {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      playbackTimeRef.current = currentTime;
      if (videoRef.current && !videoRef.current.paused) videoRef.current.pause();
      audioElsRef.current.forEach((el) => {
        if (!el.paused) el.pause();
      });
      return;
    }

    lastTickRef.current = performance.now();
    lastUiTickRef.current = performance.now();

    const step = (now: number) => {
      const dt = Math.min(0.1, (now - lastTickRef.current) / 1000);
      lastTickRef.current = now;
      const nextTime = playbackTimeRef.current + dt;

      if (nextTime >= totalDuration) {
        playbackTimeRef.current = 0;
        setCurrentTime(0);
        setIsPlaying(false);
        return;
      }

      playbackTimeRef.current = nextTime;
      if (now - lastUiTickRef.current >= 32) {
        lastUiTickRef.current = now;
        setCurrentTime(nextTime);
      }
      rafRef.current = requestAnimationFrame(step);
    };

    rafRef.current = requestAnimationFrame(step);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [isPlaying, totalDuration]);

  // Synchronize active <video> element
  useEffect(() => {
    const vid = videoRef.current;
    if (!vid || !activeClip || activeClip.type !== 'video' || !activeItem) return;
    if (lastLoadedSrcRef.current !== activeSourceUrl && activeSourceUrl) {
      lastLoadedSrcRef.current = activeSourceUrl;
      vid.src = activeSourceUrl;
    }
    const targetSrcTime =
      activeItem.sourceStart + Math.max(0, currentTime - activeItem.timelineStart) * (activeItem.speed || 1);
    vid.playbackRate = Math.max(0.25, Math.min(4, activeItem.speed || 1));
    const clipElapsed = Math.max(0, currentTime - activeItem.timelineStart);
    const clipFadeGain = computeClipFadeGain(
      activeItem.duration,
      activeItem.fadeIn,
      activeItem.fadeOut,
      clipElapsed
    );
    vid.volume = isMuted || activeItem.muted || hasSoloAudioTracks
      ? 0
      : Math.min(1, volume * (activeItem.volume ?? 1) * clipFadeGain);
    if (Math.abs(vid.currentTime - targetSrcTime) > (isPlaying ? 0.35 : 0.08)) {
      try {
        vid.currentTime = Math.max(0, Math.min(activeClip.duration - 0.02, targetSrcTime));
      } catch {}
    }
    if (isPlaying && vid.paused) {
      void vid.play().catch(() => {});
    } else if (!isPlaying && !vid.paused) {
      vid.pause();
    }
  }, [activeClip, activeItem, activeSourceUrl, currentTime, isPlaying, isMuted, volume, hasSoloAudioTracks]);

  // Cached V1 acoustic speech windows so live preview ducking matches offline MP4 export
  const [videoSpeechWindowsByClip, setVideoSpeechWindowsByClip] = useState<
    Record<string, SpeechWindow[]>
  >({});
  const analyzedSpeechUrlsRef = useRef<Set<string>>(new Set());

  const hasMusicForDucking = useMemo(
    () => project.audioTracks.some((t) => t.trackType === 'music' && !t.muted && !t.duckingDisabled),
    [project.audioTracks]
  );

  useEffect(() => {
    if (
      !project.settings.audioDucking ||
      project.settings.duckUnderVideoSpeech === false ||
      !hasMusicForDucking ||
      typeof AudioContext === 'undefined'
    ) {
      return;
    }

    const candidates = project.timelineItems
      .filter((it) => !it.muted && (it.volume ?? 1) > 0.01)
      .map((it) => ({ item: it, clip: project.mediaLibrary.find((c) => c.id === it.clipId) }))
      .filter(
        (entry): entry is { item: TimelineItem; clip: MediaClip } =>
          Boolean(entry.clip && entry.clip.type === 'video' && entry.clip.objectUrl)
      )
      .filter(({ clip }) => !analyzedSpeechUrlsRef.current.has(`${clip.id}:${clip.objectUrl}`));

    if (candidates.length === 0) return;

    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        const decodeCtx = new AudioContext();
        const updates: Record<string, SpeechWindow[]> = {};
        try {
          for (const { clip } of candidates) {
            if (cancelled) break;
            const cacheKey = `${clip.id}:${clip.objectUrl}`;
            analyzedSpeechUrlsRef.current.add(cacheKey);
            try {
              const resp = await fetch(clip.objectUrl);
              if (!resp.ok) continue;
              const arr = await resp.arrayBuffer();
              if (cancelled) break;
              const audioBuf = await decodeCtx.decodeAudioData(arr);
              if (cancelled) break;
              updates[clip.id] = detectSpeechWindowsFromAudioBuffer(audioBuf);
            } catch {
              updates[clip.id] = [];
            }
          }
        } finally {
          await decodeCtx.close().catch(() => {});
        }
        if (!cancelled && Object.keys(updates).length > 0) {
          setVideoSpeechWindowsByClip((prev) => ({ ...prev, ...updates }));
        }
      })();
    }, 250);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    project.settings.audioDucking,
    project.settings.duckUnderVideoSpeech,
    hasMusicForDucking,
    project.timelineItems,
    project.mediaLibrary
  ]);

  const duckSpeechWindows = useMemo(() => {
    const clipSpeechMap = new Map<string, SpeechWindow[]>();
    for (const [clipId, windows] of Object.entries(videoSpeechWindowsByClip)) {
      if (windows.length > 0) clipSpeechMap.set(clipId, windows);
    }
    return buildDuckSpeechWindows({
      audioTracks: project.audioTracks,
      timelineItems: project.timelineItems,
      clipSpeechMap,
      soloTrackIds: soloAudioTrackIds,
      hasSoloAudioTracks,
      includeVideoSpeech: project.settings.duckUnderVideoSpeech !== false,
      maxTimelineDuration: totalDuration
    });
  }, [
    project.audioTracks,
    project.timelineItems,
    videoSpeechWindowsByClip,
    soloAudioTrackIds,
    hasSoloAudioTracks,
    project.settings.duckUnderVideoSpeech,
    totalDuration
  ]);

  // Synchronize audio tracks with identical ducking envelope as offline MP4 export
  useEffect(() => {
    const activeIds = new Set(project.audioTracks.map((t) => t.id));
    audioElsRef.current.forEach((el, id) => {
      if (!activeIds.has(id)) {
        el.pause();
        el.src = '';
        audioElsRef.current.delete(id);
      }
    });

    project.audioTracks.forEach((track) => {
      if (!track.objectUrl) return;
      let el = audioElsRef.current.get(track.id);
      if (!el) {
        el = new Audio(track.objectUrl);
        audioElsRef.current.set(track.id, el);
      } else if (el.src !== track.objectUrl) {
        el.src = track.objectUrl;
      }

      const elapsed = currentTime - track.timelineStart;
      const inRange =
        !track.muted &&
        (!hasSoloAudioTracks || soloAudioTrackIds.has(track.id)) &&
        elapsed >= 0 &&
        elapsed < track.duration;
      const duckFactor = evaluateDuckGainAtTime(
        track,
        currentTime,
        duckSpeechWindows,
        project.settings
      );
      const fadeGain = inRange ? getAudioTrackFadeGain(track, elapsed) : 0;
      el.volume = isMuted ? 0 : Math.min(1, volume * track.volume * duckFactor * fadeGain);

      if (isPlaying && inRange) {
        if (Math.abs(el.currentTime - elapsed) > 0.35) {
          try {
            el.currentTime = elapsed;
          } catch {}
        }
        if (el.paused) void el.play().catch(() => {});
      } else if (!el.paused) {
        el.pause();
      }
    });
  }, [
    project.audioTracks,
    project.settings.audioDucking,
    project.settings.duckingIntensity,
    duckSpeechWindows,
    currentTime,
    isPlaying,
    isMuted,
    volume,
    hasSoloAudioTracks,
    soloAudioTrackIds
  ]);

  const handleSplitAtPlayhead = useCallback(() => {
    if (!activeItem) return;
    const ok = onSplitTimelineItem(activeItem.id, currentTime);
    if (ok) toast.showSuccess('Rozdzielono ujęcie w miejscu kursora.');
    else toast.showInfo('Przesuń kursor wewnątrz klipu (min. 0.2 s od krawędzi).');
  }, [activeItem, currentTime, onSplitTimelineItem, toast]);

  const handleTrimEdgeToPlayhead = useCallback(
    (edge: 'start' | 'end') => {
      if (!activeItem) return;
      const ok = onTrimToPlayhead(activeItem.id, currentTime, edge);
      if (ok) toast.showSuccess(edge === 'start' ? 'Przycięto początek do kursora.' : 'Przycięto koniec do kursora.');
      else toast.showInfo('Ustaw kursor wewnątrz zaznaczonego ujęcia.');
    },
    [activeItem, currentTime, onTrimToPlayhead, toast]
  );

  // Desktop keyboard shortcuts (Space, S/Ctrl+B, J/K/L shuttle, Delete, +/- zoom, arrows ±1/10 frames)
  useTimelineShortcuts({
    totalDuration,
    targetFps: project.settings.targetFps || 30,
    currentTime,
    selectedItemId,
    selectedOverlayId,
    timelineZoom,
    onTogglePlay: () => setIsPlaying((p) => !p),
    onSetPlaying: setIsPlaying,
    onSeek: handleSeek,
    onSplit: handleSplitAtPlayhead,
    onTrimStart: () => handleTrimEdgeToPlayhead('start'),
    onTrimEnd: () => handleTrimEdgeToPlayhead('end'),
    onDuplicate: () => {
      if (selectedOverlayId) onDuplicateOverlayItem(selectedOverlayId);
      else if (selectedItemId) onDuplicateTimelineItem(selectedItemId);
    },
    onDelete: () => {
      if (selectedOverlayId) {
        onRemoveOverlayItem(selectedOverlayId);
        setSelectedOverlayId(null);
      } else if (selectedItemId) {
        onDeleteTimelineItem(selectedItemId);
      }
    },
    onZoomChange: setTimelineZoom
  });

  const handleTrackPointerSeek = (clientX: number, rect: DOMRect) => {
    if (displayDuration <= 0 || rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const rawTime = ratio * displayDuration;
    const snapped = findSnapTarget(
      rawTime,
      snapTargets,
      Math.max(0.1, displayDuration * 0.01),
      snapEnabled
    );
    flashSnapGuide(snapped.guideTimeSec, snapped.targetKey);
    handleSeek(snapped.timeSec);
  };

  // Timeline video/image trim handlers with live edge-frame preview
  const beginTimelineTrim = (
    event: React.PointerEvent<HTMLDivElement>,
    item: TimelineItem,
    clip: MediaClip,
    edge: TimelineTrimEdge
  ) => {
    event.stopPropagation();
    setIsPlaying(false);
    setSelectedItemId(item.id);
    const width = videoTrackRef.current?.getBoundingClientRect().width || 600;
    trimDragRef.current = {
      item,
      clip,
      edge,
      startX: event.clientX,
      secondsPerPixel: displayDuration > 0 ? displayDuration / width : 0.02
    };
    const edgeTime = edge === 'start' ? item.sourceStart : item.sourceEnd;
    setTrimFeedback({
      label: edge === 'start' ? 'Początek klipu' : 'Koniec klipu',
      timeSec: edgeTime
    });
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const previewTimelineTrim = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = trimDragRef.current;
    if (!drag) return;
    event.stopPropagation();
    const deltaSec = (event.clientX - drag.startX) * drag.secondsPerPixel;
    const updates = trimTimelineItemAtEdge(drag.item, drag.clip, drag.edge, deltaSec);
    setTrimPreview({ itemId: drag.item.id, updates });
    const edgeSrcTime = drag.edge === 'start' ? updates.sourceStart : updates.sourceEnd;
    const edgeTimelineTime =
      drag.edge === 'start' ? drag.item.timelineStart : drag.item.timelineStart + Math.max(0, updates.duration - 0.05);
    setTrimFeedback({
      label: drag.edge === 'start' ? 'Początek klipu' : 'Koniec klipu',
      timeSec: edgeSrcTime
    });
    handleSeek(edgeTimelineTime);
  };

  const finishTimelineTrim = (event: React.PointerEvent<HTMLDivElement>, commit: boolean) => {
    const drag = trimDragRef.current;
    if (!drag) return;
    event.stopPropagation();
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    if (commit && trimPreview && trimPreview.itemId === drag.item.id) {
      onUpdateTimelineItem(drag.item.id, trimPreview.updates);
    }
    trimDragRef.current = null;
    setTrimPreview(null);
    setTrimFeedback(null);
  };

  const nudgeTimelineTrim = (
    event: React.KeyboardEvent<HTMLDivElement>,
    item: TimelineItem,
    clip: MediaClip,
    edge: TimelineTrimEdge
  ) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const step = event.shiftKey ? 1 : 0.2;
    const delta = event.key === 'ArrowRight' ? step : -step;
    onUpdateTimelineItem(item.id, trimTimelineItemAtEdge(item, clip, edge, delta));
  };

  // Audio drag/trim handlers
  const beginAudioEdit = (
    event: React.PointerEvent<HTMLDivElement>,
    track: AudioTrackItem,
    mode: AudioTrackEditMode
  ) => {
    event.stopPropagation();
    const width = audioTrackLaneRef.current?.getBoundingClientRect().width || 600;
    audioDragRef.current = {
      track,
      mode,
      startX: event.clientX,
      secondsPerPixel: displayDuration > 0 ? displayDuration / width : 0.02
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const previewAudioEdit = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = audioDragRef.current;
    if (!drag) return;
    event.stopPropagation();
    const deltaSec = (event.clientX - drag.startX) * drag.secondsPerPixel;
    const updates = editAudioTrackInTimeline(drag.track, drag.mode, deltaSec, displayDuration);
    setAudioPreview({ trackId: drag.track.id, updates });
  };

  const finishAudioEdit = (event: React.PointerEvent<HTMLDivElement>, commit: boolean) => {
    const drag = audioDragRef.current;
    if (!drag) return;
    event.stopPropagation();
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    if (commit && audioPreview && audioPreview.trackId === drag.track.id) {
      onUpdateAudioTrack(drag.track.id, audioPreview.updates);
    }
    audioDragRef.current = null;
    setAudioPreview(null);
  };

  const nudgeAudioTrack = (
    event: React.KeyboardEvent<HTMLDivElement>,
    track: AudioTrackItem,
    mode: AudioTrackEditMode
  ) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const step = event.shiftKey ? 1 : 0.2;
    const delta = event.key === 'ArrowRight' ? step : -step;
    onUpdateAudioTrack(track.id, editAudioTrackInTimeline(track, mode, delta, displayDuration));
  };

  // Interactive T1 subtitle move & trim handlers
  const beginSubtitleEdit = (
    event: React.PointerEvent<HTMLDivElement>,
    layer: TextLayer,
    mode: SubtitleEditMode
  ) => {
    event.stopPropagation();
    const width = subtitleTrackRef.current?.getBoundingClientRect().width || 600;
    subtitleDragRef.current = {
      layer,
      mode,
      startX: event.clientX,
      secondsPerPixel: displayDuration > 0 ? displayDuration / width : 0.02,
      moved: false
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const previewSubtitleEdit = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = subtitleDragRef.current;
    if (!drag) return;
    event.stopPropagation();
    const dx = event.clientX - drag.startX;
    if (!drag.moved && Math.abs(dx) < 4) return;
    drag.moved = true;
    const deltaSec = dx * drag.secondsPerPixel;
    const updates = editSubtitleInTimeline(drag.layer, drag.mode, deltaSec, displayDuration);
    setSubtitlePreview({ layerId: drag.layer.id, updates });
  };

  const finishSubtitleEdit = (event: React.PointerEvent<HTMLDivElement>, commit: boolean) => {
    const drag = subtitleDragRef.current;
    if (!drag) return;
    event.stopPropagation();
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    if (commit) {
      if (drag.moved && subtitlePreview && subtitlePreview.layerId === drag.layer.id) {
        onSaveTextLayers(
          project.textLayers.map((l) =>
            l.id === drag.layer.id ? { ...l, ...subtitlePreview.updates } : l
          )
        );
      } else if (!drag.moved && drag.mode === 'move') {
        handleSeek(drag.layer.timelineStart);
        openPanelTab('subtitles');
      }
    }
    subtitleDragRef.current = null;
    setSubtitlePreview(null);
  };

  const nudgeSubtitleLayer = (
    event: React.KeyboardEvent<HTMLDivElement>,
    layer: TextLayer,
    mode: SubtitleEditMode
  ) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const step = event.shiftKey ? 1 : 0.2;
    const delta = event.key === 'ArrowRight' ? step : -step;
    const updates = editSubtitleInTimeline(layer, mode, delta, displayDuration);
    onSaveTextLayers(
      project.textLayers.map((l) => (l.id === layer.id ? { ...l, ...updates } : l))
    );
  };

  // Interactive V2 overlay move & trim handlers
  const beginOverlayEdit = (
    event: React.PointerEvent<HTMLDivElement>,
    overlay: OverlayItem,
    mode: SubtitleEditMode
  ) => {
    event.stopPropagation();
    const width = overlayTrackRef.current?.getBoundingClientRect().width || 600;
    overlayDragRef.current = {
      overlay,
      mode,
      startX: event.clientX,
      secondsPerPixel: displayDuration > 0 ? displayDuration / width : 0.02,
      moved: false
    };
    setSelectedOverlayId(overlay.id);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const previewOverlayEdit = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = overlayDragRef.current;
    if (!drag) return;
    event.stopPropagation();
    const dx = event.clientX - drag.startX;
    if (!drag.moved && Math.abs(dx) < 4) return;
    drag.moved = true;
    const deltaSec = dx * drag.secondsPerPixel;
    const maxBounds = Math.max(displayDuration, drag.overlay.timelineStart + drag.overlay.duration);
    const updates = editOverlayInTimeline(drag.overlay, drag.mode, deltaSec, maxBounds);
    setOverlayPreview({ overlayId: drag.overlay.id, updates });
  };

  const finishOverlayEdit = (event: React.PointerEvent<HTMLDivElement>, commit: boolean) => {
    const drag = overlayDragRef.current;
    if (!drag) return;
    event.stopPropagation();
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    if (commit) {
      if (drag.moved && overlayPreview && overlayPreview.overlayId === drag.overlay.id) {
        onUpdateOverlayItem(drag.overlay.id, overlayPreview.updates);
      } else if (!drag.moved && drag.mode === 'move') {
        handleSeek(drag.overlay.timelineStart);
        if (!isDesktop) setMobileClipBarActive(true);
      }
    }
    overlayDragRef.current = null;
    setOverlayPreview(null);
  };

  const nudgeOverlay = (
    event: React.KeyboardEvent<HTMLDivElement>,
    overlay: OverlayItem,
    mode: SubtitleEditMode
  ) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const step = event.shiftKey ? 1 : 0.2;
    const delta = event.key === 'ArrowRight' ? step : -step;
    const maxBounds = Math.max(displayDuration, overlay.timelineStart + overlay.duration);
    onUpdateOverlayItem(overlay.id, editOverlayInTimeline(overlay, mode, delta, maxBounds));
  };

  const handleApplyCardTemplate = useCallback(
    (preset: TitleCardTemplatePreset, mode: 'intro' | 'outro') => {
      if (sortedItems.length === 0) {
        toast.showInfo('Dodaj najpierw ujęcie na oś główną V1.');
        return;
      }
      const targetItem = mode === 'intro' ? sortedItems[0] : sortedItems[sortedItems.length - 1];
      const existing = mode === 'intro' ? targetItem.titleCard : targetItem.outroCard;
      const card = createCardOverlayFromTemplate(
        preset,
        mode,
        existing?.text,
        existing?.subtitle,
        existing?.duration || 2.5
      );
      onUpdateTimelineItem(
        targetItem.id,
        mode === 'intro' ? { titleCard: card } : { outroCard: card }
      );
      setSelectedItemId(targetItem.id);
      setSelectedOverlayId(null);
      if (mode === 'intro') {
        handleSeek(targetItem.timelineStart + Math.min(0.45, card.duration * 0.25));
      } else {
        handleSeek(
          Math.max(
            targetItem.timelineStart,
            targetItem.timelineStart + targetItem.duration - Math.min(card.duration * 0.6, targetItem.duration * 0.4)
          )
        );
      }
      toast.showSuccess(`Zastosowano planszę ${mode === 'intro' ? 'Intro' : 'Outro'}: „${preset.name}”.`);
    },
    [sortedItems, onUpdateTimelineItem, handleSeek, toast]
  );

  const handleUpdateItemFramingWithAutoKey = useCallback(
    (itemId: string, updates: Partial<Pick<TimelineItem, 'panX' | 'panY'>>) => {
      const target = sortedItems.find((i) => i.id === itemId);
      if (!target) {
        onUpdateTimelineItem(itemId, updates);
        return;
      }
      const localSec = Math.max(0, Math.min(target.duration, currentTime - target.timelineStart));
      let nextKf = target.keyframes;
      if (updates.panX !== undefined && hasKeyframesForProperty(nextKf, 'x')) {
        nextKf = upsertKeyframe(nextKf, 'x', localSec, updates.panX);
      }
      if (updates.panY !== undefined && hasKeyframesForProperty(nextKf, 'y')) {
        nextKf = upsertKeyframe(nextKf, 'y', localSec, updates.panY);
      }
      onUpdateTimelineItem(itemId, nextKf !== target.keyframes ? { ...updates, keyframes: nextKf } : updates);
    },
    [sortedItems, currentTime, onUpdateTimelineItem]
  );

  const handleUpdateOverlayPosition = useCallback(
    (overlayId: string, x: number, y: number) => {
      const target = (project.overlayItems || []).find((o) => o.id === overlayId);
      if (!target) {
        onUpdateOverlayItem(overlayId, { x, y });
        return;
      }
      const localSec = Math.max(0, Math.min(target.duration, currentTime - target.timelineStart));
      let nextKf = target.keyframes;
      if (hasKeyframesForProperty(nextKf, 'x')) nextKf = upsertKeyframe(nextKf, 'x', localSec, x);
      if (hasKeyframesForProperty(nextKf, 'y')) nextKf = upsertKeyframe(nextKf, 'y', localSec, y);
      onUpdateOverlayItem(
        overlayId,
        nextKf !== target.keyframes ? { x, y, keyframes: nextKf } : { x, y }
      );
    },
    [project.overlayItems, currentTime, onUpdateOverlayItem]
  );

  const handleUpdateOverlayTransform = useCallback(
    (overlayId: string, updates: Partial<Pick<OverlayItem, 'widthPct' | 'rotation'>>) => {
      const target = (project.overlayItems || []).find((o) => o.id === overlayId);
      if (!target) {
        onUpdateOverlayItem(overlayId, updates);
        return;
      }
      const localSec = Math.max(0, Math.min(target.duration, currentTime - target.timelineStart));
      let nextKf = target.keyframes;
      if (updates.widthPct !== undefined && hasKeyframesForProperty(nextKf, 'widthPct')) {
        nextKf = upsertKeyframe(nextKf, 'widthPct', localSec, updates.widthPct);
      }
      if (updates.rotation !== undefined && hasKeyframesForProperty(nextKf, 'rotation')) {
        nextKf = upsertKeyframe(nextKf, 'rotation', localSec, updates.rotation);
      }
      onUpdateOverlayItem(
        overlayId,
        nextKf !== target.keyframes ? { ...updates, keyframes: nextKf } : updates
      );
    },
    [project.overlayItems, currentTime, onUpdateOverlayItem]
  );

  const handleToggleItemKeyframe = useCallback(
    (itemId: string, property: KeyframeProperty, value: number) => {
      const target = sortedItems.find((i) => i.id === itemId);
      if (!target) return;
      const localSec = Math.max(0, Math.min(target.duration, currentTime - target.timelineStart));
      const { current } = findAdjacentKeyframeTimes(target.keyframes, property, localSec);
      const nextKf = current
        ? removeKeyframeAtTime(target.keyframes, property, localSec)
        : upsertKeyframe(target.keyframes, property, localSec, value);
      onUpdateTimelineItem(itemId, { keyframes: nextKf });
    },
    [sortedItems, currentTime, onUpdateTimelineItem]
  );

  const handleUpdateItemKeyframeEasing = useCallback(
    (itemId: string, localSec: number, easing: KeyframeEasing) => {
      const target = sortedItems.find((i) => i.id === itemId);
      if (!target?.keyframes) return;
      let nextKf = target.keyframes;
      for (const prop of Object.keys(target.keyframes) as KeyframeProperty[]) {
        nextKf = updateKeyframeEasingAtTime(nextKf, prop, localSec, easing) || nextKf;
      }
      onUpdateTimelineItem(itemId, { keyframes: nextKf });
    },
    [sortedItems, onUpdateTimelineItem]
  );

  const handleMoveItemKeyframeGroup = useCallback(
    (itemId: string, fromLocalSec: number, toLocalSec: number) => {
      const target = sortedItems.find((i) => i.id === itemId);
      if (!target) return;
      onUpdateTimelineItem(itemId, {
        keyframes: moveKeyframeTimeGroup(target.keyframes, fromLocalSec, toLocalSec, target.duration)
      });
    },
    [sortedItems, onUpdateTimelineItem]
  );

  const handleRemoveItemKeyframeGroup = useCallback(
    (itemId: string, localSec: number) => {
      const target = sortedItems.find((i) => i.id === itemId);
      if (!target) return;
      onUpdateTimelineItem(itemId, {
        keyframes: removeKeyframeTimeGroup(target.keyframes, localSec)
      });
    },
    [sortedItems, onUpdateTimelineItem]
  );

  const handleToggleOverlayKeyframe = useCallback(
    (overlayId: string, property: KeyframeProperty, value: number) => {
      const target = (project.overlayItems || []).find((o) => o.id === overlayId);
      if (!target) return;
      const localSec = Math.max(0, Math.min(target.duration, currentTime - target.timelineStart));
      const { current } = findAdjacentKeyframeTimes(target.keyframes, property, localSec);
      const nextKf = current
        ? removeKeyframeAtTime(target.keyframes, property, localSec)
        : upsertKeyframe(target.keyframes, property, localSec, value);
      onUpdateOverlayItem(overlayId, { keyframes: nextKf });
    },
    [project.overlayItems, currentTime, onUpdateOverlayItem]
  );

  const handleUpdateOverlayKeyframeEasing = useCallback(
    (overlayId: string, localSec: number, easing: KeyframeEasing) => {
      const target = (project.overlayItems || []).find((o) => o.id === overlayId);
      if (!target?.keyframes) return;
      let nextKf = target.keyframes;
      for (const prop of Object.keys(target.keyframes) as KeyframeProperty[]) {
        nextKf = updateKeyframeEasingAtTime(nextKf, prop, localSec, easing) || nextKf;
      }
      onUpdateOverlayItem(overlayId, { keyframes: nextKf });
    },
    [project.overlayItems, onUpdateOverlayItem]
  );

  const handleMoveOverlayKeyframeGroup = useCallback(
    (overlayId: string, fromLocalSec: number, toLocalSec: number) => {
      const target = (project.overlayItems || []).find((o) => o.id === overlayId);
      if (!target) return;
      onUpdateOverlayItem(overlayId, {
        keyframes: moveKeyframeTimeGroup(target.keyframes, fromLocalSec, toLocalSec, target.duration)
      });
    },
    [project.overlayItems, onUpdateOverlayItem]
  );

  const handleRemoveOverlayKeyframeGroup = useCallback(
    (overlayId: string, localSec: number) => {
      const target = (project.overlayItems || []).find((o) => o.id === overlayId);
      if (!target) return;
      onUpdateOverlayItem(overlayId, {
        keyframes: removeKeyframeTimeGroup(target.keyframes, localSec)
      });
    },
    [project.overlayItems, onUpdateOverlayItem]
  );

  const handleSampleChromaColor = useCallback(
    (hex: string) => {
      setEyedropperActive(false);
      if (selectedOverlay) {
        const nextChroma = clampChromaKeyConfig({
          ...(selectedOverlay.chromaKey || DEFAULT_CHROMA_KEY_CONFIG),
          enabled: true,
          colorHex: hex
        });
        onUpdateOverlayItem(selectedOverlay.id, { chromaKey: nextChroma });
      } else if (selectedItem) {
        const nextChroma = clampChromaKeyConfig({
          ...(selectedItem.chromaKey || DEFAULT_CHROMA_KEY_CONFIG),
          enabled: true,
          colorHex: hex
        });
        onUpdateTimelineItem(selectedItem.id, { chromaKey: nextChroma });
      }
      toast.showSuccess(`Pobrano kolor tła: ${hex.toUpperCase()}`);
    },
    [selectedOverlay, selectedItem, onUpdateOverlayItem, onUpdateTimelineItem, toast]
  );

  const handleUpdateActiveMask = useCallback(
    (patch: Partial<MaskConfig>) => {
      if (selectedOverlay && selectedOverlay.mask) {
        const nextMask = clampMaskConfig({ ...selectedOverlay.mask, ...patch });
        onUpdateOverlayItem(selectedOverlay.id, { mask: nextMask });
      } else if (selectedItem && selectedItem.mask) {
        const nextMask = clampMaskConfig({ ...selectedItem.mask, ...patch });
        onUpdateTimelineItem(selectedItem.id, { mask: nextMask });
      }
    },
    [selectedOverlay, selectedItem, onUpdateOverlayItem, onUpdateTimelineItem]
  );

  const handleToggleFullscreen = () => {
    const el = playerBoxRef.current;
    if (!el) return;
    if (!document.fullscreenElement) {
      void el.requestFullscreen?.().then(() => setIsFullscreen(true)).catch(() => {});
    } else {
      void document.exitFullscreen?.().then(() => setIsFullscreen(false)).catch(() => {});
    }
  };

  const handleUpdateSubtitlePosition = useCallback(
    (subId: string, positionY: number) => {
      onSaveTextLayers(
        project.textLayers.map((layer) =>
          layer.id === subId ? { ...layer, positionY } : layer
        )
      );
    },
    [project.textLayers, onSaveTextLayers]
  );

  const handleUpdateSubtitleTransform = useCallback(
    (
      subId: string,
      updates: Partial<Pick<TextLayer, 'positionX' | 'positionY' | 'fontSize' | 'rotation'>>
    ) => {
      onSaveTextLayers(
        project.textLayers.map((layer) =>
          layer.id === subId ? { ...layer, ...updates } : layer
        )
      );
    },
    [project.textLayers, onSaveTextLayers]
  );

  const openPanelTab = (tab: ResourcePanelTab) => {
    setResourceTab(tab);
    if (!isDesktop) setMobileSheet(tab);
  };

  const openMobileSheet = (sheet: Exclude<MobileCapCutSheet, null>) => {
    if (
      sheet === 'media' ||
      sheet === 'overlays' ||
      sheet === 'subtitles' ||
      sheet === 'audio' ||
      sheet === 'color'
    ) {
      setResourceTab(sheet);
    }
    setMobileSheet((current) => (current === sheet ? null : sheet));
    if (sheet === 'inspector') {
      setRequestedInspectorSection('basic');
      setRequestedInspectorKey((key) => key + 1);
    }
  };

  const openMobileInspectorSection = (section: 'basic' | 'comp' | 'fx') => {
    if (mobileSheet === 'inspector' && requestedInspectorSection === section) {
      setMobileSheet(null);
      return;
    }
    setRequestedInspectorSection(section);
    setRequestedInspectorKey((key) => key + 1);
    setMobileSheet('inspector');
  };

  const duplicateMobileSelection = () => {
    if (selectedOverlayId) onDuplicateOverlayItem(selectedOverlayId);
    else if (selectedItemId) onDuplicateTimelineItem(selectedItemId);
    setMobileSheet(null);
  };

  const deleteMobileSelection = () => {
    if (selectedOverlayId) {
      onRemoveOverlayItem(selectedOverlayId);
      setSelectedOverlayId(null);
    } else if (selectedItemId) {
      onDeleteTimelineItem(selectedItemId);
    }
    setMobileClipBarActive(false);
    setMobileSheet(null);
  };

  const handleDetachAudioFromSelected = useCallback(() => {
    if (!selectedItem || !selectedClip || selectedClip.type !== 'video' || !selectedClip.hasAudio || !selectedClip.objectUrl) {
      toast.showInfo('Zaznacz klip wideo z dźwiękiem na osi V1.');
      return;
    }
    const id = `au_det_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
    onAddAudioTrack({
      id,
      name: `Audio: ${selectedClip.name}`,
      trackType: 'sfx',
      objectUrl: selectedClip.objectUrl,
      file: selectedClip.file,
      mediaClipId: selectedClip.id,
      duration: selectedItem.duration,
      sourceDuration: selectedClip.duration,
      timelineStart: selectedItem.timelineStart,
      volume: selectedItem.muted ? 1 : selectedItem.volume,
      fadeIn: selectedItem.fadeIn ?? 0.05,
      fadeOut: selectedItem.fadeOut ?? 0.1,
      muted: false
    });
    onUpdateTimelineItem(selectedItem.id, { muted: true });
    toast.showSuccess(`Odłączono audio z „${selectedClip.name}” na ścieżkę A2.`);
  }, [selectedItem, selectedClip, onAddAudioTrack, onUpdateTimelineItem, toast]);

  const sharedResourceBrowser = (
    <ResourceBrowser
      project={project}
      selectedItem={selectedItem}
      selectedClip={selectedClip}
      activeTab={resourceTab}
      onTabChange={openPanelTab}
      currentTime={currentTime}
      onSeek={handleSeek}
      onAddClipToTimeline={(clip) => {
        onAddClipsToTimeline([clip]);
        toast.showSuccess(`Dodano „${clip.name}” na oś czasu.`);
      }}
      onImportClick={() => quickImportRef.current?.click()}
      onAddOverlayItem={(item) => {
        onAddOverlayItem(item);
        setSelectedOverlayId(item.id);
      }}
      onImportOverlayFiles={async (files, mode) => {
        const created = await onImportOverlayFiles(files, mode, currentTime);
        if (created[0]) {
          setSelectedOverlayId(created[0].id);
        }
      }}
      onApplyCardTemplate={handleApplyCardTemplate}
      onSelectOverlay={(id) => {
        setSelectedOverlayId(id);
        if (!isDesktop) setMobileClipBarActive(true);
        const found = (project.overlayItems || []).find((ov) => ov.id === id);
        if (found) handleSeek(found.timelineStart);
      }}
      onSelectColorPreset={onSelectColorPreset}
      onUpdateColorGrade={onUpdateColorGrade}
      onUpdateLut={(lut) => onUpdateSettings({ lut })}
      missingLocalLut={missingLocalLut}
      bypassColorGrade={bypassColorGrade}
      onToggleBypassColorGrade={() => setBypassColorGrade((v) => !v)}
      onSaveTextLayers={onSaveTextLayers}
      onAddAudioTrack={onAddAudioTrack}
      onUpdateAudioTrack={onUpdateAudioTrack}
      onRemoveAudioTrack={onRemoveAudioTrack}
      onReplaceTimelineItems={onReplaceTimelineItems}
      onUpdateSettings={onUpdateSettings}
      onDetachAudioFromSelected={handleDetachAudioFromSelected}
      onCollapsePanel={() => setCollapsedPanels((current) => ({ ...current, left: true }))}
    />
  );

  const sharedInspector = (
    <ClipInspector
      selectedItem={selectedItem}
      selectedClip={selectedClip}
      selectedOverlay={selectedOverlay}
      selectedOverlayClip={selectedOverlayClip}
      canMovePrev={selectedIdx > 0}
      canMoveNext={selectedIdx >= 0 && selectedIdx < sortedItems.length - 1}
      projectSettings={project.settings}
      onUpdateItem={onUpdateTimelineItem}
      onDeleteItem={onDeleteTimelineItem}
      onDuplicateItem={onDuplicateTimelineItem}
      onMoveOrder={(dir) => {
        if (selectedIdx === -1) return;
        const target = dir === 'prev' ? selectedIdx - 1 : selectedIdx + 1;
        onMoveTimelineItemOrder(selectedIdx, target);
      }}
      onApplyDurationToAllImages={(durationSec) => {
        onReplaceTimelineItems(
          sortedItems.map((item) => {
            const c = clipMap.get(item.clipId);
            return c?.type === 'image' ? { ...item, duration: durationSec, sourceEnd: durationSec } : item;
          })
        );
        toast.showSuccess(`Ustawiono ${durationSec.toFixed(1)}s dla wszystkich zdjęć.`);
      }}
      onApplyTransitionToAll={(transitionIn, transitionDuration) => {
        if (sortedItems.length === 0) return;
        onReplaceTimelineItems(
          sortedItems.map((item, idx) => ({
            ...item,
            transitionIn: idx === 0 ? 'cut' : transitionIn,
            transitionDuration
          }))
        );
        toast.showSuccess(`Zastosowano przejście wejścia do wszystkich ujęć (${sortedItems.length}).`);
      }}
      onDetachAudio={handleDetachAudioFromSelected}
      onChangeAspectRatio={onChangeAspectRatio}
      onUpdateSettings={onUpdateSettings}
      onOpenSmartMontage={onOpenSmartMontage}
      onImportClick={() => quickImportRef.current?.click()}
      onUpdateOverlay={onUpdateOverlayItem}
      onDeleteOverlay={(id) => {
        onRemoveOverlayItem(id);
        setSelectedOverlayId(null);
      }}
      onDuplicateOverlay={onDuplicateOverlayItem}
      onClearSelectedOverlay={() => setSelectedOverlayId(null)}
      localTimeSec={
        selectedOverlay
          ? Math.max(0, currentTime - selectedOverlay.timelineStart)
          : selectedItem
            ? Math.max(0, currentTime - selectedItem.timelineStart)
            : 0
      }
      eyedropperActive={eyedropperActive}
      onToggleEyedropper={() => setEyedropperActive((v) => !v)}
      onSeekLocal={(localSec) => {
        if (selectedOverlay) handleSeek(selectedOverlay.timelineStart + localSec);
        else if (selectedItem) handleSeek(selectedItem.timelineStart + localSec);
      }}
      onToggleItemKeyframe={handleToggleItemKeyframe}
      onUpdateItemKeyframeEasing={handleUpdateItemKeyframeEasing}
      onToggleOverlayKeyframe={handleToggleOverlayKeyframe}
      onUpdateOverlayKeyframeEasing={handleUpdateOverlayKeyframeEasing}
      onEditingMaskChange={setEditingMask}
      requestedSection={requestedInspectorSection}
      requestedSectionKey={requestedInspectorKey}
      onCollapsePanel={() => setCollapsedPanels((current) => ({ ...current, right: true }))}
    />
  );

  const timelineEl = (
    <MontageTimeline
      project={project}
      clipMap={clipMap}
      displayItems={displayItems}
      displayOverlays={displayOverlays}
      displayDuration={displayDuration}
      displayCurrentTime={displayCurrentTime}
      displayAudioTracks={displayAudioTracks}
      displaySubtitles={displaySubtitles}
      selectedItemId={selectedItemId}
      selectedOverlayId={selectedOverlayId}
      timelineZoom={timelineZoom}
      trackMinWidthPx={trackMinWidthPx}
      timeRulerTicks={timeRulerTicks}
      isScrubbingRuler={isScrubbingRuler}
      draggedIdx={draggedIdx}
      dragOverIdx={dragOverIdx}
      videoTrackRef={videoTrackRef}
      overlayTrackRef={overlayTrackRef}
      subtitleTrackRef={subtitleTrackRef}
      audioTrackLaneRef={audioTrackLaneRef}
      aspectMode={project.settings.aspectRatio}
      targetFps={project.settings.targetFps}
      onZoomChange={setTimelineZoom}
      onSelectItem={(id, seekStart) => {
        setSelectedItemId(id);
        setSelectedOverlayId(null);
        if (!isDesktop) setMobileClipBarActive(true);
        if (seekStart !== undefined) {
          const clicked = project.timelineItems.find((item) => item.id === id);
          if (clicked && clicked.transitionIn !== 'cut') {
            const transitionDur = Math.min(clicked.transitionDuration || 0.5, clicked.duration * 0.45);
            handleSeek(clicked.timelineStart + Math.min(transitionDur + 0.05, clicked.duration * 0.48));
          } else {
            handleSeek(seekStart);
          }
        }
      }}
      onSelectOverlay={(id, seekStart) => {
        setSelectedOverlayId(id);
        if (!isDesktop) setMobileClipBarActive(true);
        if (seekStart !== undefined) handleSeek(seekStart);
      }}
      onSeekPointer={handleTrackPointerSeek}
      onSetScrubbing={setIsScrubbingRuler}
      onSplitAtPlayhead={handleSplitAtPlayhead}
      onTrimStartToPlayhead={() => handleTrimEdgeToPlayhead('start')}
      onTrimEndToPlayhead={() => handleTrimEdgeToPlayhead('end')}
      onDuplicateSelected={() => {
        if (selectedOverlayId) onDuplicateOverlayItem(selectedOverlayId);
        else if (selectedItemId) onDuplicateTimelineItem(selectedItemId);
      }}
      onDeleteSelected={() => {
        if (selectedOverlayId) {
          onRemoveOverlayItem(selectedOverlayId);
          setSelectedOverlayId(null);
        } else if (selectedItemId) {
          onDeleteTimelineItem(selectedItemId);
        }
      }}
      onImportClick={() => quickImportRef.current?.click()}
      onOpenSmartMontage={onOpenSmartMontage}
      onOpenTemplates={onOpenTemplates}
      onChangeAspectRatio={onChangeAspectRatio}
      onSwitchSequence={onSwitchSequence}
      onOpenNewSequence={() => setIsNewSeqOpen(true)}
      onDuplicateAsReels={onDuplicateSequenceAsReels}
      onDeleteSequence={onDeleteSequence}
      onOpenOverlaysTab={() => openPanelTab('overlays')}
      onOpenSubtitlesTab={() => openPanelTab('subtitles')}
      onOpenAudioTab={() => openPanelTab('audio')}
      onSetDraggedIdx={setDraggedIdx}
      onSetDragOverIdx={setDragOverIdx}
      onDropReorder={(from, to) => {
        onMoveTimelineItemOrder(from, to);
        toast.showSuccess(`Przeniesiono ujęcie na pozycję #${to + 1}.`);
      }}
      onBeginTrim={beginTimelineTrim}
      onPreviewTrim={previewTimelineTrim}
      onFinishTrim={finishTimelineTrim}
      onNudgeTrim={nudgeTimelineTrim}
      onBeginOverlay={beginOverlayEdit}
      onPreviewOverlay={previewOverlayEdit}
      onFinishOverlay={finishOverlayEdit}
      onNudgeOverlay={nudgeOverlay}
      onBeginSubtitle={beginSubtitleEdit}
      onPreviewSubtitle={previewSubtitleEdit}
      onFinishSubtitle={finishSubtitleEdit}
      onNudgeSubtitle={nudgeSubtitleLayer}
      onBeginAudio={beginAudioEdit}
      onPreviewAudio={previewAudioEdit}
      onFinishAudio={finishAudioEdit}
      onNudgeAudio={nudgeAudioTrack}
      onSeekTime={handleSeek}
      isTrimmingItemId={trimDragRef.current?.item.id || null}
      activeOverlayId={overlayDragRef.current?.overlay.id || overlayPreview?.overlayId || null}
      activeSubtitleId={subtitleDragRef.current?.layer.id || subtitlePreview?.layerId || null}
      bpmGrid={bpmGrid}
      beatMarkers={visibleBeatMarkers}
      showBeatMarkers={showBeatMarkers}
      onToggleShowBeatMarkers={() => setShowBeatMarkers((v) => !v)}
      beatSensitivity={beatSensitivity}
      onChangeBeatSensitivity={setBeatSensitivity}
      beatSnapEnabled={beatSnapEnabled}
      onToggleBeatSnap={() => setBeatSnapEnabled((v) => !v)}
      snapEnabled={snapEnabled}
      onToggleSnap={() => setSnapEnabled((v) => !v)}
      snapGuideTimeSec={snapGuideTimeSec}
      onUpdateItemFade={(itemId, fadeIn, fadeOut) =>
        onUpdateTimelineItem(itemId, { fadeIn, fadeOut })
      }
      onUpdateAudioFade={(trackId, fadeIn, fadeOut) =>
        onUpdateAudioTrack(trackId, { fadeIn, fadeOut })
      }
      onUpdateTransition={(itemId, transitionIn, durationSec) =>
        onUpdateTimelineItem(itemId, { transitionIn, transitionDuration: durationSec })
      }
      onMoveItemKeyframeGroup={handleMoveItemKeyframeGroup}
      onRemoveItemKeyframeGroup={handleRemoveItemKeyframeGroup}
      onMoveOverlayKeyframeGroup={handleMoveOverlayKeyframeGroup}
      onRemoveOverlayKeyframeGroup={handleRemoveOverlayKeyframeGroup}
    />
  );

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-1.5 sm:gap-2 p-1.5 sm:p-3 overflow-hidden">
      <input
        ref={quickImportRef}
        type="file"
        multiple
        accept="video/*,image/*,audio/*,.mp4,.mov,.webm,.jpg,.jpeg,.png,.webp,.mp3,.wav,.m4a"
        onChange={(e) => {
          if (e.target.files?.length) void onImportFiles(e.target.files);
          e.target.value = '';
        }}
        className="hidden"
      />

      {isDesktop ? (
        <>
          {/* DESKTOP WORKSPACE — collapsible resources and inspector panels */}
          <div className="flex flex-1 min-h-0 gap-1 overflow-hidden">
            {collapsedPanels.left ? (
              <div className="w-9 shrink-0 rounded-xl border border-white/[0.06] bg-[#121518] flex flex-col items-center py-2 gap-2">
                <button
                  type="button"
                  onClick={() => setCollapsedPanels((current) => ({ ...current, left: false }))}
                  title="Rozwiń panel Wstaw media"
                  aria-label="Rozwiń panel Wstaw media"
                  className="w-8 h-9 rounded-lg flex items-center justify-center text-[#A9B3C1] hover:text-white hover:bg-white/[0.06] cursor-pointer"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
                <span className="text-[9px] [writing-mode:vertical-rl] rotate-180 text-[#7B8696] tracking-[0.12em] uppercase">
                  Wstaw
                </span>
              </div>
            ) : (
              <>
                <div
                  style={{ width: `${panelWidths.left}px` }}
                  className="shrink-0 min-w-0 min-h-0 overflow-hidden"
                >
                  {sharedResourceBrowser}
                </div>
                <DesktopPanelSplitter
                  label="Zmień szerokość panelu zasobów"
                  onResizeDelta={(dx) =>
                    setPanelWidths((prev) => ({
                      ...prev,
                      left: Math.max(232, Math.min(440, prev.left + dx))
                    }))
                  }
                />
              </>
            )}
            <div className="flex-1 min-w-0 min-h-0 flex flex-col">
              <MontagePreviewStage
                playerBoxRef={playerBoxRef}
                videoRef={videoRef}
                aspectMode={project.settings.aspectRatio}
                letterbox={project.settings.letterbox}
                watermarkText={project.settings.watermarkText}
                vignette={project.settings.colorGrade.vignette}
                activeItem={activeItem}
                activeClip={activeClip}
                activeSourceUrl={activeSourceUrl}
                combinedFilterCss={combinedFilterCss}
                colorGrade={project.settings.colorGrade}
                activeLut={activeLut}
                lutStrength={project.settings.lut?.strength ?? 0}
                missingLocalLut={missingLocalLut}
                bypassColorGrade={bypassColorGrade}
                onToggleBypassColorGrade={() => setBypassColorGrade((v) => !v)}
                transitionVisual={transitionVisual}
                activeOverlays={activeOverlays}
                clipMap={clipMap}
                usePreviewProxy={usePreviewProxy}
                selectedOverlayId={selectedOverlayId}
                activeSubs={activeSubs}
                activeTitleCard={activeTitleCard}
                activeOutroCard={activeOutroCard}
                currentTime={currentTime}
                totalDuration={totalDuration}
                isPlaying={isPlaying}
                isFullscreen={isFullscreen}
                volume={volume}
                isMuted={isMuted}
                muteSourceAudio={hasSoloAudioTracks}
                hasClips={sortedItems.length > 0}
                trimFeedback={trimFeedback}
                onTogglePlay={() => setIsPlaying((p) => !p)}
                onStop={() => {
                  setIsPlaying(false);
                  handleSeek(0);
                }}
                onToggleFullscreen={handleToggleFullscreen}
                onToggleMute={() => setIsMuted((m) => !m)}
                onVolumeChange={(v) => {
                  setIsMuted(false);
                  setVolume(v);
                  onUpdatePreviewVolume(v);
                }}
                onImportClick={() => quickImportRef.current?.click()}
                onOpenSmartMontage={onOpenSmartMontage}
                onUpdateItemFraming={handleUpdateItemFramingWithAutoKey}
                onUpdateSubtitlePosition={handleUpdateSubtitlePosition}
                onUpdateSubtitleTransform={handleUpdateSubtitleTransform}
                onUpdateOverlayPosition={handleUpdateOverlayPosition}
                onUpdateOverlayTransform={handleUpdateOverlayTransform}
                onSelectOverlay={(id) => {
        setSelectedOverlayId(id);
        if (!isDesktop) setMobileClipBarActive(true);
      }}
                eyedropperActive={eyedropperActive}
                onSampleChromaColor={handleSampleChromaColor}
                editingMask={editingMask}
                onUpdateActiveMask={handleUpdateActiveMask}
              />
            </div>
            {!collapsedPanels.right && (
              <>
                <DesktopPanelSplitter
                  label="Zmień szerokość inspektora"
                  onResizeDelta={(dx) =>
                    setPanelWidths((prev) => ({
                      ...prev,
                      right: Math.max(244, Math.min(380, prev.right - dx))
                    }))
                  }
                />
                <div
                  style={{ width: `${panelWidths.right}px` }}
                  className="shrink-0 min-w-0 min-h-0 overflow-y-auto custom-scrollbar"
                >
                  {sharedInspector}
                </div>
              </>
            )}
            {collapsedPanels.right && (
              <div className="w-9 shrink-0 rounded-xl border border-white/[0.06] bg-[#121518] flex flex-col items-center py-2 gap-2">
                <button
                  type="button"
                  onClick={() => setCollapsedPanels((current) => ({ ...current, right: false }))}
                  title="Rozwiń inspektor klipu"
                  aria-label="Rozwiń inspektor klipu"
                  className="w-8 h-9 rounded-lg flex items-center justify-center text-[#A9B3C1] hover:text-white hover:bg-white/[0.06] cursor-pointer"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="text-[9px] [writing-mode:vertical-rl] text-[#7B8696] tracking-[0.12em] uppercase">
                  Inspektor
                </span>
              </div>
            )}
          </div>

          {/* Desktop Timeline */}
          <div>{timelineEl}</div>
        </>
      ) : (
        /* MOBILE CAPCUT LAYOUT: Fluid Live Preview + Always-Visible Timeline + Contextual Bottom Bar & Sheet */
        <div className="flex flex-1 min-h-0 flex-col gap-1.5 overflow-hidden">
          <div className="mobile-editor-preview flex-1 min-h-[clamp(140px,24dvh,220px)] flex flex-col min-w-0">
              <MontagePreviewStage
                playerBoxRef={playerBoxRef}
                videoRef={videoRef}
                aspectMode={project.settings.aspectRatio}
                letterbox={project.settings.letterbox}
                watermarkText={project.settings.watermarkText}
                vignette={project.settings.colorGrade.vignette}
                activeItem={activeItem}
                activeClip={activeClip}
                activeSourceUrl={activeSourceUrl}
                combinedFilterCss={combinedFilterCss}
                colorGrade={project.settings.colorGrade}
                activeLut={activeLut}
                lutStrength={project.settings.lut?.strength ?? 0}
                missingLocalLut={missingLocalLut}
                bypassColorGrade={bypassColorGrade}
                onToggleBypassColorGrade={() => setBypassColorGrade((v) => !v)}
                transitionVisual={transitionVisual}
                activeOverlays={activeOverlays}
                clipMap={clipMap}
                usePreviewProxy={usePreviewProxy}
                selectedOverlayId={selectedOverlayId}
                activeSubs={activeSubs}
                activeTitleCard={activeTitleCard}
                activeOutroCard={activeOutroCard}
                currentTime={currentTime}
                totalDuration={totalDuration}
                isPlaying={isPlaying}
                isFullscreen={isFullscreen}
                volume={volume}
                isMuted={isMuted}
                muteSourceAudio={hasSoloAudioTracks}
                hasClips={sortedItems.length > 0}
                trimFeedback={trimFeedback}
                onTogglePlay={() => setIsPlaying((p) => !p)}
                onStop={() => {
                  setIsPlaying(false);
                  handleSeek(0);
                }}
                onToggleFullscreen={handleToggleFullscreen}
                onToggleMute={() => setIsMuted((m) => !m)}
                onVolumeChange={(v) => {
                  setIsMuted(false);
                  setVolume(v);
                  onUpdatePreviewVolume(v);
                }}
                onImportClick={() => quickImportRef.current?.click()}
                onOpenSmartMontage={onOpenSmartMontage}
                onUpdateItemFraming={handleUpdateItemFramingWithAutoKey}
                onUpdateSubtitlePosition={handleUpdateSubtitlePosition}
                onUpdateSubtitleTransform={handleUpdateSubtitleTransform}
                onUpdateOverlayPosition={handleUpdateOverlayPosition}
                onUpdateOverlayTransform={handleUpdateOverlayTransform}
                onSelectOverlay={(id) => {
                  setSelectedOverlayId(id);
                  if (!isDesktop) setMobileClipBarActive(true);
                }}
                eyedropperActive={eyedropperActive}
                onSampleChromaColor={handleSampleChromaColor}
                editingMask={editingMask}
                onUpdateActiveMask={handleUpdateActiveMask}
              />
            </div>

          <div className="mobile-editor-timeline shrink-0 overflow-y-auto max-h-[min(46dvh,360px)] custom-scrollbar">
            {timelineEl}
          </div>

          {/* CapCut Contextual Slide-Up Tool Sheet */}
          {mobileSheet && (
            <div
              role="dialog"
              aria-modal="false"
              aria-label="Panel narzędzia"
              className="animate-sheet-up fixed inset-x-2 bottom-[calc(112px+env(safe-area-inset-bottom))] z-45 max-h-[54dvh] rounded-2xl bg-[#121518] border border-white/[0.06] flex flex-col overflow-hidden"
            >
              <div className="px-4 py-2 border-b border-white/[0.06] flex items-center justify-between shrink-0">
                <div className="flex items-center gap-2">
                  <span className="w-7 h-1 rounded-full bg-white/20" />
                  <span className="text-xs font-semibold text-white">
                    {mobileSheet === 'inspector' && (selectedOverlay ? 'Ustawienia warstwy V2' : 'Ustawienia klipu')}
                    {mobileSheet === 'media' && 'Media projektu'}
                    {mobileSheet === 'overlays' && 'Warstwa V2 i plansze'}
                    {mobileSheet === 'subtitles' && 'Napisy i AI'}
                    {mobileSheet === 'audio' && 'Dźwięk i muzyka'}
                    {mobileSheet === 'color' && 'Kolor i filtry'}
                    {mobileSheet === 'format' && 'Format i kadrowanie'}
                    {mobileSheet === 'more' && 'Więcej narzędzi'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setMobileSheet(null)}
                  aria-label="Zamknij panel"
                  className="w-11 h-11 rounded-lg flex items-center justify-center text-[#A9B3C1] hover:text-white bg-[#1b2025] border border-white/[0.06] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar p-2.5">
                {mobileSheet === 'inspector' && sharedInspector}
                {mobileSheet === 'more' && (
                  <div className="space-y-3 p-1">
                    <div className="grid grid-cols-3 gap-2">
                      <button
                        type="button"
                        onClick={() => openMobileSheet('color')}
                        className="min-h-[68px] rounded-xl border border-white/[0.06] bg-[#0a0c0e] hover:bg-[#1b2025] flex flex-col items-center justify-center gap-1.5 text-[#B4BECC] hover:text-white cursor-pointer"
                      >
                        <Palette className="w-5 h-5 text-[var(--accent-bright)]" />
                        <span className="text-[11px] font-medium">Kolor</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => openMobileSheet('format')}
                        className="min-h-[68px] rounded-xl border border-white/[0.06] bg-[#0a0c0e] hover:bg-[#1b2025] flex flex-col items-center justify-center gap-1.5 text-[#B4BECC] hover:text-white cursor-pointer"
                      >
                        <Maximize className="w-5 h-5 text-[var(--accent-bright)]" />
                        <span className="text-[11px] font-medium">Format</span>
                      </button>
                      {onOpenTemplates && (
                        <button
                          type="button"
                          onClick={() => {
                            setMobileSheet(null);
                            onOpenTemplates();
                          }}
                          className="min-h-[68px] rounded-xl border border-white/[0.06] bg-[#0a0c0e] hover:bg-[#1b2025] flex flex-col items-center justify-center gap-1.5 text-[#B4BECC] hover:text-white cursor-pointer"
                        >
                          <Wand2 className="w-5 h-5 text-[var(--accent-bright)]" />
                          <span className="text-[11px] font-medium">Szablony</span>
                        </button>
                      )}
                    </div>

                    {!selectedOverlay && selectedItem && (
                      <div className="space-y-2 border-t border-white/[0.06] pt-3">
                        <p className="px-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-[#7B8696]">
                          Zaznaczony klip
                        </p>
                        <div className="grid grid-cols-2 gap-2">
                          <button
                            type="button"
                            onClick={() => openMobileInspectorSection('comp')}
                            className="min-h-[44px] rounded-xl border border-white/[0.06] bg-[#0a0c0e] hover:bg-[#1b2025] flex items-center justify-center gap-2 text-xs font-medium text-[#D4DCE7] cursor-pointer"
                          >
                            <Blend className="w-4 h-4 text-[var(--accent-bright)]" />
                            Kompozycja i maska
                          </button>
                          <button
                            type="button"
                            onClick={duplicateMobileSelection}
                            className="min-h-[44px] rounded-xl border border-white/[0.06] bg-[#0a0c0e] hover:bg-[#1b2025] flex items-center justify-center gap-2 text-xs font-medium text-[#D4DCE7] cursor-pointer"
                          >
                            <Copy className="w-4 h-4 text-[var(--accent-bright)]" />
                            Duplikuj
                          </button>
                        </div>
                        <button
                          type="button"
                          onClick={deleteMobileSelection}
                          className="min-h-[42px] w-full rounded-xl border border-rose-500/20 bg-rose-500/[0.08] hover:bg-rose-500/[0.14] flex items-center justify-center gap-2 text-xs font-semibold text-rose-300 cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                          Usuń zaznaczony klip
                        </button>
                      </div>
                    )}

                    {selectedOverlay && (
                      <div className="space-y-2 border-t border-white/[0.06] pt-3">
                        <p className="px-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-[#7B8696]">
                          Zaznaczona nakładka
                        </p>
                        <div className="grid grid-cols-2 gap-2">
                          <button
                            type="button"
                            onClick={duplicateMobileSelection}
                            className="min-h-[44px] rounded-xl border border-white/[0.06] bg-[#0a0c0e] hover:bg-[#1b2025] flex items-center justify-center gap-2 text-xs font-medium text-[#D4DCE7] cursor-pointer"
                          >
                            <Copy className="w-4 h-4 text-[var(--accent-bright)]" />
                            Duplikuj
                          </button>
                          <button
                            type="button"
                            onClick={deleteMobileSelection}
                            className="min-h-[44px] rounded-xl border border-rose-500/20 bg-rose-500/[0.08] hover:bg-rose-500/[0.14] flex items-center justify-center gap-2 text-xs font-semibold text-rose-300 cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                            Usuń
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
                {mobileSheet === 'format' && (
                  <div className="space-y-4 p-1.5 text-xs">
                    <div className="space-y-1.5">
                      <p className="font-semibold text-white">Proporcje kadru</p>
                      <div className="grid grid-cols-4 gap-1.5">
                        {(['16:9', '9:16', '1:1', '4:3'] as const).map((ratio) => (
                          <button
                            key={ratio}
                            type="button"
                            onClick={() => onChangeAspectRatio(ratio)}
                            className={`min-h-[44px] rounded-lg font-mono tabular-nums font-semibold cursor-pointer ${
                              project.settings.aspectRatio === ratio
                                ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                                : 'bg-[#0a0c0e] text-[#A9B3C1] border border-white/[0.06]'
                            }`}
                          >
                            {ratio}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="space-y-1.5">
                      <p className="font-semibold text-white">Kadrowanie domyślne</p>
                      <div className="grid grid-cols-3 gap-1.5">
                        {(
                          [
                            { id: 'fit', label: 'Dopasuj' },
                            { id: 'fill', label: 'Wypełnij' },
                            { id: 'blur', label: 'Rozmycie' }
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => {
                              onUpdateSettings({ fitMode: opt.id });
                              if (selectedItem) onUpdateTimelineItem(selectedItem.id, { fitMode: opt.id });
                            }}
                            className={`min-h-[44px] rounded-lg font-medium cursor-pointer ${
                              (selectedItem?.fitMode || project.settings.fitMode) === opt.id
                                ? 'bg-[var(--accent)] text-[var(--accent-ink)] font-bold'
                                : 'bg-[#0a0c0e] text-[#A9B3C1] border border-white/[0.06]'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="space-y-1.5">
                      <p className="font-semibold text-white">Pasy kinowe (Letterbox)</p>
                      <div className="grid grid-cols-3 gap-1.5">
                        {(
                          [
                            { id: 'none', label: 'Brak' },
                            { id: '1.85:1', label: '1.85:1' },
                            { id: '2.39:1', label: '2.39:1' }
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => onUpdateSettings({ letterbox: opt.id })}
                            className={`min-h-[44px] rounded-lg font-mono tabular-nums font-medium cursor-pointer ${
                              project.settings.letterbox === opt.id
                                ? 'bg-[var(--accent)] text-[var(--accent-ink)] font-bold'
                                : 'bg-[#0a0c0e] text-[#A9B3C1] border border-white/[0.06]'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                    {onOpenTemplates && (
                      <div className="pt-2 border-t border-white/[0.06]">
                        <button
                          type="button"
                          onClick={() => {
                            setMobileSheet(null);
                            onOpenTemplates();
                          }}
                          className="w-full min-h-[44px] px-3 rounded-lg bg-[#1b2025] hover:bg-[#232930] border border-white/[0.06] text-[#F5F7FA] text-xs font-semibold cursor-pointer"
                        >
                          Szablony formatów i FPS (YouTube / Reels / TikTok)
                        </button>
                      </div>
                    )}
                  </div>
                )}
                {(mobileSheet === 'media' ||
                  mobileSheet === 'overlays' ||
                  mobileSheet === 'subtitles' ||
                  mobileSheet === 'audio' ||
                  mobileSheet === 'color') &&
                  sharedResourceBrowser}
              </div>
            </div>
          )}

          {/* CapCut-Style Fixed Bottom Contextual Toolbar */}
          <MobileCapCutBar
            selectionKind={
              mobileClipBarActive
                ? selectedOverlay
                  ? 'overlay'
                  : selectedItem
                    ? 'clip'
                    : null
                : null
            }
            activeSheet={mobileSheet}
            activeInspectorSection={requestedInspectorSection || 'basic'}
            onDeselectClip={() => {
              setMobileClipBarActive(false);
              setMobileSheet(null);
              setSelectedOverlayId(null);
            }}
            onOpenSmartMontage={() => {
              setMobileSheet(null);
              onOpenSmartMontage?.();
            }}
            onOpenSheet={openMobileSheet}
            onOpenInspectorSection={openMobileInspectorSection}
            onSplitAtPlayhead={handleSplitAtPlayhead}
          />
        </div>
      )}

      {/* New Sequence Modal */}
      {isNewSeqOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Nowa sekwencja"
          className="fixed inset-0 z-[80] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setIsNewSeqOpen(false)}
        >
          <div
            className="w-full max-w-sm bg-[#121518] border border-white/[0.06] rounded-2xl p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-white">Nowa sekwencja</h2>
              <button
                type="button"
                onClick={() => setIsNewSeqOpen(false)}
                className="w-11 h-11 lg:w-8 lg:h-8 flex items-center justify-center rounded-lg text-[#A9B3C1] hover:text-white cursor-pointer"
                aria-label="Zamknij"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3 text-xs">
              <input
                type="text"
                value={newSeqName}
                onChange={(e) => setNewSeqName(e.target.value)}
                placeholder="np. Wersja skrócona"
                className="w-full min-h-[44px] px-3 rounded-lg bg-[#0a0c0e] border border-white/[0.06] text-white focus:border-[var(--accent-bright)] focus:ring-2 focus:ring-[var(--accent-soft)] focus:outline-none"
              />
              <select
                value={newSeqAspect}
                onChange={(e) => setNewSeqAspect(e.target.value as AspectRatioMode)}
                className="w-full min-h-[44px] px-3 rounded-lg bg-[#0a0c0e] border border-white/[0.06] text-white focus:border-[var(--accent-bright)] focus:ring-2 focus:ring-[var(--accent-soft)] focus:outline-none"
              >
                <option value="16:9">16:9 (Poziomo)</option>
                <option value="9:16">9:16 (Pionowo / Reels)</option>
                <option value="1:1">1:1 (Kwadrat)</option>
                <option value="4:3">4:3 (Klasyczny)</option>
              </select>
            </div>
            <button
              type="button"
              onClick={() => {
                onCreateSequence(newSeqName, newSeqAspect);
                setNewSeqName('');
                setIsNewSeqOpen(false);
                toast.showSuccess('Utworzono nową sekwencję.');
              }}
              className="w-full min-h-[44px] rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-bright)] text-[var(--accent-ink)] text-xs font-bold cursor-pointer"
            >
              Utwórz sekwencję
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
