import type { ProjectState } from '../types/project';
import {
  checkStorageQuota,
  isOpfsSupported,
  opfsClearNamespace,
  opfsDeleteBlob,
  opfsHasBlob,
  opfsListKeys,
  opfsReadBlob,
  opfsWriteBlob,
  StorageQuotaError
} from './opfsStore.ts';

const DB_NAME = 'kapi_studio_db_v2';
const DB_VERSION = 1;
const STORE_DRAFTS = 'project_drafts';
const STORE_BLOBS = 'media_blobs';
const LS_FALLBACK_KEY = 'kapi_studio_draft_fallback_v2';

export interface BrowserStorageInfo {
  supported: boolean;
  persistent: boolean;
  usageBytes: number | null;
  quotaBytes: number | null;
}

let persistentStorageRequest: Promise<boolean> | null = null;

/** Best-effort request to keep the app's local source files from automatic browser eviction. */
export async function requestPersistentStorage(retry = false): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.storage?.persist) return false;
  if (retry || !persistentStorageRequest) {
    persistentStorageRequest = navigator.storage.persist().catch(() => false);
  }
  return persistentStorageRequest;
}

export async function getBrowserStorageInfo(): Promise<BrowserStorageInfo> {
  if (typeof navigator === 'undefined' || !navigator.storage) {
    return { supported: false, persistent: false, usageBytes: null, quotaBytes: null };
  }

  const storage = navigator.storage;
  const supported = typeof storage.persist === 'function';
  const [estimate, persistent] = await Promise.all([
    typeof storage.estimate === 'function' ? storage.estimate().catch(() => null) : Promise.resolve(null),
    typeof storage.persisted === 'function'
      ? storage.persisted().catch(() => false)
      : Promise.resolve(false)
  ]);

  return {
    supported,
    persistent,
    usageBytes: typeof estimate?.usage === 'number' ? estimate.usage : null,
    quotaBytes: typeof estimate?.quota === 'number' ? estimate.quota : null
  };
}

class UrlRegistry {
  private activeUrls = new Set<string>();

  create(blob: Blob | File): string {
    const url = URL.createObjectURL(blob);
    this.activeUrls.add(url);
    return url;
  }

  isAlive(url?: string): boolean {
    if (!url) return false;
    if (!url.startsWith('blob:')) return true;
    return this.activeUrls.has(url);
  }

  release(url?: string): void {
    if (!url || !url.startsWith('blob:')) return;
    if (this.activeUrls.has(url)) {
      try {
        URL.revokeObjectURL(url);
      } catch {}
      this.activeUrls.delete(url);
    }
  }

  releaseAll(): void {
    this.activeUrls.forEach((url) => {
      try {
        URL.revokeObjectURL(url);
      } catch {}
    });
    this.activeUrls.clear();
  }

  getActiveCount(): number {
    return this.activeUrls.size;
  }
}

export const urlRegistry = new UrlRegistry();

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_DRAFTS)) {
          db.createObjectStore(STORE_DRAFTS);
        }
        if (!db.objectStoreNames.contains(STORE_BLOBS)) {
          db.createObjectStore(STORE_BLOBS);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function writeTransaction(
  db: IDBDatabase,
  storeName: string,
  action: (store: IDBObjectStore) => void,
  failureMessage: string
): Promise<void> {
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      action(tx.objectStore(storeName));
      tx.oncomplete = () => resolve();
      tx.onerror = () => {
        const detail = tx.error?.message;
        reject(new Error(detail ? `${failureMessage} ${detail}` : failureMessage));
      };
      tx.onabort = () => reject(new Error(failureMessage));
    } catch (error) {
      reject(
        error instanceof Error
          ? new Error(`${failureMessage} ${error.message}`)
          : new Error(failureMessage)
      );
    }
  });
}

function hasExternalMediaAssets(project: ProjectState): boolean {
  const hasLibraryAssets = project.mediaLibrary.some((clip) => !clip.isSample);
  const hasTimelineAudio = project.audioTracks.length > 0 ||
    project.sequences.some((sequence) => sequence.audioTracks.length > 0);
  return hasLibraryAssets || hasTimelineAudio;
}

/**
 * Returns every IndexedDB media-blob key referenced by one or more persisted
 * project manifests. A project copy can share the same source assets, so a blob
 * must not be deleted merely because it disappeared from the active undo history.
 */
export function collectReferencedMediaBlobIds(records: unknown[]): Set<string> {
  const ids = new Set<string>();

  const collectTracks = (tracks: unknown) => {
    if (!Array.isArray(tracks)) return;
    for (const rawTrack of tracks) {
      if (!rawTrack || typeof rawTrack !== 'object') continue;
      const track = rawTrack as { id?: unknown; mediaClipId?: unknown; sfxId?: unknown };
      if (typeof track.sfxId === 'string' && track.sfxId) continue;
      if (typeof track.id === 'string' && track.id) ids.add(track.id);
      if (typeof track.mediaClipId === 'string' && track.mediaClipId) ids.add(track.mediaClipId);
    }
  };

  for (const candidate of records) {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) continue;
    const project = candidate as {
      mediaLibrary?: unknown;
      audioTracks?: unknown;
      sequences?: unknown;
    };
    if (!Array.isArray(project.mediaLibrary)) continue;

    for (const rawClip of project.mediaLibrary) {
      if (!rawClip || typeof rawClip !== 'object') continue;
      const clip = rawClip as { id?: unknown; isSample?: unknown };
      if (clip.isSample === true) continue;
      if (typeof clip.id === 'string' && clip.id) ids.add(clip.id);
    }

    collectTracks(project.audioTracks);
    if (Array.isArray(project.sequences)) {
      for (const sequence of project.sequences) {
        if (sequence && typeof sequence === 'object') {
          collectTracks((sequence as { audioTracks?: unknown }).audioTracks);
        }
      }
    }
  }

  return ids;
}

async function deleteMediaBlobsIfUnreferenced(ids: string[]): Promise<void> {
  const uniqueIds = Array.from(new Set(ids.filter(Boolean)));
  if (uniqueIds.length === 0) return;
  const db = await openDb();
  if (!db) return;

  let toDeleteFromOpfs: string[] = [];
  try {
    await new Promise<void>((resolve, reject) => {
      let tx: IDBTransaction;
      try {
        tx = db.transaction([STORE_DRAFTS, STORE_BLOBS], 'readwrite');
        const request = tx.objectStore(STORE_DRAFTS).getAll();
        request.onsuccess = () => {
          const references = collectReferencedMediaBlobIds(request.result || []);
          const blobStore = tx.objectStore(STORE_BLOBS);
          toDeleteFromOpfs = uniqueIds.filter((id) => !references.has(id));
          for (const id of toDeleteFromOpfs) {
            blobStore.delete(id);
          }
        };
        request.onerror = () => {
          try { tx.abort(); } catch {}
        };
      } catch (error) {
        reject(error);
        return;
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Nie udało się oczyścić nieużywanych plików.'));
      tx.onabort = () => reject(tx.error || new Error('Czyszczenie nieużywanych plików zostało przerwane.'));
    });
  } finally {
    db.close();
  }

  if (toDeleteFromOpfs.length > 0 && isOpfsSupported()) {
    await Promise.all(
      toDeleteFromOpfs.flatMap((id) => [
        opfsDeleteBlob('media', id),
        opfsDeleteBlob('proxies', id)
      ])
    ).catch(() => undefined);
  }
}

async function pruneUnreferencedMediaBlobs(): Promise<void> {
  const db = await openDb();
  if (!db) return;

  let activeReferences: Set<string> | null = null;
  try {
    await new Promise<void>((resolve, reject) => {
      let tx: IDBTransaction;
      try {
        tx = db.transaction([STORE_DRAFTS, STORE_BLOBS], 'readwrite');
        const draftRequest = tx.objectStore(STORE_DRAFTS).getAll();
        const keyRequest = tx.objectStore(STORE_BLOBS).getAllKeys();
        let drafts: unknown[] | null = null;
        let keys: IDBValidKey[] | null = null;
        let pruned = false;

        const pruneWhenReady = () => {
          if (pruned || drafts === null || keys === null) return;
          pruned = true;
          const references = collectReferencedMediaBlobIds(drafts);
          activeReferences = references;
          const blobStore = tx.objectStore(STORE_BLOBS);
          for (const key of keys) {
            if (!references.has(String(key))) blobStore.delete(key);
          }
        };

        draftRequest.onsuccess = () => {
          drafts = draftRequest.result || [];
          pruneWhenReady();
        };
        keyRequest.onsuccess = () => {
          keys = keyRequest.result || [];
          pruneWhenReady();
        };
        draftRequest.onerror = () => { try { tx.abort(); } catch {} };
        keyRequest.onerror = () => { try { tx.abort(); } catch {} };
      } catch (error) {
        reject(error);
        return;
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Nie udało się uporządkować pamięci projektu.'));
      tx.onabort = () => reject(tx.error || new Error('Porządkowanie pamięci projektu zostało przerwane.'));
    });
  } finally {
    db.close();
  }

  const refs = activeReferences as Set<string> | null;
  if (refs && isOpfsSupported()) {
    const [mediaKeys, proxyKeys] = await Promise.all([
      opfsListKeys('media'),
      opfsListKeys('proxies')
    ]);
    await Promise.all([
      ...mediaKeys.filter((id) => !refs.has(id)).map((id) => opfsDeleteBlob('media', id)),
      ...proxyKeys.filter((id) => !refs.has(id)).map((id) => opfsDeleteBlob('proxies', id))
    ]).catch(() => undefined);
  }
}

function saveLocalDraftFallback(project: ProjectState): void {
  if (hasExternalMediaAssets(project)) {
    try {
      localStorage.removeItem(LS_FALLBACK_KEY);
    } catch {
      // Ignore an unavailable legacy fallback.
    }
    throw new Error(
      'Nie można trwale zapisać materiałów źródłowych, ponieważ IndexedDB jest niedostępne. Nie odświeżaj strony — pobierz kopię struktury projektu i przywróć pamięć przeglądarki.'
    );
  }

  try {
    localStorage.setItem(LS_FALLBACK_KEY, JSON.stringify(project));
  } catch {
    throw new Error(
      'Nie udało się zapisać projektu. Przeglądarka odrzuciła zapis pamięci lokalnej (brak miejsca lub blokada danych).'
    );
  }
}

export const studioStorage = {
  async saveProjectDraft(project: ProjectState): Promise<void> {
    if (hasExternalMediaAssets(project)) await requestPersistentStorage();
    const db = await openDb();
    if (!db) {
      saveLocalDraftFallback(project);
      return;
    }

    try {
      await writeTransaction(
        db,
        STORE_DRAFTS,
        (store) => store.put(project, 'main-project'),
        'Nie udało się zapisać projektu w IndexedDB.'
      );
      // Never mirror a media project to localStorage: the JSON does not contain its binary files.
      if (hasExternalMediaAssets(project)) {
        try {
          localStorage.removeItem(LS_FALLBACK_KEY);
        } catch {
          // IndexedDB remains the authoritative copy.
        }
      } else {
        try {
          localStorage.setItem(LS_FALLBACK_KEY, JSON.stringify(project));
        } catch {
          // IndexedDB is the primary store; localStorage is only a fallback mirror.
        }
      }
    } finally {
      db.close();
    }
  },

  /**
   * Atomically replaces the local project manifest and every source-media blob.
   * If any quota/write error occurs, IndexedDB aborts the whole transaction.
   */
  async saveProjectWithMedia(
    project: ProjectState,
    mediaEntries: Array<{ id: string; blob: Blob }>
  ): Promise<void> {
    if (hasExternalMediaAssets(project)) await requestPersistentStorage();
    const uniqueEntries = Array.from(
      new Map(mediaEntries.map((entry) => [entry.id, entry])).values()
    );
    const db = await openDb();
    if (!db) {
      saveLocalDraftFallback(project);
      return;
    }

    const totalBytes = uniqueEntries.reduce((sum, entry) => sum + entry.blob.size, 0);
    if (totalBytes > 0) {
      const quota = await checkStorageQuota(totalBytes, {
        purposeLabel: 'zapisu projektu z materiałami źródłowymi'
      });
      if (!quota.ok) {
        db.close();
        throw new StorageQuotaError(
          quota.message || 'Brakuje miejsca w pamięci przeglądarki.',
          totalBytes,
          quota.availableBytes
        );
      }
    }

    // Lazy OPFS migration: stream new media blobs to OPFS when supported, falling back
    // to IndexedDB per entry if OPFS is unavailable. Existing IDB blobs remain readable.
    const idbFallbackEntries: Array<{ id: string; blob: Blob }> = [];
    const writtenNewOpfsIds: string[] = [];
    const opfsReplacedIds: string[] = [];

    if (isOpfsSupported()) {
      try {
        for (const entry of uniqueEntries) {
          const existed = await opfsHasBlob('media', entry.id);
          const wroteToOpfs = await opfsWriteBlob('media', entry.id, entry.blob, {
            skipQuotaCheck: true,
            purposeLabel: 'zapisu pliku projektu'
          });
          if (wroteToOpfs) {
            opfsReplacedIds.push(entry.id);
            if (!existed) writtenNewOpfsIds.push(entry.id);
          } else {
            idbFallbackEntries.push(entry);
          }
        }
      } catch (error) {
        await Promise.all(writtenNewOpfsIds.map((id) => opfsDeleteBlob('media', id))).catch(
          () => undefined
        );
        db.close();
        throw error;
      }
    } else {
      idbFallbackEntries.push(...uniqueEntries);
    }

    try {
      await new Promise<void>((resolve, reject) => {
        let tx: IDBTransaction | undefined;
        try {
          tx = db.transaction([STORE_DRAFTS, STORE_BLOBS], 'readwrite');
          tx.objectStore(STORE_DRAFTS).put(project, 'main-project');
          const blobStore = tx.objectStore(STORE_BLOBS);
          idbFallbackEntries.forEach(({ id, blob }) => blobStore.put(blob, id));
          // Remove superseded IndexedDB copies only after OPFS write succeeded.
          opfsReplacedIds.forEach((id) => blobStore.delete(id));
        } catch (error) {
          try {
            tx?.abort();
          } catch {
            // The transaction may already have aborted.
          }
          reject(
            error instanceof Error
              ? new Error(`Nie udało się atomowo zapisać projektu i materiałów. ${error.message}`)
              : new Error('Nie udało się atomowo zapisać projektu i materiałów.')
          );
          return;
        }

        if (!tx) {
          reject(new Error('Nie udało się uruchomić transakcji zapisu projektu.'));
          return;
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => {
          const detail = tx.error?.message;
          reject(
            new Error(
              detail
                ? `Nie udało się atomowo zapisać projektu i materiałów. ${detail}`
                : 'Nie udało się atomowo zapisać projektu i materiałów.'
            )
          );
        };
        tx.onabort = () => reject(
          new Error('Zapis projektu i materiałów został przerwany. Sprawdź wolne miejsce w pamięci przeglądarki.')
        );
      });

      try {
        localStorage.removeItem(LS_FALLBACK_KEY);
      } catch {
        // IndexedDB is authoritative for projects with source media.
      }
    } catch (error) {
      await Promise.all(writtenNewOpfsIds.map((id) => opfsDeleteBlob('media', id))).catch(
        () => undefined
      );
      throw error;
    } finally {
      db.close();
    }
    await pruneUnreferencedMediaBlobs().catch(() => undefined);
  },

  async loadProjectDraft(): Promise<ProjectState | null> {
    const db = await openDb();
    if (db) {
      try {
        const fromDb = await new Promise<ProjectState | null>((resolve) => {
          try {
            const tx = db.transaction(STORE_DRAFTS, 'readonly');
            const req = tx.objectStore(STORE_DRAFTS).get('main-project');
            req.onsuccess = () => resolve((req.result as ProjectState) || null);
            req.onerror = () => resolve(null);
            tx.onabort = () => resolve(null);
          } catch {
            resolve(null);
          }
        });
        if (fromDb) return fromDb;
      } finally {
        db.close();
      }
    }

    try {
      const raw = localStorage.getItem(LS_FALLBACK_KEY);
      if (raw) return JSON.parse(raw) as ProjectState;
    } catch {
      return null;
    }

    return null;
  },

  async deleteProjectDraft(): Promise<void> {
    try {
      localStorage.removeItem(LS_FALLBACK_KEY);
    } catch {
      // Ignore a missing fallback store when the primary IndexedDB store is available.
    }
    const db = await openDb();
    if (!db) return;
    try {
      await writeTransaction(
        db,
        STORE_DRAFTS,
        (store) => store.delete('main-project'),
        'Nie udało się usunąć lokalnego szkicu projektu.'
      );
    } finally {
      db.close();
    }
    await pruneUnreferencedMediaBlobs().catch(() => undefined);
  },

  async saveMediaBlob(id: string, blob: Blob): Promise<void> {
    await requestPersistentStorage();

    if (blob.size > 0) {
      const quota = await checkStorageQuota(blob.size, {
        purposeLabel: 'zapisu pliku źródłowego'
      });
      if (!quota.ok) {
        throw new StorageQuotaError(
          quota.message || 'Brakuje miejsca w pamięci przeglądarki.',
          blob.size,
          quota.availableBytes
        );
      }
    }

    // New media writes go to OPFS when supported; fall back transparently to IndexedDB.
    if (isOpfsSupported()) {
      const savedInOpfs = await opfsWriteBlob('media', id, blob, { skipQuotaCheck: true });
      if (savedInOpfs) {
        // Clean up any stale IndexedDB duplicate with the same ID after OPFS succeeds.
        const db = await openDb();
        if (db) {
          try {
            await writeTransaction(
              db,
              STORE_BLOBS,
              (store) => store.delete(id),
              `Nie udało się usunąć starej kopii pliku „${id}”.`
            ).catch(() => undefined);
          } finally {
            db.close();
          }
        }
        return;
      }
    }

    const db = await openDb();
    if (!db) {
      throw new Error(
        'Przeglądarka nie udostępnia IndexedDB. Plik źródłowy nie został zapisany i nie może zostać bezpiecznie dodany do projektu.'
      );
    }
    try {
      await writeTransaction(
        db,
        STORE_BLOBS,
        (store) => store.put(blob, id),
        `Nie udało się zapisać pliku „${id}” w pamięci przeglądarki.`
      );
    } finally {
      db.close();
    }
  },

  async getMediaBlob(id: string): Promise<Blob | null> {
    // Lazy migration: check OPFS first, then fall back to existing IndexedDB records.
    if (isOpfsSupported()) {
      const fromOpfs = await opfsReadBlob('media', id);
      if (fromOpfs && fromOpfs.size > 0) return fromOpfs;
    }

    const db = await openDb();
    if (!db) return null;
    try {
      return await new Promise((resolve) => {
        try {
          const tx = db.transaction(STORE_BLOBS, 'readonly');
          const req = tx.objectStore(STORE_BLOBS).get(id);
          req.onsuccess = () => resolve((req.result as Blob) || null);
          req.onerror = () => resolve(null);
          tx.onabort = () => resolve(null);
        } catch {
          resolve(null);
        }
      });
    } finally {
      db.close();
    }
  },

  async deleteMediaBlobsIfUnreferenced(ids: string[]): Promise<void> {
    await deleteMediaBlobsIfUnreferenced(ids);
  },

  async deleteMediaBlob(id: string): Promise<void> {
    if (isOpfsSupported()) {
      await Promise.all([
        opfsDeleteBlob('media', id),
        opfsDeleteBlob('proxies', id)
      ]).catch(() => undefined);
    }
    const db = await openDb();
    if (!db) return;
    try {
      await writeTransaction(
        db,
        STORE_BLOBS,
        (store) => store.delete(id),
        `Nie udało się usunąć pliku „${id}” z pamięci przeglądarki.`
      );
    } finally {
      db.close();
    }
  },

  async clearAllBlobs(): Promise<void> {
    if (isOpfsSupported()) {
      await Promise.all([
        opfsClearNamespace('media'),
        opfsClearNamespace('proxies')
      ]).catch(() => undefined);
    }
    const db = await openDb();
    if (!db) return;
    try {
      await writeTransaction(
        db,
        STORE_BLOBS,
        (store) => store.clear(),
        'Nie udało się wyczyścić lokalnych plików projektu.'
      );
    } finally {
      db.close();
    }
  },

  async listLocalProjects(): Promise<LocalProjectRecord[]> {
    const db = await openDb();
    if (db) {
      try {
        const list = await new Promise<LocalProjectRecord[] | null>((resolve) => {
          try {
            const tx = db.transaction(STORE_DRAFTS, 'readonly');
            const req = tx.objectStore(STORE_DRAFTS).get(REGISTRY_KEY);
            req.onsuccess = () =>
              resolve(Array.isArray(req.result) ? (req.result as LocalProjectRecord[]) : null);
            req.onerror = () => resolve(null);
            tx.onabort = () => resolve(null);
          } catch {
            resolve(null);
          }
        });
        if (list) {
          return [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        }
      } finally {
        db.close();
      }
    }
    try {
      const raw = localStorage.getItem(LS_REGISTRY_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed as LocalProjectRecord[];
      }
    } catch {
      return [];
    }
    return [];
  },

  async saveProjectRecord(project: ProjectState, destination?: SaveDestination): Promise<void> {
    const existingList = await this.listLocalProjects();
    const prev = existingList.find((item) => item.id === project.id);
    const totalDurationSec = project.timelineItems.reduce(
      (max, item) => Math.max(max, item.timelineStart + item.duration),
      0
    );
    const nextRecord: LocalProjectRecord = {
      id: project.id,
      name: project.name || 'Nowy projekt',
      aspectRatio: project.settings.aspectRatio,
      clipCount: project.mediaLibrary.length,
      totalDurationSec: Math.round(totalDurationSec * 100) / 100,
      saveDestination: destination || prev?.saveDestination || 'local',
      updatedAt: new Date().toISOString()
    };
    const nextList = [
      nextRecord,
      ...existingList.filter((item) => item.id !== project.id)
    ].slice(0, 40);

    try {
      localStorage.setItem(LS_REGISTRY_KEY, JSON.stringify(nextList));
    } catch {
      // Ignore fallback quota issues.
    }

    const db = await openDb();
    if (!db) return;
    try {
      await writeTransaction(
        db,
        STORE_DRAFTS,
        (store) => {
          store.put(project, `${PROJECT_KEY_PREFIX}${project.id}`);
          store.put(nextList, REGISTRY_KEY);
        },
        'Nie udało się zapisać projektu na liście lokalnej.'
      );
    } finally {
      db.close();
    }
    await pruneUnreferencedMediaBlobs().catch(() => undefined);
  },

  async loadLocalProjectById(id: string): Promise<ProjectState | null> {
    const db = await openDb();
    if (!db) return null;
    try {
      return await new Promise<ProjectState | null>((resolve) => {
        try {
          const tx = db.transaction(STORE_DRAFTS, 'readonly');
          const req = tx.objectStore(STORE_DRAFTS).get(`${PROJECT_KEY_PREFIX}${id}`);
          req.onsuccess = () => resolve((req.result as ProjectState) || null);
          req.onerror = () => resolve(null);
          tx.onabort = () => resolve(null);
        } catch {
          resolve(null);
        }
      });
    } finally {
      db.close();
    }
  },

  async deleteLocalProjectById(id: string): Promise<void> {
    const existingList = await this.listLocalProjects();
    const nextList = existingList.filter((item) => item.id !== id);
    try {
      localStorage.setItem(LS_REGISTRY_KEY, JSON.stringify(nextList));
    } catch {
      // Ignore.
    }
    const db = await openDb();
    if (!db) return;
    try {
      await writeTransaction(
        db,
        STORE_DRAFTS,
        (store) => {
          store.delete(`${PROJECT_KEY_PREFIX}${id}`);
          store.put(nextList, REGISTRY_KEY);
        },
        'Nie udało się usunąć projektu z listy lokalnej.'
      );
    } finally {
      db.close();
    }
    await pruneUnreferencedMediaBlobs().catch(() => undefined);
  },

  async getProjectSaveDestination(id: string): Promise<SaveDestination> {
    const list = await this.listLocalProjects();
    return list.find((item) => item.id === id)?.saveDestination || 'local';
  },

  async setProjectSaveDestination(id: string, destination: SaveDestination): Promise<void> {
    const list = await this.listLocalProjects();
    const nextList = list.map((item) =>
      item.id === id
        ? { ...item, saveDestination: destination, updatedAt: new Date().toISOString() }
        : item
    );
    try {
      localStorage.setItem(LS_REGISTRY_KEY, JSON.stringify(nextList));
    } catch {
      // Ignore.
    }
    const db = await openDb();
    if (!db) return;
    try {
      await writeTransaction(
        db,
        STORE_DRAFTS,
        (store) => store.put(nextList, REGISTRY_KEY),
        'Nie udało się zapisać preferowanego miejsca zapisu.'
      );
    } finally {
      db.close();
    }
  }
};

export type SaveDestination = 'local' | 'firebase' | 'drive' | 'json';

export interface LocalProjectRecord {
  id: string;
  name: string;
  aspectRatio: ProjectState['settings']['aspectRatio'];
  clipCount: number;
  totalDurationSec: number;
  saveDestination: SaveDestination;
  updatedAt: string;
}

const REGISTRY_KEY = 'registry:projects_v1';
const PROJECT_KEY_PREFIX = 'project:';
const LS_REGISTRY_KEY = 'kapi_studio_registry_fallback_v1';

