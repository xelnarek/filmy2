import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeBpmBeatMarkers,
  computeWaveformPeaksFromSamples,
  createMonoAnalysisSamples,
  sliceWaveformPeaksForRange,
  type AudioAnalysisBufferSource
} from './audioAnalyzer';
import {
  buildBeatMarkersFromGrid,
  detectBeatMarkersFromSamples,
  filterBeatMarkersForView,
  snapCutToStrongBeat
} from './beatMarkers';

function fakeBuffer(
  channels: Float32Array[],
  sampleRate: number
): AudioAnalysisBufferSource {
  const length = channels[0]?.length || 0;
  return {
    sampleRate,
    length,
    numberOfChannels: channels.length,
    duration: sampleRate > 0 ? length / sampleRate : 0,
    getChannelData(channel: number) {
      return channels[channel];
    }
  };
}

test('audio analysis downmixes stereo and downsamples without allocating a full-length mono copy', () => {
  const source = fakeBuffer(
    [
      new Float32Array([1, 3, 5, 7]),
      new Float32Array([3, 5, 7, 9])
    ],
    16_000
  );

  const result = createMonoAnalysisSamples(source, { targetSampleRate: 8_000 });

  assert.equal(result.sampleRate, 8_000);
  assert.equal(result.sourceOffsetSec, 0);
  assert.deepEqual(Array.from(result.samples), [3, 7]);
});

test('audio analysis extracts only the requested source interval', () => {
  const mono = Float32Array.from({ length: 10_000 }, (_, index) => index / 10_000);
  const source = fakeBuffer([mono], 1_000);

  const result = createMonoAnalysisSamples(source, {
    startSec: 2,
    endSec: 3,
    targetSampleRate: 8_000
  });

  assert.equal(result.sourceOffsetSec, 2);
  assert.equal(result.sampleRate, 1_000);
  assert.equal(result.samples.length, 1_000);
  assert.equal(result.samples[0], mono[2_000]);
  assert.equal(result.samples[result.samples.length - 1], mono[2_999]);
});

test('audio analysis caps its working sample rate and returns an empty buffer for empty ranges', () => {
  const source = fakeBuffer([new Float32Array(48_000)], 48_000);
  const reduced = createMonoAnalysisSamples(source, { targetSampleRate: 24_000 });
  assert.ok(reduced.sampleRate <= 24_000);
  assert.ok(reduced.samples.length < source.length);

  const empty = createMonoAnalysisSamples(source, { startSec: 2, endSec: 1 });
  assert.equal(empty.samples.length, 0);
});

test('computeWaveformPeaksFromSamples and sliceWaveformPeaksForRange produce normalized subranges', () => {
  const samples = new Float32Array(1_000);
  for (let i = 0; i < 500; i++) samples[i] = 0.2;
  for (let i = 500; i < 1_000; i++) samples[i] = 0.9;

  const peaks = computeWaveformPeaksFromSamples(samples, 20);
  assert.equal(peaks.length, 20);
  assert.ok(peaks[15] > peaks[2]);
  assert.ok(peaks.every((p) => p >= 0.06 && p <= 1));

  const secondHalf = sliceWaveformPeaksForRange(peaks, 0.55, 0.95, 10);
  assert.equal(secondHalf.length, 10);
  assert.ok(secondHalf.every((p) => p > 0.8));
});

test('computeBpmBeatMarkers generates beat and bar timestamps cleanly', () => {
  const grid = computeBpmBeatMarkers(120, 4.1, 0);
  assert.ok(grid);
  assert.equal(grid.intervalSec, 0.5);
  assert.deepEqual(grid.bars, [0, 2, 4]);
  assert.equal(grid.beats.length, 9);

  assert.equal(computeBpmBeatMarkers(0, 10), null);
});

test('beatMarkers produces weighted markers, filters by sensitivity, caps zoom density, and snaps cuts', () => {
  const grid = computeBpmBeatMarkers(120, 16, 0);
  const markers = buildBeatMarkersFromGrid(grid);
  assert.ok(markers.length > 0);
  assert.equal(markers[0].strength, 1.0); // bar downbeat

  const lowOnly = filterBeatMarkersForView(markers, 16, 100, 'low');
  const medOnly = filterBeatMarkersForView(markers, 16, 100, 'medium');
  const highOnly = filterBeatMarkersForView(markers, 16, 100, 'high');
  assert.ok(lowOnly.length <= medOnly.length);
  assert.ok(medOnly.length <= highOnly.length);

  // Zooming out caps dot density aggressively
  const zoomedOut = filterBeatMarkersForView(markers, 120, 50, 'high');
  const zoomedIn = filterBeatMarkersForView(markers, 120, 400, 'high');
  assert.ok(zoomedOut.length <= zoomedIn.length);

  const snapped = snapCutToStrongBeat(2.15, markers, { maxShiftSec: 0.3, minStrength: 0.78 });
  assert.equal(snapped.snapped, true);
  assert.equal(snapped.timeSec, 2);

  // PCM onset detection picks rhythmic impulses
  const sr = 1000;
  const pcm = new Float32Array(sr * 4);
  for (const sec of [0.5, 1.5, 2.5, 3.5]) {
    const start = Math.round(sec * sr);
    for (let i = 0; i < 60; i++) pcm[start + i] = 0.9;
  }
  const onsets = detectBeatMarkersFromSamples(pcm, sr);
  assert.ok(onsets.length >= 3, `Expected >=3 rhythmic onsets, got ${onsets.length}`);
});

