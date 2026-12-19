import type {
  ExportResolution,
  ProjectState
} from '../../types/project.ts';
import { getTotalTimelineDuration } from '../timelineEngine.ts';
import {
  computeExportDimensions,
  selectFastStartMode,
  type ExportFastStartMode,
  type ExportTelemetry
} from './exportProfiles.ts';
import { createManagedMp4Muxer } from './mp4Encoder.ts';

export interface FastRemuxEligibility {
  eligible: boolean;
  reasons: string[];
  primaryReason?: string;
}

export interface FastRemuxOptions {
  resolution: ExportResolution;
  fps: 24 | 30 | 60;
  includeSubtitles: boolean;
  includeLetterbox: boolean;
  signal?: AbortSignal;
  onProgress?: (pct: number, statusLabel: string) => void;
  onTelemetry?: (telemetry: ExportTelemetry) => void;
}

export type FastRemuxAttemptResult =
  | {
      status: 'success';
      blob: Blob;
      blobUrl: string;
      width: number;
      height: number;
      durationSec: number;
      fastStartMode: ExportFastStartMode;
      opfsTempKey?: string;
    }
  | {
      status: 'fallback';
      reason: string;
    };

function hasNonNeutralColorAdjustments(adj?: {
  brightness?: number;
  contrast?: number;
  saturation?: number;
  warmth?: number;
  vignette?: number;
  glow?: number;
}): boolean {
  if (!adj) return false;
  if (adj.brightness !== undefined && Math.abs(adj.brightness - 100) > 0.5) return true;
  if (adj.contrast !== undefined && Math.abs(adj.contrast - 100) > 0.5) return true;
  if (adj.saturation !== undefined && Math.abs(adj.saturation - 100) > 0.5) return true;
  if (adj.warmth !== undefined && Math.abs(adj.warmth) > 0.5) return true;
  if (adj.vignette !== undefined && adj.vignette > 0.5) return true;
  if (adj.glow !== undefined && adj.glow > 0.5) return true;
  return false;
}

/**
 * Rigorous eligibility check for lossless "Tryb Błysk" MP4 remuxing.
 * Returns concise Polish reasons whenever the timeline requires re-encoding.
 */
export function checkFastRemuxEligibility(
  project: ProjectState,
  options: Pick<FastRemuxOptions, 'resolution' | 'fps' | 'includeSubtitles' | 'includeLetterbox'>
): FastRemuxEligibility {
  const reasons: string[] = [];
  const items = [...project.timelineItems].sort((a, b) => a.timelineStart - b.timelineStart);
  if (items.length === 0) {
    return {
      eligible: false,
      reasons: ['oś czasu jest pusta'],
      primaryReason: 'Wyłączone: oś czasu jest pusta.'
    };
  }

  const clipMap = new Map(project.mediaLibrary.map((c) => [c.id, c]));
  const targetDims = computeExportDimensions(options.resolution, project.settings.aspectRatio);

  if (options.includeSubtitles && project.textLayers.length > 0) {
    reasons.push('projekt zawiera napisy');
  }
  if ((project.overlayItems?.length || 0) > 0) {
    reasons.push('projekt zawiera nakładki V2');
  }
  if (project.audioTracks.some((t) => !t.muted && t.duration > 0)) {
    reasons.push('projekt ma dodatkowe ścieżki audio');
  }
  if (
    project.settings.colorPreset !== 'none' ||
    hasNonNeutralColorAdjustments(project.settings.colorGrade) ||
    Boolean(project.settings.lut && project.settings.lut.strength > 0) ||
    Math.abs(project.settings.colorGrade.exposure ?? 0) > 0 ||
    Math.abs(project.settings.colorGrade.highlights ?? 0) > 0 ||
    Math.abs(project.settings.colorGrade.shadows ?? 0) > 0 ||
    Math.abs(project.settings.colorGrade.tint ?? 0) > 0 ||
    (project.settings.colorGrade.grain ?? 0) > 0
  ) {
    reasons.push('aktywne są filtry koloru lub LUT');
  }
  if (options.includeLetterbox && project.settings.letterbox !== 'none') {
    reasons.push('aktywne są pasy kinowe');
  }
  if (project.settings.watermarkText?.trim()) {
    reasons.push('ustawiono znak wodny');
  }

  let refWidth = 0;
  let refHeight = 0;
  let refFps = 0;
  let refMime = '';

  for (const item of items) {
    const clip = clipMap.get(item.clipId);
    if (!clip) {
      reasons.push('brakuje pliku źródłowego');
      break;
    }
    if (clip.type !== 'video') {
      reasons.push('oś czasu zawiera zdjęcia');
      continue;
    }
    const mime = (clip.mimeType || '').toLowerCase();
    const isMp4 = mime.includes('mp4') || /\.mp4$/i.test(clip.name) || /\.m4v$/i.test(clip.name);
    if (!isMp4) {
      reasons.push('klipy nie są w formacie MP4');
    }
    if (refMime && mime && refMime !== mime) {
      reasons.push('klipy mają różne kodeki/formaty');
    } else if (!refMime && mime) {
      refMime = mime;
    }

    if (refWidth === 0) {
      refWidth = clip.width || 0;
      refHeight = clip.height || 0;
      refFps = Math.round(clip.fps || 0);
    } else {
      if (clip.width !== refWidth || clip.height !== refHeight) {
        reasons.push('klipy mają różne rozdzielczości');
      }
      if (Math.abs(Math.round(clip.fps || 0) - refFps) > 1) {
        reasons.push('klipy mają różny klatkaż (FPS)');
      }
    }

    if (
      refWidth > 0 &&
      (Math.abs(refWidth - targetDims.width) > 4 || Math.abs(refHeight - targetDims.height) > 4)
    ) {
      reasons.push('rozdzielczość klipu różni się od profilu eksportu');
    }
    if (refFps > 0 && Math.abs(refFps - options.fps) > 1) {
      reasons.push('FPS klipu różni się od wybranego profilu');
    }

    if (Math.abs((item.speed || 1) - 1) > 0.01) {
      reasons.push('zmieniono prędkość klipu');
    }
    if (item.rotation) {
      reasons.push('klip jest obrócony');
    }
    if (
      item.transitionIn !== 'cut' ||
      item.transitionOut !== 'cut'
    ) {
      reasons.push('projekt zawiera przejścia');
    }
    if (item.titleCard?.enabled || item.outroCard?.enabled) {
      reasons.push('projekt zawiera karty tytułowe');
    }
    if (hasNonNeutralColorAdjustments(item.colorAdjustments)) {
      reasons.push('klip ma korekcję kolorów');
    }
    if (item.muted) {
      reasons.push('jeden z klipów jest wyciszony');
    }
    if (item.kenBurns && item.kenBurns !== 'none') {
      reasons.push('klip ma animację kadru');
    }
    if (Math.abs((item.scale || 1) - 1) > 0.01 || item.panX || item.panY) {
      reasons.push('zmieniono powiększenie lub kadr klipu');
    }
  }

  const uniqueReasons = Array.from(new Set(reasons));
  if (uniqueReasons.length > 0) {
    return {
      eligible: false,
      reasons: uniqueReasons,
      primaryReason: `Wyłączone: ${uniqueReasons.slice(0, 2).join(' oraz ')}.`
    };
  }
  return { eligible: true, reasons: [] };
}

interface Mp4Box {
  type: string;
  start: number;
  dataStart: number;
  end: number;
}

interface ParsedMp4Sample {
  data: Uint8Array;
  timestampUs: number;
  durationUs: number;
  isKey: boolean;
}

interface ParsedMp4Track {
  handler: 'vide' | 'soun';
  codec: string;
  timescale: number;
  description?: Uint8Array;
  width?: number;
  height?: number;
  sampleRate?: number;
  channelCount?: number;
  samples: ParsedMp4Sample[];
  hasCttsOffset: boolean;
}

function readFourCC(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset],
    bytes[offset + 1],
    bytes[offset + 2],
    bytes[offset + 3]
  );
}

function parseBoxes(view: DataView, bytes: Uint8Array, start: number, end: number): Mp4Box[] {
  const boxes: Mp4Box[] = [];
  let cursor = start;
  while (cursor + 8 <= end) {
    let size = view.getUint32(cursor, false);
    const type = readFourCC(bytes, cursor + 4);
    let headerSize = 8;
    if (size === 1) {
      if (cursor + 16 > end) break;
      const hi = view.getUint32(cursor + 8, false);
      const lo = view.getUint32(cursor + 12, false);
      size = hi * 0x100000000 + lo;
      headerSize = 16;
    } else if (size === 0) {
      size = end - cursor;
    }
    if (size < headerSize || cursor + size > end) break;
    boxes.push({
      type,
      start: cursor,
      dataStart: cursor + headerSize,
      end: cursor + size
    });
    cursor += size;
  }
  return boxes;
}

function findBox(view: DataView, bytes: Uint8Array, start: number, end: number, type: string): Mp4Box | null {
  return parseBoxes(view, bytes, start, end).find((b) => b.type === type) || null;
}

function extractEsdsDecoderConfig(esdsData: Uint8Array): Uint8Array | undefined {
  // Scan ISO 14496-1 ES_Descriptor -> DecoderConfigDescriptor -> DecoderSpecificInfo (tag 0x05)
  let i = 4; // skip fullbox version/flags
  const readLen = (pos: number): { len: number; next: number } => {
    let len = 0;
    let p = pos;
    for (let k = 0; k < 4 && p < esdsData.length; k++) {
      const b = esdsData[p++];
      len = (len << 7) | (b & 0x7f);
      if ((b & 0x80) === 0) break;
    }
    return { len, next: p };
  };
  if (i >= esdsData.length || esdsData[i] !== 0x03) return undefined;
  i = readLen(i + 1).next + 3; // skip ES_ID + flags
  if (i >= esdsData.length || esdsData[i] !== 0x04) return undefined;
  i = readLen(i + 1).next + 13; // skip DecoderConfig fixed fields
  if (i >= esdsData.length || esdsData[i] !== 0x05) return undefined;
  const info = readLen(i + 1);
  if (info.next + info.len > esdsData.length) return undefined;
  return esdsData.slice(info.next, info.next + info.len);
}

/**
 * Lightweight ISO BMFF parser for lossless fast remuxing (AVC H.264 + AAC MP4).
 * Returns null if the MP4 uses incompatible atoms (e.g., fragmented fMP4, B-frame ctts, HEVC).
 */
export function parseSimpleMp4ForRemux(buffer: ArrayBuffer): {
  video: ParsedMp4Track;
  audio?: ParsedMp4Track;
} | null {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const topBoxes = parseBoxes(view, bytes, 0, bytes.byteLength);
  if (topBoxes.some((b) => b.type === 'moof')) {
    return null; // Fragmented MP4 requires full decode/re-encode
  }
  const moov = topBoxes.find((b) => b.type === 'moov');
  if (!moov) return null;

  const traks = parseBoxes(view, bytes, moov.dataStart, moov.end).filter((b) => b.type === 'trak');
  let videoTrack: ParsedMp4Track | null = null;
  let audioTrack: ParsedMp4Track | undefined;

  for (const trak of traks) {
    const mdia = findBox(view, bytes, trak.dataStart, trak.end, 'mdia');
    if (!mdia) continue;
    const hdlr = findBox(view, bytes, mdia.dataStart, mdia.end, 'hdlr');
    const mdhd = findBox(view, bytes, mdia.dataStart, mdia.end, 'mdhd');
    const minf = findBox(view, bytes, mdia.dataStart, mdia.end, 'minf');
    if (!hdlr || !mdhd || !minf) continue;

    const handlerType = readFourCC(bytes, hdlr.dataStart + 8);
    if (handlerType !== 'vide' && handlerType !== 'soun') continue;

    const mdhdVer = bytes[mdhd.dataStart];
    const timescale = view.getUint32(mdhd.dataStart + (mdhdVer === 1 ? 20 : 12), false);
    if (!timescale) continue;

    const stbl = findBox(view, bytes, minf.dataStart, minf.end, 'stbl');
    if (!stbl) continue;
    const stsd = findBox(view, bytes, stbl.dataStart, stbl.end, 'stsd');
    const stts = findBox(view, bytes, stbl.dataStart, stbl.end, 'stts');
    const stsz = findBox(view, bytes, stbl.dataStart, stbl.end, 'stsz');
    const stsc = findBox(view, bytes, stbl.dataStart, stbl.end, 'stsc');
    const stco = findBox(view, bytes, stbl.dataStart, stbl.end, 'stco');
    const co64 = findBox(view, bytes, stbl.dataStart, stbl.end, 'co64');
    const stss = findBox(view, bytes, stbl.dataStart, stbl.end, 'stss');
    const ctts = findBox(view, bytes, stbl.dataStart, stbl.end, 'ctts');
    if (!stsd || !stts || !stsz || !stsc || (!stco && !co64)) continue;

    // Sample description
    const entryStart = stsd.dataStart + 8;
    const entryBoxes = parseBoxes(view, bytes, entryStart, stsd.end);
    if (entryBoxes.length === 0) continue;
    const sampleEntry = entryBoxes[0];

    let description: Uint8Array | undefined;
    let width: number | undefined;
    let height: number | undefined;
    let sampleRate: number | undefined;
    let channelCount: number | undefined;

    if (handlerType === 'vide') {
      if (sampleEntry.type !== 'avc1' && sampleEntry.type !== 'avc3') {
        return null; // Only H.264 AVC supported in fast remux
      }
      width = view.getUint16(sampleEntry.dataStart + 24, false);
      height = view.getUint16(sampleEntry.dataStart + 26, false);
      const avcC = findBox(view, bytes, sampleEntry.dataStart + 78, sampleEntry.end, 'avcC');
      if (!avcC) return null;
      description = bytes.slice(avcC.dataStart, avcC.end);
    } else {
      if (sampleEntry.type !== 'mp4a') return null;
      channelCount = view.getUint16(sampleEntry.dataStart + 16, false);
      sampleRate = view.getUint32(sampleEntry.dataStart + 24, false) >>> 16;
      const esds = findBox(view, bytes, sampleEntry.dataStart + 28, sampleEntry.end, 'esds');
      if (esds) {
        description = extractEsdsDecoderConfig(bytes.slice(esds.dataStart, esds.end));
      }
    }

    // Check ctts (if present with non-zero offsets, B-frame reorder can break simple raw mux)
    let hasCttsOffset = false;
    if (ctts && handlerType === 'vide') {
      const cttsCount = view.getUint32(ctts.dataStart + 4, false);
      for (let idx = 0; idx < cttsCount; idx++) {
        const val = view.getInt32(ctts.dataStart + 8 + idx * 8 + 4, false);
        if (val !== 0) {
          hasCttsOffset = true;
          break;
        }
      }
      if (hasCttsOffset) return null;
    }

    // Sample sizes (stsz)
    const defaultSize = view.getUint32(stsz.dataStart + 4, false);
    const sampleCount = view.getUint32(stsz.dataStart + 8, false);
    if (sampleCount === 0) continue;
    const sampleSizes = new Uint32Array(sampleCount);
    if (defaultSize > 0) {
      sampleSizes.fill(defaultSize);
    } else {
      for (let i = 0; i < sampleCount; i++) {
        sampleSizes[i] = view.getUint32(stsz.dataStart + 12 + i * 4, false);
      }
    }

    // Chunk offsets (stco / co64)
    const chunkOffsets: number[] = [];
    if (stco) {
      const count = view.getUint32(stco.dataStart + 4, false);
      for (let i = 0; i < count; i++) {
        chunkOffsets.push(view.getUint32(stco.dataStart + 8 + i * 4, false));
      }
    } else if (co64) {
      const count = view.getUint32(co64.dataStart + 4, false);
      for (let i = 0; i < count; i++) {
        const hi = view.getUint32(co64.dataStart + 8 + i * 8, false);
        const lo = view.getUint32(co64.dataStart + 8 + i * 8 + 4, false);
        chunkOffsets.push(hi * 0x100000000 + lo);
      }
    }

    // Sample-to-chunk (stsc)
    const stscCount = view.getUint32(stsc.dataStart + 4, false);
    const stscEntries: Array<{ firstChunk: number; samplesPerChunk: number }> = [];
    for (let i = 0; i < stscCount; i++) {
      stscEntries.push({
        firstChunk: view.getUint32(stsc.dataStart + 8 + i * 12, false),
        samplesPerChunk: view.getUint32(stsc.dataStart + 8 + i * 12 + 4, false)
      });
    }

    const sampleOffsets = new Array<number>(sampleCount);
    let sampleIdx = 0;
    for (let c = 0; c < chunkOffsets.length && sampleIdx < sampleCount; c++) {
      const chunkNum = c + 1;
      let spc = 1;
      for (let e = 0; e < stscEntries.length; e++) {
        if (chunkNum >= stscEntries[e].firstChunk) {
          spc = stscEntries[e].samplesPerChunk;
        } else {
          break;
        }
      }
      let offset = chunkOffsets[c];
      for (let s = 0; s < spc && sampleIdx < sampleCount; s++) {
        sampleOffsets[sampleIdx] = offset;
        offset += sampleSizes[sampleIdx];
        sampleIdx++;
      }
    }

    // Decoding times (stts)
    const sttsCount = view.getUint32(stts.dataStart + 4, false);
    const sampleDurations: number[] = [];
    for (let i = 0; i < sttsCount; i++) {
      const count = view.getUint32(stts.dataStart + 8 + i * 8, false);
      const delta = view.getUint32(stts.dataStart + 8 + i * 8 + 4, false);
      for (let k = 0; k < count && sampleDurations.length < sampleCount; k++) {
        sampleDurations.push(delta);
      }
    }

    // Keyframes (stss)
    const syncSet = new Set<number>();
    if (stss) {
      const count = view.getUint32(stss.dataStart + 4, false);
      for (let i = 0; i < count; i++) {
        syncSet.add(view.getUint32(stss.dataStart + 8 + i * 4, false) - 1);
      }
    }

    const samples: ParsedMp4Sample[] = [];
    let dts = 0;
    for (let i = 0; i < sampleCount; i++) {
      const off = sampleOffsets[i];
      const len = sampleSizes[i];
      if (!Number.isFinite(off) || off + len > bytes.byteLength) return null;
      const dur = sampleDurations[i] ?? 0;
      samples.push({
        data: bytes.slice(off, off + len),
        timestampUs: Math.round((dts * 1_000_000) / timescale),
        durationUs: Math.max(1, Math.round((dur * 1_000_000) / timescale)),
        isKey: handlerType === 'soun' || (stss ? syncSet.has(i) : true)
      });
      dts += dur;
    }

    const parsedTrack: ParsedMp4Track = {
      handler: handlerType,
      codec: sampleEntry.type,
      timescale,
      description,
      width,
      height,
      sampleRate,
      channelCount,
      samples,
      hasCttsOffset
    };

    if (handlerType === 'vide' && !videoTrack) videoTrack = parsedTrack;
    if (handlerType === 'soun' && !audioTrack) audioTrack = parsedTrack;
  }

  if (!videoTrack || videoTrack.samples.length === 0) return null;
  return { video: videoTrack, audio: audioTrack };
}

function bytesEqual(a?: Uint8Array, b?: Uint8Array): boolean {
  if (!a && !b) return true;
  if (!a || !b || a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Attempts lossless "Tryb Błysk" remuxing using the existing `mp4-muxer`.
 * Automatically returns `{ status: 'fallback', reason }` whenever atoms or codecs
 * differ, so the caller cleanly falls back to WebCodecs without failing the export.
 */
export async function tryFastRemuxProject(
  project: ProjectState,
  options: FastRemuxOptions
): Promise<FastRemuxAttemptResult> {
  const eligibility = checkFastRemuxEligibility(project, options);
  if (!eligibility.eligible) {
    return {
      status: 'fallback',
      reason: eligibility.primaryReason || 'Projekt wymaga ponownego renderowania.'
    };
  }

  const sortedItems = [...project.timelineItems].sort((a, b) => a.timelineStart - b.timelineStart);
  const clipMap = new Map(project.mediaLibrary.map((c) => [c.id, c]));
  const totalDuration = getTotalTimelineDuration(sortedItems);
  const targetDims = computeExportDimensions(options.resolution, project.settings.aspectRatio);

  options.onProgress?.(6, 'Tryb Błysk: analiza struktury atomów MP4...');
  options.onTelemetry?.({
    pct: 6,
    statusLabel: 'Tryb Błysk: analiza struktury atomów MP4...',
    acceleration: 'remux'
  });

  const parsedByClipId = new Map<string, NonNullable<ReturnType<typeof parseSimpleMp4ForRemux>>>();
  let estimatedTotalBytes = 0;

  for (const item of sortedItems) {
    if (options.signal?.aborted) throw new Error('Eksport został anulowany.');
    const clip = clipMap.get(item.clipId);
    if (!clip?.objectUrl) {
      return { status: 'fallback', reason: 'Brak bezpośredniego dostępu do pliku źródłowego.' };
    }
    if (parsedByClipId.has(clip.id)) continue;

    try {
      const resp = await fetch(clip.objectUrl, { signal: options.signal });
      if (!resp.ok) {
        return { status: 'fallback', reason: 'Nie udało się odczytać pliku do Trybu Błysk.' };
      }
      const arr = await resp.arrayBuffer();
      estimatedTotalBytes += arr.byteLength;
      const parsed = parseSimpleMp4ForRemux(arr);
      if (!parsed) {
        return {
          status: 'fallback',
          reason: 'Niezgodna struktura atomów MP4 — przełączono na WebCodecs.'
        };
      }
      parsedByClipId.set(clip.id, parsed);
    } catch (err) {
      if (options.signal?.aborted) throw new Error('Eksport został anulowany.');
      return {
        status: 'fallback',
        reason: 'Nie udało się sparsować pliku MP4 — przełączono na WebCodecs.'
      };
    }
  }

  const firstParsed = parsedByClipId.get(sortedItems[0].clipId);
  if (!firstParsed) {
    return { status: 'fallback', reason: 'Brak danych wideo do szybkiego łączenia.' };
  }

  // Verify identical codec configs across all clips before muxing
  for (const [, parsed] of parsedByClipId) {
    if (
      parsed.video.codec !== firstParsed.video.codec ||
      parsed.video.width !== firstParsed.video.width ||
      parsed.video.height !== firstParsed.video.height ||
      !bytesEqual(parsed.video.description, firstParsed.video.description)
    ) {
      return {
        status: 'fallback',
        reason: 'Różne parametry strumieni H.264 — przełączono na WebCodecs.'
      };
    }
    if (Boolean(parsed.audio) !== Boolean(firstParsed.audio)) {
      return {
        status: 'fallback',
        reason: 'Niespójne ścieżki dźwiękowe w klipach — przełączono na WebCodecs.'
      };
    }
    if (
      parsed.audio &&
      firstParsed.audio &&
      (parsed.audio.sampleRate !== firstParsed.audio.sampleRate ||
        parsed.audio.channelCount !== firstParsed.audio.channelCount ||
        !bytesEqual(parsed.audio.description, firstParsed.audio.description))
    ) {
      return {
        status: 'fallback',
        reason: 'Różne parametry audio AAC — przełączono na WebCodecs.'
      };
    }
  }

  const fastStartMode = selectFastStartMode(estimatedTotalBytes);
  const managed = await createManagedMp4Muxer({
    width: firstParsed.video.width || targetDims.width,
    height: firstParsed.video.height || targetDims.height,
    fps: options.fps,
    hasAudio: Boolean(firstParsed.audio),
    preferredFastStartMode: fastStartMode
  });

  const videoMeta: EncodedVideoChunkMetadata = {
    decoderConfig: {
      codec: firstParsed.video.codec === 'avc3' ? 'avc3.64002A' : 'avc1.64002A',
      codedWidth: firstParsed.video.width || targetDims.width,
      codedHeight: firstParsed.video.height || targetDims.height,
      ...(firstParsed.video.description ? { description: firstParsed.video.description } : {})
    }
  };
  const audioMeta: EncodedAudioChunkMetadata | undefined = firstParsed.audio
    ? {
        decoderConfig: {
          codec: 'mp4a.40.2',
          numberOfChannels: firstParsed.audio.channelCount || 2,
          sampleRate: firstParsed.audio.sampleRate || 48_000,
          ...(firstParsed.audio.description ? { description: firstParsed.audio.description } : {})
        }
      }
    : undefined;

  let videoOffsetUs = 0;
  let audioOffsetUs = 0;

  try {
    for (let i = 0; i < sortedItems.length; i++) {
      if (options.signal?.aborted) throw new Error('Eksport został anulowany.');
      const item = sortedItems[i];
      const parsed = parsedByClipId.get(item.clipId)!;
      const startUs = Math.max(0, Math.round(item.sourceStart * 1_000_000));
      const endUs = Math.round((item.sourceStart + item.duration) * 1_000_000);

      // Snap cut start strictly to a keyframe within 0.25s; otherwise fall back to WebCodecs for exact cut
      let firstKeyIdx = parsed.video.samples.findIndex(
        (s) => s.timestampUs >= startUs && s.isKey
      );
      if (firstKeyIdx < 0) firstKeyIdx = 0;
      if (startUs > 150_000 && Math.abs(parsed.video.samples[firstKeyIdx].timestampUs - startUs) > 250_000) {
        await managed.abortCleanup();
        return {
          status: 'fallback',
          reason: 'Punkt cięcia wypada między klatkami kluczowymi — przełączono na WebCodecs.'
        };
      }

      const clipBaseUs = parsed.video.samples[firstKeyIdx].timestampUs;
      let lastVideoEndUs = 0;
      for (let s = firstKeyIdx; s < parsed.video.samples.length; s++) {
        const sample = parsed.video.samples[s];
        if (sample.timestampUs > endUs + 50_000) break;
        const relTs = Math.max(0, sample.timestampUs - clipBaseUs);
        managed.muxer.addVideoChunkRaw(
          sample.data,
          sample.isKey ? 'key' : 'delta',
          videoOffsetUs + relTs,
          sample.durationUs,
          i === 0 && s === firstKeyIdx ? videoMeta : undefined
        );
        lastVideoEndUs = Math.max(lastVideoEndUs, relTs + sample.durationUs);
      }

      if (parsed.audio && audioMeta) {
        let lastAudioEndUs = 0;
        let wroteAudioMeta = i > 0;
        for (const aSample of parsed.audio.samples) {
          if (aSample.timestampUs < clipBaseUs - 40_000) continue;
          if (aSample.timestampUs > endUs + 50_000) break;
          const relTs = Math.max(0, aSample.timestampUs - clipBaseUs);
          managed.muxer.addAudioChunkRaw(
            aSample.data,
            'key',
            audioOffsetUs + relTs,
            aSample.durationUs,
            !wroteAudioMeta ? audioMeta : undefined
          );
          wroteAudioMeta = true;
          lastAudioEndUs = Math.max(lastAudioEndUs, relTs + aSample.durationUs);
        }
        audioOffsetUs += Math.max(lastAudioEndUs, lastVideoEndUs);
      }
      videoOffsetUs += lastVideoEndUs;

      const pct = Math.min(92, Math.round(15 + ((i + 1) / sortedItems.length) * 77));
      const label = `Tryb Błysk: bezstratne łączenie klipu ${i + 1}/${sortedItems.length}...`;
      options.onProgress?.(pct, label);
      options.onTelemetry?.({
        pct,
        statusLabel: label,
        bytesWritten: managed.getBytesWritten(),
        fastStartMode: managed.fastStartMode,
        acceleration: 'remux'
      });
    }

    const blob = await managed.finalizeToBlob();
    if (blob.size === 0) {
      await managed.abortCleanup();
      return { status: 'fallback', reason: 'Pusty wynik remuxera — przełączono na WebCodecs.' };
    }
    const blobUrl = URL.createObjectURL(blob);
    options.onProgress?.(100, 'Eksport bezstratny (Tryb Błysk) zakończony');
    options.onTelemetry?.({
      pct: 100,
      statusLabel: 'Eksport bezstratny (Tryb Błysk) zakończony',
      bytesWritten: blob.size,
      fastStartMode: managed.fastStartMode,
      acceleration: 'remux'
    });
    return {
      status: 'success',
      blob,
      blobUrl,
      width: firstParsed.video.width || targetDims.width,
      height: firstParsed.video.height || targetDims.height,
      durationSec: totalDuration,
      fastStartMode: managed.fastStartMode,
      opfsTempKey: managed.opfsTempKey
    };
  } catch (err) {
    await managed.abortCleanup();
    if (options.signal?.aborted) throw new Error('Eksport został anulowany.');
    return {
      status: 'fallback',
      reason: 'Niezgodna struktura atomów MP4 — przełączono na WebCodecs.'
    };
  }
}
