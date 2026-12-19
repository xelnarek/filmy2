import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clampClipFade,
  clampTransitionDuration,
  collectTimelineSnapTargets,
  computeClipFadeGain,
  computeExtendedTransitionVisual,
  findSnapTarget,
  getTransitionLabelPl,
  shouldFireSnapHaptic,
  triggerSnapHaptic
} from './timelineSnap.ts';
import {
  buildWaveformKey,
  isSafeForWaveformDecode,
  resampleCachedPeaks
} from './waveformCache.ts';
import type { AudioTrackItem, OverlayItem, TextLayer, TimelineItem } from '../types/project.ts';

const baseItem = (id: string, start: number, duration: number, extra?: Partial<TimelineItem>): TimelineItem => ({
  id,
  clipId: `clip_${id}`,
  trackId: 'v1',
  sourceStart: 0,
  sourceEnd: duration,
  timelineStart: start,
  duration,
  speed: 1,
  volume: 1,
  muted: false,
  fitMode: 'blur',
  scale: 1,
  rotation: 0,
  transitionIn: 'cut',
  transitionOut: 'cut',
  transitionDuration: 0.5,
  ...extra
});

test('collectTimelineSnapTargets gathers V1, V2, T1, A1, markers, and optional BPM beats', () => {
  const items = [baseItem('v1a', 0, 5), baseItem('v1b', 5, 4)];
  const overlays: OverlayItem[] = [
    {
      id: 'ov1',
      kind: 'pip',
      name: 'PiP',
      timelineStart: 2.2,
      duration: 3.1,
      x: 0.5,
      y: 0.5,
      widthPct: 0.3,
      opacity: 1,
      borderRadius: 8,
      animation: 'none'
    }
  ];
  const subs: TextLayer[] = [
    {
      id: 'sub1',
      text: 'Cześć',
      style: 'standard',
      timelineStart: 1.5,
      duration: 2,
      positionY: 0.8,
      fontSize: 22,
      color: '#fff',
      backgroundColor: '#000'
    }
  ];
  const audio: AudioTrackItem[] = [
    {
      id: 'au1',
      name: 'Podkład',
      trackType: 'music',
      objectUrl: 'blob:1',
      duration: 8,
      timelineStart: 0.5,
      volume: 0.8,
      fadeIn: 0,
      fadeOut: 0,
      muted: false
    }
  ];

  const withBeats = collectTimelineSnapTargets({
    timelineItems: items,
    overlayItems: overlays,
    textLayers: subs,
    audioTracks: audio,
    markersSec: [7.25],
    bpmGrid: { bpm: 120, intervalSec: 0.5, beats: [0.5, 1.0, 6.0], bars: [0.5] },
    beatSnapEnabled: true
  });

  assert.ok(withBeats.some((t) => t.kind === 'cut' && t.timeSec === 5));
  assert.ok(withBeats.some((t) => t.kind === 'overlay' && t.timeSec === 2.2));
  assert.ok(withBeats.some((t) => t.kind === 'subtitle' && t.timeSec === 3.5));
  assert.ok(withBeats.some((t) => t.kind === 'audio' && t.timeSec === 8.5));
  assert.ok(withBeats.some((t) => t.kind === 'marker' && t.timeSec === 7.25));
  assert.ok(withBeats.some((t) => t.kind === 'beat' && t.timeSec === 6));

  const withoutBeats = collectTimelineSnapTargets({
    timelineItems: items,
    bpmGrid: { bpm: 120, intervalSec: 0.5, beats: [6.0], bars: [] },
    beatSnapEnabled: false
  });
  assert.ok(!withoutBeats.some((t) => t.kind === 'beat'));
});

test('findSnapTarget prioritizes structural cuts, respects threshold, and disables cleanly', () => {
  const targets = collectTimelineSnapTargets({
    timelineItems: [baseItem('a', 0, 5)],
    bpmGrid: { bpm: 120, intervalSec: 0.5, beats: [5.002], bars: [] },
    beatSnapEnabled: true
  });

  const hit = findSnapTarget(5.06, targets, 0.16, true);
  assert.equal(hit.snapped, true);
  assert.equal(hit.timeSec, 5);
  assert.equal(hit.targetKind, 'cut');
  assert.equal(hit.guideTimeSec, 5);

  const miss = findSnapTarget(5.4, targets, 0.16, true);
  assert.equal(miss.snapped, false);
  assert.equal(miss.guideTimeSec, null);

  const off = findSnapTarget(5.02, targets, 0.16, false);
  assert.equal(off.snapped, false);
  assert.equal(off.timeSec, 5.02);
});

test('triggerSnapHaptic fires exactly once per new snap target key', () => {
  const pulses: number[] = [];
  const vibrate = (ms: number) => pulses.push(ms);

  assert.equal(shouldFireSnapHaptic(null, null), false);
  assert.equal(shouldFireSnapHaptic('cut:a:e', 'cut:a:e'), false);
  assert.equal(shouldFireSnapHaptic('cut:a:e', 'cut:b:e'), true);

  assert.equal(triggerSnapHaptic(null, 'cut:a:e', vibrate), true);
  assert.equal(triggerSnapHaptic('cut:a:e', 'cut:a:e', vibrate), false);
  assert.equal(triggerSnapHaptic('cut:a:e', null, vibrate), false);
  assert.equal(triggerSnapHaptic('cut:a:e', 'ov:1:s', vibrate), true);
  assert.deepEqual(pulses, [10, 10]);
});

test('clampClipFade and computeClipFadeGain honor 45% safety bounds', () => {
  assert.equal(clampClipFade(10, 4), 1.8);
  assert.equal(clampClipFade(-2, 4), 0);

  assert.equal(computeClipFadeGain(10, 2, 2, 0), 0);
  assert.equal(computeClipFadeGain(10, 2, 2, 1), 0.5);
  assert.equal(computeClipFadeGain(10, 2, 2, 5), 1);
  assert.equal(computeClipFadeGain(10, 2, 2, 9), 0.5);
  assert.equal(computeClipFadeGain(10, 2, 2, 10), 0);
});

test('extended transition visuals support blur, slide, and safe duration bounds', () => {
  const blurItem = baseItem('b1', 0, 4, { transitionIn: 'blur', transitionDuration: 1 });
  const blurState = computeExtendedTransitionVisual(blurItem, 0.2);
  assert.ok((blurState.blurPx || 0) > 5);
  assert.ok(blurState.opacity < 1);

  const slideItem = baseItem('s1', 0, 4, { transitionIn: 'slide', transitionDuration: 1 });
  const slideState = computeExtendedTransitionVisual(slideItem, 0.2);
  assert.ok((slideState.translateXPct || 0) > 5);

  const settled = computeExtendedTransitionVisual(slideItem, 2);
  assert.equal(settled.opacity, 1);
  assert.equal(settled.translateXPct, undefined);

  assert.equal(clampTransitionDuration(3.5, 4), 1.8);
  assert.equal(getTransitionLabelPl('blur'), 'Blur');
  assert.equal(getTransitionLabelPl('slide'), 'Slide');
});

test('waveformCache generates stable keys, enforces memory guard, and resamples without decoding', () => {
  const k1 = buildWaveformKey({ id: 'clip_123', sizeBytes: 5_000_000, durationSec: 12.34 });
  const k2 = buildWaveformKey({ id: 'clip_123', sizeBytes: 5_000_000, durationSec: 12.34 });
  assert.equal(k1, k2);
  assert.ok(k1.startsWith('wf:clip_123:'));

  assert.equal(isSafeForWaveformDecode(20_000_000, 60).safe, true);
  assert.equal(isSafeForWaveformDecode(250_000_000, 60).safe, false);

  const resampled = resampleCachedPeaks([0.2, 0.8, 0.4, 1.0], 0, 0.5, 8);
  assert.equal(resampled.length, 8);
  assert.ok(resampled[0] >= 0.05 && resampled[0] <= 1);
  assert.ok(resampled[7] > resampled[0]);
});
