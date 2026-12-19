import test from 'node:test';
import assert from 'node:assert/strict';
import {
  alignTimelineToBpm,
  buildExportVariantProject,
  cloneSequenceForFormat,
  computeColorFilterCss,
  computeItemFrameTransform,
  computeKaraokeWordIndex,
  computeTimeRulerTicks,
  computeTransitionVisual,
  cutSilenceFromVideoItem,
  DEFAULT_COLOR_ADJUSTMENTS,
  DEFAULT_PROJECT_SETTINGS,
  detectAudioBeatBpm,
  detectAudioSilenceRanges,
  editAudioTrackInTimeline,
  editSubtitleInTimeline,
  exportSubtitlesToSrt,
  findAudioSourceClip,
  findMissingProjectAssets,
  getAudioTrackDuckFactor,
  getAudioTrackFadeGain,
  getSoloAudioTrackIds,
  getResolutionDimensions,
  getSubtitleStylePalette,
  migrateProjectToLatest,
  parseSrtToTextLayers,
  rehydrateMediaRefs,
  removeMediaClipsFromProject,
  reorderTimelineItems,
  resequenceTimelineItems,
  sanitizeProjectForStorage,
  slugifyFileName,
  snapTimeToTargets,
  splitTimelineItemAtTime,
  switchProjectSequence,
  trimTimelineItemAtEdge,
  trimTimelineItemToPlayhead,
  syncMediaUsage,
  wrapSubtitleLines
} from './timelineEngine';
import { computeNextRenderTime, getRenderFrameIntervalMs } from './videoExporter';
import {
  DriveApiError,
  listDriveMediaFiles,
  listKapiDriveProjects,
  mapWithConcurrency,
  restoreMissingMediaFromGoogleDrive,
  saveProjectToGoogleDrive
} from './googleDrive';
import {
  buildSubtitleLayersFromTranscription,
  detectSpeechWindowsFromPcm,
  encodeMonoPcmToWavBlob
} from './audioExtractor';
import type { AudioTrackItem, MediaClip, ProjectState, TextLayer, TimelineItem } from '../types/project';

function makeItem(id: string, clipId: string, start: number, duration: number, speed = 1): TimelineItem {
  return {
    id,
    clipId,
    trackId: 'v1',
    sourceStart: 0,
    sourceEnd: duration * speed,
    timelineStart: start,
    duration,
    speed,
    volume: 1,
    muted: false,
    fitMode: 'fit',
    scale: 1,
    rotation: 0,
    transitionIn: 'cut',
    transitionOut: 'cut',
    transitionDuration: 0.5
  };
}

function makeClip(id: string, duration = 10, type: 'video' | 'image' = 'video'): MediaClip {
  return {
    id,
    name: `${id}.mp4`,
    type,
    duration,
    width: 1920,
    height: 1080,
    aspectRatio: '16:9',
    orientation: 'landscape',
    fps: 30,
    size: 1024,
    category: 'unassigned',
    status: 'unused',
    usageCount: 0,
    isFavorite: false,
    tags: [],
    thumbnailUrl: '',
    objectUrl: 'blob:http://localhost:3000/fake-url',
    hasAudio: type === 'video',
    createdAt: '2026-01-01T00:00:00.000Z'
  };
}

test('project migration adds an independent preview volume without changing export volume', () => {
  const migrated = migrateProjectToLatest({
    name: 'Legacy project',
    settings: { masterVolume: 0.55 },
    mediaLibrary: [],
    timelineItems: [],
    audioTracks: [],
    textLayers: [],
    sequences: []
  });
  assert.ok(migrated);
  assert.equal(migrated.settings.masterVolume, 0.55);
  assert.equal(migrated.settings.previewVolume, DEFAULT_PROJECT_SETTINGS.previewVolume);
  assert.equal(migrated.projectSchemaVersion, 4);
});

test('resequenceTimelineItems eliminates gaps and overlaps deterministically', () => {
  const items = [makeItem('a', 'c1', 0, 4), makeItem('b', 'c2', 12, 3.5), makeItem('c', 'c3', 13, 2)];
  const result = resequenceTimelineItems(items);
  assert.equal(result[0].timelineStart, 0);
  assert.equal(result[1].timelineStart, 4);
  assert.equal(result[2].timelineStart, 7.5);
});

test('splitTimelineItemAtTime splits respecting playback speed and guards edge margins', () => {
  const items = [makeItem('a', 'c1', 0, 6, 2)];
  const tooClose = splitTimelineItemAtTime(items, 'a', 0.05);
  assert.equal(tooClose.didSplit, false);
  assert.equal(tooClose.items.length, 1);

  const split = splitTimelineItemAtTime(items, 'a', 2.5, () => 'a_part2');
  assert.equal(split.didSplit, true);
  assert.equal(split.items.length, 2);
  assert.equal(split.items[0].duration, 2.5);
  assert.equal(split.items[0].sourceEnd, 5); // 2.5s * 2x speed
  assert.equal(split.items[1].id, 'a_part2');
  assert.equal(split.items[1].sourceStart, 5);
  assert.equal(split.items[1].timelineStart, 2.5);
  assert.equal(split.items[1].duration, 3.5);
});

test('trimTimelineItemAtEdge respects speed, media bounds, and the minimum duration', () => {
  const clip = makeClip('clip', 10);
  const item = makeItem('item', clip.id, 0, 4, 2);

  assert.deepEqual(trimTimelineItemAtEdge(item, clip, 'start', 0.5), {
    sourceStart: 1,
    sourceEnd: 8,
    duration: 3.5
  });
  assert.deepEqual(trimTimelineItemAtEdge(item, clip, 'start', -1), {
    sourceStart: 0,
    sourceEnd: 8,
    duration: 4
  });
  assert.deepEqual(trimTimelineItemAtEdge(item, clip, 'end', 2), {
    sourceStart: 0,
    sourceEnd: 10,
    duration: 5
  });
  assert.deepEqual(trimTimelineItemAtEdge(item, clip, 'end', -10), {
    sourceStart: 0,
    sourceEnd: 0.4,
    duration: 0.2
  });

  const image = makeClip('still', 5, 'image');
  const imageItem = makeItem('still-item', image.id, 0, 4);
  assert.deepEqual(trimTimelineItemAtEdge(imageItem, image, 'end', 1), {
    sourceStart: 0,
    sourceEnd: 5,
    duration: 5
  });
  assert.deepEqual(trimTimelineItemAtEdge(imageItem, image, 'end', -10), {
    sourceStart: 0,
    sourceEnd: 0.2,
    duration: 0.2
  });
});

test('audio fade envelope is identical at preview/export boundaries and honors short clips', () => {
  const assertNear = (actual: number, expected: number) => {
    assert.ok(Math.abs(actual - expected) < 1e-9, `expected ${actual} to be near ${expected}`);
  };
  const track: AudioTrackItem = {
    id: 'fade-audio',
    name: 'music.wav',
    trackType: 'music',
    objectUrl: '',
    duration: 10,
    timelineStart: 0,
    volume: 1,
    fadeIn: 2,
    fadeOut: 2,
    muted: false
  };

  assert.equal(getAudioTrackFadeGain(track, -0.1), 0);
  assert.equal(getAudioTrackFadeGain(track, 0), 0);
  assertNear(getAudioTrackFadeGain(track, 1), 0.5);
  assert.equal(getAudioTrackFadeGain(track, 5), 1);
  assertNear(getAudioTrackFadeGain(track, 9), 0.5);
  assert.equal(getAudioTrackFadeGain(track, 10), 0);

  const shortTrack = { ...track, duration: 1, fadeIn: 2, fadeOut: 2 };
  assertNear(getAudioTrackFadeGain(shortTrack, 0.2), 0.5);
  assert.equal(getAudioTrackFadeGain(shortTrack, 0.5), 1);
  assertNear(getAudioTrackFadeGain(shortTrack, 0.8), 0.5);
});

test('getAudioTrackDuckFactor honors global toggle, per-track override, track type, and intensity clamping', () => {
  const music = { trackType: 'music' as const, duckingDisabled: false };
  const musicProtected = { trackType: 'music' as const, duckingDisabled: true };
  const voice = { trackType: 'voiceover' as const, duckingDisabled: false };

  assert.equal(getAudioTrackDuckFactor(music, true, { audioDucking: true, duckingIntensity: 65 }), 0.35);
  assert.equal(getAudioTrackDuckFactor(music, true, { audioDucking: false, duckingIntensity: 65 }), 1);
  assert.equal(getAudioTrackDuckFactor(music, false, { audioDucking: true, duckingIntensity: 65 }), 1);
  assert.equal(getAudioTrackDuckFactor(musicProtected, true, { audioDucking: true, duckingIntensity: 65 }), 1);
  assert.equal(getAudioTrackDuckFactor(voice, true, { audioDucking: true, duckingIntensity: 65 }), 1);
  assert.equal(getAudioTrackDuckFactor(music, true, { audioDucking: true, duckingIntensity: 150 }), 0.1);
  assert.equal(getAudioTrackDuckFactor(music, true, { audioDucking: true, duckingIntensity: -20 }), 1);
});

test('editAudioTrackInTimeline clamps movement and preserves source duration while trimming', () => {
  const track = {
    id: 'audio',
    name: 'music.wav',
    trackType: 'music' as const,
    objectUrl: '',
    duration: 8,
    sourceDuration: 12,
    timelineStart: 1,
    volume: 1,
    fadeIn: 0,
    fadeOut: 0,
    muted: false
  };

  assert.equal(editAudioTrackInTimeline(track, 'move', 8, 10).timelineStart, 2);
  assert.deepEqual(editAudioTrackInTimeline(track, 'trim', 8, 10), {
    timelineStart: 1,
    duration: 12,
    sourceDuration: 12
  });
  assert.deepEqual(editAudioTrackInTimeline(track, 'trim', -20, 10), {
    timelineStart: 1,
    duration: 0.2,
    sourceDuration: 12
  });
});

test('reorderTimelineItems moves clips and recalculates timelineStart', () => {
  const items = [makeItem('a', 'c1', 0, 3), makeItem('b', 'c2', 3, 5), makeItem('c', 'c3', 8, 2)];
  const reordered = reorderTimelineItems(items, 2, 0);
  assert.deepEqual(
    reordered.map((i) => i.id),
    ['c', 'a', 'b']
  );
  assert.deepEqual(
    reordered.map((i) => i.timelineStart),
    [0, 2, 5]
  );
});

test('sanitizeProjectForStorage strips blob URLs while rehydrateMediaRefs restores live handles for Undo', () => {
  const clip = makeClip('clip_1', 8);
  const project: ProjectState = {
    projectSchemaVersion: 2,
    id: 'p1',
    name: 'Test',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    settings: { ...DEFAULT_PROJECT_SETTINGS, watermarkText: 'Kapi' },
    mediaLibrary: [clip],
    timelineItems: [makeItem('ti_1', 'clip_1', 0, 8)],
    audioTracks: [
      {
        id: 'au_1',
        name: 'Track',
        trackType: 'music',
        objectUrl: 'blob:http://localhost:3000/music-1',
        duration: 15,
        timelineStart: 0,
        volume: 0.8,
        fadeIn: 1,
        fadeOut: 1,
        muted: false
      }
    ],
    textLayers: [],
    sequences: [],
    activeSequenceId: 'seq_1'
  };

  const sanitized = sanitizeProjectForStorage(project);
  assert.equal(sanitized.mediaLibrary[0].objectUrl, '');
  assert.equal(sanitized.audioTracks[0].objectUrl, '');
  assert.equal(sanitized.settings.watermarkText, 'Kapi');

  const liveMedia = new Map([['clip_1', { objectUrl: 'blob:http://localhost:3000/fake-url' }]]);
  const liveAudio = new Map([['au_1', { objectUrl: 'blob:http://localhost:3000/music-1' }]]);
  const restored = rehydrateMediaRefs(sanitized, liveMedia, liveAudio);
  assert.equal(restored.mediaLibrary[0].objectUrl, 'blob:http://localhost:3000/fake-url');
  assert.equal(restored.audioTracks[0].objectUrl, 'blob:http://localhost:3000/music-1');

  // Audio tracks that belong to an inactive sequence must also survive undo/redo.
  const sequenceOnlyTrack = {
    ...project.audioTracks[0],
    id: 'sequence-only-audio',
    objectUrl: ''
  };
  const sequenceSnapshot: ProjectState = {
    ...sanitized,
    audioTracks: [],
    sequences: [{
      id: 'seq_reels',
      name: 'Reels',
      aspectRatio: '9:16',
      targetResolution: 'vertical_1080p',
      targetFps: 60,
      timelineItems: [],
      audioTracks: [sequenceOnlyTrack],
      textLayers: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    }]
  };
  const restoredSequence = rehydrateMediaRefs(
    sequenceSnapshot,
    liveMedia,
    new Map([['sequence-only-audio', { objectUrl: 'blob:http://localhost:3000/sequence-audio' }]])
  );
  assert.equal(
    restoredSequence.sequences[0].audioTracks[0].objectUrl,
    'blob:http://localhost:3000/sequence-audio'
  );
});

test('switchProjectSequence flushes active edits before switching and restores them on return', () => {
  const baseItem = makeItem('ti_1', 'c1', 0, 4);
  const editedItem = makeItem('ti_2', 'c1', 4, 3);
  const project: ProjectState = {
    projectSchemaVersion: 2,
    id: 'p1',
    name: 'MultiSeq',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    settings: { ...DEFAULT_PROJECT_SETTINGS, aspectRatio: '16:9' },
    mediaLibrary: [makeClip('c1', 10)],
    timelineItems: [baseItem, editedItem],
    audioTracks: [],
    textLayers: [],
    activeSequenceId: 'seq_master',
    sequences: [
      {
        id: 'seq_master',
        name: 'Master 16:9',
        aspectRatio: '16:9',
        targetResolution: '1080p',
        targetFps: 30,
        timelineItems: [baseItem],
        audioTracks: [],
        textLayers: [],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z'
      },
      {
        id: 'seq_reels',
        name: 'Reels 9:16',
        aspectRatio: '9:16',
        targetResolution: 'vertical_1080p',
        targetFps: 60,
        timelineItems: [],
        audioTracks: [],
        textLayers: [],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z'
      }
    ]
  };

  const onReels = switchProjectSequence(project, 'seq_reels');
  assert.equal(onReels.activeSequenceId, 'seq_reels');
  assert.equal(onReels.settings.aspectRatio, '9:16');
  assert.equal(onReels.timelineItems.length, 0);

  const backToMaster = switchProjectSequence(onReels, 'seq_master');
  assert.equal(backToMaster.timelineItems.length, 2);
  assert.equal(backToMaster.settings.aspectRatio, '16:9');
});

test('syncMediaUsage, alignTimelineToBpm, SRT roundtrip, color CSS & transitions work accurately', () => {
  const clips = [makeClip('c1', 12, 'video'), makeClip('c2', 5, 'image')];
  const items = [makeItem('i1', 'c1', 0, 6), makeItem('i2', 'c2', 6, 5)];
  const synced = syncMediaUsage(clips, items);
  assert.equal(synced[0].usageCount, 1);
  assert.equal(synced[0].status, 'used');

  const aligned = alignTimelineToBpm(items, new Map(clips.map((c) => [c.id, c])), 120, 4);
  assert.equal(aligned[0].duration, 2); // 4 beats at 120 BPM = 2.0s
  assert.equal(aligned[1].timelineStart, 2);
  assert.equal(aligned[1].duration, 2);

  const srt = exportSubtitlesToSrt([
    {
      id: 't1',
      text: 'Witaj w Kapi-Studio',
      style: 'cinematic',
      timelineStart: 1.5,
      duration: 3.25,
      positionY: 0.85,
      fontSize: 22,
      color: '#ffffff',
      backgroundColor: 'rgba(0,0,0,0.7)'
    }
  ]);
  assert.match(srt, /00:00:01,500 --> 00:00:04,750/);
  const parsed = parseSrtToTextLayers(srt);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].text, 'Witaj w Kapi-Studio');
  assert.equal(parsed[0].timelineStart, 1.5);

  const css = computeColorFilterCss({ ...DEFAULT_COLOR_ADJUSTMENTS, contrast: 120, warmth: 20 });
  assert.match(css, /contrast\(1\.20\)/);
  assert.match(css, /sepia\(/);

  const fadeItem: TimelineItem = { ...items[0], transitionIn: 'fade', transitionDuration: 1.0 };
  const visual = computeTransitionVisual(fadeItem, 0.2);
  assert.ok(visual.overlayColor?.startsWith('rgba(0, 0, 0,'));

  const ticks = computeTimeRulerTicks(30, 100);
  assert.ok(ticks.length >= 4 && ticks[0] === 0);

  const zoomedTicks = computeTimeRulerTicks(10, 250);
  assert.ok(zoomedTicks.length >= 5);

  const dims169 = getResolutionDimensions('1080p', '16:9');
  assert.deepEqual(dims169, { width: 1920, height: 1080 });

  const dims916 = getResolutionDimensions('vertical_1080p', '9:16');
  assert.deepEqual(dims916, { width: 1080, height: 1920 });

  const dims11 = getResolutionDimensions('1080p', '1:1');
  assert.deepEqual(dims11, { width: 1080, height: 1080 });

  assert.equal(slugifyFileName('Podróż przez Alpy (Łódź)'), 'podroz_przez_alpy_lodz');
});

test('wrapSubtitleLines wraps long Polish text cleanly without breaking words', () => {
  const lines = wrapSubtitleLines('Pierwsze promienie słońca przebijają się przez gęstą mgłę w dolinie.', 28);
  assert.ok(lines.length >= 2);
  lines.forEach((line) => assert.ok(line.length <= 28));
  assert.equal(lines.join(' '), 'Pierwsze promienie słońca przebijają się przez gęstą mgłę w dolinie.');
});

test('encodeMonoPcmToWavBlob generates valid RIFF WAV header and expected byte length', async () => {
  const samples = new Float32Array([0, 0.5, -0.5, 0.25]);
  const blob = encodeMonoPcmToWavBlob(samples, 16000);
  assert.equal(blob.type, 'audio/wav');
  assert.equal(blob.size, 44 + samples.length * 2);

  const bytes = new Uint8Array(await blob.arrayBuffer());
  assert.equal(String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]), 'RIFF');
  assert.equal(String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]), 'WAVE');
});

test('buildSubtitleLayersFromTranscription sorts, prevents overlaps, and preserves Polish diacritics', () => {
  const layers = buildSubtitleLayersFromTranscription(
    [
      { startSec: 4.0, endSec: 7.2, text: 'Żółć i gęś w Łodzi.' },
      { startSec: 0.5, endSec: 4.4, text: 'Cześć, witam na naszym kanale!' }
    ],
    10,
    'karaoke'
  );

  assert.equal(layers.length, 2);
  assert.equal(layers[0].text, 'Cześć, witam na naszym kanale!');
  assert.equal(layers[0].style, 'karaoke');
  assert.equal(layers[0].color, '#E5E9F0');
  assert.ok(layers[1].timelineStart >= layers[0].timelineStart + layers[0].duration);
  assert.equal(layers[1].text, 'Żółć i gęś w Łodzi.');
});


test('video export preserves the selected 24, 30 and 60 FPS frame cadence', () => {
  assert.equal(getRenderFrameIntervalMs(24), 1000 / 24);
  assert.equal(getRenderFrameIntervalMs(30), 1000 / 30);
  assert.equal(getRenderFrameIntervalMs(60), 1000 / 60);
  assert.ok(getRenderFrameIntervalMs(60) < getRenderFrameIntervalMs(30));
});

test('Google Drive media worker limits parallel downloads and preserves result order', async () => {
  let active = 0;
  let maximumActive = 0;
  const results = await mapWithConcurrency(
    Array.from({ length: 12 }, (_, index) => index),
    3,
    async (value) => {
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      await new Promise((resolve) => setTimeout(resolve, 2));
      active -= 1;
      return value * 2;
    }
  );

  assert.equal(maximumActive, 3);
  assert.deepEqual(results, Array.from({ length: 12 }, (_, index) => index * 2));
});

test('Google Drive media worker waits for in-flight downloads before rejecting', async () => {
  let completedInFlight = 0;
  await assert.rejects(
    mapWithConcurrency([0, 1, 2, 3], 2, async (value) => {
      if (value === 0) {
        await new Promise((resolve) => setTimeout(resolve, 2));
        throw new Error('download failed');
      }
      await new Promise((resolve) => setTimeout(resolve, 8));
      completedInFlight += 1;
      return value;
    }),
    /download failed/
  );
  assert.equal(completedInFlight, 1);
});

test('Google Drive project listing follows every page of results', async () => {
  const originalFetch = globalThis.fetch;
  const requestedPages: string[] = [];

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const requestUrl = typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;
    const url = new URL(requestUrl);
    requestedPages.push(url.searchParams.get('pageToken') || 'first');

    const payload = requestedPages.length === 1
      ? {
          files: [{ id: 'folder-1', name: 'Kapi-Studio — Projekt 1' }],
          nextPageToken: 'next-page'
        }
      : {
          files: [{ id: 'folder-2', name: 'Kapi-Studio — Projekt 2' }]
        };

    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  }) as typeof fetch;

  try {
    const projects = await listKapiDriveProjects('test-access-token');
    assert.deepEqual(projects.map((project) => project.id), ['folder-1', 'folder-2']);
    assert.deepEqual(requestedPages, ['first', 'next-page']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test('Google Drive media browser requests and exposes the next page', async () => {
  const originalFetch = globalThis.fetch;
  const requestedPages: string[] = [];

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const requestUrl = typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;
    const url = new URL(requestUrl);
    requestedPages.push(url.searchParams.get('pageToken') || 'first');

    const payload = requestedPages.length === 1
      ? {
          files: [{ id: 'media-1', name: 'first.mp4', mimeType: 'video/mp4', size: '12' }],
          nextPageToken: 'media-page-2'
        }
      : {
          files: [{ id: 'media-2', name: 'second.mp4', mimeType: 'video/mp4', size: '24' }]
        };

    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  }) as typeof fetch;

  try {
    const first = await listDriveMediaFiles('test-access-token', 'trip');
    const second = await listDriveMediaFiles('test-access-token', 'trip', first.nextPageToken);

    assert.deepEqual(first.files.map((file) => file.id), ['media-1']);
    assert.equal(first.nextPageToken, 'media-page-2');
    assert.deepEqual(second.files.map((file) => file.id), ['media-2']);
    assert.equal(second.nextPageToken, undefined);
    assert.deepEqual(requestedPages, ['first', 'media-page-2']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Google Drive save trashes only obsolete Kapi-Studio assets after manifest upload', async () => {
  const originalFetch = globalThis.fetch;
  const trashedIds: string[] = [];
  const uploadOrder: string[] = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const requestUrl = typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;
    const url = new URL(requestUrl);
    const method = (init?.method || 'GET').toUpperCase();

    if (url.pathname.endsWith('/drive/v3/files') && method === 'GET' && url.searchParams.has('q')) {
      const query = url.searchParams.get('q') || '';
      if (query.includes('kapiProjectId')) {
        return new Response(JSON.stringify({
          files: [{ id: 'project-folder', name: 'Kapi-Studio — Cleanup test' }]
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (query.includes("'project-folder' in parents")) {
        return new Response(JSON.stringify({
          files: [
            {
              id: 'active-file',
              name: 'live.mp4',
              mimeType: 'video/mp4',
              appProperties: { kapiStudio: 'asset', kapiAssetKey: 'clip:live' }
            },
            {
              id: 'orphan-file',
              name: 'deleted.mp4',
              mimeType: 'video/mp4',
              appProperties: { kapiStudio: 'asset', kapiAssetKey: 'clip:deleted' }
            },
            {
              id: 'foreign-file',
              name: 'other.bin',
              mimeType: 'application/octet-stream',
              appProperties: { owner: 'user-created' }
            },
            {
              id: 'manifest-file',
              name: 'kapi-studio-project.json',
              mimeType: 'application/json',
              appProperties: { kapiStudio: 'asset', kapiAssetKey: 'project' }
            }
          ]
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
    }

    if (url.pathname.includes('/upload/drive/v3/files')) {
      uploadOrder.push('manifest-or-live-asset');
      const fileId = url.pathname.endsWith('/active-file') ? 'active-file' : 'manifest-file';
      return new Response(JSON.stringify({
        id: fileId,
        name: fileId === 'active-file' ? 'live.mp4' : 'kapi-studio-project.json',
        mimeType: fileId === 'active-file' ? 'video/mp4' : 'application/json',
        modifiedTime: '2026-12-17T06:00:00.000Z',
        appProperties: { kapiStudio: 'asset' }
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    if (url.pathname.endsWith('/drive/v3/files/project-folder') && method === 'PATCH') {
      return new Response(JSON.stringify({ id: 'project-folder', name: 'Kapi-Studio — Cleanup test' }), {
        status: 200, headers: { 'Content-Type': 'application/json' }
      });
    }

    if (url.pathname.endsWith('/drive/v3/files/orphan-file') && method === 'PATCH') {
      trashedIds.push('orphan-file');
      return new Response(JSON.stringify({ id: 'orphan-file' }), {
        status: 200, headers: { 'Content-Type': 'application/json' }
      });
    }

    if (url.pathname.endsWith('/drive/v3/files/active-file') || url.pathname.endsWith('/drive/v3/files/foreign-file')) {
      throw new Error('A retained or user-owned file must not be trashed.');
    }

    throw new Error(`Unexpected Google Drive request: ${method} ${url.toString()}`);
  }) as typeof fetch;

  const mediaBlob = new Blob(['live-media-source'], { type: 'video/mp4' });
  const project = {
    projectSchemaVersion: 3,
    id: 'cleanup-project',
    name: 'Cleanup test',
    createdAt: '2026-12-17T00:00:00.000Z',
    updatedAt: '2026-12-17T00:00:00.000Z',
    settings: { ...DEFAULT_PROJECT_SETTINGS },
    mediaLibrary: [{
      ...makeClip('live'),
      name: 'live.mp4',
      mimeType: 'video/mp4',
      file: mediaBlob
    }],
    timelineItems: [],
    audioTracks: [],
    textLayers: [],
    sequences: [],
    activeSequenceId: 'sequence-master'
  } as unknown as ProjectState;

  try {
    const saved = await saveProjectToGoogleDrive(project, 'test-access-token');
    assert.equal(saved.id, 'project-folder');
    assert.deepEqual(trashedIds, ['orphan-file']);
    assert.equal(uploadOrder.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Google Drive 403 errors preserve actionable API diagnostics', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(
    JSON.stringify({ error: { message: 'Google Drive API has not been used in this project' } }),
    { status: 403, headers: { 'Content-Type': 'application/json' } }
  )) as typeof fetch;

  try {
    await assert.rejects(
      listKapiDriveProjects('test-access-token'),
      (error: unknown) =>
        error instanceof DriveApiError &&
        error.status === 403 &&
        error.message.includes('Google Drive API nie jest włączone') &&
        !error.message.includes('drive.file')
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Google Drive media upload keeps 401 as DriveApiError for session recovery', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const requestUrl = typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;
    const url = new URL(requestUrl);

    if (url.pathname.endsWith('/drive/v3/files') && url.searchParams.has('q')) {
      const query = url.searchParams.get('q') || '';
      if (query.includes('kapiProjectId')) {
        return new Response(JSON.stringify({
          files: [{ id: 'project-folder', name: 'Kapi-Studio — Test' }]
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({ files: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    if (url.pathname.includes('/upload/drive/v3/files')) {
      return new Response(JSON.stringify({ error: { message: 'Access token expired' } }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    throw new Error(`Unexpected Google Drive request: ${url.toString()}`);
  }) as typeof fetch;

  const mediaBlob = new Blob([new Uint8Array(5 * 1024 * 1024 + 1)], { type: 'video/mp4' });
  const project = {
    id: 'project-upload-401',
    name: 'Upload recovery test',
    mediaLibrary: [{
      id: 'clip-1',
      name: 'source.mp4',
      mimeType: 'video/mp4',
      file: mediaBlob
    }],
    sequences: [],
    audioTracks: [],
    timelineItems: [],
    textLayers: []
  } as unknown as ProjectState;

  try {
    await assert.rejects(
      saveProjectToGoogleDrive(project, 'expired-token'),
      (error: unknown) => error instanceof DriveApiError && error.status === 401
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('audio tracks retain their source link and are removed with deleted library audio', () => {
  const audioClipOne: MediaClip = {
    ...makeClip('audio1', 12),
    type: 'audio',
    name: 'music-one.wav',
    hasAudio: true
  };
  const audioClipTwo: MediaClip = {
    ...makeClip('audio2', 9),
    type: 'audio',
    name: 'music-two.wav',
    hasAudio: true
  };
  const videoClip = makeClip('video1', 8);
  const linkedTrack: AudioTrackItem = {
    id: 'track-linked',
    name: audioClipOne.name,
    trackType: 'music',
    objectUrl: '',
    mediaClipId: audioClipOne.id,
    duration: 12,
    timelineStart: 0,
    volume: 0.8,
    fadeIn: 0,
    fadeOut: 0,
    muted: false
  };
  const legacyTrack: AudioTrackItem = {
    id: 'au_audio2',
    name: audioClipTwo.name,
    trackType: 'music',
    objectUrl: '',
    duration: 9,
    timelineStart: 0,
    volume: 0.8,
    fadeIn: 0,
    fadeOut: 0,
    muted: false
  };
  const sequenceOnlyTrack: AudioTrackItem = {
    id: 'sequence-only-track',
    name: audioClipOne.name,
    trackType: 'music',
    objectUrl: '',
    mediaClipId: audioClipOne.id,
    duration: 12,
    timelineStart: 0,
    volume: 0.8,
    fadeIn: 0,
    fadeOut: 0,
    muted: false
  };
  const independentVoiceover: AudioTrackItem = {
    id: 'voiceover-independent',
    name: 'Narration.webm',
    trackType: 'voiceover',
    objectUrl: '',
    duration: 5,
    timelineStart: 2,
    volume: 1,
    fadeIn: 0,
    fadeOut: 0,
    muted: false
  };

  assert.equal(findAudioSourceClip(linkedTrack, [audioClipOne, audioClipTwo]), audioClipOne);
  assert.equal(findAudioSourceClip(legacyTrack, [audioClipOne, audioClipTwo]), audioClipTwo);

  const project: ProjectState = {
    projectSchemaVersion: 2,
    id: 'audio-cleanup-project',
    name: 'Audio cleanup',
    createdAt: '2026-12-17T00:00:00.000Z',
    updatedAt: '2026-12-17T00:00:00.000Z',
    settings: { ...DEFAULT_PROJECT_SETTINGS },
    mediaLibrary: [audioClipOne, audioClipTwo, videoClip],
    timelineItems: [makeItem('video-item', 'video1', 0, 8)],
    audioTracks: [linkedTrack, legacyTrack, independentVoiceover],
    textLayers: [],
    activeSequenceId: 'sequence-1',
    sequences: [{
      id: 'sequence-1',
      name: 'Master',
      aspectRatio: '16:9',
      targetResolution: '1080p',
      targetFps: 30,
      timelineItems: [makeItem('audio-item', 'audio1', 0, 12), makeItem('video-item', 'video1', 0, 8)],
      audioTracks: [linkedTrack, legacyTrack, sequenceOnlyTrack, independentVoiceover],
      textLayers: [],
      createdAt: '2026-12-17T00:00:00.000Z',
      updatedAt: '2026-12-17T00:00:00.000Z'
    }]
  };

  const cleaned = removeMediaClipsFromProject(project, ['audio1', 'audio2']);
  assert.deepEqual(cleaned.mediaLibrary.map((clip) => clip.id), ['video1']);
  assert.deepEqual(cleaned.audioTracks.map((track) => track.id), ['voiceover-independent']);
  assert.deepEqual(cleaned.sequences[0].audioTracks.map((track) => track.id), ['voiceover-independent']);
  assert.deepEqual(cleaned.sequences[0].timelineItems.map((item) => item.clipId), ['video1']);
  assert.equal(cleaned.timelineItems.length, 1);
});

test('cloneSequenceForFormat creates independent IDs and adapts fitMode for 9:16', () => {
  const source = {
    id: 'seq_master',
    name: 'Master 16:9',
    aspectRatio: '16:9' as const,
    targetResolution: '1080p' as const,
    targetFps: 30 as const,
    timelineItems: [makeItem('ti_orig', 'clip_1', 0, 5)],
    audioTracks: [
      {
        id: 'au_orig',
        name: 'muzyka.mp3',
        trackType: 'music' as const,
        objectUrl: '',
        duration: 12,
        timelineStart: 0,
        volume: 0.8,
        fadeIn: 1,
        fadeOut: 1,
        muted: false
      }
    ],
    textLayers: [
      {
        id: 'txt_orig',
        text: 'Cześć',
        style: 'cinematic' as const,
        timelineStart: 0,
        duration: 3,
        positionY: 0.85,
        fontSize: 22,
        color: '#FFFFFF',
        backgroundColor: 'rgba(0,0,0,0.7)'
      }
    ],
    createdAt: '2026-12-18T00:00:00.000Z',
    updatedAt: '2026-12-18T00:00:00.000Z'
  };

  const cloned = cloneSequenceForFormat(source, 'Reels 9:16', '9:16', 'reels_test');
  assert.equal(cloned.aspectRatio, '9:16');
  assert.equal(cloned.targetResolution, 'vertical_1080p');
  assert.equal(cloned.targetFps, 60);
  assert.notEqual(cloned.timelineItems[0].id, source.timelineItems[0].id);
  assert.equal(cloned.timelineItems[0].fitMode, 'fill');
  assert.notEqual(cloned.audioTracks[0].id, source.audioTracks[0].id);
  assert.notEqual(cloned.textLayers[0].id, source.textLayers[0].id);
});

test('snapTimeToTargets snaps within threshold and leaves distant values unchanged', () => {
  const snapped = snapTimeToTargets(4.12, [0, 4, 8], 0.2);
  assert.equal(snapped.time, 4);
  assert.equal(snapped.snappedTo, 4);

  const free = snapTimeToTargets(5.5, [0, 4, 8], 0.2);
  assert.equal(free.time, 5.5);
  assert.equal(free.snappedTo, null);
});

test('trimTimelineItemToPlayhead handles Q (start) and W (end) ripple trims accurately', () => {
  const items = [makeItem('a', 'c1', 0, 6, 1), makeItem('b', 'c2', 6, 4, 1)];
  const trimmedStart = trimTimelineItemToPlayhead(items, 'a', 2, 'start');
  assert.equal(trimmedStart.didTrim, true);
  assert.equal(trimmedStart.items[0].sourceStart, 2);
  assert.equal(trimmedStart.items[0].duration, 4);
  assert.equal(trimmedStart.items[1].timelineStart, 4);

  const trimmedEnd = trimTimelineItemToPlayhead(items, 'a', 4.5, 'end');
  assert.equal(trimmedEnd.didTrim, true);
  assert.equal(trimmedEnd.items[0].sourceEnd, 4.5);
  assert.equal(trimmedEnd.items[0].duration, 4.5);
  assert.equal(trimmedEnd.items[1].timelineStart, 4.5);

  const ignored = trimTimelineItemToPlayhead(items, 'a', 0.02, 'start');
  assert.equal(ignored.didTrim, false);
});

test('computeItemFrameTransform computes Ken Burns presets, image vs video defaults, and clamps user pan', () => {
  const imageItem: TimelineItem = {
    ...makeItem('img_1', 'c_img', 0, 5),
    scale: 1.2,
    panX: 0.75, // should clamp to 0.5
    panY: -0.9 // should clamp to -0.5
  };

  const defaultImgStart = computeItemFrameTransform(imageItem, 'image', 0);
  assert.equal(defaultImgStart.effectiveKenBurns, 'zoom_in');
  assert.equal(defaultImgStart.scale, 1.2);
  assert.equal(defaultImgStart.translateXPct, 50);
  assert.equal(defaultImgStart.translateYPct, -50);

  const defaultImgEnd = computeItemFrameTransform(imageItem, 'image', 1);
  assert.ok(Math.abs(defaultImgEnd.scale - 1.2 * 1.12) < 1e-4);

  const videoDefault = computeItemFrameTransform(makeItem('vid_1', 'c_vid', 0, 5), 'video', 0.5);
  assert.equal(videoDefault.effectiveKenBurns, 'none');
  assert.equal(videoDefault.scale, 1);

  const panLeftStart = computeItemFrameTransform({ ...imageItem, scale: 1, panX: 0, panY: 0, kenBurns: 'pan_left' }, 'image', 0);
  const panLeftEnd = computeItemFrameTransform({ ...imageItem, scale: 1, panX: 0, panY: 0, kenBurns: 'pan_left' }, 'image', 1);
  assert.equal(panLeftStart.scale, 1.14);
  assert.ok(panLeftStart.translateXPct > 0 && panLeftEnd.translateXPct < 0);

  const panRightEnd = computeItemFrameTransform({ ...imageItem, scale: 1, panX: 0, panY: 0, kenBurns: 'pan_right' }, 'image', 1);
  assert.ok(panRightEnd.translateXPct > 0);
});

test('findMissingProjectAssets detects missing non-sample clips and avoids double-counting linked audio', () => {
  const sampleClip: MediaClip = { ...makeClip('sample_1', 4, 'image'), isSample: true, objectUrl: '' };
  const readyClip: MediaClip = makeClip('ready_1', 6, 'video');
  const missingVideo: MediaClip = { ...makeClip('miss_vid', 8, 'video'), objectUrl: '' };
  const missingAudioClip: MediaClip = { ...makeClip('miss_aud', 10), type: 'audio', objectUrl: '' };

  const linkedTrack: AudioTrackItem = {
    id: 'au_linked',
    name: 'miss_aud.mp4',
    trackType: 'music',
    mediaClipId: 'miss_aud',
    objectUrl: '',
    duration: 10,
    timelineStart: 0,
    volume: 0.8,
    fadeIn: 0,
    fadeOut: 0,
    muted: false
  };
  const standaloneMissingVoiceover: AudioTrackItem = {
    id: 'au_voice_miss',
    name: 'Lektor.wav',
    trackType: 'voiceover',
    objectUrl: '',
    duration: 4,
    timelineStart: 1,
    volume: 1,
    fadeIn: 0,
    fadeOut: 0,
    muted: false
  };

  const project: ProjectState = {
    projectSchemaVersion: 4,
    id: 'missing-test',
    name: 'Missing Media',
    createdAt: '2026-12-18T00:00:00.000Z',
    updatedAt: '2026-12-18T00:00:00.000Z',
    settings: { ...DEFAULT_PROJECT_SETTINGS },
    mediaLibrary: [sampleClip, readyClip, missingVideo, missingAudioClip],
    timelineItems: [],
    audioTracks: [linkedTrack, standaloneMissingVoiceover],
    textLayers: [],
    activeSequenceId: 'seq_1',
    sequences: [
      {
        id: 'seq_1',
        name: 'Master',
        aspectRatio: '16:9',
        targetResolution: '1080p',
        targetFps: 30,
        timelineItems: [],
        audioTracks: [linkedTrack, standaloneMissingVoiceover],
        textLayers: [],
        createdAt: '2026-12-18T00:00:00.000Z',
        updatedAt: '2026-12-18T00:00:00.000Z'
      }
    ]
  };

  const missing = findMissingProjectAssets(project);
  assert.deepEqual(missing.missingClips.map((c) => c.id), ['miss_vid', 'miss_aud']);
  assert.deepEqual(missing.missingAudioTracks.map((t) => t.id), ['au_voice_miss']);
  assert.equal(missing.totalMissingCount, 3);
});

test('buildExportVariantProject reuses matching sequence or derives 9:16 preserving framing and Ken Burns', () => {
  const masterItem: TimelineItem = {
    ...makeItem('ti_1', 'c1', 0, 5),
    panX: 0.18,
    panY: -0.12,
    kenBurns: 'pan_right'
  };
  const project: ProjectState = {
    projectSchemaVersion: 4,
    id: 'dual-exp',
    name: 'Dual Export',
    createdAt: '2026-12-18T00:00:00.000Z',
    updatedAt: '2026-12-18T00:00:00.000Z',
    settings: { ...DEFAULT_PROJECT_SETTINGS, aspectRatio: '16:9', targetResolution: '1080p', targetFps: 30 },
    mediaLibrary: [makeClip('c1', 5, 'image')],
    timelineItems: [masterItem],
    audioTracks: [],
    textLayers: [],
    activeSequenceId: 'seq_16_9',
    sequences: [
      {
        id: 'seq_16_9',
        name: 'Master 16:9',
        aspectRatio: '16:9',
        targetResolution: '1080p',
        targetFps: 30,
        timelineItems: [masterItem],
        audioTracks: [],
        textLayers: [],
        createdAt: '2026-12-18T00:00:00.000Z',
        updatedAt: '2026-12-18T00:00:00.000Z'
      }
    ]
  };

  const landscape = buildExportVariantProject(project, '16:9', '1080p', 30);
  assert.equal(landscape.aspectRatio, '16:9');
  assert.equal(landscape.resolution, '1080p');
  assert.equal(landscape.variantProject.timelineItems[0].panX, 0.18);

  const vertical = buildExportVariantProject(project, '9:16', '1080p', 30);
  assert.equal(vertical.aspectRatio, '9:16');
  assert.equal(vertical.resolution, 'vertical_1080p');
  assert.equal(vertical.fps, 60);
  assert.equal(vertical.variantProject.timelineItems[0].fitMode, 'fill');
  assert.equal(vertical.variantProject.timelineItems[0].panX, 0.18);
  assert.equal(vertical.variantProject.timelineItems[0].panY, -0.12);
  assert.equal(vertical.variantProject.timelineItems[0].kenBurns, 'pan_right');
});

test('restoreMissingMediaFromGoogleDrive downloads missing clips and audio from Drive folder and skips ready clips', async () => {
  const originalFetch = globalThis.fetch;
  const fetchedIds: string[] = [];
  const persistedIds: string[] = [];

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const requestUrl = typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;
    const url = new URL(requestUrl);

    if (url.pathname.endsWith('/drive/v3/files') && url.searchParams.has('q')) {
      const q = url.searchParams.get('q') || '';
      if (q.includes('kapiProjectId')) {
        return new Response(
          JSON.stringify({ files: [{ id: 'drive-folder-42', name: 'Kapi-Studio — Cloud Project' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (q.includes("'drive-folder-42' in parents")) {
        return new Response(
          JSON.stringify({
            files: [
              {
                id: 'df-clip-missing',
                name: 'clip_missing.mp4',
                mimeType: 'video/mp4',
                appProperties: { kapiStudio: 'asset', kapiAssetKey: 'clip:c_miss' }
              },
              {
                id: 'df-audio-missing',
                name: 'voiceover.wav',
                mimeType: 'audio/wav',
                appProperties: { kapiStudio: 'asset', kapiAssetKey: 'audio:au_miss' }
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
    }

    const match = url.pathname.match(/\/drive\/v3\/files\/([^/]+)$/);
    if (match && url.searchParams.get('alt') === 'media') {
      fetchedIds.push(match[1]);
      return new Response(new Blob([`binary-${match[1]}`], { type: 'application/octet-stream' }), {
        status: 200
      });
    }

    throw new Error(`Unexpected fetch in Drive recovery test: ${url.toString()}`);
  }) as typeof fetch;

  const readyClip = makeClip('c_ready', 4, 'video');
  const missingClip: MediaClip = { ...makeClip('c_miss', 6, 'video'), name: 'clip_missing.mp4', objectUrl: '' };
  const missingAudio: AudioTrackItem = {
    id: 'au_miss',
    name: 'voiceover.wav',
    trackType: 'voiceover',
    objectUrl: '',
    duration: 5,
    timelineStart: 0,
    volume: 1,
    fadeIn: 0,
    fadeOut: 0,
    muted: false
  };

  const project: ProjectState = {
    projectSchemaVersion: 4,
    id: 'cloud-recover-proj',
    name: 'Cloud Project',
    createdAt: '2026-12-18T00:00:00.000Z',
    updatedAt: '2026-12-18T00:00:00.000Z',
    settings: { ...DEFAULT_PROJECT_SETTINGS },
    mediaLibrary: [readyClip, missingClip],
    timelineItems: [],
    audioTracks: [missingAudio],
    textLayers: [],
    activeSequenceId: 'seq_1',
    sequences: [
      {
        id: 'seq_1',
        name: 'Master',
        aspectRatio: '16:9',
        targetResolution: '1080p',
        targetFps: 30,
        timelineItems: [],
        audioTracks: [missingAudio],
        textLayers: [],
        createdAt: '2026-12-18T00:00:00.000Z',
        updatedAt: '2026-12-18T00:00:00.000Z'
      }
    ]
  };

  try {
    const result = await restoreMissingMediaFromGoogleDrive(project, 'valid-token', {
      persistBlob: async (id) => {
        persistedIds.push(id);
      },
      createObjectUrl: (blob) => `blob:test/${(blob as File).name}`
    });

    assert.equal(result.driveFolderId, 'drive-folder-42');
    assert.equal(result.restoredClipCount, 1);
    assert.equal(result.restoredAudioCount, 1);
    assert.equal(result.stillMissingCount, 0);
    assert.equal(result.project.driveFolderId, 'drive-folder-42');
    assert.equal(result.project.mediaLibrary[0].objectUrl, readyClip.objectUrl);
    assert.equal(result.project.mediaLibrary[1].objectUrl, 'blob:test/clip_missing.mp4');
    assert.equal(result.project.mediaLibrary[1].driveFileId, 'df-clip-missing');
    assert.equal(result.project.audioTracks[0].objectUrl, 'blob:test/voiceover.wav');
    assert.deepEqual(fetchedIds.sort(), ['df-audio-missing', 'df-clip-missing']);
    assert.deepEqual(persistedIds.sort(), ['au_miss', 'c_miss']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('editSubtitleInTimeline clamps move, trim-start, and trim-end within timeline bounds', () => {
  const cue: TextLayer = {
    id: 'sub_1',
    text: 'Testowy napis',
    style: 'cinematic',
    timelineStart: 3,
    duration: 2,
    positionY: 0.85,
    fontSize: 22,
    color: '#ffffff',
    backgroundColor: 'rgba(0,0,0,0.75)'
  };

  // Move clamped to timeline bounds [0, 10]
  assert.deepEqual(editSubtitleInTimeline(cue, 'move', -10, 10), {
    timelineStart: 0,
    duration: 2
  });
  assert.deepEqual(editSubtitleInTimeline(cue, 'move', 12, 10), {
    timelineStart: 8,
    duration: 2
  });

  // Trim start preserves end edge (5.0) and respects minDuration (0.4)
  assert.deepEqual(editSubtitleInTimeline(cue, 'trim-start', 1, 10), {
    timelineStart: 4,
    duration: 1
  });
  assert.deepEqual(editSubtitleInTimeline(cue, 'trim-start', 5, 10), {
    timelineStart: 4.6,
    duration: 0.4
  });

  // Trim end clamps to minDuration and timeline end
  assert.deepEqual(editSubtitleInTimeline(cue, 'trim-end', -10, 10), {
    timelineStart: 3,
    duration: 0.4
  });
  assert.deepEqual(editSubtitleInTimeline(cue, 'trim-end', 20, 10), {
    timelineStart: 3,
    duration: 7
  });
});

test('detectAudioSilenceRanges identifies sustained quiet pauses with padding', () => {
  const sr = 1000;
  const totalSec = 5;
  const samples = new Float32Array(sr * totalSec);
  // Speech [0..1s], Silence [1..2.5s], Speech [2.5..4s], Silence [4..5s]
  for (let i = 0; i < sr * 1; i++) samples[i] = 0.25 * Math.sin(i * 0.2);
  for (let i = sr * 2.5; i < sr * 4; i++) samples[i] = 0.25 * Math.sin(i * 0.2);

  const silences = detectAudioSilenceRanges(samples, sr, {
    windowSec: 0.05,
    silenceThreshold: 0.02,
    minSilenceSec: 0.45,
    paddingSec: 0.08
  });

  assert.equal(silences.length, 2);
  assert.ok(silences[0].start >= 1.0 && silences[0].start <= 1.15);
  assert.ok(silences[0].end >= 2.35 && silences[0].end <= 2.5);
  assert.ok(silences[1].start >= 4.0 && silences[1].start <= 4.15);
  assert.ok(silences[1].end >= 4.9);
});

test('detectAudioBeatBpm estimates rhythmic pulse close to 120 BPM', () => {
  const sr = 1000;
  const totalSec = 12;
  const samples = new Float32Array(sr * totalSec);
  // Kick pulse every 0.5s => 120 BPM
  for (let beat = 0; beat < totalSec * 2; beat++) {
    const start = Math.floor(beat * 0.5 * sr);
    for (let k = 0; k < 60 && start + k < samples.length; k++) {
      samples[start + k] = Math.exp(-k / 15) * Math.sin(k * 0.8);
    }
  }
  const bpm = detectAudioBeatBpm(samples, sr);
  assert.ok(bpm !== null);
  assert.ok(Math.abs((bpm ?? 0) - 120) <= 6, `Expected ~120 BPM, got ${bpm}`);
});

test('cutSilenceFromVideoItem splits around pauses and resequences with zero gaps', () => {
  const baseItem = makeItem('it_1', 'v1', 0, 10);
  baseItem.titleCard = { enabled: true, text: 'Intro', duration: 1, backgroundColor: '#000' };
  baseItem.outroCard = { enabled: true, text: 'Outro', duration: 1, backgroundColor: '#000' };
  const after = makeItem('it_2', 'v2', 10, 4);

  const result = cutSilenceFromVideoItem(
    [baseItem, after],
    baseItem.id,
    [
      { start: 2, end: 3.5 },
      { start: 6, end: 7.5 }
    ],
    0.5
  );

  // Kept segments: [0..2] (2s), [3.5..6] (2.5s), [7.5..10] (2.5s) + v2 (4s)
  assert.equal(result.length, 4);
  assert.equal(result[0].timelineStart, 0);
  assert.equal(result[0].duration, 2);
  assert.ok(result[0].titleCard?.enabled);
  assert.equal(result[0].outroCard, undefined);
  assert.equal(result[1].timelineStart, 2);
  assert.equal(result[1].duration, 2.5);
  assert.equal(result[2].timelineStart, 4.5);
  assert.equal(result[2].duration, 2.5);
  assert.ok(result[2].outroCard?.enabled);
  assert.equal(result[3].clipId, 'v2');
  assert.equal(result[3].timelineStart, 7);
});

test('detectSpeechWindowsFromPcm identifies speech intervals, merges short breaths, and skips silence', () => {
  const sr = 2000;
  const samples = new Float32Array(sr * 6); // 6s: [0..1.5s silence], [1.5..2.3s speech], [2.3..2.5s breath], [2.5..3.5s speech], [3.5..6s silence]
  for (let i = sr * 1.5; i < sr * 2.3; i++) samples[i] = 0.25 * Math.sin(i * 0.3);
  for (let i = sr * 2.5; i < sr * 3.5; i++) samples[i] = 0.25 * Math.sin(i * 0.3);

  const windows = detectSpeechWindowsFromPcm(samples, sr, 10);
  assert.equal(windows.length, 1);
  assert.ok(windows[0].startSec >= 11.3 && windows[0].startSec <= 11.55);
  assert.ok(windows[0].endSec >= 13.45 && windows[0].endSec <= 13.7);
});

test('computeKaraokeWordIndex and getSubtitleStylePalette highlight words proportionally across progress', () => {
  const text = 'Cześć kochani dzisiaj montujemy';
  assert.equal(computeKaraokeWordIndex(text, 0), 0);
  assert.equal(computeKaraokeWordIndex(text, 0.99), 3);
  const minimal = getSubtitleStylePalette('minimal');
  assert.equal(minimal.backgroundColor, 'transparent');
  assert.equal(getSubtitleStylePalette('karaoke').activeWordColor, '#00E5EE');
});

test('computeNextRenderTime synchronizes export clock to WebAudio when audio exists and advances cleanly when silent', () => {
  const locked = computeNextRenderTime({
    hasMixedAudio: true,
    audioElapsedSec: 2.15,
    currentSimTime: 2.0,
    rawStepSec: 0.5,
    frameIntervalMs: 1000 / 30,
    totalDuration: 10
  });
  assert.equal(locked, 2.15);

  const silent = computeNextRenderTime({
    hasMixedAudio: false,
    audioElapsedSec: 0,
    currentSimTime: 1.0,
    rawStepSec: 4.0,
    frameIntervalMs: 1000 / 30,
    totalDuration: 10
  });
  assert.ok(silent > 1.0 && silent <= 1.25);
});

import { editOverlayInTimeline } from './timelineEngine';
import type { OverlayItem } from '../types/project';

test('editOverlayInTimeline clamps move, trim-start, and trim-end within bounds', () => {
  const overlay: OverlayItem = {
    id: 'ov_1',
    kind: 'lower_third',
    name: 'Belka',
    timelineStart: 2,
    duration: 3,
    x: 0.25,
    y: 0.84,
    widthPct: 0.36,
    opacity: 1,
    borderRadius: 10,
    animation: 'slide_left',
    titleText: 'Jan Kowalski',
    subtitleText: 'Montaż'
  };

  assert.deepEqual(editOverlayInTimeline(overlay, 'move', -5, 10), {
    timelineStart: 0,
    duration: 3
  });
  assert.deepEqual(editOverlayInTimeline(overlay, 'move', 20, 10), {
    timelineStart: 7,
    duration: 3
  });
  assert.deepEqual(editOverlayInTimeline(overlay, 'trim-start', 1.2, 10), {
    timelineStart: 3.2,
    duration: 1.8
  });
  assert.deepEqual(editOverlayInTimeline(overlay, 'trim-end', 20, 10), {
    timelineStart: 2,
    duration: 8
  });
});

test('V2 overlayItems participate in media usage sync, removal pruning, sequence cloning, sanitization, and SFX recovery exemption', () => {
  const pipClip = makeClip('pip_clip', 6, 'video');
  const v1Clip = makeClip('v1_clip', 8, 'video');
  const v2Overlay: OverlayItem = {
    id: 'ov_pip_1',
    kind: 'pip',
    name: 'Komentarz',
    clipId: pipClip.id,
    timelineStart: 1,
    duration: 4,
    x: 0.78,
    y: 0.24,
    widthPct: 0.3,
    opacity: 1,
    borderRadius: 14,
    animation: 'fade',
    volume: 0.8,
    muted: false
  };
  const sfxTrack: AudioTrackItem = {
    id: 'sfx_track_1',
    name: 'Miękki Whoosh',
    trackType: 'sfx',
    sfxId: 'sfx_whoosh_soft',
    objectUrl: '',
    duration: 0.65,
    timelineStart: 1,
    volume: 0.9,
    fadeIn: 0,
    fadeOut: 0.05,
    muted: false,
    duckingDisabled: true
  };

  const synced = syncMediaUsage([v1Clip, pipClip], [makeItem('ti_1', v1Clip.id, 0, 8)], [v2Overlay]);
  assert.equal(synced.find((c) => c.id === pipClip.id)?.usageCount, 1);
  assert.equal(synced.find((c) => c.id === pipClip.id)?.status, 'used');

  const project: ProjectState = {
    projectSchemaVersion: 4,
    id: 'v2-full-test',
    name: 'V2 & SFX',
    createdAt: '2026-12-18T00:00:00.000Z',
    updatedAt: '2026-12-18T00:00:00.000Z',
    settings: { ...DEFAULT_PROJECT_SETTINGS },
    mediaLibrary: [v1Clip, pipClip],
    timelineItems: [makeItem('ti_1', v1Clip.id, 0, 8)],
    overlayItems: [v2Overlay],
    audioTracks: [sfxTrack],
    textLayers: [],
    activeSequenceId: 'seq_master',
    sequences: [
      {
        id: 'seq_master',
        name: 'Master',
        aspectRatio: '16:9',
        targetResolution: '1080p',
        targetFps: 30,
        timelineItems: [makeItem('ti_1', v1Clip.id, 0, 8)],
        overlayItems: [v2Overlay],
        audioTracks: [sfxTrack],
        textLayers: [],
        createdAt: '2026-12-18T00:00:00.000Z',
        updatedAt: '2026-12-18T00:00:00.000Z'
      }
    ]
  };

  // Built-in SFX with empty objectUrl is never flagged as missing user media
  const missing = findMissingProjectAssets(project);
  assert.equal(missing.totalMissingCount, 0);

  // Sanitize + migrate preserves overlayItems
  const sanitized = sanitizeProjectForStorage(project);
  assert.equal(sanitized.overlayItems?.length, 1);
  const migrated = migrateProjectToLatest(sanitized);
  assert.equal(migrated?.overlayItems?.length, 1);
  assert.equal(migrated?.sequences[0].overlayItems?.length, 1);

  // Sequence clone creates independent overlay IDs
  const cloned = cloneSequenceForFormat(project.sequences[0], 'Reels 9:16', '9:16', 'seq_reels');
  assert.equal(cloned.overlayItems?.length, 1);
  assert.notEqual(cloned.overlayItems?.[0].id, v2Overlay.id);

  // Deleting pip_clip from mediaLibrary prunes V2 overlay referencing it
  const pruned = removeMediaClipsFromProject(project, [pipClip.id]);
  assert.equal(pruned.overlayItems?.length, 0);
  assert.equal(pruned.sequences[0].overlayItems?.length, 0);
});







test('solo audio selection isolates active solo tracks and ignores muted or empty solo tracks', () => {
  const tracks = [
    { id: 'music-main', solo: false, muted: false, duration: 120 },
    { id: 'voice-main', solo: true, muted: false, duration: 15 },
    { id: 'sfx-muted', solo: true, muted: true, duration: 2 },
    { id: 'empty-solo', solo: true, muted: false, duration: 0 }
  ];

  assert.deepEqual(Array.from(getSoloAudioTrackIds(tracks)), ['voice-main']);
  assert.deepEqual(
    Array.from(getSoloAudioTrackIds([
      { id: 'muted-solo', solo: true, muted: true, duration: 10 },
      { id: 'normal-music', solo: false, muted: false, duration: 10 }
    ])),
    []
  );
});
