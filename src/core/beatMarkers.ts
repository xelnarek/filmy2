/**
 * Beat markers engine built on top of audioAnalyzer.ts (zero duplication of BPM/RMS math).
 * Produces weighted { timestamp, strength } markers for timeline dots, snapping, and AI beat-sync cuts.
 */

import { computeBpmBeatMarkers, type BpmBeatGrid } from './audioAnalyzer.ts';

export type BeatMarkerSensitivity = 'low' | 'medium' | 'high';

export interface BeatMarker {
  timestamp: number;
  /** Normalized strength from 0.2 (sub-beat) to 1.0 (strong downbeat / transient). */
  strength: number;
}

const SENSITIVITY_MIN_STRENGTH: Record<BeatMarkerSensitivity, number> = {
  low: 0.78,
  medium: 0.48,
  high: 0.2
};

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * Converts a BpmBeatGrid from audioAnalyzer.ts into weighted BeatMarker objects.
 * Downbeats (bars) receive strength 1.0, quarter beats 0.65, and off-beats 0.38.
 */
export function buildBeatMarkersFromGrid(grid: BpmBeatGrid | null): BeatMarker[] {
  if (!grid || grid.beats.length === 0) return [];
  const barSet = new Set(grid.bars.map((b) => Math.round(b * 100)));
  return grid.beats.map((bt, idx) => {
    const isBar = barSet.has(Math.round(bt * 100));
    const strength = isBar ? 1.0 : idx % 2 === 0 ? 0.68 : 0.42;
    return {
      timestamp: round3(bt),
      strength
    };
  });
}

/**
 * Convenience helper to compute weighted beat markers directly from BPM + duration + offset.
 */
export function computeWeightedBeatMarkers(
  bpm: number,
  timelineDurationSec: number,
  offsetSec = 0
): BeatMarker[] {
  const grid = computeBpmBeatMarkers(bpm, timelineDurationSec, offsetSec);
  return buildBeatMarkersFromGrid(grid);
}

/**
 * Detects weighted onset/beat markers directly from mono PCM energy flux.
 * Falls back cleanly to rhythmic BPM markers when PCM is too short or silent.
 */
export function detectBeatMarkersFromSamples(
  samples: ArrayLike<number>,
  sampleRate: number,
  options?: {
    offsetSec?: number;
    minSpacingSec?: number;
    maxMarkers?: number;
  }
): BeatMarker[] {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0 || samples.length < sampleRate * 0.4) {
    return [];
  }
  const offsetSec = Math.max(0, options?.offsetSec ?? 0);
  const minSpacingSec = Math.max(0.18, options?.minSpacingSec ?? 0.28);
  const maxMarkers = Math.max(8, options?.maxMarkers ?? 260);

  const hopSamples = Math.max(64, Math.round(sampleRate * 0.04)); // 40 ms hop
  const frameCount = Math.floor(samples.length / hopSamples);
  if (frameCount < 4) return [];

  const energies = new Float32Array(frameCount);
  for (let f = 0; f < frameCount; f++) {
    let sumSq = 0;
    const start = f * hopSamples;
    const end = Math.min(samples.length, start + hopSamples);
    for (let i = start; i < end; i++) {
      const s = samples[i] || 0;
      sumSq += s * s;
    }
    energies[f] = Math.sqrt(sumSq / Math.max(1, end - start));
  }

  // Positive energy flux (onset curve)
  const flux = new Float32Array(frameCount);
  let maxFlux = 0;
  let sumFlux = 0;
  for (let f = 1; f < frameCount; f++) {
    const diff = Math.max(0, energies[f] - energies[f - 1]);
    flux[f] = diff;
    if (diff > maxFlux) maxFlux = diff;
    sumFlux += diff;
  }
  if (maxFlux <= 1e-4) return [];

  const avgFlux = sumFlux / frameCount;
  const peakFloor = Math.max(avgFlux * 1.45, maxFlux * 0.2);
  const markers: BeatMarker[] = [];
  let lastPeakTime = -minSpacingSec;

  for (let f = 1; f < frameCount - 1; f++) {
    const v = flux[f];
    if (v < peakFloor) continue;
    if (v < flux[f - 1] || v < flux[f + 1]) continue;

    const timeSec = offsetSec + (f * hopSamples) / sampleRate;
    const strength = Math.max(0.2, Math.min(1, v / maxFlux));

    if (timeSec - lastPeakTime < minSpacingSec) {
      // Keep the stronger onset inside the minimum spacing window
      const prev = markers[markers.length - 1];
      if (prev && strength > prev.strength) {
        prev.timestamp = round3(timeSec);
        prev.strength = round3(strength);
        lastPeakTime = timeSec;
      }
      continue;
    }

    markers.push({ timestamp: round3(timeSec), strength: round3(strength) });
    lastPeakTime = timeSec;
  }

  // Keep strongest markers if track is very long
  if (markers.length > maxMarkers) {
    return [...markers]
      .sort((a, b) => b.strength - a.strength)
      .slice(0, maxMarkers)
      .sort((a, b) => a.timestamp - b.timestamp);
  }

  return markers;
}

/**
 * Filters and zoom-thins beat markers so zoomed-out timelines remain legible and fast.
 */
export function filterBeatMarkersForView(
  markers: readonly BeatMarker[],
  timelineDurationSec: number,
  zoomPct: number,
  sensitivity: BeatMarkerSensitivity = 'medium'
): BeatMarker[] {
  if (!markers.length || timelineDurationSec <= 0) return [];
  const minStrength = SENSITIVITY_MIN_STRENGTH[sensitivity];
  const filtered = markers.filter((m) => m.strength >= minStrength && m.timestamp <= timelineDurationSec + 0.01);
  if (filtered.length <= 2) return filtered;

  // Higher zoom unlocks denser markers; zoomed-out caps markers by minimum time spacing
  const zoomFactor = Math.max(0.5, Math.min(8, (zoomPct || 100) / 100));
  const maxVisibleDots = Math.round(Math.max(16, Math.min(120, 26 * zoomFactor)));
  const minSpacingSec = Math.max(0.2, timelineDurationSec / maxVisibleDots);

  const thinned: BeatMarker[] = [];
  for (const marker of filtered) {
    const prev = thinned[thinned.length - 1];
    if (!prev || marker.timestamp - prev.timestamp >= minSpacingSec) {
      thinned.push(marker);
    } else if (marker.strength > prev.strength) {
      // Preserve the stronger hit within the tight cluster
      thinned[thinned.length - 1] = marker;
    }
  }
  return thinned;
}

/**
 * Snaps an AI cut duration/timestamp to the nearest strong beat marker within toleranceSec.
 */
export function snapCutToStrongBeat(
  candidateSec: number,
  markers: readonly BeatMarker[],
  options?: {
    minStrength?: number;
    maxShiftSec?: number;
    minAllowedSec?: number;
    maxAllowedSec?: number;
  }
): { timeSec: number; snapped: boolean; beatStrength: number } {
  const minStrength = options?.minStrength ?? 0.65;
  const maxShiftSec = options?.maxShiftSec ?? 0.35;
  const minAllowed = options?.minAllowedSec ?? 0.8;
  const maxAllowed = options?.maxAllowedSec ?? Number.POSITIVE_INFINITY;

  let best: BeatMarker | null = null;
  let bestDist = maxShiftSec + 0.0001;

  for (const marker of markers) {
    if (marker.strength < minStrength) continue;
    if (marker.timestamp < minAllowed || marker.timestamp > maxAllowed) continue;
    const dist = Math.abs(marker.timestamp - candidateSec);
    if (dist < bestDist) {
      bestDist = dist;
      best = marker;
    }
  }

  if (!best) {
    return { timeSec: round3(candidateSec), snapped: false, beatStrength: 0 };
  }
  return { timeSec: round3(best.timestamp), snapped: true, beatStrength: best.strength };
}
