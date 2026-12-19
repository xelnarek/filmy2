/**
 * 100% offline RMS silence and speech-segment detector (Node-testable, zero DOM dependencies).
 * Feeds Smart Montage AI so cuts avoid dead pauses and include click-free micro-fades.
 */

export interface TimeRangeSec {
  start: number;
  end: number;
}

export interface SilenceDetectorOptions {
  /** Silence threshold in dBFS. Default: -38 dBFS. */
  thresholdDb?: number;
  /** Minimum contiguous silence length to treat as a pause (ms). Default: 450 ms. */
  minPauseMs?: number;
  /** Protective padding kept before and after speech (ms). Default: 120 ms (100–150 ms range). */
  speechMarginMs?: number;
  /** Minimum kept speech segment duration (ms). Default: 250 ms. */
  minSegmentMs?: number;
  /** Anti-click edge fade length (ms). Default: 20 ms (15–25 ms range). */
  edgeFadeMs?: number;
  /** Analysis RMS window length (ms). Default: 30 ms. */
  windowMs?: number;
}

export interface SilenceAnalysisResult {
  thresholdDb: number;
  thresholdLinear: number;
  edgeFadeSec: number;
  durationSec: number;
  speechSegments: TimeRangeSec[];
  silenceRanges: TimeRangeSec[];
}

export const DEFAULT_SILENCE_DETECTOR_OPTIONS: Required<SilenceDetectorOptions> = {
  thresholdDb: -38,
  minPauseMs: 450,
  speechMarginMs: 120,
  minSegmentMs: 250,
  edgeFadeMs: 20,
  windowMs: 30
};

export function dbToLinear(db: number): number {
  if (!Number.isFinite(db)) return 0;
  return Math.pow(10, db / 20);
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * Returns the anti-click audio fade duration in seconds (clamped to 15–25 ms).
 */
export function pickPreferredAudioFadeSec(edgeFadeMs = DEFAULT_SILENCE_DETECTOR_OPTIONS.edgeFadeMs): number {
  const clampedMs = Math.max(15, Math.min(25, Number.isFinite(edgeFadeMs) ? edgeFadeMs : 20));
  return round3(clampedMs / 1000);
}

function resolveOptions(options?: SilenceDetectorOptions): Required<SilenceDetectorOptions> {
  return {
    thresholdDb: Number.isFinite(options?.thresholdDb)
      ? Math.max(-72, Math.min(-6, options!.thresholdDb!))
      : DEFAULT_SILENCE_DETECTOR_OPTIONS.thresholdDb,
    minPauseMs: Number.isFinite(options?.minPauseMs)
      ? Math.max(100, Math.min(3000, options!.minPauseMs!))
      : DEFAULT_SILENCE_DETECTOR_OPTIONS.minPauseMs,
    speechMarginMs: Number.isFinite(options?.speechMarginMs)
      ? Math.max(0, Math.min(400, options!.speechMarginMs!))
      : DEFAULT_SILENCE_DETECTOR_OPTIONS.speechMarginMs,
    minSegmentMs: Number.isFinite(options?.minSegmentMs)
      ? Math.max(80, Math.min(2000, options!.minSegmentMs!))
      : DEFAULT_SILENCE_DETECTOR_OPTIONS.minSegmentMs,
    edgeFadeMs: Number.isFinite(options?.edgeFadeMs)
      ? Math.max(15, Math.min(25, options!.edgeFadeMs!))
      : DEFAULT_SILENCE_DETECTOR_OPTIONS.edgeFadeMs,
    windowMs: Number.isFinite(options?.windowMs)
      ? Math.max(10, Math.min(100, options!.windowMs!))
      : DEFAULT_SILENCE_DETECTOR_OPTIONS.windowMs
  };
}

/**
 * Analyzes mono PCM samples using RMS energy to return both active speech segments
 * (with protective margins) and contiguous silence pauses.
 */
export function analyzePcmSilence(
  samples: ArrayLike<number>,
  sampleRate: number,
  options?: SilenceDetectorOptions
): SilenceAnalysisResult {
  const opts = resolveOptions(options);
  const thresholdLinear = dbToLinear(opts.thresholdDb);
  const edgeFadeSec = pickPreferredAudioFadeSec(opts.edgeFadeMs);

  if (!Number.isFinite(sampleRate) || sampleRate <= 0 || samples.length === 0) {
    return {
      thresholdDb: opts.thresholdDb,
      thresholdLinear,
      edgeFadeSec,
      durationSec: 0,
      speechSegments: [],
      silenceRanges: []
    };
  }

  const durationSec = samples.length / sampleRate;
  const winSize = Math.max(16, Math.round((sampleRate * opts.windowMs) / 1000));
  const winCount = Math.ceil(samples.length / winSize);
  const winIsActive = new Uint8Array(winCount);

  for (let w = 0; w < winCount; w++) {
    const start = w * winSize;
    const end = Math.min(samples.length, start + winSize);
    let sumSq = 0;
    for (let i = start; i < end; i++) {
      const s = samples[i] || 0;
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, end - start));
    winIsActive[w] = rms >= thresholdLinear ? 1 : 0;
  }

  const minPauseSec = opts.minPauseMs / 1000;
  const marginSec = opts.speechMarginMs / 1000;
  const minSegmentSec = opts.minSegmentMs / 1000;

  // Build raw active speech intervals
  const rawActive: TimeRangeSec[] = [];
  let inActive = false;
  let activeStart = 0;
  for (let w = 0; w < winCount; w++) {
    const tStart = (w * winSize) / sampleRate;
    const tEnd = Math.min(durationSec, ((w + 1) * winSize) / sampleRate);
    if (winIsActive[w] === 1 && !inActive) {
      inActive = true;
      activeStart = tStart;
    } else if (winIsActive[w] === 0 && inActive) {
      inActive = false;
      rawActive.push({ start: activeStart, end: tStart });
    }
    if (w === winCount - 1 && inActive) {
      rawActive.push({ start: activeStart, end: tEnd });
    }
  }

  // Merge active intervals separated by pauses shorter than minPauseSec
  const mergedActive: TimeRangeSec[] = [];
  for (const seg of rawActive) {
    const prev = mergedActive[mergedActive.length - 1];
    if (prev && seg.start - prev.end < minPauseSec) {
      prev.end = seg.end;
    } else {
      mergedActive.push({ start: seg.start, end: seg.end });
    }
  }

  // Expand by protective speech margins and drop segments shorter than minSegmentSec
  const padded: TimeRangeSec[] = [];
  for (const seg of mergedActive) {
    const rawLen = seg.end - seg.start;
    // Reject brief clicks/transients (even after 30 ms RMS window quantization) before adding speech margins
    if (rawLen < Math.max(0.14, minSegmentSec * 0.55)) continue;
    const start = Math.max(0, seg.start - marginSec);
    const end = Math.min(durationSec, seg.end + marginSec);
    if (end - start < minSegmentSec) continue;
    const prev = padded[padded.length - 1];
    if (prev && start <= prev.end) {
      prev.end = Math.max(prev.end, end);
    } else {
      padded.push({ start: round3(start), end: round3(end) });
    }
  }

  // Invert speech segments to derive silence ranges
  const silenceRanges: TimeRangeSec[] = [];
  let cursor = 0;
  for (const seg of padded) {
    if (seg.start - cursor >= Math.max(0.05, minPauseSec - marginSec * 2)) {
      silenceRanges.push({ start: round3(cursor), end: round3(seg.start) });
    }
    cursor = Math.max(cursor, seg.end);
  }
  if (durationSec - cursor >= Math.max(0.05, minPauseSec - marginSec * 2)) {
    silenceRanges.push({ start: round3(cursor), end: round3(durationSec) });
  }

  return {
    thresholdDb: opts.thresholdDb,
    thresholdLinear,
    edgeFadeSec,
    durationSec: round3(durationSec),
    speechSegments: padded,
    silenceRanges
  };
}

export function detectSpeechSegmentsFromPcm(
  samples: ArrayLike<number>,
  sampleRate: number,
  options?: SilenceDetectorOptions
): TimeRangeSec[] {
  return analyzePcmSilence(samples, sampleRate, options).speechSegments;
}

export function detectSilenceRangesFromPcm(
  samples: ArrayLike<number>,
  sampleRate: number,
  options?: SilenceDetectorOptions
): TimeRangeSec[] {
  return analyzePcmSilence(samples, sampleRate, options).silenceRanges;
}

/**
 * Computes what fraction [0..1] of a candidate clip window overlaps active speech segments.
 * Returns 1 when no speech segments are provided (e.g. silent B-roll or images).
 */
export function computeSpeechOverlapRatio(
  windowStartSec: number,
  windowEndSec: number,
  speechSegments: readonly TimeRangeSec[] | undefined
): number {
  if (!speechSegments || speechSegments.length === 0) return 1;
  const span = Math.max(0.001, windowEndSec - windowStartSec);
  let overlap = 0;
  for (const seg of speechSegments) {
    const start = Math.max(windowStartSec, seg.start);
    const end = Math.min(windowEndSec, seg.end);
    if (end > start) overlap += end - start;
  }
  return Math.max(0, Math.min(1, overlap / span));
}
