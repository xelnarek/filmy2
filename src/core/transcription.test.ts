import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeSegments, splitPlainTranscriptIntoSegments } from './transcription.ts';

test('sorts segments, cleans text, and joins near-contiguous speech', () => {
  const result = normalizeSegments(
    [
      { startSec: 1.04, endSec: 2, text: '  drugie   zdanie ' },
      { startSec: 0, endSec: 1, text: 'Pierwsze' }
    ],
    10
  );

  assert.deepEqual(result, [{ startSec: 0, endSec: 2, text: 'Pierwsze drugie zdanie' }]);
});

test('drops malformed segments and clamps valid timestamps to media duration', () => {
  const result = normalizeSegments(
    [
      { startSec: 9.9, endSec: 12, text: 'Koniec' },
      { startSec: Number.NaN, endSec: 2, text: 'Nieprawidłowe' },
      { startSec: 1, endSec: 2, text: '' },
      null
    ],
    10
  );

  assert.deepEqual(result, [{ startSec: 9.9, endSec: 10, text: 'Koniec' }]);
});

test('keeps separate captions separate and rejects invalid duration bounds', () => {
  const result = normalizeSegments(
    [
      { startSec: 0, endSec: 1, text: 'Pierwszy napis' },
      { startSec: 1.2, endSec: 2, text: 'Drugi napis' }
    ],
    3
  );

  assert.equal(result.length, 2);
  assert.deepEqual(normalizeSegments([{ startSec: 0, endSec: 1, text: 'Test' }], 0), []);
});

test('splitLongSegment breaks long Polish monologue into readable timed chunks with diacritics intact', () => {
  const result = normalizeSegments(
    [
      {
        startSec: 1.0,
        endSec: 13.0,
        text: 'Żółć i gęś płynęły przez źródło w Łodzi, a później słychać było dźwięk wiatru na pięknej polanie oraz ćwierkanie ptaków o świcie.'
      }
    ],
    15
  );

  assert.ok(result.length >= 3, `Expected at least 3 chunks, got ${result.length}`);
  assert.equal(result[0].startSec, 1.0);
  assert.equal(result[result.length - 1].endSec, 13.0);
  for (let i = 1; i < result.length; i++) {
    assert.ok(result[i].startSec >= result[i - 1].endSec - 0.05);
  }
  const rejoined = result.map((s) => s.text).join(' ');
  assert.match(rejoined, /Żółć/);
  assert.match(rejoined, /ćwierkanie/);
});

test('splitPlainTranscriptIntoSegments anchors captions to acoustic speechWindows and skips silent intros', () => {
  const result = splitPlainTranscriptIntoSegments(
    'Witamy w materiale z gór! Dzisiaj pokażemy piękny szlak.',
    20,
    [
      { startSec: 5.0, endSec: 9.0 },
      { startSec: 12.0, endSec: 16.0 }
    ]
  );

  assert.equal(result.length, 2);
  assert.ok(result[0].startSec >= 5.0, `Expected first subtitle after silent intro, got ${result[0].startSec}`);
  assert.ok(result[1].endSec <= 16.1, `Expected last subtitle before outro silence, got ${result[1].endSec}`);
});
