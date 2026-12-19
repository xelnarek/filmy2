import type { ProjectState } from '../types/project.ts';
import {
  getSoloAudioTrackIds,
  getTotalTimelineDuration
} from './timelineEngine.ts';
import { computeClipFadeGain } from './timelineSnap.ts';
import {
  buildDuckSpeechWindows,
  detectSpeechWindowsFromAudioBuffer,
  scheduleDuckEnvelopeOnGainParam
} from './audioDucking.ts';
import type { SpeechWindow } from './audioExtractor.ts';
import {
  EXPORT_AUDIO_SAMPLE_RATE,
  computeClipAudioWindow,
  computeThumbnailAnchorPoints,
  masterStereoPcm,
  resolveTargetAudioBitrateBps
} from './export/audioMastering.ts';
import { getOrCreateSfxWavUrl } from './sfxLibrary.ts';
import {
  OPFS_FASTSTART_THRESHOLD_BYTES,
  analyzeExportScaling,
  computeCfrTimestampUs,
  computeExportDimensions,
  computeNextRenderTime,
  computeVideoBitrateBps,
  detectPreferredExportFormat,
  estimateExportSizeBytes,
  estimateExportSizeMb,
  formatEtaPl,
  getRenderFrameIntervalMs,
  isOffscreenWorkerExportSupported,
  isWebCodecsEnvironmentAvailable,
  pickH264CodecCandidates,
  selectFastStartMode,
  type ExportAccelerationMode,
  type ExportEnginePreference,
  type ExportFastStartMode,
  type ExportScalingInfo,
  type ExportTelemetry,
  type RenderExportOptions,
  type RenderExportResult
} from './export/exportProfiles.ts';
import {
  composeTimelineFrame,
  createVignetteGradient,
  type ActiveOverlayRenderInput
} from './export/frameComposer.ts';
import { requiresWebglColorPipeline } from './colorPresets.ts';
import type { ParsedCubeLut } from './lutParser.ts';
import { loadParsedLocalLut } from './lutStorage.ts';
import {
  createExportColorGrader,
  type WebglColorGrader
} from './webglColorGrader.ts';
import {
  createManagedMp4Muxer,
  deleteExportTempFile,
  encodeCfrVideoFrame,
  encodePlanarStereoPcm,
  formatAccelerationLabelPl,
  resolveAudioEncoderConfig,
  resolveSoftwareFallbackVideoConfig,
  resolveVideoEncoderConfig,
  waitForVideoEncodeQueue
} from './export/mp4Encoder.ts';
import {
  renderProjectThumbnailToBlob,
  type RenderThumbnailOptions,
  type RenderThumbnailResult
} from './export/thumbnailGenerator.ts';
import {
  checkFastRemuxEligibility,
  tryFastRemuxProject,
  type FastRemuxEligibility
} from './export/remuxFast.ts';
import type {
  ExportWorkerInboundMessage,
  ExportWorkerOutboundMessage,
  WorkerOverlayPayload
} from '../workers/exportWorker.ts';

// Backward-compatible public API re-exports
export {
  OPFS_FASTSTART_THRESHOLD_BYTES,
  analyzeExportScaling,
  checkFastRemuxEligibility,
  computeCfrTimestampUs,
  computeClipAudioWindow,
  computeExportDimensions,
  computeNextRenderTime,
  computeThumbnailAnchorPoints,
  computeVideoBitrateBps,
  deleteExportTempFile,
  detectPreferredExportFormat,
  estimateExportSizeBytes,
  estimateExportSizeMb,
  formatAccelerationLabelPl,
  formatEtaPl,
  getRenderFrameIntervalMs,
  isOffscreenWorkerExportSupported,
  isWebCodecsEnvironmentAvailable,
  pickH264CodecCandidates,
  renderProjectThumbnailToBlob,
  resolveTargetAudioBitrateBps,
  selectFastStartMode
};

export type {
  ExportAccelerationMode,
  ExportEnginePreference,
  ExportFastStartMode,
  ExportScalingInfo,
  ExportTelemetry,
  FastRemuxEligibility,
  RenderExportOptions,
  RenderExportResult,
  RenderThumbnailOptions,
  RenderThumbnailResult
};

const PREVIEW_INTERVAL_MS = 650; // 0.5–1 s cadence saves battery and RAM

function loadImage(src: string, signal?: AbortSignal): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    let settled = false;
    const finish = (result: HTMLImageElement | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      signal?.removeEventListener('abort', handleAbort);
      img.onload = null;
      img.onerror = null;
      if (!result) img.src = '';
      resolve(result);
    };
    const handleAbort = () => finish(null);
    const timeout = window.setTimeout(() => finish(null), 20_000);
    if (signal?.aborted) {
      finish(null);
      return;
    }
    signal?.addEventListener('abort', handleAbort, { once: true });
    img.crossOrigin = 'anonymous';
    img.onload = () => finish(img);
    img.onerror = () => finish(null);
    img.src = src;
  });
}

function loadVideo(src: string, signal?: AbortSignal): Promise<HTMLVideoElement | null> {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    let settled = false;
    const finish = (loaded: boolean) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      signal?.removeEventListener('abort', handleAbort);
      video.onloadeddata = null;
      video.onerror = null;
      if (!loaded) {
        try {
          video.pause();
          video.removeAttribute('src');
          video.load();
        } catch {}
      }
      resolve(loaded ? video : null);
    };
    const handleAbort = () => finish(false);
    const timeout = window.setTimeout(() => finish(video.readyState >= 2), 20_000);
    if (signal?.aborted) {
      finish(false);
      return;
    }
    signal?.addEventListener('abort', handleAbort, { once: true });
    video.crossOrigin = 'anonymous';
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.onloadeddata = () => finish(video.readyState >= 2);
    video.onerror = () => finish(false);
    video.src = src;
    video.load();
  });
}

async function seekVideo(
  video: HTMLVideoElement,
  targetSec: number,
  timeoutMs = 600,
  toleranceSec = 0.04
): Promise<void> {
  if (!Number.isFinite(targetSec)) return;
  const clamped = Math.max(
    0,
    Number.isFinite(video.duration) && video.duration > 0
      ? Math.min(video.duration - 0.02, targetSec)
      : targetSec
  );
  if (Math.abs(video.currentTime - clamped) <= toleranceSec) return;
  await new Promise<void>((res) => {
    let doneFlag = false;
    const done = () => {
      if (doneFlag) return;
      doneFlag = true;
      clearTimeout(timer);
      res();
    };
    const timer = setTimeout(done, timeoutMs);
    video.addEventListener('seeked', done, { once: true });
    try {
      video.currentTime = clamped;
    } catch {
      done();
    }
  });
}

function bitmapToPreviewDataUrl(
  bitmap: ImageBitmap | HTMLCanvasElement,
  scratchCanvas: HTMLCanvasElement
): string | undefined {
  try {
    const srcW = bitmap.width || 1;
    const srcH = bitmap.height || 1;
    const scale = Math.min(1, 220 / Math.max(srcW, srcH));
    const pw = Math.max(48, Math.round(srcW * scale));
    const ph = Math.max(48, Math.round(srcH * scale));
    if (scratchCanvas.width !== pw) scratchCanvas.width = pw;
    if (scratchCanvas.height !== ph) scratchCanvas.height = ph;
    const pCtx = scratchCanvas.getContext('2d', { alpha: false });
    if (!pCtx) return undefined;
    pCtx.drawImage(bitmap, 0, 0, pw, ph);
    return scratchCanvas.toDataURL('image/jpeg', 0.62);
  } catch {
    return undefined;
  }
}

/**
 * Renders the complete timeline using ORIGINAL full-resolution media files (never proxy copies):
 * 1. Optional lossless "Tryb Błysk" MP4 remux (with automatic fallback to WebCodecs on incompatible atoms)
 * 2. Web Worker + OffscreenCanvas WebCodecs H.264/AAC (prefer-hardware → prefer-software, CFR, backpressure, hybrid faststart)
 * 3. Main-thread WebCodecs fallback sharing the exact same frameComposer & mp4Encoder modules
 * 4. MediaRecorder real-time compatibility fallback
 */
export async function renderProjectToVideo(
  project: ProjectState,
  options: RenderExportOptions
): Promise<RenderExportResult> {
  const sortedItems = [...project.timelineItems].sort((a, b) => a.timelineStart - b.timelineStart);
  const totalDuration = getTotalTimelineDuration(sortedItems);

  if (sortedItems.length === 0 || totalDuration <= 0) {
    throw new Error('Oś czasu jest pusta. Dodaj przynajmniej jedno ujęcie przed eksportem.');
  }
  if (options.signal?.aborted) throw new Error('Eksport został anulowany.');

  const emitProgress = (telemetry: ExportTelemetry) => {
    options.onProgress(telemetry.pct, telemetry.statusLabel);
    options.onTelemetry?.(telemetry);
  };

  const warnings: string[] = [];

  // Prevent accidental tab/window close during active render
  const beforeUnloadHandler = (ev: BeforeUnloadEvent) => {
    ev.preventDefault();
    ev.returnValue = 'Trwa eksport filmu. Zamknięcie strony przerwie renderowanie.';
    return ev.returnValue;
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('beforeunload', beforeUnloadHandler);
  }

  type WakeLockHandle = { release: () => Promise<void> };
  let wakeLock: WakeLockHandle | null = null;
  const navWithWake =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & {
          wakeLock?: { request: (type: 'screen') => Promise<WakeLockHandle> };
        })
      : undefined;

  const previewScratchCanvas = document.createElement('canvas');

  try {
    if (navWithWake?.wakeLock?.request) {
      try {
        wakeLock = await navWithWake.wakeLock.request('screen');
      } catch {
        wakeLock = null;
      }
    }

    // 1. Try lossless "Tryb Błysk" first when enabled by the user
    if (options.fastRemux) {
      const remuxResult = await tryFastRemuxProject(project, {
        resolution: options.resolution,
        fps: options.fps,
        includeSubtitles: options.includeSubtitles,
        includeLetterbox: options.includeLetterbox,
        signal: options.signal,
        onProgress: options.onProgress,
        onTelemetry: options.onTelemetry
      });
      if (remuxResult.status === 'success') {
        return {
          blob: remuxResult.blob,
          blobUrl: remuxResult.blobUrl,
          mimeType: 'video/mp4',
          fileExtension: 'mp4',
          durationSec: remuxResult.durationSec,
          width: remuxResult.width,
          height: remuxResult.height,
          warnings,
          engineUsed: 'remux',
          accelerationUsed: 'remux',
          fastStartMode: remuxResult.fastStartMode,
          workerUsed: false,
          opfsTempKey: remuxResult.opfsTempKey
        };
      }
      warnings.push(remuxResult.reason);
      emitProgress({
        pct: 5,
        statusLabel: `${remuxResult.reason}`
      });
    }

    const enginePref: ExportEnginePreference = options.enginePreference ?? 'auto';
    const canTryWebCodecs =
      enginePref !== 'mediarecorder_realtime' && isWebCodecsEnvironmentAvailable();

    if (!canTryWebCodecs) {
      if (typeof MediaRecorder === 'undefined') {
        throw new Error(
          'Ta przeglądarka nie obsługuje nagrywania wideo. Otwórz Kapi-Studio w aktualnym Chrome, Edge lub Safari.'
        );
      }
      if (
        typeof HTMLCanvasElement === 'undefined' ||
        typeof HTMLCanvasElement.prototype.captureStream !== 'function'
      ) {
        throw new Error(
          'Ta przeglądarka nie udostępnia strumienia obrazu Canvas potrzebnego do eksportu.'
        );
      }
      if (typeof MediaStream === 'undefined') {
        throw new Error(
          'Ta przeglądarka nie obsługuje strumieni multimedialnych wymaganych przez eksport.'
        );
      }
    }

    const { width, height } = computeExportDimensions(
      options.resolution,
      project.settings.aspectRatio
    );
    const renderFps = options.fps;
    const videoBitrate = computeVideoBitrateBps(width, height, options.quality);

    emitProgress({
      pct: 4,
      statusLabel: 'Ładowanie czcionek i oryginalnych materiałów wideo...'
    });

    if (typeof document !== 'undefined' && document.fonts?.ready) {
      await Promise.race([
        document.fonts.ready.catch(() => undefined),
        new Promise<void>((r) => setTimeout(r, 1200))
      ]);
    }

    const overlayItems = [...(project.overlayItems || [])].sort(
      (a, b) => a.timelineStart - b.timelineStart
    );
    const clipMap = new Map(project.mediaLibrary.map((clip) => [clip.id, clip]));
    let activeExportLut: ParsedCubeLut | null = null;
    const exportLutMeta = project.settings.lut;
    const exportLutStrength = exportLutMeta?.strength ?? 0;
    if (exportLutMeta && exportLutStrength > 0) {
      activeExportLut = await loadParsedLocalLut(exportLutMeta.id, exportLutMeta.hash);
      if (!activeExportLut) {
        warnings.push(
          `Brak lokalnego pliku LUT (${exportLutMeta.name}) — wyeksportowano z neutralnym kolorem.`
        );
      }
    }
    const needsWebglExportGrading = requiresWebglColorPipeline(
      project.settings.colorGrade,
      activeExportLut ? { strength: exportLutStrength } : null
    );
    const imageCache = new Map<string, HTMLImageElement>();
    const videoCache = new Map<string, HTMLVideoElement>();
    const overlayVideoCache = new Map<string, HTMLVideoElement>();
    const failedSources = new Set<string>();

    const releaseCachedMedia = () => {
      videoCache.forEach((video) => {
        try {
          video.pause();
          video.removeAttribute('src');
          video.load();
        } catch {}
      });
      overlayVideoCache.forEach((video) => {
        try {
          video.pause();
          video.removeAttribute('src');
          video.load();
        } catch {}
      });
      videoCache.clear();
      overlayVideoCache.clear();
      imageCache.clear();
    };

    const throwIfAborted = () => {
      if (options.signal?.aborted) throw new Error('Eksport został anulowany.');
    };

    // Always load ORIGINAL clip.objectUrl — NEVER preview proxy copies!
    const uniqueClipsToLoad = new Map<string, NonNullable<ReturnType<typeof clipMap.get>>>();
    for (const item of sortedItems) {
      throwIfAborted();
      const clip = clipMap.get(item.clipId);
      if (!clip) {
        failedSources.add(`Brak materiału o identyfikatorze ${item.clipId}`);
        continue;
      }
      if (clip.type === 'image' || clip.type === 'video') {
        uniqueClipsToLoad.set(clip.id, clip);
      }
    }
    for (const ov of overlayItems) {
      if (!ov.clipId) continue;
      const clip = clipMap.get(ov.clipId);
      if (!clip) {
        failedSources.add(`Brak nakładki: ${ov.name}`);
        continue;
      }
      if (clip.type === 'image') uniqueClipsToLoad.set(clip.id, clip);
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.style.cssText =
      'position:fixed;left:-9999px;top:0;width:2px;height:2px;pointer-events:none;opacity:0.01;z-index:-1;';
    canvas.setAttribute('aria-hidden', 'true');
    document.body?.appendChild(canvas);

    const blurCanvas = document.createElement('canvas');
    blurCanvas.width = width >= height ? 160 : Math.max(90, Math.round((160 * width) / height));
    blurCanvas.height = height > width ? 160 : Math.max(90, Math.round((160 * height) / width));

    try {
      const clipLoadList = Array.from(uniqueClipsToLoad.values());
      for (let i = 0; i < clipLoadList.length; i += 4) {
        throwIfAborted();
        const batch = clipLoadList.slice(i, i + 4);
        await Promise.all(
          batch.map(async (clip) => {
            const src =
              clip.type === 'video' ? clip.objectUrl : clip.objectUrl || clip.thumbnailUrl;
            if (!src) {
              failedSources.add(clip.name);
              return;
            }
            if (clip.type === 'image') {
              const img = await loadImage(src, options.signal);
              if (img) imageCache.set(clip.id, img);
              else failedSources.add(clip.name);
            } else {
              const vid = await loadVideo(src, options.signal);
              if (vid) videoCache.set(clip.id, vid);
              else failedSources.add(clip.name);
            }
          })
        );
      }

      const videoOverlays = overlayItems.filter((ov) => {
        if (!ov.clipId) return false;
        return clipMap.get(ov.clipId)?.type === 'video';
      });
      for (let i = 0; i < videoOverlays.length; i += 4) {
        throwIfAborted();
        const batch = videoOverlays.slice(i, i + 4);
        await Promise.all(
          batch.map(async (ov) => {
            const clip = ov.clipId ? clipMap.get(ov.clipId) : undefined;
            if (!clip?.objectUrl) {
              failedSources.add(ov.name);
              return;
            }
            const vid = await loadVideo(clip.objectUrl, options.signal);
            if (vid) overlayVideoCache.set(ov.id, vid);
            else failedSources.add(clip.name);
          })
        );
      }

      if (failedSources.size > 0) {
        const names = Array.from(failedSources).slice(0, 4).join(', ');
        const remaining = failedSources.size > 4 ? ` i ${failedSources.size - 4} kolejnych` : '';
        throw new Error(
          `Nie można odczytać materiałów potrzebnych do eksportu: ${names}${remaining}. Sprawdź pliki w Bibliotece i przywróć brakujące źródła.`
        );
      }

      const resolvedAudioTracks = project.audioTracks.map((track) =>
        track.sfxId && !track.objectUrl
          ? { ...track, objectUrl: getOrCreateSfxWavUrl(track.sfxId) }
          : track
      );
      const missingAudioTracks = resolvedAudioTracks.filter(
        (track) => !track.muted && track.duration > 0 && !track.objectUrl
      );
      if (missingAudioTracks.length > 0) {
        const names = missingAudioTracks
          .slice(0, 3)
          .map((track) => track.name)
          .join(', ');
        throw new Error(
          `Nie można odczytać ścieżek audio: ${names}. Przywróć pliki audio w Bibliotece lub wczytaj projekt ponownie z Dysku Google.`
        );
      }

      throwIfAborted();

      const soloAudioTrackIds = getSoloAudioTrackIds(resolvedAudioTracks);
      const hasSoloAudioTracks = soloAudioTrackIds.size > 0;
      const activeVideoItemsWithAudio = hasSoloAudioTracks
        ? []
        : sortedItems.filter((item) => {
            if (item.muted) return false;
            const clip = clipMap.get(item.clipId);
            return Boolean(clip && clip.type === 'video' && clip.hasAudio && clip.objectUrl);
          });
      const activeOverlayVideosWithAudio = hasSoloAudioTracks
        ? []
        : videoOverlays.filter((ov) => {
            if (ov.muted) return false;
            const clip = ov.clipId ? clipMap.get(ov.clipId) : undefined;
            return Boolean(clip && clip.type === 'video' && clip.hasAudio && clip.objectUrl);
          });
      const activeAudioTracks = resolvedAudioTracks.filter(
        (track) =>
          !track.muted &&
          track.duration > 0 &&
          (!hasSoloAudioTracks || soloAudioTrackIds.has(track.id))
      );
      const audioDecodeFailures: string[] = [];
      const shouldMixAudio =
        activeVideoItemsWithAudio.length > 0 ||
        activeOverlayVideosWithAudio.length > 0 ||
        activeAudioTracks.length > 0;

      const decodedAudioCache = new Map<string, AudioBuffer | null>();
      let hasDecodableAudioSources = false;

      if (shouldMixAudio) {
        if (typeof AudioContext === 'undefined' && typeof OfflineAudioContext === 'undefined') {
          throw new Error(
            'Ta przeglądarka nie obsługuje miksowania audio wymaganego przez ten projekt.'
          );
        }
        emitProgress({
          pct: 8,
          statusLabel: 'Dekodowanie dźwięku z filmów i ścieżek audio...'
        });
        const decodeCtx =
          typeof AudioContext !== 'undefined'
            ? new AudioContext()
            : new OfflineAudioContext(2, 48_000, 48_000);
        try {
          const decodeUrl = async (url: string): Promise<AudioBuffer | null> => {
            if (decodedAudioCache.has(url)) return decodedAudioCache.get(url) || null;
            try {
              const resp = await fetch(url, { signal: options.signal });
              if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
              const arrBuf = await resp.arrayBuffer();
              if (options.signal?.aborted) throw new Error('EXPORT_ABORTED');
              const audioBuf = await decodeCtx.decodeAudioData(arrBuf);
              if (options.signal?.aborted) throw new Error('EXPORT_ABORTED');
              decodedAudioCache.set(url, audioBuf);
              return audioBuf;
            } catch (error) {
              if (
                options.signal?.aborted ||
                (error instanceof Error && error.message === 'EXPORT_ABORTED')
              ) {
                throw new Error('Eksport został anulowany.');
              }
              decodedAudioCache.set(url, null);
              return null;
            }
          };

          for (const item of activeVideoItemsWithAudio) {
            const clip = clipMap.get(item.clipId);
            if (clip?.objectUrl) {
              const buffer = await decodeUrl(clip.objectUrl);
              if (!buffer) {
                warnings.push(
                  `Wbudowany dźwięk filmu „${clip.name}” nie został zdekodowany.`
                );
              } else {
                hasDecodableAudioSources = true;
              }
            }
          }
          for (const ov of activeOverlayVideosWithAudio) {
            const clip = ov.clipId ? clipMap.get(ov.clipId) : undefined;
            if (clip?.objectUrl) {
              const buffer = await decodeUrl(clip.objectUrl);
              if (!buffer) {
                warnings.push(`Dźwięk nakładki „${clip.name}” nie został zdekodowany.`);
              } else {
                hasDecodableAudioSources = true;
              }
            }
          }
          for (const track of activeAudioTracks) {
            const buffer = await decodeUrl(track.objectUrl);
            if (!buffer) audioDecodeFailures.push(track.name);
            else hasDecodableAudioSources = true;
          }
        } finally {
          if ('close' in decodeCtx && typeof decodeCtx.close === 'function') {
            await decodeCtx.close().catch(() => {});
          }
        }
      }

      if (audioDecodeFailures.length > 0) {
        const names = Array.from(new Set(audioDecodeFailures)).slice(0, 3).join(', ');
        throw new Error(
          `Nie udało się odczytać dźwięku z: ${names}. Sprawdź kodek pliku audio/wideo i spróbuj ponownie.`
        );
      }

      // Detect V1 acoustic speech windows once from already-decoded buffers for unified ducking
      const clipSpeechMap = new Map<string, SpeechWindow[]>();
      const includeVideoSpeech =
        project.settings.audioDucking && project.settings.duckUnderVideoSpeech !== false;
      const hasActiveMusicTrack = activeAudioTracks.some(
        (t) => t.trackType === 'music' && !t.duckingDisabled
      );
      if (includeVideoSpeech && hasActiveMusicTrack) {
        const analyzedUrls = new Map<string, SpeechWindow[]>();
        for (const item of activeVideoItemsWithAudio) {
          const clip = clipMap.get(item.clipId);
          if (!clip?.objectUrl) continue;
          const buf = decodedAudioCache.get(clip.objectUrl);
          if (!buf) continue;
          let windows = analyzedUrls.get(clip.objectUrl);
          if (!windows) {
            windows = detectSpeechWindowsFromAudioBuffer(buf);
            analyzedUrls.set(clip.objectUrl, windows);
          }
          if (windows.length > 0) {
            clipSpeechMap.set(item.clipId, windows);
          }
        }
      }

      const unifiedSpeechWindows = buildDuckSpeechWindows({
        audioTracks: activeAudioTracks,
        timelineItems: activeVideoItemsWithAudio,
        clipSpeechMap,
        soloTrackIds: soloAudioTrackIds,
        hasSoloAudioTracks,
        includeVideoSpeech,
        maxTimelineDuration: totalDuration
      });

      const scheduleAudioGraphIntoContext = (
        targetCtx: BaseAudioContext,
        destinationNode: AudioNode,
        baseStartTime: number,
        outSources?: AudioBufferSourceNode[]
      ): boolean => {
        let anyScheduled = false;
        const masterGain = targetCtx.createGain();
        masterGain.gain.value = Math.max(0, Math.min(1.5, project.settings.masterVolume ?? 0.9));
        masterGain.connect(destinationNode);

        for (const item of activeVideoItemsWithAudio) {
          const clip = clipMap.get(item.clipId);
          if (!clip?.objectUrl) continue;
          const audioBuf = decodedAudioCache.get(clip.objectUrl) || null;
          if (!audioBuf) continue;

          const audioWin = computeClipAudioWindow({
            sourceDurationSec: audioBuf.duration,
            sourceStartSec: item.sourceStart,
            timelineDurationSec: item.duration,
            speed: item.speed,
            timelineStartSec: item.timelineStart,
            maxTimelineDurationSec: totalDuration
          });
          if (!audioWin) continue;

          anyScheduled = true;
          try {
            const srcNode = targetCtx.createBufferSource();
            srcNode.buffer = audioBuf;
            srcNode.playbackRate.value = audioWin.speed;
            const clipGain = targetCtx.createGain();
            const baseVol = Math.max(0, Math.min(1.5, item.volume ?? 1));
            const startAt = baseStartTime + Math.max(0, item.timelineStart);
            const fadeInRaw = item.fadeIn ?? 0;
            const fadeOutRaw = item.fadeOut ?? 0;
            const fadeInDur =
              fadeInRaw > 0.05 ? Math.min(fadeInRaw, audioWin.timelinePlaySec * 0.45) : 0;
            const fadeOutDur =
              fadeOutRaw > 0.05 ? Math.min(fadeOutRaw, audioWin.timelinePlaySec * 0.45) : 0;

            clipGain.gain.setValueAtTime(
              fadeInDur > 0 ? Math.max(0.0001, baseVol * computeClipFadeGain(item.duration, item.fadeIn, item.fadeOut, 0)) : baseVol,
              startAt
            );
            if (fadeInDur > 0) {
              clipGain.gain.linearRampToValueAtTime(baseVol, startAt + fadeInDur);
            }
            if (fadeOutDur > 0) {
              const fadeStartAt = startAt + audioWin.timelinePlaySec - fadeOutDur;
              clipGain.gain.setValueAtTime(baseVol, Math.max(startAt + fadeInDur, fadeStartAt));
              clipGain.gain.linearRampToValueAtTime(0.0001, startAt + audioWin.timelinePlaySec);
            }

            srcNode.connect(clipGain);
            clipGain.connect(masterGain);
            srcNode.start(startAt, audioWin.startOffsetSec, audioWin.sourceSpanSec);
            outSources?.push(srcNode);
          } catch {}
        }

        for (const ov of activeOverlayVideosWithAudio) {
          const clip = ov.clipId ? clipMap.get(ov.clipId) : undefined;
          if (!clip?.objectUrl) continue;
          const audioBuf = decodedAudioCache.get(clip.objectUrl) || null;
          if (!audioBuf) continue;

          const ovWin = computeClipAudioWindow({
            sourceDurationSec: audioBuf.duration,
            sourceStartSec: ov.sourceStart || 0,
            timelineDurationSec: ov.duration,
            speed: 1,
            timelineStartSec: ov.timelineStart,
            maxTimelineDurationSec: totalDuration
          });
          if (!ovWin) continue;

          anyScheduled = true;
          try {
            const srcNode = targetCtx.createBufferSource();
            srcNode.buffer = audioBuf;
            const ovGain = targetCtx.createGain();
            ovGain.gain.value = Math.max(0, Math.min(1.5, ov.volume ?? 0.8));
            srcNode.connect(ovGain);
            ovGain.connect(masterGain);
            srcNode.start(
              baseStartTime + Math.max(0, ov.timelineStart),
              ovWin.startOffsetSec,
              ovWin.sourceSpanSec
            );
            outSources?.push(srcNode);
          } catch {}
        }

        for (const track of activeAudioTracks) {
          const audioBuf = decodedAudioCache.get(track.objectUrl) || null;
          if (!audioBuf) continue;

          const baseVol = Math.max(0, Math.min(1.5, track.volume ?? 0.85));
          const trackPlayDur = Math.min(
            audioBuf.duration,
            Math.max(0.1, track.duration),
            Math.max(0.1, totalDuration - track.timelineStart)
          );
          if (trackPlayDur <= 0.05) continue;

          anyScheduled = true;
          try {
            const srcNode = targetCtx.createBufferSource();
            srcNode.buffer = audioBuf;
            const fadeGainNode = targetCtx.createGain();
            const duckGainNode = targetCtx.createGain();
            const startAt = baseStartTime + Math.max(0, track.timelineStart);
            fadeGainNode.gain.setValueAtTime(baseVol, startAt);
            duckGainNode.gain.setValueAtTime(1, startAt);

            const fadeInDuration =
              track.fadeIn > 0.05 ? Math.min(track.fadeIn, trackPlayDur * 0.4) : 0;
            const fadeOutDuration =
              track.fadeOut > 0.05 ? Math.min(track.fadeOut, trackPlayDur * 0.4) : 0;
            if (fadeInDuration > 0) {
              fadeGainNode.gain.setValueAtTime(0.001, startAt);
              fadeGainNode.gain.linearRampToValueAtTime(baseVol, startAt + fadeInDuration);
            }
            if (fadeOutDuration > 0) {
              const fadeStart = startAt + trackPlayDur - fadeOutDuration;
              fadeGainNode.gain.setValueAtTime(baseVol, Math.max(startAt + fadeInDuration, fadeStart));
              fadeGainNode.gain.linearRampToValueAtTime(0.001, startAt + trackPlayDur);
            }

            // Isolated ducking GainNode multiplies cleanly with fade in/out (zero ramp collision)
            if (unifiedSpeechWindows.length > 0 && track.trackType === 'music' && !track.duckingDisabled) {
              scheduleDuckEnvelopeOnGainParam({
                gainParam: duckGainNode.gain,
                baseStartTimeSec: baseStartTime,
                track,
                speechWindows: unifiedSpeechWindows,
                settings: project.settings,
                trackPlayDurationSec: trackPlayDur
              });
            }

            srcNode.connect(fadeGainNode);
            fadeGainNode.connect(duckGainNode);
            duckGainNode.connect(masterGain);
            srcNode.start(startAt, 0, trackPlayDur);
            outSources?.push(srcNode);
          } catch {}
        }

        return anyScheduled;
      };

      const targetAudioBitrateBps = resolveTargetAudioBitrateBps(width, height);

      const renderMixedOfflineAudioPcm = async (): Promise<{
        sampleRate: number;
        left: Float32Array;
        right: Float32Array;
      } | null> => {
        if (!hasDecodableAudioSources) return null;
        const sampleRate = EXPORT_AUDIO_SAMPLE_RATE;
        const totalAudioFrames = Math.max(1024, Math.ceil(totalDuration * sampleRate));
        // Pass 1: Mix & resample all tracks to 48 kHz stereo via OfflineAudioContext
        const offlineAudioCtx = new OfflineAudioContext(2, totalAudioFrames, sampleRate);
        const anyAudio = scheduleAudioGraphIntoContext(
          offlineAudioCtx,
          offlineAudioCtx.destination,
          0
        );
        if (!anyAudio) return null;
        const mixedBuf = await offlineAudioCtx.startRendering();
        const left = mixedBuf.getChannelData(0).slice();
        const right =
          mixedBuf.numberOfChannels > 1 ? mixedBuf.getChannelData(1).slice() : left.slice();

        // Pass 2: K-weighted loudness measurement (-14 LUFS, max +9 dB, silence gate) + soft limiter (-1 dBTP)
        const autoNormalizeLoudness = project.settings.autoNormalizeLoudness !== false;
        emitProgress({
          pct: 14,
          statusLabel: autoNormalizeLoudness
            ? 'Normalizacja głośności (-14 LUFS) i limiter -1 dBTP...'
            : 'Zabezpieczenie szczytów (limiter -1 dBTP)...',
          fastStartMode: preferredFastStartMode
        });
        masterStereoPcm(left, right, sampleRate, {
          autoNormalizeLoudness
        });

        return { sampleRate, left, right };
      };

      const estimatedBytes = estimateExportSizeBytes(
        totalDuration,
        width,
        height,
        options.quality,
        hasDecodableAudioSources
      );
      const preferredFastStartMode = selectFastStartMode(estimatedBytes);

      const firstItem = sortedItems[0];
      const firstClip = firstItem ? clipMap.get(firstItem.clipId) : undefined;
      if (firstItem && firstClip?.type === 'video') {
        const firstVid = videoCache.get(firstClip.id);
        if (firstVid) await seekVideo(firstVid, firstItem.sourceStart, 1000);
      }

      const resolveSceneInputsAt = async (
        t: number,
        deterministicOffline: boolean
      ): Promise<{
        activeItem: (typeof sortedItems)[number] | null;
        activeClipType: 'video' | 'image' | 'audio' | null;
        activeSource?: HTMLImageElement | HTMLVideoElement;
        activeSourceWidth: number;
        activeSourceHeight: number;
        overlays: ActiveOverlayRenderInput[];
        subtitles: typeof project.textLayers;
      }> => {
        const safeT = Math.max(0, Math.min(totalDuration - 0.0005, t));
        const activeIndex = sortedItems.findIndex(
          (i) => safeT >= i.timelineStart && safeT < i.timelineStart + i.duration
        );
        const activeItem =
          activeIndex >= 0 ? sortedItems[activeIndex] : sortedItems[sortedItems.length - 1];
        const clip = activeItem ? clipMap.get(activeItem.clipId) : undefined;

        let activeSource: HTMLImageElement | HTMLVideoElement | undefined;
        let activeSourceWidth = width;
        let activeSourceHeight = height;

        if (activeItem && clip) {
          const itemOffset = Math.max(
            0,
            Math.min(activeItem.duration, safeT - activeItem.timelineStart)
          );
          if (clip.type === 'image') {
            const img = imageCache.get(clip.id);
            if (img) {
              activeSource = img;
              activeSourceWidth = img.naturalWidth || width;
              activeSourceHeight = img.naturalHeight || height;
            }
          } else if (clip.type === 'video') {
            const vid = videoCache.get(clip.id);
            if (vid) {
              const speed = Math.max(0.25, Math.min(4, activeItem.speed || 1));
              const clipDurLimit =
                Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration - 0.03 : Infinity;
              const targetSourceTime = Math.min(
                clipDurLimit,
                activeItem.sourceStart + itemOffset * speed
              );
              if (deterministicOffline) {
                if (!vid.paused) {
                  try {
                    vid.pause();
                  } catch {}
                }
                vid.muted = true;
                await seekVideo(vid, targetSourceTime, 650, 0.012);
              }
              activeSource = vid;
              activeSourceWidth = vid.videoWidth || width;
              activeSourceHeight = vid.videoHeight || height;
            }
          }
        }

        const overlays: ActiveOverlayRenderInput[] = [];
        for (const ov of overlayItems) {
          const ovEnd = ov.timelineStart + ov.duration;
          const isOvActive = safeT >= ov.timelineStart && safeT < ovEnd;
          const ovVid = overlayVideoCache.get(ov.id);
          if (!isOvActive) {
            if (ovVid && !ovVid.paused) {
              try {
                ovVid.pause();
              } catch {}
            }
            continue;
          }
          const ovElapsed = Math.max(0, safeT - ov.timelineStart);
          let ovSource: HTMLImageElement | HTMLVideoElement | undefined;
          if (ov.clipId) {
            const ovClip = clipMap.get(ov.clipId);
            if (ovClip?.type === 'image') {
              ovSource = imageCache.get(ovClip.id);
            } else if (ovClip?.type === 'video' && ovVid) {
              const clipDurLimit =
                Number.isFinite(ovVid.duration) && ovVid.duration > 0
                  ? ovVid.duration - 0.03
                  : Infinity;
              const targetTime = Math.min(clipDurLimit, (ov.sourceStart || 0) + ovElapsed);
              if (deterministicOffline) {
                if (!ovVid.paused) {
                  try {
                    ovVid.pause();
                  } catch {}
                }
                ovVid.muted = true;
                await seekVideo(ovVid, targetTime, 450, 0.012);
              }
              ovSource = ovVid;
            }
          }
          overlays.push({ overlay: ov, elapsedSec: ovElapsed, source: ovSource });
        }

        const subtitles = options.includeSubtitles
          ? project.textLayers.filter(
              (tl) => safeT >= tl.timelineStart && safeT < tl.timelineStart + tl.duration
            )
          : [];

        return {
          activeItem: activeItem || null,
          activeClipType: clip?.type || null,
          activeSource,
          activeSourceWidth,
          activeSourceHeight,
          overlays,
          subtitles
        };
      };

      // 2. WebCodecs Offline Pipeline (Worker + OffscreenCanvas first, clean main-thread fallback)
      if (canTryWebCodecs) {
        const totalFrames = Math.max(1, Math.ceil(totalDuration * renderFps));

        // 2a. Try OffscreenCanvas Web Worker pipeline so UI never freezes
        if (isOffscreenWorkerExportSupported()) {
          let worker: Worker | null = null;
          let workerAbortListener: (() => void) | null = null;
          try {
            emitProgress({
              pct: 10,
              statusLabel: 'Uruchamianie silnika eksportu w tle (OffscreenCanvas)...',
              fastStartMode: preferredFastStartMode
            });

            worker = new Worker(new URL('../workers/exportWorker.ts', import.meta.url), {
              type: 'module'
            });

            let readyResolve: ((msg: { acceleration: 'hardware' | 'software'; fastStartMode: ExportFastStartMode } | null) => void) | null = null;
            let doneResolve: ((msg: Extract<ExportWorkerOutboundMessage, { type: 'done' }>) => void) | null = null;
            let doneReject: ((err: Error) => void) | null = null;
            let workerFatalError: Error | null = null;
            let activeAccel: ExportAccelerationMode = 'hardware';
            let activeFastStart: ExportFastStartMode = preferredFastStartMode;
            let lastPreviewDataUrl: string | undefined;

            const readyPromise = new Promise<{ acceleration: 'hardware' | 'software'; fastStartMode: ExportFastStartMode } | null>((res) => {
              readyResolve = res;
            });
            const donePromise = new Promise<Extract<ExportWorkerOutboundMessage, { type: 'done' }>>((res, rej) => {
              doneResolve = res;
              doneReject = rej;
            });
            void donePromise.catch(() => {});

            worker.onmessage = (ev: MessageEvent<ExportWorkerOutboundMessage>) => {
              const msg = ev.data;
              if (msg.type === 'ready') {
                activeAccel = msg.acceleration;
                activeFastStart = msg.fastStartMode;
                readyResolve?.({ acceleration: msg.acceleration, fastStartMode: msg.fastStartMode });
                readyResolve = null;
              } else if (msg.type === 'unsupported') {
                readyResolve?.(null);
                readyResolve = null;
              } else if (msg.type === 'progress') {
                if (msg.previewBitmap) {
                  try {
                    const url = bitmapToPreviewDataUrl(msg.previewBitmap, previewScratchCanvas);
                    if (url) lastPreviewDataUrl = url;
                  } finally {
                    msg.previewBitmap.close();
                  }
                }
                const pct = Math.min(97, Math.round(16 + ((msg.frameIndex + 1) / msg.totalFrames) * 81));
                const approxBytes =
                  msg.bytesWritten > 0
                    ? msg.bytesWritten
                    : Math.round(estimatedBytes * ((msg.frameIndex + 1) / msg.totalFrames));
                emitProgress({
                  pct,
                  statusLabel: `Render ${renderFps} FPS · klatka ${msg.frameIndex + 1}/${msg.totalFrames}`,
                  renderFps: msg.renderFps,
                  etaSeconds: msg.etaSeconds,
                  bytesWritten: approxBytes,
                  fastStartMode: msg.fastStartMode,
                  acceleration: msg.acceleration,
                  frameIndex: msg.frameIndex + 1,
                  totalFrames: msg.totalFrames,
                  ...(lastPreviewDataUrl ? { previewDataUrl: lastPreviewDataUrl } : {})
                });
              } else if (msg.type === 'done') {
                doneResolve?.(msg);
              } else if (msg.type === 'error') {
                const err = new Error(msg.aborted ? 'Eksport został anulowany.' : msg.message);
                workerFatalError = err;
                if (readyResolve) {
                  readyResolve(null);
                  readyResolve = null;
                }
                doneReject?.(err);
              }
            };
            worker.onerror = () => {
              const err = new Error('Nie można uruchomić workera eksportu.');
              workerFatalError = err;
              if (readyResolve) {
                readyResolve(null);
                readyResolve = null;
              }
              doneReject?.(err);
            };

            workerAbortListener = () => {
              worker?.postMessage({ type: 'abort' } satisfies ExportWorkerInboundMessage);
            };
            options.signal?.addEventListener('abort', workerAbortListener, { once: true });

            worker.postMessage({
              type: 'init',
              width,
              height,
              fps: renderFps,
              bitrate: videoBitrate,
              audioBitrateBps: targetAudioBitrateBps,
              totalFrames,
              hasAudio: hasDecodableAudioSources,
              preferredFastStartMode,
              globalColorGrade: project.settings.colorGrade,
              defaultFitMode: project.settings.fitMode,
              includeSubtitles: options.includeSubtitles,
              includeLetterbox: options.includeLetterbox,
              letterbox: project.settings.letterbox,
              watermarkText: project.settings.watermarkText || '',
              lut: activeExportLut,
              lutStrength: exportLutStrength
            } satisfies ExportWorkerInboundMessage);

            const readyInfo = await readyPromise;
            if (readyInfo && !workerFatalError) {
              throwIfAborted();

              if (hasDecodableAudioSources) {
                emitProgress({
                  pct: 12,
                  statusLabel: 'Miksowanie dźwięku offline (48 kHz AAC)...',
                  fastStartMode: readyInfo.fastStartMode,
                  acceleration: readyInfo.acceleration
                });
                const pcm = await renderMixedOfflineAudioPcm();
                throwIfAborted();
                if (pcm) {
                  worker.postMessage(
                    {
                      type: 'audio',
                      sampleRate: pcm.sampleRate,
                      left: pcm.left,
                      right: pcm.right
                    } satisfies ExportWorkerInboundMessage,
                    [pcm.left.buffer, pcm.right.buffer]
                  );
                }
              }

              let lastPreviewEmitPerf = 0;
              for (let frameIdx = 0; frameIdx < totalFrames; frameIdx++) {
                throwIfAborted();
                if (workerFatalError) throw workerFatalError;

                const simT = Math.min(totalDuration - 0.0005, frameIdx / renderFps);
                const scene = await resolveSceneInputsAt(simT, true);

                const transferables: Transferable[] = [];
                let activeBitmap: ImageBitmap | undefined;
                if (scene.activeSource) {
                  activeBitmap = await createImageBitmap(scene.activeSource);
                  transferables.push(activeBitmap);
                }

                const workerOverlays: WorkerOverlayPayload[] = [];
                for (const ov of scene.overlays) {
                  let ovBitmap: ImageBitmap | undefined;
                  if (ov.source) {
                    ovBitmap = await createImageBitmap(ov.source);
                    transferables.push(ovBitmap);
                  }
                  workerOverlays.push({
                    overlay: ov.overlay,
                    elapsedSec: ov.elapsedSec,
                    bitmap: ovBitmap
                  });
                }

                const nowPerf = performance.now();
                const emitPreview =
                  nowPerf - lastPreviewEmitPerf >= PREVIEW_INTERVAL_MS ||
                  frameIdx === 0 ||
                  frameIdx === totalFrames - 1;
                if (emitPreview) lastPreviewEmitPerf = nowPerf;

                worker.postMessage(
                  {
                    type: 'frame',
                    frameIndex: frameIdx,
                    timeSec: simT,
                    activeItem: scene.activeItem,
                    activeClipType: scene.activeClipType,
                    activeBitmap,
                    activeSourceWidth: scene.activeSourceWidth,
                    activeSourceHeight: scene.activeSourceHeight,
                    overlays: workerOverlays,
                    subtitles: scene.subtitles,
                    emitPreview
                  } satisfies ExportWorkerInboundMessage,
                  transferables
                );

                // Pace feeding slightly so main thread stays responsive & doesn't queue unbounded bitmaps
                if (frameIdx % 2 === 0) {
                  await new Promise((r) => setTimeout(r, 0));
                }
              }

              throwIfAborted();
              emitProgress({
                pct: 98,
                statusLabel:
                  activeFastStart === 'opfs-stream'
                    ? 'Finalizowanie strumienia MP4 (OPFS)...'
                    : 'Pakowanie MP4 (Fast-Start)...',
                fastStartMode: activeFastStart,
                acceleration: activeAccel
              });
              worker.postMessage({ type: 'finalize' } satisfies ExportWorkerInboundMessage);

              const finished = await donePromise;
              const blobUrl = URL.createObjectURL(finished.blob);
              emitProgress({
                pct: 100,
                statusLabel: 'Eksport MP4 zakończony pomyślnie',
                bytesWritten: finished.bytesWritten,
                fastStartMode: finished.fastStartMode,
                acceleration: finished.acceleration,
                frameIndex: totalFrames,
                totalFrames,
                ...(lastPreviewDataUrl ? { previewDataUrl: lastPreviewDataUrl } : {})
              });
              return {
                blob: finished.blob,
                blobUrl,
                mimeType: 'video/mp4',
                fileExtension: 'mp4',
                durationSec: totalDuration,
                width,
                height,
                warnings: Array.from(new Set(warnings)),
                engineUsed: 'webcodecs',
                accelerationUsed: finished.acceleration,
                fastStartMode: finished.fastStartMode,
                workerUsed: true,
                opfsTempKey: finished.opfsTempKey
              };
            }
          } catch (workerErr) {
            if (
              options.signal?.aborted ||
              (workerErr instanceof Error && workerErr.message.includes('anulowany'))
            ) {
              throw new Error('Eksport został anulowany.');
            }
            // Fall through smoothly to main-thread WebCodecs using the exact same modules
          } finally {
            if (workerAbortListener) {
              options.signal?.removeEventListener('abort', workerAbortListener);
            }
            if (worker) {
              try {
                worker.terminate();
              } catch {}
            }
          }
        }

        // 2b. Clean Main-Thread WebCodecs Fallback (prefer-hardware → prefer-software)
        try {
          const videoChoice = await resolveVideoEncoderConfig(
            width,
            height,
            renderFps,
            videoBitrate
          );
          const audioConfig = hasDecodableAudioSources
            ? await resolveAudioEncoderConfig({
                width,
                height,
                bitrateBps: targetAudioBitrateBps
              })
            : null;

          if (videoChoice && (!hasDecodableAudioSources || audioConfig)) {
            const ctx =
              canvas.getContext('2d', { alpha: false, desynchronized: true }) ||
              canvas.getContext('2d');
            if (!ctx) throw new Error('Nie można zainicjalizować kontekstu Canvas 2D.');
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
            const blurCtx = blurCanvas.getContext('2d', { alpha: false });
            if (blurCtx) blurCtx.imageSmoothingEnabled = true;
            const vignetteGradient = createVignetteGradient(
              ctx,
              width,
              height,
              project.settings.colorGrade.vignette
            );
            const mainColorGrader: WebglColorGrader | null = needsWebglExportGrading
              ? createExportColorGrader()
              : null;

            const managedMuxer = await createManagedMp4Muxer({
              width,
              height,
              fps: renderFps,
              hasAudio: Boolean(audioConfig),
              preferredFastStartMode
            });

            let encoderFatalError: Error | null = null;
            let activeAccel: 'hardware' | 'software' = videoChoice.acceleration;

            const makeVideoEncoder = (cfg: VideoEncoderConfig) => {
              const enc = new VideoEncoder({
                output: (chunk, meta) => managedMuxer.muxer.addVideoChunk(chunk, meta),
                error: (err) => {
                  encoderFatalError = err instanceof Error ? err : new Error(String(err));
                }
              });
              enc.configure(cfg);
              return enc;
            };

            let videoEncoder: VideoEncoder;
            try {
              videoEncoder = makeVideoEncoder(videoChoice.config);
            } catch (cfgErr) {
              if (videoChoice.acceleration === 'hardware') {
                const sw = await resolveSoftwareFallbackVideoConfig(
                  width,
                  height,
                  renderFps,
                  videoBitrate
                );
                if (!sw) throw cfgErr;
                activeAccel = 'software';
                videoEncoder = makeVideoEncoder(sw.config);
              } else {
                throw cfgErr;
              }
            }

            let audioEncoder: AudioEncoder | null = null;
            if (audioConfig && hasDecodableAudioSources) {
              audioEncoder = new AudioEncoder({
                output: (chunk, meta) => managedMuxer.muxer.addAudioChunk(chunk, meta),
                error: (err) => {
                  encoderFatalError = err instanceof Error ? err : new Error(String(err));
                }
              });
              audioEncoder.configure(audioConfig);
            }

            try {
              emitProgress({
                pct: 10,
                statusLabel: `Szybkie renderowanie offline (${formatAccelerationLabelPl(activeAccel)})...`,
                fastStartMode: managedMuxer.fastStartMode,
                acceleration: activeAccel
              });

              if (audioEncoder) {
                emitProgress({
                  pct: 12,
                  statusLabel: 'Miksowanie dźwięku offline (48 kHz AAC)...',
                  fastStartMode: managedMuxer.fastStartMode,
                  acceleration: activeAccel
                });
                const pcm = await renderMixedOfflineAudioPcm();
                if (pcm) {
                  await encodePlanarStereoPcm({
                    encoder: audioEncoder,
                    left: pcm.left,
                    right: pcm.right,
                    sampleRate: pcm.sampleRate,
                    isAborted: () => Boolean(options.signal?.aborted),
                    getFatalError: () => encoderFatalError
                  });
                }
                await audioEncoder.flush();
                audioEncoder.close();
                audioEncoder = null;
              }

              const gopInterval = Math.max(15, renderFps * 2);
              const startPerf = performance.now();
              let lastPreviewEmitPerf = 0;
              let lastPreviewDataUrl: string | undefined;

              for (let frameIdx = 0; frameIdx < totalFrames; frameIdx++) {
                throwIfAborted();
                if (encoderFatalError) throw encoderFatalError;

                await waitForVideoEncodeQueue(
                  videoEncoder,
                  () => Boolean(options.signal?.aborted),
                  () => encoderFatalError,
                  6
                );

                const simT = Math.min(totalDuration - 0.0005, frameIdx / renderFps);
                const scene = await resolveSceneInputsAt(simT, true);

                composeTimelineFrame(ctx, {
                  timeSec: simT,
                  width,
                  height,
                  activeItem: scene.activeItem,
                  activeClipType: scene.activeClipType,
                  activeSource: scene.activeSource,
                  activeSourceWidth: scene.activeSourceWidth,
                  activeSourceHeight: scene.activeSourceHeight,
                  globalColorGrade: project.settings.colorGrade,
                  defaultFitMode: project.settings.fitMode,
                  overlays: scene.overlays,
                  subtitles: scene.subtitles,
                  includeSubtitles: options.includeSubtitles,
                  includeLetterbox: options.includeLetterbox,
                  letterbox: project.settings.letterbox,
                  watermarkText: project.settings.watermarkText || '',
                  blurCanvas,
                  blurCtx,
                  vignetteGradient,
                  colorGrader: mainColorGrader,
                  lut: activeExportLut,
                  lutStrength: exportLutStrength
                });

                encodeCfrVideoFrame({
                  encoder: videoEncoder,
                  source: canvas,
                  frameIndex: frameIdx,
                  fps: renderFps,
                  gopInterval
                });

                const nowPerf = performance.now();
                const shouldPreview =
                  nowPerf - lastPreviewEmitPerf >= PREVIEW_INTERVAL_MS ||
                  frameIdx === 0 ||
                  frameIdx === totalFrames - 1;
                if (shouldPreview) {
                  lastPreviewEmitPerf = nowPerf;
                  lastPreviewDataUrl = bitmapToPreviewDataUrl(canvas, previewScratchCanvas);
                }

                if (shouldPreview || frameIdx % 4 === 0 || frameIdx === totalFrames - 1) {
                  const elapsedSec = Math.max(0.05, (nowPerf - startPerf) / 1000);
                  const doneCount = frameIdx + 1;
                  const rFps = doneCount / elapsedSec;
                  const eta = rFps > 0 ? Math.max(0, totalFrames - doneCount) / rFps : 0;
                  const approxBytes =
                    managedMuxer.getBytesWritten() > 0
                      ? managedMuxer.getBytesWritten()
                      : Math.round(estimatedBytes * (doneCount / totalFrames));
                  const pct = Math.min(97, Math.round(16 + (doneCount / totalFrames) * 81));
                  emitProgress({
                    pct,
                    statusLabel: `Render ${renderFps} FPS · klatka ${doneCount}/${totalFrames}`,
                    renderFps: rFps,
                    etaSeconds: eta,
                    bytesWritten: approxBytes,
                    fastStartMode: managedMuxer.fastStartMode,
                    acceleration: activeAccel,
                    frameIndex: doneCount,
                    totalFrames,
                    ...(lastPreviewDataUrl ? { previewDataUrl: lastPreviewDataUrl } : {})
                  });
                  await new Promise((r) => setTimeout(r, 0));
                }
              }

              if (encoderFatalError) throw encoderFatalError;
              emitProgress({
                pct: 98,
                statusLabel:
                  managedMuxer.fastStartMode === 'opfs-stream'
                    ? 'Finalizowanie strumienia MP4 (OPFS)...'
                    : 'Pakowanie MP4 (Fast-Start)...',
                fastStartMode: managedMuxer.fastStartMode,
                acceleration: activeAccel
              });
              await videoEncoder.flush();
              videoEncoder.close();
              const blob = await managedMuxer.finalizeToBlob();
              if (blob.size === 0) throw new Error('Wygenerowany plik MP4 jest pusty.');
              const blobUrl = URL.createObjectURL(blob);
              emitProgress({
                pct: 100,
                statusLabel: 'Eksport MP4 zakończony pomyślnie',
                bytesWritten: blob.size,
                fastStartMode: managedMuxer.fastStartMode,
                acceleration: activeAccel,
                frameIndex: totalFrames,
                totalFrames,
                ...(lastPreviewDataUrl ? { previewDataUrl: lastPreviewDataUrl } : {})
              });
              return {
                blob,
                blobUrl,
                mimeType: 'video/mp4',
                fileExtension: 'mp4',
                durationSec: totalDuration,
                width,
                height,
                warnings: Array.from(new Set(warnings)),
                engineUsed: 'webcodecs',
                accelerationUsed: activeAccel,
                fastStartMode: managedMuxer.fastStartMode,
                workerUsed: false,
                opfsTempKey: managedMuxer.opfsTempKey
              };
            } catch (innerErr) {
              await managedMuxer.abortCleanup().catch(() => {});
              throw innerErr;
            } finally {
              try {
                if (videoEncoder.state !== 'closed') videoEncoder.close();
              } catch {}
              try {
                if (audioEncoder && audioEncoder.state !== 'closed') audioEncoder.close();
              } catch {}
              try {
                mainColorGrader?.dispose();
              } catch {}
            }
          }
        } catch (wcErr) {
          if (
            options.signal?.aborted ||
            (wcErr instanceof Error && wcErr.message.includes('anulowany'))
          ) {
            throw wcErr;
          }
          if (enginePref === 'webcodecs_offline') {
            throw wcErr instanceof Error
              ? wcErr
              : new Error('Eksport WebCodecs nie powiódł się na tym urządzeniu.');
          }
          emitProgress({
            pct: 10,
            statusLabel: 'Przełączanie na tryb zgodności (MediaRecorder)...',
            acceleration: 'mediarecorder'
          });
        }
      }

      // 3. Compatibility Real-Time Pipeline (MediaRecorder + live WebAudio)
      if (
        typeof MediaRecorder === 'undefined' ||
        typeof canvas.captureStream !== 'function' ||
        typeof MediaStream === 'undefined'
      ) {
        throw new Error('Ta przeglądarka nie obsługuje nagrywania wideo MediaRecorder.');
      }

      const ctx =
        canvas.getContext('2d', { alpha: false, desynchronized: true }) || canvas.getContext('2d');
      if (!ctx) throw new Error('Nie można zainicjalizować kontekstu Canvas 2D.');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      const blurCtx = blurCanvas.getContext('2d', { alpha: false });
      if (blurCtx) blurCtx.imageSmoothingEnabled = true;
      const vignetteGradient = createVignetteGradient(
        ctx,
        width,
        height,
        project.settings.colorGrade.vignette
      );

      let audioCtx: AudioContext | null = null;
      let audioDestNode: MediaStreamAudioDestinationNode | null = null;
      const audioSources: AudioBufferSourceNode[] = [];
      const combinedTracks: MediaStreamTrack[] = [];

      let videoStream: MediaStream;
      try {
        videoStream = canvas.captureStream(0);
      } catch {
        videoStream = canvas.captureStream(renderFps);
      }
      const activeVideoTrack = videoStream.getVideoTracks()[0] as
        | (MediaStreamTrack & { requestFrame?: () => void })
        | undefined;
      videoStream.getVideoTracks().forEach((tr) => combinedTracks.push(tr));

      let hasMixedAudio = false;
      if (hasDecodableAudioSources && typeof AudioContext !== 'undefined') {
        audioCtx = new AudioContext();
        if (audioCtx.state === 'suspended') await audioCtx.resume().catch(() => {});
        audioDestNode = audioCtx.createMediaStreamDestination();
        if (audioCtx.state !== 'running') await audioCtx.resume().catch(() => {});
        if (audioCtx.state !== 'running') {
          await audioCtx.close().catch(() => {});
          combinedTracks.forEach((t) => t.stop());
          throw new Error(
            'Przeglądarka nie uruchomiła miksera audio. Sprawdź uprawnienia i ponów eksport.'
          );
        }
        audioDestNode.stream.getAudioTracks().forEach((tr) => combinedTracks.push(tr));
        hasMixedAudio = true;
      }

      const finalStream = new MediaStream(combinedTracks);
      const preferred = detectPreferredExportFormat(hasMixedAudio);
      const chunks: BlobPart[] = [];
      let totalChunkBytes = 0;

      let recorder: MediaRecorder;
      try {
        recorder = new MediaRecorder(finalStream, {
          mimeType: MediaRecorder.isTypeSupported(preferred.mimeType) ? preferred.mimeType : undefined,
          videoBitsPerSecond: videoBitrate,
          ...(hasMixedAudio ? { audioBitsPerSecond: 192_000 } : {})
        });
      } catch {
        recorder = new MediaRecorder(finalStream, {
          mimeType: MediaRecorder.isTypeSupported(preferred.mimeType) ? preferred.mimeType : undefined
        });
      }

      const actualMimeType = recorder.mimeType || preferred.mimeType;
      const actualFileExtension = actualMimeType.includes('mp4')
        ? 'mp4'
        : actualMimeType.includes('webm')
          ? 'webm'
          : preferred.ext;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          chunks.push(ev.data);
          totalChunkBytes += ev.data.size;
        }
      };

      const stopPromise = new Promise<Blob>((resolve, reject) => {
        recorder.onstop = () => resolve(new Blob(chunks, { type: actualMimeType }));
        recorder.onerror = () => reject(new Error('Błąd kodera wideo podczas zapisu strumienia.'));
      });
      void stopPromise.catch(() => {});

      const mrColorGrader: WebglColorGrader | null = needsWebglExportGrading
        ? createExportColorGrader()
        : null;

      const drawRealtimeFrame = async (t: number) => {
        const scene = await resolveSceneInputsAt(t, true);
        composeTimelineFrame(ctx, {
          timeSec: t,
          width,
          height,
          activeItem: scene.activeItem,
          activeClipType: scene.activeClipType,
          activeSource: scene.activeSource,
          activeSourceWidth: scene.activeSourceWidth,
          activeSourceHeight: scene.activeSourceHeight,
          globalColorGrade: project.settings.colorGrade,
          defaultFitMode: project.settings.fitMode,
          overlays: scene.overlays,
          subtitles: scene.subtitles,
          includeSubtitles: options.includeSubtitles,
          includeLetterbox: options.includeLetterbox,
          letterbox: project.settings.letterbox,
          watermarkText: project.settings.watermarkText || '',
          blurCanvas,
          blurCtx,
          vignetteGradient,
          colorGrader: mrColorGrader,
          lut: activeExportLut,
          lutStrength: exportLutStrength
        });
      };

      try {
        await drawRealtimeFrame(0);
        const recorderStarted = new Promise<void>((resolve) => {
          recorder.addEventListener('start', () => resolve(), { once: true });
          window.setTimeout(resolve, 800);
        });
        recorder.start(250);
        activeVideoTrack?.requestFrame?.();
        await Promise.race([
          recorderStarted,
          (async () => {
            for (let i = 0; i < 12 && recorder.state === 'recording'; i++) {
              await new Promise((r) => setTimeout(r, 40));
              activeVideoTrack?.requestFrame?.();
            }
          })()
        ]);

        let audioAnchorTime = 0;
        if (hasMixedAudio && audioCtx && audioDestNode) {
          if (audioCtx.state === 'suspended') await audioCtx.resume().catch(() => {});
          audioAnchorTime = audioCtx.currentTime + 0.04;
          scheduleAudioGraphIntoContext(audioCtx, audioDestNode, audioAnchorTime, audioSources);
        }

        const frameIntervalMs = getRenderFrameIntervalMs(renderFps);
        let simT = 0;
        let lastPerf = performance.now();
        let lastProgressAt = 0;
        let lastPreviewAt = 0;
        let lastPreviewDataUrl: string | undefined;

        while (simT < totalDuration - 0.001) {
          throwIfAborted();
          await new Promise((r) =>
            setTimeout(r, Math.max(4, Math.min(28, frameIntervalMs * 0.75)))
          );
          throwIfAborted();
          const nowPerf = performance.now();
          const rawStepSec = Math.max(0.001, (nowPerf - lastPerf) / 1000);
          lastPerf = nowPerf;
          const audioElapsedSec =
            hasMixedAudio && audioCtx ? Math.max(0, audioCtx.currentTime - audioAnchorTime) : 0;

          simT = computeNextRenderTime({
            hasMixedAudio,
            audioElapsedSec,
            currentSimTime: simT,
            rawStepSec,
            frameIntervalMs,
            totalDuration
          });

          await drawRealtimeFrame(Math.min(totalDuration - 0.001, simT));
          activeVideoTrack?.requestFrame?.();

          if (nowPerf - lastPreviewAt >= PREVIEW_INTERVAL_MS) {
            lastPreviewAt = nowPerf;
            lastPreviewDataUrl = bitmapToPreviewDataUrl(canvas, previewScratchCanvas);
          }

          if (nowPerf - lastProgressAt >= 180 || simT >= totalDuration - 0.01) {
            lastProgressAt = nowPerf;
            const pct = Math.min(96, Math.round(12 + (simT / totalDuration) * 84));
            emitProgress({
              pct,
              statusLabel: `Nagrywanie ${renderFps} FPS (tryb zgodności)...`,
              etaSeconds: Math.max(0, totalDuration - simT),
              bytesWritten: totalChunkBytes,
              acceleration: 'mediarecorder',
              ...(lastPreviewDataUrl ? { previewDataUrl: lastPreviewDataUrl } : {})
            });
          }
        }

        await drawRealtimeFrame(Math.max(0, totalDuration - 0.01));
        activeVideoTrack?.requestFrame?.();
        await new Promise((r) => setTimeout(r, 180));
        throwIfAborted();

        emitProgress({
          pct: 98,
          statusLabel: 'Finalizowanie pliku wideo...',
          bytesWritten: totalChunkBytes,
          acceleration: 'mediarecorder'
        });
        if (recorder.state === 'recording') {
          try {
            recorder.requestData();
          } catch {}
          recorder.stop();
        }

        const blob = await stopPromise;
        if (blob.size === 0) throw new Error('Wygenerowany plik wideo jest pusty.');
        const blobUrl = URL.createObjectURL(blob);
        emitProgress({
          pct: 100,
          statusLabel: 'Eksport zakończony pomyślnie',
          bytesWritten: blob.size,
          acceleration: 'mediarecorder'
        });
        return {
          blob,
          blobUrl,
          mimeType: actualMimeType,
          fileExtension: actualFileExtension,
          durationSec: totalDuration,
          width,
          height,
          warnings: Array.from(new Set(warnings)),
          engineUsed: 'mediarecorder',
          accelerationUsed: 'mediarecorder',
          workerUsed: false
        };
      } finally {
        if (recorder.state === 'recording') {
          try {
            recorder.stop();
          } catch {}
        }
        audioSources.forEach((s) => {
          try {
            s.stop();
          } catch {}
        });
        if (audioCtx) await audioCtx.close().catch(() => {});
        combinedTracks.forEach((tr) => tr.stop());
        try {
          mrColorGrader?.dispose();
        } catch {}
      }
    } finally {
      releaseCachedMedia();
      blurCanvas.width = 0;
      blurCanvas.height = 0;
      canvas.width = 0;
      canvas.height = 0;
      canvas.remove();
    }
  } finally {
    previewScratchCanvas.width = 0;
    previewScratchCanvas.height = 0;
    if (typeof window !== 'undefined') {
      window.removeEventListener('beforeunload', beforeUnloadHandler);
    }
    if (wakeLock) {
      await wakeLock.release().catch(() => {});
      wakeLock = null;
    }
  }
}
