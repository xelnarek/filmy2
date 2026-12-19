import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SFX_LIBRARY,
  createSfxAudioTrackItem,
  encodePcmToWavBytes,
  synthesizeSfxPcmSamples
} from './sfxLibrary';

test('SFX_LIBRARY presets synthesize finite non-zero mono PCM samples within [-1, 1]', () => {
  assert.equal(SFX_LIBRARY.length, 8);
  const sampleRate = 44100;

  for (const preset of SFX_LIBRARY) {
    const samples = synthesizeSfxPcmSamples(preset.id, sampleRate);
    const expectedMinLength = Math.max(1024, Math.round(preset.durationSec * sampleRate));
    assert.equal(samples.length, expectedMinLength, `Unexpected sample length for ${preset.id}`);

    let maxAbs = 0;
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      assert.ok(Number.isFinite(s), `Non-finite sample at ${i} in ${preset.id}`);
      assert.ok(s >= -1 && s <= 1, `Out-of-range sample ${s} in ${preset.id}`);
      maxAbs = Math.max(maxAbs, Math.abs(s));
    }
    assert.ok(maxAbs > 0.05, `Silent SFX synthesized for ${preset.id} (maxAbs=${maxAbs})`);
  }
});

test('encodePcmToWavBytes generates standard RIFF/WAVE 16-bit PCM bytes', () => {
  const samples = synthesizeSfxPcmSamples('sfx_pop', 22050);
  const wav = encodePcmToWavBytes(samples, 22050);

  assert.equal(wav.byteLength, 44 + samples.length * 2);
  assert.equal(String.fromCharCode(wav[0], wav[1], wav[2], wav[3]), 'RIFF');
  assert.equal(String.fromCharCode(wav[8], wav[9], wav[10], wav[11]), 'WAVE');
  assert.equal(String.fromCharCode(wav[12], wav[13], wav[14], wav[15]), 'fmt ');
  assert.equal(String.fromCharCode(wav[36], wav[37], wav[38], wav[39]), 'data');

  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  assert.equal(view.getUint16(22, true), 1); // mono
  assert.equal(view.getUint32(24, true), 22050); // sampleRate
  assert.equal(view.getUint16(34, true), 16); // bitsPerSample
});

test('createSfxAudioTrackItem builds an sfx AudioTrackItem anchored at playhead', () => {
  const preset = SFX_LIBRARY[2]; // sfx_cinematic_boom
  const track = createSfxAudioTrackItem(preset, 4.3567);

  assert.equal(track.trackType, 'sfx');
  assert.equal(track.sfxId, preset.id);
  assert.equal(track.name, preset.name);
  assert.equal(track.timelineStart, 4.357);
  assert.equal(track.duration, preset.durationSec);
  assert.equal(track.sourceDuration, preset.durationSec);
  assert.equal(track.duckingDisabled, true);
  assert.equal(track.muted, false);
});
