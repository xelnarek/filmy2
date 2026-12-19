import type {
  AudioTrackItem,
  ProjectSettings,
  TimelineItem
} from '../types/project.ts';
import type { SpeechWindow } from './audioExtractor.ts';

/**
 * Shared ducking timing constants used identically by live editor preview
 * and offline 48 kHz MP4 export so music ducks with the exact same feel.
 */
export const DUCK_ATTACK_SEC = 0.14;
export const DUCK_HOLD_GAP_SEC = 0.24;
export const DUCK_RELEASE_SEC = 0.28;

export interface DuckSpeechWindow {
  startSec: number;
  endSec: number;
  source: 'voiceover' | 'video';
}

export interface DuckRampPoint {
  timeSec: number;
  multiplier: number;
}

const MIN_WINDOW_SEC = 0.05;

/**
 * Pure helper: returns the target ducking floor multiplier (0.1 .. 1.0)
 * for an audio track when speech is active.
 */
export function computeTrackDuckFloor(
  track: Pick<AudioTrackItem, 'trackType' | 'duckingDisabled'>,
  settings: Pick<ProjectSettings, 'audioDucking' | 'duckingIntensity'>
): number {
  if (!settings.audioDucking || track.trackType !== 'music' || track.duckingDisabled) {
    return 1;
  }
  const intensity = Math.max(0, Math.min(90, Number(settings.duckingIntensity) || 0));
  return Math.round(Math.max(0.1, 1 - intensity / 100) * 1000) / 1000;
}

/**
 * Maps clip-relative detected speech windows onto timeline coordinates,
 * accurately respecting trim (`sourceStart`), duration, playback speed, and mute state.
 */
export function mapClipSpeechWindowsToTimeline(
  item: Pick<
    TimelineItem,
    'timelineStart' | 'duration' | 'sourceStart' | 'speed' | 'muted' | 'volume'
  >,
  clipWindows: readonly SpeechWindow[],
  maxTimelineDuration?: number
): DuckSpeechWindow[] {
  if (
    item.muted ||
    (typeof item.volume === 'number' && item.volume <= 0.01) ||
    !clipWindows ||
    clipWindows.length === 0 ||
    item.duration <= MIN_WINDOW_SEC
  ) {
    return [];
  }

  const speed = Math.max(0.25, Math.min(4, Number(item.speed) || 1));
  const srcStart = Math.max(0, Number(item.sourceStart) || 0);
  const srcEnd = srcStart + item.duration * speed;
  const limitEnd =
    typeof maxTimelineDuration === 'number' && Number.isFinite(maxTimelineDuration)
      ? Math.min(maxTimelineDuration, item.timelineStart + item.duration)
      : item.timelineStart + item.duration;

  const mapped: DuckSpeechWindow[] = [];
  for (const w of clipWindows) {
    if (!Number.isFinite(w.startSec) || !Number.isFinite(w.endSec)) continue;
    const overlapStart = Math.max(srcStart, w.startSec);
    const overlapEnd = Math.min(srcEnd, w.endSec);
    if (overlapEnd - overlapStart < MIN_WINDOW_SEC) continue;

    const tlStart = Math.max(
      item.timelineStart,
      item.timelineStart + (overlapStart - srcStart) / speed
    );
    const tlEnd = Math.min(
      limitEnd,
      item.timelineStart + (overlapEnd - srcStart) / speed
    );
    if (tlEnd - tlStart < MIN_WINDOW_SEC) continue;

    mapped.push({
      startSec: Math.round(tlStart * 1000) / 1000,
      endSec: Math.round(tlEnd * 1000) / 1000,
      source: 'video'
    });
  }
  return mapped;
}

/**
 * Merges overlapping or nearly adjacent speech windows across A2 voiceover
 * and V1 video speech so music does not pump between consecutive words.
 */
export function mergeDuckSpeechWindows(
  windows: readonly DuckSpeechWindow[],
  holdGapSec = DUCK_HOLD_GAP_SEC
): DuckSpeechWindow[] {
  const valid = windows
    .filter(
      (w) =>
        Number.isFinite(w.startSec) &&
        Number.isFinite(w.endSec) &&
        w.endSec > w.startSec
    )
    .map((w) => ({
      startSec: Math.max(0, w.startSec),
      endSec: Math.max(0, w.endSec),
      source: w.source
    }))
    .sort((a, b) => a.startSec - b.startSec);

  if (valid.length === 0) return [];

  const merged: DuckSpeechWindow[] = [valid[0]];
  for (let i = 1; i < valid.length; i++) {
    const curr = valid[i];
    const prev = merged[merged.length - 1];
    if (curr.startSec - prev.endSec <= holdGapSec) {
      prev.endSec = Math.max(prev.endSec, curr.endSec);
      // Preserve 'voiceover' attribution if either side contains explicit voiceover
      if (curr.source === 'voiceover') prev.source = 'voiceover';
    } else {
      merged.push(curr);
    }
  }
  return merged;
}

export interface BuildDuckSpeechWindowsInput {
  audioTracks: readonly Pick<
    AudioTrackItem,
    'id' | 'trackType' | 'muted' | 'timelineStart' | 'duration'
  >[];
  timelineItems: readonly Pick<
    TimelineItem,
    'clipId' | 'timelineStart' | 'duration' | 'sourceStart' | 'speed' | 'muted' | 'volume'
  >[];
  clipSpeechMap?: ReadonlyMap<string, readonly SpeechWindow[]>;
  soloTrackIds?: ReadonlySet<string>;
  hasSoloAudioTracks?: boolean;
  includeVideoSpeech?: boolean;
  maxTimelineDuration?: number;
}

/**
 * Produces the canonical merged list of active speech regions from BOTH:
 * - explicit A2 voiceover tracks
 * - detected speech windows inside V1 video clips (unless disabled)
 */
export function buildDuckSpeechWindows(input: BuildDuckSpeechWindowsInput): DuckSpeechWindow[] {
  const {
    audioTracks,
    timelineItems,
    clipSpeechMap,
    soloTrackIds,
    hasSoloAudioTracks = false,
    includeVideoSpeech = true,
    maxTimelineDuration
  } = input;

  const raw: DuckSpeechWindow[] = [];

  for (const track of audioTracks) {
    if (track.trackType !== 'voiceover' || track.muted || track.duration <= MIN_WINDOW_SEC) {
      continue;
    }
    if (hasSoloAudioTracks && soloTrackIds && !soloTrackIds.has(track.id)) {
      continue;
    }
    const startSec = Math.max(0, track.timelineStart);
    const endSec =
      typeof maxTimelineDuration === 'number' && Number.isFinite(maxTimelineDuration)
        ? Math.min(maxTimelineDuration, startSec + track.duration)
        : startSec + track.duration;
    if (endSec - startSec >= MIN_WINDOW_SEC) {
      raw.push({ startSec, endSec, source: 'voiceover' });
    }
  }

  if (includeVideoSpeech && clipSpeechMap && clipSpeechMap.size > 0 && !hasSoloAudioTracks) {
    for (const item of timelineItems) {
      const clipWindows = clipSpeechMap.get(item.clipId);
      if (!clipWindows || clipWindows.length === 0) continue;
      raw.push(...mapClipSpeechWindowsToTimeline(item, clipWindows, maxTimelineDuration));
    }
  }

  return mergeDuckSpeechWindows(raw, DUCK_HOLD_GAP_SEC);
}

/**
 * Evaluates the exact ducking envelope multiplier (`duckFloor .. 1.0`) at time `timeSec`
 * using smooth linear attack/release ramps identical to offline MP4 export.
 */
export function evaluateDuckGainAtTime(
  track: Pick<AudioTrackItem, 'trackType' | 'duckingDisabled'>,
  timeSec: number,
  speechWindows: readonly DuckSpeechWindow[],
  settings: Pick<ProjectSettings, 'audioDucking' | 'duckingIntensity'>,
  attackSec = DUCK_ATTACK_SEC,
  releaseSec = DUCK_RELEASE_SEC
): number {
  const floor = computeTrackDuckFloor(track, settings);
  if (floor >= 1 || speechWindows.length === 0 || !Number.isFinite(timeSec)) {
    return 1;
  }

  let lowestMultiplier = 1;
  for (const w of speechWindows) {
    const rampDownStart = w.startSec - attackSec;
    const rampUpEnd = w.endSec + releaseSec;
    if (timeSec <= rampDownStart || timeSec >= rampUpEnd) continue;

    let mult = 1;
    if (timeSec >= w.startSec && timeSec <= w.endSec) {
      mult = floor;
    } else if (timeSec < w.startSec) {
      const t = attackSec > 0 ? (timeSec - rampDownStart) / attackSec : 1;
      mult = 1 - (1 - floor) * Math.max(0, Math.min(1, t));
    } else {
      const t = releaseSec > 0 ? (timeSec - w.endSec) / releaseSec : 1;
      mult = floor + (1 - floor) * Math.max(0, Math.min(1, t));
    }

    if (mult < lowestMultiplier) {
      lowestMultiplier = mult;
    }
  }

  return Math.round(lowestMultiplier * 10000) / 10000;
}

/**
 * Generates exact timeline ramp keyframes for scheduling a WebAudio GainNode
 * inside `OfflineAudioContext` so exported MP4 ducking matches `evaluateDuckGainAtTime`.
 */
export function buildDuckEnvelopeRamps(params: {
  track: Pick<AudioTrackItem, 'trackType' | 'duckingDisabled' | 'timelineStart' | 'duration'>;
  speechWindows: readonly DuckSpeechWindow[];
  settings: Pick<ProjectSettings, 'audioDucking' | 'duckingIntensity'>;
  trackPlayDurationSec?: number;
  attackSec?: number;
  releaseSec?: number;
}): DuckRampPoint[] {
  const {
    track,
    speechWindows,
    settings,
    trackPlayDurationSec,
    attackSec = DUCK_ATTACK_SEC,
    releaseSec = DUCK_RELEASE_SEC
  } = params;

  const floor = computeTrackDuckFloor(track, settings);
  if (floor >= 1 || speechWindows.length === 0) return [];

  const trackStart = Math.max(0, track.timelineStart);
  const trackDur = Math.max(0, trackPlayDurationSec ?? track.duration);
  const trackEnd = trackStart + trackDur;
  if (trackDur <= MIN_WINDOW_SEC) return [];

  const merged = mergeDuckSpeechWindows(speechWindows, attackSec + releaseSec);
  const points: DuckRampPoint[] = [];

  for (const w of merged) {
    const rampDownStart = w.startSec - attackSec;
    const rampUpEnd = w.endSec + releaseSec;
    if (rampUpEnd <= trackStart || rampDownStart >= trackEnd) continue;

    // Sample the exact envelope boundaries clipped to the track's active span
    const candidateTimes = [
      Math.max(trackStart, rampDownStart),
      Math.max(trackStart, w.startSec),
      Math.min(trackEnd, w.endSec),
      Math.min(trackEnd, rampUpEnd)
    ];

    for (const t of candidateTimes) {
      const clampedT = Math.max(trackStart, Math.min(trackEnd, t));
      const mult = evaluateDuckGainAtTime(track, clampedT, merged, settings, attackSec, releaseSec);
      const prev = points[points.length - 1];
      if (!prev || Math.abs(clampedT - prev.timeSec) > 0.002) {
        points.push({ timeSec: Math.round(clampedT * 1000) / 1000, multiplier: mult });
      } else {
        prev.multiplier = Math.min(prev.multiplier, mult);
      }
    }
  }

  return points.sort((a, b) => a.timeSec - b.timeSec);
}

/**
 * Applies the shared ducking envelope directly to a WebAudio `AudioParam`
 * (e.g., an isolated ducking `GainNode` connected in series with the track fade node)
 * so fade-in/out and ducking multiply cleanly without overwriting each other.
 */
export function scheduleDuckEnvelopeOnGainParam(params: {
  gainParam: AudioParam;
  baseStartTimeSec: number;
  track: Pick<AudioTrackItem, 'trackType' | 'duckingDisabled' | 'timelineStart' | 'duration'>;
  speechWindows: readonly DuckSpeechWindow[];
  settings: Pick<ProjectSettings, 'audioDucking' | 'duckingIntensity'>;
  trackPlayDurationSec: number;
}): boolean {
  const { gainParam, baseStartTimeSec, track, speechWindows, settings, trackPlayDurationSec } =
    params;
  const ramps = buildDuckEnvelopeRamps({
    track,
    speechWindows,
    settings,
    trackPlayDurationSec
  });
  if (ramps.length === 0) return false;

  const trackStart = Math.max(0, track.timelineStart);
  const startAt = baseStartTimeSec + trackStart;
  const initialMult = evaluateDuckGainAtTime(track, trackStart, speechWindows, settings);
  gainParam.setValueAtTime(initialMult, startAt);

  for (const pt of ramps) {
    const absTime = baseStartTimeSec + pt.timeSec;
    if (absTime <= startAt + 0.001) {
      gainParam.setValueAtTime(pt.multiplier, startAt);
    } else {
      gainParam.linearRampToValueAtTime(pt.multiplier, absTime);
    }
  }

  return true;
}

/**
 * Lightweight acoustic speech-window detector directly on an AudioBuffer
 * (averages channels and uses RMS + adaptive noise floor, no resampling needed).
 */
export function detectSpeechWindowsFromAudioBuffer(buffer: {
  sampleRate: number;
  length: number;
  numberOfChannels: number;
  getChannelData: (ch: number) => Float32Array;
}): SpeechWindow[] {
  const sr = buffer.sampleRate;
  const totalLen = buffer.length;
  if (!sr || sr <= 0 || totalLen <= 0) return [];

  const chCount = Math.max(1, Math.min(2, buffer.numberOfChannels));
  const ch0 = buffer.getChannelData(0);
  const ch1 = chCount > 1 ? buffer.getChannelData(1) : null;

  const winSamples = Math.max(400, Math.round(sr * 0.05)); // 50 ms RMS frames
  const numFrames = Math.floor(totalLen / winSamples);
  if (numFrames === 0) return [];

  const energies: number[] = new Array(numFrames);
  for (let f = 0; f < numFrames; f++) {
    let sumSq = 0;
    const base = f * winSamples;
    // Stride by 2 samples on >= 32 kHz buffers to keep detection instant on mobile
    const stride = sr >= 32_000 ? 2 : 1;
    let counted = 0;
    for (let i = 0; i < winSamples; i += stride) {
      const s = ch1 ? (ch0[base + i] + ch1[base + i]) * 0.5 : ch0[base + i];
      sumSq += s * s;
      counted++;
    }
    energies[f] = Math.sqrt(sumSq / Math.max(1, counted));
  }

  const sorted = [...energies].sort((a, b) => a - b);
  const noiseFloor = sorted[Math.floor(sorted.length * 0.2)] || 0;
  const peak = sorted[sorted.length - 1] || 0;
  if (peak < 0.008) return [];

  const threshold = Math.max(0.015, Math.min(peak * 0.35, noiseFloor * 2.5 + 0.008));
  const stepSec = winSamples / sr;
  const totalDur = totalLen / sr;

  const raw: SpeechWindow[] = [];
  let inSpeech = false;
  let startFrame = 0;

  for (let f = 0; f < numFrames; f++) {
    const active = energies[f] >= threshold;
    if (active && !inSpeech) {
      inSpeech = true;
      startFrame = f;
    } else if (!active && inSpeech) {
      inSpeech = false;
      raw.push({
        startSec: startFrame * stepSec,
        endSec: f * stepSec
      });
    }
  }
  if (inSpeech) {
    raw.push({
      startSec: startFrame * stepSec,
      endSec: totalDur
    });
  }

  const merged: SpeechWindow[] = [];
  for (const w of raw) {
    const prev = merged[merged.length - 1];
    if (prev && w.startSec - prev.endSec <= 0.38) {
      prev.endSec = w.endSec;
    } else {
      merged.push({ ...w });
    }
  }

  return merged
    .filter((w) => w.endSec - w.startSec >= 0.16)
    .map((w) => ({
      startSec: Math.round(Math.max(0, w.startSec - 0.05) * 1000) / 1000,
      endSec: Math.round(Math.min(totalDur, w.endSec + 0.08) * 1000) / 1000
    }));
}
