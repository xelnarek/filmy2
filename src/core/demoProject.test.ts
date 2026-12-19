import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PROJECT_TEMPLATES,
  createEmptyProject,
  isLegacyStarterDraft,
  resolveBundledSampleMediaUrl,
  resolveBundledSampleThumbnailUrl
} from './demoProject';

test('creates a clean universal empty starter project with no preloaded media', () => {
  const project = createEmptyProject();
  assert.equal(project.name, 'Nowy projekt');
  assert.equal(project.mediaLibrary.length, 0);
  assert.equal(project.timelineItems.length, 0);
  assert.equal(project.textLayers.length, 0);
  assert.equal(project.audioTracks.length, 0);
  assert.equal(project.sequences.length, 1);
  assert.equal(resolveBundledSampleMediaUrl('demo_clip_1'), null);
  assert.equal(resolveBundledSampleThumbnailUrl('wedding_clip_cake'), null);
});

test('ships only universal format presets with no event-specific copy', () => {
  assert.equal(PROJECT_TEMPLATES.length, 4);
  for (const tpl of PROJECT_TEMPLATES) {
    assert.doesNotMatch(tpl.title, /wesele|ślub|alpy|pamiątka/i);
    assert.doesNotMatch(tpl.subtitle, /wesele|ślub|alpy|gościom|rodzinnego/i);
    assert.equal(tpl.introTitle, '');
    assert.equal(tpl.outroTitle, '');
  }
});

test('detects both legacy Alpine and Wedding starter drafts for cleanup', () => {
  const empty = createEmptyProject();
  assert.equal(isLegacyStarterDraft(empty), false);

  const dummyClip = {
    id: 'demo_clip_1',
    name: 'old.jpg',
    type: 'image' as const,
    duration: 4,
    width: 1920,
    height: 1080,
    aspectRatio: '16:9' as const,
    orientation: 'landscape' as const,
    fps: 30,
    size: 1000,
    category: 'main' as const,
    status: 'used' as const,
    usageCount: 1,
    isFavorite: false,
    tags: [],
    thumbnailUrl: '',
    objectUrl: '',
    hasAudio: false,
    createdAt: new Date().toISOString()
  };

  assert.equal(
    isLegacyStarterDraft({ ...empty, name: 'Podróż przez Alpy', mediaLibrary: [dummyClip] }),
    true
  );
  assert.equal(
    isLegacyStarterDraft({
      ...empty,
      name: 'Wesele Piotra i Joanny',
      mediaLibrary: [{ ...dummyClip, id: 'wedding_clip_cake' }]
    }),
    true
  );
  assert.equal(
    isLegacyStarterDraft({
      ...empty,
      name: 'Wesele Piotra i Joanny',
      mediaLibrary: [{ ...dummyClip, id: 'user_clip_1' }]
    }),
    false
  );
});
