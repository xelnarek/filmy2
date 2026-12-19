import test from 'node:test';
import assert from 'node:assert/strict';
import type { MediaClip } from '../types/project.ts';
import {
  MAX_LOCAL_SMART_MONTAGE_CLIPS,
  arrangeNarrativeSequence,
  buildPrimaryReasonTag,
  createSeededRng,
  getSafeEdgeTrimSec,
  pickCardTemplateForPacing,
  pickKeyMomentSfxAccents,
  pickNextBestNonOverlappingWindow,
  scoreClipCandidateWindows
} from './smartMontageScoring.ts';

function makeClip(overrides: Partial<MediaClip> = {}): MediaClip {
  const width = overrides.width ?? 1080;
  const height = overrides.height ?? 1920;
  const portrait = height > width;
  return {
    id: overrides.id ?? 'clip_1',
    name: overrides.name ?? 'clip_1.mp4',
    type: overrides.type ?? 'video',
    width,
    height,
    aspectRatio: overrides.aspectRatio ?? (portrait ? '9:16' : '16:9'),
    orientation: overrides.orientation ?? (portrait ? 'portrait' : 'landscape'),
    fps: overrides.fps ?? 30,
    size: overrides.size ?? 1_000_000,
    duration: overrides.duration ?? 20,
    category: overrides.category ?? 'unassigned',
    status: overrides.status ?? 'unused',
    usageCount: overrides.usageCount ?? 0,
    isFavorite: overrides.isFavorite ?? false,
    tags: overrides.tags ?? [],
    hasAudio: overrides.hasAudio ?? true,
    objectUrl: overrides.objectUrl ?? 'blob:clip_1',
    thumbnailUrl: overrides.thumbnailUrl ?? '',
    createdAt: overrides.createdAt ?? '2026-12-18T12:00:00.000Z'
  };
}

test('MAX_LOCAL_SMART_MONTAGE_CLIPS is 12', () => {
  assert.equal(MAX_LOCAL_SMART_MONTAGE_CLIPS, 12);
});

test('getSafeEdgeTrimSec skips shaky start/stop edges only when video clip is long enough', () => {
  assert.equal(getSafeEdgeTrimSec(12, 'video'), 0.45);
  assert.equal(getSafeEdgeTrimSec(4, 'video'), 0.32);
  assert.equal(getSafeEdgeTrimSec(1.5, 'video'), 0);
  assert.equal(getSafeEdgeTrimSec(12, 'image'), 0);
});

test('scoreClipCandidateWindows prefers sharp/well-exposed windows and avoids silence', () => {
  const clip = makeClip({ id: 'c_speech', duration: 16, hasAudio: true });
  const windows = scoreClipCandidateWindows({
    clip,
    targetDurationSec: 3,
    targetAspectRatio: '9:16',
    windowSamples: [
      { timeSec: 1.5, exposure: 0.3, contrast: 0.25, sharpness: 0.2, score: 0.25 },
      { timeSec: 6.5, exposure: 0.92, contrast: 0.85, sharpness: 0.95, score: 0.9 },
      { timeSec: 11.5, exposure: 0.88, contrast: 0.82, sharpness: 0.9, score: 0.88 }
    ],
    // Only ~5.0–8.5s contains speech; 11.5s is silent
    speechSegments: [{ start: 5.0, end: 8.5 }],
    trimSilence: true
  });

  assert.ok(windows.length >= 2);
  const top = windows[0];
  assert.ok(top.startSec >= 4.0 && top.startSec <= 7.5, `Expected speech window near 4.0-7.5s, got ${top.startSec}`);
  assert.ok(top.tags.includes('Bez ciszy') || top.tags.includes('Ostry kadr'));
});

test('scoreClipCandidateWindows boosts favorites and matching aspect ratio', () => {
  const favVertical = makeClip({ id: 'fav', width: 1080, height: 1920, isFavorite: true });
  const nonFavLandscape = makeClip({ id: 'land', width: 1920, height: 1080, isFavorite: false });

  const favWin = scoreClipCandidateWindows({
    clip: favVertical,
    targetDurationSec: 3,
    targetAspectRatio: '9:16'
  })[0];
  const landWin = scoreClipCandidateWindows({
    clip: nonFavLandscape,
    targetDurationSec: 3,
    targetAspectRatio: '9:16'
  })[0];

  assert.ok(favWin.score > landWin.score);
  assert.ok(favWin.tags.includes('Ulubione'));
});

test('pickNextBestNonOverlappingWindow returns non-overlapping runner-up window', () => {
  const clip = makeClip({ duration: 18 });
  const windows = scoreClipCandidateWindows({
    clip,
    targetDurationSec: 3,
    targetAspectRatio: '9:16'
  });
  const first = windows[0];
  const second = pickNextBestNonOverlappingWindow(
    windows,
    [{ start: first.startSec, end: first.endSec }],
    first.startSec,
    clip.duration,
    3
  );
  assert.ok(second, 'Expected a non-overlapping second window');
  const overlaps = Math.min(first.endSec, second.endSec) > Math.max(first.startSec, second.startSec) + 0.05;
  assert.equal(overlaps, false);
});

test('arrangeNarrativeSequence puts strongest/favorite clip as Hook and second strongest as Finale', () => {
  const c1 = makeClip({ id: 'c1', duration: 12, isFavorite: false });
  const c2 = makeClip({ id: 'c2', duration: 12, isFavorite: true });
  const c3 = makeClip({ id: 'c3', duration: 12, isFavorite: false });
  const c4 = makeClip({ id: 'c4', duration: 12, isFavorite: false });

  const ordered = arrangeNarrativeSequence(
    [c1, c2, c3, c4],
    { c1: 0.4, c2: 0.95, c3: 0.78, c4: 0.55 },
    { boostFavorites: true, seed: 1 }
  );

  assert.equal(ordered[0].id, 'c2', 'Hook should be the strongest/favorite clip');
  assert.equal(ordered[ordered.length - 1].id, 'c3', 'Finale should be the second strongest clip');
  for (let i = 1; i < ordered.length; i++) {
    assert.notEqual(ordered[i].id, ordered[i - 1].id, `Adjacent duplicate at index ${i}`);
  }
});

test('createSeededRng is deterministic for the same seed and differs across seeds', () => {
  const r1a = createSeededRng(7);
  const r1b = createSeededRng(7);
  const r2 = createSeededRng(8);
  assert.equal(r1a(), r1b());
  assert.notEqual(r1a(), r2());
});

test('pickKeyMomentSfxAccents emits at most 3 restrained key moments (Hook, climax, finale)', () => {
  const short = pickKeyMomentSfxAccents([0, 2.5], 5.5, 'balanced');
  assert.ok(short.length <= 3);
  assert.deepEqual(
    short.map((a) => a.role),
    ['hook', 'finale']
  );

  const long = pickKeyMomentSfxAccents([0, 3, 6, 9, 12, 15], 18, 'dynamic');
  assert.equal(long.length, 3);
  assert.deepEqual(
    long.map((a) => a.role),
    ['hook', 'climax', 'finale']
  );
});

test('pickCardTemplateForPacing and buildPrimaryReasonTag return valid values', () => {
  assert.ok(pickCardTemplateForPacing('dynamic', '9:16'));
  assert.ok(pickCardTemplateForPacing('calm', '16:9'));
  assert.equal(buildPrimaryReasonTag(['Ulubione'], 0, 4), 'Hook');
  assert.equal(buildPrimaryReasonTag([], 3, 4), 'Finał');
  assert.equal(buildPrimaryReasonTag(['Ulubione'], 1, 4), 'Ulubione');
  assert.equal(buildPrimaryReasonTag(['Pod beat'], 1, 4), 'Pod beat');
  assert.equal(buildPrimaryReasonTag(['Gemini'], 1, 4), 'Gemini');
});
