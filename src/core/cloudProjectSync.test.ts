import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CLOUD_PROJECT_SYNC_LIMITS,
  findStaleCloudDocumentIds,
  getCloudProjectSyncLimitIssues,
  isOwnedCloudProjectMetadata,
  stripUndefinedDeepForFirestore
} from './cloudProjectSync';
import type { ProjectState } from '../types/project';

function makeProject(
  overrides: Partial<Pick<ProjectState, 'sequences' | 'mediaLibrary'>> = {}
): ProjectState {
  return {
    projectSchemaVersion: 4,
    id: 'cloud-project',
    name: 'Cloud project',
    createdAt: '2026-12-19T00:00:00.000Z',
    updatedAt: '2026-12-19T00:00:00.000Z',
    settings: {} as unknown as ProjectState['settings'],
    mediaLibrary: [],
    timelineItems: [],
    audioTracks: [],
    textLayers: [],
    activeSequenceId: 'sequence-1',
    sequences: [{
      id: 'sequence-1',
      name: 'Główna',
      aspectRatio: '16:9',
      targetResolution: '1080p',
      targetFps: 30,
      timelineItems: [],
      overlayItems: [],
      audioTracks: [],
      textLayers: [],
      createdAt: '2026-12-19T00:00:00.000Z',
      updatedAt: '2026-12-19T00:00:00.000Z'
    }],
    ...overrides
  };
}

test('cloud sync accepts a project within all supported Firestore bounds', () => {
  assert.deepEqual(getCloudProjectSyncLimitIssues(makeProject()), []);
});

test('cloud sync reports every exceeded limit instead of silently truncating data', () => {
  const sequence = {
    id: 'sequence-too-large',
    name: 'Duża sekwencja',
    aspectRatio: '16:9' as const,
    targetResolution: '1080p' as const,
    targetFps: 30 as const,
    timelineItems: Array.from({ length: CLOUD_PROJECT_SYNC_LIMITS.timelineItemsPerSequence + 1 }, () => ({})),
    overlayItems: Array.from({ length: CLOUD_PROJECT_SYNC_LIMITS.overlaysPerSequence + 1 }, () => ({})),
    audioTracks: Array.from({ length: CLOUD_PROJECT_SYNC_LIMITS.audioTracksPerSequence + 1 }, () => ({})),
    textLayers: Array.from({ length: CLOUD_PROJECT_SYNC_LIMITS.subtitlesPerSequence + 1 }, () => ({})),
    createdAt: '2026-12-19T00:00:00.000Z',
    updatedAt: '2026-12-19T00:00:00.000Z'
  };
  const validSequence = {
    ...sequence,
    timelineItems: [],
    overlayItems: [],
    audioTracks: [],
    textLayers: []
  };
  const project = makeProject({
    sequences: [
      sequence,
      ...Array.from(
        { length: CLOUD_PROJECT_SYNC_LIMITS.sequences },
        (_, index) => ({ ...validSequence, id: `sequence-${index}` })
      )
    ] as unknown as ProjectState['sequences'],
    mediaLibrary: Array.from(
      { length: CLOUD_PROJECT_SYNC_LIMITS.mediaItems + 1 },
      (_, index) => ({ id: `clip-${index}` })
    ) as unknown as ProjectState['mediaLibrary']
  });

  const issues = getCloudProjectSyncLimitIssues(project);
  assert.equal(issues.length, 6);
  assert.ok(issues.some((issue) => issue.includes('sekwencji:')));
  assert.ok(issues.some((issue) => issue.includes('materiałów:')));
  assert.ok(issues.some((issue) => issue.includes('klipów na osi')));
  assert.ok(issues.some((issue) => issue.includes('nakładek')));
  assert.ok(issues.some((issue) => issue.includes('ścieżek audio')));
  assert.ok(issues.some((issue) => issue.includes('napisów')));
});

test('stale cloud document planner preserves current IDs and removes duplicates from delete list', () => {
  assert.deepEqual(
    findStaleCloudDocumentIds(
      ['seq-a', 'seq-b', 'seq-b', 'seq-c', 'media-a'],
      ['seq-a', 'seq-c']
    ),
    ['seq-b', 'media-a']
  );
});


test('cloud sync refuses to drop word-level subtitle timing metadata', () => {
  const project = makeProject();
  project.sequences[0].textLayers = [{
    id: 'karaoke',
    text: 'Długi napis karaoke',
    style: 'karaoke',
    timelineStart: 0,
    duration: 5,
    positionY: 0.85,
    fontSize: 22,
    color: '#ffffff',
    backgroundColor: 'transparent',
    words: Array.from(
      { length: CLOUD_PROJECT_SYNC_LIMITS.wordsPerSubtitle + 1 },
      (_, index) => ({ text: `słowo-${index}`, startSec: index * 0.02, endSec: index * 0.02 + 0.02 })
    )
  }];

  const issues = getCloudProjectSyncLimitIssues(project);
  assert.equal(issues.length, 1);
  assert.match(issues[0], /znaczniki słów/);
});


test('legacy cloud metadata without ownerId is considered owned only inside the user-scoped project path', () => {
  assert.equal(isOwnedCloudProjectMetadata('user-123', 'user-123'), true);
  assert.equal(isOwnedCloudProjectMetadata(undefined, 'user-123'), true);
  assert.equal(isOwnedCloudProjectMetadata(null, 'user-123'), true);
  assert.equal(isOwnedCloudProjectMetadata('', 'user-123'), true);
  assert.equal(isOwnedCloudProjectMetadata('another-user', 'user-123'), false);
});

test('stripUndefinedDeepForFirestore removes nested undefined values while preserving class sentinels', () => {
  class FakeSentinel {
    readonly _methodName = 'serverTimestamp';
  }
  const sentinel = new FakeSentinel();
  const input = {
    name: 'Master',
    optional: undefined,
    updatedAt: sentinel,
    timelineItems: [
      {
        id: 'ti_1',
        titleCard: {
          enabled: true,
          text: 'Intro',
          subtitle: undefined,
          accentColor: '#00C2CB'
        },
        colorAdjustments: {
          brightness: 105,
          contrast: undefined
        }
      },
      undefined
    ]
  };

  const cleaned = stripUndefinedDeepForFirestore(input) as Record<string, unknown>;
  assert.equal('optional' in cleaned, false);
  assert.equal(cleaned.updatedAt, sentinel);
  const items = cleaned.timelineItems as Array<Record<string, unknown>>;
  assert.equal(items.length, 1);
  const card = items[0].titleCard as Record<string, unknown>;
  assert.equal('subtitle' in card, false);
  assert.equal(card.text, 'Intro');
  const adj = items[0].colorAdjustments as Record<string, unknown>;
  assert.equal('contrast' in adj, false);
  assert.equal(adj.brightness, 105);
});
