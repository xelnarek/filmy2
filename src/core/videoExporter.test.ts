import test from 'node:test';
import assert from 'node:assert/strict';
import type { MediaClip, TimelineItem } from '../types/project.ts';
import {
  analyzeExportScaling,
  computeCfrTimestampUs,
  computeClipAudioWindow,
  computeExportDimensions,
  computeNextRenderTime,
  computeThumbnailAnchorPoints,
  computeVideoBitrateBps,
  detectPreferredExportFormat,
  estimateExportSizeBytes,
  estimateExportSizeMb,
  getRenderFrameIntervalMs,
  isWebCodecsEnvironmentAvailable,
  pickH264CodecCandidates,
  resolveTargetAudioBitrateBps
} from './videoExporter.ts';
import {
  MAX_NORMALIZE_GAIN_DB,
  SILENCE_GATE_LUFS,
  SOFT_LIMITER_CEILING_LINEAR,
  applySoftLimiterSample,
  computeNormalizationGainDb,
  dbToLinear,
  masterStereoPcm,
  measureIntegratedLufs,
  pickAacBitrateCandidates
} from './export/audioMastering.ts';
import {
  DUCK_ATTACK_SEC,
  DUCK_RELEASE_SEC,
  buildDuckEnvelopeRamps,
  buildDuckSpeechWindows,
  computeTrackDuckFloor,
  detectSpeechWindowsFromAudioBuffer,
  evaluateDuckGainAtTime,
  mapClipSpeechWindowsToTimeline
} from './audioDucking.ts';

function makeSineStereo(
  freqHz: number,
  amplitude: number,
  durationSec: number,
  sampleRate = 48_000
): { left: Float32Array; right: Float32Array } {
  const n = Math.floor(durationSec * sampleRate);
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  const w = (2 * Math.PI * freqHz) / sampleRate;
  for (let i = 0; i < n; i++) {
    const s = Math.sin(w * i) * amplitude;
    left[i] = s;
    right[i] = s;
  }
  return { left, right };
}

function makeClip(id: string, width: number, height: number, duration = 10): MediaClip {
  return {
    id,
    name: `${id}.mp4`,
    type: 'video',
    mimeType: 'video/mp4',
    size: 1024,
    duration,
    width,
    height,
    aspectRatio: width >= height ? '16:9' : '9:16',
    orientation: width > height ? 'landscape' : width < height ? 'portrait' : 'square',
    fps: 30,
    category: 'main',
    status: 'used',
    usageCount: 1,
    isFavorite: false,
    tags: [],
    hasAudio: true,
    objectUrl: `blob:${id}`,
    thumbnailUrl: '',
    createdAt: '2026-12-19T00:00:00.000Z'
  };
}

function makeTimelineItem(
  clipId: string,
  timelineStart: number,
  duration: number,
  overrides: Partial<TimelineItem> = {}
): TimelineItem {
  return {
    id: `tl_${clipId}_${timelineStart}`,
    clipId,
    trackId: 'V1',
    sourceStart: 0,
    sourceEnd: duration,
    timelineStart,
    duration,
    speed: 1,
    volume: 1,
    muted: false,
    fitMode: 'blur',
    scale: 1,
    panX: 0,
    panY: 0,
    kenBurns: 'none',
    rotation: 0,
    transitionIn: 'cut',
    transitionOut: 'cut',
    transitionDuration: 0,
    fadeIn: 0,
    fadeOut: 0,
    ...overrides
  };
}

test('pickH264CodecCandidates picks resolution- and framerate-appropriate AVC levels', () => {
  const hd720 = pickH264CodecCandidates(1280, 720, 30);
  assert.ok(hd720[0].startsWith('avc1.4D001F'));

  const fhd1080p60 = pickH264CodecCandidates(1920, 1080, 60);
  assert.ok(fhd1080p60.includes('avc1.64002A'));

  const uhd4k = pickH264CodecCandidates(3840, 2160, 60);
  assert.ok(uhd4k.includes('avc1.640033'));
});

test('isWebCodecsEnvironmentAvailable returns boolean safely in Node/browser environments', () => {
  const available = isWebCodecsEnvironmentAvailable();
  assert.equal(typeof available, 'boolean');
  const pref = detectPreferredExportFormat(true);
  assert.ok(pref.ext === 'mp4' || pref.ext === 'webm');
  assert.ok(getRenderFrameIntervalMs(60) < getRenderFrameIntervalMs(30));
});

test('computeNextRenderTime locks to WebAudio elapsed clock when mixed audio is active and clamps visual steps', () => {
  const locked = computeNextRenderTime({
    hasMixedAudio: true,
    audioElapsedSec: 4.2,
    currentSimTime: 4.0,
    rawStepSec: 0.016,
    frameIntervalMs: 33.3,
    totalDuration: 10
  });
  assert.equal(locked, 4.2);

  const clampedVisual = computeNextRenderTime({
    hasMixedAudio: false,
    audioElapsedSec: 0,
    currentSimTime: 1.0,
    rawStepSec: 2.5,
    frameIntervalMs: 33.3,
    totalDuration: 10
  });
  assert.equal(clampedVisual, 1.25);
});

// 1. Export profiles correctness (9:16, 16:9, 720p, 1080p, 4K)
test('computeExportDimensions produces exact even dimensions across 9:16, 16:9, 720p, 1080p, and 4K', () => {
  const cases = [
    { res: '720p' as const, ar: '16:9' as const, w: 1280, h: 720 },
    { res: '720p' as const, ar: '9:16' as const, w: 720, h: 1280 },
    { res: '1080p' as const, ar: '16:9' as const, w: 1920, h: 1080 },
    { res: '1080p' as const, ar: '9:16' as const, w: 1080, h: 1920 },
    { res: '4k' as const, ar: '16:9' as const, w: 3840, h: 2160 },
    { res: '4k' as const, ar: '9:16' as const, w: 2160, h: 3840 }
  ];
  for (const c of cases) {
    const dims = computeExportDimensions(c.res, c.ar);
    assert.equal(dims.width, c.w, `${c.res} ${c.ar} width`);
    assert.equal(dims.height, c.h, `${c.res} ${c.ar} height`);
    assert.equal(dims.width % 2, 0, `${c.res} ${c.ar} even width`);
    assert.equal(dims.height % 2, 0, `${c.res} ${c.ar} even height`);
  }
});

// 2. File size MB estimation (bitrate + duration + adaptive AAC 192 / 256 kbps)
test('estimateExportSizeBytes and AAC bitrate adapt correctly to profile, quality, and duration', () => {
  assert.equal(resolveTargetAudioBitrateBps(1280, 720), 192_000);
  assert.equal(resolveTargetAudioBitrateBps(1920, 1080), 192_000);
  assert.equal(resolveTargetAudioBitrateBps(3840, 2160), 256_000);
  assert.equal(resolveTargetAudioBitrateBps(2160, 3840), 256_000);

  assert.deepEqual(pickAacBitrateCandidates(1920, 1080), [192_000, 128_000]);
  assert.deepEqual(pickAacBitrateCandidates(3840, 2160), [256_000, 192_000, 128_000]);

  const bytesNoAudio = estimateExportSizeBytes(60, 3840, 2160, 'high', false);
  const bytesWith4kAudio = estimateExportSizeBytes(60, 3840, 2160, 'high', true);
  // 256 kbps * 60s * 1.03 / 8 = 1,977,600 bytes
  const expectedAudioOverhead = Math.round((256_000 * 60 * 1.03) / 8);
  assert.ok(Math.abs(bytesWith4kAudio - bytesNoAudio - expectedAudioOverhead) <= 1);

  // Higher bitrate and longer duration scale size monotonically
  assert.ok(computeVideoBitrateBps(1920, 1080, 'high') > computeVideoBitrateBps(1920, 1080, 'standard'));
  assert.ok(estimateExportSizeMb(120, 1920, 1080, 'high') > estimateExportSizeMb(30, 1920, 1080, 'high'));
  assert.equal(estimateExportSizeBytes(0, 1920, 1080, 'high'), 0);
});

// 3. CFR timestamp math without cumulative drift
test('computeCfrTimestampUs remains strictly monotonic and drift-free for 24, 30, and 60 FPS', () => {
  for (const fps of [24, 30, 60] as const) {
    const durationSec = 3600; // 1 hour continuous sequence
    const totalFrames = fps * durationSec;
    const endUs = computeCfrTimestampUs(totalFrames, fps);
    // Exact 1-hour duration = 3,600,000,000 us (drift must stay ≤ 1 us)
    assert.ok(Math.abs(endUs - 3_600_000_000) <= 1, `CFR drift at ${fps} FPS: ${endUs}`);

    let prev = -1;
    for (let i = 0; i <= 120; i++) {
      const ts = computeCfrTimestampUs(i, fps);
      assert.ok(ts > prev, `Non-monotonic timestamp at frame ${i} (${fps} FPS)`);
      prev = ts;
    }
  }
  assert.equal(computeCfrTimestampUs(-5, 30), 0);
});

// 4. Downscale vs Upscale detection
test('analyzeExportScaling distinguishes downscale, upscale, match, and unknown sources', () => {
  const clip4k = makeClip('c4k', 3840, 2160);
  const clip720 = makeClip('c720', 1280, 720);
  const clip1080 = makeClip('c1080', 1920, 1080);

  const down = analyzeExportScaling(
    { mediaLibrary: [clip4k], timelineItems: [makeTimelineItem('c4k', 0, 5)] },
    1920,
    1080
  );
  assert.equal(down.status, 'downscale');

  const up = analyzeExportScaling(
    { mediaLibrary: [clip720], timelineItems: [makeTimelineItem('c720', 0, 5)] },
    3840,
    2160
  );
  assert.equal(up.status, 'upscale');

  const match = analyzeExportScaling(
    { mediaLibrary: [clip1080], timelineItems: [makeTimelineItem('c1080', 0, 5)] },
    1920,
    1080
  );
  assert.equal(match.status, 'match');

  const unknown = analyzeExportScaling({ mediaLibrary: [], timelineItems: [] }, 1920, 1080);
  assert.equal(unknown.status, 'unknown');
});

// 5. Soft peak limiter (-1 dBTP) and K-weighted loudness normalization (-14 LUFS, max +9 dB, silence gate)
test('applySoftLimiterSample is transparent below knee and strictly caps peaks at -1 dBTP', () => {
  const low = 0.25;
  assert.equal(applySoftLimiterSample(low), low);
  assert.equal(applySoftLimiterSample(-low), -low);

  const extreme = 4.5;
  const limitedPos = applySoftLimiterSample(extreme);
  const limitedNeg = applySoftLimiterSample(-extreme);
  assert.ok(limitedPos <= SOFT_LIMITER_CEILING_LINEAR + 1e-9);
  assert.ok(limitedPos > SOFT_LIMITER_CEILING_LINEAR * 0.95);
  assert.equal(limitedNeg, -limitedPos);
  assert.equal(applySoftLimiterSample(Number.NaN), 0);
});

test('loudness measurement and normalization clamp boost to +9 dB, gate silence, and prevent clipping', () => {
  // Silence must NOT be boosted
  const silent = makeSineStereo(1000, 0, 1.0);
  const silentStats = masterStereoPcm(silent.left, silent.right, 48_000, {
    autoNormalizeLoudness: true
  });
  assert.equal(silentStats.isSilent, true);
  assert.equal(silentStats.appliedGainDb, 0);

  // Very quiet signal above silence gate (~ -40 LUFS) must be clamped to +9 dB max boost
  assert.equal(computeNormalizationGainDb(SILENCE_GATE_LUFS - 1), 0);
  assert.equal(computeNormalizationGainDb(-40), MAX_NORMALIZE_GAIN_DB);
  assert.equal(computeNormalizationGainDb(-18), 4);
  assert.equal(computeNormalizationGainDb(-8), -6);

  // Real 1 kHz sine at -20 dBFS has real K-weighted loudness near -19.3 LUFS (within BS.1770 tolerances)
  const quietSine = makeSineStereo(1000, dbToLinear(-20), 1.5);
  const mQuiet = measureIntegratedLufs(quietSine.left, quietSine.right, 48_000);
  assert.equal(mQuiet.isSilent, false);
  assert.ok(mQuiet.integratedLufs > -22 && mQuiet.integratedLufs < -16, `Got ${mQuiet.integratedLufs} LUFS`);

  const statsQuiet = masterStereoPcm(quietSine.left, quietSine.right, 48_000, {
    autoNormalizeLoudness: true
  });
  assert.ok(statsQuiet.appliedGainDb > 0 && statsQuiet.appliedGainDb <= MAX_NORMALIZE_GAIN_DB);
  assert.ok(statsQuiet.outputPeakDbfs <= -0.99);

  // Overdriven mix must never exceed -1 dBTP after mastering even with normalization disabled
  const hot = makeSineStereo(440, 1.8, 0.8);
  const statsHot = masterStereoPcm(hot.left, hot.right, 48_000, {
    autoNormalizeLoudness: false
  });
  assert.equal(statsHot.appliedGainDb, 0);
  assert.ok(statsHot.limitedSamples > 0);
  assert.ok(statsHot.outputPeakDbfs <= -0.99);
});

// 6. Thumbnail anchor points (0s, 25%, 50%, 75%, finale)
test('computeThumbnailAnchorPoints returns 0s, 25%, 50%, 75%, and finale anchors clamped safely', () => {
  const pts = computeThumbnailAnchorPoints(40);
  assert.equal(pts.length, 5);
  assert.deepEqual(
    pts.map((p) => p.timeSec),
    [0, 10, 20, 30, 39.8]
  );

  const shortPts = computeThumbnailAnchorPoints(0.1);
  assert.equal(shortPts[0].timeSec, 0);
  assert.equal(shortPts[4].timeSec, 0);
});

// 7. Audio sync with changed clip speed and unified ducking envelope parity
test('computeClipAudioWindow preserves exact audio sync across playback speeds (0.5x, 1x, 2x, 4x)', () => {
  const normal = computeClipAudioWindow({
    sourceDurationSec: 20,
    sourceStartSec: 2,
    timelineDurationSec: 5,
    speed: 1
  });
  assert.ok(normal);
  assert.equal(normal.startOffsetSec, 2);
  assert.equal(normal.sourceSpanSec, 5);
  assert.equal(normal.timelinePlaySec, 5);

  // 2x speed consumes 10s of source audio inside 5s of timeline duration
  const fast2x = computeClipAudioWindow({
    sourceDurationSec: 20,
    sourceStartSec: 2,
    timelineDurationSec: 5,
    speed: 2
  });
  assert.ok(fast2x);
  assert.equal(fast2x.sourceSpanSec, 10);
  assert.equal(fast2x.timelinePlaySec, 5);

  // 0.5x slow motion consumes 2.5s of source audio inside 5s of timeline duration
  const slowHalf = computeClipAudioWindow({
    sourceDurationSec: 20,
    sourceStartSec: 2,
    timelineDurationSec: 5,
    speed: 0.5
  });
  assert.ok(slowHalf);
  assert.equal(slowHalf.sourceSpanSec, 2.5);
  assert.equal(slowHalf.timelinePlaySec, 5);

  // Clip clamped by end of source buffer adjusts timelinePlaySec proportionally
  const clamped = computeClipAudioWindow({
    sourceDurationSec: 6,
    sourceStartSec: 2,
    timelineDurationSec: 5,
    speed: 2
  });
  assert.ok(clamped);
  assert.equal(clamped.sourceSpanSec, 4);
  assert.equal(clamped.timelinePlaySec, 2);
});

test('shared ducking envelope aligns A2 voiceover and V1 video speech consistently between preview and export', () => {
  const settings = { audioDucking: true, duckingIntensity: 60 };
  const musicTrack = {
    id: 'm1',
    trackType: 'music' as const,
    muted: false,
    duckingDisabled: false,
    timelineStart: 0,
    duration: 20
  };
  const voTrack = {
    id: 'vo1',
    trackType: 'voiceover' as const,
    muted: false,
    timelineStart: 4,
    duration: 3
  };
  const v1Item = makeTimelineItem('c1', 10, 4, { sourceStart: 1, speed: 2 });
  // Source speech at [3s..5s] mapped onto timeline at speed 2x with sourceStart=1 => [11s..12s]
  const mappedV1 = mapClipSpeechWindowsToTimeline(v1Item, [{ startSec: 3, endSec: 5 }], 20);
  assert.deepEqual(mappedV1, [{ startSec: 11, endSec: 12, source: 'video' }]);

  const clipSpeechMap = new Map([['c1', [{ startSec: 3, endSec: 5 }]]]);
  const windows = buildDuckSpeechWindows({
    audioTracks: [musicTrack, voTrack],
    timelineItems: [v1Item],
    clipSpeechMap,
    includeVideoSpeech: true,
    maxTimelineDuration: 20
  });
  assert.equal(windows.length, 2);
  assert.equal(windows[0].source, 'voiceover');
  assert.equal(windows[1].startSec, 11);
  assert.equal(windows[1].endSec, 12);

  const floor = computeTrackDuckFloor(musicTrack, settings);
  assert.equal(floor, 0.4);

  // Before ramp, inside speech, mid-attack, mid-release, and after release
  assert.equal(evaluateDuckGainAtTime(musicTrack, 1.0, windows, settings), 1);
  assert.equal(evaluateDuckGainAtTime(musicTrack, 5.0, windows, settings), floor);
  assert.equal(evaluateDuckGainAtTime(musicTrack, 11.5, windows, settings), floor);

  const midAttack = evaluateDuckGainAtTime(musicTrack, 4 - DUCK_ATTACK_SEC / 2, windows, settings);
  assert.ok(midAttack > floor && midAttack < 1, `Expected smooth attack, got ${midAttack}`);

  const midRelease = evaluateDuckGainAtTime(musicTrack, 7 + DUCK_RELEASE_SEC / 2, windows, settings);
  assert.ok(midRelease > floor && midRelease < 1, `Expected smooth release, got ${midRelease}`);

  assert.equal(evaluateDuckGainAtTime(musicTrack, 14, windows, settings), 1);

  // Export ramp points must match preview evaluator at every keyframe
  const ramps = buildDuckEnvelopeRamps({
    track: musicTrack,
    speechWindows: windows,
    settings,
    trackPlayDurationSec: 20
  });
  assert.ok(ramps.length >= 8);
  for (const pt of ramps) {
    assert.equal(
      pt.multiplier,
      evaluateDuckGainAtTime(musicTrack, pt.timeSec, windows, settings),
      `Preview/export ducking mismatch at ${pt.timeSec}s`
    );
  }

  // Disabled track or disabled global ducking must always stay at 1.0
  assert.equal(
    evaluateDuckGainAtTime({ ...musicTrack, duckingDisabled: true }, 5, windows, settings),
    1
  );
  assert.equal(
    evaluateDuckGainAtTime(musicTrack, 5, windows, { audioDucking: false, duckingIntensity: 80 }),
    1
  );
});

test('detectSpeechWindowsFromAudioBuffer identifies active speech regions and ignores pure silence', () => {
  const sr = 16_000;
  const total = sr * 4;
  const data = new Float32Array(total);
  // Active speech tone from 1.0s to 2.2s
  for (let i = sr; i < Math.floor(sr * 2.2); i++) {
    data[i] = Math.sin((2 * Math.PI * 300 * i) / sr) * 0.2;
  }
  const detected = detectSpeechWindowsFromAudioBuffer({
    sampleRate: sr,
    length: total,
    numberOfChannels: 1,
    getChannelData: () => data
  });
  assert.equal(detected.length, 1);
  assert.ok(detected[0].startSec <= 1.05 && detected[0].startSec >= 0.85);
  assert.ok(detected[0].endSec >= 2.15 && detected[0].endSec <= 2.4);

  const silence = detectSpeechWindowsFromAudioBuffer({
    sampleRate: sr,
    length: total,
    numberOfChannels: 1,
    getChannelData: () => new Float32Array(total)
  });
  assert.equal(silence.length, 0);
});
