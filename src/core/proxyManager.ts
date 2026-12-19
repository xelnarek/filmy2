import type { MediaClip, ProjectSettings } from '../types/project';
import {
  isOpfsSupported,
  opfsClearNamespace,
  opfsDeleteBlob,
  opfsGetNamespaceStats,
  opfsReadBlob,
  opfsWriteBlob,
  StorageQuotaError
} from './opfsStore.ts';
import { urlRegistry } from './storage.ts';

export type ProxyStatus = 'none' | 'queued' | 'generating' | 'ready' | 'error';

export interface ProxyEntry {
  status: ProxyStatus;
  proxyUrl?: string;
  width?: number;
  height?: number;
  sizeBytes?: number;
  error?: string;
  updatedAt: number;
}

export interface ProxyResolutionTarget {
  maxLongSide: number;
  maxShortSide: number;
  videoBitsPerSecond: number;
  label: '540p' | '720p';
}

export const HIGH_BITRATE_THRESHOLD_BPS = 25_000_000; // 25 Mbps
const MOBILE_TARGET: ProxyResolutionTarget = {
  maxLongSide: 960,
  maxShortSide: 540,
  videoBitsPerSecond: 1_100_000,
  label: '540p'
};
const DESKTOP_TARGET: ProxyResolutionTarget = {
  maxLongSide: 1280,
  maxShortSide: 720,
  videoBitsPerSecond: 1_900_000,
  label: '720p'
};
const PROXY_FRAME_RATE = 24;

const EMPTY_PROXY_ENTRY: ProxyEntry = { status: 'none', updatedAt: 0 };

export function isMobileDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return true;
  if (typeof window !== 'undefined' && typeof window.innerWidth === 'number') {
    return window.innerWidth < 768 && (navigator.maxTouchPoints || 0) > 0;
  }
  return false;
}

export function getDefaultUsePreviewProxy(): boolean {
  return isMobileDevice();
}

export function isPreviewProxyEnabled(
  settings?: Pick<ProjectSettings, 'usePreviewProxy'>
): boolean {
  if (typeof settings?.usePreviewProxy === 'boolean') return settings.usePreviewProxy;
  return getDefaultUsePreviewProxy();
}

export function getProxyTargetResolution(isMobile = isMobileDevice()): ProxyResolutionTarget {
  return isMobile ? MOBILE_TARGET : DESKTOP_TARGET;
}

export function estimateClipBitrateBps(
  clip: Pick<MediaClip, 'size' | 'duration'>
): number {
  if (!Number.isFinite(clip.size) || !Number.isFinite(clip.duration) || clip.duration <= 0) {
    return 0;
  }
  return (clip.size * 8) / clip.duration;
}

/**
 * Returns true when a video clip exceeds 1080p or has a very high bitrate (>25 Mbps)
 * and therefore benefits from a lightweight preview proxy.
 */
export function shouldGenerateProxy(
  clip: Pick<MediaClip, 'type' | 'width' | 'height' | 'size' | 'duration' | 'isSample'>
): boolean {
  if (clip.type !== 'video' || clip.isSample) return false;
  const maxSide = Math.max(clip.width || 0, clip.height || 0);
  const minSide = Math.min(clip.width || 0, clip.height || 0);
  if (maxSide > 1920 || minSide > 1080) return true;
  return estimateClipBitrateBps(clip) > HIGH_BITRATE_THRESHOLD_BPS;
}

function makeEven(value: number): number {
  const rounded = Math.max(2, Math.round(value));
  return rounded % 2 === 0 ? rounded : rounded - 1;
}

export function computeProxyDimensions(
  sourceWidth: number,
  sourceHeight: number,
  isMobile = isMobileDevice()
): { width: number; height: number } {
  const w = Math.max(2, Math.round(sourceWidth || 1280));
  const h = Math.max(2, Math.round(sourceHeight || 720));
  const target = getProxyTargetResolution(isMobile);

  const isPortrait = h > w;
  const maxW = isPortrait ? target.maxShortSide : target.maxLongSide;
  const maxH = isPortrait ? target.maxLongSide : target.maxShortSide;
  const scale = Math.min(1, maxW / w, maxH / h);
  return {
    width: makeEven(w * scale),
    height: makeEven(h * scale)
  };
}

export function selectSupportedProxyMimeType(
  isTypeSupported?: (mime: string) => boolean
): string | null {
  const checker =
    isTypeSupported ||
    (typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function'
      ? (mime: string) => MediaRecorder.isTypeSupported(mime)
      : null);
  if (!checker) return null;
  const candidates = [
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=vp8',
    'video/webm;codecs=vp9,opus',
    'video/webm',
    'video/mp4'
  ];
  for (const mime of candidates) {
    try {
      if (checker(mime)) return mime;
    } catch {
      // keep probing
    }
  }
  return null;
}

// --- Subscribable Proxy State Store ---

const proxyEntries = new Map<string, ProxyEntry>();
const pendingQueue: MediaClip[] = [];
const queuedIds = new Set<string>();
const listeners = new Set<() => void>();
let snapshotVersion = 0;
let isProcessingQueue = false;
let activeAbortController: AbortController | null = null;
let activeClipId: string | null = null;

function emitChange(): void {
  snapshotVersion += 1;
  listeners.forEach((listener) => {
    try {
      listener();
    } catch {
      // ignore subscriber errors
    }
  });
}

function setProxyEntry(clipId: string, entry: ProxyEntry): void {
  proxyEntries.set(clipId, entry);
  emitChange();
}

export function subscribeProxyStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getProxySnapshotVersion(): number {
  return snapshotVersion;
}

export function getProxyEntry(clipId: string | undefined): ProxyEntry {
  if (!clipId) return EMPTY_PROXY_ENTRY;
  return proxyEntries.get(clipId) || EMPTY_PROXY_ENTRY;
}

/**
 * Resolves the URL used strictly for editor PREVIEW playback.
 * Never used by videoExporter.ts, which always reads the original source file.
 */
export function getPreviewSourceUrl(clip: MediaClip | undefined, useProxy: boolean): string {
  if (!clip) return '';
  if (useProxy && clip.type === 'video') {
    const entry = proxyEntries.get(clip.id);
    if (entry?.status === 'ready' && entry.proxyUrl && urlRegistry.isAlive(entry.proxyUrl)) {
      return entry.proxyUrl;
    }
  }
  return clip.objectUrl || clip.thumbnailUrl || '';
}

export function isUsingProxyForClip(clip: MediaClip | undefined, useProxy: boolean): boolean {
  if (!clip || !useProxy || clip.type !== 'video') return false;
  const entry = proxyEntries.get(clip.id);
  return Boolean(entry?.status === 'ready' && entry.proxyUrl && urlRegistry.isAlive(entry.proxyUrl));
}

export function releaseProxyUrl(clipId: string): void {
  const entry = proxyEntries.get(clipId);
  if (entry?.proxyUrl) {
    urlRegistry.release(entry.proxyUrl);
  }
  if (queuedIds.has(clipId)) {
    queuedIds.delete(clipId);
    const idx = pendingQueue.findIndex((c) => c.id === clipId);
    if (idx !== -1) pendingQueue.splice(idx, 1);
  }
  if (activeClipId === clipId && activeAbortController) {
    activeAbortController.abort();
  }
  if (proxyEntries.delete(clipId)) {
    emitChange();
  }
}

export async function deleteProxy(clipId: string): Promise<void> {
  releaseProxyUrl(clipId);
  if (isOpfsSupported()) {
    await opfsDeleteBlob('proxies', clipId).catch(() => undefined);
  }
}

export function releaseAllProxyUrls(): void {
  pendingQueue.length = 0;
  queuedIds.clear();
  if (activeAbortController) {
    activeAbortController.abort();
    activeAbortController = null;
  }
  activeClipId = null;
  proxyEntries.forEach((entry) => {
    if (entry.proxyUrl) urlRegistry.release(entry.proxyUrl);
  });
  proxyEntries.clear();
  emitChange();
}

export async function clearAllCachedProxies(): Promise<void> {
  releaseAllProxyUrls();
  if (isOpfsSupported()) {
    await opfsClearNamespace('proxies').catch(() => undefined);
  }
}

export async function getProxyCacheStats(): Promise<{ count: number; totalBytes: number }> {
  if (!isOpfsSupported()) return { count: 0, totalBytes: 0 };
  return opfsGetNamespaceStats('proxies');
}

async function encodeVideoProxyBlob(
  clip: MediaClip,
  signal: AbortSignal
): Promise<{ blob: Blob; width: number; height: number } | null> {
  if (
    typeof document === 'undefined' ||
    typeof MediaRecorder === 'undefined' ||
    !clip.objectUrl
  ) {
    return null;
  }

  const mimeType = selectSupportedProxyMimeType();
  if (!mimeType) return null;

  const isMobile = isMobileDevice();
  const target = getProxyTargetResolution(isMobile);

  const video = document.createElement('video');
  video.playsInline = true;
  video.preload = 'auto';
  video.crossOrigin = 'anonymous';
  video.muted = true;

  let canvas: HTMLCanvasElement | null = null;
  let canvasStream: MediaStream | null = null;
  let audioSourceStream: MediaStream | null = null;
  let combinedStream: MediaStream | null = null;
  let silentAudioCtx: AudioContext | null = null;
  let recorder: MediaRecorder | null = null;
  let rafId = 0;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  let cleaned = false;

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
      timeoutId = null;
    }
    try {
      if (recorder && recorder.state !== 'inactive') recorder.stop();
    } catch {
      // ignore
    }
    recorder = null;
    [canvasStream, audioSourceStream, combinedStream].forEach((stream) => {
      stream?.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // ignore
        }
      });
    });
    canvasStream = null;
    audioSourceStream = null;
    combinedStream = null;
    if (silentAudioCtx) {
      silentAudioCtx.close().catch(() => undefined);
      silentAudioCtx = null;
    }
    try {
      video.pause();
      video.removeAttribute('src');
      video.load();
    } catch {
      // ignore
    }
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
      canvas = null;
    }
  };

  const abortHandler = () => cleanup();
  signal.addEventListener('abort', abortHandler, { once: true });

  try {
    await new Promise<void>((resolve, reject) => {
      const metaTimer = setTimeout(() => reject(new Error('Przekroczono czas odczytu metadanych klipu.')), 15_000);
      video.onloadedmetadata = () => {
        clearTimeout(metaTimer);
        resolve();
      };
      video.onerror = () => {
        clearTimeout(metaTimer);
        reject(new Error('Nie udało się załadować klipu do utworzenia proxy.'));
      };
      video.src = clip.objectUrl;
      video.load();
    });

    if (signal.aborted) return null;

    const srcWidth = video.videoWidth || clip.width;
    const srcHeight = video.videoHeight || clip.height;
    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : clip.duration;
    if (srcWidth <= 0 || srcHeight <= 0 || duration <= 0) return null;

    const dims = computeProxyDimensions(srcWidth, srcHeight, isMobile);
    canvas = document.createElement('canvas');
    canvas.width = dims.width;
    canvas.height = dims.height;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx || typeof canvas.captureStream !== 'function') return null;

    canvasStream = canvas.captureStream(PROXY_FRAME_RATE);
    const tracks: MediaStreamTrack[] = [...canvasStream.getVideoTracks()];

    // Preserve audio in proxy silently when supported (so user doesn't hear background encoding).
    const capVideo = video as HTMLVideoElement & {
      captureStream?: () => MediaStream;
      mozCaptureStream?: () => MediaStream;
    };
    const AudioCtxCtor =
      typeof window !== 'undefined'
        ? (window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext)
        : undefined;

    if (clip.hasAudio && AudioCtxCtor) {
      try {
        const srcCapture =
          typeof capVideo.captureStream === 'function'
            ? capVideo.captureStream()
            : typeof capVideo.mozCaptureStream === 'function'
              ? capVideo.mozCaptureStream()
              : null;
        if (srcCapture && srcCapture.getAudioTracks().length > 0) {
          audioSourceStream = srcCapture;
          silentAudioCtx = new AudioCtxCtor();
          const source = silentAudioCtx.createMediaStreamSource(srcCapture);
          const gain = silentAudioCtx.createGain();
          gain.gain.value = 0;
          source.connect(gain);
          gain.connect(silentAudioCtx.destination);
          // Also keep direct track muted only on speaker, record raw track
          tracks.push(srcCapture.getAudioTracks()[0]);
          video.muted = false;
          video.volume = 1;
        }
      } catch {
        video.muted = true;
      }
    }

    combinedStream = new MediaStream(tracks);
    const chunks: BlobPart[] = [];

    const blobPromise = new Promise<Blob>((resolve, reject) => {
      try {
        recorder = new MediaRecorder(combinedStream!, {
          mimeType,
          videoBitsPerSecond: target.videoBitsPerSecond,
          audioBitsPerSecond: tracks.length > 1 ? 64_000 : undefined
        });
      } catch {
        reject(new Error('Przeglądarka nie obsługuje kodowania proxy.'));
        return;
      }

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };
      recorder.onerror = () => reject(new Error('Błąd kodowania kopii proxy.'));
      recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }));
    });

    const maxEncodeMs = Math.min(5 * 60_000, Math.max(30_000, Math.round(duration * 3_500)));
    timeoutId = setTimeout(() => {
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          // ignore
        }
      }
    }, maxEncodeMs);

    recorder!.start(500);
    video.currentTime = 0;
    await video.play();

    await new Promise<void>((resolve) => {
      let lastDraw = 0;
      const frameInterval = 1000 / PROXY_FRAME_RATE;

      const draw = (now: number) => {
        if (signal.aborted || video.ended || cleaned) {
          resolve();
          return;
        }
        if (canvas && ctx && now - lastDraw >= frameInterval) {
          lastDraw = now;
          try {
            ctx.drawImage(video, 0, 0, dims.width, dims.height);
          } catch {
            // ignore transient frame error
          }
        }
        rafId = requestAnimationFrame(draw);
      };

      video.onended = () => resolve();
      video.onerror = () => resolve();
      rafId = requestAnimationFrame(draw);
    });

    if (signal.aborted) return null;

    const activeRecorder = recorder as MediaRecorder | null;
    if (activeRecorder && activeRecorder.state !== 'inactive') {
      activeRecorder.stop();
    }

    const blob = await blobPromise;
    if (blob.size <= 0 || (clip.size > 0 && blob.size >= clip.size)) {
      return null;
    }

    return { blob, width: dims.width, height: dims.height };
  } catch {
    return null;
  } finally {
    signal.removeEventListener('abort', abortHandler);
    cleanup();
  }
}

async function processQueue(): Promise<void> {
  if (isProcessingQueue) return;
  isProcessingQueue = true;

  try {
    while (pendingQueue.length > 0) {
      const clip = pendingQueue.shift();
      if (!clip) continue;
      queuedIds.delete(clip.id);

      // Re-check if already ready or removed
      const current = proxyEntries.get(clip.id);
      if (current?.status === 'ready') continue;

      // 1. Try reusing an existing proxy persisted in OPFS first
      if (isOpfsSupported()) {
        const storedProxy = await opfsReadBlob('proxies', clip.id);
        if (storedProxy && storedProxy.size > 0) {
          const proxyUrl = urlRegistry.create(storedProxy);
          setProxyEntry(clip.id, {
            status: 'ready',
            proxyUrl,
            sizeBytes: storedProxy.size,
            updatedAt: Date.now()
          });
          continue;
        }
      }

      if (!clip.objectUrl || !shouldGenerateProxy(clip)) continue;

      // 2. Generate proxy in background (safe fallback to original on failure)
      const controller = new AbortController();
      activeAbortController = controller;
      activeClipId = clip.id;
      setProxyEntry(clip.id, {
        status: 'generating',
        updatedAt: Date.now()
      });

      const result = await encodeVideoProxyBlob(clip, controller.signal);
      if (controller.signal.aborted) {
        if (proxyEntries.get(clip.id)?.status === 'generating') {
          setProxyEntry(clip.id, { status: 'none', updatedAt: Date.now() });
        }
        continue;
      }

      if (!result) {
        setProxyEntry(clip.id, {
          status: 'error',
          error: 'Podgląd korzysta z oryginału (proxy niedostępne).',
          updatedAt: Date.now()
        });
        continue;
      }

      try {
        if (isOpfsSupported()) {
          await opfsWriteBlob('proxies', clip.id, result.blob, {
            purposeLabel: 'zapisu kopii proxy'
          });
        }
      } catch (err) {
        if (err instanceof StorageQuotaError) {
          setProxyEntry(clip.id, {
            status: 'error',
            error: err.message,
            updatedAt: Date.now()
          });
          continue;
        }
      }

      const proxyUrl = urlRegistry.create(result.blob);
      setProxyEntry(clip.id, {
        status: 'ready',
        proxyUrl,
        width: result.width,
        height: result.height,
        sizeBytes: result.blob.size,
        updatedAt: Date.now()
      });
    }
  } finally {
    activeAbortController = null;
    activeClipId = null;
    isProcessingQueue = false;
  }
}

/**
 * Synchronizes background proxy generation with the active media library and setting.
 * When disabled, stops pending background encoding without deleting originals.
 */
export function syncProjectProxies(clips: MediaClip[], enabled: boolean): void {
  const liveIds = new Set(clips.map((c) => c.id));

  // Release stale entries for deleted clips
  Array.from(proxyEntries.keys()).forEach((clipId) => {
    if (!liveIds.has(clipId)) {
      releaseProxyUrl(clipId);
    }
  });

  if (!enabled) {
    pendingQueue.length = 0;
    queuedIds.clear();
    if (activeAbortController) {
      activeAbortController.abort();
      activeAbortController = null;
      activeClipId = null;
    }
    return;
  }

  for (const clip of clips) {
    if (!shouldGenerateProxy(clip) || !clip.objectUrl) continue;
    const entry = proxyEntries.get(clip.id);
    if (
      entry?.status === 'ready' &&
      entry.proxyUrl &&
      urlRegistry.isAlive(entry.proxyUrl)
    ) {
      continue;
    }
    if (entry?.status === 'generating' || entry?.status === 'error' || queuedIds.has(clip.id)) {
      continue;
    }
    queuedIds.add(clip.id);
    pendingQueue.push(clip);
    setProxyEntry(clip.id, { status: 'queued', updatedAt: Date.now() });
  }

  if (pendingQueue.length > 0) {
    void processQueue();
  }
}
