import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeApiBaseUrl, resolveApiUrl } from './apiClient.ts';

test('keeps same-origin API routing when no backend URL is configured', () => {
  assert.equal(resolveApiUrl('/api/health', ''), '/api/health');
});

test('routes API calls to a separate HTTPS backend', () => {
  assert.equal(
    resolveApiUrl('/api/capabilities', 'https://kapi-api-123.europe-central2.run.app/'),
    'https://kapi-api-123.europe-central2.run.app/api/capabilities'
  );
});

test('preserves an optional backend path prefix', () => {
  assert.equal(
    resolveApiUrl('api/health', 'https://example.com/kapi'),
    'https://example.com/kapi/api/health'
  );
});

test('normalizes trailing slashes without changing the configured origin', () => {
  assert.equal(
    normalizeApiBaseUrl('https://example.com/backend///'),
    'https://example.com/backend'
  );
});

test('rejects unsafe and malformed backend URLs', () => {
  assert.throws(() => normalizeApiBaseUrl('javascript:alert(1)'));
  assert.throws(() => normalizeApiBaseUrl('https://user:pass@example.com'));
  assert.throws(() => normalizeApiBaseUrl('not-a-url'));
});

test('rejects non-API paths', () => {
  assert.throws(() => resolveApiUrl('/assets/app.js', 'https://example.com'));
});
