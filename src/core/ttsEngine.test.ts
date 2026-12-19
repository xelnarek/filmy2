import test from 'node:test';
import assert from 'node:assert/strict';
import {
  POLISH_TTS_VOICES,
  POLISH_TTS_STYLES,
  parseWavDurationSec,
  createSyntheticWavBlob,
  createVoiceoverTrackItem
} from './ttsEngine.ts';

test('POLISH_TTS_VOICES contains full set of distinct voices', () => {
  assert.equal(POLISH_TTS_VOICES.length, 5);
  const ids = POLISH_TTS_VOICES.map((v) => v.id);
  assert.ok(ids.includes('Kore'));
  assert.ok(ids.includes('Puck'));
  assert.ok(ids.includes('Fenrir'));
  assert.ok(ids.includes('Zephyr'));
  assert.ok(ids.includes('Charon'));
});

test('POLISH_TTS_STYLES provides natural, viral, and cinema options', () => {
  assert.ok(POLISH_TTS_STYLES.length >= 4);
  const styleIds = POLISH_TTS_STYLES.map((s) => s.id);
  assert.ok(styleIds.includes('natural'));
  assert.ok(styleIds.includes('viral_hook'));
  assert.ok(styleIds.includes('cinema'));
});

test('createSyntheticWavBlob generates valid RIFF WAVE buffer with correct duration', async () => {
  const blob = createSyntheticWavBlob(2.5, 24000);
  assert.equal(blob.type, 'audio/wav');
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  assert.ok(bytes.length > 44);

  const parsedDuration = parseWavDurationSec(bytes);
  assert.equal(parsedDuration, 2.5);
});

test('createVoiceoverTrackItem sets trackType to voiceover and enables ducking', () => {
  const blob = createSyntheticWavBlob(3, 24000);
  const track = createVoiceoverTrackItem(blob, 3, 'Lektor Test');

  assert.equal(track.trackType, 'voiceover');
  assert.equal(track.duration, 3);
  assert.equal(track.duckingDisabled, false);
  assert.ok(track.id.startsWith('tts-'));
  assert.ok(track.objectUrl.startsWith('blob:') || track.objectUrl.length > 0);
});
