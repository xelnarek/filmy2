import { apiFetch } from './apiClient';
import type { OverlayItem, ProjectState, SubtitleStyle, TextLayer } from '../types/project';
import { getSoloAudioTrackIds, getSubtitleStylePalette, roundTime } from './timelineEngine.ts';
import {
  filterPhantomWhisperWindowWords,
  mergeAdjacentVadWindows,
  WHISPER_SAMPLE_RATE,
  type ExtractedSpeechPcmWindow
} from './localWhisper.ts';

export interface TranscribedSegmentInput {
  startSec: number;
  endSec: number;
  text: string;
}

export interface SpeechWindow {
  startSec: number;
  endSec: number;
}

/**
 * Pure helper: detects active acoustic speech regions (seconds) from mono PCM samples
 * so AI subtitles anchor to real spoken phrases rather than silent intros/outros.
 */
export function detectSpeechWindowsFromPcm(
  samples: Float32Array,
  sampleRate = 16000,
  offsetSec = 0
): SpeechWindow[] {
  if (!samples || samples.length === 0 || sampleRate <= 0) return [];
  const winSamples = Math.max(160, Math.round(sampleRate * 0.05)); // 50ms windows
  const numFrames = Math.floor(samples.length / winSamples);
  if (numFrames === 0) return [];

  const energies: number[] = [];
  for (let f = 0; f < numFrames; f++) {
    let sumSq = 0;
    const base = f * winSamples;
    for (let i = 0; i < winSamples; i++) {
      const s = samples[base + i];
      sumSq += s * s;
    }
    energies.push(Math.sqrt(sumSq / winSamples));
  }

  const sorted = [...energies].sort((a, b) => a - b);
  const noiseFloor = sorted[Math.floor(sorted.length * 0.2)] || 0;
  const peak = sorted[sorted.length - 1] || 0;
  if (peak < 0.004) return [];

  const threshold = Math.max(0.01, Math.min(peak * 0.35, noiseFloor * 2.4 + 0.006));
  const stepSec = winSamples / sampleRate;
  const totalDur = samples.length / sampleRate;

  const raw: SpeechWindow[] = [];
  let inSpeech = false;
  let startFrame = 0;

  for (let f = 0; f < numFrames; f++) {
    const active = energies[f] >= threshold;
    if (active && !inSpeech) {
      inSpeech = true;
      startFrame = f;
    } else if (!active && inSpeech) {
      inSpeech = false;
      raw.push({
        startSec: startFrame * stepSec,
        endSec: f * stepSec
      });
    }
  }
  if (inSpeech) {
    raw.push({
      startSec: startFrame * stepSec,
      endSec: totalDur
    });
  }

  // Merge brief breathing gaps (<0.42s), drop micro clicks (<0.14s), and pad edges slightly
  const merged: SpeechWindow[] = [];
  for (const w of raw) {
    const prev = merged[merged.length - 1];
    if (prev && w.startSec - prev.endSec <= 0.42) {
      prev.endSec = w.endSec;
    } else {
      merged.push({ ...w });
    }
  }

  return merged
    .filter((w) => w.endSec - w.startSec >= 0.14)
    .map((w) => ({
      startSec: roundTime(offsetSec + Math.max(0, w.startSec - 0.08)),
      endSec: roundTime(offsetSec + Math.min(totalDur, w.endSec + 0.1))
    }));
}

/**
 * Pure helper: encodes mono 16-bit PCM Float32Array samples into a compact WAV Blob.
 */
export function encodeMonoPcmToWavBlob(samples: Float32Array, sampleRate = 16000): Blob {
  const numSamples = samples.length;
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + numSamples * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, numSamples * 2, true);

  for (let i = 0; i < numSamples; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, s < 0 ? Math.round(s * 32768) : Math.round(s * 32767), true);
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

/**
 * Pure helper: converts transcribed speech segments into sorted, non-overlapping TextLayer items.
 */
export function buildSubtitleLayersFromTranscription(
  segments: TranscribedSegmentInput[],
  maxDurationSec: number,
  style: SubtitleStyle = 'cinematic',
  options?: { positionY?: number; fontSize?: number }
): TextLayer[] {
  const safeMax = Math.max(0.5, maxDurationSec || 600);
  const palette = getSubtitleStylePalette(style);
  const positionY = options?.positionY ?? 0.85;
  const fontSize = options?.fontSize ?? 22;

  const cleaned = segments
    .map((s) => ({
      text: (s.text || '').trim().replace(/\s+/g, ' '),
      startSec: Math.max(0, Math.min(safeMax - 0.3, Number(s.startSec) || 0)),
      endSec: Math.max(0.4, Math.min(safeMax, Number(s.endSec) || 0))
    }))
    .filter((s) => s.text.length > 0 && s.endSec > s.startSec)
    .sort((a, b) => a.startSec - b.startSec);

  const result: TextLayer[] = [];
  for (let i = 0; i < cleaned.length; i++) {
    const seg = cleaned[i];
    const prevEnd = result.length > 0 ? result[result.length - 1].timelineStart + result[result.length - 1].duration : 0;
    const start = Math.max(prevEnd, seg.startSec);
    const end = Math.min(safeMax, Math.max(start + 0.45, seg.endSec));
    if (start >= safeMax) break;

    result.push({
      id: `ai_sub_${Date.now()}_${i}`,
      text: seg.text,
      style,
      timelineStart: roundTime(start),
      duration: roundTime(end - start),
      positionY,
      fontSize,
      color: palette.textColor,
      backgroundColor: palette.backgroundColor
    });
  }
  return result;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const res = typeof reader.result === 'string' ? reader.result : '';
      const comma = res.indexOf(',');
      resolve(comma >= 0 ? res.slice(comma + 1) : res);
    };
    reader.onerror = () => reject(new Error('Nie udało się zakodować ścieżki dźwiękowej.'));
    reader.readAsDataURL(blob);
  });
}

export interface ExtractedSpeechResult {
  audioBase64: string;
  mimeType: string;
  offsetSec: number;
  durationSec: number;
  sourceCount: number;
  speechWindows: SpeechWindow[];
}

interface RenderedPcmChunk {
  samples: Float32Array;
  offsetSec: number;
  durationSec: number;
  sourceCount: number;
  speechWindows: SpeechWindow[];
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) {
    throw new Error('Operacja została anulowana.');
  }
}

async function renderTimelineSpeechPcmBlocks(
  project: ProjectState,
  onStatus?: (label: string) => void,
  chunkDurationSec = 240,
  signal?: AbortSignal
): Promise<{ blocks: RenderedPcmChunk[]; totalDurationSec: number; totalSources: number }> {
  throwIfAborted(signal);
  if (typeof AudioContext === 'undefined' || typeof OfflineAudioContext === 'undefined') {
    throw new Error('Twoja przeglądarka nie obsługuje ekstrakcji ścieżki dźwiękowej WebAudio.');
  }

  const clipMap = new Map(project.mediaLibrary.map((c) => [c.id, c]));
  const sortedItems = [...project.timelineItems].sort((a, b) => a.timelineStart - b.timelineStart);
  const timelineDur = sortedItems.reduce(
    (max, item) => Math.max(max, item.timelineStart + item.duration),
    0
  );
  const audioDur = project.audioTracks.reduce(
    (max, tr) => Math.max(max, tr.timelineStart + tr.duration),
    0
  );
  const overlayDur = (project.overlayItems || []).reduce(
    (max, ov) => Math.max(max, ov.timelineStart + ov.duration),
    0
  );
  const totalDuration = Math.max(timelineDur, audioDur, overlayDur);

  if (totalDuration <= 0.2) {
    throw new Error('Dodaj najpierw film wideo z dźwiękiem lub nagranie audio na oś czasu.');
  }

  onStatus?.('Dekodowanie ścieżek dźwiękowych z materiałów...');
  const decodeCtx = new AudioContext();
  const decodedCache = new Map<string, AudioBuffer | null>();

  const decodeFromUrl = async (url: string): Promise<AudioBuffer | null> => {
    if (!url) return null;
    throwIfAborted(signal);
    if (decodedCache.has(url)) return decodedCache.get(url) || null;
    try {
      const resp = await fetch(url, { signal });
      const arr = await resp.arrayBuffer();
      throwIfAborted(signal);
      const buf = await decodeCtx.decodeAudioData(arr);
      decodedCache.set(url, buf);
      return buf;
    } catch (err) {
      if (signal?.aborted) throw err;
      decodedCache.set(url, null);
      return null;
    }
  };

  try {
    const soloAudioIds = getSoloAudioTrackIds(project.audioTracks);
    const includeVideoLayerAudio = soloAudioIds.size === 0;

    const videoEntries: Array<{
      item: (typeof sortedItems)[number];
      buffer: AudioBuffer;
    }> = [];
    if (includeVideoLayerAudio) {
      for (const item of sortedItems) {
        if (item.muted) continue;
        const clip = clipMap.get(item.clipId);
        if (!clip || clip.type !== 'video' || !clip.objectUrl) continue;
        const buf = await decodeFromUrl(clip.objectUrl);
        if (buf) videoEntries.push({ item, buffer: buf });
      }
    }

    const overlayVideoEntries: Array<{
      overlay: OverlayItem;
      buffer: AudioBuffer;
    }> = [];
    if (includeVideoLayerAudio) {
      for (const ov of project.overlayItems || []) {
        if ((ov.kind !== 'pip' && ov.kind !== 'broll') || ov.muted || !ov.clipId) continue;
        const clip = clipMap.get(ov.clipId);
        if (!clip || clip.type !== 'video' || !clip.objectUrl) continue;
        const buf = await decodeFromUrl(clip.objectUrl);
        if (buf) overlayVideoEntries.push({ overlay: ov, buffer: buf });
      }
    }

    // Prioritize speech tracks: respect Solo A1/A2 if active; otherwise when video clips contain audio,
    // include voiceover tracks (A2) and ignore background music/SFX so music does not drown dialogue.
    const candidateAudioTracks = project.audioTracks.filter((tr) => {
      if (tr.muted || !tr.objectUrl || tr.trackType === 'sfx') return false;
      if (soloAudioIds.size > 0) return soloAudioIds.has(tr.id);
      return true;
    });
    const hasVoiceover = candidateAudioTracks.some((tr) => tr.trackType === 'voiceover');
    const prioritizedTracks =
      soloAudioIds.size > 0
        ? candidateAudioTracks
        : videoEntries.length > 0 || overlayVideoEntries.length > 0 || hasVoiceover
          ? candidateAudioTracks.filter((tr) => tr.trackType === 'voiceover')
          : candidateAudioTracks;

    const audioEntries: Array<{
      track: (typeof prioritizedTracks)[number];
      buffer: AudioBuffer;
    }> = [];
    for (const tr of prioritizedTracks) {
      const buf = await decodeFromUrl(tr.objectUrl);
      if (buf) audioEntries.push({ track: tr, buffer: buf });
    }

    if (videoEntries.length === 0 && overlayVideoEntries.length === 0 && audioEntries.length === 0) {
      throw new Error(
        'Brak ścieżki dźwiękowej w aktywnych filmach ani nagraniach audio. Upewnij się, że film ma dźwięk lub nagraj lektora.'
      );
    }

    const sampleRate = WHISPER_SAMPLE_RATE;
    const blocks: RenderedPcmChunk[] = [];
    const safeChunkLen = Math.max(30, chunkDurationSec);
    const totalChunks = Math.ceil(totalDuration / safeChunkLen);
    let totalSources = 0;

    for (let c = 0; c < totalChunks; c++) {
      throwIfAborted(signal);
      const chunkStart = c * safeChunkLen;
      const chunkEnd = Math.min(totalDuration, chunkStart + safeChunkLen);
      const chunkDur = chunkEnd - chunkStart;
      if (chunkDur <= 0.1) break;

      onStatus?.(
        totalChunks > 1
          ? `Miksowanie audio 16 kHz (${c + 1}/${totalChunks})…`
          : 'Miksowanie i oczyszczanie ścieżki audio 16 kHz…'
      );

      const totalSamples = Math.max(sampleRate / 2, Math.ceil(chunkDur * sampleRate));
      const offline = new OfflineAudioContext(1, totalSamples, sampleRate);
      // Sub-80Hz highpass removes wind/handling rumble while keeping vocal formants crisp
      const highpass = offline.createBiquadFilter();
      highpass.type = 'highpass';
      highpass.frequency.value = 80;
      highpass.connect(offline.destination);

      let chunkSourceCount = 0;

      for (const { item, buffer } of videoEntries) {
        const itemEnd = item.timelineStart + item.duration;
        if (itemEnd <= chunkStart || item.timelineStart >= chunkEnd) continue;

        const overlapStart = Math.max(chunkStart, item.timelineStart);
        const overlapEnd = Math.min(chunkEnd, itemEnd);
        const overlapDur = overlapEnd - overlapStart;
        if (overlapDur <= 0.05) continue;

        const speed = Math.max(0.25, Math.min(4, item.speed || 1));
        const offsetInSource = Math.max(
          0,
          item.sourceStart + (overlapStart - item.timelineStart) * speed
        );
        if (offsetInSource >= buffer.duration - 0.04) continue;

        const src = offline.createBufferSource();
        src.buffer = buffer;
        src.playbackRate.value = speed;

        const gain = offline.createGain();
        gain.gain.value = Math.max(0.1, Math.min(1.5, item.volume ?? 1));
        src.connect(gain);
        gain.connect(highpass);

        const maxSourceSpan = Math.min(buffer.duration - offsetInSource, overlapDur * speed);
        if (maxSourceSpan > 0.05) {
          src.start(overlapStart - chunkStart, offsetInSource, maxSourceSpan);
          chunkSourceCount++;
        }
      }

      for (const { overlay, buffer } of overlayVideoEntries) {
        const ovEnd = overlay.timelineStart + overlay.duration;
        if (ovEnd <= chunkStart || overlay.timelineStart >= chunkEnd) continue;

        const overlapStart = Math.max(chunkStart, overlay.timelineStart);
        const overlapEnd = Math.min(chunkEnd, ovEnd);
        const overlapDur = overlapEnd - overlapStart;
        if (overlapDur <= 0.05) continue;

        const offsetInSource = Math.max(
          0,
          (overlay.sourceStart ?? 0) + (overlapStart - overlay.timelineStart)
        );
        if (offsetInSource >= buffer.duration - 0.04) continue;

        const src = offline.createBufferSource();
        src.buffer = buffer;
        const gain = offline.createGain();
        gain.gain.value = Math.max(0.1, Math.min(1.5, overlay.volume ?? 1));
        src.connect(gain);
        gain.connect(highpass);

        const playDur = Math.min(buffer.duration - offsetInSource, overlapDur);
        if (playDur > 0.05) {
          src.start(overlapStart - chunkStart, offsetInSource, playDur);
          chunkSourceCount++;
        }
      }

      for (const { track, buffer } of audioEntries) {
        const trEnd = track.timelineStart + Math.min(buffer.duration, track.duration);
        if (trEnd <= chunkStart || track.timelineStart >= chunkEnd) continue;

        const overlapStart = Math.max(chunkStart, track.timelineStart);
        const overlapEnd = Math.min(chunkEnd, trEnd);
        const overlapDur = overlapEnd - overlapStart;
        if (overlapDur <= 0.05) continue;

        const offsetInSource = Math.max(0, overlapStart - track.timelineStart);
        const playDur = Math.min(buffer.duration - offsetInSource, overlapDur);
        if (playDur <= 0.05) continue;

        const src = offline.createBufferSource();
        src.buffer = buffer;
        const gain = offline.createGain();
        gain.gain.value = Math.max(0.1, Math.min(1.5, track.volume ?? 1));
        src.connect(gain);
        gain.connect(highpass);
        src.start(overlapStart - chunkStart, offsetInSource, playDur);
        chunkSourceCount++;
      }

      if (chunkSourceCount === 0) continue;
      totalSources += chunkSourceCount;

      const renderedBuffer = await offline.startRendering();
      throwIfAborted(signal);
      const channelData = new Float32Array(renderedBuffer.getChannelData(0));
      const speechWindows = detectSpeechWindowsFromPcm(channelData, sampleRate, 0);

      blocks.push({
        samples: channelData,
        offsetSec: roundTime(chunkStart),
        durationSec: roundTime(chunkDur),
        sourceCount: chunkSourceCount,
        speechWindows
      });
    }

    return { blocks, totalDurationSec: totalDuration, totalSources };
  } finally {
    await decodeCtx.close().catch(() => {});
  }
}

/**
 * Extracts mono 16 kHz Float32Array speech windows filtered by acoustic VAD so the local
 * Whisper Web Worker only processes genuine spoken intervals and skips silence or music-only gaps.
 */
export async function extractTimelineSpeechPcmWindows(
  project: ProjectState,
  onStatus?: (label: string) => void,
  signal?: AbortSignal
): Promise<{ windows: ExtractedSpeechPcmWindow[]; totalDurationSec: number; sourceCount: number }> {
  const { blocks, totalDurationSec, totalSources } = await renderTimelineSpeechPcmBlocks(
    project,
    onStatus,
    240,
    signal
  );

  const windows: ExtractedSpeechPcmWindow[] = [];
  for (const block of blocks) {
    const mergedRanges = mergeAdjacentVadWindows(block.speechWindows, 1.0, 90);
    for (const range of mergedRanges) {
      const startSample = Math.max(0, Math.floor(range.startSec * WHISPER_SAMPLE_RATE));
      const endSample = Math.min(
        block.samples.length,
        Math.ceil(range.endSec * WHISPER_SAMPLE_RATE)
      );
      if (endSample - startSample < WHISPER_SAMPLE_RATE * 0.14) continue;
      windows.push({
        startSec: roundTime(block.offsetSec + range.startSec),
        endSec: roundTime(block.offsetSec + range.endSec),
        samples: block.samples.slice(startSample, endSample)
      });
    }
  }

  return { windows, totalDurationSec, sourceCount: totalSources };
}

/**
 * Extracts and mixes all audible video clips + voiceover/audio tracks across the entire timeline
 * (split cleanly into chunks so arbitrarily long projects never hit payload or duration caps).
 */
export async function extractTimelineSpeechAudioChunks(
  project: ProjectState,
  onStatus?: (label: string) => void,
  chunkDurationSec = 240,
  signal?: AbortSignal
): Promise<{ chunks: ExtractedSpeechResult[]; totalDurationSec: number }> {
  const { blocks, totalDurationSec } = await renderTimelineSpeechPcmBlocks(
    project,
    onStatus,
    chunkDurationSec,
    signal
  );

  const chunks: ExtractedSpeechResult[] = [];
  for (const block of blocks) {
    throwIfAborted(signal);
    const wavBlob = encodeMonoPcmToWavBlob(block.samples, WHISPER_SAMPLE_RATE);
    const audioBase64 = await blobToBase64(wavBlob);
    chunks.push({
      audioBase64,
      mimeType: 'audio/wav',
      offsetSec: block.offsetSec,
      durationSec: block.durationSec,
      sourceCount: block.sourceCount,
      speechWindows: block.speechWindows
    });
  }

  return { chunks, totalDurationSec };
}

export async function extractTimelineSpeechAudio(
  project: ProjectState,
  onStatus?: (label: string) => void,
  signal?: AbortSignal
): Promise<ExtractedSpeechResult> {
  const { chunks } = await extractTimelineSpeechAudioChunks(project, onStatus, 240, signal);
  if (chunks.length === 0) {
    throw new Error(
      'Brak ścieżki dźwiękowej w aktywnych filmach ani nagraniach audio. Upewnij się, że film ma dźwięk lub nagraj lektora.'
    );
  }
  return chunks[0];
}

/**
 * End-to-end Polish subtitle transcription helper supporting arbitrarily long timelines
 * by sending acoustic speech windows + audio chunks sequentially to /api/transcribe-subtitles.
 */
export async function transcribeProjectSubtitles(
  project: ProjectState,
  onStatus?: (label: string) => void,
  signal?: AbortSignal
): Promise<{ segments: TranscribedSegmentInput[]; totalDurationSec: number }> {
  const { chunks, totalDurationSec } = await extractTimelineSpeechAudioChunks(
    project,
    onStatus,
    240,
    signal
  );
  if (chunks.length === 0) {
    return { segments: [], totalDurationSec };
  }

  const allSegments: TranscribedSegmentInput[] = [];
  for (let i = 0; i < chunks.length; i++) {
    throwIfAborted(signal);
    const chunk = chunks[i];
    onStatus?.(
      chunks.length > 1
        ? `Rozpoznaję polską mowę (fragment ${i + 1}/${chunks.length})…`
        : 'Rozpoznaję polską mowę i synchronizuję czasy…'
    );

    const res = await apiFetch('/api/transcribe-subtitles', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify({
        audioBase64: chunk.audioBase64,
        mimeType: chunk.mimeType,
        totalDurationSec: chunk.durationSec,
        speechWindows: chunk.speechWindows
      })
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(payload?.error || 'Nie udało się wygenerować polskich napisów AI.');
    }

    const segs = Array.isArray(payload?.segments) ? payload.segments : [];
    for (const seg of segs) {
      if (
        seg &&
        typeof seg.text === 'string' &&
        Number.isFinite(seg.startSec) &&
        Number.isFinite(seg.endSec)
      ) {
        const cleanedWords = filterPhantomWhisperWindowWords([
          {
            text: seg.text,
            startSec: Number(seg.startSec),
            endSec: Number(seg.endSec)
          }
        ]);
        if (cleanedWords.length === 0) continue;
        allSegments.push({
          startSec: roundTime(chunk.offsetSec + Number(seg.startSec)),
          endSec: roundTime(chunk.offsetSec + Number(seg.endSec)),
          text: cleanedWords[0].text
        });
      }
    }
  }

  return { segments: allSegments, totalDurationSec };
}
