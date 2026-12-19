/**
 * Pure audio mastering & AAC bitrate helpers for Kapi-Studio's 48 kHz stereo pipeline.
 * Zero DOM/WebAudio dependencies so all DSP math is deterministically testable in Node.
 */

export const EXPORT_AUDIO_SAMPLE_RATE = 48_000;
export const EXPORT_AUDIO_CHANNELS = 2;

export const TARGET_INTEGRATED_LUFS = -14;
export const MAX_NORMALIZE_GAIN_DB = 9;
export const MIN_NORMALIZE_GAIN_DB = -12;
export const SILENCE_GATE_LUFS = -55;

export const SOFT_LIMITER_CEILING_DB = -1;
export const SOFT_LIMITER_CEILING_LINEAR = Math.pow(10, SOFT_LIMITER_CEILING_DB / 20); // ~0.89125

export interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

export interface LoudnessMeasurement {
  integratedLufs: number;
  peakLinear: number;
  peakDbfs: number;
  isSilent: boolean;
  blockCount: number;
}

export interface MasteringStats {
  measuredLufs: number;
  appliedGainDb: number;
  inputPeakDbfs: number;
  outputPeakDbfs: number;
  limitedSamples: number;
  isSilent: boolean;
}

export interface ClipAudioWindow {
  speed: number;
  startOffsetSec: number;
  sourceSpanSec: number;
  timelinePlaySec: number;
}

export interface ThumbnailAnchorPoint {
  id: 'hook' | 'q25' | 'mid' | 'q75' | 'final';
  label: string;
  timeSec: number;
}

export function dbToLinear(db: number): number {
  if (!Number.isFinite(db)) return 0;
  return Math.pow(10, db / 20);
}

export function linearToDb(linear: number): number {
  if (!Number.isFinite(linear) || linear <= 1e-12) return -120;
  return 20 * Math.log10(linear);
}

/**
 * Selects target AAC stereo bitrate according to export dimensions:
 * - 4K (≥ 3600 long side or ≥ 2000 short side): 256 kbps
 * - 720p / 1080p: 192 kbps
 */
export function resolveTargetAudioBitrateBps(width: number, height: number): number {
  const maxSide = Math.max(width, height);
  const minSide = Math.min(width, height);
  if (maxSide >= 3600 || minSide >= 2000) {
    return 256_000;
  }
  return 192_000;
}

/**
 * Ordered AAC bitrate candidates with safe compatibility fallback to 192 / 128 kbps
 * if a browser's AudioEncoder rejects higher bitrates.
 */
export function pickAacBitrateCandidates(width: number, height: number): number[] {
  const target = resolveTargetAudioBitrateBps(width, height);
  if (target >= 256_000) {
    return [256_000, 192_000, 128_000];
  }
  return [192_000, 128_000];
}

/**
 * Single source of truth for synchronizing clip audio extraction/playback
 * with trim offset, clip duration, and playback speed (0.25× – 4×).
 */
export function computeClipAudioWindow(params: {
  sourceDurationSec: number;
  sourceStartSec: number;
  timelineDurationSec: number;
  speed?: number;
  timelineStartSec?: number;
  maxTimelineDurationSec?: number;
}): ClipAudioWindow | null {
  const {
    sourceDurationSec,
    sourceStartSec,
    timelineDurationSec,
    speed: rawSpeed = 1,
    timelineStartSec = 0,
    maxTimelineDurationSec
  } = params;

  if (!Number.isFinite(sourceDurationSec) || sourceDurationSec <= 0.05) return null;
  if (!Number.isFinite(timelineDurationSec) || timelineDurationSec <= 0.05) return null;

  const speed = Math.max(0.25, Math.min(4, Number(rawSpeed) || 1));
  const startOffsetSec = Math.max(0, Math.min(sourceDurationSec - 0.05, Number(sourceStartSec) || 0));
  const availableSourceSec = Math.max(0, sourceDurationSec - startOffsetSec);

  const remainingTimelineSec =
    typeof maxTimelineDurationSec === 'number' && Number.isFinite(maxTimelineDurationSec)
      ? Math.max(0, maxTimelineDurationSec - Math.max(0, timelineStartSec))
      : timelineDurationSec;

  const targetTimelineSec = Math.min(timelineDurationSec, remainingTimelineSec);
  const sourceSpanSec = Math.min(availableSourceSec, targetTimelineSec * speed);
  if (sourceSpanSec <= 0.05) return null;

  const timelinePlaySec = sourceSpanSec / speed;
  return {
    speed,
    startOffsetSec: Math.round(startOffsetSec * 10000) / 10000,
    sourceSpanSec: Math.round(sourceSpanSec * 10000) / 10000,
    timelinePlaySec: Math.round(timelinePlaySec * 10000) / 10000
  };
}

/**
 * Generates quick thumbnail/cover selection points (0 s, 25%, 50%, 75%, finale).
 */
export function computeThumbnailAnchorPoints(totalDurationSec: number): ThumbnailAnchorPoint[] {
  const safeDur = Math.max(0, Number.isFinite(totalDurationSec) ? totalDurationSec : 0);
  const round1 = (v: number) => Math.round(Math.max(0, Math.min(safeDur, v)) * 10) / 10;
  return [
    { id: 'hook', label: 'Hook (0s)', timeSec: 0 },
    { id: 'q25', label: '25%', timeSec: round1(safeDur * 0.25) },
    { id: 'mid', label: 'Środek (50%)', timeSec: round1(safeDur * 0.5) },
    { id: 'q75', label: 'Kulminacja (75%)', timeSec: round1(safeDur * 0.75) },
    { id: 'final', label: 'Finał', timeSec: safeDur > 0.2 ? round1(safeDur - 0.2) : 0 }
  ];
}

/**
 * ITU-R BS.1770 K-weighting biquad cascade (pre-filter high-shelf + RLB high-pass).
 * Uses exact standard coefficients at 48 kHz and bilinear transform derivation for other rates.
 */
export function computeKWeightingCoeffs(sampleRate: number): {
  shelf: BiquadCoeffs;
  highpass: BiquadCoeffs;
} {
  if (Math.round(sampleRate) === 48_000) {
    return {
      shelf: {
        b0: 1.53512485958697,
        b1: -2.69169618940638,
        b2: 1.19839281085285,
        a1: -1.69065929318241,
        a2: 0.73248077421585
      },
      highpass: {
        b0: 1.0,
        b1: -2.0,
        b2: 1.0,
        a1: -1.99004745483398,
        a2: 0.99007225036621
      }
    };
  }

  // Generalized BS.1770 bilinear transform (handles 44.1 kHz / 16 kHz / etc. in tests)
  const sr = Math.max(8000, sampleRate);
  // Stage 1: Acoustic head high-shelf
  const f0Shelf = 1681.974450955533;
  const gDb = 3.999843853973347;
  const qShelf = 0.7071752369554196;
  const kShelf = Math.tan((Math.PI * f0Shelf) / sr);
  const vh = Math.pow(10, gDb / 20);
  const vb = Math.pow(vh, 0.4996667741545416);
  const a0Shelf = 1 + kShelf / qShelf + kShelf * kShelf;
  const shelf: BiquadCoeffs = {
    b0: (vh + (vb * kShelf) / qShelf + kShelf * kShelf) / a0Shelf,
    b1: (2 * (kShelf * kShelf - vh)) / a0Shelf,
    b2: (vh - (vb * kShelf) / qShelf + kShelf * kShelf) / a0Shelf,
    a1: (2 * (kShelf * kShelf - 1)) / a0Shelf,
    a2: (1 - kShelf / qShelf + kShelf * kShelf) / a0Shelf
  };

  // Stage 2: RLB high-pass
  const f0Hp = 38.13547087602444;
  const qHp = 0.5003270373238773;
  const kHp = Math.tan((Math.PI * f0Hp) / sr);
  const a0Hp = 1 + kHp / qHp + kHp * kHp;
  const highpass: BiquadCoeffs = {
    b0: 1 / a0Hp,
    b1: -2 / a0Hp,
    b2: 1 / a0Hp,
    a1: (2 * (kHp * kHp - 1)) / a0Hp,
    a2: (1 - kHp / qHp + kHp * kHp) / a0Hp
  };

  return { shelf, highpass };
}

function createBiquadState() {
  return { z1: 0, z2: 0 };
}

function stepBiquad(x: number, c: BiquadCoeffs, st: { z1: number; z2: number }): number {
  const y = c.b0 * x + st.z1;
  st.z1 = c.b1 * x - c.a1 * y + st.z2;
  st.z2 = c.b2 * x - c.a2 * y;
  return y;
}

/**
 * Measures integrated loudness (LUFS) with simplified BS.1770 K-weighting
 * and dual gating (absolute silence gate + relative -10 LU gate).
 */
export function measureIntegratedLufs(
  left: Float32Array,
  right: Float32Array,
  sampleRate = EXPORT_AUDIO_SAMPLE_RATE
): LoudnessMeasurement {
  const totalSamples = Math.min(left.length, right.length);
  if (totalSamples <= 0 || !Number.isFinite(sampleRate) || sampleRate <= 0) {
    return {
      integratedLufs: -120,
      peakLinear: 0,
      peakDbfs: -120,
      isSilent: true,
      blockCount: 0
    };
  }

  const { shelf, highpass } = computeKWeightingCoeffs(sampleRate);
  const stLS = createBiquadState();
  const stLH = createBiquadState();
  const stRS = createBiquadState();
  const stRH = createBiquadState();

  // Accumulate 100 ms sub-block energies for 400 ms sliding gating blocks (75% overlap)
  const subBlockSamples = Math.max(64, Math.round(sampleRate * 0.1));
  const subEnergies: number[] = [];
  let peakLinear = 0;

  let accum = 0;
  let countInSub = 0;

  for (let i = 0; i < totalSamples; i++) {
    const rawL = left[i];
    const rawR = right[i];
    const absL = Math.abs(rawL);
    const absR = Math.abs(rawR);
    if (absL > peakLinear) peakLinear = absL;
    if (absR > peakLinear) peakLinear = absR;

    const kL = stepBiquad(stepBiquad(rawL, shelf, stLS), highpass, stLH);
    const kR = stepBiquad(stepBiquad(rawR, shelf, stRS), highpass, stRH);
    accum += kL * kL + kR * kR;
    countInSub++;

    if (countInSub >= subBlockSamples) {
      subEnergies.push(accum / countInSub);
      accum = 0;
      countInSub = 0;
    }
  }

  if (countInSub > 0 && subEnergies.length === 0) {
    subEnergies.push(accum / countInSub);
  }

  const blockMeans: number[] = [];
  if (subEnergies.length >= 4) {
    for (let i = 0; i <= subEnergies.length - 4; i++) {
      blockMeans.push(
        (subEnergies[i] + subEnergies[i + 1] + subEnergies[i + 2] + subEnergies[i + 3]) * 0.25
      );
    }
  } else if (subEnergies.length > 0) {
    const avg = subEnergies.reduce((sum, v) => sum + v, 0) / subEnergies.length;
    blockMeans.push(avg);
  }

  // Absolute gate at -70 LUFS (BS.1770)
  const absGateMean = Math.pow(10, (-70 + 0.691) / 10);
  const aboveAbs = blockMeans.filter((m) => m > absGateMean);
  if (aboveAbs.length === 0) {
    return {
      integratedLufs: -120,
      peakLinear,
      peakDbfs: linearToDb(peakLinear),
      isSilent: true,
      blockCount: 0
    };
  }

  const ungatedMean = aboveAbs.reduce((sum, v) => sum + v, 0) / aboveAbs.length;
  const ungatedLufs = -0.691 + 10 * Math.log10(Math.max(1e-12, ungatedMean));

  // Relative gate at -10 LU below ungated average
  const relGateMean = Math.pow(10, (ungatedLufs - 10 + 0.691) / 10);
  const aboveRel = aboveAbs.filter((m) => m >= relGateMean);
  const finalPool = aboveRel.length > 0 ? aboveRel : aboveAbs;
  const gatedMean = finalPool.reduce((sum, v) => sum + v, 0) / finalPool.length;
  const integratedLufs = -0.691 + 10 * Math.log10(Math.max(1e-12, gatedMean));
  const isSilent = integratedLufs <= SILENCE_GATE_LUFS || peakLinear < 1e-4;

  return {
    integratedLufs: Math.round(integratedLufs * 100) / 100,
    peakLinear,
    peakDbfs: Math.round(linearToDb(peakLinear) * 100) / 100,
    isSilent,
    blockCount: finalPool.length
  };
}

/**
 * Computes clamped loudness normalization gain (dB) toward `-14 LUFS`.
 * Silent tracks return `0 dB` so background hiss is never boosted.
 */
export function computeNormalizationGainDb(
  measuredLufs: number,
  options?: {
    targetLufs?: number;
    maxGainDb?: number;
    minGainDb?: number;
    silenceGateLufs?: number;
  }
): number {
  const targetLufs = options?.targetLufs ?? TARGET_INTEGRATED_LUFS;
  const maxGainDb = options?.maxGainDb ?? MAX_NORMALIZE_GAIN_DB;
  const minGainDb = options?.minGainDb ?? MIN_NORMALIZE_GAIN_DB;
  const silenceGateLufs = options?.silenceGateLufs ?? SILENCE_GATE_LUFS;

  if (!Number.isFinite(measuredLufs) || measuredLufs <= silenceGateLufs) {
    return 0;
  }
  const rawDeltaDb = targetLufs - measuredLufs;
  const clamped = Math.max(minGainDb, Math.min(maxGainDb, rawDeltaDb));
  return Math.round(clamped * 100) / 100;
}

/**
 * Smooth soft-knee peak limiter guaranteed to stay within `[-ceiling, +ceiling]`
 * (default `-1 dBTP` ≈ 0.89125). Linear and transparent below the knee threshold.
 */
export function applySoftLimiterSample(
  sample: number,
  ceilingLinear = SOFT_LIMITER_CEILING_LINEAR,
  kneeStartRatio = 0.78
): number {
  if (!Number.isFinite(sample)) return 0;
  const abs = Math.abs(sample);
  const safeCeiling = Math.max(0.05, Math.min(1, ceilingLinear));
  const kneeStart = safeCeiling * Math.max(0.2, Math.min(0.95, kneeStartRatio));
  if (abs <= kneeStart) return sample;

  const kneeWidth = Math.max(1e-6, safeCeiling - kneeStart);
  const excess = (abs - kneeStart) / kneeWidth;
  // Smooth C1 saturation approaching safeCeiling asymptotically without harsh clipping
  const compressed = kneeStart + kneeWidth * Math.tanh(excess);
  const clamped = Math.min(safeCeiling, compressed);
  return sample < 0 ? -clamped : clamped;
}

/**
 * Two-pass stereo mastering stage run on the 48 kHz OfflineAudioContext PCM output:
 * - Pass 1: measure real K-weighted loudness (`-14 LUFS`, silence gate, max +9 dB boost)
 * - Pass 2: apply gain and soft peak limiter (`-1 dBTP`) in place to avoid clipping
 */
export function masterStereoPcm(
  left: Float32Array,
  right: Float32Array,
  sampleRate = EXPORT_AUDIO_SAMPLE_RATE,
  options?: {
    autoNormalizeLoudness?: boolean;
    targetLufs?: number;
    maxGainDb?: number;
    ceilingLinear?: number;
  }
): MasteringStats {
  const autoNormalize = options?.autoNormalizeLoudness ?? true;
  const ceilingLinear = options?.ceilingLinear ?? SOFT_LIMITER_CEILING_LINEAR;

  const measurement = measureIntegratedLufs(left, right, sampleRate);
  const appliedGainDb =
    autoNormalize && !measurement.isSilent
      ? computeNormalizationGainDb(measurement.integratedLufs, {
          targetLufs: options?.targetLufs,
          maxGainDb: options?.maxGainDb
        })
      : 0;

  const linearGain = dbToLinear(appliedGainDb);
  const kneeStart = ceilingLinear * 0.78;
  const totalSamples = Math.min(left.length, right.length);

  let outputPeak = 0;
  let limitedSamples = 0;

  for (let i = 0; i < totalSamples; i++) {
    const gL = left[i] * linearGain;
    const gR = right[i] * linearGain;
    if (Math.abs(gL) > kneeStart || Math.abs(gR) > kneeStart) {
      limitedSamples++;
    }
    const outL = applySoftLimiterSample(gL, ceilingLinear);
    const outR = applySoftLimiterSample(gR, ceilingLinear);
    left[i] = outL;
    right[i] = outR;
    const p = Math.max(Math.abs(outL), Math.abs(outR));
    if (p > outputPeak) outputPeak = p;
  }

  return {
    measuredLufs: measurement.integratedLufs,
    appliedGainDb,
    inputPeakDbfs: measurement.peakDbfs,
    outputPeakDbfs: Math.round(linearToDb(outputPeak) * 100) / 100,
    limitedSamples,
    isSilent: measurement.isSilent
  };
}
