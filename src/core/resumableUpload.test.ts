import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createResumableChunkRange,
  isRetryableDriveUploadStatus,
  parseResumableRange
} from './resumableUpload';

test('resumable chunk builder creates aligned byte ranges and a smaller final chunk', () => {
  const first = createResumableChunkRange(0, 20 * 1024 * 1024);
  assert.equal(first?.start, 0);
  assert.equal(first?.endExclusive, 8 * 1024 * 1024);
  assert.equal(first?.contentRange, 'bytes 0-8388607/20971520');

  const final = createResumableChunkRange(16 * 1024 * 1024, 17 * 1024 * 1024 + 19);
  assert.equal(final?.start, 16 * 1024 * 1024);
  assert.equal(final?.endExclusive, 17 * 1024 * 1024 + 19);
  assert.equal(final?.endInclusive, 17 * 1024 * 1024 + 18);
});

test('resumable chunk builder rejects invalid offsets, sizes and unaligned chunk sizes', () => {
  assert.equal(createResumableChunkRange(-1, 1000), null);
  assert.equal(createResumableChunkRange(1000, 1000), null);
  assert.equal(createResumableChunkRange(0, 1000, 128 * 1024), null);
  assert.equal(createResumableChunkRange(0, Number.POSITIVE_INFINITY), null);
});

test('resumable range parser resumes after the last byte acknowledged by Drive', () => {
  assert.equal(parseResumableRange('bytes=0-8388607', 20 * 1024 * 1024), 8 * 1024 * 1024);
  assert.equal(parseResumableRange('bytes=0-99999999', 10_000_000), 10_000_000);
  assert.equal(parseResumableRange(null, 10_000_000), 0);
  assert.equal(parseResumableRange('bytes=8-99', 10_000_000), 0);
  assert.equal(parseResumableRange('invalid', 10_000_000), 0);
});

test('Drive resumable retry policy retries only transient and rate-limit statuses', () => {
  assert.equal(isRetryableDriveUploadStatus(408), true);
  assert.equal(isRetryableDriveUploadStatus(409), true);
  assert.equal(isRetryableDriveUploadStatus(429), true);
  assert.equal(isRetryableDriveUploadStatus(503), true);
  assert.equal(isRetryableDriveUploadStatus(403, 'rateLimitExceeded'), true);
  assert.equal(isRetryableDriveUploadStatus(403, 'userRateLimitExceeded'), true);
  assert.equal(isRetryableDriveUploadStatus(403, 'insufficientFilePermissions'), false);
  assert.equal(isRetryableDriveUploadStatus(404), false);
  assert.equal(isRetryableDriveUploadStatus(401), false);
});
