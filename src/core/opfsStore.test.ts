import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkStorageQuota,
  decodeOpfsKey,
  encodeOpfsKey,
  opfsClearNamespace,
  opfsDeleteBlob,
  opfsGetNamespaceStats,
  opfsListKeys,
  opfsReadBlob,
  opfsWriteBlob,
  StorageQuotaError
} from './opfsStore';
import { ensureWhisperModelStorage, WHISPER_ESTIMATED_STORAGE_BYTES } from './whisperClient';

interface MockFileEntry {
  kind: 'file';
  name: string;
  data: Uint8Array<ArrayBuffer>;
}

interface MockOpfsControls {
  failNextWrite: boolean;
}

class MockFileSystemDirectoryHandle {
  kind = 'directory' as const;
  name: string;
  private dirs = new Map<string, MockFileSystemDirectoryHandle>();
  private files = new Map<string, MockFileEntry>();

  constructor(name: string, private controls: MockOpfsControls) {
    this.name = name;
  }

  async getDirectoryHandle(name: string, options?: { create?: boolean }) {
    const existing = this.dirs.get(name);
    if (existing) return existing;
    if (!options?.create) {
      const err = new Error(`Missing dir ${name}`);
      err.name = 'NotFoundError';
      throw err;
    }
    const created = new MockFileSystemDirectoryHandle(name, this.controls);
    this.dirs.set(name, created);
    return created;
  }

  async getFileHandle(name: string, options?: { create?: boolean }) {
    const controls = this.controls;
    if (!this.files.has(name)) {
      if (!options?.create) {
        const err = new Error(`Missing file ${name}`);
        err.name = 'NotFoundError';
        throw err;
      }
      this.files.set(name, { kind: 'file', name, data: new Uint8Array(new ArrayBuffer(0)) });
    }
    const entry = this.files.get(name)!;
    return {
      kind: 'file' as const,
      name,
      async getFile() {
        return new File([entry.data], name, { type: 'application/octet-stream' });
      },
      async createWritable() {
        const chunks: Uint8Array[] = [];
        return {
          async write(chunk: Blob | Uint8Array) {
            if (controls.failNextWrite) {
              controls.failNextWrite = false;
              throw new Error('Simulated OPFS write failure');
            }
            if (chunk instanceof Uint8Array) {
              chunks.push(chunk);
            } else {
              chunks.push(new Uint8Array(await chunk.arrayBuffer()));
            }
          },
          async close() {
            const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
            const merged = new Uint8Array(total);
            let offset = 0;
            for (const c of chunks) {
              merged.set(c, offset);
              offset += c.byteLength;
            }
            entry.data = merged;
          },
          async abort() {
            chunks.length = 0;
          }
        };
      }
    };
  }

  async removeEntry(name: string) {
    if (!this.files.delete(name) && !this.dirs.delete(name)) {
      const err = new Error(`Missing entry ${name}`);
      err.name = 'NotFoundError';
      throw err;
    }
  }

  async *keys(): AsyncIterableIterator<string> {
    for (const k of this.files.keys()) yield k;
    for (const k of this.dirs.keys()) yield k;
  }

  async *values(): AsyncIterableIterator<unknown> {
    for (const name of this.files.keys()) {
      yield await this.getFileHandle(name);
    }
  }
}

async function withMockOpfs(
  options: { usage?: number; quota?: number },
  fn: (controls: MockOpfsControls) => Promise<void>
): Promise<void> {
  const prevNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const prevCaches = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  const controls: MockOpfsControls = { failNextWrite: false };
  const root = new MockFileSystemDirectoryHandle('root', controls);

  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      storage: {
        getDirectory: async () => root,
        estimate: async () => ({
          usage: options.usage ?? 0,
          quota: options.quota ?? 2 * 1024 * 1024 * 1024
        })
      }
    }
  });
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    value: {
      open: async () => ({
        keys: async () => []
      })
    }
  });

  try {
    await fn(controls);
  } finally {
    if (prevNavigator) Object.defineProperty(globalThis, 'navigator', prevNavigator);
    else Reflect.deleteProperty(globalThis, 'navigator');
    if (prevCaches) Object.defineProperty(globalThis, 'caches', prevCaches);
    else Reflect.deleteProperty(globalThis, 'caches');
  }
}

test('encodeOpfsKey / decodeOpfsKey are lossless for special characters and paths', () => {
  const samples = [
    'clip_123-abc',
    'users/abc:video 4K.mp4',
    '../escape~attempt',
    'zażółć gęślą jaźń'
  ];
  for (const id of samples) {
    const encoded = encodeOpfsKey(id);
    assert.ok(/^[a-zA-Z0-9_~-]+$/.test(encoded), `Expected safe filename, got ${encoded}`);
    assert.equal(decodeOpfsKey(encoded), id);
  }
  assert.equal(decodeOpfsKey('invalid'), null);
});

test('OPFS isolates media and proxies namespaces and supports CRUD + stats', async () => {
  await withMockOpfs({}, async () => {
    const original = new Blob(['original-4k-source']);
    const proxy = new Blob(['small-540p']);

    assert.equal(await opfsWriteBlob('media', 'clip:1', original), true);
    assert.equal(await opfsWriteBlob('proxies', 'clip:1', proxy), true);

    const readOriginal = await opfsReadBlob('media', 'clip:1');
    const readProxy = await opfsReadBlob('proxies', 'clip:1');
    assert.equal(await readOriginal?.text(), 'original-4k-source');
    assert.equal(await readProxy?.text(), 'small-540p');

    assert.deepEqual(await opfsListKeys('media'), ['clip:1']);
    assert.deepEqual(await opfsListKeys('proxies'), ['clip:1']);

    const proxyStats = await opfsGetNamespaceStats('proxies');
    assert.equal(proxyStats.count, 1);
    assert.equal(proxyStats.totalBytes, proxy.size);

    // Clearing proxies must NEVER touch original media
    await opfsClearNamespace('proxies');
    assert.equal(await opfsReadBlob('proxies', 'clip:1'), null);
    assert.equal(await (await opfsReadBlob('media', 'clip:1'))?.text(), 'original-4k-source');

    await opfsDeleteBlob('media', 'clip:1');
    assert.equal(await opfsReadBlob('media', 'clip:1'), null);
  });
});

test('failed OPFS replacement preserves the previously committed source file', async () => {
  await withMockOpfs({}, async (controls) => {
    assert.equal(await opfsWriteBlob('media', 'clip-preserve', new Blob(['original-source'])), true);

    controls.failNextWrite = true;
    assert.equal(await opfsWriteBlob('media', 'clip-preserve', new Blob(['replacement-source'])), false);

    const preserved = await opfsReadBlob('media', 'clip-preserve');
    assert.equal(await preserved?.text(), 'original-source');
    assert.deepEqual(await opfsListKeys('media'), ['clip-preserve']);
  });
});

test('failed first OPFS write removes only the newly created incomplete entry', async () => {
  await withMockOpfs({}, async (controls) => {
    controls.failNextWrite = true;
    assert.equal(await opfsWriteBlob('media', 'clip-new', new Blob(['incomplete-source'])), false);
    assert.equal(await opfsReadBlob('media', 'clip-new'), null);
    assert.deepEqual(await opfsListKeys('media'), []);
  });
});

test('OPFS and checkStorageQuota block writes with clear Polish error when out of space', async () => {
  await withMockOpfs({ usage: 900 * 1024 * 1024, quota: 950 * 1024 * 1024 }, async () => {
    const check = await checkStorageQuota(100 * 1024 * 1024, {
      purposeLabel: 'zapisu filmu 4K'
    });
    assert.equal(check.ok, false);
    assert.match(check.message || '', /Brakuje miejsca w pamięci przeglądarki/);

    const large = new Blob([new Uint8Array(60 * 1024 * 1024)]);
    await assert.rejects(
      opfsWriteBlob('media', 'huge-clip', large),
      (err: unknown) => err instanceof StorageQuotaError && /Brakuje miejsca/.test(err.message)
    );

    // Whisper Large v3 Turbo preflight blocks uncached download when disk space < ~680 MB
    await assert.rejects(
      ensureWhisperModelStorage('local_webgpu'),
      (err: unknown) =>
        err instanceof StorageQuotaError &&
        err.requiredBytes === WHISPER_ESTIMATED_STORAGE_BYTES.local_webgpu &&
        /Whisper Large v3 Turbo/.test(err.message)
    );
  });
});
