import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeProxyDimensions,
  estimateClipBitrateBps,
  getPreviewSourceUrl,
  getProxyTargetResolution,
  HIGH_BITRATE_THRESHOLD_BPS,
  isPreviewProxyEnabled,
  selectSupportedProxyMimeType,
  shouldGenerateProxy
} from './proxyManager';
import type { MediaClip } from '../types/project';

function makeClip(overrides: Partial<MediaClip> = {}): MediaClip {
  return {
    id: 'clip-1',
    name: 'video.mp4',
    type: 'video',
    duration: 10,
    width: 1920,
    height: 1080,
    aspectRatio: '16:9',
    orientation: 'landscape',
    fps: 30,
    size: 10 * 1024 * 1024, // ~8.4 Mbps over 10s
    category: 'unassigned',
    status: 'unused',
    usageCount: 0,
    isFavorite: false,
    tags: [],
    thumbnailUrl: 'data:image/jpeg;base64,thumb',
    objectUrl: 'blob:original-4k',
    hasAudio: true,
    createdAt: '2026-12-19T00:00:00.000Z',
    ...overrides
  };
}

test('shouldGenerateProxy flags >1080p and high-bitrate videos while skipping images/audio/normal 1080p', () => {
  assert.equal(shouldGenerateProxy(makeClip({ width: 1920, height: 1080 })), false);
  assert.equal(shouldGenerateProxy(makeClip({ width: 1280, height: 720 })), false);
  assert.equal(shouldGenerateProxy(makeClip({ width: 3840, height: 2160 })), true);
  assert.equal(shouldGenerateProxy(makeClip({ width: 2160, height: 3840 })), true);
  assert.equal(shouldGenerateProxy(makeClip({ width: 2560, height: 1440 })), true);

  const highBitrateBytes = Math.ceil(((HIGH_BITRATE_THRESHOLD_BPS + 5_000_000) * 10) / 8);
  assert.equal(shouldGenerateProxy(makeClip({ size: highBitrateBytes, duration: 10 })), true);
  assert.ok(estimateClipBitrateBps({ size: highBitrateBytes, duration: 10 }) > HIGH_BITRATE_THRESHOLD_BPS);

  assert.equal(shouldGenerateProxy(makeClip({ type: 'image', width: 6000, height: 4000 })), false);
  assert.equal(shouldGenerateProxy(makeClip({ type: 'audio', width: 0, height: 0 })), false);
  assert.equal(shouldGenerateProxy(makeClip({ width: 3840, height: 2160, isSample: true })), false);
});

test('computeProxyDimensions enforces 540p mobile and 720p desktop even dimensions without upscaling', () => {
  assert.equal(getProxyTargetResolution(true).label, '540p');
  assert.equal(getProxyTargetResolution(false).label, '720p');

  assert.deepEqual(computeProxyDimensions(3840, 2160, true), { width: 960, height: 540 });
  assert.deepEqual(computeProxyDimensions(2160, 3840, true), { width: 540, height: 960 });

  assert.deepEqual(computeProxyDimensions(3840, 2160, false), { width: 1280, height: 720 });
  assert.deepEqual(computeProxyDimensions(2160, 3840, false), { width: 720, height: 1280 });

  // Never upscale small clips
  assert.deepEqual(computeProxyDimensions(640, 360, true), { width: 640, height: 360 });
  assert.deepEqual(computeProxyDimensions(640, 360, false), { width: 640, height: 360 });
});

test('proxy preference respects explicit override and falls back safely to original URL', () => {
  assert.equal(isPreviewProxyEnabled({ usePreviewProxy: true }), true);
  assert.equal(isPreviewProxyEnabled({ usePreviewProxy: false }), false);

  const clip = makeClip({ width: 3840, height: 2160, objectUrl: 'blob:original-4k' });
  // When no proxy has been generated yet, preview safely returns the original URL
  assert.equal(getPreviewSourceUrl(clip, true), 'blob:original-4k');
  assert.equal(getPreviewSourceUrl(clip, false), 'blob:original-4k');
  assert.equal(getPreviewSourceUrl(undefined, true), '');
});

test('selectSupportedProxyMimeType selects the best supported codec or null', () => {
  assert.equal(
    selectSupportedProxyMimeType((mime) => mime === 'video/webm;codecs=vp9,opus'),
    'video/webm;codecs=vp9,opus'
  );
  assert.equal(
    selectSupportedProxyMimeType((mime) => mime === 'video/webm;codecs=vp8'),
    'video/webm;codecs=vp8'
  );
  assert.equal(selectSupportedProxyMimeType(() => false), null);
});
