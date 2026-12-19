export interface ResumableChunkRange {
  start: number;
  endExclusive: number;
  endInclusive: number;
  contentRange: string;
}

export const DRIVE_RESUMABLE_CHUNK_BYTES = 8 * 1024 * 1024;
const DRIVE_RESUMABLE_ALIGNMENT_BYTES = 256 * 1024;

/** Builds aligned byte ranges; only the final chunk may be shorter than 256 KiB. */
export function createResumableChunkRange(
  start: number,
  totalBytes: number,
  chunkSize = DRIVE_RESUMABLE_CHUNK_BYTES
): ResumableChunkRange | null {
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(totalBytes) ||
    !Number.isSafeInteger(chunkSize) ||
    totalBytes <= 0 ||
    start < 0 ||
    start >= totalBytes ||
    chunkSize < DRIVE_RESUMABLE_ALIGNMENT_BYTES ||
    chunkSize % DRIVE_RESUMABLE_ALIGNMENT_BYTES !== 0
  ) {
    return null;
  }

  const endExclusive = Math.min(totalBytes, start + chunkSize);
  if (endExclusive <= start) return null;
  const endInclusive = endExclusive - 1;

  return {
    start,
    endExclusive,
    endInclusive,
    contentRange: `bytes ${start}-${endInclusive}/${totalBytes}`
  };
}

/**
 * Parses the Drive resumable-session Range response (for example "bytes=0-8388607").
 * Returns the next byte offset, never beyond the total payload size.
 */
export function parseResumableRange(rangeHeader: string | null, totalBytes: number): number {
  if (!Number.isSafeInteger(totalBytes) || totalBytes <= 0 || !rangeHeader) return 0;
  const match = rangeHeader.trim().match(/^bytes=0-(\d+)$/i);
  if (!match) return 0;
  const lastReceivedByte = Number(match[1]);
  if (!Number.isSafeInteger(lastReceivedByte) || lastReceivedByte < 0) return 0;
  return Math.min(totalBytes, lastReceivedByte + 1);
}

export function isRetryableDriveUploadStatus(status: number, message = ''): boolean {
  const lowerMessage = message.toLowerCase();
  const isRateLimited =
    status === 403 &&
    /ratelimit|rate.?limit|user.?rate.?limit|quota/.test(lowerMessage);
  return status === 408 || status === 409 || status === 429 || status >= 500 || isRateLimited;
}
