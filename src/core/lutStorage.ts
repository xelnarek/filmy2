import { opfsDeleteBlob, opfsReadBlob, opfsWriteBlob } from './opfsStore.ts';
import { studioStorage } from './storage.ts';
import { parseCubeLut, type ParsedCubeLut } from './lutParser.ts';

const IDB_LUT_PREFIX = 'kapi_lut_';
const parsedCache = new Map<string, ParsedCubeLut>();

/**
 * Stores raw `.cube` LUT text strictly on the local device (OPFS first, IndexedDB fallback).
 * Never pushes raw LUT payloads to Firestore.
 */
export async function saveLocalLutFile(id: string, rawCubeText: string): Promise<void> {
  const safeId = id.trim();
  if (!safeId) return;
  const blob = new Blob([rawCubeText], { type: 'text/plain;charset=utf-8' });
  try {
    const wroteOpfs = await opfsWriteBlob('luts', safeId, blob, {
      purposeLabel: 'zapisu pliku LUT (.cube)'
    });
    if (wroteOpfs) return;
  } catch {
    // Fall back to IndexedDB cleanly if OPFS quota/write refuses
  }
  await studioStorage.saveMediaBlob(`${IDB_LUT_PREFIX}${safeId}`, blob);
}

/**
 * Loads raw `.cube` LUT text from local OPFS or IndexedDB fallback.
 * Returns null if the LUT file is absent on this device (e.g. project opened from cloud sync).
 */
export async function loadLocalLutFile(id: string): Promise<string | null> {
  const safeId = id.trim();
  if (!safeId) return null;
  try {
    const opfsBlob = await opfsReadBlob('luts', safeId);
    if (opfsBlob) return await opfsBlob.text();
  } catch {
    // continue to IndexedDB fallback
  }
  try {
    const idbBlob = await studioStorage.getMediaBlob(`${IDB_LUT_PREFIX}${safeId}`);
    if (idbBlob) return await idbBlob.text();
  } catch {
    // missing locally
  }
  return null;
}

/**
 * Loads and caches a parsed `ParsedCubeLut` locally by ID (and optional expected hash).
 */
export async function loadParsedLocalLut(
  id: string,
  expectedHash?: string
): Promise<ParsedCubeLut | null> {
  const cacheKey = `${id}:${expectedHash || ''}`;
  const cached = parsedCache.get(cacheKey);
  if (cached) return cached;

  const raw = await loadLocalLutFile(id);
  if (!raw) return null;
  try {
    const parsed = parseCubeLut(raw);
    if (expectedHash && parsed.hash !== expectedHash) {
      // File changed or mismatch — still return parsed LUT under its real hash
      parsedCache.set(`${id}:${parsed.hash}`, parsed);
      return parsed;
    }
    parsedCache.set(cacheKey, parsed);
    return parsed;
  } catch {
    return null;
  }
}

export function primeParsedLutCache(id: string, lut: ParsedCubeLut): void {
  parsedCache.set(`${id}:${lut.hash}`, lut);
}

export async function deleteLocalLutFile(id: string): Promise<void> {
  const safeId = id.trim();
  if (!safeId) return;
  for (const key of Array.from(parsedCache.keys())) {
    if (key.startsWith(`${safeId}:`)) parsedCache.delete(key);
  }
  await opfsDeleteBlob('luts', safeId).catch(() => {});
  await studioStorage.deleteMediaBlob(`${IDB_LUT_PREFIX}${safeId}`).catch(() => {});
}
