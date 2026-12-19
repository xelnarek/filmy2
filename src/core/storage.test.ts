import test from 'node:test';
import assert from 'node:assert/strict';
import { collectReferencedMediaBlobIds, getBrowserStorageInfo, requestPersistentStorage, studioStorage } from './storage';
import { DEFAULT_PROJECT_SETTINGS } from './timelineEngine';
import type { ProjectState } from '../types/project';

function makeProject(withMedia = false): ProjectState {
  return {
    projectSchemaVersion: 2,
    id: 'main-project',
    name: 'Test project',
    createdAt: '2026-12-17T00:00:00.000Z',
    updatedAt: '2026-12-17T00:00:00.000Z',
    settings: { ...DEFAULT_PROJECT_SETTINGS },
    mediaLibrary: withMedia
      ? [{
          id: 'local-video-1',
          name: 'source.mp4',
          type: 'video',
          mimeType: 'video/mp4',
          duration: 10,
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
          objectUrl: '',
          hasAudio: true,
          createdAt: '2026-12-17T00:00:00.000Z'
        }]
      : [],
    timelineItems: [],
    audioTracks: [],
    textLayers: [],
    sequences: [],
    activeSequenceId: 'sequence-1'
  };
}

async function withStorageMocks(
  callback: (stored: Map<string, string>, setCalls: number) => Promise<void>,
  failLocalStorage = false
): Promise<void> {
  const oldIndexedDB = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  const oldLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const stored = new Map<string, string>();
  let setCalls = 0;

  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    value: undefined
  });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => {
        setCalls += 1;
        if (failLocalStorage) throw new Error('QuotaExceededError');
        stored.set(key, value);
      },
      removeItem: (key: string) => stored.delete(key)
    }
  });

  try {
    await callback(stored, setCalls);
  } finally {
    if (oldIndexedDB) Object.defineProperty(globalThis, 'indexedDB', oldIndexedDB);
    else Reflect.deleteProperty(globalThis, 'indexedDB');

    if (oldLocalStorage) Object.defineProperty(globalThis, 'localStorage', oldLocalStorage);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
}

test('project draft uses localStorage fallback only when no external media must be retained', async () => {
  await withStorageMocks(async (stored) => {
    const project = makeProject();
    await studioStorage.saveProjectDraft(project);

    assert.equal(stored.size, 1);
    const restored = await studioStorage.loadProjectDraft();
    assert.equal(restored?.id, 'main-project');
    assert.equal(restored?.name, 'Test project');
  });
});

test('project draft refuses an incomplete fallback when source media exists', async () => {
  await withStorageMocks(async (stored) => {
    await assert.rejects(
      studioStorage.saveProjectDraft(makeProject(true)),
      /IndexedDB jest niedostępne/
    );
    assert.equal(stored.size, 0);
  });
});

test('media blob persistence fails explicitly when IndexedDB is unavailable', async () => {
  await withStorageMocks(async () => {
    await assert.rejects(
      studioStorage.saveMediaBlob('source-video', new Blob(['video'])),
      /nie udostępnia IndexedDB/
    );
  });
});

test('atomic project-and-media restore refuses a partial fallback without IndexedDB', async () => {
  await withStorageMocks(async (stored) => {
    await assert.rejects(
      studioStorage.saveProjectWithMedia(makeProject(true), [
        { id: 'local-video-1', blob: new Blob(['video-source']) }
      ]),
      /IndexedDB jest niedostępne/
    );
    assert.equal(stored.size, 0);
  });
});

test('project draft reports quota errors instead of claiming a successful save', async () => {
  await withStorageMocks(async () => {
    await assert.rejects(
      studioStorage.saveProjectDraft(makeProject()),
      /Przeglądarka odrzuciła zapis pamięci lokalnej/
    );
  }, true);
});


test('persistent storage denial is cached for auto-saves and can be retried manually', async () => {
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  let persistCalls = 0;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      storage: {
        persist: async () => {
          persistCalls += 1;
          return persistCalls > 1;
        },
        persisted: async () => persistCalls > 1,
        estimate: async () => ({ usage: 25, quota: 100 })
      }
    }
  });

  try {
    assert.equal(await requestPersistentStorage(), false);
    assert.equal(await requestPersistentStorage(), false);
    assert.equal(persistCalls, 1);

    assert.equal(await requestPersistentStorage(true), true);
    assert.equal(persistCalls, 2);

    const info = await getBrowserStorageInfo();
    assert.equal(info.supported, true);
    assert.equal(info.persistent, true);
    assert.equal(info.usageBytes, 25);
    assert.equal(info.quotaBytes, 100);
  } finally {
    if (previousNavigator) {
      Object.defineProperty(globalThis, 'navigator', previousNavigator);
    } else {
      Reflect.deleteProperty(globalThis, 'navigator');
    }
  }
});


test('shared local project manifests protect media blobs from premature deletion', () => {
  const active = makeProject(true);
  active.mediaLibrary[0].id = 'shared-source-clip';
  active.audioTracks = [{
    id: 'track-standalone-audio',
    name: 'voiceover.wav',
    trackType: 'voiceover',
    objectUrl: '',
    duration: 5,
    timelineStart: 0,
    volume: 1,
    fadeIn: 0,
    fadeOut: 0,
    muted: false
  }];
  active.sequences = [{
    id: 'sequence-copy',
    name: 'Copy',
    aspectRatio: '16:9',
    targetResolution: '1080p',
    targetFps: 30,
    timelineItems: [],
    audioTracks: [{
      id: 'sequence-audio-track',
      name: 'voiceover.wav',
      trackType: 'voiceover',
      objectUrl: '',
      duration: 5,
      timelineStart: 0,
      volume: 1,
      fadeIn: 0,
      fadeOut: 0,
      muted: false
    }],
    textLayers: [],
    createdAt: active.createdAt,
    updatedAt: active.updatedAt
  }];

  const savedCopy = {
    ...active,
    id: 'saved-project-copy',
    mediaLibrary: [{ ...active.mediaLibrary[0] }]
  };
  const registry = [
    { id: 'saved-project-copy', name: 'Saved copy', updatedAt: active.updatedAt }
  ];
  const builtinSfxProject = {
    ...active,
    id: 'sfx-only',
    mediaLibrary: [],
    audioTracks: [{
      id: 'generated-sfx',
      name: 'Whoosh',
      trackType: 'sfx',
      sfxId: 'sfx_whoosh_soft',
      objectUrl: '',
      duration: 1,
      timelineStart: 0,
      volume: 1,
      fadeIn: 0,
      fadeOut: 0,
      muted: false
    }]
  };

  const references = collectReferencedMediaBlobIds([
    active,
    savedCopy,
    registry,
    builtinSfxProject,
    { id: 'not-a-project', name: 'registry row' }
  ]);

  assert.equal(references.has('shared-source-clip'), true);
  assert.equal(references.has('track-standalone-audio'), true);
  assert.equal(references.has('sequence-audio-track'), true);
  assert.equal(references.has('generated-sfx'), false);
  assert.equal(references.has('local-video-1'), false);
});
