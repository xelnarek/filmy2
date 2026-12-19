import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getTransitionPreviewFrames,
  calculateTimelineTransitionScrub
} from './transitionPreview.ts';

test('getTransitionPreviewFrames handles cut transition', () => {
  const atStart = getTransitionPreviewFrames('cut', 0.2);
  assert.equal(atStart.clipA.opacity, 1);
  assert.equal(atStart.clipB.opacity, 0);

  const atEnd = getTransitionPreviewFrames('cut', 0.8);
  assert.equal(atEnd.clipA.opacity, 0);
  assert.equal(atEnd.clipB.opacity, 1);
});

test('getTransitionPreviewFrames handles dissolve / crossfade', () => {
  const mid = getTransitionPreviewFrames('dissolve', 0.5);
  assert.ok(mid.clipA.opacity < 0.6 && mid.clipA.opacity > 0.4);
  assert.ok(mid.clipB.opacity < 0.6 && mid.clipB.opacity > 0.4);
});

test('getTransitionPreviewFrames handles zoom transition scaling', () => {
  const mid = getTransitionPreviewFrames('zoom', 0.5);
  assert.match(mid.clipA.transform, /scale/);
  assert.match(mid.clipB.transform, /scale/);
});

test('getTransitionPreviewFrames handles wipe transition clipping', () => {
  const mid = getTransitionPreviewFrames('wipe', 0.5);
  assert.match(mid.clipB.clipPath || '', /inset/);
});

test('getTransitionPreviewFrames handles dip_black and dip_white overlays', () => {
  const midBlack = getTransitionPreviewFrames('dip_black', 0.5);
  assert.match(midBlack.overlayColor || '', /rgba\(0, 0, 0/);

  const midWhite = getTransitionPreviewFrames('dip_white', 0.5);
  assert.match(midWhite.overlayColor || '', /rgba\(255, 255, 255/);
});

test('calculateTimelineTransitionScrub offsets correctly before transition point', () => {
  const scrub = calculateTimelineTransitionScrub(10, 0.5, 0.8);
  assert.equal(scrub.seekTime, 9.2);
  assert.ok(scrub.playDuration >= 1.5);

  const atZero = calculateTimelineTransitionScrub(0.3, 0.5, 0.8);
  assert.equal(atZero.seekTime, 0);
});
