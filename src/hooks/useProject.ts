import { useState, useCallback, useRef, useEffect } from 'react';
import type {
  AspectRatioMode,
  AudioTrackItem,
  ColorAdjustments,
  ColorGradePreset,
  MediaClip,
  OverlayItem,
  ProjectSettings,
  ProjectState,
  TextLayer,
  TimelineItem
} from '../types/project';
import {
  COLOR_GRADE_PRESETS,
  cloneSequenceForFormat,
  flushActiveSequence,
  findAudioSourceClip,
  migrateProjectToLatest,
  rehydrateMediaRefs,
  reorderTimelineItems,
  removeMediaClipsFromProject,
  resequenceTimelineItems,
  sanitizeProjectForStorage,
  splitTimelineItemAtTime,
  switchProjectSequence,
  syncMediaUsage,
  trimTimelineItemToPlayhead,
  type LiveAudioHandle,
  type LiveClipHandle
} from '../core/timelineEngine';
import { createEmptyProject, isLegacyStarterDraft } from '../core/demoProject';
import { studioStorage, urlRegistry } from '../core/storage';
import { collectProjectMediaBlobs, restoreProjectMediaFromBlobStore } from '../core/projectMediaPersistence';
import { getOrCreateSfxWavUrl, releaseAllSfxUrls } from '../core/sfxLibrary';
import { releaseAllProxyUrls, releaseProxyUrl } from '../core/proxyManager';
import { clearWaveformCache } from '../core/waveformCache';
import { terminateWhisperWorker } from '../core/whisperClient';

export function useProject() {
  const [project, setProject] = useState<ProjectState>(() => createEmptyProject());
  const [saveStatus, setSaveStatus] = useState<'saved' | 'saving' | 'unsaved' | 'error'>('saved');
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [isHydrated, setIsHydrated] = useState(false);

  const liveMediaRef = useRef<Map<string, LiveClipHandle>>(new Map());
  const liveAudioRef = useRef<Map<string, LiveAudioHandle>>(new Map());
  const historyRef = useRef<ProjectState[]>([sanitizeProjectForStorage(project)]);
  const pointerRef = useRef<number>(0);
  const [historyMeta, setHistoryMeta] = useState({ canUndo: false, canRedo: false });

  const cacheLiveRefs = useCallback((state: ProjectState) => {
    for (const clip of state.mediaLibrary) {
      const prev = liveMediaRef.current.get(clip.id) || {};
      const next: LiveClipHandle = {
        file: clip.file || prev.file,
        objectUrl:
          clip.objectUrl && urlRegistry.isAlive(clip.objectUrl) ? clip.objectUrl : prev.objectUrl,
        thumbnailUrl: clip.thumbnailUrl || prev.thumbnailUrl
      };
      if (!next.objectUrl && next.file) {
        try {
          next.objectUrl = urlRegistry.create(next.file);
        } catch {}
      }
      liveMediaRef.current.set(clip.id, next);
    }

    const allAudioTracks = Array.from(
      new Map(
        [...state.audioTracks, ...state.sequences.flatMap((sequence) => sequence.audioTracks)]
          .map((track) => [track.id, track])
      ).values()
    );

    for (const track of allAudioTracks) {
      const prev = liveAudioRef.current.get(track.id) || {};
      const next: LiveAudioHandle = {
        file: track.file || prev.file,
        objectUrl:
          track.objectUrl && urlRegistry.isAlive(track.objectUrl)
            ? track.objectUrl
            : track.sfxId
              ? getOrCreateSfxWavUrl(track.sfxId)
              : prev.objectUrl
      };
      if (!next.objectUrl && next.file) {
        try {
          next.objectUrl = urlRegistry.create(next.file);
        } catch {}
      }
      liveAudioRef.current.set(track.id, next);
    }
  }, []);

  // Keep deleted assets alive while any undo/redo snapshot can still restore them.
  const pruneHistoryAssets = useCallback((snapshots: ProjectState[]) => {
    const retainedClipIds = new Set<string>();
    const retainedAudioTrackIds = new Set<string>();

    snapshots.forEach((snapshot) => {
      snapshot.mediaLibrary.forEach((clip) => retainedClipIds.add(clip.id));
      snapshot.audioTracks.forEach((track) => retainedAudioTrackIds.add(track.id));
      snapshot.sequences.forEach((sequence) =>
        sequence.audioTracks.forEach((track) => retainedAudioTrackIds.add(track.id))
      );
    });

    const retainedUrls = new Set<string>();
    retainedClipIds.forEach((id) => {
      const url = liveMediaRef.current.get(id)?.objectUrl;
      if (url) retainedUrls.add(url);
    });
    retainedAudioTrackIds.forEach((id) => {
      const url = liveAudioRef.current.get(id)?.objectUrl;
      if (url) retainedUrls.add(url);
    });

    const candidateBlobIds: string[] = [];
    liveMediaRef.current.forEach((handle, id) => {
      if (retainedClipIds.has(id)) return;
      if (handle.objectUrl && !retainedUrls.has(handle.objectUrl)) {
        urlRegistry.release(handle.objectUrl);
      }
      releaseProxyUrl(id);
      liveMediaRef.current.delete(id);
      candidateBlobIds.push(id);
    });

    liveAudioRef.current.forEach((handle, id) => {
      if (retainedAudioTrackIds.has(id)) return;
      if (handle.objectUrl && !retainedUrls.has(handle.objectUrl)) {
        urlRegistry.release(handle.objectUrl);
      }
      liveAudioRef.current.delete(id);
      candidateBlobIds.push(id);
    });

    // A second saved project may share these source IDs. Delete only when no
    // persisted project manifest still references the blob.
    void studioStorage.deleteMediaBlobsIfUnreferenced(candidateBlobIds).catch(() => undefined);
  }, []);

  const hydrateStoredMedia = useCallback(
    (source: ProjectState): Promise<ProjectState> =>
      restoreProjectMediaFromBlobStore(source, {
        loadBlob: (id) => studioStorage.getMediaBlob(id),
        createObjectUrl: (file) => urlRegistry.create(file),
        isObjectUrlAlive: (url) => urlRegistry.isAlive(url),
        getSfxObjectUrl: (sfxId) => getOrCreateSfxWavUrl(sfxId)
      }),
    []
  );

  // Release transient objectURLs, proxy URLs, waveform buffers, and ML worker on real page close.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handlePageHide = (event: PageTransitionEvent) => {
      if (event.persisted) return;
      terminateWhisperWorker();
      releaseAllProxyUrls();
      releaseAllSfxUrls();
      clearWaveformCache();
      urlRegistry.releaseAll();
    };
    window.addEventListener('pagehide', handlePageHide);
    return () => window.removeEventListener('pagehide', handlePageHide);
  }, []);

  // Load saved IndexedDB draft on first mount and restore its source media.
  useEffect(() => {
    let active = true;
    studioStorage.loadProjectDraft().then(async (saved) => {
      if (!active) return;
      if (saved) {
        const migrated = migrateProjectToLatest(saved);
        if (migrated && isLegacyStarterDraft(migrated)) {
          const cleanProject = createEmptyProject();
          await studioStorage.saveProjectDraft(sanitizeProjectForStorage(cleanProject));
          if (active) {
            cacheLiveRefs(cleanProject);
            setProject(cleanProject);
            historyRef.current = [sanitizeProjectForStorage(cleanProject)];
            pointerRef.current = 0;
            setHistoryMeta({ canUndo: false, canRedo: false });
          }
        } else if (migrated) {
          const restored = await hydrateStoredMedia(migrated);
          const hydrated: ProjectState = {
            ...restored,
            mediaLibrary: syncMediaUsage(
              restored.mediaLibrary,
              restored.timelineItems,
              restored.overlayItems || []
            )
          };

          if (active) {
            cacheLiveRefs(hydrated);
            setProject(hydrated);
            historyRef.current = [sanitizeProjectForStorage(hydrated)];
            pointerRef.current = 0;
            setHistoryMeta({ canUndo: false, canRedo: false });
          }
        }
      }
      if (active) setIsHydrated(true);
    });
    return () => {
      active = false;
    };
  }, [cacheLiveRefs, hydrateStoredMedia]);

  const commitState = useCallback(
    (updater: (prev: ProjectState) => ProjectState) => {
      setProject((prev) => {
        cacheLiveRefs(prev);
        const rawNext = updater(prev);
        cacheLiveRefs(rawNext);

        const syncedLibrary = syncMediaUsage(
          rawNext.mediaLibrary,
          rawNext.timelineItems,
          rawNext.overlayItems || []
        );
        const flushedSequences = flushActiveSequence({
          ...rawNext,
          mediaLibrary: syncedLibrary
        });

        const nextState = rehydrateMediaRefs(
          {
            ...rawNext,
            mediaLibrary: syncedLibrary,
            sequences: flushedSequences,
            updatedAt: new Date().toISOString()
          },
          liveMediaRef.current,
          liveAudioRef.current
        );

        const sanitized = sanitizeProjectForStorage(nextState);
        const branch = historyRef.current.slice(0, pointerRef.current + 1);
        branch.push(sanitized);
        if (branch.length > 50) branch.shift();
        historyRef.current = branch;
        pointerRef.current = branch.length - 1;
        pruneHistoryAssets(branch);
        setHistoryMeta({
          canUndo: pointerRef.current > 0,
          canRedo: pointerRef.current < historyRef.current.length - 1
        });
        setSaveStatus('unsaved');
        return nextState;
      });
    },
    [cacheLiveRefs, pruneHistoryAssets]
  );

  const saveNow = useCallback(async (): Promise<boolean> => {
    setSaveStatus('saving');
    try {
      await studioStorage.saveProjectDraft(sanitizeProjectForStorage(project));
      setLastSavedAt(
        new Date().toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })
      );
      setSaveStatus('saved');
      return true;
    } catch {
      setSaveStatus('error');
      return false;
    }
  }, [project]);

  // Gentle debounced auto-save after changes
  useEffect(() => {
    if (!isHydrated || saveStatus !== 'unsaved') return;
    const timer = setTimeout(() => {
      saveNow();
    }, 1800);
    return () => clearTimeout(timer);
  }, [isHydrated, saveStatus, saveNow]);

  const undo = useCallback(() => {
    if (pointerRef.current <= 0) return;
    pointerRef.current -= 1;
    const snap = historyRef.current[pointerRef.current];
    const restored = rehydrateMediaRefs(snap, liveMediaRef.current, liveAudioRef.current);
    setProject(restored);
    setHistoryMeta({
      canUndo: pointerRef.current > 0,
      canRedo: pointerRef.current < historyRef.current.length - 1
    });
    setSaveStatus('unsaved');
  }, []);

  const redo = useCallback(() => {
    if (pointerRef.current >= historyRef.current.length - 1) return;
    pointerRef.current += 1;
    const snap = historyRef.current[pointerRef.current];
    const restored = rehydrateMediaRefs(snap, liveMediaRef.current, liveAudioRef.current);
    setProject(restored);
    setHistoryMeta({
      canUndo: pointerRef.current > 0,
      canRedo: pointerRef.current < historyRef.current.length - 1
    });
    setSaveStatus('unsaved');
  }, []);

  const setProjectName = useCallback(
    (name: string) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      commitState((prev) => ({ ...prev, name: trimmed }));
    },
    [commitState]
  );

  const updateSettings = useCallback(
    (updates: Partial<ProjectSettings>) => {
      commitState((prev) => ({
        ...prev,
        settings: {
          ...prev.settings,
          ...updates,
          colorGrade: updates.colorGrade
            ? { ...prev.settings.colorGrade, ...updates.colorGrade }
            : prev.settings.colorGrade
        }
      }));
    },
    [commitState]
  );

  const applyColorPreset = useCallback(
    (preset: ColorGradePreset) => {
      const def = COLOR_GRADE_PRESETS[preset];
      if (!def) return;
      commitState((prev) => ({
        ...prev,
        settings: {
          ...prev.settings,
          colorPreset: preset,
          colorGrade: { ...def.adjustments }
        }
      }));
    },
    [commitState]
  );

  const updateColorGrade = useCallback(
    (updates: Partial<ColorAdjustments>) => {
      commitState((prev) => ({
        ...prev,
        settings: {
          ...prev.settings,
          colorGrade: {
            ...prev.settings.colorGrade,
            ...updates
          }
        }
      }));
    },
    [commitState]
  );

  const addMediaAndTimeline = useCallback(
    (newClips: MediaClip[], newTimelineItems: TimelineItem[], newAudioTracks: AudioTrackItem[] = []) => {
      commitState((prev) => ({
        ...prev,
        mediaLibrary: [...prev.mediaLibrary, ...newClips],
        timelineItems: resequenceTimelineItems([...prev.timelineItems, ...newTimelineItems]),
        audioTracks: [...prev.audioTracks, ...newAudioTracks]
      }));
    },
    [commitState]
  );

  const updateMediaClip = useCallback(
    (clipId: string, updates: Partial<MediaClip>) => {
      commitState((prev) => ({
        ...prev,
        mediaLibrary: prev.mediaLibrary.map((c) => (c.id === clipId ? { ...c, ...updates } : c))
      }));
    },
    [commitState]
  );

  const removeMediaClips = useCallback(
    (clipIds: string[]) => {
      if (clipIds.length === 0) return;
      // Asset cleanup is deferred until the undo/redo history no longer references these IDs.
      commitState((prev) => removeMediaClipsFromProject(prev, clipIds));
    },
    [commitState]
  );

  const addClipsToTimeline = useCallback(
    (clips: MediaClip[]) => {
      if (clips.length === 0) return;
      commitState((prev) => {
        let cursor = prev.timelineItems.reduce(
          (max, item) => Math.max(max, item.timelineStart + item.duration),
          0
        );
        const visualAdditions: TimelineItem[] = [];
        const audioAdditions: AudioTrackItem[] = [];

        clips.forEach((clip, idx) => {
          if (clip.type === 'audio') {
            audioAdditions.push({
              id: `au_${Date.now()}_${idx}`,
              name: clip.name,
              trackType: 'music',
              objectUrl: clip.objectUrl,
              file: clip.file,
              mediaClipId: clip.id,
              duration: clip.duration,
              timelineStart: 0,
              volume: 0.8,
              fadeIn: 1.0,
              fadeOut: 1.5,
              muted: false
            });
          } else {
            const dur = Math.max(0.5, clip.duration);
            visualAdditions.push({
              id: `ti_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
              clipId: clip.id,
              trackId: 'v1',
              sourceStart: 0,
              sourceEnd: dur,
              timelineStart: cursor,
              duration: dur,
              speed: 1,
              volume: 1,
              muted: false,
              fitMode:
                clip.aspectRatio && clip.aspectRatio !== prev.settings.aspectRatio
                  ? 'blur'
                  : prev.settings.fitMode,
              scale: 1,
              rotation: 0,
              transitionIn: 'cut',
              transitionOut: 'cut',
              transitionDuration: 0.5
            });
            cursor += dur;
          }
        });

        return {
          ...prev,
          timelineItems: resequenceTimelineItems([...prev.timelineItems, ...visualAdditions]),
          audioTracks: [...prev.audioTracks, ...audioAdditions]
        };
      });
    },
    [commitState]
  );

  const updateTimelineItem = useCallback(
    (id: string, updates: Partial<TimelineItem>) => {
      commitState((prev) => {
        const mapped = prev.timelineItems.map((it) => (it.id === id ? { ...it, ...updates } : it));
        const needsRipple =
          updates.duration !== undefined ||
          updates.sourceStart !== undefined ||
          updates.sourceEnd !== undefined ||
          updates.speed !== undefined;
        return {
          ...prev,
          timelineItems: needsRipple ? resequenceTimelineItems(mapped) : mapped
        };
      });
    },
    [commitState]
  );

  const replaceTimelineItems = useCallback(
    (items: TimelineItem[]) => {
      commitState((prev) => ({
        ...prev,
        timelineItems: resequenceTimelineItems(items)
      }));
    },
    [commitState]
  );

  const deleteTimelineItem = useCallback(
    (id: string) => {
      commitState((prev) => ({
        ...prev,
        timelineItems: resequenceTimelineItems(prev.timelineItems.filter((i) => i.id !== id))
      }));
    },
    [commitState]
  );

  const duplicateTimelineItem = useCallback(
    (id: string) => {
      commitState((prev) => {
        const sorted = resequenceTimelineItems(prev.timelineItems);
        const idx = sorted.findIndex((i) => i.id === id);
        if (idx === -1) return prev;
        const copy: TimelineItem = {
          ...sorted[idx],
          id: `ti_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          titleCard: undefined,
          outroCard: undefined
        };
        sorted.splice(idx + 1, 0, copy);
        return {
          ...prev,
          timelineItems: resequenceTimelineItems(sorted, true)
        };
      });
    },
    [commitState]
  );

  const moveTimelineItemOrder = useCallback(
    (fromIndex: number, toIndex: number) => {
      commitState((prev) => ({
        ...prev,
        timelineItems: reorderTimelineItems(prev.timelineItems, fromIndex, toIndex)
      }));
    },
    [commitState]
  );

  const splitTimelineItem = useCallback(
    (id: string, timelineTimeSec: number): boolean => {
      // Calculate the result synchronously so the UI gets a reliable success value.
      // React may defer the updater passed to setProject, so mutating a local flag
      // from inside that updater is not a safe way to report whether the split worked.
      const preview = splitTimelineItemAtTime(project.timelineItems, id, timelineTimeSec);
      if (!preview.didSplit) return false;

      commitState((prev) => {
        const result = splitTimelineItemAtTime(prev.timelineItems, id, timelineTimeSec);
        return result.didSplit
          ? { ...prev, timelineItems: result.items }
          : prev;
      });
      return true;
    },
    [commitState, project.timelineItems]
  );

  const addAudioTrack = useCallback(
    (track: AudioTrackItem) => {
      commitState((prev) => ({
        ...prev,
        audioTracks: [...prev.audioTracks, track]
      }));
    },
    [commitState]
  );

  const updateAudioTrack = useCallback(
    (id: string, updates: Partial<AudioTrackItem>) => {
      commitState((prev) => ({
        ...prev,
        audioTracks: prev.audioTracks.map((t) => (t.id === id ? { ...t, ...updates } : t))
      }));
    },
    [commitState]
  );

  const removeAudioTrack = useCallback(
    (id: string) => {
      // Preserve source handles until this deletion has aged out of undo/redo history.
      commitState((prev) => ({
        ...prev,
        audioTracks: prev.audioTracks.filter((track) => track.id !== id)
      }));
    },
    [commitState]
  );

  const setTextLayers = useCallback(
    (layers: TextLayer[]) => {
      commitState((prev) => ({
        ...prev,
        textLayers: layers
      }));
    },
    [commitState]
  );

  const addOverlayItem = useCallback(
    (item: OverlayItem) => {
      commitState((prev) => ({
        ...prev,
        overlayItems: [...(prev.overlayItems || []), item]
      }));
    },
    [commitState]
  );

  const updateOverlayItem = useCallback(
    (id: string, updates: Partial<OverlayItem>) => {
      commitState((prev) => ({
        ...prev,
        overlayItems: (prev.overlayItems || []).map((ov) =>
          ov.id === id ? { ...ov, ...updates } : ov
        )
      }));
    },
    [commitState]
  );

  const removeOverlayItem = useCallback(
    (id: string) => {
      commitState((prev) => ({
        ...prev,
        overlayItems: (prev.overlayItems || []).filter((ov) => ov.id !== id)
      }));
    },
    [commitState]
  );

  const duplicateOverlayItem = useCallback(
    (id: string) => {
      commitState((prev) => {
        const list = prev.overlayItems || [];
        const src = list.find((ov) => ov.id === id);
        if (!src) return prev;
        const copy: OverlayItem = {
          ...src,
          id: `ov_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          timelineStart: Number((src.timelineStart + 0.5).toFixed(2)),
          x: Math.min(0.88, Number((src.x + 0.04).toFixed(3))),
          y: Math.min(0.88, Number((src.y + 0.04).toFixed(3)))
        };
        return {
          ...prev,
          overlayItems: [...list, copy]
        };
      });
    },
    [commitState]
  );

  const createSequence = useCallback(
    (name: string, aspectRatio: AspectRatioMode) => {
      commitState((prev) => {
        const flushed = flushActiveSequence(prev);
        const seqId = `seq_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
        const now = new Date().toISOString();
        const newSeq = {
          id: seqId,
          name: name.trim() || `Sekwencja ${flushed.length + 1}`,
          aspectRatio,
          targetResolution: aspectRatio === '9:16' ? ('vertical_1080p' as const) : ('1080p' as const),
          targetFps: aspectRatio === '9:16' ? (60 as const) : (30 as const),
          timelineItems: [],
          overlayItems: [],
          audioTracks: [],
          textLayers: [],
          createdAt: now,
          updatedAt: now
        };
        return {
          ...prev,
          sequences: [...flushed, newSeq],
          activeSequenceId: seqId,
          timelineItems: [],
          overlayItems: [],
          audioTracks: [],
          textLayers: [],
          settings: {
            ...prev.settings,
            aspectRatio,
            targetResolution: newSeq.targetResolution,
            targetFps: newSeq.targetFps
          }
        };
      });
    },
    [commitState]
  );

  const switchSequence = useCallback(
    (sequenceId: string) => {
      commitState((prev) => switchProjectSequence(prev, sequenceId));
    },
    [commitState]
  );

  const duplicateSequenceAsReels = useCallback(() => {
    commitState((prev) => {
      const flushed = flushActiveSequence(prev);
      const current = flushed.find((s) => s.id === prev.activeSequenceId) || flushed[0];
      if (!current) return prev;
      const newSeq = cloneSequenceForFormat(current, 'Reels / TikTok 9:16', '9:16');
      return {
        ...prev,
        sequences: [...flushed, newSeq],
        activeSequenceId: newSeq.id,
        timelineItems: newSeq.timelineItems,
        overlayItems: newSeq.overlayItems || [],
        audioTracks: newSeq.audioTracks,
        textLayers: newSeq.textLayers,
        settings: {
          ...prev.settings,
          aspectRatio: '9:16',
          targetResolution: 'vertical_1080p',
          targetFps: 60,
          fitMode: 'fill'
        }
      };
    });
  }, [commitState]);

  const renameSequence = useCallback(
    (sequenceId: string, newName: string) => {
      const trimmed = newName.trim();
      if (!trimmed) return;
      commitState((prev) => ({
        ...prev,
        sequences: prev.sequences.map((seq) =>
          seq.id === sequenceId ? { ...seq, name: trimmed, updatedAt: new Date().toISOString() } : seq
        )
      }));
    },
    [commitState]
  );

  const deleteSequence = useCallback(
    (sequenceId: string): boolean => {
      if (project.sequences.length <= 1) return false;
      commitState((prev) => {
        if (prev.sequences.length <= 1) return prev;
        const flushed = flushActiveSequence(prev);
        const remaining = flushed.filter((seq) => seq.id !== sequenceId);
        if (remaining.length === 0) return prev;
        const nextActive =
          prev.activeSequenceId === sequenceId
            ? remaining[0]
            : remaining.find((s) => s.id === prev.activeSequenceId) || remaining[0];
        return {
          ...prev,
          sequences: remaining,
          activeSequenceId: nextActive.id,
          timelineItems: nextActive.timelineItems,
          overlayItems: nextActive.overlayItems || [],
          audioTracks: nextActive.audioTracks,
          textLayers: nextActive.textLayers,
          settings: {
            ...prev.settings,
            aspectRatio: nextActive.aspectRatio,
            targetResolution: nextActive.targetResolution,
            targetFps: nextActive.targetFps
          }
        };
      });
      return true;
    },
    [commitState, project.sequences.length]
  );

  const trimItemToPlayhead = useCallback(
    (id: string, playheadSec: number, edge: 'start' | 'end'): boolean => {
      const check = trimTimelineItemToPlayhead(project.timelineItems, id, playheadSec, edge);
      if (!check.didTrim) return false;
      commitState((prev) => {
        const res = trimTimelineItemToPlayhead(prev.timelineItems, id, playheadSec, edge);
        return res.didTrim ? { ...prev, timelineItems: res.items } : prev;
      });
      return true;
    },
    [commitState, project.timelineItems]
  );

  const replaceEntireProject = useCallback(
    async (next: ProjectState, options?: { allowMissingMedia?: boolean }): Promise<void> => {
      const migrated = migrateProjectToLatest(next);
      if (!migrated) {
        throw new Error('Nie udało się odczytać struktury projektu.');
      }

      setSaveStatus('saving');
      let hydrated = migrated;
      try {
        hydrated = await hydrateStoredMedia(migrated);
        if (options?.allowMissingMedia) {
          await studioStorage.saveProjectDraft(sanitizeProjectForStorage(hydrated));
        } else {
          const mediaEntries = await collectProjectMediaBlobs(hydrated);
          await studioStorage.saveProjectWithMedia(
            sanitizeProjectForStorage(hydrated),
            mediaEntries
          );
        }

        cacheLiveRefs(hydrated);
        setProject(hydrated);
        historyRef.current = [sanitizeProjectForStorage(hydrated)];
        pointerRef.current = 0;
        pruneHistoryAssets(historyRef.current);
        setHistoryMeta({ canUndo: false, canRedo: false });
        setLastSavedAt(
          new Date().toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })
        );
        setSaveStatus('saved');
      } catch (reason) {
        // A failed cloud/JSON restore must not leave newly-created Blob URLs alive.
        const currentUrls = new Set<string>();
        const collectCurrentUrl = (url?: string) => {
          if (url?.startsWith('blob:')) currentUrls.add(url);
        };
        project.mediaLibrary.forEach((clip) => collectCurrentUrl(clip.objectUrl));
        project.audioTracks.forEach((track) => collectCurrentUrl(track.objectUrl));
        project.sequences.forEach((sequence) =>
          sequence.audioTracks.forEach((track) => collectCurrentUrl(track.objectUrl))
        );

        const importedUrls = new Set<string>();
        const collectImportedUrl = (url?: string) => {
          if (url?.startsWith('blob:')) importedUrls.add(url);
        };
        hydrated.mediaLibrary.forEach((clip) => collectImportedUrl(clip.objectUrl));
        hydrated.audioTracks.forEach((track) => collectImportedUrl(track.objectUrl));
        hydrated.sequences.forEach((sequence) =>
          sequence.audioTracks.forEach((track) => collectImportedUrl(track.objectUrl))
        );

        importedUrls.forEach((url) => {
          if (!currentUrls.has(url)) urlRegistry.release(url);
        });
        setSaveStatus('error');
        throw reason instanceof Error
          ? reason
          : new Error('Nie udało się zapisać projektu i materiałów do pamięci lokalnej.');
      }
    },
    [cacheLiveRefs, pruneHistoryAssets, project, hydrateStoredMedia]
  );

  const resetProject = useCallback(
    async (mode: 'empty' | 'demo') => {
      terminateWhisperWorker();
      releaseAllProxyUrls();
      releaseAllSfxUrls();
      clearWaveformCache();
      urlRegistry.releaseAll();
      liveMediaRef.current.clear();
      liveAudioRef.current.clear();
      await studioStorage.deleteProjectDraft();

      const fresh = createEmptyProject();
      setProject(fresh);
      historyRef.current = [sanitizeProjectForStorage(fresh)];
      pointerRef.current = 0;
      setHistoryMeta({ canUndo: false, canRedo: false });
      setSaveStatus('saved');
      await studioStorage.saveProjectDraft(sanitizeProjectForStorage(fresh));
    },
    []
  );

  const linkDriveBackupMetadata = useCallback(
    (driveFolderId: string, clipDriveFileIds: Record<string, string>) => {
      commitState((prev) => ({
        ...prev,
        driveFolderId,
        mediaLibrary: prev.mediaLibrary.map((clip) =>
          clipDriveFileIds[clip.id] ? { ...clip, driveFileId: clipDriveFileIds[clip.id] } : clip
        )
      }));
    },
    [commitState]
  );

  const applyRecoveredMediaProject = useCallback(
    async (recovered: ProjectState): Promise<void> => {
      cacheLiveRefs(recovered);
      setProject(recovered);
      const sanitized = sanitizeProjectForStorage(recovered);
      historyRef.current = [sanitized];
      pointerRef.current = 0;
      pruneHistoryAssets(historyRef.current);
      setHistoryMeta({ canUndo: false, canRedo: false });
      try {
        await studioStorage.saveProjectDraft(sanitized);
        setLastSavedAt(
          new Date().toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })
        );
        setSaveStatus('saved');
      } catch {
        setSaveStatus('unsaved');
      }
    },
    [cacheLiveRefs, pruneHistoryAssets]
  );

  const reattachLocalFilesByName = useCallback(
    async (files: FileList | File[]): Promise<number> => {
      const list = Array.from(files);
      if (list.length === 0) return 0;

      const byName = new Map<string, File>();
      list.forEach((file) => byName.set(file.name.toLowerCase(), file));

      let matchedCount = 0;
      const updatedClips = await Promise.all(
        project.mediaLibrary.map(async (clip) => {
          if (clip.objectUrl || clip.isSample) return clip;
          const file = byName.get(clip.name.toLowerCase());
          if (!file) return clip;
          await studioStorage.saveMediaBlob(clip.id, file);
          const objectUrl = urlRegistry.create(file);
          matchedCount += 1;
          return {
            ...clip,
            file,
            objectUrl,
            thumbnailUrl: clip.thumbnailUrl || (clip.type === 'image' ? objectUrl : '')
          };
        })
      );

      const hydrateAudio = async (track: AudioTrackItem): Promise<AudioTrackItem> => {
        if (track.objectUrl) return track;
        const linked = findAudioSourceClip(track, updatedClips);
        if (linked?.objectUrl) {
          return { ...track, mediaClipId: linked.id, file: linked.file, objectUrl: linked.objectUrl };
        }
        const file = byName.get(track.name.toLowerCase());
        if (!file) return track;
        await studioStorage.saveMediaBlob(track.id, file);
        const objectUrl = urlRegistry.create(file);
        matchedCount += 1;
        return { ...track, file, objectUrl };
      };

      const updatedAudio = await Promise.all(project.audioTracks.map(hydrateAudio));
      const updatedSequences = await Promise.all(
        project.sequences.map(async (seq) => ({
          ...seq,
          audioTracks: await Promise.all(seq.audioTracks.map(hydrateAudio))
        }))
      );

      if (matchedCount > 0) {
        await applyRecoveredMediaProject({
          ...project,
          mediaLibrary: updatedClips,
          audioTracks: updatedAudio,
          sequences: updatedSequences
        });
      }

      return matchedCount;
    },
    [project, applyRecoveredMediaProject]
  );

  return {
    project,
    saveStatus,
    lastSavedAt,
    canUndo: historyMeta.canUndo,
    canRedo: historyMeta.canRedo,
    saveNow,
    undo,
    redo,
    setProjectName,
    updateSettings,
    applyColorPreset,
    updateColorGrade,
    addMediaAndTimeline,
    updateMediaClip,
    removeMediaClips,
    addClipsToTimeline,
    updateTimelineItem,
    replaceTimelineItems,
    deleteTimelineItem,
    duplicateTimelineItem,
    moveTimelineItemOrder,
    splitTimelineItem,
    trimItemToPlayhead,
    addAudioTrack,
    updateAudioTrack,
    removeAudioTrack,
    setTextLayers,
    addOverlayItem,
    updateOverlayItem,
    removeOverlayItem,
    duplicateOverlayItem,
    createSequence,
    switchSequence,
    duplicateSequenceAsReels,
    renameSequence,
    deleteSequence,
    replaceEntireProject,
    resetProject,
    commitState,
    linkDriveBackupMetadata,
    applyRecoveredMediaProject,
    reattachLocalFilesByName
  };
}
