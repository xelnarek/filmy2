import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OPFS_FASTSTART_THRESHOLD_BYTES,
  analyzeExportScaling,
  computeCfrTimestampUs,
  computeExportDimensions,
  computeVideoBitrateBps,
  estimateExportSizeBytes,
  formatEtaPl,
  selectFastStartMode
} from './exportProfiles.ts';
import type { MediaClip, ProjectState, TimelineItem } from '../../types/project.ts';

function makeClip(overrides: Partial<MediaClip>): MediaClip {
  return {
    id: 'clip_1',
    name: 'sample.mp4',
    type: 'video',
    mimeType: 'video/mp4',
    duration: 10,
    width: 1920,
    height: 1080,
    aspectRatio: '16:9',
    orientation: 'landscape',
    fps: 30,
    size: 10_000_000,
    category: 'main',
    status: 'used',
    usageCount: 1,
    isFavorite: false,
    tags: [],
    thumbnailUrl: '',
    objectUrl: 'blob:test',
    hasAudio: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  };
}

function makeItem(overrides: Partial<TimelineItem> = {}): TimelineItem {
  return {
    id: 'item_1',
    clipId: 'clip_1',
    trackId: 'v1',
    sourceStart: 0,
    sourceEnd: 10,
    timelineStart: 0,
    duration: 10,
    speed: 1,
    volume: 1,
    muted: false,
    fitMode: 'fit',
    scale: 1,
    rotation: 0,
    transitionIn: 'cut',
    transitionOut: 'cut',
    transitionDuration: 0,
    ...overrides
  };
}

test('computeExportDimensions keeps even macroblock-safe dimensions across all profiles', () => {
  assert.deepEqual(computeExportDimensions('720p', '16:9'), { width: 1280, height: 720 });
  assert.deepEqual(computeExportDimensions('1080p', '16:9'), { width: 1920, height: 1080 });
  assert.deepEqual(computeExportDimensions('vertical_1080p', '9:16'), { width: 1080, height: 1920 });
  assert.deepEqual(computeExportDimensions('1080p', '9:16'), { width: 1080, height: 1920 });
  assert.deepEqual(computeExportDimensions('4k', '16:9'), { width: 3840, height: 2160 });
});

test('selectFastStartMode uses in-memory up to 150 MB and switches to OPFS streaming above 150 MB', () => {
  assert.equal(selectFastStartMode(OPFS_FASTSTART_THRESHOLD_BYTES - 1), 'in-memory');
  assert.equal(selectFastStartMode(OPFS_FASTSTART_THRESHOLD_BYTES), 'in-memory');
  assert.equal(selectFastStartMode(OPFS_FASTSTART_THRESHOLD_BYTES + 1), 'opfs-stream');
  assert.equal(selectFastStartMode(400 * 1024 * 1024), 'opfs-stream');
});

test('computeVideoBitrateBps and estimateExportSizeBytes scale predictably with resolution', () => {
  const b1080 = computeVideoBitrateBps(1920, 1080, 'high');
  const b4k = computeVideoBitrateBps(3840, 2160, 'maximum');
  assert.equal(b1080, 10_000_000);
  assert.equal(b4k, 50_000_000);

  const sizeShort = estimateExportSizeBytes(30, 1920, 1080, 'high', true);
  assert.ok(sizeShort < OPFS_FASTSTART_THRESHOLD_BYTES);

  const sizeLong4k = estimateExportSizeBytes(60, 3840, 2160, 'maximum', true);
  assert.ok(sizeLong4k > OPFS_FASTSTART_THRESHOLD_BYTES);
});

test('analyzeExportScaling reports downscale, upscale and match in Polish', () => {
  const project4k = {
    mediaLibrary: [makeClip({ width: 3840, height: 2160 })],
    timelineItems: [makeItem()]
  } as Pick<ProjectState, 'mediaLibrary' | 'timelineItems'>;

  const down = analyzeExportScaling(project4k, 1920, 1080);
  assert.equal(down.status, 'downscale');
  assert.match(down.label, /Downscale 4K → 1080p/);

  const project720 = {
    mediaLibrary: [makeClip({ width: 1280, height: 720 })],
    timelineItems: [makeItem()]
  } as Pick<ProjectState, 'mediaLibrary' | 'timelineItems'>;

  const up = analyzeExportScaling(project720, 1920, 1080);
  assert.equal(up.status, 'upscale');
  assert.match(up.label, /Upscale 720p → 1080p/);

  const match = analyzeExportScaling(project720, 1280, 720);
  assert.equal(match.status, 'match');
  assert.match(match.label, /Zgodna rozdzielczość/);
});

test('computeCfrTimestampUs guarantees monotonic constant framerate microsecond timestamps', () => {
  assert.equal(computeCfrTimestampUs(0, 30), 0);
  assert.equal(computeCfrTimestampUs(30, 30), 1_000_000);
  assert.equal(computeCfrTimestampUs(1, 60), 16_667);
  assert.equal(computeCfrTimestampUs(60, 60), 1_000_000);
  assert.equal(formatEtaPl(42), '42 s');
  assert.equal(formatEtaPl(125), '2 min 05 s');
});
