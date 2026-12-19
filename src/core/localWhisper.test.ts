import assert from 'node:assert/strict';
import test from 'node:test';
import type { TextLayer } from '../types/project';
import {
  filterPhantomWhisperWindowWords,
  isPhantomWhisperTranscript,
  mapWhisperWordsToTextLayers,
  mergeGeneratedSubtitleLayers,
  mergeAdjacentVadWindows,
  mergeWhisperChunksToWords
} from './localWhisper.ts';
import { computeKaraokeWordIndexForLayer } from './timelineEngine.ts';
import { detectSpeechWindowsFromPcm } from './audioExtractor.ts';

test('mergeWhisperChunksToWords shifts timestamps by VAD window offset and merges isolated punctuation cleanly', () => {
  const words = mergeWhisperChunksToWords(
    [
      { text: ' Żółć', timestamp: [0.1, 0.55] },
      { text: ',', timestamp: [0.55, 0.6] },
      { text: ' gęś', timestamp: [0.68, 1.1] },
      { text: ' i źródło', timestamp: [1.15, 2.0] },
      { text: '!', timestamp: [2.0, 2.05] }
    ],
    4.0,
    3.0
  );

  assert.deepEqual(
    words.map((w) => w.text),
    ['Żółć,', 'gęś', 'i', 'źródło!']
  );
  assert.ok(words[0].startSec >= 4.09 && words[0].startSec <= 4.11);
  assert.ok(words[0].endSec >= 4.59 && words[0].endSec <= 4.61);
  assert.ok(words[3].endSec <= 7.0);
  for (let i = 1; i < words.length; i++) {
    assert.ok(words[i].startSec >= words[i - 1].endSec - 0.001);
  }
});

test('mapWhisperWordsToTextLayers builds non-overlapping T1 cues with strict 1:1 Karaoke word alignment', () => {
  const words = [
    { text: 'Cześć,', startSec: 1.0, endSec: 1.45 },
    { text: 'pokażę', startSec: 1.5, endSec: 1.95 },
    { text: 'dziś', startSec: 2.0, endSec: 2.35 },
    { text: 'piękny', startSec: 2.4, endSec: 2.85 },
    { text: 'szlak.', startSec: 2.9, endSec: 3.4 },
    // Long silence gap (> 0.75s) forces second cue
    { text: 'Łódź', startSec: 5.2, endSec: 5.65 },
    { text: 'płynie', startSec: 5.7, endSec: 6.1 },
    { text: 'cicho.', startSec: 6.15, endSec: 6.7 }
  ];

  const layers = mapWhisperWordsToTextLayers(words, 10, 'karaoke', {
    positionY: 0.85,
    fontSize: 24
  });

  assert.equal(layers.length, 2);
  assert.equal(layers[0].text, 'Cześć, pokażę dziś piękny szlak.');
  assert.equal(layers[1].text, 'Łódź płynie cicho.');
  assert.ok(layers[0].timelineStart + layers[0].duration <= layers[1].timelineStart + 0.001);

  for (const layer of layers) {
    const tokens = layer.text.split(/\s+/).filter(Boolean);
    assert.ok(Array.isArray(layer.words));
    assert.equal(layer.words.length, tokens.length);
    for (let i = 0; i < tokens.length; i++) {
      assert.equal(layer.words[i].text, tokens[i]);
      assert.ok(layer.words[i].startSec >= layer.timelineStart - 0.001);
      assert.ok(layer.words[i].endSec <= layer.timelineStart + layer.duration + 0.001);
    }
  }
});

test('mergeAdjacentVadWindows merges brief pauses but preserves real silence gaps', () => {
  const merged = mergeAdjacentVadWindows(
    [
      { startSec: 1.0, endSec: 2.2 },
      { startSec: 2.7, endSec: 4.0 },
      { startSec: 7.5, endSec: 9.2 }
    ],
    1.0,
    90
  );

  assert.equal(merged.length, 2);
  assert.deepEqual(merged[0], { startSec: 1.0, endSec: 4.0 });
  assert.deepEqual(merged[1], { startSec: 7.5, endSec: 9.2 });
});

test('computeKaraokeWordIndexForLayer uses exact word timestamps when available and falls back when edited', () => {
  const layer = {
    text: 'Raz dwa trzyyy',
    timelineStart: 10.0,
    duration: 4.0,
    words: [
      { text: 'Raz', startSec: 10.0, endSec: 10.25 },
      { text: 'dwa', startSec: 10.3, endSec: 10.6 },
      { text: 'trzyyy', startSec: 12.2, endSec: 13.8 }
    ]
  };

  assert.equal(computeKaraokeWordIndexForLayer(layer, 10.1), 0);
  assert.equal(computeKaraokeWordIndexForLayer(layer, 10.45), 1);
  assert.equal(computeKaraokeWordIndexForLayer(layer, 12.9), 2);

  // If word list was cleared after manual edit, proportional fallback still returns valid index
  const editedLayer = { ...layer, text: 'Zmieniony napis z pięcioma słowami', words: undefined };
  const idx = computeKaraokeWordIndexForLayer(editedLayer, 13.5);
  assert.ok(idx >= 3 && idx <= 4);
});

test('detectSpeechWindowsFromPcm separates spoken signal from silence', () => {
  const sr = 16000;
  const totalSec = 4;
  const samples = new Float32Array(sr * totalSec);
  // Add a 1s spoken-like tone between 1.5s and 2.5s
  for (let i = Math.floor(1.5 * sr); i < Math.floor(2.5 * sr); i++) {
    samples[i] = 0.25 * Math.sin((2 * Math.PI * 220 * i) / sr);
  }

  const windows = detectSpeechWindowsFromPcm(samples, sr, 0);
  assert.equal(windows.length, 1);
  assert.ok(windows[0].startSec >= 1.35 && windows[0].startSec <= 1.6);
  assert.ok(windows[0].endSec >= 2.4 && windows[0].endSec <= 2.65);

  const silent = detectSpeechWindowsFromPcm(new Float32Array(sr * 2), sr, 0);
  assert.deepEqual(silent, []);
});


test('mergeGeneratedSubtitleLayers replaces old AI cues, preserves manual captions, and keeps repeated phrases at different times', () => {
  const makeLayer = (
    id: string,
    text: string,
    timelineStart: number,
    duration: number
  ): TextLayer => ({
    id,
    text,
    style: 'standard',
    timelineStart,
    duration,
    positionY: 0.85,
    fontSize: 22,
    color: '#ffffff',
    backgroundColor: '#000000'
  });

  const existing = [
    makeLayer('txt_manual_1', 'Ręcznie poprawiony napis', 1, 2),
    makeLayer('ai_sub_old_1', 'Stary napis AI', 5, 2)
  ];
  const generated = [
    makeLayer('ai_sub_new_1', 'Ręcznie poprawiony napis', 1.1, 1.8),
    makeLayer('ai_sub_new_2', 'Dzień dobry.', 5, 1.5),
    makeLayer('ai_sub_new_3', 'Dzień dobry!', 5.1, 1.4),
    makeLayer('ai_sub_new_4', 'Dzień dobry.', 20, 1.5)
  ];

  const result = mergeGeneratedSubtitleLayers(existing, generated);
  assert.deepEqual(result.map((layer) => layer.id), [
    'txt_manual_1',
    'ai_sub_new_2',
    'ai_sub_new_4'
  ]);
  assert.equal(result[0].text, 'Ręcznie poprawiony napis');
  assert.equal(result[2].timelineStart, 20);
});

test('mergeWhisperChunksToWords strips non-speech tags and filters phantom Whisper hallucinations & token loops', () => {
  const onlyMusic = mergeWhisperChunksToWords(
    [{ text: ' [muzyka] ♪ (śmiech) ', timestamp: [0.1, 1.8] }],
    0,
    2.5
  );
  assert.deepEqual(onlyMusic, []);

  const boilerplate = mergeWhisperChunksToWords(
    [{ text: 'Napisy stworzone przez społeczność Amara.org', timestamp: [0.2, 2.2] }],
    5,
    3.0
  );
  assert.deepEqual(boilerplate, []);
  assert.equal(isPhantomWhisperTranscript('Dziękuję za uwagę.'), true);

  const looped = mergeWhisperChunksToWords(
    [
      { text: 'a', timestamp: [0.1, 0.2] },
      { text: 'a', timestamp: [0.2, 0.3] },
      { text: 'a', timestamp: [0.3, 0.4] },
      { text: 'a', timestamp: [0.4, 0.5] },
      { text: 'a', timestamp: [0.5, 0.6] }
    ],
    2,
    1.5
  );
  assert.deepEqual(looped, []);

  const mixed = mergeWhisperChunksToWords(
    [
      { text: '[muzyka] Dzień', timestamp: [0.1, 0.6] },
      { text: 'dobry', timestamp: [0.65, 1.1] },
      { text: '(oklaski)!', timestamp: [1.15, 1.4] }
    ],
    1.0,
    2.0
  );
  assert.deepEqual(
    mixed.map((w) => w.text),
    ['Dzień', 'dobry!']
  );

  const dedupedLoop = filterPhantomWhisperWindowWords([
    { text: 'Super', startSec: 1.0, endSec: 1.2 },
    { text: 'film,', startSec: 1.2, endSec: 1.5 },
    { text: 'no', startSec: 1.5, endSec: 1.7 },
    { text: 'no', startSec: 1.7, endSec: 1.9 },
    { text: 'no', startSec: 1.9, endSec: 2.1 },
    { text: 'no', startSec: 2.1, endSec: 2.3 },
    { text: 'ciekawe.', startSec: 2.3, endSec: 2.7 }
  ]);
  assert.deepEqual(
    dedupedLoop.map((w) => w.text),
    ['Super', 'film,', 'no', 'no', 'ciekawe.']
  );
});
