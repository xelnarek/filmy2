import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import type { GoogleDriveUser } from '../../core/googleDriveAuth';
import {
  AlertTriangle,
  Download,
  ChevronDown,
  ChevronUp,
  CheckCircle2,
  Cloud,
  ExternalLink,
  LoaderCircle,
  Film,
  Smartphone,
  Sparkles,
  Play,
  UploadCloud,
  Camera,
  Image as ImageIcon,
  Zap,
  SlidersHorizontal
} from 'lucide-react';
import type {
  CloudExportRecord,
  ExportHistoryItem,
  ExportQuality,
  ExportResolution,
  LetterboxMode,
  ProjectSettings,
  ProjectState
} from '../../types/project';
import {
  formatTimeSimple,
  getTotalTimelineDuration,
  slugifyFileName
} from '../../core/timelineEngine';
import {
  OPFS_FASTSTART_THRESHOLD_BYTES,
  analyzeExportScaling,
  checkFastRemuxEligibility,
  computeExportDimensions,
  computeThumbnailAnchorPoints,
  deleteExportTempFile,
  detectPreferredExportFormat,
  estimateExportSizeBytes,
  isOffscreenWorkerExportSupported,
  isWebCodecsEnvironmentAvailable,
  renderProjectToVideo,
  renderProjectThumbnailToBlob,
  selectFastStartMode,
  type ExportEnginePreference,
  type ExportTelemetry
} from '../../core/videoExporter';
import {
  DriveApiError,
  findExportedVideoInDrive,
  uploadExportedVideoToDrive,
  type DriveExportUploadResult
} from '../../core/googleDrive';
import {
  googleSignIn,
  initAuth,
  invalidateAccessToken
} from '../../core/googleDriveAuth';
import { listCloudExports, saveCloudExportRecord } from '../../lib/cloudSync';
import { ConfirmModal } from '../common/ConfirmModal';
import { useStudioToast } from '../common/ToastContext';
import { ExportProgressCard } from './ExportProgressCard';

interface ExportViewProps {
  project: ProjectState;
  exportHistory: ExportHistoryItem[];
  cloudUser?: User | null;
  onExportComplete: (item: ExportHistoryItem) => void;
  onUpdateSettings: (updates: Partial<ProjectSettings>) => void;
  onNavigateMontage: () => void;
}

type PresetId = 'reels_9_16' | 'yt_shorts' | 'smooth_60' | 'master_4k' | 'fast_720';

const EXPORT_PRESETS: Array<{
  id: PresetId;
  title: string;
  badge: string;
  spec: string;
  resolution: ExportResolution;
  fps: 24 | 30 | 60;
  quality: ExportQuality;
  aspectRatio: '16:9' | '9:16';
  hint: string;
}> = [
  {
    id: 'reels_9_16',
    title: 'TikTok & Reels',
    badge: '60 FPS',
    spec: '9:16 · 1080p · 60 FPS',
    resolution: 'vertical_1080p',
    fps: 60,
    quality: 'high',
    aspectRatio: '9:16',
    hint: 'Zoptymalizowany pod pionowe wideo TikTok i Instagram Reels'
  },
  {
    id: 'yt_shorts',
    title: 'YouTube Shorts',
    badge: '30 FPS',
    spec: '9:16 · 1080p · 30 FPS',
    resolution: 'vertical_1080p',
    fps: 30,
    quality: 'high',
    aspectRatio: '9:16',
    hint: 'Standardowy profil pionowy dla filmów YouTube Shorts'
  },
  {
    id: 'smooth_60',
    title: 'YouTube 1080p',
    badge: 'Płynne 60 FPS',
    spec: '16:9 · 1080p · 60 FPS',
    resolution: '1080p',
    fps: 60,
    quality: 'high',
    aspectRatio: '16:9',
    hint: 'Pełne Full HD w 60 klatkach na sekundę pod YouTube'
  },
  {
    id: 'master_4k',
    title: 'Master 4K UHD',
    badge: 'Ultra HD 4K',
    spec: '16:9 · 4K · 60 FPS',
    resolution: '4k',
    fps: 60,
    quality: 'maximum',
    aspectRatio: '16:9',
    hint: 'Najwyższa kinowa rozdzielczość 3840×2160 z maksymalnym bitrate'
  },
  {
    id: 'fast_720',
    title: 'WhatsApp / Lekki',
    badge: 'Szybki',
    spec: '720p · 30 FPS',
    resolution: '720p',
    fps: 30,
    quality: 'standard',
    aspectRatio: '16:9',
    hint: 'Kompaktowy plik, błyskawiczny render i łatwe udostępnianie'
  }
];

function formatSize(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatCloudDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('pl-PL', { dateStyle: 'short', timeStyle: 'short' });
}

function formatClipsCountPl(count: number): string {
  if (count === 1) return '1 ujęcie';
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) {
    return `${count} ujęcia`;
  }
  return `${count} ujęć`;
}

export function ExportView({
  project,
  exportHistory,
  cloudUser = null,
  onExportComplete,
  onUpdateSettings,
  onNavigateMontage
}: ExportViewProps) {
  const toast = useStudioToast();
  const [resolution, setResolution] = useState<ExportResolution>(project.settings.targetResolution);
  const [fps, setFps] = useState<24 | 30 | 60>(project.settings.targetFps);
  const [quality, setQuality] = useState<ExportQuality>(
    project.settings.targetResolution === '4k' ? 'maximum' : 'high'
  );
  const dims = useMemo(
    () => computeExportDimensions(resolution, project.settings.aspectRatio),
    [resolution, project.settings.aspectRatio]
  );

  const activePreset =
    EXPORT_PRESETS.find((preset) => {
      const presetDims = computeExportDimensions(preset.resolution, preset.aspectRatio);
      return (
        presetDims.width === dims.width &&
        presetDims.height === dims.height &&
        preset.fps === fps &&
        preset.quality === quality &&
        preset.aspectRatio === project.settings.aspectRatio
      );
    }) ?? null;
  const selectedPreset = activePreset?.id ?? null;
  const activeProfileLabel = activePreset ? activePreset.title : 'Własny (z osi)';

  const webCodecsReady = useMemo(() => isWebCodecsEnvironmentAvailable(), []);
  const workerExportReady = useMemo(() => isOffscreenWorkerExportSupported(), []);
  const preferredFormat = useMemo(() => detectPreferredExportFormat(true), []);

  const [enginePreference, setEnginePreference] = useState<ExportEnginePreference>('auto');
  const [includeSubtitles, setIncludeSubtitles] = useState(true);
  const [includeLetterbox, setIncludeLetterbox] = useState(project.settings.letterbox !== 'none');
  const [fastRemuxEnabled, setFastRemuxEnabled] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [isRendering, setIsRendering] = useState(false);
  const [telemetry, setTelemetry] = useState<ExportTelemetry>({
    pct: 0,
    statusLabel: ''
  });
  const [latestOutput, setLatestOutput] = useState<ExportHistoryItem | null>(
    exportHistory[0] || null
  );
  const [cloudExports, setCloudExports] = useState<CloudExportRecord[]>([]);

  // Google Drive export state (access token stored strictly in memory via googleDriveAuth)
  const [driveUser, setDriveUser] = useState<GoogleDriveUser | null>(null);
  const [driveToken, setDriveToken] = useState<string | null>(null);
  const [isSigningInDrive, setIsSigningInDrive] = useState(false);
  const [isUploadingDrive, setIsUploadingDrive] = useState(false);
  const [driveUploadPct, setDriveUploadPct] = useState(0);
  const [uploadingItemId, setUploadingItemId] = useState<string | null>(null);
  const [driveUploadsById, setDriveUploadsById] = useState<Record<string, DriveExportUploadResult>>({});
  const [pendingOverwrite, setPendingOverwrite] = useState<{
    item: ExportHistoryItem;
    blob: Blob;
    existingFileId: string;
  } | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const thumbRequestIdRef = useRef(0);
  const opfsTempKeysRef = useRef<string[]>([]);

  useEffect(
    () => () => {
      // Leaving the export screen must not leave a background canvas render
      // consuming CPU/GPU and media memory.
      abortRef.current?.abort();
      thumbRequestIdRef.current += 1;
      if (thumbPreviewUrlRef.current) {
        URL.revokeObjectURL(thumbPreviewUrlRef.current);
        thumbPreviewUrlRef.current = null;
      }
      // Clean up temporary OPFS streaming files when leaving export view
      const keys = opfsTempKeysRef.current.splice(0);
      keys.forEach((key) => {
        void deleteExportTempFile(key);
      });
    },
    []
  );

  useEffect(() => {
    const unsubscribe = initAuth(
      (user, token) => {
        setDriveUser(user);
        setDriveToken(token);
      },
      () => {
        setDriveUser(null);
        setDriveToken(null);
      }
    );
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!cloudUser) {
      setCloudExports([]);
      return;
    }
    let active = true;
    void listCloudExports(project.id)
      .then((records) => {
        if (active) setCloudExports(records);
      })
      .catch(() => {
        if (active) setCloudExports([]);
      });
    return () => {
      active = false;
    };
  }, [cloudUser, project.id]);

  const totalDuration = useMemo(
    () => getTotalTimelineDuration(project.timelineItems),
    [project.timelineItems]
  );

  const estimatedBytes = useMemo(
    () => estimateExportSizeBytes(totalDuration, dims.width, dims.height, quality, true),
    [totalDuration, dims.width, dims.height, quality]
  );
  const estimatedMb = Math.max(0.4, estimatedBytes / (1024 * 1024));
  const fastStartMode = selectFastStartMode(estimatedBytes);

  const scalingInfo = useMemo(
    () => analyzeExportScaling(project, dims.width, dims.height),
    [project.timelineItems, project.mediaLibrary, dims.width, dims.height]
  );

  const fastRemuxCheck = useMemo(
    () =>
      checkFastRemuxEligibility(project, {
        resolution,
        fps,
        includeSubtitles,
        includeLetterbox
      }),
    [project, resolution, fps, includeSubtitles, includeLetterbox]
  );

  const readinessSummary = useMemo(() => {
    const clipMap = new Map(project.mediaLibrary.map((c) => [c.id, c]));
    const missingClips = project.timelineItems.filter((item) => {
      const clip = clipMap.get(item.clipId);
      return !clip || !clip.objectUrl;
    }).length;
    const hasSoloAudio = project.audioTracks.some((t) => t.solo && !t.muted && t.duration > 0);
    return {
      missingClips,
      hasSoloAudio,
      subtitleCount: project.textLayers.length,
      loudnessNormalized: project.settings.autoNormalizeLoudness !== false
    };
  }, [
    project.mediaLibrary,
    project.timelineItems,
    project.audioTracks,
    project.textLayers.length,
    project.settings.autoNormalizeLoudness
  ]);

  useEffect(() => {
    if (!fastRemuxCheck.eligible && fastRemuxEnabled) {
      setFastRemuxEnabled(false);
    }
  }, [fastRemuxCheck.eligible, fastRemuxEnabled]);

  const applyPreset = (preset: (typeof EXPORT_PRESETS)[number]) => {
    setResolution(preset.resolution);
    setFps(preset.fps);
    setQuality(preset.quality);
    if (preset.aspectRatio) {
      onUpdateSettings({
        aspectRatio: preset.aspectRatio,
        targetResolution: preset.resolution,
        targetFps: preset.fps,
        fitMode: preset.aspectRatio === '9:16' ? 'fill' : project.settings.fitMode
      });
    } else {
      onUpdateSettings({ targetResolution: preset.resolution, targetFps: preset.fps });
    }
  };

  const applyCustomFromTimeline = () => {
    setResolution(project.settings.targetResolution);
    setFps(project.settings.targetFps);
    setQuality(project.settings.targetResolution === '4k' ? 'maximum' : 'high');
    setShowAdvanced(true);
  };

  const persistCloudRecord = async (record: ExportHistoryItem, driveWebViewLink?: string) => {
    if (!cloudUser) return;
    try {
      await saveCloudExportRecord(project.id, {
        id: record.id,
        fileName: record.fileName,
        resolutionLabel: record.resolutionLabel,
        aspectRatio: record.aspectRatio,
        fps: record.fps,
        durationSec: record.durationSec,
        sizeBytes: record.sizeBytes,
        mimeType: record.mimeType,
        ...(driveWebViewLink ? { driveWebViewLink } : {})
      });
      const updated = await listCloudExports(project.id);
      setCloudExports(updated);
    } catch {
      // Non-blocking: local export already succeeded
    }
  };

  const ensureDriveSession = async (): Promise<string | null> => {
    if (driveToken) return driveToken;
    setIsSigningInDrive(true);
    try {
      const result = await googleSignIn();
      setDriveUser(result.user);
      setDriveToken(result.accessToken);
      return result.accessToken;
    } catch (reason: unknown) {
      toast.showError(
        reason instanceof Error ? reason.message : 'Logowanie przez Google zostało anulowane lub zablokowane.'
      );
      return null;
    } finally {
      setIsSigningInDrive(false);
    }
  };

  const resolveBlobForExportItem = async (item: ExportHistoryItem): Promise<Blob> => {
    if (item.blob && item.blob.size > 0) return item.blob;
    const response = await fetch(item.blobUrl);
    if (!response.ok) {
      throw new Error('Nie udało się odczytać wyrenderowanego pliku wideo z pamięci.');
    }
    const blob = await response.blob();
    if (blob.size === 0) {
      throw new Error('Wyrenderowany plik wideo jest pusty.');
    }
    return blob;
  };

  const performDriveUpload = async (
    item: ExportHistoryItem,
    blob: Blob,
    token: string,
    existingFileId?: string
  ) => {
    setIsUploadingDrive(true);
    setUploadingItemId(item.id);
    setDriveUploadPct(2);
    try {
      const uploaded = await uploadExportedVideoToDrive({
        blob,
        fileName: item.fileName,
        mimeType: item.mimeType,
        projectName: project.name,
        accessToken: token,
        existingFileId,
        onProgress: setDriveUploadPct
      });
      setDriveUploadsById((prev) => ({ ...prev, [item.id]: uploaded }));
      void persistCloudRecord(item, uploaded.webViewLink);
      toast.showSuccess(
        `Wysłano „${uploaded.fileName}” do folderu „${uploaded.folderName}” na Dysku Google.`
      );
    } catch (reason: unknown) {
      if (reason instanceof DriveApiError && reason.status === 401) {
        invalidateAccessToken();
        setDriveToken(null);
        toast.showError('Sesja Google wygasła. Kliknij ponownie eksport na Dysk, aby się zalogować.');
        return;
      }
      toast.showError(
        reason instanceof Error ? reason.message : 'Nie udało się przesłać wideo na Dysk Google.'
      );
    } finally {
      setIsUploadingDrive(false);
      setUploadingItemId(null);
      setDriveUploadPct(0);
    }
  };

  const handleUploadExportItemToDrive = async (
    item: ExportHistoryItem,
    overrideToken?: string
  ) => {
    const token = overrideToken || (await ensureDriveSession());
    if (!token) return;

    setIsUploadingDrive(true);
    setUploadingItemId(item.id);
    setDriveUploadPct(1);
    try {
      const blob = await resolveBlobForExportItem(item);
      const existing = await findExportedVideoInDrive(item.fileName, token);
      if (existing) {
        setIsUploadingDrive(false);
        setUploadingItemId(null);
        setDriveUploadPct(0);
        setPendingOverwrite({ item, blob, existingFileId: existing.id });
        return;
      }
      await performDriveUpload(item, blob, token);
    } catch (reason: unknown) {
      setIsUploadingDrive(false);
      setUploadingItemId(null);
      setDriveUploadPct(0);
      if (reason instanceof DriveApiError && reason.status === 401) {
        invalidateAccessToken();
        setDriveToken(null);
        toast.showError('Sesja Google wygasła. Zaloguj się ponownie do Dysku Google.');
        return;
      }
      toast.showError(
        reason instanceof Error ? reason.message : 'Nie udało się przygotować wysyłki na Dysk Google.'
      );
    }
  };

  const runExport = async (alsoUploadToDrive: boolean) => {
    if (project.timelineItems.length === 0) {
      toast.showWarning('Dodaj najpierw ujęcia na oś czasu, zanim uruchomisz eksport.');
      return;
    }

    let tokenForDrive: string | undefined;
    if (alsoUploadToDrive) {
      const token = await ensureDriveSession();
      if (!token) return;
      tokenForDrive = token;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setIsRendering(true);
    setTelemetry({
      pct: 2,
      statusLabel: 'Inicjalizacja silnika renderowania...',
      fastStartMode
    });

    try {
      const result = await renderProjectToVideo(project, {
        resolution,
        fps,
        quality,
        includeSubtitles,
        includeLetterbox,
        enginePreference,
        fastRemux: fastRemuxEnabled && fastRemuxCheck.eligible,
        signal: controller.signal,
        onProgress: (pct, label) => {
          setTelemetry((prev) => ({
            ...prev,
            pct,
            statusLabel: label
          }));
        },
        onTelemetry: (next) => {
          setTelemetry((prev) => ({
            ...prev,
            ...next,
            previewDataUrl: next.previewDataUrl ?? prev.previewDataUrl
          }));
        }
      });

      if (result.opfsTempKey) {
        opfsTempKeysRef.current.push(result.opfsTempKey);
      }

      const safeSlug = slugifyFileName(project.name, 'kapi_studio_film');
      const fileName = `${safeSlug}_${resolution}.${result.fileExtension}`;

      const record: ExportHistoryItem = {
        id: `exp_${Date.now()}`,
        fileName,
        resolutionLabel: `${result.width}×${result.height}`,
        aspectRatio: project.settings.aspectRatio,
        fps,
        durationSec: result.durationSec,
        sizeBytes: result.blob.size,
        createdAt: new Date().toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' }),
        blobUrl: result.blobUrl,
        mimeType: result.mimeType,
        blob: result.blob
      };

      setLatestOutput(record);
      onExportComplete(record);

      if (result.warnings.length > 0) {
        const warningText = result.warnings.slice(0, 2).join(' ');
        toast.showWarning(`Uwaga: ${warningText}`);
      }

      if (alsoUploadToDrive && tokenForDrive) {
        setIsRendering(false);
        abortRef.current = null;
        await handleUploadExportItemToDrive(record, tokenForDrive);
      } else {
        void persistCloudRecord(record);
        const engineLabel =
          result.engineUsed === 'remux'
            ? ' (Tryb Błysk bezstratny)'
            : result.engineUsed === 'webcodecs'
              ? result.workerUsed
                ? ' (Worker MP4 offline)'
                : ' (WebCodecs MP4 offline)'
              : '';
        if (result.warnings.length === 0) {
          toast.showSuccess(
            `Wyeksportowano plik ${fileName} (${formatSize(result.blob.size)})${engineLabel}.`
          );
        } else {
          toast.showInfo(`Zapisano ${fileName}${engineLabel}.`);
        }
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : '';
      if (message.includes('anulowany')) {
        toast.showInfo('Eksport został zatrzymany.');
      } else {
        toast.showError(message || 'Nie udało się wyrenderować wideo.');
      }
    } finally {
      setIsRendering(false);
      abortRef.current = null;
    }
  };

  // Interactive Thumbnail / Okładka filmu states and methods
  const [thumbTime, setThumbTime] = useState<number>(0);
  const [thumbPreviewUrl, setThumbPreviewUrl] = useState<string | null>(null);
  const [isCapturingThumb, setIsCapturingThumb] = useState(false);
  const thumbPreviewUrlRef = useRef<string | null>(null);
  const thumbDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const captureThumbnailFrame = async (targetSec: number) => {
    if (project.timelineItems.length === 0) return;
    const requestId = ++thumbRequestIdRef.current;
    setIsCapturingThumb(true);
    try {
      const snap = await renderProjectThumbnailToBlob(project, targetSec, {
        includeSubtitles,
        includeLetterbox,
        quality: 0.9
      });
      // Slider changes can start a newer snapshot before an older render ends.
      // Only the most recent request is allowed to replace the preview.
      const nextPreviewUrl = URL.createObjectURL(snap.blob);
      if (requestId === thumbRequestIdRef.current) {
        const previousPreviewUrl = thumbPreviewUrlRef.current;
        thumbPreviewUrlRef.current = nextPreviewUrl;
        setThumbPreviewUrl(nextPreviewUrl);
        if (previousPreviewUrl) URL.revokeObjectURL(previousPreviewUrl);
      } else {
        URL.revokeObjectURL(nextPreviewUrl);
      }
    } catch {
      // Non-blocking thumbnail snapshot
    } finally {
      if (requestId === thumbRequestIdRef.current) {
        setIsCapturingThumb(false);
      }
    }
  };

  useEffect(() => {
    if (project.timelineItems.length > 0) {
      if (thumbDebounceRef.current) clearTimeout(thumbDebounceRef.current);
      thumbDebounceRef.current = setTimeout(() => {
        void captureThumbnailFrame(thumbTime);
      }, 300);
    }
    return () => {
      if (thumbDebounceRef.current) clearTimeout(thumbDebounceRef.current);
    };
  }, [
    thumbTime,
    project.timelineItems,
    project.overlayItems,
    project.textLayers,
    project.settings.aspectRatio,
    project.settings.fitMode,
    project.settings.letterbox,
    project.settings.colorGrade,
    project.settings.watermarkText,
    includeSubtitles,
    includeLetterbox
  ]);

  const handleDownloadThumbnail = async (mimeType: 'image/jpeg' | 'image/png') => {
    if (project.timelineItems.length === 0) {
      toast.showWarning('Dodaj ujęcia na oś czasu, aby pobrać miniaturkę.');
      return;
    }
    setIsCapturingThumb(true);
    try {
      const snap = await renderProjectThumbnailToBlob(project, thumbTime, {
        mimeType,
        includeSubtitles,
        includeLetterbox,
        quality: 0.95
      });
      const ext = mimeType === 'image/jpeg' ? 'jpg' : 'png';
      const fileName = `${slugifyFileName(project.name, 'kapi_film')}_okladka_${thumbTime.toFixed(1)}s.${ext}`;
      const url = URL.createObjectURL(snap.blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 2500);
      toast.showSuccess(`Pobrano okładkę filmu ${fileName} (${snap.width}×${snap.height}).`);
    } catch (err: unknown) {
      toast.showError(err instanceof Error ? err.message : 'Nie udało się pobrać okładki.');
    } finally {
      setIsCapturingThumb(false);
    }
  };

  const handleCancelExport = () => {
    abortRef.current?.abort();
  };

  const latestDriveUpload = latestOutput ? driveUploadsById[latestOutput.id] : undefined;
  const isBusyAny = isRendering || isUploadingDrive || isSigningInDrive;

  return (
    <div className="flex-1 min-h-0 overflow-y-auto studio-scroll custom-scrollbar bg-[#0a0c0e]">
      <div className="max-w-5xl mx-auto w-full px-4 sm:px-6 py-6 sm:py-8 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
          <div>
            <h1 className="font-display text-xl sm:text-2xl font-bold text-white">Eksport wideo</h1>
            <p className="text-xs sm:text-sm text-[#B2BCCB] mt-1">
              Wybierz profil jakości, wyrenderuj plik MP4 lub wyślij gotowy film na Dysk Google.
            </p>
          </div>
          <div className="text-xs font-mono tabular-nums text-[#B2BCCB] sm:text-right sm:whitespace-nowrap shrink-0">
            {formatClipsCountPl(project.timelineItems.length)} · {project.settings.aspectRatio} ·{' '}
            {dims.width}×{dims.height} · {fps} FPS · {formatTimeSimple(totalDuration)} ·{' '}
            <span className="whitespace-nowrap">~{estimatedMb.toFixed(1)} MB</span>
          </div>
        </div>

        {/* Preset Selector Grid */}
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm">
              <h2 className="font-display font-semibold text-white">Profil eksportu</h2>
              <span className="text-[#8894A6]" aria-hidden="true">·</span>
              <span className="text-xs font-semibold text-[#2DD4DF]">{activeProfileLabel}</span>
            </div>
            <span className="text-[11px] font-mono tabular-nums text-[#B2BCCB] flex items-center gap-1.5">
              {webCodecsReady && enginePreference !== 'mediarecorder_realtime' ? (
                <>
                  <Zap className="w-3.5 h-3.5 text-[#00C2CB]" />
                  <span>
                    {workerExportReady
                      ? 'WebCodecs Worker MP4 (OffscreenCanvas)'
                      : 'WebCodecs MP4 (Offline H.264/AAC)'}
                  </span>
                </>
              ) : (
                <span>Kodek przeglądarki: {preferredFormat.label}</span>
              )}
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 items-stretch">
            {EXPORT_PRESETS.map((preset) => {
              const isSelected = selectedPreset === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  disabled={isBusyAny}
                  aria-pressed={isSelected}
                  onClick={() => applyPreset(preset)}
                  className={`p-3.5 min-h-[44px] rounded-xl border text-left flex flex-col justify-between transition-colors duration-150 cursor-pointer disabled:opacity-50 ${
                    isSelected
                      ? 'bg-[#00C2CB]/14 border-[#00C2CB] text-white'
                      : 'bg-[#121518] border-white/[0.06] hover:border-white/[0.16] text-[#F5F7FA]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1 mb-2">
                    {preset.id === 'reels_9_16' || preset.id === 'yt_shorts' ? (
                      <Smartphone className={`w-4 h-4 shrink-0 ${isSelected ? 'text-[#2DD4DF]' : 'text-[#8894A6]'}`} />
                    ) : preset.id === 'master_4k' ? (
                      <Sparkles className={`w-4 h-4 shrink-0 ${isSelected ? 'text-[#2DD4DF]' : 'text-[#8894A6]'}`} />
                    ) : (
                      <Film className={`w-4 h-4 shrink-0 ${isSelected ? 'text-[#2DD4DF]' : 'text-[#8894A6]'}`} />
                    )}
                    {isSelected ? (
                      <span className="text-[10px] font-bold text-[#2DD4DF] whitespace-nowrap">
                        Aktywny
                      </span>
                    ) : (
                      preset.badge && (
                        <span className="text-[10px] font-medium text-[#8894A6] truncate">
                          {preset.badge}
                        </span>
                      )
                    )}
                  </div>
                  <div>
                    <div className="text-xs sm:text-sm font-semibold leading-snug">{preset.title}</div>
                    <div className="text-[10.5px] font-mono tabular-nums text-[#A9B3C1] mt-1 leading-tight whitespace-nowrap">
                      {preset.aspectRatio} · {preset.resolution === '4k' ? '4K' : preset.resolution === '720p' ? '720p' : '1080p'} · {preset.fps}p
                    </div>
                  </div>
                </button>
              );
            })}

            {/* Custom / Timeline-Synced Profile Card */}
            <button
              type="button"
              disabled={isBusyAny}
              aria-pressed={selectedPreset === null}
              onClick={applyCustomFromTimeline}
              className={`p-3.5 min-h-[44px] rounded-xl border text-left flex flex-col justify-between transition-colors duration-150 cursor-pointer disabled:opacity-50 ${
                selectedPreset === null
                  ? 'bg-[#00C2CB]/14 border-[#00C2CB] text-white'
                  : 'bg-[#121518] border-white/[0.06] hover:border-white/[0.16] text-[#F5F7FA]'
              }`}
            >
              <div className="flex items-center justify-between gap-1 mb-2">
                <SlidersHorizontal
                  className={`w-4 h-4 shrink-0 ${selectedPreset === null ? 'text-[#2DD4DF]' : 'text-[#8894A6]'}`}
                />
                {selectedPreset === null ? (
                  <span className="text-[10px] font-bold text-[#2DD4DF] whitespace-nowrap">
                    Aktywny
                  </span>
                ) : (
                  <span className="text-[10px] font-medium text-[#8894A6]">Z osi</span>
                )}
              </div>
              <div>
                <div className="text-xs sm:text-sm font-semibold leading-snug">Własny (z osi)</div>
                <div className="text-[10.5px] font-mono tabular-nums text-[#A9B3C1] mt-1 leading-tight whitespace-nowrap">
                  {dims.width}×{dims.height} · {fps} FPS
                </div>
              </div>
            </button>
          </div>
        </section>

        {/* Collapsible Advanced Options */}
        <section className="rounded-2xl bg-[#121518] border border-white/[0.06] overflow-hidden">
          <button
            type="button"
            onClick={() => setShowAdvanced((s) => !s)}
            aria-expanded={showAdvanced}
            className="w-full px-5 py-3 min-h-[48px] flex items-center justify-between gap-3 text-left text-sm font-semibold text-[#F5F7FA] hover:bg-white/[0.02] cursor-pointer"
          >
            <span className="leading-snug">Opcje zaawansowane (bitrate, pasy kinowe, znak wodny)</span>
            {showAdvanced ? (
              <ChevronUp className="w-4 h-4 text-[#A9B3C1] shrink-0" />
            ) : (
              <ChevronDown className="w-4 h-4 text-[#A9B3C1] shrink-0" />
            )}
          </button>

          {showAdvanced && (
            <div className="px-5 pb-5 pt-3 border-t border-white/[0.06] grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
              <div className="space-y-1.5">
                <label htmlFor="exp-quality" className="text-[#A9B3C1] font-medium block">
                  Bitrate i kompresja
                </label>
                <select
                  id="exp-quality"
                  value={quality}
                  onChange={(e) => setQuality(e.target.value as ExportQuality)}
                  className="w-full h-11 sm:h-10 px-3 rounded-lg bg-[#0a0c0e] border border-white/[0.06] text-white focus:border-[#00C2CB] focus:outline-none"
                >
                  <option value="standard">Standardowy (mniejszy plik)</option>
                  <option value="high">Wysoki (zalecany na YouTube / Social)</option>
                  <option value="maximum">Maksymalny (archiwizacja Master)</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="exp-letterbox" className="text-[#A9B3C1] font-medium block">
                  Pasy kinowe (Letterbox)
                </label>
                <select
                  id="exp-letterbox"
                  value={project.settings.letterbox}
                  onChange={(e) => {
                    const lb = e.target.value as LetterboxMode;
                    onUpdateSettings({ letterbox: lb });
                    setIncludeLetterbox(lb !== 'none');
                  }}
                  className="w-full h-11 sm:h-10 px-3 rounded-lg bg-[#0a0c0e] border border-white/[0.06] text-white focus:border-[#00C2CB] focus:outline-none"
                >
                  <option value="none">Brak pasów (pełny kadr)</option>
                  <option value="1.85:1">Kinowy 1.85:1 (subtelne pasy)</option>
                  <option value="2.39:1">Anamorficzny 2.39:1 (szeroki ekran)</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="exp-watermark" className="text-[#A9B3C1] font-medium block">
                  Znak wodny w rogu (opcjonalny)
                </label>
                <input
                  id="exp-watermark"
                  type="text"
                  value={project.settings.watermarkText}
                  placeholder="np. © Kapi-Studio"
                  onChange={(e) => onUpdateSettings({ watermarkText: e.target.value })}
                  className="w-full h-11 sm:h-10 px-3 rounded-lg bg-[#0a0c0e] border border-white/[0.06] text-white placeholder:text-[#7B8696] focus:border-[#00C2CB] focus:outline-none"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="exp-engine" className="text-[#A9B3C1] font-medium block">
                  Silnik renderowania wideo
                </label>
                <select
                  id="exp-engine"
                  value={enginePreference}
                  onChange={(e) => setEnginePreference(e.target.value as ExportEnginePreference)}
                  className="w-full h-11 sm:h-10 px-3 rounded-lg bg-[#0a0c0e] border border-white/[0.06] text-white focus:border-[#00C2CB] focus:outline-none"
                >
                  <option value="auto">
                    {webCodecsReady
                      ? 'Automatyczny (Szybki Offline WebCodecs MP4)'
                      : 'Automatyczny (MediaRecorder)'}
                  </option>
                  {webCodecsReady && (
                    <option value="webcodecs_offline">Tylko WebCodecs MP4 (H.264 + AAC offline)</option>
                  )}
                  <option value="mediarecorder_realtime">
                    Tryb zgodności (MediaRecorder czasu rzeczywistego)
                  </option>
                </select>
              </div>

              <div className="flex flex-col justify-end gap-1">
                <label className="flex items-center gap-2.5 cursor-pointer text-[#F5F7FA] min-h-[44px]">
                  <input
                    type="checkbox"
                    checked={includeSubtitles}
                    onChange={(e) => setIncludeSubtitles(e.target.checked)}
                    className="accent-[#00C2CB] w-4 h-4 cursor-pointer"
                  />
                  <span>Wypal napisy bezpośrednio w obrazie wideo</span>
                </label>
                <label className="flex items-center gap-2.5 cursor-pointer text-[#F5F7FA] min-h-[44px]">
                  <input
                    type="checkbox"
                    checked={project.settings.autoNormalizeLoudness !== false}
                    onChange={(e) =>
                      onUpdateSettings({ autoNormalizeLoudness: e.target.checked })
                    }
                    className="accent-[#00C2CB] w-4 h-4 cursor-pointer"
                  />
                  <span>Auto-normalizacja głośności (-14 LUFS) i limiter -1 dBTP</span>
                </label>
              </div>
            </div>
          )}
        </section>

        {/* Primary Export CTA Card */}
        <section className="rounded-2xl bg-[#121518] border border-white/[0.06] p-5 sm:p-6 space-y-4">
          {project.timelineItems.length === 0 ? (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <p className="text-sm font-semibold text-white">Brak ujęć do wyrenderowania</p>
                <p className="text-xs text-[#B2BCCB] mt-0.5">
                  Dodaj przynajmniej jedno wideo lub zdjęcie na oś czasu, aby rozpocząć eksport.
                </p>
              </div>
              <button
                type="button"
                onClick={onNavigateMontage}
                className="px-4 min-h-[44px] rounded-xl bg-[#1b2025] hover:bg-[#232930] border border-white/[0.06] text-xs font-semibold text-white cursor-pointer whitespace-nowrap"
              >
                Wróć do edytora
              </button>
            </div>
          ) : isRendering ? (
            <ExportProgressCard telemetry={telemetry} onCancel={handleCancelExport} />
          ) : (
            <div className="space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-white/[0.06]">
                <div className="space-y-1 min-w-0">
                  <p className="font-display text-sm font-bold text-white">Gotowy do renderowania</p>
                  <p className="text-xs text-[#B2BCCB] font-mono tabular-nums truncate">
                    {project.name} · {activeProfileLabel} · {project.settings.aspectRatio} ·{' '}
                    {dims.width}×{dims.height} · {fps} FPS · {formatTimeSimple(totalDuration)}
                  </p>
                  <p
                    className={`text-xs font-medium ${
                      scalingInfo.status === 'upscale'
                        ? 'text-amber-300'
                        : scalingInfo.status === 'downscale'
                          ? 'text-[#2DD4DF]'
                          : 'text-[#8894A6]'
                    }`}
                  >
                    {scalingInfo.label}
                  </p>
                </div>
                <div className="flex flex-col sm:items-end gap-0.5 shrink-0">
                  <span className="text-[11px] font-mono tabular-nums text-[#B2BCCB]">
                    Szacowany rozmiar: ~{estimatedMb.toFixed(1)} MB ·{' '}
                    {fastStartMode === 'opfs-stream'
                      ? `streaming OPFS (> ${Math.round(OPFS_FASTSTART_THRESHOLD_BYTES / (1024 * 1024))} MB)`
                      : 'faststart w pamięci'}
                  </span>
                  {driveUser?.email && driveToken && (
                    <p className="text-[11px] text-[#22C55E] flex items-center gap-1.5">
                      <Cloud className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">Dysk Google: {driveUser.email}</span>
                    </p>
                  )}
                </div>
              </div>

              {/* Tryb Błysk (lossless remux) toggle with concise Polish reason when ineligible */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 py-2.5 border-b border-white/[0.06]">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                    <Zap
                      className={`w-3.5 h-3.5 shrink-0 ${
                        fastRemuxCheck.eligible ? 'text-[#2DD4DF]' : 'text-[#8894A6]'
                      }`}
                    />
                    <span>Tryb Błysk (bez straty jakości)</span>
                  </div>
                  <p className="text-[11px] text-[#8894A6] mt-0.5">
                    {fastRemuxCheck.eligible
                      ? 'Łączy zgodne klipy MP4 bez ponownego kodowania. W razie niezgodnych atomów przejdzie na WebCodecs.'
                      : fastRemuxCheck.primaryReason}
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={fastRemuxEnabled}
                  aria-label="Tryb Błysk (bez straty jakości)"
                  disabled={!fastRemuxCheck.eligible || isBusyAny}
                  onClick={() => setFastRemuxEnabled((prev) => !prev)}
                  className={`relative shrink-0 w-12 h-7 min-h-[28px] rounded-full transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                    fastRemuxEnabled && fastRemuxCheck.eligible
                      ? 'bg-[#00C2CB]'
                      : 'bg-[#1b2025] border border-white/[0.12]'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`block w-5 h-5 rounded-full bg-white shadow transition-transform duration-150 ${
                      fastRemuxEnabled && fastRemuxCheck.eligible
                        ? 'translate-x-6'
                        : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>

              {/* Pre-Export Readiness Summary */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 py-2 border-b border-white/[0.06] text-[11px]">
                <div className="flex items-center gap-1.5 min-w-0">
                  {readinessSummary.missingClips > 0 ? (
                    <>
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                      <span className="text-amber-200 truncate">
                        Brakujące źródła: {readinessSummary.missingClips}
                      </span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5 text-[#22C55E] shrink-0" />
                      <span className="text-[#CBD5E1] truncate">Wszystkie źródła mediów gotowe</span>
                    </>
                  )}
                </div>
                <div className="flex items-center gap-1.5 min-w-0">
                  {readinessSummary.hasSoloAudio ? (
                    <>
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                      <span className="text-amber-200 truncate">Aktywne SOLO w audio</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5 text-[#22C55E] shrink-0" />
                      <span className="text-[#CBD5E1] truncate">
                        {readinessSummary.loudnessNormalized
                          ? 'Miks -14 LUFS aktywny'
                          : 'Miks audio bez normalizacji'}
                      </span>
                    </>
                  )}
                </div>
                <div className="flex items-center gap-1.5 min-w-0">
                  <CheckCircle2
                    className={`w-3.5 h-3.5 shrink-0 ${
                      readinessSummary.subtitleCount > 0 && includeSubtitles
                        ? 'text-[#00C2CB]'
                        : 'text-[#8894A6]'
                    }`}
                  />
                  <span className="text-[#CBD5E1] truncate">
                    {readinessSummary.subtitleCount > 0
                      ? includeSubtitles
                        ? `Wypalanie napisów (${readinessSummary.subtitleCount})`
                        : `Napisy pominięte (${readinessSummary.subtitleCount})`
                      : 'Brak napisów na T1'}
                  </span>
                </div>
              </div>

              <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => void runExport(true)}
                  disabled={isBusyAny}
                  className="px-4 min-h-[44px] rounded-xl border border-white/[0.06] bg-[#1b2025] hover:bg-[#232930] text-white text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50"
                >
                  {isSigningInDrive || (isUploadingDrive && !uploadingItemId) ? (
                    <LoaderCircle className="w-4 h-4 animate-spin text-[#00C2CB]" />
                  ) : (
                    <Cloud className="w-4 h-4 text-[#00C2CB]" />
                  )}
                  <span>
                    {driveToken ? 'Renderuj i wyślij na Dysk' : 'Eksportuj na Dysk Google'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => void runExport(false)}
                  disabled={isBusyAny}
                  className="sm:ml-auto px-6 min-h-[44px] rounded-xl bg-[#00C2CB] hover:bg-[#2DD4DF] text-[#071618] text-sm font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50"
                >
                  <Download className="w-4 h-4 stroke-[2.5]" />
                  <span>Rozpocznij renderowanie</span>
                </button>
              </div>
            </div>
          )}
        </section>

        {/* Interactive Thumbnail Picker / Okładka filmu (1080p) */}
        <section className="rounded-2xl bg-[#121518] border border-white/[0.06] p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h3 className="font-display text-sm font-bold text-white flex items-center gap-2">
                <Camera className="w-4 h-4 text-[#00C2CB]" />
                <span>Okładka filmu (Miniaturka 1080p)</span>
              </h3>
              <p className="text-xs text-[#A9B3C1] mt-0.5">
                Wybierz klatkę z osi czasu na okładkę YouTube, TikTok lub Instagram Reels.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={isCapturingThumb || project.timelineItems.length === 0}
                onClick={() => void handleDownloadThumbnail('image/jpeg')}
                className="px-3.5 min-h-[44px] sm:min-h-[38px] rounded-lg bg-[#00C2CB]/15 hover:bg-[#00C2CB]/25 border border-[#00C2CB]/40 text-[#2DD4DF] text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Pobierz okładkę JPG (1080p)</span>
              </button>
              <button
                type="button"
                disabled={isCapturingThumb || project.timelineItems.length === 0}
                onClick={() => void handleDownloadThumbnail('image/png')}
                className="px-3.5 min-h-[44px] sm:min-h-[38px] rounded-lg bg-[#1b2025] hover:bg-[#232930] border border-white/[0.06] text-white text-xs font-medium flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
              >
                <span>PNG</span>
              </button>
            </div>
          </div>

          <div className="space-y-3">
            <div className="flex items-center gap-3">
              <input
                type="range"
                min={0}
                max={Math.max(0.1, totalDuration)}
                step={0.1}
                value={thumbTime}
                onChange={(e) => setThumbTime(parseFloat(e.target.value) || 0)}
                className="flex-1 accent-[#00C2CB] cursor-pointer"
              />
              <span className="font-mono tabular-nums text-xs font-semibold text-[#00C2CB] shrink-0">
                {formatTimeSimple(thumbTime)} / {formatTimeSimple(totalDuration)}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="text-[#7B8696] mr-1">Szybki wybór:</span>
              {computeThumbnailAnchorPoints(totalDuration).map((pt) => (
                <button
                  key={pt.id}
                  type="button"
                  onClick={() => setThumbTime(pt.timeSec)}
                  className="px-2.5 min-h-[36px] sm:min-h-[28px] rounded-md bg-[#0a0c0e] border border-white/[0.06] text-[#A9B3C1] hover:text-white cursor-pointer"
                >
                  {pt.label}
                </button>
              ))}
            </div>

            {thumbPreviewUrl ? (
              <div className="relative rounded-xl overflow-hidden bg-black/60 border border-white/[0.06] max-w-md mx-auto flex items-center justify-center">
                <img
                  src={thumbPreviewUrl}
                  alt="Podgląd wybranej klatki okładki"
                  className="w-full h-auto object-contain max-h-60"
                />
                {isCapturingThumb && (
                  <div className="absolute inset-0 bg-black/40 flex items-center justify-center backdrop-blur-xs">
                    <LoaderCircle className="w-5 h-5 animate-spin text-[#00C2CB]" />
                  </div>
                )}
              </div>
            ) : (
              <div className="h-32 rounded-xl bg-[#0a0c0e] border border-dashed border-white/[0.06] flex flex-col items-center justify-center gap-1.5 text-[#7B8696]">
                <ImageIcon className="w-5 h-5" />
                <span className="text-xs">Przesuń suwak, aby wygenerować kadr miniatury</span>
              </div>
            )}
          </div>
        </section>

        {/* Latest Rendered Output Preview with In-Page Player */}
        {latestOutput && (
          <section className="rounded-2xl bg-[#121518] border border-[#22C55E]/35 p-5 space-y-4 animate-fade-in">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <CheckCircle2 className="w-5 h-5 text-[#22C55E] shrink-0" />
                <div className="min-w-0">
                  <p className="text-sm font-bold text-white truncate">{latestOutput.fileName}</p>
                  <p className="text-xs text-[#A9B3C1] font-mono tabular-nums">
                    {latestOutput.resolutionLabel} · {latestOutput.fps} FPS ·{' '}
                    {formatSize(latestOutput.sizeBytes)} · {latestOutput.createdAt}
                  </p>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 shrink-0">
                {latestDriveUpload ? (
                  <a
                    href={latestDriveUpload.webViewLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-4 min-h-[44px] rounded-xl border border-[#22C55E]/40 bg-[#22C55E]/15 hover:bg-[#22C55E]/25 text-emerald-200 text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 whitespace-nowrap"
                  >
                    <ExternalLink className="w-4 h-4 shrink-0" />
                    <span>Otwórz na Dysku Google</span>
                  </a>
                ) : (
                  <button
                    type="button"
                    disabled={isBusyAny}
                    onClick={() => void handleUploadExportItemToDrive(latestOutput)}
                    className="px-4 min-h-[44px] rounded-xl border border-white/[0.06] bg-[#1b2025] hover:bg-[#232930] text-white text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer disabled:opacity-50"
                  >
                    {isUploadingDrive && uploadingItemId === latestOutput.id ? (
                      <>
                        <LoaderCircle className="w-4 h-4 animate-spin text-[#00C2CB]" />
                        <span>Wysyłanie ({driveUploadPct}%)</span>
                      </>
                    ) : (
                      <>
                        <UploadCloud className="w-4 h-4 text-[#00C2CB]" />
                        <span>Wyślij na Dysk</span>
                      </>
                    )}
                  </button>
                )}

                <a
                  href={latestOutput.blobUrl}
                  download={latestOutput.fileName}
                  className="px-4 min-h-[44px] rounded-xl bg-[#22C55E] hover:bg-emerald-400 text-[#0a0c0e] text-xs sm:text-sm font-bold flex items-center justify-center gap-2 whitespace-nowrap"
                >
                  <Download className="w-4 h-4 stroke-[2.5]" />
                  <span>Pobierz wideo</span>
                </a>
              </div>
            </div>

            {/* In-Page Video Player */}
            <div className="rounded-xl overflow-hidden bg-black border border-white/[0.06] flex items-center justify-center">
              <video
                key={latestOutput.blobUrl}
                src={latestOutput.blobUrl}
                controls
                playsInline
                className="w-full max-h-80 object-contain"
              />
            </div>

            {isUploadingDrive && uploadingItemId === latestOutput.id && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs text-[#A9B3C1]">
                  <span>Przesyłanie gotowego wideo na Dysk Google…</span>
                  <span className="font-mono tabular-nums font-semibold text-white">{driveUploadPct}%</span>
                </div>
                <div className="h-2 w-full rounded-full bg-[#0a0c0e] overflow-hidden">
                  <div
                    className="h-full bg-[#22C55E] transition-all duration-150"
                    style={{ width: `${driveUploadPct}%` }}
                  />
                </div>
              </div>
            )}
          </section>
        )}

        {/* Session Export History */}
        {exportHistory.length > 1 && (
          <section className="space-y-2.5">
            <h2 className="font-display text-sm font-semibold text-[#F5F7FA]">
              Ostatnie eksporty w sesji ({exportHistory.length})
            </h2>
            <div className="rounded-xl bg-[#121518] border border-white/[0.06] divide-y divide-white/[0.06]">
              {exportHistory.map((item) => {
                const uploaded = driveUploadsById[item.id];
                const isUploadingThis = isUploadingDrive && uploadingItemId === item.id;
                return (
                  <div
                    key={item.id}
                    className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-medium text-white truncate">{item.fileName}</p>
                      <p className="text-[#A9B3C1] font-mono tabular-nums">
                        {item.resolutionLabel} · {formatSize(item.sizeBytes)} · {item.createdAt}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => setLatestOutput(item)}
                        className="px-3 min-h-[38px] rounded-lg bg-[#1b2025] hover:bg-[#232930] text-[#F5F7FA] flex items-center gap-1 cursor-pointer"
                      >
                        <Play className="w-3 h-3 text-[#00C2CB]" />
                        <span>Podgląd</span>
                      </button>

                      {uploaded ? (
                        <a
                          href={uploaded.webViewLink}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-3 min-h-[38px] rounded-lg bg-[#22C55E]/15 hover:bg-[#22C55E]/25 text-emerald-200 font-semibold flex items-center gap-1"
                        >
                          <ExternalLink className="w-3 h-3" />
                          <span>Dysk</span>
                        </a>
                      ) : (
                        <button
                          type="button"
                          disabled={isBusyAny}
                          onClick={() => void handleUploadExportItemToDrive(item)}
                          className="px-3 min-h-[38px] rounded-lg bg-[#1b2025] hover:bg-[#232930] text-[#F5F7FA] flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        >
                          {isUploadingThis ? (
                            <LoaderCircle className="w-3 h-3 animate-spin" />
                          ) : (
                            <Cloud className="w-3 h-3 text-[#00C2CB]" />
                          )}
                          <span>{isUploadingThis ? `${driveUploadPct}%` : 'Na Dysk'}</span>
                        </button>
                      )}

                      <a
                        href={item.blobUrl}
                        download={item.fileName}
                        className="px-3 min-h-[38px] rounded-lg bg-[#00C2CB]/15 hover:bg-[#00C2CB]/25 text-[#2DD4DF] font-semibold flex items-center"
                      >
                        Pobierz
                      </a>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* Cloud Export History (Firestore) */}
        {cloudUser && cloudExports.length > 0 && (
          <section className="space-y-2.5">
            <h2 className="font-display text-sm font-semibold text-[#F5F7FA]">
              Historia eksportów w chmurze ({cloudExports.length})
            </h2>
            <div className="rounded-xl bg-[#121518] border border-white/[0.06] divide-y divide-white/[0.06]">
              {cloudExports.map((rec) => (
                <div
                  key={rec.id}
                  className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                >
                  <div className="min-w-0">
                    <p className="font-medium text-white truncate">{rec.fileName}</p>
                    <p className="text-[#A9B3C1] font-mono tabular-nums">
                      {rec.resolutionLabel} · {rec.fps} FPS · {formatSize(rec.sizeBytes)} ·{' '}
                      {formatCloudDate(rec.createdAt)}
                    </p>
                  </div>
                  {rec.driveWebViewLink && (
                    <a
                      href={rec.driveWebViewLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-3 min-h-[38px] rounded-lg bg-[#1b2025] hover:bg-[#232930] text-[#2DD4DF] font-medium flex items-center gap-1.5 self-start sm:self-auto whitespace-nowrap"
                    >
                      <ExternalLink className="w-3 h-3" />
                      <span>Otwórz na Dysku</span>
                    </a>
                  )}
                </div>
              ))}
            </div>
          </section>
        )}
      </div>

      <ConfirmModal
        isOpen={pendingOverwrite !== null}
        title="Nadpisać wideo na Dysku Google?"
        message={
          pendingOverwrite
            ? `W folderze „Kapi-Studio — Eksporty” istnieje już plik „${pendingOverwrite.item.fileName}”. Czy zastąpić go nowo wyeksportowanym filmem?`
            : ''
        }
        confirmLabel="Nadpisz na Dysku"
        onCancel={() => setPendingOverwrite(null)}
        onConfirm={() => {
          const target = pendingOverwrite;
          setPendingOverwrite(null);
          if (!target) return;
          void (async () => {
            const token = driveToken || (await ensureDriveSession());
            if (!token) return;
            await performDriveUpload(
              target.item,
              target.blob,
              token,
              target.existingFileId
            );
          })();
        }}
      />
    </div>
  );
}
