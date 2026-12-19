import type {
  SubtitleEngineMode,
  SubtitleStyle,
  SubtitleWordTimestamp,
  TextLayer
} from '../types/project';
import { getSubtitleStylePalette, roundTime } from './timelineEngine.ts';

export const WHISPER_WEBGPU_MODEL = 'onnx-community/whisper-large-v3-turbo';
export const WHISPER_CPU_MODEL = 'onnx-community/whisper-small';
export const WHISPER_SAMPLE_RATE = 16000;

export interface RawWhisperWordChunk {
  text: string;
  timestamp: [number, number | null];
}

export interface ExtractedSpeechPcmWindow {
  startSec: number;
  endSec: number;
  samples: Float32Array;
}

export interface SpeechRangeWindow {
  startSec: number;
  endSec: number;
}

export interface WhisperModelProgress {
  status: 'idle' | 'downloading' | 'cached' | 'loading' | 'ready';
  percent: number;
  loadedBytes: number;
  totalBytes: number;
  activeFile?: string;
}

export interface WhisperWorkerRequest {
  id: string;
  type: 'transcribe';
  engineMode: Extract<SubtitleEngineMode, 'local_webgpu' | 'local_cpu'>;
  windows: Array<{
    startSec: number;
    endSec: number;
    samples: Float32Array;
  }>;
}

export type WhisperWorkerEvent =
  | {
      id: string;
      type: 'download_progress';
      modelId: string;
      device: 'webgpu' | 'wasm';
      dtype: string;
      percent: number;
      loadedBytes: number;
      totalBytes: number;
      activeFile?: string;
    }
  | {
      id: string;
      type: 'status';
      message: string;
      device?: 'webgpu' | 'wasm';
      modelId?: string;
      fallbackNotice?: string;
    }
  | {
      id: string;
      type: 'transcribe_progress';
      percent: number;
      completedWindows: number;
      totalWindows: number;
    }
  | {
      id: string;
      type: 'result';
      words: SubtitleWordTimestamp[];
      deviceUsed: 'webgpu' | 'wasm';
      modelUsed: string;
      dtypeUsed: string;
      fallbackNotice?: string;
    }
  | {
      id: string;
      type: 'error';
      error: string;
    };

const TRAILING_PUNCT_RE = /^[.,!?;:…»”'")\]]+$/;
const EMPTY_NOISE_TOKEN_RE = /^[\s♪♫#*•·]+$/;
const INLINE_NON_SPEECH_RE = /\[[^\]]*\]|\([^)]*\)|\*[^*]*\*|[♪♫]+/g;
const PHANTOM_HALLUCINATION_RES: RegExp[] = [
  /napisy\s+(stworzone|wykonane|opracowane|przygotowane)\s+przez/i,
  /t[łl]umaczenie\s*[:i-]?\s*(amara|napisy|z[łl]o|grupa|studio)/i,
  /amara\.org/i,
  /subtitles?\s+by/i,
  /transcribed\s+by/i,
  /prosz[ęe]\s+subskrybowa[ćc]/i,
  /subskrybuj(\s+kana[łl])?$/i,
  /dzi[ęe]kuj[ęe]\s+za\s+(uwag[ęe]|obejrzenie|ogl[ąa]danie)[\s.!]*$/i,
  /do\s+zobaczenia\s+w\s+kolejnym\s+(odcinku|filmie)[\s.!]*$/i,
  /^mbc\b/i
];

function stripInlineNonSpeechArtifacts(value: string): string {
  return value
    .replace(INLINE_NON_SPEECH_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isPhantomWhisperTranscript(text: string): boolean {
  const cleaned = stripInlineNonSpeechArtifacts(text);
  if (!cleaned) return true;
  if (EMPTY_NOISE_TOKEN_RE.test(cleaned)) return true;
  const alnum = cleaned.replace(/[^a-zA-Z0-9ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/g, '');
  if (!alnum) return true;
  return PHANTOM_HALLUCINATION_RES.some((re) => re.test(cleaned));
}

/**
 * Filters phantom boilerplate hallucinations and pathological repeated-token loops
 * from a single VAD window's word list before building T1 captions.
 */
export function filterPhantomWhisperWindowWords(
  words: SubtitleWordTimestamp[]
): SubtitleWordTimestamp[] {
  if (!Array.isArray(words) || words.length === 0) return [];
  const joined = words.map((w) => w.text).join(' ').trim();
  if (!joined || isPhantomWhisperTranscript(joined)) return [];

  // Collapse Whisper silence-loop hallucinations (e.g., repeating the same token >= 4 times in a row)
  const normalizeTok = (t: string) =>
    t.toLocaleLowerCase('pl-PL').replace(/[.,!?;:…»”'")\]]+$/g, '');

  const deduped: SubtitleWordTimestamp[] = [];
  let repeatRun = 0;
  let lastNorm = '';

  for (const w of words) {
    const norm = normalizeTok(w.text);
    if (norm && norm === lastNorm) {
      repeatRun++;
      if (repeatRun >= 2) {
        continue;
      }
    } else {
      lastNorm = norm;
      repeatRun = 0;
    }
    deduped.push(w);
  }

  // If the entire window degenerated into one repeated filler loop (<=2 unique short tokens over >=4 words)
  if (words.length >= 4 && deduped.length <= 2) {
    return [];
  }

  const reJoined = deduped.map((w) => w.text).join(' ').trim();
  if (!reJoined || isPhantomWhisperTranscript(reJoined)) return [];
  return deduped;
}

/**
 * Merges nearby VAD speech bursts into contextual windows for Whisper while keeping
 * genuine silence / non-speech music gaps (>= minSilenceGapSec) separated and skipped.
 */
export function mergeAdjacentVadWindows(
  windows: SpeechRangeWindow[],
  minSilenceGapSec = 1.0,
  maxWindowSpanSec = 90
): SpeechRangeWindow[] {
  if (!Array.isArray(windows) || windows.length === 0) return [];
  const sorted = windows
    .filter((w) => w && Number.isFinite(w.startSec) && Number.isFinite(w.endSec) && w.endSec > w.startSec)
    .map((w) => ({ startSec: Math.max(0, w.startSec), endSec: Math.max(0, w.endSec) }))
    .sort((a, b) => a.startSec - b.startSec);

  if (sorted.length === 0) return [];

  const merged: SpeechRangeWindow[] = [{ ...sorted[0] }];
  for (let i = 1; i < sorted.length; i++) {
    const next = sorted[i];
    const current = merged[merged.length - 1];
    const gap = next.startSec - current.endSec;
    const combinedSpan = next.endSec - current.startSec;
    if (gap <= minSilenceGapSec && combinedSpan <= maxWindowSpanSec) {
      current.endSec = Math.max(current.endSec, next.endSec);
    } else {
      merged.push({ ...next });
    }
  }
  return merged;
}

/**
 * Normalizes Whisper `return_timestamps: 'word'` output chunks within a VAD window into
 * strictly 1-token-per-item `SubtitleWordTimestamp` entries shifted to global timeline seconds.
 * Guarantees Polish diacritics and punctuation stay attached cleanly without breaking word counts.
 */
export function mergeWhisperChunksToWords(
  chunks: RawWhisperWordChunk[],
  windowStartSec: number,
  windowDurationSec: number
): SubtitleWordTimestamp[] {
  if (!Array.isArray(chunks) || chunks.length === 0 || windowDurationSec <= 0) {
    return [];
  }

  const windowEndSec = windowStartSec + windowDurationSec;
  const words: SubtitleWordTimestamp[] = [];

  for (const chunk of chunks) {
    if (!chunk || typeof chunk.text !== 'string') continue;
    const rawTrimmed = chunk.text.replace(/\s+/g, ' ').trim();
    const isStandalonePunct = TRAILING_PUNCT_RE.test(rawTrimmed);
    const normalizedText = isStandalonePunct
      ? rawTrimmed
      : stripInlineNonSpeechArtifacts(rawTrimmed);
    if (!normalizedText || EMPTY_NOISE_TOKEN_RE.test(normalizedText)) continue;

    const rawStart = Array.isArray(chunk.timestamp) && Number.isFinite(chunk.timestamp[0])
      ? Math.max(0, Number(chunk.timestamp[0]))
      : words.length > 0
        ? Math.max(0, words[words.length - 1].endSec - windowStartSec)
        : 0;
    const rawEnd =
      Array.isArray(chunk.timestamp) &&
      chunk.timestamp[1] !== null &&
      Number.isFinite(chunk.timestamp[1])
        ? Math.max(rawStart + 0.06, Number(chunk.timestamp[1]))
        : rawStart + 0.28;

    const clampedStart = Math.max(windowStartSec, Math.min(windowEndSec - 0.06, windowStartSec + rawStart));
    const clampedEnd = Math.max(clampedStart + 0.06, Math.min(windowEndSec, windowStartSec + rawEnd));

    // Attach isolated trailing punctuation onto the previous spoken word so word indices stay clean
    if (TRAILING_PUNCT_RE.test(normalizedText) && words.length > 0) {
      const prev = words[words.length - 1];
      prev.text = `${prev.text}${normalizedText}`;
      prev.endSec = roundTime(Math.max(prev.endSec, clampedEnd));
      continue;
    }

    // Split any rare multi-word chunk by character weight so each entry is strictly one whitespace token
    const subTokens = normalizedText.split(/\s+/).filter(Boolean);
    if (subTokens.length === 0) continue;

    const totalChars = subTokens.reduce((acc, tok) => acc + Math.max(1, tok.length), 0);
    const totalDur = Math.max(0.06 * subTokens.length, clampedEnd - clampedStart);
    let cursor = clampedStart;

    for (let i = 0; i < subTokens.length; i++) {
      const tok = subTokens[i];
      const share = Math.max(1, tok.length) / totalChars;
      const partDur = i === subTokens.length - 1 ? Math.max(0.06, clampedStart + totalDur - cursor) : Math.max(0.06, totalDur * share);
      const prevEnd = words.length > 0 ? words[words.length - 1].endSec : windowStartSec;
      const safeStart = Math.max(prevEnd, cursor);
      const safeEnd = Math.min(windowEndSec, Math.max(safeStart + 0.06, cursor + partDur));

      words.push({
        text: tok,
        startSec: roundTime(safeStart),
        endSec: roundTime(safeEnd)
      });
      cursor = safeEnd;
    }
  }

  return filterPhantomWhisperWindowWords(words);
}

const SENTENCE_END_RE = /[.!?…][»”'")\]]*$/;
const CLAUSE_PAUSE_RE = /[,;:—–][»”'")\]]*$/;

/**
 * Groups word-level Whisper timestamps into clean, non-overlapping T1 `TextLayer` cues
 * while maintaining a strict 1-to-1 invariant between `layer.text` tokens and `layer.words`.
 */
export function mapWhisperWordsToTextLayers(
  words: SubtitleWordTimestamp[],
  maxDurationSec: number,
  style: SubtitleStyle = 'karaoke',
  options?: {
    positionY?: number;
    fontSize?: number;
    maxCharsPerCue?: number;
    maxCueDurationSec?: number;
  }
): TextLayer[] {
  if (!Array.isArray(words) || words.length === 0) return [];

  const safeMax = Math.max(0.5, maxDurationSec || 600);
  const palette = getSubtitleStylePalette(style);
  const positionY = options?.positionY ?? 0.85;
  const fontSize = options?.fontSize ?? 22;
  const maxCharsPerCue = options?.maxCharsPerCue ?? 64;
  const maxCueDurationSec = options?.maxCueDurationSec ?? 4.8;

  const cleanedWords: SubtitleWordTimestamp[] = words
    .map((w) => ({
      text: (w.text || '').replace(/\s+/g, '').trim(),
      startSec: Math.max(0, Math.min(safeMax - 0.08, Number(w.startSec) || 0)),
      endSec: Math.max(0.08, Math.min(safeMax, Number(w.endSec) || 0))
    }))
    .filter((w) => w.text.length > 0 && w.endSec > w.startSec)
    .sort((a, b) => a.startSec - b.startSec);

  if (cleanedWords.length === 0) return [];

  const groups: SubtitleWordTimestamp[][] = [];
  let currentGroup: SubtitleWordTimestamp[] = [];
  let currentChars = 0;

  for (let i = 0; i < cleanedWords.length; i++) {
    const w = cleanedWords[i];
    if (currentGroup.length === 0) {
      currentGroup.push({ ...w });
      currentChars = w.text.length;
      continue;
    }

    const prev = currentGroup[currentGroup.length - 1];
    const first = currentGroup[0];
    const gapFromPrev = w.startSec - prev.endSec;
    const projectedChars = currentChars + 1 + w.text.length;
    const projectedSpan = w.endSec - first.startSec;
    const endsSentence = SENTENCE_END_RE.test(prev.text);
    const endsClauseLong = CLAUSE_PAUSE_RE.test(prev.text) && projectedChars > maxCharsPerCue * 0.72;

    const shouldSplit =
      gapFromPrev >= 0.75 ||
      projectedChars > maxCharsPerCue ||
      projectedSpan > maxCueDurationSec ||
      (endsSentence && (currentGroup.length >= 3 || currentChars >= 18 || gapFromPrev >= 0.22)) ||
      endsClauseLong;

    if (shouldSplit) {
      groups.push(currentGroup);
      currentGroup = [{ ...w }];
      currentChars = w.text.length;
    } else {
      currentGroup.push({ ...w });
      currentChars = projectedChars;
    }
  }

  if (currentGroup.length > 0) {
    groups.push(currentGroup);
  }

  const stamp = Date.now();
  const layers: TextLayer[] = [];

  for (let i = 0; i < groups.length; i++) {
    const grp = groups[i];
    const prevCueEnd =
      layers.length > 0 ? layers[layers.length - 1].timelineStart + layers[layers.length - 1].duration : 0;
    const nextGroupStart = i + 1 < groups.length ? groups[i + 1][0].startSec : safeMax;

    const startSec = roundTime(Math.max(prevCueEnd, grp[0].startSec));
    if (startSec >= safeMax) break;

    const naturalEnd = grp[grp.length - 1].endSec + 0.14;
    const maxAllowedEnd = Math.min(safeMax, nextGroupStart > startSec + 0.22 ? nextGroupStart - 0.02 : safeMax);
    const endSec = roundTime(Math.max(startSec + 0.22, Math.min(maxAllowedEnd, Math.max(startSec + 0.45, naturalEnd))));
    if (endSec <= startSec) continue;

    // Ensure every word timestamp sits strictly inside [startSec, endSec] and stays monotonic
    let wordFloor = startSec;
    const syncedWords: SubtitleWordTimestamp[] = grp.map((w, wi) => {
      const ws = roundTime(Math.max(wordFloor, Math.min(endSec - 0.04, w.startSec)));
      const nextHint = wi + 1 < grp.length ? Math.max(ws + 0.04, grp[wi + 1].startSec) : endSec;
      const we = roundTime(Math.max(ws + 0.04, Math.min(endSec, Math.max(w.endSec, ws + 0.05), nextHint)));
      wordFloor = we;
      return {
        text: w.text,
        startSec: ws,
        endSec: we
      };
    });

    layers.push({
      id: `ai_sub_${stamp}_${i}`,
      text: syncedWords.map((w) => w.text).join(' '),
      style,
      timelineStart: startSec,
      duration: roundTime(endSec - startSec),
      positionY,
      fontSize,
      color: palette.textColor,
      backgroundColor: palette.backgroundColor,
      words: syncedWords
    });
  }

  return layers;
}

/**
 * Replaces the previous AI-generated subtitle pass while preserving hand-authored
 * and imported text layers. Similar captions are deduplicated only when they overlap
 * in time, so repeated phrases at different moments in the film remain intact.
 */
export function mergeGeneratedSubtitleLayers(
  existing: TextLayer[],
  generated: TextLayer[]
): TextLayer[] {
  const preserved = existing.filter((layer) => !layer.id.startsWith('ai_sub_'));
  const normalizeText = (value: string): string =>
    value
      .normalize('NFC')
      .toLocaleLowerCase('pl-PL')
      .replace(/[^a-z0-9ąćęłńóśźż]+/gi, ' ')
      .trim();

  const overlapRatio = (a: TextLayer, b: TextLayer): number => {
    const aStart = Number(a.timelineStart);
    const bStart = Number(b.timelineStart);
    const aEnd = aStart + Number(a.duration);
    const bEnd = bStart + Number(b.duration);
    const shorterDuration = Math.min(Number(a.duration), Number(b.duration));
    if (
      !Number.isFinite(aStart) ||
      !Number.isFinite(bStart) ||
      !Number.isFinite(aEnd) ||
      !Number.isFinite(bEnd) ||
      !Number.isFinite(shorterDuration) ||
      shorterDuration <= 0
    ) {
      return 0;
    }
    const overlap = Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));
    return overlap / shorterDuration;
  };

  const accepted: TextLayer[] = [];
  const sortedGenerated = [...generated].sort((a, b) => a.timelineStart - b.timelineStart);

  for (const candidate of sortedGenerated) {
    const candidateText = normalizeText(candidate.text || '');
    if (!candidateText) continue;

    // A manually created/imported cue has priority over a new AI cue in the same interval.
    const manualConflict = preserved.some((layer) => overlapRatio(layer, candidate) >= 0.6);
    if (manualConflict) continue;

    // Ignore duplicate AI fragments caused by adjacent audio windows, but keep the
    // same spoken phrase when it occurs again later in the film.
    const duplicate = accepted.some(
      (layer) =>
        normalizeText(layer.text || '') === candidateText &&
        overlapRatio(layer, candidate) >= 0.6
    );
    if (!duplicate) accepted.push(candidate);
  }

  return [...preserved, ...accepted].sort(
    (a, b) => a.timelineStart - b.timelineStart || a.id.localeCompare(b.id)
  );
}
