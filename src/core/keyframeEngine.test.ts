import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyKeyframeEasing,
  collectAllKeyframeTimes,
  evaluateKeyframeValue,
  evaluateOverlayItemKeyframes,
  evaluateTimelineItemKeyframes,
  findAdjacentKeyframeTimes,
  moveKeyframeTimeGroup,
  removeKeyframeAtTime,
  upsertKeyframe
} from './keyframeEngine';
import type { OverlayItem, TimelineItem } from '../types/project';

test('easing curves map endpoints cleanly', () => {
  for (const mode of ['linear', 'ease_in', 'ease_out', 'ease_in_out', 'spring'] as const) {
    assert.equal(applyKeyframeEasing(0, mode), 0);
    assert.ok(Math.abs(applyKeyframeEasing(1, mode) - 1) < 1e-6);
  }
  assert.ok(applyKeyframeEasing(0.25, 'ease_in') < 0.25);
  assert.ok(applyKeyframeEasing(0.25, 'ease_out') > 0.25);
  assert.ok(applyKeyframeEasing(0.75, 'spring') > 1.0);
});

test('upsert, evaluate, adjacent navigation, and removal work deterministically', () => {
  let kf = upsertKeyframe(undefined, 'scale', 0, 1.0, 'linear');
  kf = upsertKeyframe(kf, 'scale', 2, 1.5, 'linear');
  kf = upsertKeyframe(kf, 'scale', 4, 1.1, 'linear');

  assert.equal(evaluateKeyframeValue(kf, 'scale', -1, 0.5), 1.0);
  assert.equal(evaluateKeyframeValue(kf, 'scale', 1, 0.5), 1.25);
  assert.equal(evaluateKeyframeValue(kf, 'scale', 3, 0.5), 1.3);
  assert.equal(evaluateKeyframeValue(kf, 'scale', 10, 0.5), 1.1);
  assert.equal(evaluateKeyframeValue(kf, 'rotation', 1, 45), 45);

  const nav = findAdjacentKeyframeTimes(kf, 'scale', 2);
  assert.equal(nav.prev?.timeSec, 0);
  assert.equal(nav.current?.timeSec, 2);
  assert.equal(nav.next?.timeSec, 4);

  const updated = upsertKeyframe(kf, 'scale', 2.02, 2.0, 'ease_in_out');
  assert.equal(updated.scale?.length, 3);
  assert.equal(evaluateKeyframeValue(updated, 'scale', 2, 1), 2.0);

  const removed = removeKeyframeAtTime(updated, 'scale', 2);
  assert.equal(removed?.scale?.length, 2);
});

test('moveKeyframeTimeGroup merges duplicates and collects grouped diamond markers', () => {
  let kf = upsertKeyframe(undefined, 'x', 0, 0.2, 'linear');
  kf = upsertKeyframe(kf, 'y', 0.02, 0.3, 'linear');
  kf = upsertKeyframe(kf, 'x', 3, 0.8, 'linear');

  const markers = collectAllKeyframeTimes(kf);
  assert.equal(markers.length, 2);
  assert.deepEqual(markers[0].properties.sort(), ['x', 'y']);

  const moved = moveKeyframeTimeGroup(kf, 3, 1.5, 5);
  assert.equal(evaluateKeyframeValue(moved, 'x', 1.5, 0), 0.8);
});

test('evaluates full TimelineItem and OverlayItem keyframed states', () => {
  const item: TimelineItem = {
    id: 'ti1',
    clipId: 'c1',
    trackId: 'v1',
    sourceStart: 0,
    sourceEnd: 5,
    timelineStart: 0,
    duration: 5,
    speed: 1,
    volume: 1,
    muted: false,
    fitMode: 'fit',
    scale: 1,
    rotation: 0,
    transitionIn: 'cut',
    transitionOut: 'cut',
    transitionDuration: 0.5,
    keyframes: upsertKeyframe(
      upsertKeyframe(undefined, 'opacity', 0, 0, 'linear'),
      'opacity',
      2,
      1,
      'linear'
    )
  };
  assert.equal(evaluateTimelineItemKeyframes(item, 1).opacity, 0.5);

  const overlay: OverlayItem = {
    id: 'ov1',
    kind: 'pip',
    name: 'PiP',
    timelineStart: 0,
    duration: 4,
    x: 0.2,
    y: 0.2,
    widthPct: 0.3,
    opacity: 1,
    borderRadius: 12,
    animation: 'none',
    keyframes: upsertKeyframe(
      upsertKeyframe(undefined, 'x', 0, 0.2, 'linear'),
      'x',
      4,
      0.8,
      'linear'
    )
  };
  assert.equal(evaluateOverlayItemKeyframes(overlay, 2).x, 0.5);
});
