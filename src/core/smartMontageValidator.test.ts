import test from 'node:test';
import assert from 'node:assert/strict';
import type { MediaClip } from '../types/project.ts';
import {
  describeGeminiFallbackErrorPl,
  validateGeminiSmartMontageResponse
} from './smartMontageValidator.ts';
import type { SmartMontagePlan } from './smartMontage.ts';

function makeClip(id: string, duration = 10): MediaClip {
  return {
    id,
    name: `${id}.mp4`,
    type: 'video',
    width: 1080,
    height: 1920,
    aspectRatio: '9:16',
    orientation: 'portrait',
    fps: 30,
    size: 500_000,
    duration,
    category: 'unassigned',
    status: 'unused',
    usageCount: 0,
    isFavorite: false,
    tags: [],
    hasAudio: true,
    objectUrl: `blob:${id}`,
    thumbnailUrl: '',
    createdAt: '2026-12-18T12:00:00.000Z'
  };
}

function makePlan(clips: SmartMontagePlan['clips']): SmartMontagePlan {
  return {
    summary: 'Plan testowy',
    aspectRatio: '9:16',
    fitMode: 'fill',
    colorPreset: 'none',
    letterbox: 'none',
    subtitleStyle: 'cinematic',
    introCard: { enabled: false, text: '', subtitle: '', duration: 2, animation: 'fade_in' },
    outroCard: { enabled: false, text: '', subtitle: '', duration: 2, animation: 'fade_in' },
    clips
  };
}

test('validateGeminiSmartMontageResponse accepts valid plan and tags Gemini', () => {
  const clips = [makeClip('a', 12), makeClip('b', 8)];
  const raw = makePlan([
    { clipId: 'a', sourceStart: 1, sourceEnd: 4, speed: 1, transitionIn: 'cut', transitionDuration: 0.4, kenBurns: 'none', reason: 'Start' },
    { clipId: 'b', sourceStart: 0.5, sourceEnd: 4.5, speed: 1, transitionIn: 'fade', transitionDuration: 0.4, kenBurns: 'none', reason: 'Koniec' }
  ]);
  const res = validateGeminiSmartMontageResponse(raw, clips, '9:16', { targetDurationSec: 7 });
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.plan.clips.length, 2);
    assert.equal(res.plan.clips[0].reasonTag, 'Gemini');
    assert.equal(res.warnings.length, 0);
  }
});

test('validateGeminiSmartMontageResponse rejects invalid JSON string', () => {
  const res = validateGeminiSmartMontageResponse('{bad json', [makeClip('a')], '9:16');
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.code, 'invalid_json');
    assert.match(res.error, /JSON/i);
  }
});

test('validateGeminiSmartMontageResponse rejects empty plan', () => {
  const res = validateGeminiSmartMontageResponse(makePlan([]), [makeClip('a')], '9:16');
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.code, 'empty_plan');
  }
});

test('validateGeminiSmartMontageResponse rejects plan where all clip IDs are unknown', () => {
  const res = validateGeminiSmartMontageResponse(
    makePlan([
      { clipId: 'ghost_1', sourceStart: 0, sourceEnd: 3, speed: 1, transitionIn: 'cut', transitionDuration: 0.4, kenBurns: 'none' }
    ]),
    [makeClip('real_1')],
    '9:16'
  );
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.code, 'unknown_clips');
  }
});

test('validateGeminiSmartMontageResponse drops unknown IDs with warning and clamps out-of-range cuts', () => {
  const res = validateGeminiSmartMontageResponse(
    makePlan([
      { clipId: 'ghost', sourceStart: 0, sourceEnd: 3, speed: 1, transitionIn: 'cut', transitionDuration: 0.4, kenBurns: 'none' },
      { clipId: 'real', sourceStart: -2, sourceEnd: 99, speed: 1, transitionIn: 'fade', transitionDuration: 0.4, kenBurns: 'none' }
    ]),
    [makeClip('real', 6)],
    '9:16',
    { targetDurationSec: 30 }
  );
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.plan.clips.length, 1);
    assert.equal(res.plan.clips[0].sourceStart, 0);
    assert.ok(res.plan.clips[0].sourceEnd <= 6);
    assert.equal(res.plan.clips[0].transitionIn, 'cut');
    assert.ok(res.warnings.some((w) => /Pominięto 1/i.test(w)));
    assert.ok(res.warnings.some((w) => /odbiega od celu/i.test(w)));
  }
});

test('describeGeminiFallbackErrorPl maps rate limit, missing backend, and generic errors to Polish', () => {
  assert.equal(describeGeminiFallbackErrorPl(429, 'quota exceeded').code, 'rate_limit');
  assert.equal(describeGeminiFallbackErrorPl(404, 'Not Found').code, 'no_backend');
  assert.equal(describeGeminiFallbackErrorPl(500, 'Network down').code, 'api_error');
});


test('describeGeminiFallbackErrorPl explains that cloud montage requires a verified Google sign-in', () => {
  const res = describeGeminiFallbackErrorPl(401, 'Zaloguj się przez konto Google w aplikacji.');
  assert.equal(res.code, 'api_error');
  assert.match(res.message, /zaloguj się/i);
});
