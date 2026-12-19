import type { SubtitleWordTimestamp } from '../types/project';
import {
  mergeWhisperChunksToWords,
  WHISPER_CPU_MODEL,
  WHISPER_SAMPLE_RATE,
  WHISPER_WEBGPU_MODEL,
  type RawWhisperWordChunk,
  type WhisperWorkerEvent,
  type WhisperWorkerRequest
} from '../core/localWhisper';

let transformersModule: any = null;
async function getTransformers() {
  if (!transformersModule) {
    // @ts-ignore
    transformersModule = await import('https://esm.sh/@huggingface/transformers@3.3.3');
    transformersModule.env.allowLocalModels = false;
    transformersModule.env.allowRemoteModels = true;
    transformersModule.env.useBrowserCache = typeof caches !== 'undefined';
    transformersModule.env.useWasmCache = typeof caches !== 'undefined';
    transformersModule.env.cacheKey = 'transformers-cache';
  }
  return transformersModule;
}

type AutomaticSpeechRecognitionPipeline = any;
type ProgressInfo = any;


interface GpuAdapterLike {
  features?: {
    has?: (name: string) => boolean;
  };
}

interface NavigatorWithGpuLike {
  gpu?: {
    requestAdapter: (options?: { powerPreference?: string }) => Promise<GpuAdapterLike | null>;
  };
}

interface WorkerScopeLike {
  postMessage: (msg: WhisperWorkerEvent) => void;
  addEventListener: (type: 'message', listener: (ev: MessageEvent<WhisperWorkerRequest>) => void) => void;
}

const workerScope = self as unknown as WorkerScopeLike;

let activeKey: string | null = null;
let activePipeline: AutomaticSpeechRecognitionPipeline | null = null;

function emit(event: WhisperWorkerEvent) {
  workerScope.postMessage(event);
}

async function detectWebGpuCapability(): Promise<{ supported: boolean; fp16: boolean }> {
  try {
    const nav = typeof navigator !== 'undefined' ? (navigator as unknown as NavigatorWithGpuLike) : null;
    if (!nav?.gpu) return { supported: false, fp16: false };
    const adapter =
      (await nav.gpu.requestAdapter({ powerPreference: 'high-performance' })) ||
      (await nav.gpu.requestAdapter());
    if (!adapter) return { supported: false, fp16: false };
    return {
      supported: true,
      fp16: Boolean(adapter.features?.has?.('shader-f16'))
    };
  } catch {
    return { supported: false, fp16: false };
  }
}

async function getOrCreateWhisperPipeline(
  requestId: string,
  modelId: string,
  device: 'webgpu' | 'wasm',
  dtype: 'q4f16' | 'q8'
): Promise<AutomaticSpeechRecognitionPipeline> {
  const nextKey = `${modelId}|${device}|${dtype}`;
  if (activePipeline && activeKey === nextKey) {
    return activePipeline;
  }

  if (activePipeline) {
    try {
      await activePipeline.dispose();
    } catch {
      // ignore disposal failures before allocating next backend
    }
    activePipeline = null;
    activeKey = null;
  }

  const fileTotals = new Map<string, { loaded: number; total: number }>();
  let maxEmittedPct = 0;

  const progressCallback = (info: ProgressInfo) => {
    if (info.status === 'progress_total') {
      const nextPct = Math.max(maxEmittedPct, Math.min(100, Math.round(info.progress || 0)));
      maxEmittedPct = nextPct;
      emit({
        id: requestId,
        type: 'download_progress',
        modelId,
        device,
        dtype,
        percent: nextPct,
        loadedBytes: info.loaded || 0,
        totalBytes: info.total || 0
      });
      return;
    }

    if (info.status === 'progress') {
      const fileName = info.file || 'model';
      fileTotals.set(fileName, {
        loaded: info.loaded || 0,
        total: info.total || 0
      });
      let sumLoaded = 0;
      let sumTotal = 0;
      for (const entry of fileTotals.values()) {
        sumLoaded += entry.loaded;
        sumTotal += entry.total;
      }
      const aggPercent =
        sumTotal > 0 ? Math.round((sumLoaded / sumTotal) * 100) : Math.round(info.progress || 0);
      const nextPct = Math.max(maxEmittedPct, Math.min(100, aggPercent));
      maxEmittedPct = nextPct;
      emit({
        id: requestId,
        type: 'download_progress',
        modelId,
        device,
        dtype,
        percent: nextPct,
        loadedBytes: sumLoaded,
        totalBytes: sumTotal,
        activeFile: fileName.split('/').pop()
      });
    } else if (info.status === 'download') {
      const fileName = info.file ? info.file.split('/').pop() : undefined;
      emit({
        id: requestId,
        type: 'status',
        message: fileName
          ? `Pobieranie lub wczytywanie z cache: ${fileName}…`
          : 'Przygotowanie plików modelu AI…',
        device,
        modelId
      });
    }
  };

  const tf = await getTransformers();
  const created = await tf.pipeline('automatic-speech-recognition', modelId, {
    device,
    dtype,
    progress_callback: progressCallback
  });

  activePipeline = created;
  activeKey = nextKey;
  return created;
}

async function runTranscriptionOnWindows(
  requestId: string,
  asr: AutomaticSpeechRecognitionPipeline,
  windows: WhisperWorkerRequest['windows'],
  device: 'webgpu' | 'wasm',
  modelId: string
): Promise<SubtitleWordTimestamp[]> {
  const allWords: SubtitleWordTimestamp[] = [];
  const totalSpeechSec = Math.max(
    0.1,
    windows.reduce((acc, w) => acc + w.samples.length / WHISPER_SAMPLE_RATE, 0)
  );
  let processedSpeechSec = 0;

  emit({
    id: requestId,
    type: 'transcribe_progress',
    percent: 0,
    completedWindows: 0,
    totalWindows: windows.length
  });

  for (let i = 0; i < windows.length; i++) {
    const win = windows[i];
    const winDurSec = Math.max(0.1, win.samples.length / WHISPER_SAMPLE_RATE);

    emit({
      id: requestId,
      type: 'status',
      message:
        windows.length > 1
          ? `Transkrypcja fragmentu mowy ${i + 1}/${windows.length} (${device === 'webgpu' ? 'WebGPU' : 'CPU/WASM'})…`
          : `Rozpoznaję polską mowę (${device === 'webgpu' ? 'WebGPU' : 'CPU/WASM'})…`,
      device,
      modelId
    });

    const baseOpts = {
      language: 'polish',
      task: 'transcribe' as const,
      chunk_length_s: 30,
      stride_length_s: 5
    };

    let output: Awaited<ReturnType<AutomaticSpeechRecognitionPipeline>> | null = null;
    try {
      output = await asr(win.samples, {
        ...baseOpts,
        return_timestamps: 'word'
      });
    } catch {
      try {
        output = await asr(win.samples, {
          ...baseOpts,
          return_timestamps: true
        });
      } catch {
        output = await asr(win.samples, baseOpts);
      }
    }

    const singleOut = Array.isArray(output) ? output[0] : output;
    const chunks = Array.isArray(singleOut?.chunks) ? (singleOut.chunks as RawWhisperWordChunk[]) : [];
    const normalized =
      chunks.length > 0
        ? mergeWhisperChunksToWords(chunks, win.startSec, winDurSec)
        : typeof singleOut?.text === 'string' && singleOut.text.trim()
          ? mergeWhisperChunksToWords(
              [{ text: singleOut.text.trim(), timestamp: [0, winDurSec] }],
              win.startSec,
              winDurSec
            )
          : [];

    for (const w of normalized) {
      allWords.push(w);
    }

    processedSpeechSec += winDurSec;
    emit({
      id: requestId,
      type: 'transcribe_progress',
      percent: Math.min(100, Math.round((processedSpeechSec / totalSpeechSec) * 100)),
      completedWindows: i + 1,
      totalWindows: windows.length
    });
  }

  return allWords;
}

workerScope.addEventListener('message', async (ev: MessageEvent<WhisperWorkerRequest>) => {
  const payload = ev.data;
  if (!payload || payload.type !== 'transcribe') return;

  const { id, engineMode, windows } = payload;

  try {
    if (!windows || windows.length === 0) {
      emit({
        id,
        type: 'result',
        words: [],
        deviceUsed: engineMode === 'local_webgpu' ? 'webgpu' : 'wasm',
        modelUsed: engineMode === 'local_webgpu' ? WHISPER_WEBGPU_MODEL : WHISPER_CPU_MODEL,
        dtypeUsed: 'q8'
      });
      return;
    }

    let deviceUsed: 'webgpu' | 'wasm' = 'wasm';
    let modelUsed = WHISPER_CPU_MODEL;
    let dtypeUsed: 'q4f16' | 'q8' = 'q8';
    let fallbackNotice: string | undefined;

    if (engineMode === 'local_webgpu') {
      const gpu = await detectWebGpuCapability();
      if (gpu.supported) {
        deviceUsed = 'webgpu';
        modelUsed = WHISPER_WEBGPU_MODEL;
        const candidateDtypes: Array<'q4f16' | 'q8'> = gpu.fp16 ? ['q4f16', 'q8'] : ['q8'];
        let lastGpuErr: unknown = null;

        for (const candidateDtype of candidateDtypes) {
          dtypeUsed = candidateDtype;
          try {
            emit({
              id,
              type: 'status',
              message: `Ładowanie modelu Whisper Large v3 Turbo (${dtypeUsed}, WebGPU)…`,
              device: 'webgpu',
              modelId: modelUsed
            });
            const asr = await getOrCreateWhisperPipeline(id, modelUsed, 'webgpu', dtypeUsed);
            const words = await runTranscriptionOnWindows(id, asr, windows, 'webgpu', modelUsed);
            emit({
              id,
              type: 'result',
              words,
              deviceUsed: 'webgpu',
              modelUsed,
              dtypeUsed,
              fallbackNotice:
                gpu.fp16 && dtypeUsed === 'q8'
                  ? 'Przełączono kwantyzację WebGPU na q8 dla większej stabilności.'
                  : undefined
            });
            return;
          } catch (webgpuErr) {
            lastGpuErr = webgpuErr;
            if (activePipeline) {
              await activePipeline.dispose().catch(() => {});
              activePipeline = null;
              activeKey = null;
            }
          }
        }

        const reason = lastGpuErr instanceof Error ? lastGpuErr.message : String(lastGpuErr);
        fallbackNotice = `WebGPU / VRAM niedostępne (${reason.slice(0, 80)}) — automatycznie użyto trybu CPU/WASM (whisper-small).`;
      } else {
        fallbackNotice =
          'Twoja przeglądarka nie udostępnia WebGPU — automatycznie uruchomiono model CPU/WASM (whisper-small).';
      }
    }

    deviceUsed = 'wasm';
    modelUsed = WHISPER_CPU_MODEL;
    dtypeUsed = 'q8';

    emit({
      id,
      type: 'status',
      message: 'Ładowanie modelu Whisper Small (CPU / WebAssembly)…',
      device: 'wasm',
      modelId: modelUsed,
      fallbackNotice
    });

    const cpuAsr = await getOrCreateWhisperPipeline(id, modelUsed, 'wasm', dtypeUsed);
    const words = await runTranscriptionOnWindows(id, cpuAsr, windows, 'wasm', modelUsed);
    emit({
      id,
      type: 'result',
      words,
      deviceUsed,
      modelUsed,
      dtypeUsed,
      fallbackNotice
    });
  } catch (err) {
    emit({
      id,
      type: 'error',
      error:
        err instanceof Error
          ? err.message
          : 'Nie udało się uruchomić lokalnego rozpoznawania mowy w przeglądarce.'
    });
  }
});
