import {
  detectAudioBeatBpm,
  detectAudioSilenceRanges,
  type TimeRange
} from './timelineEngine.ts';

export interface AudioAnalysisBufferSource {
  sampleRate: number;
  length: number;
  numberOfChannels: number;
  duration: number;
  getChannelData(channel: number): Float32Array;
}

export interface MonoAnalysisSamples {
  samples: Float32Array;
  sampleRate: number;
  sourceOffsetSec: number;
}

/**
 * Converts a decoded AudioBuffer to a small mono analysis buffer.
 * Box-filter averaging keeps the RMS/onset envelope stable while limiting
 * analysis data to 12 kHz (more than enough for BPM and silence detection).
 * The caller may also select a source interval before creating the copy.
 */
export function createMonoAnalysisSamples(
  source: AudioAnalysisBufferSource,
  options: {
    startSec?: number;
    endSec?: number;
    targetSampleRate?: number;
  } = {}
): MonoAnalysisSamples {
  const sampleRate = Number(source.sampleRate);
  const channelCount = Math.max(1, Math.floor(source.numberOfChannels) || 1);
  if (!Number.isFinite(sampleRate) || sampleRate <= 0 || source.length <= 0) {
    return { samples: new Float32Array(0), sampleRate: 0, sourceOffsetSec: 0 };
  }

  const requestedStart = Number.isFinite(options.startSec) ? Math.max(0, options.startSec as number) : 0;
  const requestedEnd = Number.isFinite(options.endSec)
    ? Math.max(requestedStart, options.endSec as number)
    : source.duration;
  const sourceStart = Math.min(source.length, Math.floor(requestedStart * sampleRate));
  const sourceEnd = Math.min(
    source.length,
    Math.max(sourceStart, Math.ceil(requestedEnd * sampleRate))
  );
  const sourceSpan = sourceEnd - sourceStart;
  if (sourceSpan <= 0) {
    return {
      samples: new Float32Array(0),
      sampleRate,
      sourceOffsetSec: sourceStart / sampleRate
    };
  }

  const targetRate = Math.max(4_000, Math.min(24_000, Math.floor(options.targetSampleRate || 12_000)));
  const stride = Math.max(1, Math.ceil(sampleRate / targetRate));
  const analysisRate = sampleRate / stride;
  const outputLength = Math.ceil(sourceSpan / stride);
  const samples = new Float32Array(outputLength);
  const channels = Array.from({ length: channelCount }, (_, index) => source.getChannelData(index));

  for (let outputIndex = 0; outputIndex < outputLength; outputIndex++) {
    const start = sourceStart + outputIndex * stride;
    const end = Math.min(sourceEnd, start + stride);
    const frameCount = Math.max(1, end - start);
    let sum = 0;

    for (const channel of channels) {
      for (let sampleIndex = start; sampleIndex < end; sampleIndex++) {
        sum += channel[sampleIndex] || 0;
      }
    }

    samples[outputIndex] = sum / (frameCount * channelCount);
  }

  return {
    samples,
    sampleRate: analysisRate,
    sourceOffsetSec: sourceStart / sampleRate
  };
}

async function decodeUrlToMonoSamples(
  url: string,
  sourceStartSec = 0,
  sourceEndSec = Number.POSITIVE_INFINITY
): Promise<MonoAnalysisSamples> {
  if (typeof AudioContext === 'undefined') {
    throw new Error('Twoja przeglądarka nie obsługuje analizy dźwięku WebAudio.');
  }
  const ctx = new AudioContext();
  try {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error('Nie udało się wczytać pliku audio do analizy.');
    }
    const arrayBuffer = await response.arrayBuffer();
    const audioBuffer = await ctx.decodeAudioData(arrayBuffer);

    return createMonoAnalysisSamples(audioBuffer, {
      startSec: sourceStartSec,
      endSec: Number.isFinite(sourceEndSec) ? sourceEndSec : audioBuffer.duration,
      targetSampleRate: 12_000
    });
  } finally {
    await ctx.close().catch(() => {});
  }
}

export async function analyzeMusicBpmFromUrl(url: string): Promise<number | null> {
  // The BPM detector only analyses the first minute. Do not copy the full
  // decoded song into a second mono buffer when the rest is not used.
  const { samples, sampleRate } = await decodeUrlToMonoSamples(url, 0, 60);
  return detectAudioBeatBpm(samples, sampleRate);
}

export async function analyzeClipSilencesFromUrl(
  url: string,
  sourceStartSec: number,
  sourceEndSec: number,
  options?: {
    silenceThreshold?: number;
    minSilenceSec?: number;
  }
): Promise<TimeRange[]> {
  const start = Math.max(0, Number(sourceStartSec) || 0);
  const end = Math.max(start, Number(sourceEndSec) || 0);
  const { samples, sampleRate, sourceOffsetSec } = await decodeUrlToMonoSamples(url, start, end);
  if (!Number.isFinite(sampleRate) || sampleRate <= 0 || samples.length <= sampleRate * 0.5) {
    return [];
  }

  const localRanges = detectAudioSilenceRanges(samples, sampleRate, {
    silenceThreshold: options?.silenceThreshold ?? 0.018,
    minSilenceSec: options?.minSilenceSec ?? 0.45,
    paddingSec: 0.08
  });
  return localRanges.map((range) => ({
    start: Number((sourceOffsetSec + range.start).toFixed(2)),
    end: Number((sourceOffsetSec + range.end).toFixed(2))
  }));
}

/**
 * Downsamples mono PCM samples into a compact normalized [0..1] amplitude peak envelope
 * suitable for lightweight SVG waveform rendering on timeline clips and audio tracks.
 */
export function computeWaveformPeaksFromSamples(
  samples: ArrayLike<number>,
  binCount = 120
): number[] {
  const total = samples.length;
  const targetBins = Math.max(8, Math.min(400, Math.floor(binCount) || 120));
  if (!total) return [];

  const raw = new Float32Array(targetBins);
  let maxPeak = 0;

  for (let b = 0; b < targetBins; b++) {
    const start = Math.floor((b / targetBins) * total);
    const end = Math.max(start + 1, Math.floor(((b + 1) / targetBins) * total));
    let peak = 0;
    for (let i = start; i < end && i < total; i++) {
      const abs = Math.abs(samples[i] || 0);
      if (abs > peak) peak = abs;
    }
    raw[b] = peak;
    if (peak > maxPeak) maxPeak = peak;
  }

  if (maxPeak <= 1e-5) {
    return Array.from({ length: targetBins }, () => 0.06);
  }

  const norm = Math.max(0.08, maxPeak);
  const peaks: number[] = new Array(targetBins);
  for (let b = 0; b < targetBins; b++) {
    const normalized = Math.pow(Math.min(1, raw[b] / norm), 0.78);
    peaks[b] = Math.round(Math.max(0.06, normalized) * 1000) / 1000;
  }
  return peaks;
}

/**
 * Slices a source clip's full-duration waveform peak array to the trimmed [startRatio..endRatio]
 * range and resamples cleanly for UI rendering.
 */
export function sliceWaveformPeaksForRange(
  peaks: readonly number[],
  startRatio: number,
  endRatio: number,
  outBins = 64
): number[] {
  if (!peaks.length) return [];
  const target = Math.max(6, Math.min(240, Math.floor(outBins) || 64));
  const clampedStart = Math.max(0, Math.min(0.99, Number.isFinite(startRatio) ? startRatio : 0));
  const clampedEnd = Math.max(clampedStart + 0.01, Math.min(1, Number.isFinite(endRatio) ? endRatio : 1));
  const startIdx = clampedStart * (peaks.length - 1);
  const endIdx = clampedEnd * (peaks.length - 1);
  const span = Math.max(0.001, endIdx - startIdx);

  const out: number[] = new Array(target);
  for (let i = 0; i < target; i++) {
    const pos = startIdx + (i / Math.max(1, target - 1)) * span;
    const lo = Math.floor(pos);
    const hi = Math.min(peaks.length - 1, Math.ceil(pos));
    const frac = pos - lo;
    const val = (peaks[lo] ?? 0) * (1 - frac) + (peaks[hi] ?? 0) * frac;
    out[i] = Math.round(Math.max(0.06, Math.min(1, val)) * 1000) / 1000;
  }
  return out;
}

export interface BpmBeatGrid {
  bpm: number;
  intervalSec: number;
  beats: number[];
  bars: number[];
}

/**
 * Computes timeline beat and 4/4 bar timestamps for a given BPM, starting from track offset.
 */
export function computeBpmBeatMarkers(
  bpm: number,
  timelineDurationSec: number,
  offsetSec = 0
): BpmBeatGrid | null {
  if (!Number.isFinite(bpm) || bpm < 40 || bpm > 240 || timelineDurationSec <= 0) {
    return null;
  }
  const intervalSec = 60 / bpm;
  const startAnchor = Math.max(0, Number.isFinite(offsetSec) ? offsetSec : 0);
  const beats: number[] = [];
  const bars: number[] = [];

  const maxMarkers = 360;
  let stepIndex = 0;
  while (stepIndex < maxMarkers * 4) {
    const t = startAnchor + stepIndex * intervalSec;
    if (t > timelineDurationSec + 0.001) break;
    const rounded = Math.round(t * 1000) / 1000;
    if (stepIndex % 4 === 0) {
      bars.push(rounded);
    }
    beats.push(rounded);
    stepIndex++;
  }

  // Keep DOM lightweight on ultra-long songs by thinning minor beats when dense
  const dense = beats.length > 220;
  return {
    bpm: Math.round(bpm),
    intervalSec,
    beats: dense ? bars : beats,
    bars
  };
}

const waveformCache = new Map<string, Promise<number[]>>();

/**
 * Extracts and caches normalized waveform peaks from a local blob/media URL without blocking UI.
 */
export function extractAudioWaveformPeaksFromUrl(
  url: string,
  binCount = 140
): Promise<number[]> {
  if (!url) return Promise.resolve([]);
  const cacheKey = `${url}::${binCount}`;
  const existing = waveformCache.get(cacheKey);
  if (existing) return existing;

  const task = (async () => {
    try {
      const { samples } = await decodeUrlToMonoSamples(url, 0, 180);
      if (!samples.length) return [];
      return computeWaveformPeaksFromSamples(samples, binCount);
    } catch {
      return [];
    }
  })();

  waveformCache.set(cacheKey, task);
  return task;
}

