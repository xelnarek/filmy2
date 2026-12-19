export interface MediaImportIdentityFields {
  name: string;
  size: number;
  lastModified: number;
  mimeType?: string;
}

/**
 * Stable identity for repeated imports of the same local File.
 * Does not read file contents or allocate a second copy of large media.
 */
const MIME_BY_EXTENSION: Record<string, string> = {
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  m4v: 'video/x-m4v',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  wmv: 'video/x-ms-wmv',
  '3gp': 'video/3gpp',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  aac: 'audio/aac',
  flac: 'audio/flac'
};

export function getMediaImportMimeType(name: string, mimeType?: string): string {
  const declared = String(mimeType || '').trim().toLowerCase();
  if (declared) return declared;
  const extension = name.split('.').pop()?.trim().toLowerCase() || '';
  return MIME_BY_EXTENSION[extension] || (extension ? `application/x-${extension}` : 'application/octet-stream');
}

export function getMediaImportIdentity(fields: MediaImportIdentityFields): string {
  const name = fields.name.normalize('NFC').trim().toLocaleLowerCase('pl-PL');
  const size = Number(fields.size);
  const lastModified = Number(fields.lastModified);
  if (!name || !Number.isSafeInteger(size) || size < 0 || !Number.isFinite(lastModified) || lastModified < 0) {
    return '';
  }
  const mimeType = getMediaImportMimeType(fields.name, fields.mimeType);
  return [name, size, Math.floor(lastModified), mimeType].join('|');
}

export function getMediaClipImportIdentity(clip: {
  name: string;
  size: number;
  mimeType?: string;
  fileLastModified?: number;
  file?: Pick<File, 'lastModified'>;
}): string {
  const lastModified =
    typeof clip.fileLastModified === 'number'
      ? clip.fileLastModified
      : clip.file?.lastModified;
  if (typeof lastModified !== 'number') return '';
  return getMediaImportIdentity({
    name: clip.name,
    size: clip.size,
    lastModified,
    mimeType: clip.mimeType
  });
}

export function filterDuplicateImportFiles<T extends MediaImportIdentityFields>(
  files: readonly T[],
  existingIdentities: Iterable<string>
): { uniqueFiles: T[]; duplicateFiles: T[] } {
  const seen = new Set(Array.from(existingIdentities).filter(Boolean));
  const uniqueFiles: T[] = [];
  const duplicateFiles: T[] = [];

  for (const file of files) {
    const identity = getMediaImportIdentity(file);
    if (identity && seen.has(identity)) {
      duplicateFiles.push(file);
      continue;
    }
    if (identity) seen.add(identity);
    uniqueFiles.push(file);
  }

  return { uniqueFiles, duplicateFiles };
}
