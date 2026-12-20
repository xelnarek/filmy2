import test from 'node:test';
import assert from 'node:assert/strict';
import { isAudioCapableVideoClip } from './audioPanelUtils';

test('audio tools accept only video clips with an audio stream and a usable source URL', () => {
  assert.equal(isAudioCapableVideoClip(null), false);
  assert.equal(isAudioCapableVideoClip(undefined), false);
  assert.equal(
    isAudioCapableVideoClip({ type: 'image', hasAudio: true, objectUrl: 'blob:image' }),
    false
  );
  assert.equal(
    isAudioCapableVideoClip({ type: 'video', hasAudio: false, objectUrl: 'blob:silent-video' }),
    false
  );
  assert.equal(
    isAudioCapableVideoClip({ type: 'video', hasAudio: true, objectUrl: '' }),
    false
  );
  assert.equal(
    isAudioCapableVideoClip({ type: 'video', hasAudio: true, objectUrl: '   ' }),
    false
  );
  assert.equal(
    isAudioCapableVideoClip({ type: 'video', hasAudio: true, objectUrl: 'blob:video-audio' }),
    true
  );
});
