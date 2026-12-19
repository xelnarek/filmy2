/// <reference lib="webworker" />
import type {
  ColorAdjustments,
  FitMode,
  LetterboxMode,
  OverlayItem,
  TextLayer,
  TimelineItem
} from '../types/project.ts';
import type {
  ExportAccelerationMode,
  ExportFastStartMode
} from '../core/export/exportProfiles.ts';
import {
  composeTimelineFrame,
  createVignetteGradient,
  type ActiveOverlayRenderInput
} from '../core/export/frameComposer.ts';
import { requiresWebglColorPipeline } from '../core/colorPresets.ts';
import type { ParsedCubeLut } from '../core/lutParser.ts';
import {
  createExportColorGrader,
  type WebglColorGrader
} from '../core/webglColorGrader.ts';
import {
  createManagedMp4Muxer,
  encodeCfrVideoFrame,
  encodePlanarStereoPcm,
  resolveAudioEncoderConfig,
  resolveSoftwareFallbackVideoConfig,
  resolveVideoEncoderConfig,
  waitForVideoEncodeQueue,
  type ManagedMp4Muxer
} from '../core/export/mp4Encoder.ts';

export interface WorkerInitMessage {
  type: 'init';
  width: number;
  height: number;
  fps: number;
  bitrate: number;
  audioBitrateBps?: number;
  totalFrames: number;
  hasAudio: boolean;
  preferredFastStartMode: ExportFastStartMode;
  globalColorGrade: ColorAdjustments;
  defaultFitMode: FitMode;
  includeSubtitles: boolean;
  includeLetterbox: boolean;
  letterbox: LetterboxMode;
  watermarkText: string;
  lut?: ParsedCubeLut | null;
  lutStrength?: number;
}

export interface WorkerAudioMessage {
  type: 'audio';
  sampleRate: number;
  left: Float32Array;
  right: Float32Array;
}

export interface WorkerOverlayPayload {
  overlay: OverlayItem;
  elapsedSec: number;
  bitmap?: ImageBitmap;
}

export interface WorkerFrameMessage {
  type: 'frame';
  frameIndex: number;
  timeSec: number;
  activeItem: TimelineItem | null;
  activeClipType: 'video' | 'image' | 'audio' | null;
  activeBitmap?: ImageBitmap;
  activeSourceWidth?: number;
  activeSourceHeight?: number;
  overlays: WorkerOverlayPayload[];
  subtitles: TextLayer[];
  emitPreview?: boolean;
}

export interface WorkerFinalizeMessage {
  type: 'finalize';
}

export interface WorkerAbortMessage {
  type: 'abort';
}

export type ExportWorkerInboundMessage =
  | WorkerInitMessage
  | WorkerAudioMessage
  | WorkerFrameMessage
  | WorkerFinalizeMessage
  | WorkerAbortMessage;

export type ExportWorkerOutboundMessage =
  | {
      type: 'ready';
      acceleration: 'hardware' | 'software';
      fastStartMode: ExportFastStartMode;
    }
  | {
      type: 'unsupported';
      reason: string;
    }
  | {
      type: 'progress';
      frameIndex: number;
      totalFrames: number;
      bytesWritten: number;
      renderFps: number;
      etaSeconds: number;
      acceleration: ExportAccelerationMode;
      fastStartMode: ExportFastStartMode;
      previewBitmap?: ImageBitmap;
    }
  | {
      type: 'done';
      blob: Blob;
      bytesWritten: number;
      acceleration: 'hardware' | 'software';
      fastStartMode: ExportFastStartMode;
      opfsTempKey?: string;
    }
  | {
      type: 'error';
      message: string;
      aborted?: boolean;
    };

interface WorkerState {
  init: WorkerInitMessage;
  canvas: OffscreenCanvas;
  ctx: OffscreenCanvasRenderingContext2D;
  blurCanvas: OffscreenCanvas | null;
  blurCtx: OffscreenCanvasRenderingContext2D | null;
  previewCanvas: OffscreenCanvas | null;
  previewCtx: OffscreenCanvasRenderingContext2D | null;
  vignetteGradient: CanvasGradient | null;
  colorGrader: WebglColorGrader | null;
  managedMuxer: ManagedMp4Muxer;
  videoEncoder: VideoEncoder;
  audioEncoder: AudioEncoder | null;
  acceleration: 'hardware' | 'software';
  gopInterval: number;
  startPerf: number;
  fatalError: Error | null;
  aborted: boolean;
}

const workerScope = self as unknown as {
  onmessage: ((ev: MessageEvent<ExportWorkerInboundMessage>) => void) | null;
  postMessage: (msg: ExportWorkerOutboundMessage, transfer?: Transferable[]) => void;
};

let state: WorkerState | null = null;
let opQueue: Promise<void> = Promise.resolve();

function post(msg: ExportWorkerOutboundMessage, transfer?: Transferable[]): void {
  if (transfer && transfer.length > 0) {
    workerScope.postMessage(msg, transfer);
  } else {
    workerScope.postMessage(msg);
  }
}

async function cleanupState(abortMuxer: boolean): Promise<void> {
  const s = state;
  state = null;
  if (!s) return;
  try {
    if (s.videoEncoder.state !== 'closed') s.videoEncoder.close();
  } catch {}
  try {
    if (s.audioEncoder && s.audioEncoder.state !== 'closed') s.audioEncoder.close();
  } catch {}
  if (abortMuxer) {
    await s.managedMuxer.abortCleanup().catch(() => {});
  }
  try {
    s.colorGrader?.dispose();
  } catch {}
  if (s.blurCanvas) {
    s.blurCanvas.width = 0;
    s.blurCanvas.height = 0;
  }
  if (s.previewCanvas) {
    s.previewCanvas.width = 0;
    s.previewCanvas.height = 0;
  }
  s.canvas.width = 0;
  s.canvas.height = 0;
}

function closeFrameBitmaps(msg: WorkerFrameMessage): void {
  try {
    msg.activeBitmap?.close();
  } catch {}
  for (const ov of msg.overlays) {
    try {
      ov.bitmap?.close();
    } catch {}
  }
}

async function handleInit(msg: WorkerInitMessage): Promise<void> {
  await cleanupState(true);

  if (
    typeof OffscreenCanvas === 'undefined' ||
    typeof VideoEncoder === 'undefined' ||
    typeof VideoFrame === 'undefined'
  ) {
    post({
      type: 'unsupported',
      reason: 'Worker nie wspiera OffscreenCanvas lub WebCodecs.'
    });
    return;
  }

  const videoChoice = await resolveVideoEncoderConfig(
    msg.width,
    msg.height,
    msg.fps,
    msg.bitrate
  );
  if (!videoChoice) {
    post({
      type: 'unsupported',
      reason: 'Brak obsługiwanej konfiguracji H.264 w Workerze.'
    });
    return;
  }

  const audioConfig = msg.hasAudio
    ? await resolveAudioEncoderConfig({
        width: msg.width,
        height: msg.height,
        bitrateBps: msg.audioBitrateBps
      })
    : null;
  if (msg.hasAudio && !audioConfig) {
    post({
      type: 'unsupported',
      reason: 'Brak obsługiwanej konfiguracji AAC w Workerze.'
    });
    return;
  }

  const canvas = new OffscreenCanvas(msg.width, msg.height);
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) {
    post({
      type: 'unsupported',
      reason: 'Nie można utworzyć kontekstu OffscreenCanvas 2D.'
    });
    return;
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  const blurW = msg.width >= msg.height ? 160 : Math.max(90, Math.round((160 * msg.width) / msg.height));
  const blurH = msg.height > msg.width ? 160 : Math.max(90, Math.round((160 * msg.height) / msg.width));
  const blurCanvas = new OffscreenCanvas(blurW, blurH);
  const blurCtx = blurCanvas.getContext('2d', { alpha: false });
  if (blurCtx) blurCtx.imageSmoothingEnabled = true;

  // Lightweight preview canvas (max 240px wide) to emit throttled thumbnails every 0.5–1 s
  const previewScale = Math.min(1, 240 / Math.max(msg.width, msg.height));
  const previewW = Math.max(64, Math.round(msg.width * previewScale));
  const previewH = Math.max(64, Math.round(msg.height * previewScale));
  const previewCanvas = new OffscreenCanvas(previewW, previewH);
  const previewCtx = previewCanvas.getContext('2d', { alpha: false });

  const vignetteGradient = createVignetteGradient(
    ctx,
    msg.width,
    msg.height,
    msg.globalColorGrade.vignette
  );
  const needsWebglGrade = requiresWebglColorPipeline(
    msg.globalColorGrade,
    msg.lut ? { strength: msg.lutStrength ?? 100 } : null
  );
  const colorGrader = needsWebglGrade ? createExportColorGrader() : null;

  const managedMuxer = await createManagedMp4Muxer({
    width: msg.width,
    height: msg.height,
    fps: msg.fps,
    hasAudio: Boolean(audioConfig),
    preferredFastStartMode: msg.preferredFastStartMode
  });

  let activeAcceleration: 'hardware' | 'software' = videoChoice.acceleration;
  let fatalError: Error | null = null;

  const createVideoEncoder = (cfg: VideoEncoderConfig) => {
    const enc = new VideoEncoder({
      output: (chunk, meta) => managedMuxer.muxer.addVideoChunk(chunk, meta),
      error: (err) => {
        fatalError = err instanceof Error ? err : new Error(String(err));
        if (state) state.fatalError = fatalError;
      }
    });
    enc.configure(cfg);
    return enc;
  };

  let videoEncoder: VideoEncoder;
  try {
    videoEncoder = createVideoEncoder(videoChoice.config);
  } catch (err) {
    // Explicit software retry if hardware encoder rejects at configure() time
    if (videoChoice.acceleration === 'hardware') {
      const swChoice = await resolveSoftwareFallbackVideoConfig(
        msg.width,
        msg.height,
        msg.fps,
        msg.bitrate
      );
      if (!swChoice) {
        await managedMuxer.abortCleanup();
        post({
          type: 'unsupported',
          reason: err instanceof Error ? err.message : 'Koder sprzętowy odrzucił konfigurację.'
        });
        return;
      }
      activeAcceleration = 'software';
      videoEncoder = createVideoEncoder(swChoice.config);
    } else {
      await managedMuxer.abortCleanup();
      post({
        type: 'unsupported',
        reason: err instanceof Error ? err.message : 'Nie można skonfigurować kodera wideo.'
      });
      return;
    }
  }

  let audioEncoder: AudioEncoder | null = null;
  if (audioConfig) {
    audioEncoder = new AudioEncoder({
      output: (chunk, meta) => managedMuxer.muxer.addAudioChunk(chunk, meta),
      error: (err) => {
        fatalError = err instanceof Error ? err : new Error(String(err));
        if (state) state.fatalError = fatalError;
      }
    });
    audioEncoder.configure(audioConfig);
  }

  state = {
    init: msg,
    canvas,
    ctx,
    blurCanvas,
    blurCtx,
    previewCanvas,
    previewCtx,
    vignetteGradient,
    colorGrader,
    managedMuxer,
    videoEncoder,
    audioEncoder,
    acceleration: activeAcceleration,
    gopInterval: Math.max(15, msg.fps * 2),
    startPerf: performance.now(),
    fatalError: null,
    aborted: false
  };

  post({
    type: 'ready',
    acceleration: activeAcceleration,
    fastStartMode: managedMuxer.fastStartMode
  });
}

async function handleAudio(msg: WorkerAudioMessage): Promise<void> {
  const s = state;
  if (!s || s.aborted) return;
  if (!s.audioEncoder) return;

  await encodePlanarStereoPcm({
    encoder: s.audioEncoder,
    left: msg.left,
    right: msg.right,
    sampleRate: msg.sampleRate,
    isAborted: () => !state || state.aborted,
    getFatalError: () => s.fatalError
  });

  if (s.fatalError) throw s.fatalError;
  await s.audioEncoder.flush();
  s.audioEncoder.close();
  s.audioEncoder = null;
}

async function handleFrame(msg: WorkerFrameMessage): Promise<void> {
  const s = state;
  if (!s || s.aborted) {
    closeFrameBitmaps(msg);
    return;
  }

  try {
    await waitForVideoEncodeQueue(
      s.videoEncoder,
      () => !state || state.aborted,
      () => s.fatalError,
      6
    );

    const overlayInputs: ActiveOverlayRenderInput[] = msg.overlays.map((ov) => ({
      overlay: ov.overlay,
      elapsedSec: ov.elapsedSec,
      source: ov.bitmap
    }));

    composeTimelineFrame(s.ctx, {
      timeSec: msg.timeSec,
      width: s.init.width,
      height: s.init.height,
      activeItem: msg.activeItem,
      activeClipType: msg.activeClipType,
      activeSource: msg.activeBitmap,
      activeSourceWidth: msg.activeSourceWidth,
      activeSourceHeight: msg.activeSourceHeight,
      globalColorGrade: s.init.globalColorGrade,
      defaultFitMode: s.init.defaultFitMode,
      overlays: overlayInputs,
      subtitles: msg.subtitles,
      includeSubtitles: s.init.includeSubtitles,
      includeLetterbox: s.init.includeLetterbox,
      letterbox: s.init.letterbox,
      watermarkText: s.init.watermarkText,
      blurCanvas: s.blurCanvas,
      blurCtx: s.blurCtx,
      vignetteGradient: s.vignetteGradient,
      colorGrader: s.colorGrader,
      lut: s.init.lut ?? null,
      lutStrength: s.init.lutStrength ?? 100
    });

    encodeCfrVideoFrame({
      encoder: s.videoEncoder,
      source: s.canvas,
      frameIndex: msg.frameIndex,
      fps: s.init.fps,
      gopInterval: s.gopInterval
    });

    if (s.fatalError) throw s.fatalError;

    const shouldEmitProgress =
      msg.emitPreview || msg.frameIndex % 4 === 0 || msg.frameIndex === s.init.totalFrames - 1;
    if (shouldEmitProgress) {
      const elapsedSec = Math.max(0.05, (performance.now() - s.startPerf) / 1000);
      const doneCount = msg.frameIndex + 1;
      const renderFps = doneCount / elapsedSec;
      const remaining = Math.max(0, s.init.totalFrames - doneCount);
      const etaSeconds = renderFps > 0 ? remaining / renderFps : 0;

      let previewBitmap: ImageBitmap | undefined;
      if (msg.emitPreview && s.previewCanvas && s.previewCtx) {
        try {
          s.previewCtx.drawImage(s.canvas, 0, 0, s.previewCanvas.width, s.previewCanvas.height);
          previewBitmap = s.previewCanvas.transferToImageBitmap();
        } catch {
          previewBitmap = undefined;
        }
      }

      post(
        {
          type: 'progress',
          frameIndex: msg.frameIndex,
          totalFrames: s.init.totalFrames,
          bytesWritten: s.managedMuxer.getBytesWritten(),
          renderFps,
          etaSeconds,
          acceleration: s.acceleration,
          fastStartMode: s.managedMuxer.fastStartMode,
          ...(previewBitmap ? { previewBitmap } : {})
        },
        previewBitmap ? [previewBitmap] : undefined
      );
    }
  } finally {
    // CRITICAL: Always close every transferred ImageBitmap to avoid GPU/RAM leaks on mobile
    closeFrameBitmaps(msg);
  }
}

async function handleFinalize(): Promise<void> {
  const s = state;
  if (!s || s.aborted) {
    await cleanupState(true);
    return;
  }

  if (s.fatalError) throw s.fatalError;
  await s.videoEncoder.flush();
  s.videoEncoder.close();
  const blob = await s.managedMuxer.finalizeToBlob();
  const finalBytes = blob.size;
  const accel = s.acceleration;
  const mode = s.managedMuxer.fastStartMode;
  const opfsTempKey = s.managedMuxer.opfsTempKey;
  await cleanupState(false);

  if (finalBytes === 0) {
    throw new Error('Wygenerowany plik MP4 jest pusty.');
  }

  post({
    type: 'done',
    blob,
    bytesWritten: finalBytes,
    acceleration: accel,
    fastStartMode: mode,
    opfsTempKey
  });
}

workerScope.onmessage = (ev: MessageEvent<ExportWorkerInboundMessage>) => {
  const msg = ev.data;

  if (msg.type === 'abort') {
    if (state) state.aborted = true;
    opQueue = opQueue
      .then(() => cleanupState(true))
      .catch(() => {});
    return;
  }

  opQueue = opQueue
    .then(async () => {
      if (msg.type === 'init') {
        await handleInit(msg);
      } else if (msg.type === 'audio') {
        await handleAudio(msg);
      } else if (msg.type === 'frame') {
        await handleFrame(msg);
      } else if (msg.type === 'finalize') {
        await handleFinalize();
      }
    })
    .catch(async (err: unknown) => {
      if (msg.type === 'frame') {
        closeFrameBitmaps(msg);
      }
      const message = err instanceof Error ? err.message : 'Błąd renderowania w Workerze.';
      const aborted = Boolean(state?.aborted) || message.includes('anulowany');
      await cleanupState(true);
      post({ type: 'error', message, aborted });
    });
};
