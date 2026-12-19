import {
  computeWaveformPeaksFromSamples,
  createMonoAnalysisSamples
} from './audioAnalyzer.ts';

export type WaveformStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface WaveformEntry {
  status: WaveformStatus;
  peaks: number[];
  error?: string;
}

export interface WaveformCacheOptions {
  /** Max file size (bytes) eligible for full Web Audio decoding. Prevents mobile OOM crashes. */
  maxFileBytes?: number;
  /** Max audio duration (seconds) analyzed for waveform envelope. */
  maxDecodeDurationSec?: number;
  /** Peak bucket count stored in cache (zoom/scrub slices from these buckets without re-decoding). */
  binCount?: number;
}

const DEFAULT_MAX_FILE_BYTES = 120 * 1024 * 1024; // 120 MB safe cap
const DEFAULT_MAX_DECODE_SEC = 360; // 6 min cap for waveform envelope
const DEFAULT_BIN_COUNT = 220;
const MAX_CACHE_ENTRIES = 64;

const EMPTY_ENTRY: WaveformEntry = { status: 'idle', peaks: [] };

const entryCache = new Map<string, WaveformEntry>();
const inFlightTasks = new Map<string, Promise<WaveformEntry>>();
const listeners = new Set<() => void>();

function notifyListeners() {
  listeners.forEach((cb) => {
    try {
      cb();
    } catch {
      // ignore subscriber errors
    }
  });
}

function setCacheEntry(key: string, entry: WaveformEntry) {
  if (entryCache.has(key)) {
    entryCache.delete(key);
  } else if (entryCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = entryCache.keys().next().value;
    if (oldestKey !== undefined) {
      entryCache.delete(oldestKey);
    }
  }
  entryCache.set(key, entry);
  notifyListeners();
}

/**
 * Computes a deterministic cache key based on file metadata/ID rather than transient zoom/position.
 */
export function buildWaveformKey(params: {
  id?: string;
  url?: string;
  sizeBytes?: number;
  durationSec?: number;
}): string {
  const idPart = (params.id || '').trim();
  const sizePart = Number.isFinite(params.sizeBytes) ? Math.max(0, Math.round(params.sizeBytes!)) : 0;
  const durPart = Number.isFinite(params.durationSec)
    ? Math.round(Math.max(0, params.durationSec!) * 10)
    : 0;
  if (idPart) {
    return `wf:${idPart}:${sizePart}:${durPart}`;
  }
  return `wf_url:${params.url || ''}:${durPart}`;
}

export function getWaveformEntry(key: string | null | undefined): WaveformEntry {
  if (!key) return EMPTY_ENTRY;
  return entryCache.get(key) || EMPTY_ENTRY;
}

export function subscribeWaveformCache(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Resamples cached normalized [0..1] peak buckets into a target column count for a trimmed
 * [startRatio, endRatio] window. Never re-decodes audio.
 */
export function resampleCachedPeaks(
  peaks: readonly number[],
  startRatio: number,
  endRatio: number,
  targetBins: number
): Float32Array {
  const outCount = Math.max(4, Math.min(512, Math.floor(targetBins) || 64));
  const out = new Float32Array(outCount);
  if (!peaks.length) return out;

  const clampedStart = Math.max(0, Math.min(0.99, Number.isFinite(startRatio) ? startRatio : 0));
  const clampedEnd = Math.max(
    clampedStart + 0.01,
    Math.min(1, Number.isFinite(endRatio) ? endRatio : 1)
  );
  const startIdx = clampedStart * (peaks.length - 1);
  const endIdx = clampedEnd * (peaks.length - 1);
  const span = Math.max(0.0001, endIdx - startIdx);

  for (let i = 0; i < outCount; i++) {
    const pos = startIdx + (i / Math.max(1, outCount - 1)) * span;
    const lo = Math.floor(pos);
    const hi = Math.min(peaks.length - 1, Math.ceil(pos));
    const frac = pos - lo;
    const val = (peaks[lo] ?? 0) * (1 - frac) + (peaks[hi] ?? 0) * frac;
    out[i] = Math.max(0.05, Math.min(1, val));
  }
  return out;
}

/**
 * Checks whether a file is safe to decode into Web Audio memory on desktop/mobile browsers.
 */
export function isSafeForWaveformDecode(
  sizeBytes?: number,
  durationSec?: number,
  options?: WaveformCacheOptions
): { safe: boolean; reason?: string } {
  const maxBytes = options?.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const maxSec = options?.maxDecodeDurationSec ?? DEFAULT_MAX_DECODE_SEC;
  if (typeof sizeBytes === 'number' && sizeBytes > maxBytes) {
    return { safe: false, reason: 'Plik jest zbyt duży do podglądu fali na żywo.' };
  }
  if (typeof durationSec === 'number' && durationSec > maxSec * 2.5) {
    return { safe: false, reason: 'Nagranie przekracza bezpieczny limit analizy fali.' };
  }
  return { safe: true };
}

/**
 * Ensures peak buckets for the given key/url are decoded once and cached.
 * Concurrent calls for the same key share a single decode promise.
 */
export function ensureWaveformPeaks(
  key: string,
  url: string,
  meta?: { sizeBytes?: number; durationSec?: number },
  options?: WaveformCacheOptions
): Promise<WaveformEntry> {
  if (!key || !url) return Promise.resolve(EMPTY_ENTRY);

  const existing = entryCache.get(key);
  if (existing && (existing.status === 'ready' || existing.status === 'error')) {
    return Promise.resolve(existing);
  }
  const pending = inFlightTasks.get(key);
  if (pending) return pending;

  const safety = isSafeForWaveformDecode(meta?.sizeBytes, meta?.durationSec, options);
  if (!safety.safe) {
    const skipped: WaveformEntry = { status: 'error', peaks: [], error: safety.reason };
    setCacheEntry(key, skipped);
    return Promise.resolve(skipped);
  }

  if (typeof AudioContext === 'undefined' && typeof fetch === 'undefined') {
    const unavailable: WaveformEntry = {
      status: 'error',
      peaks: [],
      error: 'Brak wsparcia Web Audio.'
    };
    setCacheEntry(key, unavailable);
    return Promise.resolve(unavailable);
  }

  setCacheEntry(key, { status: 'loading', peaks: [] });

  const binCount = options?.binCount ?? DEFAULT_BIN_COUNT;
  const maxDecodeSec = options?.maxDecodeDurationSec ?? DEFAULT_MAX_DECODE_SEC;
  const maxBytes = options?.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;

  const task = (async (): Promise<WaveformEntry> => {
    let ctx: AudioContext | null = null;
    try {
      const response = await fetch(url);
      if (!response.ok) {
        const fail: WaveformEntry = { status: 'error', peaks: [], error: 'Nie udało się wczytać pliku.' };
        setCacheEntry(key, fail);
        return fail;
      }

      const contentLength = Number(response.headers.get('content-length') || '0');
      if (contentLength > maxBytes) {
        const tooBig: WaveformEntry = {
          status: 'error',
          peaks: [],
          error: 'Plik przekracza limit pamięci podglądu fali.'
        };
        setCacheEntry(key, tooBig);
        return tooBig;
      }

      const arrayBuffer = await response.arrayBuffer();
      if (arrayBuffer.byteLength > maxBytes) {
        const tooBig: WaveformEntry = {
          status: 'error',
          peaks: [],
          error: 'Plik przekracza limit pamięci podglądu fali.'
        };
        setCacheEntry(key, tooBig);
        return tooBig;
      }

      if (typeof AudioContext === 'undefined') {
        const fail: WaveformEntry = { status: 'error', peaks: [], error: 'Brak Web Audio API.' };
        setCacheEntry(key, fail);
        return fail;
      }

      ctx = new AudioContext();
      const audioBuffer = await ctx.decodeAudioData(arrayBuffer);
      const { samples } = createMonoAnalysisSamples(audioBuffer, {
        startSec: 0,
        endSec: Math.min(audioBuffer.duration, maxDecodeSec),
        targetSampleRate: 4_000
      });
      const peaks = computeWaveformPeaksFromSamples(samples, binCount);
      const ready: WaveformEntry = { status: 'ready', peaks };
      setCacheEntry(key, ready);
      return ready;
    } catch {
      const fail: WaveformEntry = { status: 'error', peaks: [], error: 'Błąd dekodowania dźwięku.' };
      setCacheEntry(key, fail);
      return fail;
    } finally {
      inFlightTasks.delete(key);
      if (ctx) {
        await ctx.close().catch(() => {});
      }
    }
  })();

  inFlightTasks.set(key, task);
  return task;
}

/**
 * Clears cached entries (used by unit tests or explicit memory pressure cleanup).
 */
export function clearWaveformCache(): void {
  entryCache.clear();
  inFlightTasks.clear();
  notifyListeners();
}
