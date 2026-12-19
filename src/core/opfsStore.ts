export type OpfsNamespace = 'media' | 'proxies' | 'luts';

const ROOT_DIR_NAME = 'kapi_studio';
const KEY_PREFIX = 'k_';
const DEFAULT_QUOTA_BUFFER_BYTES = 16 * 1024 * 1024; // 16 MB safety headroom

export interface StorageQuotaCheck {
  ok: boolean;
  usageBytes: number | null;
  quotaBytes: number | null;
  availableBytes: number | null;
  requiredBytes: number;
  message?: string;
}

export class StorageQuotaError extends Error {
  readonly requiredBytes: number;
  readonly availableBytes: number | null;

  constructor(message: string, requiredBytes: number, availableBytes: number | null) {
    super(message);
    this.name = 'StorageQuotaError';
    this.requiredBytes = requiredBytes;
    this.availableBytes = availableBytes;
  }
}

export function formatMegabytesPl(bytes: number): string {
  const safe = Math.max(0, bytes);
  const mb = safe / (1024 * 1024);
  if (mb >= 1024) {
    return `${(mb / 1024).toFixed(2).replace('.', ',')} GB`;
  }
  if (mb >= 10) {
    return `${Math.round(mb)} MB`;
  }
  if (mb >= 1) {
    return `${mb.toFixed(1).replace('.', ',')} MB`;
  }
  return `${Math.max(1, Math.round(safe / 1024))} KB`;
}

/**
 * Lossless, filesystem-safe encoding for OPFS filenames.
 * Every character outside [a-zA-Z0-9_-] is encoded as ~XXXX (UTF-16 hex),
 * preventing path traversal, reserved chars, or collisions.
 */
export function encodeOpfsKey(id: string): string {
  let out = KEY_PREFIX;
  for (let i = 0; i < id.length; i += 1) {
    const code = id.charCodeAt(i);
    const ch = id[i];
    if (
      (code >= 48 && code <= 57) || // 0-9
      (code >= 65 && code <= 90) || // A-Z
      (code >= 97 && code <= 122) || // a-z
      ch === '_' ||
      ch === '-'
    ) {
      out += ch;
    } else {
      out += `~${code.toString(16).padStart(4, '0')}`;
    }
  }
  return out;
}

export function decodeOpfsKey(fileName: string): string | null {
  if (!fileName.startsWith(KEY_PREFIX)) return null;
  const raw = fileName.slice(KEY_PREFIX.length);
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    if (raw[i] === '~') {
      const hex = raw.slice(i + 1, i + 5);
      if (hex.length !== 4 || !/^[0-9a-fA-F]{4}$/.test(hex)) return null;
      out += String.fromCharCode(parseInt(hex, 16));
      i += 4;
    } else {
      out += raw[i];
    }
  }
  return out;
}

export function isOpfsSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.storage?.getDirectory === 'function'
  );
}

/**
 * Checks whether the browser has enough estimated storage quota for a write
 * (e.g. a large 4K video file or uncached Whisper model weights).
 */
export async function checkStorageQuota(
  requiredBytes: number,
  options: { bufferBytes?: number; purposeLabel?: string } = {}
): Promise<StorageQuotaCheck> {
  const safeRequired = Math.max(0, Math.round(requiredBytes));
  const bufferBytes = options.bufferBytes ?? DEFAULT_QUOTA_BUFFER_BYTES;
  const purposeLabel = options.purposeLabel || 'zapisu pliku';

  if (typeof navigator === 'undefined' || typeof navigator.storage?.estimate !== 'function') {
    return {
      ok: true,
      usageBytes: null,
      quotaBytes: null,
      availableBytes: null,
      requiredBytes: safeRequired
    };
  }

  try {
    const estimate = await navigator.storage.estimate();
    const usageBytes = typeof estimate.usage === 'number' ? estimate.usage : null;
    const quotaBytes = typeof estimate.quota === 'number' ? estimate.quota : null;

    if (usageBytes === null || quotaBytes === null || quotaBytes <= 0) {
      return {
        ok: true,
        usageBytes,
        quotaBytes,
        availableBytes: null,
        requiredBytes: safeRequired
      };
    }

    const availableBytes = Math.max(0, quotaBytes - usageBytes);
    const neededWithBuffer = safeRequired + Math.max(0, bufferBytes);
    if (safeRequired > 0 && availableBytes < neededWithBuffer) {
      return {
        ok: false,
        usageBytes,
        quotaBytes,
        availableBytes,
        requiredBytes: safeRequired,
        message: `Brakuje miejsca w pamięci przeglądarki do ${purposeLabel} (wymagane ok. ${formatMegabytesPl(
          safeRequired
        )}, dostępne ok. ${formatMegabytesPl(
          availableBytes
        )}). Usuń nieużywane klipy lub wyczyść dane aplikacji.`
      };
    }

    return {
      ok: true,
      usageBytes,
      quotaBytes,
      availableBytes,
      requiredBytes: safeRequired
    };
  } catch {
    return {
      ok: true,
      usageBytes: null,
      quotaBytes: null,
      availableBytes: null,
      requiredBytes: safeRequired
    };
  }
}

async function getNamespaceDirectory(
  namespace: OpfsNamespace,
  create: boolean
): Promise<FileSystemDirectoryHandle | null> {
  if (!isOpfsSupported()) return null;
  try {
    const opfsRoot = await navigator.storage.getDirectory();
    const appDir = await opfsRoot.getDirectoryHandle(ROOT_DIR_NAME, { create });
    return await appDir.getDirectoryHandle(namespace, { create });
  } catch (err) {
    if (!create && isNotFoundError(err)) return null;
    return null;
  }
}

function isNotFoundError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'name' in err &&
    (err as { name?: string }).name === 'NotFoundError'
  );
}

function isQuotaExceededError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'name' in err &&
    (err as { name?: string }).name === 'QuotaExceededError'
  );
}

/**
 * Streams a Blob/File into OPFS without copying the entire payload into RAM.
 * Returns `true` on success, `false` if OPFS is unavailable so callers can
 * transparently fall back to IndexedDB. Throws StorageQuotaError when out of space.
 */
export async function opfsWriteBlob(
  namespace: OpfsNamespace,
  id: string,
  blob: Blob,
  options: { skipQuotaCheck?: boolean; purposeLabel?: string } = {}
): Promise<boolean> {
  if (!isOpfsSupported()) return false;

  if (!options.skipQuotaCheck && blob.size > 0) {
    const check = await checkStorageQuota(blob.size, {
      purposeLabel:
        options.purposeLabel ||
        (namespace === 'proxies' ? 'utworzenia kopii proxy' : 'zapisu pliku wideo/audio')
    });
    if (!check.ok) {
      throw new StorageQuotaError(
        check.message || 'Brakuje miejsca w pamięci przeglądarki.',
        blob.size,
        check.availableBytes
      );
    }
  }

  const dir = await getNamespaceDirectory(namespace, true);
  if (!dir) return false;

  const fileName = encodeOpfsKey(id);
  let writable: FileSystemWritableFileStream | null = null;
  // OPFS commits writes when the writable stream closes. Until then an existing
  // file remains the last known-good copy and must never be removed on failure.
  // We only clean up the directory entry when this operation confirmed it was new.
  let confirmedAbsentBeforeWrite = false;
  try {
    try {
      await dir.getFileHandle(fileName);
    } catch (error) {
      if (!isNotFoundError(error)) throw error;
      confirmedAbsentBeforeWrite = true;
    }

    const fileHandle = await dir.getFileHandle(fileName, { create: true });
    if (typeof fileHandle.createWritable !== 'function') {
      if (confirmedAbsentBeforeWrite) {
        await dir.removeEntry(fileName).catch(() => undefined);
      }
      return false;
    }
    writable = await fileHandle.createWritable();
    if (
      typeof blob.stream === 'function' &&
      typeof WritableStream !== 'undefined' &&
      writable instanceof WritableStream
    ) {
      await blob.stream().pipeTo(writable);
      writable = null;
    } else {
      await writable.write(blob);
      await writable.close();
      writable = null;
    }
    return true;
  } catch (err) {
    if (writable) {
      try {
        await writable.abort();
      } catch {
        // ignore abort error
      }
    }
    // Never delete a previously committed source file when a replacement fails.
    // A newly created entry can be removed because no valid file existed before.
    if (confirmedAbsentBeforeWrite) {
      try {
        await dir.removeEntry(fileName);
      } catch {
        // ignore cleanup error
      }
    }
    if (isQuotaExceededError(err)) {
      throw new StorageQuotaError(
        `Brakuje miejsca w pamięci przeglądarki (plik ma ok. ${formatMegabytesPl(
          blob.size
        )}). Usuń nieużywane klipy lub zwolnij pamięć urządzenia.`,
        blob.size,
        null
      );
    }
    return false;
  }
}

/**
 * Reads a Blob/File lazily from OPFS (disk-backed File reference, no full RAM copy).
 * Returns null if not stored in OPFS or if OPFS is unsupported.
 */
export async function opfsReadBlob(
  namespace: OpfsNamespace,
  id: string
): Promise<Blob | null> {
  const dir = await getNamespaceDirectory(namespace, false);
  if (!dir) return null;
  try {
    const fileHandle = await dir.getFileHandle(encodeOpfsKey(id));
    const file = await fileHandle.getFile();
    return file && file.size > 0 ? file : null;
  } catch {
    return null;
  }
}

export async function opfsHasBlob(namespace: OpfsNamespace, id: string): Promise<boolean> {
  const dir = await getNamespaceDirectory(namespace, false);
  if (!dir) return false;
  try {
    await dir.getFileHandle(encodeOpfsKey(id));
    return true;
  } catch {
    return false;
  }
}

export async function opfsDeleteBlob(namespace: OpfsNamespace, id: string): Promise<void> {
  const dir = await getNamespaceDirectory(namespace, false);
  if (!dir) return;
  try {
    await dir.removeEntry(encodeOpfsKey(id));
  } catch {
    // Missing entries are fine to ignore.
  }
}

export async function opfsListKeys(namespace: OpfsNamespace): Promise<string[]> {
  const dir = await getNamespaceDirectory(namespace, false);
  if (!dir) return [];
  const keys: string[] = [];
  try {
    const iterable = dir as FileSystemDirectoryHandle & {
      keys?: () => AsyncIterableIterator<string>;
      entries?: () => AsyncIterableIterator<[string, FileSystemHandle]>;
    };
    if (typeof iterable.keys === 'function') {
      for await (const name of iterable.keys()) {
        const decoded = decodeOpfsKey(name);
        if (decoded !== null) keys.push(decoded);
      }
    } else if (typeof iterable.entries === 'function') {
      for await (const [name] of iterable.entries()) {
        const decoded = decodeOpfsKey(name);
        if (decoded !== null) keys.push(decoded);
      }
    }
  } catch {
    return keys;
  }
  return keys;
}

export async function opfsClearNamespace(namespace: OpfsNamespace): Promise<void> {
  const dir = await getNamespaceDirectory(namespace, false);
  if (!dir) return;
  try {
    const iterable = dir as FileSystemDirectoryHandle & {
      keys?: () => AsyncIterableIterator<string>;
      entries?: () => AsyncIterableIterator<[string, FileSystemHandle]>;
    };
    const names: string[] = [];
    if (typeof iterable.keys === 'function') {
      for await (const name of iterable.keys()) names.push(name);
    } else if (typeof iterable.entries === 'function') {
      for await (const [name] of iterable.entries()) names.push(name);
    }
    await Promise.all(names.map((name) => dir.removeEntry(name).catch(() => undefined)));
  } catch {
    // Ignore cleanup errors on unavailable OPFS.
  }
}

export async function opfsGetNamespaceStats(
  namespace: OpfsNamespace
): Promise<{ count: number; totalBytes: number }> {
  const dir = await getNamespaceDirectory(namespace, false);
  if (!dir) return { count: 0, totalBytes: 0 };
  let count = 0;
  let totalBytes = 0;
  try {
    const iterable = dir as FileSystemDirectoryHandle & {
      values?: () => AsyncIterableIterator<FileSystemHandle>;
      entries?: () => AsyncIterableIterator<[string, FileSystemHandle]>;
    };
    const handles: FileSystemHandle[] = [];
    if (typeof iterable.values === 'function') {
      for await (const h of iterable.values()) handles.push(h);
    } else if (typeof iterable.entries === 'function') {
      for await (const [, h] of iterable.entries()) handles.push(h);
    }
    for (const handle of handles) {
      if (handle.kind === 'file') {
        try {
          const f = await (handle as FileSystemFileHandle).getFile();
          count += 1;
          totalBytes += f.size;
        } catch {
          // ignore unreadable entry
        }
      }
    }
  } catch {
    return { count, totalBytes };
  }
  return { count, totalBytes };
}
