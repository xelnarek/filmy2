import test from 'node:test';
import assert from 'node:assert/strict';
import { detectVideoHasAudio } from './mediaProber';

test('video audio detection honours reliable Firefox audio metadata', () => {
  assert.equal(detectVideoHasAudio({ mozHasAudio: true }), true);
  assert.equal(detectVideoHasAudio({ mozHasAudio: false, audioTracks: { length: 1 } }), false);
});

test('video audio detection uses an exposed audio track list when available', () => {
  assert.equal(detectVideoHasAudio({ audioTracks: { length: 1 } }), true);
  assert.equal(detectVideoHasAudio({ audioTracks: { length: 0 } }), false);
});

test('video audio detection does not classify an undecoded Chrome video as silent', () => {
  assert.equal(detectVideoHasAudio({}), true);
  assert.equal(detectVideoHasAudio({ webkitAudioDecodedByteCount: 0 } as never), true);
});
