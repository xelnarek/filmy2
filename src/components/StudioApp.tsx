import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { Cloud, FolderSearch, Loader2 } from 'lucide-react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { StudioLayout, type StudioTab } from './layout/StudioLayout';
import { MediaManager } from './media/MediaManager';
import { MontageView } from './montage/MontageView';
import { ExportView } from './export/ExportView';
import { SettingsView } from './settings/SettingsView';
import { TemplatesModal, KeyboardShortcutsModal } from './modals/StudioModals';
import { GoogleDriveModal } from './modals/GoogleDriveModal';
import { SmartMontageModal } from './modals/SmartMontageModal';
import { SaveDestinationModal } from './modals/SaveDestinationModal';
import { useStudioToast } from './common/ToastContext';
import { useProject } from '../hooks/useProject';
import { probeAudioDuration, probeImageMetadata, probeVideoMetadata } from '../core/mediaProber';
import {
  filterDuplicateImportFiles,
  getMediaClipImportIdentity,
  getMediaImportIdentity,
  getMediaImportMimeType
} from '../core/mediaImport';
import {
  studioStorage,
  urlRegistry,
  type LocalProjectRecord,
  type SaveDestination
} from '../core/storage';
import { createEmptyProject } from '../core/demoProject';
import { isPreviewProxyEnabled, syncProjectProxies } from '../core/proxyManager';
import {
  COLOR_GRADE_PRESETS,
  findMissingProjectAssets,
  resequenceTimelineItems,
  sanitizeProjectForStorage,
  slugifyFileName,
  syncMediaUsage
} from '../core/timelineEngine';
import {
  DriveApiError,
  restoreMissingMediaFromGoogleDrive
} from '../core/googleDrive';
import {
  googleSignIn,
  initAuth,
  invalidateAccessToken
} from '../core/googleDriveAuth';
import { auth } from '../lib/firebase';
import {
  deleteCloudProject,
  loadCloudProject,
  signInCloudUser,
  signOutCloudUser,
  syncProjectToCloud
} from '../lib/cloudSync';
import type {
  AudioTrackItem,
  ExportHistoryItem,
  MediaClip,
  OverlayItem,
  ProjectState,
  ProjectTemplate,
  TextLayer,
  TimelineItem
} from '../types/project';

type CloudSyncStatus = 'off' | 'syncing' | 'synced' | 'error';

export function StudioApp() {
  const toast = useStudioToast();
  const {
    project,
    saveStatus,
    lastSavedAt,
    canUndo,
    canRedo,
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
    deleteSequence,
    replaceEntireProject,
    resetProject,
    linkDriveBackupMetadata,
    applyRecoveredMediaProject,
    reattachLocalFilesByName,
    commitState
  } = useProject();

  const [activeTab, setActiveTab] = useState<StudioTab>('montage');
  const [isImporting, setIsImporting] = useState(false);
  const [exportHistory, setExportHistory] = useState<ExportHistoryItem[]>([]);

  const [isTemplatesOpen, setIsTemplatesOpen] = useState(false);
  const [isShortcutsOpen, setIsShortcutsOpen] = useState(false);
  const [isGoogleDriveOpen, setIsGoogleDriveOpen] = useState(false);
  const [isSmartMontageOpen, setIsSmartMontageOpen] = useState(false);
  const [isSaveDestOpen, setIsSaveDestOpen] = useState(false);
  const [localProjects, setLocalProjects] = useState<LocalProjectRecord[]>([]);
  const [saveDestination, setSaveDestination] = useState<SaveDestination>('local');

  const [cloudUser, setCloudUser] = useState<User | null>(null);
  const [cloudStatus, setCloudStatus] = useState<CloudSyncStatus>('off');
  const [driveToken, setDriveToken] = useState<string | null>(null);
  const [recoveryState, setRecoveryState] = useState<{
    active: boolean;
    completed: number;
    total: number;
    currentName: string;
  } | null>(null);
  const relinkFilesInputRef = useRef<HTMLInputElement>(null);
  const cloudSyncTimerRef = useRef<number | null>(null);
  const latestProjectRef = useRef(project);
  latestProjectRef.current = project;

  const missingAssets = useMemo(() => findMissingProjectAssets(project), [project]);
  const usePreviewProxy = isPreviewProxyEnabled(project.settings);

  // Keep lightweight preview proxies synced across all tabs (export always uses originals).
  useEffect(() => {
    syncProjectProxies(project.mediaLibrary, usePreviewProxy);
  }, [project.mediaLibrary, usePreviewProxy]);

  // Track Firebase Auth state for cloud sync
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (user) => {
      setCloudUser(user);
      setCloudStatus(user ? 'synced' : 'off');
    });
    return unsub;
  }, []);

  // Track in-memory Google Drive access token across tabs for auto-recovery
  useEffect(() => {
    return initAuth(
      (_user, token) => setDriveToken(token),
      () => setDriveToken(null)
    );
  }, []);

  const refreshLocalProjects = useCallback(async () => {
    const list = await studioStorage.listLocalProjects();
    setLocalProjects(list);
    const active = list.find((item) => item.id === latestProjectRef.current.id);
    if (active) setSaveDestination(active.saveDestination);
  }, []);

  useEffect(() => {
    void refreshLocalProjects();
  }, [refreshLocalProjects, project.id]);

  // Debounced automatic cloud sync when signed in
  useEffect(() => {
    if (!cloudUser) {
      setCloudStatus('off');
      return;
    }
    if (cloudSyncTimerRef.current !== null) {
      window.clearTimeout(cloudSyncTimerRef.current);
    }
    setCloudStatus('syncing');
    cloudSyncTimerRef.current = window.setTimeout(() => {
      void syncProjectToCloud(latestProjectRef.current)
        .then(() => {
          setCloudStatus('synced');
        })
        .catch(() => {
          setCloudStatus('error');
        });
    }, 2500);

    return () => {
      if (cloudSyncTimerRef.current !== null) {
        window.clearTimeout(cloudSyncTimerRef.current);
        cloudSyncTimerRef.current = null;
      }
    };
  }, [cloudUser, project]);

  const handleForceCloudSync = useCallback(async (): Promise<boolean> => {
    if (!cloudUser) return false;
    setCloudStatus('syncing');
    try {
      await syncProjectToCloud(latestProjectRef.current);
      setCloudStatus('synced');
      toast.showSuccess('Projekt został zsynchronizowany z chmurą.');
      return true;
    } catch {
      setCloudStatus('error');
      toast.showError('Nie udało się zsynchronizować projektu z chmurą.');
      return false;
    }
  }, [cloudUser, toast]);

  const handleCloudSignIn = useCallback(async () => {
    try {
      const user = await signInCloudUser();
      setCloudUser(user);
      setCloudStatus('syncing');
      await syncProjectToCloud(latestProjectRef.current);
      setCloudStatus('synced');
      toast.showSuccess(`Połączono z chmurą jako ${user.email || 'konto Google'}.`);
    } catch (reason: any) {
      setCloudStatus(auth.currentUser ? 'error' : 'off');
      const code = reason?.code || '';
      let msg = reason instanceof Error ? reason.message : 'Nie udało się zalogować do chmury.';
      if (code === 'auth/popup-closed-by-user') {
        msg = 'Okno logowania Google zostało zamknięte.';
      } else if (code === 'auth/popup-blocked') {
        msg = 'Przeglądarka zablokowała wyskakujące okno logowania Google. Zezwól na pop-upy.';
      } else if (code === 'auth/unauthorized-domain') {
        msg = 'Domena aplikacji wymaga autoryzacji w konsoli Google Cloud / Firebase.';
      }
      toast.showError(msg);
    }
  }, [toast]);

  const handleCloudSignOut = useCallback(async () => {
    try {
      await signOutCloudUser();
      setCloudUser(null);
      setCloudStatus('off');
      toast.showInfo('Wylogowano z synchronizacji w chmurze.');
    } catch {
      toast.showError('Nie udało się wylogować z konta.');
    }
  }, [toast]);

  const handleRecoverMediaFromDrive = useCallback(
    async (targetProject: ProjectState, overrideToken?: string) => {
      const missing = findMissingProjectAssets(targetProject);
      if (missing.totalMissingCount === 0) return;

      let activeToken = overrideToken || driveToken;
      if (!activeToken) {
        try {
          const authResult = await googleSignIn();
          activeToken = authResult.accessToken;
          setDriveToken(activeToken);
        } catch (err) {
          toast.showError(
            err instanceof Error ? err.message : 'Połącz konto Google, aby pobrać pliki z Dysku.'
          );
          return;
        }
      }

      setRecoveryState({
        active: true,
        completed: 0,
        total: missing.totalMissingCount,
        currentName: missing.missingClips[0]?.name || missing.missingAudioTracks[0]?.name || ''
      });

      try {
        const res = await restoreMissingMediaFromGoogleDrive(targetProject, activeToken, {
          onProgress: (completed, total, currentName) => {
            setRecoveryState({ active: true, completed, total, currentName });
          }
        });
        await applyRecoveredMediaProject(res.project);
        const totalRestored = res.restoredClipCount + res.restoredAudioCount;
        if (totalRestored > 0 && res.stillMissingCount === 0) {
          toast.showSuccess(
            `Pobrano i zapisano lokalnie wszystkie brakujące pliki (${totalRestored}) z Dysku Google.`
          );
        } else if (totalRestored > 0) {
          toast.showWarning(
            `Pobrano ${totalRestored} plików z Dysku Google. Pozostało brakujących: ${res.stillMissingCount}.`
          );
        } else {
          toast.showWarning(
            'Nie znaleziono pasujących plików źródłowych w folderze tego projektu na Dysku Google.'
          );
        }
      } catch (err) {
        if (err instanceof DriveApiError && err.status === 401) {
          invalidateAccessToken();
          setDriveToken(null);
          toast.showError('Sesja Dysku Google wygasła. Kliknij ponownie, aby połączyć konto.');
        } else {
          toast.showError(
            err instanceof Error ? err.message : 'Nie udało się pobrać plików z Dysku Google.'
          );
        }
      } finally {
        setRecoveryState(null);
      }
    },
    [driveToken, applyRecoveredMediaProject, toast]
  );

  const handleLoadCloudProject = useCallback(
    async (projectId: string) => {
      try {
        const loaded = await loadCloudProject(projectId);
        if (!loaded) {
          toast.showError('Nie znaleziono wybranego projektu w chmurze.');
          return;
        }
        await replaceEntireProject(loaded, { allowMissingMedia: true });
        setActiveTab('montage');

        const missing = findMissingProjectAssets(loaded);
        if (missing.totalMissingCount > 0 && driveToken) {
          toast.showInfo(
            `Wczytano „${loaded.name}”. Automatyczne pobieranie ${missing.totalMissingCount} plików z Dysku Google...`
          );
          void handleRecoverMediaFromDrive(loaded, driveToken);
        } else if (missing.totalMissingCount > 0) {
          toast.showInfo(
            `Wczytano strukturę projektu „${loaded.name}”. Pobierz brakujące pliki (${missing.totalMissingCount}) z Dysku Google.`
          );
        } else {
          toast.showSuccess(`Wczytano projekt „${loaded.name}” z chmury.`);
        }
      } catch {
        toast.showError('Nie udało się wczytać projektu z chmury.');
      }
    },
    [replaceEntireProject, driveToken, handleRecoverMediaFromDrive, toast]
  );

  const handleDeleteCloudProject = useCallback(
    async (projectId: string) => {
      try {
        await deleteCloudProject(projectId);
        toast.showInfo('Usunięto projekt z listy w chmurze.');
      } catch {
        toast.showError('Nie udało się usunąć projektu z chmury.');
      }
    },
    [toast]
  );

  // Global keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void saveNow().then((saved) => {
          if (saved) {
            toast.showSuccess('Zapisano projekt w pamięci przeglądarki.');
            if (cloudUser) void handleForceCloudSync();
          } else {
            toast.showError('Nie udało się zapisać projektu. Sprawdź wolne miejsce w pamięci przeglądarki.');
          }
        });
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (canUndo) undo();
      } else if (
        ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') ||
        ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'z')
      ) {
        e.preventDefault();
        if (canRedo) redo();
      } else if (e.key === '?' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        setIsShortcutsOpen((prev) => !prev);
      } else if ((e.ctrlKey || e.metaKey) && e.key === '/') {
        e.preventDefault();
        setIsShortcutsOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [canUndo, canRedo, undo, redo, saveNow, cloudUser, handleForceCloudSync, toast]);

  // Shared multi-format importer: separates Library-only vs Timeline placement
  const importFilesInternal = useCallback(
    async (files: FileList | File[], addToTimeline: boolean) => {
      const incomingFiles = Array.from(files);
      if (incomingFiles.length === 0) return;

      const existingIdentities = project.mediaLibrary
        .filter(
          (clip) =>
            Boolean(clip.objectUrl) &&
            (!clip.objectUrl.startsWith('blob:') || urlRegistry.isAlive(clip.objectUrl))
        )
        .map((clip) => getMediaClipImportIdentity(clip))
        .filter(Boolean);
      const { uniqueFiles: list, duplicateFiles } = filterDuplicateImportFiles(
        incomingFiles.map((file) => ({
          file,
          name: file.name,
          size: file.size,
          lastModified: file.lastModified,
          mimeType: file.type
        })),
        existingIdentities
      );
      if (duplicateFiles.length > 0) {
        toast.showInfo(
          `Pominięto ${duplicateFiles.length} powtórzonych plik(ów). Oryginały są już w bibliotece lub na liście importu.`
        );
      }
      if (list.length === 0) return;

      setIsImporting(true);

      const newClips: MediaClip[] = [];
      const newTimelineItems: TimelineItem[] = [];
      const newAudioTracks: AudioTrackItem[] = [];

      let cursor = project.timelineItems.reduce(
        (max, item) => Math.max(max, item.timelineStart + item.duration),
        0
      );

      try {
        for (let i = 0; i < list.length; i++) {
          const file = list[i].file;
          let objectUrl: string | undefined;
          let savedMediaId: string | undefined;

          try {
            const isAudio =
              file.type.startsWith('audio/') || /\.(mp3|wav|m4a|ogg|aac|flac)$/i.test(file.name);
            const isImage =
              file.type.startsWith('image/') || /\.(jpe?g|png|webp|gif|bmp)$/i.test(file.name);
            const isVideo =
              file.type.startsWith('video/') || /\.(mp4|mov|m4v|webm|mkv|avi|wmv|3gp)$/i.test(file.name);

            if (!isAudio && !isImage && !isVideo) {
              throw new Error('Nieobsługiwany format. Wybierz plik wideo, zdjęcie lub plik audio.');
            }

            const id = `clip_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 5)}`;
            objectUrl = urlRegistry.create(file);
            savedMediaId = id;
            await studioStorage.saveMediaBlob(id, file);

            if (isAudio) {
              const duration = await probeAudioDuration(objectUrl);
              newClips.push({
                id,
                name: file.name,
                type: 'audio',
                mimeType: getMediaImportMimeType(file.name, file.type),
                duration,
                width: 0,
                height: 0,
                aspectRatio: '16:9',
                orientation: 'landscape',
                fps: 0,
                size: file.size,
                fileLastModified: file.lastModified,
                category: 'unassigned',
                status: addToTimeline ? 'used' : 'unused',
                usageCount: addToTimeline ? 1 : 0,
                isFavorite: false,
                tags: ['audio'],
                thumbnailUrl: '',
                objectUrl,
                hasAudio: true,
                createdAt: new Date().toISOString(),
                file
              });
              if (addToTimeline) {
                newAudioTracks.push({
                  id: `au_${id}`,
                  name: file.name,
                  trackType: 'music',
                  objectUrl,
                  file,
                  mediaClipId: id,
                  duration,
                  timelineStart: 0,
                  volume: 0.85,
                  fadeIn: 1,
                  fadeOut: 1.5,
                  muted: false
                });
              }
            } else if (isImage) {
              const meta = await probeImageMetadata(file, objectUrl);
              newClips.push({
                id,
                name: file.name,
                type: 'image',
                mimeType: getMediaImportMimeType(file.name, file.type),
                duration: meta.duration,
                width: meta.width,
                height: meta.height,
                aspectRatio: meta.aspectRatio,
                orientation: meta.orientation,
                fps: meta.fps,
                size: file.size,
                fileLastModified: file.lastModified,
                category: 'unassigned',
                status: addToTimeline ? 'used' : 'unused',
                usageCount: addToTimeline ? 1 : 0,
                isFavorite: false,
                tags: ['zdjęcie'],
                thumbnailUrl: meta.thumbnailUrl,
                objectUrl,
                hasAudio: false,
                createdAt: new Date().toISOString(),
                file
              });
              if (addToTimeline) {
                newTimelineItems.push({
                  id: `ti_${id}`,
                  clipId: id,
                  trackId: 'v1',
                  sourceStart: 0,
                  sourceEnd: meta.duration,
                  timelineStart: cursor,
                  duration: meta.duration,
                  speed: 1,
                  volume: 1,
                  muted: false,
                  fitMode: project.settings.fitMode,
                  scale: 1,
                  rotation: 0,
                  transitionIn: 'cut',
                  transitionOut: 'cut',
                  transitionDuration: 0.5
                });
                cursor += meta.duration;
              }
            } else {
              const meta = await probeVideoMetadata(file, objectUrl);
              newClips.push({
                id,
                name: file.name,
                type: 'video',
                mimeType: getMediaImportMimeType(file.name, file.type),
                duration: meta.duration,
                width: meta.width,
                height: meta.height,
                aspectRatio: meta.aspectRatio,
                orientation: meta.orientation,
                fps: meta.fps,
                size: file.size,
                fileLastModified: file.lastModified,
                category: 'unassigned',
                status: addToTimeline ? 'used' : 'unused',
                usageCount: addToTimeline ? 1 : 0,
                isFavorite: false,
                tags: ['wideo'],
                thumbnailUrl: meta.thumbnailUrl,
                objectUrl,
                hasAudio: meta.hasAudio,
                createdAt: new Date().toISOString(),
                file
              });
              if (addToTimeline) {
                newTimelineItems.push({
                  id: `ti_${id}`,
                  clipId: id,
                  trackId: 'v1',
                  sourceStart: 0,
                  sourceEnd: meta.duration,
                  timelineStart: cursor,
                  duration: meta.duration,
                  speed: 1,
                  volume: 1,
                  muted: false,
                  fitMode: project.settings.fitMode,
                  scale: 1,
                  rotation: 0,
                  transitionIn: 'cut',
                  transitionOut: 'cut',
                  transitionDuration: 0.5
                });
                cursor += meta.duration;
              }
            }
          } catch (reason) {
            if (objectUrl) urlRegistry.release(objectUrl);
            if (savedMediaId) void studioStorage.deleteMediaBlob(savedMediaId);
            toast.showError(
              reason instanceof Error
                ? `${file.name}: ${reason.message}`
                : `Nie udało się wczytać pliku „${file.name}”.`
            );
          }
        }

        if (newClips.length > 0) {
          addMediaAndTimeline(newClips, newTimelineItems, newAudioTracks);
          if (addToTimeline) {
            toast.showSuccess(`Dodano ${newClips.length} plik(i) na oś czasu.`);
            setActiveTab('montage');
          } else {
            toast.showSuccess(`Dodano ${newClips.length} plik(i) do biblioteki mediów.`);
          }
        }
      } finally {
        setIsImporting(false);
      }
    },
    [project.mediaLibrary, project.timelineItems, project.settings.fitMode, addMediaAndTimeline, toast]
  );

  const handleImportToLibrary = useCallback(
    (files: FileList | File[]) => importFilesInternal(files, false),
    [importFilesInternal]
  );

  const handleImportToTimeline = useCallback(
    (files: FileList | File[]) => importFilesInternal(files, true),
    [importFilesInternal]
  );

  const handleImportOverlayFiles = useCallback(
    async (
      files: FileList | File[],
      mode: 'pip' | 'broll',
      startTimeSec: number
    ): Promise<OverlayItem[]> => {
      const list = Array.from(files);
      if (list.length === 0) return [];
      setIsImporting(true);

      const newClips: MediaClip[] = [];
      const newOverlays: OverlayItem[] = [];
      const clipByIdentity = new Map<string, MediaClip>();
      for (const clip of project.mediaLibrary) {
        const hasUsableSource =
          Boolean(clip.objectUrl) &&
          (!clip.objectUrl.startsWith('blob:') || urlRegistry.isAlive(clip.objectUrl));
        const identity = hasUsableSource ? getMediaClipImportIdentity(clip) : '';
        if (identity) clipByIdentity.set(identity, clip);
      }
      let reusedAssetCount = 0;
      let cursor = Math.max(0, startTimeSec);

      try {
        for (let i = 0; i < list.length; i++) {
          const file = list[i];
          let objectUrl: string | undefined;
          let savedMediaId: string | undefined;
          let createdObjectUrl = false;

          try {
            const isImage =
              file.type.startsWith('image/') || /\.(jpe?g|png|webp|gif|bmp)$/i.test(file.name);
            const isVideo =
              file.type.startsWith('video/') || /\.(mp4|mov|m4v|webm|mkv|avi|wmv|3gp)$/i.test(file.name);

            if (!isImage && !isVideo) {
              throw new Error('Na warstwie V2 możesz dodać tylko wideo lub grafikę (PNG/JPG/WebP).');
            }

            const identity = getMediaImportIdentity({
              name: file.name,
              size: file.size,
              lastModified: file.lastModified,
              mimeType: file.type
            });
            const reusableClip = identity ? clipByIdentity.get(identity) : undefined;
            let clip: MediaClip;
            let meta: {
              duration: number;
              width: number;
              height: number;
              aspectRatio: MediaClip['aspectRatio'];
              orientation: MediaClip['orientation'];
              fps: number;
              hasAudio?: boolean;
              thumbnailUrl: string;
            };

            if (reusableClip) {
              // Reuse the already imported source instead of storing a second copy
              // of the same video/image when it is also used as PiP or B-roll.
              clip = reusableClip;
              objectUrl = reusableClip.objectUrl;
              meta = {
                duration: reusableClip.duration,
                width: reusableClip.width,
                height: reusableClip.height,
                aspectRatio: reusableClip.aspectRatio,
                orientation: reusableClip.orientation,
                fps: reusableClip.fps,
                hasAudio: reusableClip.hasAudio,
                thumbnailUrl: reusableClip.thumbnailUrl
              };
              reusedAssetCount++;
            } else {
              const id = `clip_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 5)}`;
              objectUrl = urlRegistry.create(file);
              createdObjectUrl = true;
              savedMediaId = id;
              await studioStorage.saveMediaBlob(id, file);

              meta = isImage
                ? await probeImageMetadata(file, objectUrl)
                : await probeVideoMetadata(file, objectUrl);

              clip = {
                id,
                name: file.name,
                type: isImage ? 'image' : 'video',
                mimeType: getMediaImportMimeType(file.name, file.type),
                duration: meta.duration,
                width: meta.width,
                height: meta.height,
                aspectRatio: meta.aspectRatio,
                orientation: meta.orientation,
                fps: meta.fps,
                size: file.size,
                fileLastModified: file.lastModified,
                category: 'broll',
                status: 'used',
                usageCount: 1,
                isFavorite: false,
                tags: [mode === 'pip' ? 'pip' : 'b-roll'],
                thumbnailUrl: meta.thumbnailUrl,
                objectUrl,
                hasAudio: !isImage && 'hasAudio' in meta ? Boolean(meta.hasAudio) : false,
                createdAt: new Date().toISOString(),
                file
              };
              newClips.push(clip);
              if (identity) clipByIdentity.set(identity, clip);
            }

            const overlayDur = Math.max(1, Math.min(meta.duration || 4, isImage ? 4 : meta.duration));
            newOverlays.push({
              id: `ov_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 5)}`,
              kind: mode,
              name: file.name,
              clipId: clip.id,
              sourceStart: 0,
              timelineStart: Number(cursor.toFixed(2)),
              duration: Number(overlayDur.toFixed(2)),
              x: mode === 'pip' ? 0.78 : 0.5,
              y: mode === 'pip' ? 0.24 : 0.5,
              widthPct: mode === 'pip' ? 0.3 : 0.78,
              opacity: 1,
              borderRadius: mode === 'pip' ? 14 : 8,
              animation: 'fade',
              volume: 0.7,
              muted: mode === 'broll' || isImage
            });
            cursor += overlayDur;
          } catch (reason) {
            if (createdObjectUrl && objectUrl && !newClips.some((clip) => clip.objectUrl === objectUrl)) {
              urlRegistry.release(objectUrl);
            }
            if (savedMediaId) void studioStorage.deleteMediaBlob(savedMediaId);
            toast.showError(
              reason instanceof Error
                ? `${file.name}: ${reason.message}`
                : `Nie udało się dodać nakładki „${file.name}”.`
            );
          }
        }

        if (newOverlays.length > 0) {
          commitState((prev) => {
            const nextMedia = [...prev.mediaLibrary, ...newClips];
            const nextOverlays = [...(prev.overlayItems || []), ...newOverlays];
            return {
              ...prev,
              mediaLibrary: syncMediaUsage(nextMedia, prev.timelineItems, nextOverlays),
              overlayItems: nextOverlays
            };
          });
          toast.showSuccess(
            `Dodano ${newOverlays.length} nakładek (${mode === 'pip' ? 'PiP' : 'B-roll'}). ${reusedAssetCount > 0 ? `Użyto ponownie ${reusedAssetCount} plik(ów) z biblioteki.` : ''}`
          );
        }

        return newOverlays;
      } finally {
        setIsImporting(false);
      }
    },
    [commitState, project.mediaLibrary, toast]
  );

  const handleApplyTemplate = useCallback(
    (tpl: ProjectTemplate) => {
      const preset = COLOR_GRADE_PRESETS[tpl.colorPreset];
      commitState((prev) => {
        const updatedItems = resequenceTimelineItems(
          prev.timelineItems.map((it, idx) => ({
            ...it,
            fitMode: tpl.aspectRatio === '9:16' ? 'fill' : 'fit',
            transitionIn: idx === 0 ? 'cut' : tpl.transition
          }))
        );
        return {
          ...prev,
          timelineItems: updatedItems,
          settings: {
            ...prev.settings,
            aspectRatio: tpl.aspectRatio,
            targetResolution: tpl.resolution,
            targetFps: tpl.fps,
            fitMode: tpl.aspectRatio === '9:16' ? 'fill' : 'fit',
            colorPreset: tpl.colorPreset,
            colorGrade: { ...preset.adjustments },
            letterbox: tpl.letterbox
          }
        };
      });
      toast.showSuccess(`Zastosowano format „${tpl.title}”.`);
      setActiveTab('montage');
    },
    [commitState, toast]
  );

  const handleChooseSaveDestination = useCallback(
    async (destination: SaveDestination, options: { name: string; saveAsCopy: boolean }) => {
      const targetName = options.name.trim() || project.name;
      let targetProject: ProjectState = { ...latestProjectRef.current, name: targetName };

      if (options.saveAsCopy) {
        const copyId = `proj_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        targetProject = {
          ...targetProject,
          id: copyId,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        };
        await replaceEntireProject(targetProject, { allowMissingMedia: true });
      } else if (targetName !== project.name) {
        setProjectName(targetName);
      }

      await studioStorage.saveProjectRecord(sanitizeProjectForStorage(targetProject), destination);
      setSaveDestination(destination);
      await refreshLocalProjects();

      if (destination === 'local') {
        const saved = await saveNow();
        if (saved) toast.showSuccess(`Zapisano „${targetName}” lokalnie (offline).`);
        else toast.showError('Nie udało się zapisać projektu w pamięci przeglądarki.');
      } else if (destination === 'firebase') {
        if (!cloudUser) {
          await handleCloudSignIn();
        } else {
          await handleForceCloudSync();
        }
      } else if (destination === 'drive') {
        setIsGoogleDriveOpen(true);
      } else if (destination === 'json') {
        const clean = sanitizeProjectForStorage(targetProject);
        const blob = new Blob([JSON.stringify(clean, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${slugifyFileName(targetName, 'projekt')}_kapi_studio.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        toast.showSuccess(`Pobrano kopię „${targetName}” (.json).`);
      }
    },
    [
      project.name,
      replaceEntireProject,
      setProjectName,
      refreshLocalProjects,
      saveNow,
      cloudUser,
      handleCloudSignIn,
      handleForceCloudSync,
      toast
    ]
  );

  const handleCreateNewProject = useCallback(async () => {
    await studioStorage.saveProjectRecord(
      sanitizeProjectForStorage(latestProjectRef.current),
      saveDestination
    );
    const fresh = createEmptyProject();
    fresh.id = `proj_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    fresh.name = 'Nowy projekt';
    await replaceEntireProject(fresh, { allowMissingMedia: true });
    await studioStorage.saveProjectRecord(sanitizeProjectForStorage(fresh), 'local');
    setSaveDestination('local');
    await refreshLocalProjects();
    setActiveTab('montage');
    toast.showSuccess('Utworzono nowy pusty projekt.');
  }, [saveDestination, replaceEntireProject, refreshLocalProjects, toast]);

  const handleOpenLocalProject = useCallback(
    async (projectId: string) => {
      await studioStorage.saveProjectRecord(
        sanitizeProjectForStorage(latestProjectRef.current),
        saveDestination
      );
      const loaded = await studioStorage.loadLocalProjectById(projectId);
      if (!loaded) {
        toast.showError('Nie znaleziono zapisanego projektu lokalnego.');
        return;
      }
      await replaceEntireProject(loaded, { allowMissingMedia: true });
      const dest = await studioStorage.getProjectSaveDestination(projectId);
      setSaveDestination(dest);
      await refreshLocalProjects();
      setActiveTab('montage');
      toast.showSuccess(`Otwarto projekt „${loaded.name}”.`);
    },
    [saveDestination, replaceEntireProject, refreshLocalProjects, toast]
  );

  const handleDeleteLocalProject = useCallback(
    async (projectId: string) => {
      await studioStorage.deleteLocalProjectById(projectId);
      await refreshLocalProjects();
      toast.showInfo('Usunięto projekt z listy lokalnej.');
    },
    [refreshLocalProjects, toast]
  );

  return (
    <>
      <StudioLayout
        activeTab={activeTab}
        onTabChange={setActiveTab}
        projectName={project.name}
        onProjectNameChange={setProjectName}
        saveStatus={saveStatus}
        lastSavedAt={lastSavedAt}
        cloudStatus={cloudStatus}
        cloudUserEmail={cloudUser?.email ?? null}
        onSaveNow={async () => {
          const saved = await saveNow();
          if (saved) toast.showSuccess('Zapisano stan projektu lokalnie.');
          else toast.showError('Nie udało się zapisać projektu. Sprawdź wolne miejsce w pamięci przeglądarki.');
          if (cloudUser) void handleForceCloudSync();
        }}
        canUndo={canUndo}
        canRedo={canRedo}
        onUndo={undo}
        onRedo={redo}
        onOpenDrive={() => setIsGoogleDriveOpen(true)}
        onOpenSaveDestination={() => setIsSaveDestOpen(true)}
        onOpenShortcuts={() => setIsShortcutsOpen(true)}
      >
        <input
          ref={relinkFilesInputRef}
          type="file"
          multiple
          accept="video/*,image/*,audio/*"
          className="hidden"
          onChange={(e) => {
            const files = e.target.files;
            if (files?.length) {
              void reattachLocalFilesByName(files).then((matched) => {
                if (matched > 0) {
                  toast.showSuccess(`Połączono lokalnie ${matched} brakujących plików.`);
                } else {
                  toast.showWarning('Wybrane pliki nie pasują nazwami do brakujących mediów.');
                }
              });
            }
            e.target.value = '';
          }}
        />

        {(missingAssets.totalMissingCount > 0 || recoveryState?.active) && (
          <div
            data-testid="missing-media-banner"
            className="shrink-0 bg-[#1b2025] border-b border-[#D6A75F]/40 px-3 sm:px-4 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
          >
            <div className="min-w-0 flex items-center gap-2.5 text-xs">
              {recoveryState?.active ? (
                <Loader2 className="w-4 h-4 text-[#F4CC86] animate-spin shrink-0" />
              ) : (
                <Cloud className="w-4 h-4 text-[#F4CC86] shrink-0" />
              )}
              <div className="min-w-0">
                <p className="font-semibold text-white truncate">
                  {recoveryState?.active
                    ? `Pobieranie plików z Dysku Google (${recoveryState.completed}/${recoveryState.total})…`
                    : `Brakuje ${missingAssets.totalMissingCount} plików źródłowych na tym urządzeniu`}
                </p>
                <p className="text-[11px] text-[#A9B3C1] truncate">
                  {recoveryState?.active
                    ? recoveryState.currentName || 'Synchronizowanie pamięci lokalnej...'
                    : 'Pobierz je automatycznie z Dysku Google lub wskaż lokalne kopie z dysku.'}
                </p>
              </div>
            </div>

            {!recoveryState?.active && (
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleRecoverMediaFromDrive(project)}
                  className="px-3 min-h-[44px] sm:min-h-[38px] rounded-lg bg-[#D6A75F] hover:bg-[#F4CC86] text-[#1D160D] text-xs font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <Cloud className="w-3.5 h-3.5" />
                  <span>Pobierz z Dysku Google ({missingAssets.totalMissingCount})</span>
                </button>
                <button
                  type="button"
                  onClick={() => relinkFilesInputRef.current?.click()}
                  className="px-3 min-h-[44px] sm:min-h-[38px] rounded-lg bg-[#121518] hover:bg-[#232930] border border-white/[0.06] text-[#F5F7FA] text-xs font-medium flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <FolderSearch className="w-3.5 h-3.5 text-[#A9B3C1]" />
                  <span>Wskaż z urządzenia</span>
                </button>
              </div>
            )}
          </div>
        )}

        {activeTab === 'montage' && (
          <MontageView
            project={project}
            isImporting={isImporting}
            onImportFiles={handleImportToTimeline}
            onUpdateTimelineItem={updateTimelineItem}
            onReplaceTimelineItems={replaceTimelineItems}
            onDeleteTimelineItem={deleteTimelineItem}
            onDuplicateTimelineItem={duplicateTimelineItem}
            onMoveTimelineItemOrder={moveTimelineItemOrder}
            onSplitTimelineItem={splitTimelineItem}
            onTrimToPlayhead={trimItemToPlayhead}
            onAddClipsToTimeline={addClipsToTimeline}
            onAddAudioTrack={addAudioTrack}
            onUpdateAudioTrack={updateAudioTrack}
            onRemoveAudioTrack={removeAudioTrack}
            onSaveTextLayers={setTextLayers}
            onAddOverlayItem={addOverlayItem}
            onUpdateOverlayItem={updateOverlayItem}
            onRemoveOverlayItem={removeOverlayItem}
            onDuplicateOverlayItem={duplicateOverlayItem}
            onImportOverlayFiles={handleImportOverlayFiles}
            onSelectColorPreset={applyColorPreset}
            onUpdateColorGrade={updateColorGrade}
            onChangeAspectRatio={(ratio) => updateSettings({ aspectRatio: ratio })}
            onCreateSequence={createSequence}
            onSwitchSequence={switchSequence}
            onDuplicateSequenceAsReels={() => {
              duplicateSequenceAsReels();
              toast.showSuccess('Utworzono niezależną kopię 9:16 dla Reels / TikTok.');
            }}
            onDeleteSequence={(sequenceId) => {
              const removed = deleteSequence(sequenceId);
              if (removed) toast.showInfo('Usunięto sekwencję.');
              return removed;
            }}
            onUpdatePreviewVolume={(previewVolume) => updateSettings({ previewVolume })}
            onUpdateSettings={updateSettings}
            onOpenSmartMontage={() => setIsSmartMontageOpen(true)}
            onOpenTemplates={() => setIsTemplatesOpen(true)}
            onOpenExport={() => setActiveTab('export')}
          />
        )}

        {activeTab === 'media' && (
          <MediaManager
            clips={project.mediaLibrary}
            isImporting={isImporting}
            onImportFiles={handleImportToLibrary}
            onAddClipsToTimeline={(selected) => {
              addClipsToTimeline(selected);
              toast.showSuccess(`Dodano ${selected.length} element(ów) na oś czasu.`);
              setActiveTab('montage');
            }}
            onAddAudioTrack={(track) => {
              addAudioTrack(track);
            }}
            onOpenEditorOverlays={() => setActiveTab('montage')}
            onOpenTemplates={() => setIsTemplatesOpen(true)}
            onUpdateClip={updateMediaClip}
            onRemoveClips={removeMediaClips}
            usePreviewProxy={isPreviewProxyEnabled(project.settings)}
          />
        )}

        {activeTab === 'export' && (
          <ExportView
            project={project}
            exportHistory={exportHistory}
            cloudUser={cloudUser}
            onExportComplete={(item) =>
              setExportHistory((prev) => {
                const next = [item, ...prev].slice(0, 6);
                const retainedUrls = new Set(next.map((entry) => entry.blobUrl));
                prev.forEach((entry) => {
                  if (!retainedUrls.has(entry.blobUrl)) {
                    URL.revokeObjectURL(entry.blobUrl);
                  }
                });
                return next;
              })
            }
            onUpdateSettings={updateSettings}
            onNavigateMontage={() => setActiveTab('montage')}
          />
        )}

        {activeTab === 'settings' && (
          <SettingsView
            project={project}
            cloudUser={cloudUser}
            cloudStatus={cloudStatus}
            onCloudSignIn={handleCloudSignIn}
            onCloudSignOut={handleCloudSignOut}
            onForceCloudSync={handleForceCloudSync}
            onLoadCloudProject={handleLoadCloudProject}
            onDeleteCloudProject={handleDeleteCloudProject}
            onUpdateSettings={updateSettings}
            onImportProjectJson={replaceEntireProject}
            onResetProject={resetProject}
            localProjects={localProjects}
            currentSaveDestination={saveDestination}
            onOpenSaveDestination={() => setIsSaveDestOpen(true)}
            onOpenLocalProject={handleOpenLocalProject}
            onDeleteLocalProject={handleDeleteLocalProject}
            onCreateNewProject={handleCreateNewProject}
          />
        )}
      </StudioLayout>

      <TemplatesModal
        isOpen={isTemplatesOpen}
        onClose={() => setIsTemplatesOpen(false)}
        onApplyTemplate={handleApplyTemplate}
      />

      <KeyboardShortcutsModal
        isOpen={isShortcutsOpen}
        onClose={() => setIsShortcutsOpen(false)}
      />

      <GoogleDriveModal
        isOpen={isGoogleDriveOpen}
        onClose={() => setIsGoogleDriveOpen(false)}
        project={project}
        onImportProject={async (loadedProject) => {
          await replaceEntireProject(loadedProject);
          toast.showSuccess(`Wczytano projekt „${loadedProject.name}” z Dysku Google oraz zapisano jego pliki lokalnie.`);
        }}
        onImportMediaFiles={handleImportToTimeline}
        onProjectSavedToDrive={linkDriveBackupMetadata}
      />

      <SmartMontageModal
        isOpen={isSmartMontageOpen}
        onClose={() => setIsSmartMontageOpen(false)}
        project={project}
        onImportFiles={handleImportToLibrary}
        onApplyPlanProject={(nextProject: ProjectState, generatedSubtitles?: TextLayer[]) => {
          commitState(() => ({
            ...nextProject,
            ...(generatedSubtitles && generatedSubtitles.length > 0
              ? { textLayers: generatedSubtitles }
              : {})
          }));
          toast.showSuccess(
            generatedSubtitles && generatedSubtitles.length > 0
              ? `Zastosowano montaż AI i dodano ${generatedSubtitles.length} napisów.`
              : 'Zastosowano inteligentny montaż AI na osi czasu.'
          );
          setActiveTab('montage');
        }}
      />

      <SaveDestinationModal
        isOpen={isSaveDestOpen}
        onClose={() => setIsSaveDestOpen(false)}
        projectName={project.name}
        currentDestination={saveDestination}
        cloudUserEmail={cloudUser?.email ?? null}
        onChooseDestination={handleChooseSaveDestination}
      />
    </>
  );
}
