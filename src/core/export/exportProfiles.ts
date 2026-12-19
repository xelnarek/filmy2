import type {
  AspectRatioMode,
  ExportQuality,
  ExportResolution,
  ProjectState
} from '../../types/project.ts';
import { getResolutionDimensions } from '../timelineEngine.ts';
import { resolveTargetAudioBitrateBps } from './audioMastering.ts';

export const OPFS_FASTSTART_THRESHOLD_BYTES = 150 * 1024 * 1024; // 150 MB

export type ExportEnginePreference = 'auto' | 'webcodecs_offline' | 'mediarecorder_realtime';
export type ExportFastStartMode = 'in-memory' | 'opfs-stream';
export type ExportAccelerationMode = 'hardware' | 'software' | 'mediarecorder' | 'remux';

export interface ExportTelemetry {
  pct: number;
  statusLabel: string;
  renderFps?: number;
  etaSeconds?: number;
  bytesWritten?: number;
  fastStartMode?: ExportFastStartMode;
  acceleration?: ExportAccelerationMode;
  frameIndex?: number;
  totalFrames?: number;
  /** Throttled low-res data URL preview emitted at most every 0.5–1 s during render. */
  previewDataUrl?: string;
}

export interface RenderExportOptions {
  resolution: ExportResolution;
  fps: 24 | 30 | 60;
  quality: ExportQuality;
  includeSubtitles: boolean;
  includeLetterbox: boolean;
  enginePreference?: ExportEnginePreference;
  /** Try lossless MP4 remux (Tryb Błysk) when the sequence is eligible. */
  fastRemux?: boolean;
  onProgress: (pct: number, statusLabel: string) => void;
  onTelemetry?: (telemetry: ExportTelemetry) => void;
  signal?: AbortSignal;
}

export interface RenderExportResult {
  blob: Blob;
  blobUrl: string;
  mimeType: string;
  fileExtension: string;
  durationSec: number;
  width: number;
  height: number;
  warnings: string[];
  engineUsed?: 'webcodecs' | 'mediarecorder' | 'remux';
  accelerationUsed?: ExportAccelerationMode;
  fastStartMode?: ExportFastStartMode;
  workerUsed?: boolean;
  opfsTempKey?: string;
}

export interface ExportScalingInfo {
  status: 'downscale' | 'upscale' | 'match' | 'unknown';
  sourceWidth: number;
  sourceHeight: number;
  targetWidth: number;
  targetHeight: number;
  label: string;
}

export function isWebCodecsEnvironmentAvailable(): boolean {
  return (
    typeof VideoEncoder !== 'undefined' &&
    typeof VideoFrame !== 'undefined' &&
    typeof AudioEncoder !== 'undefined' &&
    typeof AudioData !== 'undefined' &&
    typeof OfflineAudioContext !== 'undefined'
  );
}

/**
 * Checks whether OffscreenCanvas + Worker WebCodecs export can be attempted.
 * Falls back transparently to the main thread when unsupported.
 */
export function isOffscreenWorkerExportSupported(): boolean {
  return (
    isWebCodecsEnvironmentAvailable() &&
    typeof Worker !== 'undefined' &&
    typeof OffscreenCanvas !== 'undefined' &&
    typeof createImageBitmap === 'function'
  );
}

/**
 * Computes normalized even pixel dimensions for export, matching timelineEngine
 * while guaranteeing H.264 macroblock compatibility (even width & height).
 */
export function computeExportDimensions(
  resolution: ExportResolution,
  aspectRatio: AspectRatioMode
): { width: number; height: number } {
  const rawDims = getResolutionDimensions(resolution, aspectRatio);
  const maxDim = resolution === '4k' ? 3840 : resolution === '720p' ? 1280 : 1920;
  const scaleFactor = Math.min(1, maxDim / Math.max(rawDims.width, rawDims.height));
  const width = Math.max(360, Math.round((rawDims.width * scaleFactor) / 2) * 2);
  const height = Math.max(360, Math.round((rawDims.height * scaleFactor) / 2) * 2);
  return { width, height };
}

/**
 * Calculates target H.264 video bitrate scaled by pixel area (capped at 50 Mbps).
 */
export function computeVideoBitrateBps(
  width: number,
  height: number,
  quality: ExportQuality
): number {
  const bitrateMap: Record<ExportQuality, number> = {
    standard: 5_000_000,
    high: 10_000_000,
    maximum: 20_000_000
  };
  const pixelScale = Math.max(1, (width * height) / (1920 * 1080));
  return Math.min(50_000_000, Math.round(bitrateMap[quality] * Math.min(3, pixelScale)));
}

/**
 * Estimates final MP4 size in bytes including AAC audio track overhead.
 */
export function estimateExportSizeBytes(
  durationSec: number,
  width: number,
  height: number,
  quality: ExportQuality,
  hasAudio = true
): number {
  const safeDuration = Math.max(0, Number.isFinite(durationSec) ? durationSec : 0);
  if (safeDuration <= 0) return 0;
  const videoBps = computeVideoBitrateBps(width, height, quality);
  const audioBps = hasAudio ? resolveTargetAudioBitrateBps(width, height) : 0;
  const containerOverhead = 1.03;
  return Math.round(((videoBps + audioBps) * safeDuration * containerOverhead) / 8);
}

export function estimateExportSizeMb(
  durationSec: number,
  width: number,
  height: number,
  quality: ExportQuality,
  hasAudio = true
): number {
  const bytes = estimateExportSizeBytes(durationSec, width, height, quality, hasAudio);
  return Math.max(0.4, bytes / (1024 * 1024));
}

/**
 * Chooses MP4 faststart strategy:
 * - 'in-memory' up to 150 MB (classic MP4 with moov atom at front — best TikTok/Reels/WhatsApp/iOS compatibility)
 * - 'opfs-stream' above 150 MB (streaming fMP4 directly to OPFS to protect mobile RAM)
 */
export function selectFastStartMode(estimatedBytes: number): ExportFastStartMode {
  return estimatedBytes > OPFS_FASTSTART_THRESHOLD_BYTES ? 'opfs-stream' : 'in-memory';
}

function formatShortResolutionLabel(width: number, height: number): string {
  const maxSide = Math.max(width, height);
  const minSide = Math.min(width, height);
  if (maxSide >= 3600 || minSide >= 2000) return '4K';
  if (maxSide >= 1800 || minSide >= 1000) return '1080p';
  if (maxSide >= 1200 || minSide >= 700) return '720p';
  return `${width}×${height}`;
}

/**
 * Compares the highest source visual resolution on the timeline against the target export size.
 */
export function analyzeExportScaling(
  project: Pick<ProjectState, 'timelineItems' | 'mediaLibrary'>,
  targetWidth: number,
  targetHeight: number
): ExportScalingInfo {
  const clipMap = new Map(project.mediaLibrary.map((c) => [c.id, c]));
  let maxSourceArea = 0;
  let sourceWidth = 0;
  let sourceHeight = 0;

  for (const item of project.timelineItems) {
    const clip = clipMap.get(item.clipId);
    if (!clip || (clip.type !== 'video' && clip.type !== 'image')) continue;
    const w = clip.width || 0;
    const h = clip.height || 0;
    const area = w * h;
    if (area > maxSourceArea) {
      maxSourceArea = area;
      sourceWidth = w;
      sourceHeight = h;
    }
  }

  if (sourceWidth <= 0 || sourceHeight <= 0) {
    return {
      status: 'unknown',
      sourceWidth: 0,
      sourceHeight: 0,
      targetWidth,
      targetHeight,
      label: `Rozdzielczość wyjściowa ${targetWidth}×${targetHeight}`
    };
  }

  const srcMax = Math.max(sourceWidth, sourceHeight);
  const dstMax = Math.max(targetWidth, targetHeight);
  const srcMin = Math.min(sourceWidth, sourceHeight);
  const dstMin = Math.min(targetWidth, targetHeight);
  const srcLabel = formatShortResolutionLabel(sourceWidth, sourceHeight);
  const dstLabel = formatShortResolutionLabel(targetWidth, targetHeight);

  // Use max/min dimensions so 16:9 4K -> 9:16 1080p is still recognized properly
  if (srcMax > dstMax * 1.12 || srcMin > dstMin * 1.12) {
    return {
      status: 'downscale',
      sourceWidth,
      sourceHeight,
      targetWidth,
      targetHeight,
      label: `Downscale ${srcLabel} → ${dstLabel} (wysoka ostrość)`
    };
  }
  if (dstMax > srcMax * 1.12 && dstMin > srcMin * 1.05) {
    return {
      status: 'upscale',
      sourceWidth,
      sourceHeight,
      targetWidth,
      targetHeight,
      label: `Upscale ${srcLabel} → ${dstLabel} — możliwa utrata ostrości`
    };
  }
  return {
    status: 'match',
    sourceWidth,
    sourceHeight,
    targetWidth,
    targetHeight,
    label: `Zgodna rozdzielczość źródła (${dstLabel})`
  };
}

/**
 * Strict CFR timestamp calculation in microseconds.
 */
export function computeCfrTimestampUs(frameIndex: number, fps: number): number {
  const safeFps = Math.max(1, fps);
  return Math.round(Math.max(0, frameIndex) * (1_000_000 / safeFps));
}

/**
 * Selects ordered H.264 AVC codec strings appropriate for target dimensions & framerate.
 */
export function pickH264CodecCandidates(width: number, height: number, fps: number): string[] {
  const macroblocks = Math.ceil(width / 16) * Math.ceil(height / 16);
  const mbps = macroblocks * fps;
  if (mbps > 522_240 || Math.max(width, height) > 2048) {
    // 4K UHD (Level 5.1 / 5.2)
    return ['avc1.640033', 'avc1.4D0033', 'avc1.640034', 'avc1.42E033'];
  }
  if (mbps > 245_760 || Math.max(width, height) > 1280 || fps > 30) {
    // 1080p60 / 1080p30 (Level 4.2 / 4.0)
    return ['avc1.64002A', 'avc1.4D002A', 'avc1.42E02A', 'avc1.640028', 'avc1.4D0028'];
  }
  // 720p30 (Level 3.1 / 4.0)
  return ['avc1.4D001F', 'avc1.42E01F', 'avc1.64001F', 'avc1.640028'];
}

/** Returns the frame interval used by the real-time canvas renderer. */
export function getRenderFrameIntervalMs(fps: RenderExportOptions['fps']): number {
  return 1000 / fps;
}

/**
 * Computes next simulation time cleanly, locking to WebAudio sample clock when audio is active
 * and bounding step jumps when running purely visual rendering.
 */
export function computeNextRenderTime(params: {
  hasMixedAudio: boolean;
  audioElapsedSec: number;
  currentSimTime: number;
  rawStepSec: number;
  frameIntervalMs: number;
  totalDuration: number;
}): number {
  const {
    hasMixedAudio,
    audioElapsedSec,
    currentSimTime,
    rawStepSec,
    frameIntervalMs,
    totalDuration
  } = params;
  if (totalDuration <= 0) return 0;
  if (hasMixedAudio) {
    return Math.max(currentSimTime, Math.min(totalDuration, audioElapsedSec));
  }
  const maxStepSec = Math.max(frameIntervalMs / 1000, 0.25);
  return Math.min(totalDuration, currentSimTime + Math.min(Math.max(0, rawStepSec), maxStepSec));
}

export function detectPreferredExportFormat(withAudio = true): {
  mimeType: string;
  ext: string;
  label: string;
} {
  if (typeof MediaRecorder === 'undefined') {
    return { mimeType: 'video/mp4', ext: 'mp4', label: 'MP4' };
  }
  const candidates = withAudio
    ? [
        {
          mimeType: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
          ext: 'mp4',
          label: 'MP4 (H.264 / AAC)'
        },
        { mimeType: 'video/mp4', ext: 'mp4', label: 'MP4' },
        { mimeType: 'video/webm;codecs=vp9,opus', ext: 'webm', label: 'WebM (VP9 / Opus)' },
        { mimeType: 'video/webm;codecs=vp8,opus', ext: 'webm', label: 'WebM (VP8 / Opus)' },
        { mimeType: 'video/webm', ext: 'webm', label: 'WebM' }
      ]
    : [
        { mimeType: 'video/mp4;codecs=avc1.42E01E', ext: 'mp4', label: 'MP4 (H.264)' },
        { mimeType: 'video/mp4', ext: 'mp4', label: 'MP4' },
        { mimeType: 'video/webm;codecs=vp9', ext: 'webm', label: 'WebM (VP9)' },
        { mimeType: 'video/webm;codecs=vp8', ext: 'webm', label: 'WebM (VP8)' },
        { mimeType: 'video/webm', ext: 'webm', label: 'WebM' }
      ];
  for (const c of candidates) {
    if (MediaRecorder.isTypeSupported(c.mimeType)) return c;
  }
  return { mimeType: 'video/webm', ext: 'webm', label: 'WebM' };
}

export function formatEtaPl(etaSeconds: number | undefined): string {
  if (etaSeconds === undefined || !Number.isFinite(etaSeconds) || etaSeconds < 0) return '—';
  const total = Math.max(0, Math.round(etaSeconds));
  if (total < 60) return `${total} s`;
  const min = Math.floor(total / 60);
  const sec = total % 60;
  return `${min} min ${sec.toString().padStart(2, '0')} s`;
}
