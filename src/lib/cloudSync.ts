import {
  collection,
  deleteDoc,
  doc,
  documentId,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  type Query,
  serverTimestamp,
  setDoc,
  startAfter,
  Timestamp,
  where,
  writeBatch
} from 'firebase/firestore';
import { signInWithPopup, signOut } from 'firebase/auth';
import { auth, db, googleProvider, handleFirestoreError, OperationType } from './firebase';
import type {
  AudioTrackItem,
  CloudExportRecord,
  CloudProjectSummary,
  MediaClip,
  OverlayItem,
  ProjectSequence,
  ProjectState,
  TextLayer,
  TimelineItem
} from '../types/project';
import {
  flushActiveSequence,
  getTotalTimelineDuration,
  migrateProjectToLatest,
  sanitizeProjectForStorage
} from '../core/timelineEngine';
import {
  resolveBundledSampleMediaUrl,
  resolveBundledSampleThumbnailUrl
} from '../core/demoProject';
import { getOrCreateSfxWavUrl } from '../core/sfxLibrary';
import {
  findStaleCloudDocumentIds,
  getCloudProjectSyncLimitIssues,
  isOwnedCloudProjectMetadata,
  stripUndefinedDeepForFirestore
} from '../core/cloudProjectSync';
import { sanitizeLutMetadataForCloud } from '../core/colorPresets';

const projectSyncQueues = new Map<string, Promise<void>>();

function enqueueProjectCloudOperation(
  uid: string,
  projectId: string,
  operation: () => Promise<void>
): Promise<void> {
  const queueKey = `${uid}/${projectId}`;
  const previous = projectSyncQueues.get(queueKey) || Promise.resolve();
  const next = previous.catch(() => undefined).then(operation);
  projectSyncQueues.set(queueKey, next);
  return next.finally(() => {
    if (projectSyncQueues.get(queueKey) === next) projectSyncQueues.delete(queueKey);
  });
}

function safeId(raw: string, fallbackPrefix: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
  return cleaned || `${fallbackPrefix}_${Date.now()}`;
}

function clampString(value: string | undefined, maxLen: number, fallback = ''): string {
  const trimmed = (value ?? '').trim();
  return (trimmed || fallback).slice(0, maxLen);
}

const VALID_ASPECT_RATIOS = new Set(['16:9', '9:16', '1:1', '4:3']);
const VALID_RESOLUTIONS = new Set(['720p', '1080p', '4k', 'vertical_1080p']);
const VALID_FPS = new Set([24, 30, 60]);
const VALID_MEDIA_TYPES = new Set(['video', 'image', 'audio']);
const VALID_ORIENTATIONS = new Set(['landscape', 'portrait', 'square']);
const VALID_CLIP_CATEGORIES = new Set([
  'opening',
  'main',
  'broll',
  'action',
  'climax',
  'ending',
  'unassigned'
]);

function normalizeAspectRatio(value: unknown): '16:9' | '9:16' | '1:1' | '4:3' {
  return typeof value === 'string' && VALID_ASPECT_RATIOS.has(value)
    ? (value as '16:9' | '9:16' | '1:1' | '4:3')
    : '16:9';
}

function normalizeResolution(value: unknown): '720p' | '1080p' | '4k' | 'vertical_1080p' {
  return typeof value === 'string' && VALID_RESOLUTIONS.has(value)
    ? (value as '720p' | '1080p' | '4k' | 'vertical_1080p')
    : '1080p';
}

function normalizeTargetFps(value: unknown): 24 | 30 | 60 {
  return typeof value === 'number' && VALID_FPS.has(value) ? (value as 24 | 30 | 60) : 30;
}

function normalizeMediaType(value: unknown): 'video' | 'image' | 'audio' {
  return typeof value === 'string' && VALID_MEDIA_TYPES.has(value)
    ? (value as 'video' | 'image' | 'audio')
    : 'video';
}

function normalizeOrientation(
  value: unknown,
  width: number,
  height: number
): 'landscape' | 'portrait' | 'square' {
  if (typeof value === 'string' && VALID_ORIENTATIONS.has(value)) {
    return value as 'landscape' | 'portrait' | 'square';
  }
  if (width === height) return 'square';
  return width > height ? 'landscape' : 'portrait';
}

function normalizeClipCategory(
  value: unknown
): 'opening' | 'main' | 'broll' | 'action' | 'climax' | 'ending' | 'unassigned' {
  return typeof value === 'string' && VALID_CLIP_CATEGORIES.has(value)
    ? (value as 'opening' | 'main' | 'broll' | 'action' | 'climax' | 'ending' | 'unassigned')
    : 'unassigned';
}

function toIsoString(val: unknown): string {
  if (val instanceof Timestamp) return val.toDate().toISOString();
  if (typeof val === 'string') return val;
  return new Date().toISOString();
}

export async function signInCloudUser() {
  const { GoogleAuthProvider } = await import('firebase/auth');
  const result = await signInWithPopup(auth, googleProvider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  if (credential?.accessToken) {
    try {
      const { setDriveCachedSession } = await import('../core/googleDriveAuth');
      setDriveCachedSession(
        {
          uid: result.user.uid,
          email: result.user.email || undefined,
          displayName: result.user.displayName || undefined,
          photoURL: result.user.photoURL || undefined
        },
        credential.accessToken
      );
    } catch {
      // Ignore if drive session cannot be updated
    }
  }
  return result.user;
}

export async function signOutCloudUser() {
  try {
    const { revokeCachedDriveToken } = await import('../core/googleDriveAuth');
    revokeCachedDriveToken();
  } catch {
    // Ignore
  }
  await signOut(auth);
}

function stripCardOverlayForCloud(card: NonNullable<TimelineItem['titleCard']>) {
  return {
    enabled: Boolean(card.enabled),
    text: clampString(card.text, 200, ''),
    ...(card.subtitle !== undefined ? { subtitle: clampString(card.subtitle, 240) } : {}),
    duration: Math.max(0.4, Math.min(20, Number(card.duration) || 2)),
    ...(card.backgroundColor ? { backgroundColor: clampString(card.backgroundColor, 64) } : {}),
    ...(card.accentColor ? { accentColor: clampString(card.accentColor, 64) } : {}),
    ...(card.animation ? { animation: card.animation } : {}),
    ...(card.templateStyle ? { templateStyle: card.templateStyle } : {})
  };
}

function stripColorAdjustmentsForCloud(adj: NonNullable<TimelineItem['colorAdjustments']>) {
  const out: Record<string, number> = {};
  if (typeof adj.brightness === 'number' && Number.isFinite(adj.brightness)) out.brightness = adj.brightness;
  if (typeof adj.contrast === 'number' && Number.isFinite(adj.contrast)) out.contrast = adj.contrast;
  if (typeof adj.saturation === 'number' && Number.isFinite(adj.saturation)) out.saturation = adj.saturation;
  if (typeof adj.warmth === 'number' && Number.isFinite(adj.warmth)) out.warmth = adj.warmth;
  if (typeof adj.vignette === 'number' && Number.isFinite(adj.vignette)) out.vignette = adj.vignette;
  if (typeof adj.glow === 'number' && Number.isFinite(adj.glow)) out.glow = adj.glow;
  if (typeof adj.exposure === 'number' && Number.isFinite(adj.exposure)) out.exposure = adj.exposure;
  if (typeof adj.highlights === 'number' && Number.isFinite(adj.highlights)) out.highlights = adj.highlights;
  if (typeof adj.shadows === 'number' && Number.isFinite(adj.shadows)) out.shadows = adj.shadows;
  if (typeof adj.tint === 'number' && Number.isFinite(adj.tint)) out.tint = adj.tint;
  if (typeof adj.grain === 'number' && Number.isFinite(adj.grain)) out.grain = adj.grain;
  if (typeof adj.strength === 'number' && Number.isFinite(adj.strength)) out.strength = adj.strength;
  return out;
}

function stripItemForCloud(item: TimelineItem) {
  return {
    id: safeId(item.id, 'ti'),
    clipId: safeId(item.clipId, 'clip'),
    trackId: item.trackId || 'v1',
    sourceStart: Number(item.sourceStart) || 0,
    sourceEnd: Number(item.sourceEnd) || 1,
    timelineStart: Number(item.timelineStart) || 0,
    duration: Math.max(0.2, Number(item.duration) || 1),
    speed: Math.max(0.25, Math.min(4, Number(item.speed) || 1)),
    volume: Math.max(0, Math.min(2, Number(item.volume ?? 1))),
    muted: Boolean(item.muted),
    fitMode: item.fitMode || 'fit',
    scale: Number(item.scale) || 1,
    ...(typeof item.panX === 'number' && Number.isFinite(item.panX)
      ? { panX: Math.max(-0.5, Math.min(0.5, Number(item.panX.toFixed(4)))) }
      : {}),
    ...(typeof item.panY === 'number' && Number.isFinite(item.panY)
      ? { panY: Math.max(-0.5, Math.min(0.5, Number(item.panY.toFixed(4)))) }
      : {}),
    ...(item.kenBurns ? { kenBurns: item.kenBurns } : {}),
    rotation: item.rotation || 0,
    transitionIn: item.transitionIn || 'cut',
    transitionOut: item.transitionOut || 'cut',
    transitionDuration: Number(item.transitionDuration) || 0.5,
    ...(item.colorAdjustments ? { colorAdjustments: stripColorAdjustmentsForCloud(item.colorAdjustments) } : {}),
    ...(item.titleCard ? { titleCard: stripCardOverlayForCloud(item.titleCard) } : {}),
    ...(item.outroCard ? { outroCard: stripCardOverlayForCloud(item.outroCard) } : {})
  };
}

function stripOverlayForCloud(ov: OverlayItem) {
  return {
    id: safeId(ov.id, 'ov'),
    kind: ov.kind || 'pip',
    name: clampString(ov.name, 140, 'Nakładka'),
    ...(ov.clipId ? { clipId: safeId(ov.clipId, 'clip') } : {}),
    timelineStart: Math.max(0, Number(ov.timelineStart) || 0),
    duration: Math.max(0.2, Number(ov.duration) || 3),
    ...(typeof ov.sourceStart === 'number' && Number.isFinite(ov.sourceStart)
      ? { sourceStart: Math.max(0, Number(ov.sourceStart)) }
      : {}),
    x: Math.max(0.05, Math.min(0.95, Number(ov.x) || 0.5)),
    y: Math.max(0.05, Math.min(0.95, Number(ov.y) || 0.5)),
    widthPct: Math.max(0.1, Math.min(1, Number(ov.widthPct) || 0.32)),
    opacity: Math.max(0.1, Math.min(1, Number(ov.opacity) ?? 1)),
    borderRadius: Math.max(0, Math.min(32, Math.round(Number(ov.borderRadius) || 0))),
    ...(ov.borderColor ? { borderColor: clampString(ov.borderColor, 32) } : {}),
    ...(typeof ov.muted === 'boolean' ? { muted: ov.muted } : {}),
    ...(typeof ov.volume === 'number' && Number.isFinite(ov.volume)
      ? { volume: Math.max(0, Math.min(1.5, Number(ov.volume))) }
      : {}),
    animation: ov.animation || 'fade',
    ...(ov.titleText !== undefined ? { titleText: clampString(ov.titleText, 120) } : {}),
    ...(ov.subtitleText !== undefined ? { subtitleText: clampString(ov.subtitleText, 160) } : {}),
    ...(ov.accentColor ? { accentColor: clampString(ov.accentColor, 32) } : {}),
    ...(ov.lowerThirdVariant ? { lowerThirdVariant: ov.lowerThirdVariant } : {}),
    ...(ov.stickerId ? { stickerId: clampString(ov.stickerId, 60) } : {}),
    ...(ov.stickerLabel ? { stickerLabel: clampString(ov.stickerLabel, 60) } : {})
  };
}

function stripAudioForCloud(track: AudioTrackItem) {
  return {
    id: safeId(track.id, 'au'),
    name: clampString(track.name, 160, 'Audio'),
    trackType:
      track.trackType === 'voiceover'
        ? 'voiceover'
        : track.trackType === 'sfx'
          ? 'sfx'
          : 'music',
    duration: Math.max(0, Number(track.duration) || 0),
    ...(track.sourceDuration ? { sourceDuration: Number(track.sourceDuration) } : {}),
    ...(track.mediaClipId ? { mediaClipId: safeId(track.mediaClipId, 'clip') } : {}),
    ...(track.sfxId ? { sfxId: clampString(track.sfxId, 80) } : {}),
    timelineStart: Math.max(0, Number(track.timelineStart) || 0),
    volume: Math.max(0, Math.min(2, Number(track.volume ?? 0.8))),
    fadeIn: Math.max(0, Number(track.fadeIn) || 0),
    fadeOut: Math.max(0, Number(track.fadeOut) || 0),
    muted: Boolean(track.muted),
    ...(typeof track.duckingDisabled === 'boolean' ? { duckingDisabled: track.duckingDisabled } : {}),
    ...(typeof track.solo === 'boolean' ? { solo: track.solo } : {}),
    ...(typeof track.bpm === 'number' && Number.isFinite(track.bpm)
      ? { bpm: Math.max(30, Math.min(300, track.bpm)) }
      : {})
  };
}

function stripTextForCloud(layer: TextLayer) {
  return {
    id: safeId(layer.id, 'txt'),
    text: clampString(layer.text, 500, ''),
    style: layer.style || 'cinematic',
    timelineStart: Math.max(0, Number(layer.timelineStart) || 0),
    duration: Math.max(0.2, Number(layer.duration) || 2),
    positionY: Math.max(0.1, Math.min(0.95, Number(layer.positionY) || 0.85)),
    fontSize: Math.max(12, Math.min(72, Number(layer.fontSize) || 22)),
    color: clampString(layer.color, 32, '#FFFFFF'),
    backgroundColor: clampString(layer.backgroundColor, 64, 'rgba(13,15,18,0.72)'),
    ...(layer.animation ? { animation: layer.animation } : {}),
    ...(layer.words
      ? {
          words: layer.words.slice(0, 200).map((word) => {
            const startSec = Math.max(0, Number(word.startSec) || 0);
            return {
              text: clampString(word.text, 80),
              startSec,
              endSec: Math.max(startSec, Number(word.endSec) || startSec)
            };
          })
        }
      : {})
  };
}

async function deleteStaleProjectMetadataPages(
  uid: string,
  projectId: string,
  subcollectionName: 'sequences' | 'mediaMeta',
  retainedIds: readonly string[]
): Promise<void> {
  const path = collection(db, 'users', uid, 'projects', projectId, subcollectionName);
  const retained = new Set(retainedIds);
  const pageSize = 400;
  let lastDocumentId: string | null = null;

  while (true) {
    const pageQuery: Query = lastDocumentId
      ? query(path, orderBy(documentId()), startAfter(lastDocumentId), limit(pageSize))
      : query(path, orderBy(documentId()), limit(pageSize));
    const snapshot = await getDocs(pageQuery);
    if (snapshot.empty) return;

    // The path is scoped to one user's project. Still verify ownerId before
    // deleting so legacy or unexpected foreign metadata is never removed.
    const staleDocuments = snapshot.docs.filter(
      (entry) => isOwnedCloudProjectMetadata(entry.data().ownerId, uid) && !retained.has(entry.id)
    );
    if (staleDocuments.length > 0) {
      const batch = writeBatch(db);
      staleDocuments.forEach((entry) => batch.delete(entry.ref));
      await batch.commit();
    }

    lastDocumentId = snapshot.docs[snapshot.docs.length - 1].id;
    if (snapshot.size < pageSize) return;
  }
}

async function performProjectSyncToCloud(project: ProjectState, uid: string): Promise<void> {
  const projectId = safeId(project.id, 'proj');
  const projectPath = `users/${uid}/projects/${projectId}`;
  const sanitized = sanitizeProjectForStorage(project);
  const clean: ProjectState = {
    ...sanitized,
    sequences: flushActiveSequence(sanitized)
  };
  const limitIssues = getCloudProjectSyncLimitIssues(clean);
  if (limitIssues.length > 0) {
    throw new Error(
      `Nie zsynchronizowano projektu „${clean.name}”, ponieważ przekracza limity pamięci chmurowej: ${limitIssues.join('; ')}. Usuń zbędne elementy albo podziel projekt na mniejsze części. Żadne elementy nie zostały po cichu pominięte.`
    );
  }

  const totalDurationSec = Number(getTotalTimelineDuration(clean.timelineItems).toFixed(2));
  const projectRef = doc(db, 'users', uid, 'projects', projectId);

  try {
    const existingSnap = await getDoc(projectRef);
    const existingProjectCreatedAt = existingSnap.exists()
      ? existingSnap.data().createdAt
      : null;
    const safeLut = sanitizeLutMetadataForCloud(clean.settings.lut);
    const cloudSettings = {
      ...clean.settings,
      ...(safeLut ? { lut: safeLut } : {})
    };
    if (!safeLut) delete (cloudSettings as { lut?: unknown }).lut;

    const basePayload: Record<string, unknown> = {
      ownerId: uid,
      name: clampString(clean.name, 120, 'Nowy Projekt'),
      activeSequenceId: safeId(clean.activeSequenceId, 'seq'),
      aspectRatio: normalizeAspectRatio(clean.settings.aspectRatio),
      clipCount: clean.mediaLibrary.length,
      totalDurationSec: Math.min(86400, Math.max(0, totalDurationSec)),
      settings: cloudSettings,
      updatedAt: serverTimestamp()
    };
    const driveFolderId = clampString(clean.driveFolderId, 200);
    if (driveFolderId) {
      basePayload.driveFolderId = driveFolderId;
    }

    const seqs = clean.sequences;
    const retainedSequenceIds = seqs.map((sequence) => safeId(sequence.id, 'seq'));
    // Fetch existing sequence docs so update writes preserve their exact
    // Firestore Timestamp createdAt instead of sending ISO strings.
    const existingSeqSnaps = await Promise.all(
      retainedSequenceIds.map((seqId) =>
        getDoc(doc(db, 'users', uid, 'projects', projectId, 'sequences', seqId))
      )
    );
    const existingSeqCreatedAtMap = new Map<string, Timestamp>();
    existingSeqSnaps.forEach((snap) => {
      if (!snap.exists()) return;
      const created = snap.data().createdAt;
      if (created instanceof Timestamp) {
        existingSeqCreatedAtMap.set(snap.id, created);
      }
    });

    // Write the current project snapshot first. Old metadata is then removed in
    // paged batches, so legacy projects with hundreds or thousands of stale docs
    // are fully reconciled instead of inspecting only the first page.
    const batch = writeBatch(db);
    batch.set(
      projectRef,
      stripUndefinedDeepForFirestore({
        ...basePayload,
        createdAt:
          existingProjectCreatedAt instanceof Timestamp
            ? existingProjectCreatedAt
            : serverTimestamp()
      })
    );

    for (const seq of seqs) {
      const seqId = safeId(seq.id, 'seq');
      const seqRef = doc(db, 'users', uid, 'projects', projectId, 'sequences', seqId);
      const seqPayload = stripUndefinedDeepForFirestore({
        ownerId: uid,
        projectId,
        name: clampString(seq.name, 120, 'Sekwencja'),
        aspectRatio: normalizeAspectRatio(seq.aspectRatio),
        targetResolution: normalizeResolution(seq.targetResolution),
        targetFps: normalizeTargetFps(seq.targetFps),
        timelineItems: seq.timelineItems.map(stripItemForCloud),
        overlayItems: (seq.overlayItems || []).map(stripOverlayForCloud),
        audioTracks: seq.audioTracks.map(stripAudioForCloud),
        textLayers: seq.textLayers.map(stripTextForCloud),
        createdAt: existingSeqCreatedAtMap.get(seqId) || serverTimestamp(),
        updatedAt: serverTimestamp()
      });
      batch.set(seqRef, seqPayload);
    }

    const retainedMediaIds = clean.mediaLibrary.map((clip) => safeId(clip.id, 'clip'));
    for (const clip of clean.mediaLibrary) {
      const clipId = safeId(clip.id, 'clip');
      const clipRef = doc(db, 'users', uid, 'projects', projectId, 'mediaMeta', clipId);
      const width = Math.max(0, Math.min(16384, Math.round(Number(clip.width) || 0)));
      const height = Math.max(0, Math.min(16384, Math.round(Number(clip.height) || 0)));
      const rawSize = Number(clip.size);
      const rawFps = Number(clip.fps);
      const rawLastModified = Number(clip.fileLastModified);
      const metaPayload: Record<string, unknown> = {
        ownerId: uid,
        projectId,
        name: clampString(clip.name, 200, 'Plik'),
        type: normalizeMediaType(clip.type),
        duration: Math.max(0, Math.min(86400, Number(clip.duration) || 0)),
        width,
        height,
        aspectRatio: normalizeAspectRatio(clip.aspectRatio),
        orientation: normalizeOrientation(clip.orientation, width, height),
        fps: Number.isFinite(rawFps) ? Math.max(0, Math.min(240, rawFps)) : 0,
        hasAudio: Boolean(clip.hasAudio),
        category: normalizeClipCategory(clip.category),
        size: Number.isFinite(rawSize) ? Math.max(0, Math.round(rawSize)) : 0,
        ...(Number.isFinite(rawLastModified) &&
        rawLastModified > 0 &&
        rawLastModified <= 99999999999999
          ? { fileLastModified: Math.floor(rawLastModified) }
          : {}),
        isFavorite: Boolean(clip.isFavorite),
        tags: (clip.tags || [])
          .filter((t): t is string => typeof t === 'string')
          .map((t) => t.slice(0, 60))
          .slice(0, 20),
        updatedAt: serverTimestamp()
      };
      const driveFileId = clampString(clip.driveFileId, 200);
      if (driveFileId) {
        metaPayload.driveFileId = driveFileId;
      }
      batch.set(clipRef, stripUndefinedDeepForFirestore(metaPayload));
    }

    await batch.commit();

    // Delete stale documents across every page. Keep the current IDs regardless
    // of their sort position; no silent first-page truncation.
    await deleteStaleProjectMetadataPages(uid, projectId, 'sequences', retainedSequenceIds);
    await deleteStaleProjectMetadataPages(uid, projectId, 'mediaMeta', retainedMediaIds);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, projectPath);
  }
}

/**
 * Serializes writes for the same project so a slower, older autosave cannot
 * finish after a newer manual save and roll the cloud project backwards.
 */
export function syncProjectToCloud(project: ProjectState): Promise<void> {
  const user = auth.currentUser;
  if (!user) return Promise.resolve();

  const uid = user.uid;
  const projectId = safeId(project.id, 'proj');
  return enqueueProjectCloudOperation(uid, projectId, () =>
    performProjectSyncToCloud(project, uid)
  );
}

export async function listCloudProjects(): Promise<CloudProjectSummary[]> {
  const user = auth.currentUser;
  if (!user) return [];
  const path = `users/${user.uid}/projects`;
  try {
    const q = query(
      collection(db, 'users', user.uid, 'projects'),
      where('ownerId', '==', user.uid),
      orderBy('updatedAt', 'desc'),
      limit(40)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        ownerId: String(data.ownerId || user.uid),
        name: String(data.name || 'Projekt'),
        activeSequenceId: String(data.activeSequenceId || ''),
        clipCount: Number(data.clipCount || 0),
        totalDurationSec: Number(data.totalDurationSec || 0),
        aspectRatio: data.aspectRatio || '16:9',
        updatedAt: toIsoString(data.updatedAt)
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function loadCloudProject(projectId: string): Promise<ProjectState | null> {
  const user = auth.currentUser;
  if (!user) return null;
  const uid = user.uid;
  const safeProjId = safeId(projectId, 'proj');
  const projectPath = `users/${uid}/projects/${safeProjId}`;

  try {
    const projectSnap = await getDoc(doc(db, 'users', uid, 'projects', safeProjId));
    if (!projectSnap.exists()) return null;
    const pData = projectSnap.data();

    const [seqSnap, mediaSnap] = await Promise.all([
      getDocs(
        query(
          collection(db, 'users', uid, 'projects', safeProjId, 'sequences'),
          where('ownerId', '==', uid),
          limit(20)
        )
      ),
      getDocs(
        query(
          collection(db, 'users', uid, 'projects', safeProjId, 'mediaMeta'),
          where('ownerId', '==', uid),
          limit(200)
        )
      )
    ]);

    const sequences: ProjectSequence[] = seqSnap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        name: String(data.name || 'Sekwencja'),
        aspectRatio: data.aspectRatio || '16:9',
        targetResolution: data.targetResolution || '1080p',
        targetFps: data.targetFps || 30,
        timelineItems: Array.isArray(data.timelineItems) ? (data.timelineItems as TimelineItem[]) : [],
        overlayItems: Array.isArray(data.overlayItems) ? (data.overlayItems as OverlayItem[]) : [],
        audioTracks: Array.isArray(data.audioTracks)
          ? (data.audioTracks as Array<Omit<AudioTrackItem, 'objectUrl'>>).map((a) => ({
              ...a,
              objectUrl: a.sfxId ? getOrCreateSfxWavUrl(a.sfxId) : ''
            }))
          : [],
        textLayers: Array.isArray(data.textLayers) ? (data.textLayers as TextLayer[]) : [],
        createdAt: toIsoString(data.createdAt),
        updatedAt: toIsoString(data.updatedAt)
      };
    });

    const mediaLibrary: MediaClip[] = mediaSnap.docs.map((d) => {
      const data = d.data();
      const width = Number(data.width || 0);
      const height = Number(data.height || 0);
      const derivedOrientation =
        width === height ? 'square' : width > height ? 'landscape' : 'portrait';
      const storedOrientation = data.orientation;
      const orientation =
        storedOrientation === 'landscape' || storedOrientation === 'portrait' || storedOrientation === 'square'
          ? storedOrientation
          : derivedOrientation;
      const bundledSampleUrl = resolveBundledSampleMediaUrl(d.id);
      const bundledThumbUrl = resolveBundledSampleThumbnailUrl(d.id);
      return {
        id: d.id,
        name: String(data.name || 'Plik'),
        type: data.type || 'video',
        duration: Number(data.duration || 0),
        width,
        height,
        aspectRatio: data.aspectRatio || '16:9',
        orientation,
        fps: Math.max(0, Math.min(240, Number(data.fps) || 30)),
        size: Number(data.size || 0),
        ...(Number(data.fileLastModified) > 0
          ? { fileLastModified: Math.floor(Number(data.fileLastModified)) }
          : {}),
        category: data.category || 'unassigned',
        status: 'unused',
        usageCount: 0,
        isFavorite: Boolean(data.isFavorite),
        tags: Array.isArray(data.tags) ? data.tags.filter((tag): tag is string => typeof tag === 'string') : [],
        thumbnailUrl: bundledThumbUrl || bundledSampleUrl || '',
        objectUrl: bundledSampleUrl || '',
        hasAudio: typeof data.hasAudio === 'boolean' ? data.hasAudio : data.type !== 'image',
        createdAt: toIsoString(data.createdAt || data.updatedAt),
        ...(bundledSampleUrl ? { isSample: true } : {}),
        ...(data.driveFileId ? { driveFileId: String(data.driveFileId) } : {})
      };
    });

    const activeSeq =
      sequences.find((s) => s.id === pData.activeSequenceId) || sequences[0];

    return migrateProjectToLatest({
      id: safeProjId,
      name: String(pData.name || 'Projekt z chmury'),
      createdAt: toIsoString(pData.createdAt),
      updatedAt: toIsoString(pData.updatedAt),
      settings: pData.settings,
      mediaLibrary,
      timelineItems: activeSeq?.timelineItems || [],
      overlayItems: activeSeq?.overlayItems || [],
      audioTracks: activeSeq?.audioTracks || [],
      textLayers: activeSeq?.textLayers || [],
      sequences,
      activeSequenceId: activeSeq?.id || String(pData.activeSequenceId || ''),
      ...(pData.driveFolderId ? { driveFolderId: String(pData.driveFolderId) } : {})
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, projectPath);
  }
}

async function deleteOwnedSubcollectionDocuments(
  uid: string,
  projectId: string,
  subcollectionName: 'sequences' | 'mediaMeta' | 'exports'
): Promise<void> {
  const path = collection(db, 'users', uid, 'projects', projectId, subcollectionName);
  const pageSize = 400;
  let lastDocumentId: string | null = null;
  while (true) {
    const pageQuery: Query = lastDocumentId
      ? query(path, orderBy(documentId()), startAfter(lastDocumentId), limit(pageSize))
      : query(path, orderBy(documentId()), limit(pageSize));
    const snapshot = await getDocs(pageQuery);
    if (snapshot.empty) return;

    const ownedDocuments = snapshot.docs.filter((entry) =>
      isOwnedCloudProjectMetadata(entry.data().ownerId, uid)
    );
    if (ownedDocuments.length > 0) {
      const batch = writeBatch(db);
      ownedDocuments.forEach((entry) => batch.delete(entry.ref));
      await batch.commit();
    }

    // Continue through every page, including any explicitly foreign-owned
    // document which is deliberately preserved rather than deleted.
    lastDocumentId = snapshot.docs[snapshot.docs.length - 1].id;
    if (snapshot.size < pageSize) return;
  }
}

async function performCloudProjectDelete(uid: string, safeProjId: string): Promise<void> {
  const projectPath = `users/${uid}/projects/${safeProjId}`;
  try {
    // Deleting a Firestore parent document does not delete its subcollections.
    // Remove all project-owned metadata first, then remove the root document.
    await deleteOwnedSubcollectionDocuments(uid, safeProjId, 'sequences');
    await deleteOwnedSubcollectionDocuments(uid, safeProjId, 'mediaMeta');
    await deleteOwnedSubcollectionDocuments(uid, safeProjId, 'exports');
    await deleteDoc(doc(db, 'users', uid, 'projects', safeProjId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, projectPath);
  }
}

export function deleteCloudProject(projectId: string): Promise<void> {
  const user = auth.currentUser;
  if (!user) return Promise.resolve();
  const uid = user.uid;
  const safeProjId = safeId(projectId, 'proj');
  return enqueueProjectCloudOperation(uid, safeProjId, () =>
    performCloudProjectDelete(uid, safeProjId)
  );
}

export async function saveCloudExportRecord(
  projectId: string,
  record: Omit<CloudExportRecord, 'ownerId' | 'projectId' | 'createdAt'>
): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;
  const uid = user.uid;
  const safeProjId = safeId(projectId, 'proj');
  const safeExpId = safeId(record.id, 'exp');
  const path = `users/${uid}/projects/${safeProjId}/exports/${safeExpId}`;
  try {
    const projectRef = doc(db, 'users', uid, 'projects', safeProjId);
    const projectSnap = await getDoc(projectRef);
    if (!projectSnap.exists()) return;

    const payload: Record<string, unknown> = {
      ownerId: uid,
      projectId: safeProjId,
      fileName: clampString(record.fileName, 200, 'eksport.mp4'),
      resolutionLabel: clampString(record.resolutionLabel, 80, '1080p'),
      aspectRatio: record.aspectRatio,
      fps: record.fps,
      durationSec: Math.max(0, Math.min(86400, Number(record.durationSec) || 0)),
      sizeBytes: Math.max(0, Math.round(Number(record.sizeBytes) || 0)),
      mimeType: clampString(record.mimeType, 100, 'video/mp4'),
      createdAt: serverTimestamp()
    };
    if (record.driveWebViewLink) {
      payload.driveWebViewLink = clampString(record.driveWebViewLink, 500);
    }
    await setDoc(
      doc(db, 'users', uid, 'projects', safeProjId, 'exports', safeExpId),
      stripUndefinedDeepForFirestore(payload)
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function listCloudExports(projectId: string): Promise<CloudExportRecord[]> {
  const user = auth.currentUser;
  if (!user) return [];
  const uid = user.uid;
  const safeProjId = safeId(projectId, 'proj');
  const path = `users/${uid}/projects/${safeProjId}/exports`;
  try {
    const q = query(
      collection(db, 'users', uid, 'projects', safeProjId, 'exports'),
      where('ownerId', '==', uid),
      orderBy('createdAt', 'desc'),
      limit(20)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        ownerId: String(data.ownerId || uid),
        projectId: safeProjId,
        fileName: String(data.fileName || 'eksport.mp4'),
        resolutionLabel: String(data.resolutionLabel || ''),
        aspectRatio: data.aspectRatio || '16:9',
        fps: Number(data.fps || 30),
        durationSec: Number(data.durationSec || 0),
        sizeBytes: Number(data.sizeBytes || 0),
        mimeType: String(data.mimeType || 'video/mp4'),
        ...(data.driveWebViewLink ? { driveWebViewLink: String(data.driveWebViewLink) } : {}),
        createdAt: toIsoString(data.createdAt)
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}
