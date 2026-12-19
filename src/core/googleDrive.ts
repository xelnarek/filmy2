import type { MediaClip, ProjectState } from '../types/project';
import {
  findAudioSourceClip,
  findMissingProjectAssets,
  migrateProjectToLatest,
  sanitizeProjectForStorage
} from './timelineEngine.ts';
import { studioStorage, urlRegistry } from './storage.ts';
import { probeVideoMetadata } from './mediaProber.ts';
import { getOrCreateSfxWavUrl } from './sfxLibrary.ts';
import {
  createResumableChunkRange,
  isRetryableDriveUploadStatus,
  parseResumableRange
} from './resumableUpload.ts';

const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const PROJECT_FORMAT = 'kapi-studio-drive-project';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

export interface GoogleDriveProject {
  id: string;
  name: string;
  modifiedTime?: string;
  webViewLink?: string;
  clipDriveFileIds?: Record<string, string>;
}

export interface DriveMediaFile {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  modifiedTime?: string;
  thumbnailLink?: string;
  webViewLink?: string;
}

export interface DriveMediaPage {
  files: DriveMediaFile[];
  nextPageToken?: string;
}

export class DriveApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'DriveApiError';
    this.status = status;
  }
}

interface DriveFile {
  id: string;
  name: string;
  mimeType?: string;
  modifiedTime?: string;
  webViewLink?: string;
  thumbnailLink?: string;
  size?: string;
  appProperties?: Record<string, string>;
}

interface DriveListResponse {
  files?: DriveFile[];
  nextPageToken?: string;
}

function extractGoogleErrorMessage(body: string): string {
  try {
    const parsed = JSON.parse(body);
    return parsed?.error?.message || body;
  } catch {
    return body;
  }
}

function googleErrorMessage(status: number, message: string): string {
  if (status === 401) return 'Sesja Google wygasła. Połącz konto ponownie.';
  if (status === 403) {
    const detail = message.trim();
    const lower = detail.toLowerCase();
    if (/ratelimit|user.?rate.?limit|quota/.test(lower)) {
      return 'Google ograniczyło liczbę operacji na Dysku. Odczekaj chwilę i spróbuj ponownie.';
    }
    if (/accessnotconfigured|has not been used|disabled/.test(lower)) {
      return 'Google Drive API nie jest włączone w projekcie Google Cloud. Włącz usługę Google Drive API i spróbuj ponownie.';
    }
    if (/insufficient|scope|permission/.test(lower)) {
      return 'Konto Google nie przyznało wymaganych uprawnień do Dysku. Odłącz konto i połącz je ponownie, akceptując prośbę o dostęp.';
    }
    return detail
      ? `Google odmówiło dostępu do Dysku: ${detail}`
      : 'Google odmówiło dostępu. Sprawdź uprawnienia konta i konfigurację Google Drive API.';
  }
  if (status === 404) return 'Nie znaleziono pliku na Dysku Google.';
  if (status === 507) return 'Na Dysku Google może brakować miejsca.';
  return message || `Błąd Dysku Google (${status}).`;
}

async function fetchDriveWithRetry(
  url: string,
  init: RequestInit,
  maxAttempts = 3
): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await fetch(url, init);
      let shouldRetry = response.status === 429 || response.status >= 500;
      if (response.status === 403) {
        const body = await response.clone().text().catch(() => '');
        const message = extractGoogleErrorMessage(body).toLowerCase();
        shouldRetry = /ratelimit|rate.?limit|user.?rate.?limit|quota/.test(message);
      }
      if (shouldRetry && attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 450 * Math.pow(2, attempt - 1)));
        continue;
      }
      return response;
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 450 * Math.pow(2, attempt - 1)));
        continue;
      }
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error('Problem z połączeniem z Dyskiem Google.');
}

async function driveJson<T>(
  path: string,
  accessToken: string,
  init: RequestInit = {}
): Promise<T> {
  const response = await fetchDriveWithRetry(`${DRIVE_API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(init.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...(init.headers || {})
    }
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    const message = extractGoogleErrorMessage(body);
    throw new DriveApiError(response.status, googleErrorMessage(response.status, message));
  }

  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

async function driveBlob(fileId: string, accessToken: string): Promise<Blob> {
  const response = await fetchDriveWithRetry(
    `${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new DriveApiError(
      response.status,
      googleErrorMessage(response.status, extractGoogleErrorMessage(body))
    );
  }
  return response.blob();
}

/** Reads every page so large projects are not silently truncated at 100 files. */
async function listDriveFiles(
  query: string,
  accessToken: string,
  fields: string,
  orderBy?: string,
  pageSize = 100
): Promise<DriveFile[]> {
  const params = new URLSearchParams({
    q: query,
    pageSize: String(pageSize),
    fields: `nextPageToken,files(${fields})`
  });
  if (orderBy) params.set('orderBy', orderBy);

  const allFiles: DriveFile[] = [];
  let pageToken: string | undefined;

  do {
    if (pageToken) params.set('pageToken', pageToken);
    else params.delete('pageToken');

    const result = await driveJson<DriveListResponse>(`/files?${params.toString()}`, accessToken);
    allFiles.push(...(result.files || []));
    pageToken = result.nextPageToken;
  } while (pageToken);

  return allFiles;
}

/** Runs a bounded number of async tasks while preserving the original result order. */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  const limit = Math.max(1, Math.min(items.length || 1, Math.floor(concurrency) || 1));
  let nextIndex = 0;
  let hasError = false;
  let firstError: unknown;

  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (!hasError) {
      const index = nextIndex++;
      if (index >= items.length) return;
      try {
        results[index] = await mapper(items[index], index);
      } catch (error) {
        if (!hasError) {
          hasError = true;
          firstError = error;
        }
        return;
      }
    }
  });

  // Wait for every in-flight task before surfacing a failure so callers can clean up safely.
  await Promise.all(workers);
  if (hasError) throw firstError;
  return results;
}

async function listFolderContents(folderId: string, accessToken: string): Promise<DriveFile[]> {
  return listDriveFiles(
    `'${folderId}' in parents and trashed = false`,
    accessToken,
    'id,name,mimeType,size,modifiedTime,appProperties',
    'name'
  );
}

async function findOrCreateProjectFolder(
  project: ProjectState,
  accessToken: string
): Promise<DriveFile> {
  const projectId = project.id.replace(/'/g, "\\'");
  const query = encodeURIComponent(
    `trashed = false and mimeType = '${FOLDER_MIME}' and appProperties has { key = 'kapiStudio' and value = 'project' } and appProperties has { key = 'kapiProjectId' and value = '${projectId}' }`
  );
  const found = await driveJson<DriveListResponse>(
    `/files?q=${query}&pageSize=10&orderBy=modifiedTime desc&fields=files(id,name,mimeType,modifiedTime,appProperties)`,
    accessToken
  );
  if (found.files?.[0]) return found.files[0];

  return driveJson<DriveFile>('/files?fields=id,name,mimeType,modifiedTime,appProperties', accessToken, {
    method: 'POST',
    body: JSON.stringify({
      name: `Kapi-Studio — ${project.name}`,
      mimeType: FOLDER_MIME,
      appProperties: {
        kapiStudio: 'project',
        kapiProjectId: project.id
      }
    })
  });
}

async function getBlobFromSource(
  file: File | undefined,
  objectUrl: string | undefined,
  fileName: string
): Promise<Blob> {
  if (file instanceof Blob && file.size > 0) return file;
  if (!objectUrl) {
    throw new Error(`Brak lokalnego pliku „${fileName}”. Nie zapisano projektu na Dysku, aby uniknąć niepełnej kopii.`);
  }

  const response = await fetch(objectUrl);
  if (!response.ok) {
    throw new Error(`Nie udało się odczytać pliku „${fileName}" z lokalnej pamięci.`);
  }
  const blob = await response.blob();
  if (blob.size === 0) throw new Error(`Plik „${fileName}” jest pusty.`);
  return blob;
}

async function uploadDriveFile(
  folderId: string,
  assetKey: string,
  fileName: string,
  mimeType: string,
  blob: Blob,
  accessToken: string,
  existingFile?: DriveFile
): Promise<DriveFile> {
  const metadata = {
    name: fileName,
    mimeType,
    parents: existingFile ? undefined : [folderId],
    appProperties: {
      kapiStudio: 'asset',
      kapiAssetKey: assetKey
    }
  };
  const fields = 'id,name,mimeType,size,modifiedTime,appProperties';

  // Use resumable uploads for larger video/audio assets. This avoids buffering
  // a huge multipart body and follows Drive's recommended large-file flow.
  if (blob.size > 5 * 1024 * 1024) {
    const sessionUrl = existingFile
      ? `${DRIVE_UPLOAD_API}/files/${encodeURIComponent(existingFile.id)}?uploadType=resumable&fields=${fields}`
      : `${DRIVE_UPLOAD_API}/files?uploadType=resumable&fields=${fields}`;
    return uploadBlobWithSessionRecovery({
      sessionUrl,
      method: existingFile ? 'PATCH' : 'POST',
      accessToken,
      mimeType,
      blob,
      metadata
    });
  }

  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
  form.append('file', blob, fileName);

  const endpoint = existingFile
    ? `${DRIVE_UPLOAD_API}/files/${encodeURIComponent(existingFile.id)}?uploadType=multipart&fields=${fields}`
    : `${DRIVE_UPLOAD_API}/files?uploadType=multipart&fields=${fields}`;

  const response = await fetchDriveWithRetry(endpoint, {
    method: existingFile ? 'PATCH' : 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
    body: form
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new DriveApiError(
      response.status,
      googleErrorMessage(response.status, extractGoogleErrorMessage(body))
    );
  }
  return (await response.json()) as DriveFile;
}

export async function listKapiDriveProjects(accessToken: string): Promise<GoogleDriveProject[]> {
  const files = await listDriveFiles(
    `trashed = false and mimeType = '${FOLDER_MIME}' and appProperties has { key = 'kapiStudio' and value = 'project' }`,
    accessToken,
    'id,name,modifiedTime,webViewLink',
    'modifiedTime desc'
  );
  return files.map((file) => ({
    id: file.id,
    name: file.name,
    modifiedTime: file.modifiedTime,
    webViewLink: file.webViewLink
  }));
}

export async function findExistingProjectFolder(
  projectId: string,
  accessToken: string
): Promise<GoogleDriveProject | null> {
  const escapedId = projectId.replace(/'/g, "\\'");
  const query = encodeURIComponent(
    `trashed = false and mimeType = '${FOLDER_MIME}' and appProperties has { key = 'kapiStudio' and value = 'project' } and appProperties has { key = 'kapiProjectId' and value = '${escapedId}' }`
  );
  const found = await driveJson<DriveListResponse>(
    `/files?q=${query}&pageSize=1&orderBy=modifiedTime desc&fields=files(id,name,modifiedTime,webViewLink)`,
    accessToken
  );
  const first = found.files?.[0];
  if (!first) return null;
  return {
    id: first.id,
    name: first.name,
    modifiedTime: first.modifiedTime,
    webViewLink: first.webViewLink
  };
}

export async function trashDriveProject(folderId: string, accessToken: string): Promise<void> {
  await driveJson<DriveFile>(`/files/${encodeURIComponent(folderId)}?fields=id`, accessToken, {
    method: 'PATCH',
    body: JSON.stringify({ trashed: true })
  });
}

export async function listDriveMediaFiles(
  accessToken: string,
  searchQuery = '',
  pageToken?: string
): Promise<DriveMediaPage> {
  const mediaFilter =
    "trashed = false and (mimeType contains 'video/' or mimeType contains 'image/' or mimeType contains 'audio/')";
  const cleaned = searchQuery.trim().replace(/['\\]/g, ' ').trim();
  const query = cleaned
    ? `${mediaFilter} and name contains '${cleaned}'`
    : mediaFilter;

  const params = new URLSearchParams({
    q: query,
    pageSize: '40',
    orderBy: 'modifiedTime desc',
    fields: 'nextPageToken,files(id,name,mimeType,size,modifiedTime,thumbnailLink,webViewLink)'
  });
  if (pageToken) params.set('pageToken', pageToken);

  const result = await driveJson<DriveListResponse>(`/files?${params.toString()}`, accessToken);
  return {
    files: (result.files || []).map((file) => ({
      id: file.id,
      name: file.name,
      mimeType: file.mimeType || 'application/octet-stream',
      sizeBytes: Number(file.size || 0),
      modifiedTime: file.modifiedTime,
      thumbnailLink: file.thumbnailLink,
      webViewLink: file.webViewLink
    })),
    nextPageToken: result.nextPageToken
  };
}

export async function downloadDriveMediaFile(
  file: DriveMediaFile,
  accessToken: string
): Promise<File> {
  const blob = await driveBlob(file.id, accessToken);
  return new File([blob], file.name, {
    type: file.mimeType || blob.type || 'application/octet-stream'
  });
}

export async function saveProjectToGoogleDrive(
  project: ProjectState,
  accessToken: string
): Promise<GoogleDriveProject> {
  const folder = await findOrCreateProjectFolder(project, accessToken);
  const existingFiles = await listFolderContents(folder.id, accessToken);
  const existingByKey = new Map(
    existingFiles
      .filter((file) => file.appProperties?.kapiAssetKey)
      .map((file) => [file.appProperties!.kapiAssetKey, file])
  );
  const assets: Array<{
    key: string;
    fileId: string;
    name: string;
    mimeType: string;
  }> = [];

  for (const clip of project.mediaLibrary) {
    if (clip.isSample) continue;
    const blob = await getBlobFromSource(clip.file, clip.objectUrl, clip.name);
    const mimeType = clip.mimeType || blob.type || 'application/octet-stream';
    const uploaded = await uploadDriveFile(
      folder.id,
      `clip:${clip.id}`,
      clip.name,
      mimeType,
      blob,
      accessToken,
      existingByKey.get(`clip:${clip.id}`)
    );
    assets.push({
      key: `clip:${clip.id}`,
      fileId: uploaded.id,
      name: clip.name,
      mimeType
    });
  }

  const allAudioTracks = Array.from(
    new Map(
      [...project.sequences.flatMap((sequence) => sequence.audioTracks), ...project.audioTracks]
        .map((track) => [track.id, track])
    ).values()
  );

  for (const track of allAudioTracks) {
    if (track.sfxId) continue;
    const matchingClip = project.mediaLibrary.find(
      (clip) => clip.type === 'audio' &&
        ((track.mediaClipId && clip.id === track.mediaClipId) ||
          (track.objectUrl && clip.objectUrl === track.objectUrl) ||
          (track.file && clip.file === track.file))
    );

    if (matchingClip) {
      const matchedAsset = assets.find((asset) => asset.key === `clip:${matchingClip.id}`);
      if (matchedAsset) {
        assets.push({
          key: `audio:${track.id}`,
          fileId: matchedAsset.fileId,
          name: track.name,
          mimeType: matchedAsset.mimeType
        });
        continue;
      }
    }

    const blob = await getBlobFromSource(track.file, track.objectUrl, track.name);
    const mimeType = track.file?.type || blob.type || 'audio/wav';
    const uploaded = await uploadDriveFile(
      folder.id,
      `audio:${track.id}`,
      track.name,
      mimeType,
      blob,
      accessToken,
      existingByKey.get(`audio:${track.id}`)
    );
    assets.push({
      key: `audio:${track.id}`,
      fileId: uploaded.id,
      name: track.name,
      mimeType
    });
  }

  const clipDriveFileIds: Record<string, string> = {};
  for (const asset of assets) {
    if (asset.key.startsWith('clip:')) {
      clipDriveFileIds[asset.key.slice(5)] = asset.fileId;
    }
  }

  const sanitizedForManifest = sanitizeProjectForStorage({
    ...project,
    driveFolderId: folder.id,
    mediaLibrary: project.mediaLibrary.map((clip) =>
      clipDriveFileIds[clip.id] ? { ...clip, driveFileId: clipDriveFileIds[clip.id] } : clip
    )
  });

  const payload = {
    format: PROJECT_FORMAT,
    version: 1,
    savedAt: new Date().toISOString(),
    project: sanitizedForManifest,
    assets
  };
  const jsonBlob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
  const savedManifest = await uploadDriveFile(
    folder.id,
    'project',
    'kapi-studio-project.json',
    'application/json',
    jsonBlob,
    accessToken,
    existingByKey.get('project')
  );

  // Keep the folder name in sync with the current project title.
  await driveJson<DriveFile>(`/files/${encodeURIComponent(folder.id)}?fields=id,name`, accessToken, {
    method: 'PATCH',
    body: JSON.stringify({ name: `Kapi-Studio — ${project.name}` })
  });

  // Remove only assets previously created by Kapi-Studio and no longer
  // referenced by the newly saved manifest. Run this after the manifest write:
  // if any upload fails, the previous complete cloud backup remains intact.
  const retainedAssetIds = new Set(assets.map((asset) => asset.fileId));
  const orphanedAssets = existingFiles.filter(
    (file) =>
      file.appProperties?.kapiStudio === 'asset' &&
      Boolean(file.appProperties?.kapiAssetKey) &&
      !retainedAssetIds.has(file.id)
  );
  await mapWithConcurrency(orphanedAssets, 3, async (file) => {
    try {
      await driveJson<DriveFile>(
        `/files/${encodeURIComponent(file.id)}?fields=id`,
        accessToken,
        {
          method: 'PATCH',
          body: JSON.stringify({ trashed: true })
        }
      );
    } catch {
      // The new backup is already complete. Cleanup is best-effort so a
      // transient Drive error cannot turn a successful save into a false failure.
    }
  });

  return {
    id: folder.id,
    name: `Kapi-Studio — ${project.name}`,
    modifiedTime: savedManifest.modifiedTime || new Date().toISOString(),
    clipDriveFileIds
  };
}

export interface DriveMediaRecoveryResult {
  project: ProjectState;
  restoredClipCount: number;
  restoredAudioCount: number;
  stillMissingCount: number;
  driveFolderId: string;
}

/**
 * Automatically downloads missing media assets for a cloud-loaded project from its Google Drive folder,
 * persists blobs locally into IndexedDB, and re-links fresh objectUrls.
 */
export async function restoreMissingMediaFromGoogleDrive(
  project: ProjectState,
  accessToken: string,
  options?: {
    onProgress?: (completed: number, total: number, currentName: string) => void;
    persistBlob?: (id: string, blob: Blob) => Promise<void>;
    createObjectUrl?: (blob: Blob | File) => string;
  }
): Promise<DriveMediaRecoveryResult> {
  const persistBlob =
    options?.persistBlob ?? ((id: string, blob: Blob) => studioStorage.saveMediaBlob(id, blob));
  const createObjectUrl = options?.createObjectUrl ?? ((blob: Blob | File) => urlRegistry.create(blob));

  let folderId = project.driveFolderId || '';
  let folderFiles: DriveFile[] = [];

  if (folderId) {
    try {
      folderFiles = await listFolderContents(folderId, accessToken);
    } catch (error) {
      if (error instanceof DriveApiError && error.status === 404) {
        folderId = '';
      } else {
        throw error;
      }
    }
  }

  if (!folderId) {
    const existingFolder = await findExistingProjectFolder(project.id, accessToken);
    if (!existingFolder) {
      throw new Error(
        'Nie znaleziono folderu tego projektu na Dysku Google. Zapisz najpierw projekt wraz z plikami na pierwszym urządzeniu (ikona Dysku Google).'
      );
    }
    folderId = existingFolder.id;
    folderFiles = await listFolderContents(folderId, accessToken);
  }

  const byAssetKey = new Map<string, DriveFile>();
  const byFileId = new Map<string, DriveFile>();
  const byName = new Map<string, DriveFile>();

  for (const f of folderFiles) {
    byFileId.set(f.id, f);
    if (f.appProperties?.kapiAssetKey) {
      byAssetKey.set(f.appProperties.kapiAssetKey, f);
    }
    if (f.name && !byName.has(f.name)) {
      byName.set(f.name, f);
    }
  }

  const manifestAssets = new Map<string, string>();
  const manifestFile = byAssetKey.get('project');
  if (manifestFile) {
    try {
      const blob = await driveBlob(manifestFile.id, accessToken);
      const parsed = JSON.parse(await blob.text()) as {
        assets?: Array<{ key: string; fileId: string }>;
      };
      (parsed.assets || []).forEach((asset) => {
        if (asset.key && asset.fileId) manifestAssets.set(asset.key, asset.fileId);
      });
    } catch {
      // Fall back to direct folder appProperties / clip.driveFileId matching.
    }
  }

  const missing = findMissingProjectAssets(project);
  const totalWork = missing.missingClips.length + missing.missingAudioTracks.length;
  let completedWork = 0;

  const missingClipSet = new Set(missing.missingClips.map((c) => c.id));
  let restoredClipCount = 0;

  const updatedMediaLibrary: MediaClip[] = await mapWithConcurrency(
    project.mediaLibrary,
    3,
    async (clip) => {
      if (!missingClipSet.has(clip.id)) {
        return clip;
      }

      const targetDriveFileId =
        (clip.driveFileId && byFileId.has(clip.driveFileId) ? clip.driveFileId : undefined) ||
        byAssetKey.get(`clip:${clip.id}`)?.id ||
        manifestAssets.get(`clip:${clip.id}`) ||
        clip.driveFileId ||
        byName.get(clip.name)?.id;

      if (!targetDriveFileId) {
        completedWork += 1;
        options?.onProgress?.(completedWork, totalWork, clip.name);
        return clip;
      }

      try {
        const blob = await driveBlob(targetDriveFileId, accessToken);
        const file = new File([blob], clip.name, {
          type: clip.mimeType || blob.type || 'application/octet-stream'
        });
        await persistBlob(clip.id, file);
        const objectUrl = createObjectUrl(file);
        let thumbnailUrl = clip.thumbnailUrl || (clip.type === 'image' ? objectUrl : '');
        if (!thumbnailUrl && clip.type === 'video' && typeof document !== 'undefined') {
          try {
            const probed = await probeVideoMetadata(file, objectUrl);
            thumbnailUrl = probed.thumbnailUrl;
          } catch {
            // Non-blocking thumbnail generation
          }
        }
        restoredClipCount += 1;
        completedWork += 1;
        options?.onProgress?.(completedWork, totalWork, clip.name);
        return {
          ...clip,
          driveFileId: targetDriveFileId,
          file,
          objectUrl,
          thumbnailUrl
        };
      } catch (err) {
        if (err instanceof DriveApiError && err.status === 401) {
          throw err;
        }
        completedWork += 1;
        options?.onProgress?.(completedWork, totalWork, clip.name);
        return clip;
      }
    }
  );

  let restoredAudioCount = 0;
  const restoredAudioCache = new Map<string, { file: File; objectUrl: string }>();

  const recoverAudioTrack = async <T extends ProjectState['audioTracks'][number]>(track: T): Promise<T> => {
    if (track.sfxId) {
      return { ...track, objectUrl: getOrCreateSfxWavUrl(track.sfxId) };
    }
    if (track.objectUrl) return track;

    const linkedClip = findAudioSourceClip(track, updatedMediaLibrary);
    if (linkedClip?.objectUrl) {
      return {
        ...track,
        mediaClipId: linkedClip.id,
        file: linkedClip.file,
        objectUrl: linkedClip.objectUrl
      };
    }

    const cached = restoredAudioCache.get(track.id);
    if (cached) {
      return { ...track, file: cached.file, objectUrl: cached.objectUrl };
    }

    const driveId =
      byAssetKey.get(`audio:${track.id}`)?.id ||
      manifestAssets.get(`audio:${track.id}`) ||
      byName.get(track.name)?.id;
    if (!driveId) {
      completedWork += 1;
      options?.onProgress?.(completedWork, totalWork, track.name);
      return track;
    }

    try {
      const blob = await driveBlob(driveId, accessToken);
      const file = new File([blob], track.name, { type: blob.type || 'audio/wav' });
      await persistBlob(track.id, file);
      const objectUrl = createObjectUrl(file);
      restoredAudioCache.set(track.id, { file, objectUrl });
      restoredAudioCount += 1;
      completedWork += 1;
      options?.onProgress?.(completedWork, totalWork, track.name);
      return { ...track, file, objectUrl };
    } catch (err) {
      if (err instanceof DriveApiError && err.status === 401) {
        throw err;
      }
      completedWork += 1;
      options?.onProgress?.(completedWork, totalWork, track.name);
      return track;
    }
  };

  const audioTracks = await mapWithConcurrency(project.audioTracks, 2, recoverAudioTrack);
  const sequences = await mapWithConcurrency(project.sequences, 2, async (seq) => ({
    ...seq,
    audioTracks: await mapWithConcurrency(seq.audioTracks, 2, recoverAudioTrack)
  }));

  const updatedProject: ProjectState = {
    ...project,
    driveFolderId: folderId,
    mediaLibrary: updatedMediaLibrary,
    audioTracks,
    sequences
  };

  const remaining = findMissingProjectAssets(updatedProject);

  return {
    project: updatedProject,
    restoredClipCount,
    restoredAudioCount,
    stillMissingCount: remaining.totalMissingCount,
    driveFolderId: folderId
  };
}

export async function loadProjectFromGoogleDrive(
  folderId: string,
  accessToken: string
): Promise<ProjectState> {
  const files = await listFolderContents(folderId, accessToken);
  const manifestFile = files.find((file) => file.appProperties?.kapiAssetKey === 'project');
  if (!manifestFile) throw new Error('Ten folder nie zawiera kopii projektu Kapi-Studio.');

  const manifestBlob = await driveBlob(manifestFile.id, accessToken);
  const payload = JSON.parse(await manifestBlob.text()) as {
    format?: string;
    project?: unknown;
    assets?: Array<{ key: string; fileId: string; name: string; mimeType: string }>;
  };
  if (payload.format !== PROJECT_FORMAT || !payload.project) {
    throw new Error('Plik na Dysku nie jest poprawną kopią projektu Kapi-Studio.');
  }

  const project = migrateProjectToLatest(payload.project);
  if (!project) throw new Error('Nie udało się odczytać struktury projektu.');

  const assets = new Map((payload.assets || []).map((asset) => [asset.key, asset]));
  const fileCache = new Map<string, { file: File; objectUrl: string }>();
  const pendingFileLoads = new Map<string, Promise<{ file: File; objectUrl: string }>>();

  const loadAsset = async (key: string) => {
    const asset = assets.get(key);
    if (!asset) return undefined;
    const cached = fileCache.get(asset.fileId);
    if (cached) return cached;

    const pending = pendingFileLoads.get(asset.fileId);
    if (pending) return pending;

    const loading = (async () => {
      const blob = await driveBlob(asset.fileId, accessToken);
      const file = new File([blob], asset.name, {
        type: asset.mimeType || blob.type || 'application/octet-stream'
      });
      const objectUrl = urlRegistry.create(file);
      const result = { file, objectUrl };
      fileCache.set(asset.fileId, result);
      return result;
    })();
    pendingFileLoads.set(asset.fileId, loading);
    try {
      return await loading;
    } finally {
      pendingFileLoads.delete(asset.fileId);
    }
  };

  try {
    const mediaLibrary = await mapWithConcurrency(
      project.mediaLibrary,
      3,
      async (clip) => {
        const loaded = await loadAsset(`clip:${clip.id}`);
        if (!loaded) return clip;
        return {
          ...clip,
          file: loaded.file,
          objectUrl: loaded.objectUrl,
          thumbnailUrl: clip.type === 'image' ? loaded.objectUrl : clip.thumbnailUrl
        };
      }
    );

    const allAudioTracks = Array.from(
      new Map(
        [...project.audioTracks, ...project.sequences.flatMap((sequence) => sequence.audioTracks)]
          .map((track) => [track.id, track])
      ).values()
    );
    const restoredAllAudio = await mapWithConcurrency(
      allAudioTracks,
      3,
      async (track) => {
        if (track.sfxId) {
          return { ...track, objectUrl: getOrCreateSfxWavUrl(track.sfxId) };
        }

        const linkedClip = findAudioSourceClip(track, mediaLibrary);
        if (linkedClip?.objectUrl || linkedClip?.file) {
          return {
            ...track,
            mediaClipId: linkedClip.id,
            file: linkedClip.file,
            objectUrl: linkedClip.objectUrl || ''
          };
        }

        const loaded = await loadAsset(`audio:${track.id}`);
        if (!loaded) return track;
        return { ...track, file: loaded.file, objectUrl: loaded.objectUrl };
      }
    );

    const audioById = new Map(restoredAllAudio.map((track) => [track.id, track]));
    const audioTracks = project.audioTracks.map((track) => audioById.get(track.id) || track);
    const sequences = project.sequences.map((sequence) => ({
      ...sequence,
      audioTracks: sequence.audioTracks.map((track) => audioById.get(track.id) || track)
    }));

    return {
      ...project,
      mediaLibrary,
      audioTracks,
      sequences
    };
  } catch (error) {
    fileCache.forEach((entry) => urlRegistry.release(entry.objectUrl));
    fileCache.clear();
    throw error;
  }
}

export interface DriveExportUploadResult {
  fileId: string;
  fileName: string;
  folderName: string;
  webViewLink?: string;
}

const EXPORTS_FOLDER_NAME = 'Kapi-Studio — Eksporty';

async function findOrCreateExportsFolder(accessToken: string): Promise<DriveFile> {
  const query = encodeURIComponent(
    `trashed = false and mimeType = '${FOLDER_MIME}' and appProperties has { key = 'kapiStudio' and value = 'exports' }`
  );
  const found = await driveJson<DriveListResponse>(
    `/files?q=${query}&pageSize=5&orderBy=modifiedTime desc&fields=files(id,name,mimeType,modifiedTime)`,
    accessToken
  );
  if (found.files?.[0]) return found.files[0];

  return driveJson<DriveFile>('/files?fields=id,name,mimeType,modifiedTime', accessToken, {
    method: 'POST',
    body: JSON.stringify({
      name: EXPORTS_FOLDER_NAME,
      mimeType: FOLDER_MIME,
      appProperties: {
        kapiStudio: 'exports'
      }
    })
  });
}

export async function findExportedVideoInDrive(
  fileName: string,
  accessToken: string
): Promise<{ id: string; name: string; webViewLink?: string } | null> {
  const folder = await findOrCreateExportsFolder(accessToken);
  const escapedName = fileName.replace(/['\\]/g, '\\$&');
  const query = encodeURIComponent(
    `'${folder.id}' in parents and trashed = false and name = '${escapedName}'`
  );
  const found = await driveJson<DriveListResponse>(
    `/files?q=${query}&pageSize=1&orderBy=modifiedTime desc&fields=files(id,name,webViewLink)`,
    accessToken
  );
  const existing = found.files?.[0];
  return existing ? { id: existing.id, name: existing.name, webViewLink: existing.webViewLink } : null;
}

interface ResumablePutResult {
  status: number;
  range: string | null;
  location: string | null;
  responseText: string;
}

function putResumableChunk(
  uploadUrl: string,
  chunk: Blob,
  mimeType: string,
  contentRange: string,
  onProgress?: (loadedBytes: number) => void,
  baseOffset = 0
): Promise<ResumablePutResult> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', uploadUrl);
    xhr.timeout = 120_000;
    xhr.setRequestHeader('Content-Type', mimeType || 'application/octet-stream');
    xhr.setRequestHeader('Content-Range', contentRange);

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        onProgress?.(baseOffset + Math.min(chunk.size, event.loaded));
      }
    };
    xhr.onload = () => resolve({
      status: xhr.status,
      range: xhr.getResponseHeader('Range'),
      location: xhr.getResponseHeader('Location'),
      responseText: xhr.responseText || ''
    });
    xhr.onerror = () => reject(new Error('Błąd sieci podczas przesyłania fragmentu na Dysk Google.'));
    xhr.ontimeout = () => reject(new Error('Przekroczono czas wysyłania fragmentu na Dysk Google.'));
    xhr.send(chunk);
  });
}

async function queryResumableUploadState(
  uploadUrl: string,
  totalBytes: number,
  mimeType: string
): Promise<{ nextOffset: number; completedFile?: DriveFile; location?: string }> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch(uploadUrl, {
        method: 'PUT',
        headers: {
          'Content-Range': `bytes */${totalBytes}`,
          'Content-Type': mimeType || 'application/octet-stream'
        },
        body: new Blob([])
      });

      if (response.status === 308) {
        return {
          nextOffset: parseResumableRange(response.headers.get('Range'), totalBytes),
          location: response.headers.get('Location') || undefined
        };
      }
      if (response.status >= 200 && response.status < 300) {
        const body = await response.text();
        try {
          return {
            nextOffset: totalBytes,
            completedFile: JSON.parse(body) as DriveFile,
            location: response.headers.get('Location') || undefined
          };
        } catch {
          throw new Error('Google Drive zakończyło przesyłanie, ale zwróciło nieprawidłowe metadane pliku.');
        }
      }

      const body = await response.text().catch(() => '');
      const googleMessage = extractGoogleErrorMessage(body);
      if (isRetryableDriveUploadStatus(response.status, googleMessage) && attempt < 3) {
        await new Promise((resolve) => setTimeout(resolve, 500 * Math.pow(2, attempt - 1)));
        continue;
      }
      throw new DriveApiError(
        response.status,
        googleErrorMessage(response.status, googleMessage)
      );
    } catch (error) {
      lastError = error;
      if (
        error instanceof DriveApiError &&
        !isRetryableDriveUploadStatus(error.status)
      ) {
        throw error;
      }
      if (attempt < 3) {
        await new Promise((resolve) => setTimeout(resolve, 500 * Math.pow(2, attempt - 1)));
      }
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error('Nie udało się sprawdzić stanu sesji przesyłania na Dysk Google.');
}

async function createDriveResumableSession(options: {
  sessionUrl: string;
  method: 'POST' | 'PATCH';
  accessToken: string;
  mimeType: string;
  blob: Blob;
  metadata: Record<string, unknown>;
}): Promise<string> {
  const response = await fetchDriveWithRetry(options.sessionUrl, {
    method: options.method,
    headers: {
      Authorization: `Bearer ${options.accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': options.mimeType,
      'X-Upload-Content-Length': String(options.blob.size)
    },
    body: JSON.stringify(options.metadata)
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new DriveApiError(
      response.status,
      googleErrorMessage(response.status, extractGoogleErrorMessage(body))
    );
  }

  const uploadUrl = response.headers.get('Location');
  if (!uploadUrl) {
    throw new Error('Google Drive nie zwrócił adresu sesji przesyłania pliku.');
  }
  return uploadUrl;
}

async function uploadBlobWithSessionRecovery(options: {
  sessionUrl: string;
  method: 'POST' | 'PATCH';
  accessToken: string;
  mimeType: string;
  blob: Blob;
  metadata: Record<string, unknown>;
  onProgress?: (pct: number) => void;
}): Promise<DriveFile> {
  const createSession = () =>
    createDriveResumableSession({
      sessionUrl: options.sessionUrl,
      method: options.method,
      accessToken: options.accessToken,
      mimeType: options.mimeType,
      blob: options.blob,
      metadata: options.metadata
    });

  let uploadUrl = await createSession();
  try {
    return await uploadBlobToResumableUri(uploadUrl, options.blob, options.mimeType, options.onProgress);
  } catch (error) {
    // Drive resumable sessions expire after inactivity. A 404/410 means the
    // session itself is gone; create a fresh session and retry the whole Blob once.
    if (!(error instanceof DriveApiError) || (error.status !== 404 && error.status !== 410)) {
      throw error;
    }
    uploadUrl = await createSession();
    return uploadBlobToResumableUri(uploadUrl, options.blob, options.mimeType, options.onProgress);
  }
}

/**
 * Uploads large files in 8 MiB chunks. When the connection drops, asks Drive
 * which byte range it has committed and resumes from that exact offset instead
 * of restarting the whole file.
 */
function uploadBlobToResumableUri(
  uploadUrl: string,
  blob: Blob,
  mimeType: string,
  onProgress?: (pct: number) => void
): Promise<DriveFile> {
  return (async () => {
    if (blob.size <= 0) throw new Error('Nie można wysłać pustego pliku na Dysk Google.');

    let currentUploadUrl = uploadUrl;
    let nextOffset = 0;
    let retryCount = 0;
    const maxRetries = 4;
    const reportProgress = (bytes: number) => {
      onProgress?.(Math.min(99, Math.max(0, Math.round((bytes / blob.size) * 100))));
    };

    while (nextOffset < blob.size) {
      const range = createResumableChunkRange(nextOffset, blob.size);
      if (!range) throw new Error('Nieprawidłowy zakres fragmentu podczas wysyłania na Dysk Google.');

      try {
        const result = await putResumableChunk(
          currentUploadUrl,
          blob.slice(range.start, range.endExclusive, mimeType),
          mimeType,
          range.contentRange,
          reportProgress,
          range.start
        );

        if (result.location) currentUploadUrl = result.location;

        if (result.status >= 200 && result.status < 300) {
          try {
            onProgress?.(100);
            return JSON.parse(result.responseText) as DriveFile;
          } catch {
            throw new Error('Google Drive zwróciło nieprawidłowe metadane po przesłaniu pliku.');
          }
        }

        if (result.status === 308) {
          const acknowledgedOffset = parseResumableRange(result.range, blob.size);
          if (acknowledgedOffset > nextOffset) {
            nextOffset = acknowledgedOffset;
            retryCount = 0;
            reportProgress(nextOffset);
            continue;
          }
        } else if (!isRetryableDriveUploadStatus(
          result.status,
          extractGoogleErrorMessage(result.responseText)
        )) {
          throw new DriveApiError(
            result.status,
            googleErrorMessage(result.status, extractGoogleErrorMessage(result.responseText))
          );
        }

        // A 308 without a useful Range header, or a transient HTTP status,
        // requires a status query before any bytes are resent.
      } catch (error) {
        if (
          error instanceof DriveApiError &&
          !isRetryableDriveUploadStatus(error.status, error.message)
        ) {
          throw error;
        }
      }

      if (retryCount >= maxRetries) {
        throw new Error('Nie udało się wznowić przesyłania pliku na Dysk Google po kilku próbach.');
      }
      const previousOffset = nextOffset;
      await new Promise((resolve) => setTimeout(resolve, 500 * Math.pow(2, retryCount)));
      const state = await queryResumableUploadState(currentUploadUrl, blob.size, mimeType);
      if (state.location) currentUploadUrl = state.location;
      if (state.completedFile) {
        onProgress?.(100);
        return state.completedFile;
      }
      nextOffset = Math.max(nextOffset, state.nextOffset);
      reportProgress(nextOffset);
      retryCount = nextOffset > previousOffset ? 0 : retryCount + 1;
    }

    // The final chunk should normally return the completed file (200/201).
    // If Drive only acknowledged the final byte range with 308, confirm completion.
    const finalState = await queryResumableUploadState(currentUploadUrl, blob.size, mimeType);
    if (finalState.completedFile) {
      onProgress?.(100);
      return finalState.completedFile;
    }
    throw new Error('Dysk Google potwierdził odebranie danych, ale nie zakończył sesji pliku.');
  })();
}

export async function uploadExportedVideoToDrive(options: {
  blob: Blob;
  fileName: string;
  mimeType: string;
  projectName: string;
  accessToken: string;
  existingFileId?: string;
  onProgress?: (pct: number) => void;
}): Promise<DriveExportUploadResult> {
  const { blob, fileName, mimeType, projectName, accessToken, existingFileId, onProgress } = options;
  const safeMime = mimeType || blob.type || 'video/webm';
  const folder = await findOrCreateExportsFolder(accessToken);
  const fields = 'id,name,mimeType,size,modifiedTime,webViewLink';

  const metadata = {
    name: fileName,
    mimeType: safeMime,
    ...(existingFileId ? {} : { parents: [folder.id] }),
    appProperties: {
      kapiStudio: 'exported_video',
      kapiProjectName: projectName.slice(0, 100)
    }
  };

  onProgress?.(2);

  const sessionUrl = existingFileId
    ? `${DRIVE_UPLOAD_API}/files/${encodeURIComponent(existingFileId)}?uploadType=resumable&fields=${fields}`
    : `${DRIVE_UPLOAD_API}/files?uploadType=resumable&fields=${fields}`;

  const uploaded = await uploadBlobWithSessionRecovery({
    sessionUrl,
    method: existingFileId ? 'PATCH' : 'POST',
    accessToken,
    mimeType: safeMime,
    blob,
    metadata,
    onProgress
  });

  return {
    fileId: uploaded.id,
    fileName: uploaded.name || fileName,
    folderName: folder.name || EXPORTS_FOLDER_NAME,
    webViewLink:
      uploaded.webViewLink || `https://drive.google.com/file/d/${encodeURIComponent(uploaded.id)}/view`
  };
}

