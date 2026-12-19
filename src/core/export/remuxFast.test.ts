import test from 'node:test';
import assert from 'node:assert/strict';
import { checkFastRemuxEligibility, parseSimpleMp4ForRemux } from './remuxFast.ts';
import type { MediaClip, ProjectState, TimelineItem } from '../../types/project.ts';

function createCleanProject(): ProjectState {
  const clipA: MediaClip = {
    id: 'c1',
    name: 'a.mp4',
    type: 'video',
    mimeType: 'video/mp4',
    duration: 5,
    width: 1920,
    height: 1080,
    aspectRatio: '16:9',
    orientation: 'landscape',
    fps: 30,
    size: 5_000_000,
    category: 'main',
    status: 'used',
    usageCount: 1,
    isFavorite: false,
    tags: [],
    thumbnailUrl: '',
    objectUrl: 'blob:a',
    hasAudio: true,
    createdAt: '2026-01-01T00:00:00.000Z'
  };
  const clipB: MediaClip = { ...clipA, id: 'c2', name: 'b.mp4', objectUrl: 'blob:b' };
  const itemA: TimelineItem = {
    id: 'i1',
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
    transitionDuration: 0
  };
  const itemB: TimelineItem = { ...itemA, id: 'i2', clipId: 'c2', timelineStart: 5 };

  return {
    projectSchemaVersion: 4,
    id: 'p1',
    name: 'Test',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    settings: {
      aspectRatio: '16:9',
      targetResolution: '1080p',
      targetFps: 30,
      fitMode: 'fit',
      colorPreset: 'none',
      colorGrade: {
        brightness: 100,
        contrast: 100,
        saturation: 100,
        warmth: 0,
        vignette: 0,
        glow: 0
      },
      letterbox: 'none',
      audioDucking: false,
      duckingIntensity: 50,
      masterVolume: 1,
      previewVolume: 1,
      watermarkText: ''
    },
    mediaLibrary: [clipA, clipB],
    timelineItems: [itemA, itemB],
    overlayItems: [],
    audioTracks: [],
    textLayers: [],
    sequences: [],
    activeSequenceId: 'seq_1'
  };
}

test('checkFastRemuxEligibility allows clean matching MP4 clips', () => {
  const project = createCleanProject();
  const res = checkFastRemuxEligibility(project, {
    resolution: '1080p',
    fps: 30,
    includeSubtitles: true,
    includeLetterbox: true
  });
  assert.equal(res.eligible, true);
  assert.equal(res.reasons.length, 0);
});

test('checkFastRemuxEligibility rejects timelines with subtitles, transitions, speed changes or mismatched resolution', () => {
  const withSubs = createCleanProject();
  withSubs.textLayers.push({
    id: 't1',
    text: 'Cześć',
    style: 'standard',
    timelineStart: 0,
    duration: 2,
    positionY: 0.85,
    fontSize: 22,
    color: '#fff',
    backgroundColor: '#000'
  });
  const subCheck = checkFastRemuxEligibility(withSubs, {
    resolution: '1080p',
    fps: 30,
    includeSubtitles: true,
    includeLetterbox: false
  });
  assert.equal(subCheck.eligible, false);
  assert.match(subCheck.primaryReason || '', /napisy/);

  const withSpeed = createCleanProject();
  withSpeed.timelineItems[0].speed = 1.5;
  withSpeed.timelineItems[0].transitionOut = 'fade';
  const speedCheck = checkFastRemuxEligibility(withSpeed, {
    resolution: '1080p',
    fps: 30,
    includeSubtitles: false,
    includeLetterbox: false
  });
  assert.equal(speedCheck.eligible, false);
  assert.ok(speedCheck.reasons.some((r) => r.includes('prędkość')));
  assert.ok(speedCheck.reasons.some((r) => r.includes('przejścia')));

  const wrongProfile = createCleanProject();
  const profileCheck = checkFastRemuxEligibility(wrongProfile, {
    resolution: '4k',
    fps: 60,
    includeSubtitles: false,
    includeLetterbox: false
  });
  assert.equal(profileCheck.eligible, false);
  assert.ok(profileCheck.reasons.some((r) => r.includes('rozdzielczość')));
});

test('parseSimpleMp4ForRemux safely returns null for fragmented or invalid MP4 bytes', () => {
  // Fake buffer starting with a 'moof' box
  const buf = new ArrayBuffer(16);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);
  view.setUint32(0, 16, false);
  bytes.set([0x6d, 0x6f, 0x6f, 0x66], 4); // 'moof'
  assert.equal(parseSimpleMp4ForRemux(buf), null);

  // Too short / invalid buffer
  assert.equal(parseSimpleMp4ForRemux(new ArrayBuffer(4)), null);
});
