import type { ProjectState } from '../types/project';

export interface CloudProjectSyncLimits {
  sequences: number;
  mediaItems: number;
  timelineItemsPerSequence: number;
  overlaysPerSequence: number;
  audioTracksPerSequence: number;
  subtitlesPerSequence: number;
  wordsPerSubtitle: number;
}

export const CLOUD_PROJECT_SYNC_LIMITS: CloudProjectSyncLimits = {
  sequences: 20,
  mediaItems: 200,
  timelineItemsPerSequence: 250,
  overlaysPerSequence: 200,
  audioTracksPerSequence: 50,
  subtitlesPerSequence: 400,
  wordsPerSubtitle: 200
};

/**
 * Cloud storage uses bounded Firestore documents and subcollections.
 * Return actionable errors rather than silently truncating user projects.
 */
export function getCloudProjectSyncLimitIssues(project: ProjectState): string[] {
  const issues: string[] = [];
  if (project.sequences.length > CLOUD_PROJECT_SYNC_LIMITS.sequences) {
    issues.push(`sekwencji: ${project.sequences.length}/${CLOUD_PROJECT_SYNC_LIMITS.sequences}`);
  }
  if (project.mediaLibrary.length > CLOUD_PROJECT_SYNC_LIMITS.mediaItems) {
    issues.push(`materiałów: ${project.mediaLibrary.length}/${CLOUD_PROJECT_SYNC_LIMITS.mediaItems}`);
  }

  for (const sequence of project.sequences) {
    const prefix = `„${sequence.name || 'Bez nazwy'}”`;
    if (sequence.timelineItems.length > CLOUD_PROJECT_SYNC_LIMITS.timelineItemsPerSequence) {
      issues.push(`${prefix}: klipów na osi ${sequence.timelineItems.length}/${CLOUD_PROJECT_SYNC_LIMITS.timelineItemsPerSequence}`);
    }
    const overlayCount = sequence.overlayItems?.length || 0;
    if (overlayCount > CLOUD_PROJECT_SYNC_LIMITS.overlaysPerSequence) {
      issues.push(`${prefix}: nakładek ${overlayCount}/${CLOUD_PROJECT_SYNC_LIMITS.overlaysPerSequence}`);
    }
    if (sequence.audioTracks.length > CLOUD_PROJECT_SYNC_LIMITS.audioTracksPerSequence) {
      issues.push(`${prefix}: ścieżek audio ${sequence.audioTracks.length}/${CLOUD_PROJECT_SYNC_LIMITS.audioTracksPerSequence}`);
    }
    if (sequence.textLayers.length > CLOUD_PROJECT_SYNC_LIMITS.subtitlesPerSequence) {
      issues.push(`${prefix}: napisów ${sequence.textLayers.length}/${CLOUD_PROJECT_SYNC_LIMITS.subtitlesPerSequence}`);
    }
    const oversizedWordLayer = sequence.textLayers.find(
      (layer) => (layer.words?.length || 0) > CLOUD_PROJECT_SYNC_LIMITS.wordsPerSubtitle
    );
    if (oversizedWordLayer) {
      issues.push(`${prefix}: znaczniki słów w napisie „${oversizedWordLayer.text.slice(0, 40)}” przekraczają limit ${CLOUD_PROJECT_SYNC_LIMITS.wordsPerSubtitle}`);
    }
  }

  return issues;
}

/** IDs present in storage but absent from the current project snapshot. */
export function findStaleCloudDocumentIds(
  existingIds: readonly string[],
  retainedIds: readonly string[]
): string[] {
  const retained = new Set(retainedIds);
  return Array.from(new Set(existingIds.filter((id) => !retained.has(id))));
}


/**
 * Project metadata lives below users/{uid}. Treat ownerless records from older
 * schema versions as legacy-owned; never delete a document explicitly marked
 * as belonging to another account.
 */
export function isOwnedCloudProjectMetadata(ownerId: unknown, userId: string): boolean {
  return ownerId === userId || ownerId === undefined || ownerId === null || ownerId === '';
}

/**
 * Recursively strips `undefined` object keys and array holes before calling Firestore
 * `WriteBatch.set()` / `setDoc()`, while preserving class instances such as
 * Firestore `Timestamp` and `FieldValue` sentinels (`serverTimestamp()`).
 */
export function stripUndefinedDeepForFirestore<T>(value: T): T {
  if (value === undefined || value === null) return value;
  if (typeof value === 'number') {
    return (Number.isFinite(value) ? value : 0) as T;
  }
  if (typeof value !== 'object') return value;

  if (Array.isArray(value)) {
    const cleanedItems: unknown[] = [];
    for (const item of value) {
      if (item === undefined) continue;
      cleanedItems.push(stripUndefinedDeepForFirestore(item));
    }
    return cleanedItems as unknown as T;
  }

  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    return value;
  }

  const source = value as Record<string, unknown>;
  const cleanedObj: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(source)) {
    if (entry === undefined) continue;
    const cleanedEntry = stripUndefinedDeepForFirestore(entry);
    if (cleanedEntry !== undefined) {
      cleanedObj[key] = cleanedEntry;
    }
  }
  return cleanedObj as T;
}
