import test from 'node:test';
import assert from 'node:assert/strict';
import { collectProjectMediaBlobs, restoreProjectMediaFromBlobStore } from './projectMediaPersistence';
import { DEFAULT_PROJECT_SETTINGS } from './timelineEngine';
import type { AudioTrackItem, MediaClip, ProjectState } from '../types/project';

function makeClip(
  id: string,
  type: 'video' | 'image' | 'audio',
  name: string,
  file?: File,
  objectUrl = ''
): MediaClip {
  return {
    id,
    name,
    type,
    mimeType: type === 'audio' ? 'audio/wav' : type === 'image' ? 'image/jpeg' : 'video/mp4',
    duration: 8,
    width: type === 'audio' ? 0 : 1920,
    height: type === 'audio' ? 0 : 1080,
    aspectRatio: '16:9',
    orientation: 'landscape',
    fps: type === 'audio' ? 0 : 30,
    size: file?.size || 1024,
    category: 'unassigned',
    status: 'used',
    usageCount: 1,
    isFavorite: false,
    tags: [],
    thumbnailUrl: '',
    objectUrl,
    hasAudio: type !== 'image',
    createdAt: '2026-12-17T00:00:00.000Z',
    isSample: id === 'demo-sample',
    file
  };
}

function makeAudioTrack(
  id: string,
  name: string,
  options: Partial<AudioTrackItem> = {}
): AudioTrackItem {
  return {
    id,
    name,
    trackType: 'voiceover',
    objectUrl: '',
    duration: 5,
    timelineStart: 0,
    volume: 1,
    fadeIn: 0,
    fadeOut: 0,
    muted: false,
    ...options
  };
}

function makeProject(
  mediaLibrary: MediaClip[],
  audioTracks: AudioTrackItem[],
  sequenceAudioTracks: AudioTrackItem[] = []
): ProjectState {
  return {
    projectSchemaVersion: 2,
    id: 'cloud-restore-test',
    name: 'Cloud restore test',
    createdAt: '2026-12-17T00:00:00.000Z',
    updatedAt: '2026-12-17T00:00:00.000Z',
    settings: { ...DEFAULT_PROJECT_SETTINGS },
    mediaLibrary,
    timelineItems: [],
    audioTracks,
    textLayers: [],
    activeSequenceId: 'sequence-master',
    sequences: [{
      id: 'sequence-master',
      name: 'Master',
      aspectRatio: '16:9',
      targetResolution: '1080p',
      targetFps: 30,
      timelineItems: [],
      audioTracks: sequenceAudioTracks,
      textLayers: [],
      createdAt: '2026-12-17T00:00:00.000Z',
      updatedAt: '2026-12-17T00:00:00.000Z'
    }]
  };
}

test('collects every source blob once, including linked library audio and standalone sequence voiceovers', async () => {
  const videoFile = new Blob(['video-source'], { type: 'video/mp4' }) as unknown as File;
  const audioFile = new Blob(['audio-source'], { type: 'audio/wav' }) as unknown as File;
  const voiceFile = new Blob(['voice-source'], { type: 'audio/webm' }) as unknown as File;
  const clips = [
    makeClip('clip-video', 'video', 'source.mp4', videoFile),
    makeClip('clip-audio', 'audio', 'music.wav', audioFile),
    makeClip('demo-sample', 'image', 'sample.jpg', undefined, '/assets/sample.jpg')
  ];
  const linkedAudio = makeAudioTrack('track-linked-audio', 'music.wav', {
    trackType: 'music',
    mediaClipId: 'clip-audio'
  });
  const sequenceVoice = makeAudioTrack('voiceover-sequence', 'voiceover.webm', {
    file: voiceFile
  });

  const project = makeProject(
    clips,
    [linkedAudio],
    [linkedAudio, sequenceVoice]
  );
  const writes = await collectProjectMediaBlobs(project);

  assert.deepEqual(
    writes.map((entry) => entry.id).sort(),
    ['clip-audio', 'clip-video', 'voiceover-sequence']
  );
  assert.equal(await writes.find((entry) => entry.id === 'clip-video')?.blob.text(), 'video-source');
  assert.equal(await writes.find((entry) => entry.id === 'clip-audio')?.blob.text(), 'audio-source');
  assert.equal(await writes.find((entry) => entry.id === 'voiceover-sequence')?.blob.text(), 'voice-source');
});

test('reads an active object URL when a File handle is not available', async () => {
  const project = makeProject(
    [makeClip('clip-blob', 'video', 'blob-video.mp4', undefined, 'blob:source-video')],
    []
  );

  const writes = await collectProjectMediaBlobs(project, async (url) => {
    assert.equal(url, 'blob:source-video');
    return new Blob(['recovered-video'], { type: 'video/mp4' });
  });

  assert.equal(writes.length, 1);
  assert.equal(writes[0].id, 'clip-blob');
  assert.equal(await writes[0].blob.text(), 'recovered-video');
});

test('rejects a project with an external media entry that has no source file', async () => {
  const project = makeProject(
    [makeClip('clip-missing', 'video', 'missing-source.mp4')],
    []
  );

  await assert.rejects(
    collectProjectMediaBlobs(project),
    /missing-source\.mp4/
  );
});


test('restoreProjectMediaFromBlobStore rehydrates local media, linked audio, sequence audio and generated SFX', async () => {
  const videoBlob = new Blob(['video-binary'], { type: 'video/mp4' });
  const audioBlob = new Blob(['music-binary'], { type: 'audio/wav' });
  const voiceBlob = new Blob(['voice-binary'], { type: 'audio/webm' });
  const project = makeProject(
    [
      makeClip('clip-video', 'video', 'source.mp4'),
      makeClip('clip-audio', 'audio', 'music.wav'),
      makeClip('demo-sample', 'image', 'sample.jpg', undefined, '/assets/sample.jpg')
    ],
    [
      makeAudioTrack('track-linked', 'music.wav', {
        trackType: 'music',
        mediaClipId: 'clip-audio'
      }),
      makeAudioTrack('track-standalone', 'voiceover.webm')
    ],
    [
      makeAudioTrack('track-sequence', 'sequence-voice.webm'),
      makeAudioTrack('track-sfx', 'Whoosh', { trackType: 'sfx', sfxId: 'sfx_whoosh_soft' })
    ]
  );
  const blobs = new Map<string, Blob>([
    ['clip-video', videoBlob],
    ['clip-audio', audioBlob],
    ['track-standalone', voiceBlob],
    ['track-sequence', new Blob(['sequence-voice'], { type: 'audio/webm' })]
  ]);
  const loadedIds: string[] = [];

  const restored = await restoreProjectMediaFromBlobStore(project, {
    loadBlob: async (id) => {
      loadedIds.push(id);
      return blobs.get(id) || null;
    },
    createObjectUrl: (file) => `blob:restored/${file.name}`,
    isObjectUrlAlive: (url) => Boolean(url?.startsWith('blob:restored/')),
    getSfxObjectUrl: (id) => `blob:sfx/${id}`,
    createFile: (blob, name, type) => ({
      name,
      size: blob.size,
      type
    } as File)
  });

  assert.equal(restored.mediaLibrary.find((clip) => clip.id === 'clip-video')?.objectUrl, 'blob:restored/source.mp4');
  assert.equal(restored.mediaLibrary.find((clip) => clip.id === 'clip-audio')?.objectUrl, 'blob:restored/music.wav');
  assert.equal(restored.audioTracks.find((track) => track.id === 'track-linked')?.objectUrl, 'blob:restored/music.wav');
  assert.equal(restored.audioTracks.find((track) => track.id === 'track-standalone')?.objectUrl, 'blob:restored/voiceover.webm');
  assert.equal(restored.sequences[0].audioTracks.find((track) => track.id === 'track-sequence')?.objectUrl, 'blob:restored/sequence-voice.webm');
  assert.equal(restored.sequences[0].audioTracks.find((track) => track.id === 'track-sfx')?.objectUrl, 'blob:sfx/sfx_whoosh_soft');
  assert.equal(restored.mediaLibrary.find((clip) => clip.id === 'demo-sample')?.objectUrl, '/assets/sample.jpg');
  assert.equal(loadedIds.includes('demo-sample'), false);
});

test('restoreProjectMediaFromBlobStore leaves genuinely missing files for recovery UI', async () => {
  const project = makeProject([makeClip('missing-video', 'video', 'missing.mp4')], []);
  const restored = await restoreProjectMediaFromBlobStore(project, {
    loadBlob: async () => null,
    createObjectUrl: () => 'blob:should-not-exist',
    isObjectUrlAlive: () => false,
    getSfxObjectUrl: (id) => `blob:sfx/${id}`,
    createFile: () => ({ name: 'unused', size: 0, type: 'video/mp4' } as File)
  });

  assert.equal(restored.mediaLibrary[0].objectUrl, '');
});
