export interface TranscribeSegment {
  startSec: number;
  endSec: number;
  text: string;
}

export interface SpeechWindowHint {
  startSec: number;
  endSec: number;
}

const NON_SPEECH_BRACKET_RE = /\[[^\]]*\]|\([^)]*\)|[♪♫]+/g;

function cleanNonSpeechTags(value: string): string {
  return value.replace(NON_SPEECH_BRACKET_RE, ' ').replace(/\s+/g, ' ').trim();
}

export function splitPlainTranscriptIntoSegments(
  text: string,
  maxDur: number,
  speechWindows?: SpeechWindowHint[]
): TranscribeSegment[] {
  const cleaned = cleanNonSpeechTags(text);
  if (!cleaned || !Number.isFinite(maxDur) || maxDur <= 0) return [];

  const sentences = cleaned
    .split(/(?<=[.!?…])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const chunks = sentences.length > 0 ? sentences : [cleaned];

  const validWindows = (speechWindows || [])
    .filter(
      (w) =>
        w &&
        Number.isFinite(w.startSec) &&
        Number.isFinite(w.endSec) &&
        w.endSec > w.startSec + 0.15 &&
        w.startSec < maxDur
    )
    .map((w) => ({
      startSec: Math.max(0, w.startSec),
      endSec: Math.min(maxDur, w.endSec)
    }))
    .sort((a, b) => a.startSec - b.startSec);

  const windows =
    validWindows.length > 0 ? validWindows : [{ startSec: 0, endSec: maxDur }];
  const totalSpeechSec = windows.reduce((acc, w) => acc + (w.endSec - w.startSec), 0);
  if (totalSpeechSec <= 0.1) return [];

  const mapSpeechOffsetToTime = (offsetSec: number, preferNextWindowStart = false): number => {
    const clamped = Math.max(0, Math.min(totalSpeechSec, offsetSec));
    let acc = 0;
    for (let i = 0; i < windows.length; i++) {
      const w = windows[i];
      const len = w.endSec - w.startSec;
      if (preferNextWindowStart && Math.abs(clamped - (acc + len)) < 1e-6 && i + 1 < windows.length) {
        return windows[i + 1].startSec;
      }
      if (clamped <= acc + len + 1e-6) {
        return Math.min(w.endSec, w.startSec + (clamped - acc));
      }
      acc += len;
    }
    return windows[windows.length - 1].endSec;
  };

  const weights = chunks.map((c) => Math.max(4, c.length));
  const totalWeight = weights.reduce((a, b) => a + b, 0);

  let speechCursor = 0;
  const rawSegments = chunks.map((chunk, idx) => {
    const portion = (weights[idx] / totalWeight) * totalSpeechSec;
    let startSec = mapSpeechOffsetToTime(speechCursor, true);
    const nextCursor = speechCursor + portion;
    const midTime = mapSpeechOffsetToTime(speechCursor + portion * 0.5, false);
    // If startSec is within <0.75s of a window's end while the midpoint already sits in a later window, snap start to that window
    const startWinIdx = windows.findIndex((w) => startSec >= w.startSec - 0.01 && startSec <= w.endSec + 0.01);
    const midWinIdx = windows.findIndex((w) => midTime >= w.startSec - 0.01 && midTime <= w.endSec + 0.01);
    if (
      startWinIdx >= 0 &&
      midWinIdx > startWinIdx &&
      windows[startWinIdx].endSec - startSec < 0.75
    ) {
      startSec = windows[midWinIdx].startSec;
    }
    speechCursor = nextCursor;
    const endSec = Math.max(
      startSec + 0.35,
      mapSpeechOffsetToTime(speechCursor, false)
    );
    return {
      startSec: Number(startSec.toFixed(2)),
      endSec: Number(Math.min(maxDur, endSec).toFixed(2)),
      text: chunk
    };
  });

  return normalizeSegments(rawSegments, maxDur);
}

function splitLongSegment(seg: TranscribeSegment, maxChars = 72, maxDur = 5.2): TranscribeSegment[] {
  const words = seg.text.split(/\s+/).filter(Boolean);
  const totalDur = seg.endSec - seg.startSec;
  if (words.length <= 2 || (seg.text.length <= maxChars && totalDur <= maxDur)) {
    return [seg];
  }

  const targetParts = Math.max(
    Math.ceil(seg.text.length / maxChars),
    Math.ceil(totalDur / maxDur),
    2
  );
  const totalWeight = words.reduce((acc, w) => acc + Math.max(2, w.length) + 1, 0);
  const targetChunkWeight = totalWeight / targetParts;

  const groups: string[][] = [[]];
  let currentWeight = 0;
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const wWeight = Math.max(2, word.length) + 1;
    const currentGroup = groups[groups.length - 1];
    const remainingGroups = targetParts - groups.length;
    const remainingWords = words.length - i;

    if (
      currentGroup.length > 0 &&
      remainingGroups > 0 &&
      remainingWords > remainingGroups &&
      currentWeight + wWeight * 0.5 > targetChunkWeight
    ) {
      groups.push([word]);
      currentWeight = wWeight;
    } else {
      currentGroup.push(word);
      currentWeight += wWeight;
    }
  }

  const groupWeights = groups.map((g) => g.reduce((a, w) => a + Math.max(2, w.length) + 1, 0));
  const sumGroupWeight = Math.max(1, groupWeights.reduce((a, b) => a + b, 0));

  let cursor = seg.startSec;
  return groups.map((g, idx) => {
    const partDur =
      idx === groups.length - 1
        ? seg.endSec - cursor
        : (groupWeights[idx] / sumGroupWeight) * totalDur;
    const startSec = Math.round(cursor * 100) / 100;
    cursor = Math.min(seg.endSec, cursor + Math.max(0.4, partDur));
    const endSec = Math.round((idx === groups.length - 1 ? seg.endSec : cursor) * 100) / 100;
    return {
      startSec,
      endSec: Math.max(startSec + 0.35, endSec),
      text: g.join(' ')
    };
  });
}

export function normalizeSegments(value: unknown, maxDuration: number): TranscribeSegment[] {
  if (!Array.isArray(value) || !Number.isFinite(maxDuration) || maxDuration <= 0) return [];

  const normalized = value
    .map((item): TranscribeSegment | null => {
      if (!item || typeof item !== 'object') return null;
      const candidate = item as Record<string, unknown>;
      if (
        typeof candidate.text !== 'string' ||
        typeof candidate.startSec !== 'number' ||
        !Number.isFinite(candidate.startSec) ||
        typeof candidate.endSec !== 'number' ||
        !Number.isFinite(candidate.endSec)
      ) {
        return null;
      }

      const text = cleanNonSpeechTags(candidate.text);
      const start = Math.max(0, Math.min(maxDuration, candidate.startSec));
      const minimumDuration = Math.min(0.4, maxDuration - start);
      const end = Math.min(
        maxDuration,
        Math.max(start + minimumDuration, candidate.endSec)
      );
      if (!text || end <= start) return null;

      return {
        startSec: Math.round(start * 100) / 100,
        endSec: Math.round(end * 100) / 100,
        text
      };
    })
    .filter((segment): segment is TranscribeSegment => segment !== null)
    .sort((a, b) => a.startSec - b.startSec);

  const mergedFragments = normalized.reduce<TranscribeSegment[]>((result, segment) => {
    const previous = result[result.length - 1];
    const combinedText = previous ? `${previous.text} ${segment.text}`.trim() : '';
    const isTinyFragment =
      previous &&
      (segment.endSec - segment.startSec < 0.7 || segment.text.split(/\s+/).length <= 2) &&
      segment.startSec <= previous.endSec + 0.08 &&
      combinedText.length <= 68 &&
      segment.endSec - previous.startSec <= 5.2;

    if (previous && isTinyFragment) {
      previous.text = combinedText;
      previous.endSec = Math.max(previous.endSec, segment.endSec);
      return result;
    }
    result.push({ ...segment });
    return result;
  }, []);

  return mergedFragments.flatMap((seg) => splitLongSegment(seg));
}
