import type { ProjectState } from '../../types/project.ts';
import { getResolutionDimensions } from '../timelineEngine.ts';
import { composeTimelineFrame, type ActiveOverlayRenderInput } from './frameComposer.ts';
import { requiresWebglColorPipeline } from '../colorPresets.ts';
import { loadParsedLocalLut } from '../lutStorage.ts';
import { createExportColorGrader, type WebglColorGrader } from '../webglColorGrader.ts';

export interface RenderThumbnailOptions {
  width?: number;
  height?: number;
  mimeType?: 'image/jpeg' | 'image/png';
  quality?: number;
  includeSubtitles?: boolean;
  includeLetterbox?: boolean;
}

export interface RenderThumbnailResult {
  blob: Blob;
  width: number;
  height: number;
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    let settled = false;
    const finish = (result: HTMLImageElement | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      img.onload = null;
      img.onerror = null;
      if (!result) img.src = '';
      resolve(result);
    };
    const timeout = window.setTimeout(() => finish(null), 20_000);
    img.crossOrigin = 'anonymous';
    img.onload = () => finish(img);
    img.onerror = () => finish(null);
    img.src = src;
  });
}

function loadVideo(src: string): Promise<HTMLVideoElement | null> {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    let settled = false;
    const finish = (loaded: boolean) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      video.onloadeddata = null;
      video.onerror = null;
      if (!loaded) {
        try {
          video.pause();
          video.removeAttribute('src');
          video.load();
        } catch {}
      }
      resolve(loaded ? video : null);
    };
    const timeout = window.setTimeout(() => finish(video.readyState >= 2), 20_000);
    video.crossOrigin = 'anonymous';
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.onloadeddata = () => finish(video.readyState >= 2);
    video.onerror = () => finish(false);
    video.src = src;
    video.load();
  });
}

async function seekVideo(video: HTMLVideoElement, targetSec: number, timeoutMs = 800): Promise<void> {
  if (!Number.isFinite(targetSec)) return;
  const clamped = Math.max(
    0,
    Number.isFinite(video.duration) && video.duration > 0
      ? Math.min(video.duration - 0.02, targetSec)
      : targetSec
  );
  if (Math.abs(video.currentTime - clamped) <= 0.04) return;
  await new Promise<void>((res) => {
    let doneFlag = false;
    const done = () => {
      if (doneFlag) return;
      doneFlag = true;
      clearTimeout(timer);
      res();
    };
    const timer = setTimeout(done, timeoutMs);
    video.addEventListener('seeked', done, { once: true });
    try {
      video.currentTime = clamped;
    } catch {
      done();
    }
  });
}

function releaseVideoEl(video: HTMLVideoElement | null | undefined): void {
  if (!video) return;
  try {
    video.pause();
    video.removeAttribute('src');
    video.load();
  } catch {}
}

/**
 * Renders a single high-resolution frame (1080p JPG/PNG) from the project sequence
 * using the shared `composeTimelineFrame` renderer (Safe Zones are never included).
 */
export async function renderProjectThumbnailToBlob(
  project: ProjectState,
  timeSec: number,
  options: RenderThumbnailOptions = {}
): Promise<RenderThumbnailResult> {
  const sortedItems = [...project.timelineItems].sort((a, b) => a.timelineStart - b.timelineStart);
  if (sortedItems.length === 0) {
    throw new Error('Oś czasu jest pusta. Dodaj przynajmniej jedno ujęcie, aby utworzyć okładkę.');
  }

  const rawDims = getResolutionDimensions('1080p', project.settings.aspectRatio);
  const width = options.width || rawDims.width;
  const height = options.height || rawDims.height;
  const mimeType = options.mimeType || 'image/jpeg';
  const quality = typeof options.quality === 'number' ? options.quality : 0.92;
  const includeSubtitles = options.includeSubtitles ?? true;
  const includeLetterbox = options.includeLetterbox ?? project.settings.letterbox !== 'none';

  if (typeof document === 'undefined') {
    throw new Error('Renderowanie miniaturki wymaga środowiska DOM.');
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) {
    throw new Error('Nie można zainicjalizować kontekstu Canvas 2D.');
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  const clipMap = new Map(project.mediaLibrary.map((c) => [c.id, c]));
  const safeT = Math.max(0, timeSec);
  const activeItem =
    sortedItems.find((it) => safeT >= it.timelineStart && safeT < it.timelineStart + it.duration) ||
    sortedItems[sortedItems.length - 1];

  let activeSource: HTMLImageElement | HTMLVideoElement | undefined;
  let activeClipType: 'video' | 'image' | 'audio' | null = null;
  let activeSourceWidth = width;
  let activeSourceHeight = height;
  let activeVideoToRelease: HTMLVideoElement | null = null;
  const overlayVideosToRelease: HTMLVideoElement[] = [];
  let colorGrader: WebglColorGrader | null = null;

  try {
    if (activeItem) {
      const clip = clipMap.get(activeItem.clipId);
      if (clip) {
        activeClipType = clip.type;
        const itemOffset = Math.max(0, safeT - activeItem.timelineStart);
        if (clip.type === 'image') {
          const src = clip.objectUrl || clip.thumbnailUrl;
          if (src) {
            const img = await loadImage(src);
            if (img) {
              activeSource = img;
              activeSourceWidth = img.naturalWidth || width;
              activeSourceHeight = img.naturalHeight || height;
            }
          }
        } else if (clip.type === 'video' && clip.objectUrl) {
          const vid = await loadVideo(clip.objectUrl);
          if (vid) {
            activeVideoToRelease = vid;
            const speed = Math.max(0.25, Math.min(4, activeItem.speed || 1));
            const targetSec = activeItem.sourceStart + itemOffset * speed;
            await seekVideo(vid, targetSec, 800);
            activeSource = vid;
            activeSourceWidth = vid.videoWidth || width;
            activeSourceHeight = vid.videoHeight || height;
          }
        }
      }
    }

    const activeOverlays: ActiveOverlayRenderInput[] = [];
    const sortedOverlays = [...(project.overlayItems || [])].sort(
      (a, b) => a.timelineStart - b.timelineStart
    );
    for (const ov of sortedOverlays) {
      if (safeT < ov.timelineStart || safeT >= ov.timelineStart + ov.duration) continue;
      const ovElapsed = Math.max(0, safeT - ov.timelineStart);
      let ovSource: HTMLImageElement | HTMLVideoElement | undefined;
      if ((ov.kind === 'pip' || ov.kind === 'broll') && ov.clipId) {
        const ovClip = clipMap.get(ov.clipId);
        if (ovClip?.type === 'image') {
          const src = ovClip.objectUrl || ovClip.thumbnailUrl;
          if (src) ovSource = (await loadImage(src)) || undefined;
        } else if (ovClip?.type === 'video' && ovClip.objectUrl) {
          const ovVid = await loadVideo(ovClip.objectUrl);
          if (ovVid) {
            overlayVideosToRelease.push(ovVid);
            const ovTargetSec = (ov.sourceStart ?? 0) + ovElapsed;
            await seekVideo(ovVid, ovTargetSec, 650);
            ovSource = ovVid;
          }
        }
      }
      activeOverlays.push({ overlay: ov, elapsedSec: ovElapsed, source: ovSource });
    }

    const activeSubs = includeSubtitles
      ? project.textLayers.filter(
          (tl) => safeT >= tl.timelineStart && safeT < tl.timelineStart + tl.duration
        )
      : [];

    const lutMeta = project.settings.lut;
    const lutStrength = lutMeta?.strength ?? 0;
    const activeLut =
      lutMeta && lutStrength > 0
        ? await loadParsedLocalLut(lutMeta.id, lutMeta.hash)
        : null;
    if (
      requiresWebglColorPipeline(
        project.settings.colorGrade,
        activeLut ? { strength: lutStrength } : null
      )
    ) {
      colorGrader = createExportColorGrader();
    }

    composeTimelineFrame(ctx, {
      timeSec: safeT,
      width,
      height,
      activeItem: activeItem || null,
      activeClipType,
      activeSource,
      activeSourceWidth,
      activeSourceHeight,
      globalColorGrade: project.settings.colorGrade,
      defaultFitMode: project.settings.fitMode,
      overlays: activeOverlays,
      subtitles: activeSubs,
      includeSubtitles,
      includeLetterbox,
      letterbox: project.settings.letterbox,
      watermarkText: project.settings.watermarkText || '',
      settleSubtitleAnimation: true,
      letterboxByAspect: true,
      colorGrader,
      lut: activeLut,
      lutStrength
    });

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => {
          if (b) resolve(b);
          else reject(new Error('Nie udało się utworzyć pliku graficznego okładki.'));
        },
        mimeType,
        quality
      );
    });

    return { blob, width, height };
  } finally {
    try {
      colorGrader?.dispose();
    } catch {}
    releaseVideoEl(activeVideoToRelease);
    overlayVideosToRelease.forEach(releaseVideoEl);
    canvas.width = 0;
    canvas.height = 0;
  }
}
