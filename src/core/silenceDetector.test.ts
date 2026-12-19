import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SILENCE_DETECTOR_OPTIONS,
  analyzePcmSilence,
  computeSpeechOverlapRatio,
  dbToLinear,
  detectSilenceRangesFromPcm,
  detectSpeechSegmentsFromPcm,
  pickPreferredAudioFadeSec
} from './silenceDetector.ts';

function buildTestPcm(segments: Array<{ durationSec: number; amplitude: number }>, sampleRate = 1000): Float32Array {
  const totalSamples = segments.reduce((acc, s) => acc + Math.round(s.durationSec * sampleRate), 0);
  const out = new Float32Array(totalSamples);
  let cursor = 0;
  for (const seg of segments) {
    const count = Math.round(seg.durationSec * sampleRate);
    for (let i = 0; i < count; i++) {
      // Simple sine wave so RMS = amplitude / sqrt(2)
      out[cursor + i] = seg.amplitude * Math.sin((2 * Math.PI * 100 * i) / sampleRate);
    }
    cursor += count;
  }
  return out;
}

test('DEFAULT_SILENCE_DETECTOR_OPTIONS match Etap 4B specification', () => {
  assert.equal(DEFAULT_SILENCE_DETECTOR_OPTIONS.thresholdDb, -38);
  assert.equal(DEFAULT_SILENCE_DETECTOR_OPTIONS.minPauseMs, 450);
  assert.equal(DEFAULT_SILENCE_DETECTOR_OPTIONS.speechMarginMs, 120);
  assert.equal(DEFAULT_SILENCE_DETECTOR_OPTIONS.minSegmentMs, 250);
  assert.equal(DEFAULT_SILENCE_DETECTOR_OPTIONS.edgeFadeMs, 20);
});

test('dbToLinear converts dBFS accurately', () => {
  assert.equal(dbToLinear(0), 1);
  assert.ok(Math.abs(dbToLinear(-20) - 0.1) < 1e-6);
  assert.ok(Math.abs(dbToLinear(-38) - Math.pow(10, -38 / 20)) < 1e-6);
});

test('pickPreferredAudioFadeSec clamps fade strictly within 15-25 ms', () => {
  assert.equal(pickPreferredAudioFadeSec(), 0.02);
  assert.equal(pickPreferredAudioFadeSec(5), 0.015);
  assert.equal(pickPreferredAudioFadeSec(50), 0.025);
});

test('analyzePcmSilence detects speech segments and long silence pauses while bridging short gaps', () => {
  const sampleRate = 1000;
  // 1.0s silence, 1.0s speech, 0.2s micro-pause (<450ms -> merged), 1.0s speech, 1.0s silence
  const pcm = buildTestPcm(
    [
      { durationSec: 1.0, amplitude: 0.001 },
      { durationSec: 1.0, amplitude: 0.25 },
      { durationSec: 0.2, amplitude: 0.001 },
      { durationSec: 1.0, amplitude: 0.25 },
      { durationSec: 1.0, amplitude: 0.001 }
    ],
    sampleRate
  );

  const result = analyzePcmSilence(pcm, sampleRate);
  assert.equal(result.speechSegments.length, 1, 'Short 200ms pause should be merged into one speech segment');
  const speech = result.speechSegments[0];
  assert.ok(speech.start < 1.0 && speech.start >= 0.8, `Expected speech margin before 1.0s, got ${speech.start}`);
  assert.ok(speech.end > 3.2 && speech.end <= 3.4, `Expected speech margin after 3.2s, got ${speech.end}`);
  assert.ok(result.silenceRanges.length >= 2);
});

test('detectSpeechSegmentsFromPcm filters tiny clicks below minSegmentMs', () => {
  const sampleRate = 1000;
  // Only a 0.08s burst inside silence
  const pcm = buildTestPcm(
    [
      { durationSec: 1.0, amplitude: 0.0 },
      { durationSec: 0.08, amplitude: 0.3 },
      { durationSec: 1.0, amplitude: 0.0 }
    ],
    sampleRate
  );
  const segs = detectSpeechSegmentsFromPcm(pcm, sampleRate, { minSegmentMs: 250 });
  assert.equal(segs.length, 0);
  const silences = detectSilenceRangesFromPcm(pcm, sampleRate, { minSegmentMs: 250 });
  assert.equal(silences.length, 1);
});

test('computeSpeechOverlapRatio returns accurate ratio between 0 and 1', () => {
  const speech = [{ start: 2, end: 5 }];
  assert.equal(computeSpeechOverlapRatio(0, 2, speech), 0);
  assert.equal(computeSpeechOverlapRatio(2, 4, speech), 1);
  assert.equal(computeSpeechOverlapRatio(1, 5, speech), 0.75);
});
