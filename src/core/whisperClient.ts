import type { SubtitleEngineMode, SubtitleWordTimestamp } from '../types/project';
import {
  WHISPER_CPU_MODEL,
  WHISPER_WEBGPU_MODEL,
  type ExtractedSpeechPcmWindow,
  type WhisperWorkerEvent,
  type WhisperWorkerRequest
} from './localWhisper.ts';
import { checkStorageQuota, StorageQuotaError } from './opfsStore.ts';

export const WHISPER_ESTIMATED_STORAGE_BYTES: Record<
  Extract<SubtitleEngineMode, 'local_webgpu' | 'local_cpu'>,
  number
> = {
  local_webgpu: 680 * 1024 * 1024, // ~560-600 MB Large v3 Turbo weights + cache overhead
  local_cpu: 280 * 1024 * 1024 // Whisper Small WASM weights + cache overhead
};

export interface LocalWhisperCallbacks {
  onStatus?: (message: string) => void;
  onDownloadProgress?: (progress: {
    modelId: string;
    device: 'webgpu' | 'wasm';
    dtype: string;
    percent: number;
    loadedBytes: number;
    totalBytes: number;
    activeFile?: string;
  }) => void;
  onTranscribeProgress?: (progress: {
    percent: number;
    completedWindows: number;
    totalWindows: number;
  }) => void;
  onFallbackNotice?: (notice: string) => void;
  signal?: AbortSignal;
}

export interface LocalWhisperResult {
  words: SubtitleWordTimestamp[];
  deviceUsed: 'webgpu' | 'wasm';
  modelUsed: string;
  dtypeUsed: string;
  fallbackNotice?: string;
}

let sharedWorker: Worker | null = null;

function getOrCreateWorker(): Worker {
  if (!sharedWorker) {
    sharedWorker = new Worker(new URL('../workers/whisperWorker.ts', import.meta.url), {
      type: 'module'
    });
  }
  return sharedWorker;
}

export function terminateWhisperWorker(): void {
  if (sharedWorker) {
    sharedWorker.terminate();
    sharedWorker = null;
  }
}

export async function isLocalWhisperModelCached(
  engineMode: Extract<SubtitleEngineMode, 'local_webgpu' | 'local_cpu'>
): Promise<boolean> {
  if (typeof caches === 'undefined') return false;
  try {
    const cache = await caches.open('transformers-cache');
    const keys = await cache.keys();
    const expectedSlug =
      engineMode === 'local_webgpu' ? WHISPER_WEBGPU_MODEL : WHISPER_CPU_MODEL;
    return keys.some((req) => req.url.includes(expectedSlug) && req.url.includes('.onnx'));
  } catch {
    return false;
  }
}

/**
 * Checks free browser storage before downloading uncached Whisper model weights.
 * Cached models always pass without prompting or re-downloading.
 */
export async function ensureWhisperModelStorage(
  engineMode: Extract<SubtitleEngineMode, 'local_webgpu' | 'local_cpu'>
): Promise<void> {
  const cached = await isLocalWhisperModelCached(engineMode);
  if (cached) return;
  const requiredBytes = WHISPER_ESTIMATED_STORAGE_BYTES[engineMode];
  const label =
    engineMode === 'local_webgpu'
      ? 'pobrania modelu Whisper Large v3 Turbo (~600 MB)'
      : 'pobrania modelu Whisper Small (~250 MB)';
  const check = await checkStorageQuota(requiredBytes, {
    bufferBytes: 32 * 1024 * 1024,
    purposeLabel: label
  });
  if (!check.ok) {
    throw new StorageQuotaError(
      check.message || `Brakuje miejsca w pamięci przeglądarki do ${label}.`,
      requiredBytes,
      check.availableBytes
    );
  }
}

export async function runLocalWhisperInWorker(
  engineMode: Extract<SubtitleEngineMode, 'local_webgpu' | 'local_cpu'>,
  windows: ExtractedSpeechPcmWindow[],
  callbacks: LocalWhisperCallbacks = {}
): Promise<LocalWhisperResult> {
  if (typeof Worker === 'undefined') {
    throw new Error('Twoja przeglądarka nie obsługuje wątków Web Worker wymaganych dla lokalnego AI.');
  }

  if (callbacks.signal?.aborted) {
    throw new Error('Anulowano generowanie napisów lokalnym silnikiem AI.');
  }

  await ensureWhisperModelStorage(engineMode);

  return new Promise((resolve, reject) => {
    const worker = getOrCreateWorker();
    const requestId = `wh_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    let settled = false;

    const cleanup = () => {
      worker.removeEventListener('message', handleMessage);
      worker.removeEventListener('error', handleError);
      callbacks.signal?.removeEventListener('abort', handleAbort);
    };

    const handleAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      terminateWhisperWorker();
      reject(new Error('Anulowano generowanie napisów lokalnym silnikiem AI.'));
    };

    const handleError = (err: ErrorEvent) => {
      if (settled) return;
      settled = true;
      cleanup();
      terminateWhisperWorker();
      reject(new Error(err.message || 'Błąd wątku lokalnego rozpoznawania mowy.'));
    };

    const handleMessage = (ev: MessageEvent<WhisperWorkerEvent>) => {
      const msg = ev.data;
      if (!msg || msg.id !== requestId) return;

      if (msg.type === 'download_progress') {
        callbacks.onDownloadProgress?.({
          modelId: msg.modelId,
          device: msg.device,
          dtype: msg.dtype,
          percent: msg.percent,
          loadedBytes: msg.loadedBytes,
          totalBytes: msg.totalBytes,
          activeFile: msg.activeFile
        });
        return;
      }

      if (msg.type === 'status') {
        callbacks.onStatus?.(msg.message);
        if (msg.fallbackNotice) {
          callbacks.onFallbackNotice?.(msg.fallbackNotice);
        }
        return;
      }

      if (msg.type === 'transcribe_progress') {
        callbacks.onTranscribeProgress?.({
          percent: msg.percent,
          completedWindows: msg.completedWindows,
          totalWindows: msg.totalWindows
        });
        return;
      }

      if (msg.type === 'result') {
        if (settled) return;
        settled = true;
        cleanup();
        // Automatically terminate the worker after each transcription so model weights
        // are evicted from RAM/VRAM before subsequent 4K editing or MP4 export.
        terminateWhisperWorker();
        if (msg.fallbackNotice) {
          callbacks.onFallbackNotice?.(msg.fallbackNotice);
        }
        resolve({
          words: msg.words,
          deviceUsed: msg.deviceUsed,
          modelUsed: msg.modelUsed,
          dtypeUsed: msg.dtypeUsed,
          fallbackNotice: msg.fallbackNotice
        });
        return;
      }

      if (msg.type === 'error') {
        if (settled) return;
        settled = true;
        cleanup();
        terminateWhisperWorker();
        reject(new Error(msg.error || 'Błąd lokalnego modelu Whisper.'));
      }
    };

    if (callbacks.signal?.aborted) {
      handleAbort();
      return;
    }

    callbacks.signal?.addEventListener('abort', handleAbort, { once: true });
    worker.addEventListener('message', handleMessage);
    worker.addEventListener('error', handleError);

    // Clone/transfer PCM buffers zero-copy into the worker thread
    const transferableBuffers: Transferable[] = [];
    const wireWindows = windows.map((w) => {
      const copy = new Float32Array(w.samples);
      transferableBuffers.push(copy.buffer);
      return {
        startSec: w.startSec,
        endSec: w.endSec,
        samples: copy
      };
    });

    const request: WhisperWorkerRequest = {
      id: requestId,
      type: 'transcribe',
      engineMode,
      windows: wireWindows
    };

    worker.postMessage(request, transferableBuffers);
  });
}
