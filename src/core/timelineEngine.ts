import {
  CURRENT_PROJECT_SCHEMA_VERSION,
  type AspectRatioMode,
  type AudioTrackItem,
  type ColorAdjustments,
  type ColorGradePreset,
  type ExportResolution,
  type KenBurnsPreset,
  type MediaClip,
  type MediaType,
  type OverlayItem,
  type ProjectSequence,
  type ProjectSettings,
  type ProjectState,
  type SubtitleStyle,
  type TextLayer,
  type TimelineItem,
  type TransitionType
} from '../types/project.ts';
import {
  clampColorAdjustments,
  sanitizeLutMetadataForCloud
} from './colorPresets.ts';

export interface LiveClipHandle {
  file?: File;
  objectUrl?: string;
  thumbnailUrl?: string;
}

export interface LiveAudioHandle {
  file?: File;
  objectUrl?: string;
}

export const DEFAULT_COLOR_ADJUSTMENTS: ColorAdjustments = {
  brightness: 100,
  contrast: 100,
  saturation: 100,
  warmth: 0,
  vignette: 0,
  glow: 0
};

export const COLOR_GRADE_PRESETS: Record<
  ColorGradePreset,
  { name: string; description: string; adjustments: ColorAdjustments }
> = {
  none: {
    name: 'Oryginał',
    description: 'Naturalny obraz bez korekcji barwnej',
    adjustments: { brightness: 100, contrast: 100, saturation: 100, warmth: 0, vignette: 0, glow: 0 }
  },
  cinematic_warm: {
    name: 'Złota Godzina',
    description: 'Ciepłe kinowe tony i miękki kontrast',
    adjustments: { brightness: 103, contrast: 108, saturation: 112, warmth: 18, vignette: 20, glow: 18 }
  },
  teal_orange: {
    name: 'Teal & Orange',
    description: 'Nowoczesna filmowa gradacja barwna',
    adjustments: { brightness: 101, contrast: 114, saturation: 122, warmth: -6, vignette: 26, glow: 10 }
  },
  beauty_glow: {
    name: 'Blask Portretu',
    description: 'Delikatne rozświetlenie i naturalna cera',
    adjustments: { brightness: 106, contrast: 102, saturation: 108, warmth: 8, vignette: 14, glow: 38 }
  },
  nordic_frost: {
    name: 'Nordic Frost',
    description: 'Chłodny błękit i wysoka przejrzystość',
    adjustments: { brightness: 102, contrast: 108, saturation: 90, warmth: -22, vignette: 18, glow: 10 }
  },
  vintage_35mm: {
    name: 'Klasyka 35mm',
    description: 'Analogowy kontrast taśmy filmowej',
    adjustments: { brightness: 98, contrast: 112, saturation: 86, warmth: 16, vignette: 34, glow: 16 }
  },
  moody_noir: {
    name: 'Monochrom Noir',
    description: 'Artystyczna czerń i biel z głębokim kontrastem',
    adjustments: { brightness: 97, contrast: 132, saturation: 0, warmth: 0, vignette: 42, glow: 0 }
  },
  vibrant_pop: {
    name: 'Żywy Kontrast',
    description: 'Soczyste kolory idealne na Reels i YouTube',
    adjustments: { brightness: 104, contrast: 110, saturation: 136, warmth: 6, vignette: 10, glow: 14 }
  }
};

export const DEFAULT_PROJECT_SETTINGS: ProjectSettings = {
  aspectRatio: '16:9',
  targetResolution: '1080p',
  targetFps: 30,
  fitMode: 'blur',
  colorPreset: 'none',
  colorGrade: { ...DEFAULT_COLOR_ADJUSTMENTS },
  letterbox: 'none',
  audioDucking: true,
  duckingIntensity: 65,
  duckUnderVideoSpeech: true,
  autoNormalizeLoudness: true,
  masterVolume: 0.9,
  previewVolume: 0.9,
  watermarkText: ''
};

export function roundTime(value: number): number {
  return Math.round(Math.max(0, value) * 1000) / 1000;
}

/**
 * Magnetically re-sequences timeline items so there are no gaps or overlaps.
 */
export function resequenceTimelineItems(
  items: TimelineItem[],
  preserveOrder = false
): TimelineItem[] {
  const ordered = preserveOrder
    ? [...items]
    : [...items].sort((a, b) => a.timelineStart - b.timelineStart);
  let cursor = 0;
  return ordered.map((item) => {
    const safeSpeed = Math.max(0.25, Math.min(4, Number(item.speed) || 1));
    const safeDur = Math.max(0.2, Number(item.duration) || 1);
    const updated: TimelineItem = {
      ...item,
      speed: safeSpeed,
      timelineStart: roundTime(cursor),
      duration: roundTime(safeDur)
    };
    cursor += safeDur;
    return updated;
  });
}

export function getTotalTimelineDuration(items: TimelineItem[]): number {
  return items.reduce((max, item) => Math.max(max, item.timelineStart + item.duration), 0);
}

/** Shared fade envelope used by both timeline preview and final audio rendering. */
export function getAudioTrackFadeGain(track: AudioTrackItem, elapsedSeconds: number): number {
  if (!Number.isFinite(elapsedSeconds) || elapsedSeconds < 0 || elapsedSeconds > track.duration) {
    return 0;
  }

  const duration = Math.max(0, track.duration);
  if (duration <= 0) return 0;

  const fadeInDuration = track.fadeIn > 0.05 ? Math.min(track.fadeIn, duration * 0.4) : 0;
  const fadeOutDuration = track.fadeOut > 0.05 ? Math.min(track.fadeOut, duration * 0.4) : 0;
  const fadeInGain = fadeInDuration > 0 ? Math.min(1, elapsedSeconds / fadeInDuration) : 1;
  const remaining = Math.max(0, duration - elapsedSeconds);
  const fadeOutGain = fadeOutDuration > 0 ? Math.min(1, remaining / fadeOutDuration) : 1;

  return Math.max(0, Math.min(1, Math.min(fadeInGain, fadeOutGain)));
}

/**
 * Returns active soloed audio-track IDs. A muted or zero-length solo track must
 * not silence the rest of the mix.
 */
export function getSoloAudioTrackIds(
  tracks: readonly Pick<AudioTrackItem, 'id' | 'solo' | 'muted' | 'duration'>[]
): Set<string> {
  return new Set(
    tracks
      .filter((track) => track.solo === true && !track.muted && track.duration > 0)
      .map((track) => track.id)
  );
}

/** Shared voiceover ducking factor used by both live timeline preview and final audio export. */
export function getAudioTrackDuckFactor(
  track: Pick<AudioTrackItem, 'trackType' | 'duckingDisabled'>,
  voiceActive: boolean,
  settings: Pick<ProjectSettings, 'audioDucking' | 'duckingIntensity'>
): number {
  if (
    !settings.audioDucking ||
    !voiceActive ||
    track.trackType !== 'music' ||
    track.duckingDisabled
  ) {
    return 1;
  }
  const intensity = Math.max(0, Math.min(90, Number(settings.duckingIntensity) || 0));
  return Math.round(Math.max(0.1, 1 - intensity / 100) * 1000) / 1000;
}

/** Finds the audio-library entry that owns a timeline track, including legacy projects. */
export function findAudioSourceClip(
  track: AudioTrackItem,
  mediaLibrary: MediaClip[]
): MediaClip | undefined {
  const audioClips = mediaLibrary.filter((clip) => clip.type === 'audio');
  if (track.mediaClipId) {
    const linked = audioClips.find((clip) => clip.id === track.mediaClipId);
    if (linked) return linked;
  }
  if (track.objectUrl) {
    const linked = audioClips.find((clip) => clip.objectUrl === track.objectUrl);
    if (linked) return linked;
  }
  if (track.file) {
    const linked = audioClips.find((clip) => clip.file === track.file);
    if (linked) return linked;
  }
  // Old file-import tracks used "au_" + the source media clip ID.
  if (track.id.startsWith('au_')) {
    const legacyId = track.id.slice(3);
    const linked = audioClips.find((clip) => clip.id === legacyId);
    if (linked) return linked;
  }
  const sameName = audioClips.filter((clip) => clip.name === track.name);
  return sameName.length === 1 ? sameName[0] : undefined;
}

/** Removes deleted media and every audio/overlay lane that depends on a deleted asset. */
export function removeMediaClipsFromProject(
  project: ProjectState,
  clipIds: string[]
): ProjectState {
  const removedIds = new Set(clipIds);
  if (removedIds.size === 0) return project;

  const allAudioTracks = [
    ...project.audioTracks,
    ...project.sequences.flatMap((sequence) => sequence.audioTracks)
  ];
  const removedAudioTrackIds = new Set(
    allAudioTracks
      .filter((track) => {
        const source = findAudioSourceClip(track, project.mediaLibrary);
        return source ? removedIds.has(source.id) : false;
      })
      .map((track) => track.id)
  );

  const keepAudioTrack = (track: AudioTrackItem) => !removedAudioTrackIds.has(track.id);
  const keepOverlay = (overlay: OverlayItem) => !overlay.clipId || !removedIds.has(overlay.clipId);
  return {
    ...project,
    mediaLibrary: project.mediaLibrary.filter((clip) => !removedIds.has(clip.id)),
    timelineItems: resequenceTimelineItems(
      project.timelineItems.filter((item) => !removedIds.has(item.clipId))
    ),
    overlayItems: (project.overlayItems || []).filter(keepOverlay),
    audioTracks: project.audioTracks.filter(keepAudioTrack),
    sequences: project.sequences.map((sequence) => ({
      ...sequence,
      timelineItems: resequenceTimelineItems(
        sequence.timelineItems.filter((item) => !removedIds.has(item.clipId))
      ),
      overlayItems: (sequence.overlayItems || []).filter(keepOverlay),
      audioTracks: sequence.audioTracks.filter(keepAudioTrack)
    }))
  };
}

export function reorderTimelineItems(
  items: TimelineItem[],
  fromIndex: number,
  toIndex: number
): TimelineItem[] {
  const sorted = [...items].sort((a, b) => a.timelineStart - b.timelineStart);
  if (
    fromIndex < 0 ||
    fromIndex >= sorted.length ||
    toIndex < 0 ||
    toIndex >= sorted.length ||
    fromIndex === toIndex
  ) {
    return sorted;
  }
  const [moved] = sorted.splice(fromIndex, 1);
  sorted.splice(toIndex, 0, moved);
  return resequenceTimelineItems(sorted, true);
}

/**
 * Splits a single timeline item cleanly at a timeline time (or source time),
 * respecting playback speed and enforcing minimum 0.15s edge margins.
 */
export function splitTimelineItemAtTime(
  items: TimelineItem[],
  itemId: string,
  timelineTimeSec: number,
  newIdFactory: () => string = () => `ti_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
): { items: TimelineItem[]; didSplit: boolean; newItemId?: string } {
  const sorted = resequenceTimelineItems(items);
  const idx = sorted.findIndex((i) => i.id === itemId);
  if (idx === -1) return { items: sorted, didSplit: false };

  const target = sorted[idx];
  const localTime = timelineTimeSec - target.timelineStart;
  if (localTime < 0.15 || localTime > target.duration - 0.15) {
    return { items: sorted, didSplit: false };
  }

  const speed = target.speed || 1;
  const sourceSplitPoint = roundTime(target.sourceStart + localTime * speed);
  const firstDuration = roundTime(localTime);
  const secondDuration = roundTime(target.duration - localTime);

  const firstHalf: TimelineItem = {
    ...target,
    sourceEnd: sourceSplitPoint,
    duration: firstDuration,
    outroCard: undefined
  };

  const newId = newIdFactory();
  const secondHalf: TimelineItem = {
    ...target,
    id: newId,
    sourceStart: sourceSplitPoint,
    timelineStart: roundTime(target.timelineStart + firstDuration),
    duration: secondDuration,
    titleCard: undefined
  };

  const next = [...sorted];
  next.splice(idx, 1, firstHalf, secondHalf);
  return {
    items: resequenceTimelineItems(next, true),
    didSplit: true,
    newItemId: newId
  };
}

export type TimelineTrimEdge = 'start' | 'end';

export function trimTimelineItemAtEdge(
  item: TimelineItem,
  clip: MediaClip,
  edge: TimelineTrimEdge,
  deltaTimelineSec: number
): Pick<TimelineItem, 'sourceStart' | 'sourceEnd' | 'duration'> {
  if (!Number.isFinite(deltaTimelineSec) || clip.duration <= 0) {
    return {
      sourceStart: item.sourceStart,
      sourceEnd: item.sourceEnd,
      duration: item.duration
    };
  }

  if (clip.type === 'image') {
    if (edge === 'start') {
      return {
        sourceStart: item.sourceStart,
        sourceEnd: item.sourceEnd,
        duration: item.duration
      };
    }
    const duration = roundTime(Math.max(0.2, Math.min(20, item.duration + deltaTimelineSec)));
    return {
      sourceStart: item.sourceStart,
      sourceEnd: roundTime(item.sourceStart + duration),
      duration
    };
  }
  if (clip.type !== 'video') {
    return {
      sourceStart: item.sourceStart,
      sourceEnd: item.sourceEnd,
      duration: item.duration
    };
  }

  const speed = Math.max(0.25, Math.min(4, Number(item.speed) || 1));
  const minSourceDuration = Math.min(clip.duration, 0.2 * speed);
  const sourceStart = Math.max(
    0,
    Math.min(clip.duration - minSourceDuration, item.sourceStart)
  );
  const sourceEnd = Math.max(
    sourceStart + minSourceDuration,
    Math.min(clip.duration, item.sourceEnd)
  );

  if (edge === 'start') {
    const nextStart = Math.max(
      0,
      Math.min(sourceEnd - minSourceDuration, sourceStart + deltaTimelineSec * speed)
    );
    return {
      sourceStart: roundTime(nextStart),
      sourceEnd: roundTime(sourceEnd),
      duration: roundTime((sourceEnd - nextStart) / speed)
    };
  }

  const nextEnd = Math.max(
    sourceStart + minSourceDuration,
    Math.min(clip.duration, sourceEnd + deltaTimelineSec * speed)
  );
  return {
    sourceStart: roundTime(sourceStart),
    sourceEnd: roundTime(nextEnd),
    duration: roundTime((nextEnd - sourceStart) / speed)
  };
}

export type AudioTrackEditMode = 'move' | 'trim';

export function editAudioTrackInTimeline(
  track: AudioTrackItem,
  mode: AudioTrackEditMode,
  deltaTimelineSec: number,
  timelineDuration: number
): Pick<AudioTrackItem, 'timelineStart' | 'duration' | 'sourceDuration'> {
  const sourceDuration =
    Number.isFinite(track.sourceDuration) && (track.sourceDuration || 0) > 0
      ? Math.max(track.duration, track.sourceDuration || 0)
      : track.duration;
  if (mode === 'trim') {
    const minDuration = Math.min(0.2, sourceDuration);
    return {
      timelineStart: track.timelineStart,
      duration: roundTime(
        Math.max(minDuration, Math.min(sourceDuration, track.duration + deltaTimelineSec))
      ),
      sourceDuration
    };
  }

  const maxStart = Math.max(0, timelineDuration - track.duration);
  return {
    timelineStart: roundTime(Math.max(0, Math.min(maxStart, track.timelineStart + deltaTimelineSec))),
    duration: track.duration,
    sourceDuration
  };
}

export function syncMediaUsage(
  mediaLibrary: MediaClip[],
  timelineItems: TimelineItem[],
  overlayItems: OverlayItem[] = []
): MediaClip[] {
  const counts = new Map<string, number>();
  for (const item of timelineItems) {
    counts.set(item.clipId, (counts.get(item.clipId) || 0) + 1);
  }
  for (const ov of overlayItems) {
    if (ov.clipId) {
      counts.set(ov.clipId, (counts.get(ov.clipId) || 0) + 1);
    }
  }
  return mediaLibrary.map((clip) => {
    const usageCount = counts.get(clip.id) || 0;
    return {
      ...clip,
      usageCount,
      status: usageCount > 0 ? 'used' : 'unused'
    };
  });
}

/**
 * Flushes active sequence state before switching, creating, duplicating, or deleting sequences.
 */
export function flushActiveSequence(project: ProjectState): ProjectSequence[] {
  const activeId = project.activeSequenceId || project.sequences[0]?.id || 'seq_master';
  if (!project.sequences || project.sequences.length === 0) {
    return [
      {
        id: activeId,
        name: 'Master 16:9',
        aspectRatio: project.settings.aspectRatio,
        targetResolution: project.settings.targetResolution,
        targetFps: project.settings.targetFps,
        timelineItems: project.timelineItems,
        overlayItems: project.overlayItems || [],
        audioTracks: project.audioTracks,
        textLayers: project.textLayers,
        createdAt: project.createdAt,
        updatedAt: new Date().toISOString()
      }
    ];
  }

  return project.sequences.map((seq) =>
    seq.id === activeId
      ? {
          ...seq,
          aspectRatio: project.settings.aspectRatio,
          targetResolution: project.settings.targetResolution,
          targetFps: project.settings.targetFps,
          timelineItems: project.timelineItems,
          overlayItems: project.overlayItems || [],
          audioTracks: project.audioTracks,
          textLayers: project.textLayers,
          updatedAt: new Date().toISOString()
        }
      : seq
  );
}

export function switchProjectSequence(project: ProjectState, targetSequenceId: string): ProjectState {
  const flushed = flushActiveSequence(project);
  const target = flushed.find((s) => s.id === targetSequenceId);
  if (!target) return project;

  return {
    ...project,
    sequences: flushed,
    activeSequenceId: target.id,
    timelineItems: target.timelineItems,
    overlayItems: target.overlayItems || [],
    audioTracks: target.audioTracks,
    textLayers: target.textLayers,
    mediaLibrary: syncMediaUsage(project.mediaLibrary, target.timelineItems, target.overlayItems || []),
    settings: {
      ...project.settings,
      aspectRatio: target.aspectRatio,
      targetResolution: target.targetResolution,
      targetFps: target.targetFps
    },
    updatedAt: new Date().toISOString()
  };
}

/**
 * Strips non-serializable File handles and transient blob: URLs for persistence/history snapshots,
 * while preserving every sequence, card, color adjustment, subtitle, and setting.
 */
export function sanitizeProjectForStorage(project: ProjectState): ProjectState {
  const cleanUrl = (url?: string) => (url && !url.startsWith('blob:') ? url : '');

  const cleanAudio = (track: AudioTrackItem): AudioTrackItem => ({
    ...track,
    objectUrl: cleanUrl(track.objectUrl),
    file: undefined
  });

  const cleanClip = (clip: MediaClip): MediaClip => ({
    ...clip,
    objectUrl: cleanUrl(clip.objectUrl),
    thumbnailUrl: cleanUrl(clip.thumbnailUrl),
    file: undefined
  });

  return {
    ...project,
    projectSchemaVersion: CURRENT_PROJECT_SCHEMA_VERSION,
    settings: {
      ...DEFAULT_PROJECT_SETTINGS,
      ...project.settings,
      colorGrade: clampColorAdjustments({
        ...DEFAULT_COLOR_ADJUSTMENTS,
        ...(project.settings?.colorGrade || {})
      }),
      ...(project.settings?.lut
        ? { lut: sanitizeLutMetadataForCloud(project.settings.lut) }
        : {})
    },
    mediaLibrary: (project.mediaLibrary || []).map(cleanClip),
    timelineItems: resequenceTimelineItems(project.timelineItems || []),
    overlayItems: (project.overlayItems || []).map((o) => ({ ...o })),
    audioTracks: (project.audioTracks || []).map(cleanAudio),
    textLayers: (project.textLayers || []).map((t) => ({
      ...t,
      ...(t.words ? { words: t.words.map((w) => ({ ...w })) } : {})
    })),
    sequences: (project.sequences || []).map((seq) => ({
      ...seq,
      timelineItems: resequenceTimelineItems(seq.timelineItems || []),
      overlayItems: (seq.overlayItems || []).map((o) => ({ ...o })),
      audioTracks: (seq.audioTracks || []).map(cleanAudio),
      textLayers: (seq.textLayers || []).map((t) => ({
        ...t,
        ...(t.words ? { words: t.words.map((w) => ({ ...w })) } : {})
      }))
    }))
  };
}

/**
 * Re-attaches live File handles and blob URLs when restoring from Undo/Redo snapshots.
 */
export function rehydrateMediaRefs(
  snapshot: ProjectState,
  liveMediaMap: Map<string, LiveClipHandle>,
  liveAudioMap: Map<string, LiveAudioHandle>
): ProjectState {
  const rehydrateAudio = (track: AudioTrackItem): AudioTrackItem => {
    const live = liveAudioMap.get(track.id);
    if (!live) return track;
    return {
      ...track,
      file: track.file || live.file,
      objectUrl: track.objectUrl || live.objectUrl || ''
    };
  };

  return {
    ...snapshot,
    mediaLibrary: (snapshot.mediaLibrary || []).map((clip) => {
      const live = liveMediaMap.get(clip.id);
      if (!live) return clip;
      return {
        ...clip,
        file: clip.file || live.file,
        objectUrl: clip.objectUrl || live.objectUrl || '',
        thumbnailUrl: clip.thumbnailUrl || live.thumbnailUrl || ''
      };
    }),
    overlayItems: (snapshot.overlayItems || []).map((o) => ({ ...o })),
    audioTracks: (snapshot.audioTracks || []).map(rehydrateAudio),
    sequences: (snapshot.sequences || []).map((seq) => ({
      ...seq,
      overlayItems: (seq.overlayItems || []).map((o) => ({ ...o })),
      audioTracks: (seq.audioTracks || []).map(rehydrateAudio)
    }))
  };
}

export function migrateProjectToLatest(raw: unknown): ProjectState | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Partial<ProjectState>;
  if (!obj.name && !Array.isArray(obj.mediaLibrary) && !Array.isArray(obj.timelineItems)) {
    return null;
  }

  const now = new Date().toISOString();
  const settings: ProjectSettings = {
    ...DEFAULT_PROJECT_SETTINGS,
    ...(obj.settings || {}),
    colorGrade: clampColorAdjustments({
      ...DEFAULT_COLOR_ADJUSTMENTS,
      ...(obj.settings?.colorGrade || {})
    }),
    ...(obj.settings?.lut
      ? { lut: sanitizeLutMetadataForCloud(obj.settings.lut) }
      : {})
  };

  const timelineItems = resequenceTimelineItems(Array.isArray(obj.timelineItems) ? obj.timelineItems : []);
  const overlayItems = Array.isArray(obj.overlayItems) ? obj.overlayItems : [];
  const mediaLibrary = syncMediaUsage(
    Array.isArray(obj.mediaLibrary) ? obj.mediaLibrary : [],
    timelineItems,
    overlayItems
  );
  const audioTracks = Array.isArray(obj.audioTracks) ? obj.audioTracks : [];
  const textLayers = Array.isArray(obj.textLayers) ? obj.textLayers : [];

  const defaultSeqId = obj.activeSequenceId || `seq_master_${Date.now()}`;
  const sequences: ProjectSequence[] =
    Array.isArray(obj.sequences) && obj.sequences.length > 0
      ? obj.sequences.map((s, idx) => ({
          id: s.id || `seq_${idx}`,
          name: s.name || `Sekwencja ${idx + 1}`,
          aspectRatio: s.aspectRatio || settings.aspectRatio,
          targetResolution: s.targetResolution || settings.targetResolution,
          targetFps: s.targetFps || settings.targetFps,
          timelineItems: resequenceTimelineItems(s.timelineItems || []),
          overlayItems: Array.isArray(s.overlayItems) ? s.overlayItems : [],
          audioTracks: Array.isArray(s.audioTracks) ? s.audioTracks : [],
          textLayers: Array.isArray(s.textLayers) ? s.textLayers : [],
          createdAt: s.createdAt || now,
          updatedAt: s.updatedAt || now
        }))
      : [
          {
            id: defaultSeqId,
            name: 'Master 16:9',
            aspectRatio: settings.aspectRatio,
            targetResolution: settings.targetResolution,
            targetFps: settings.targetFps,
            timelineItems,
            overlayItems,
            audioTracks,
            textLayers,
            createdAt: obj.createdAt || now,
            updatedAt: now
          }
        ];

  return {
    projectSchemaVersion: CURRENT_PROJECT_SCHEMA_VERSION,
    id: obj.id || `proj_${Date.now()}`,
    name: obj.name || 'Nowy Projekt',
    createdAt: obj.createdAt || now,
    updatedAt: obj.updatedAt || now,
    settings,
    mediaLibrary,
    timelineItems,
    overlayItems,
    audioTracks,
    textLayers,
    sequences,
    activeSequenceId: sequences.some((s) => s.id === obj.activeSequenceId)
      ? (obj.activeSequenceId as string)
      : sequences[0].id
  };
}

/**
 * Aligns each timeline item's duration to a musical beat grid (e.g., 4 or 8 beats per cut).
 */
export function alignTimelineToBpm(
  items: TimelineItem[],
  mediaMap: Map<string, MediaClip>,
  bpm: number,
  beatsPerCut: number
): TimelineItem[] {
  const safeBpm = Math.max(60, Math.min(200, bpm));
  const targetSec = (60 / safeBpm) * Math.max(1, beatsPerCut);

  const adjusted = items.map((item) => {
    const clip = mediaMap.get(item.clipId);
    const maxAllowed = clip?.type === 'video' ? Math.max(0.5, clip.duration - item.sourceStart) : 60;
    const nextDur = roundTime(Math.max(0.5, Math.min(maxAllowed, targetSec)));
    return {
      ...item,
      duration: nextDur,
      sourceEnd: roundTime(item.sourceStart + nextDur * (item.speed || 1))
    };
  });

  return resequenceTimelineItems(adjusted);
}

export type SubtitleEditMode = 'move' | 'trim-start' | 'trim-end';

export interface TimeRange {
  start: number;
  end: number;
}

/**
 * Pure helper: moves or trims a subtitle layer on the T1 timeline lane while clamping to valid bounds.
 */
export function editSubtitleInTimeline(
  layer: TextLayer,
  mode: SubtitleEditMode,
  deltaSec: number,
  timelineDuration: number,
  minDuration = 0.4
): Pick<TextLayer, 'timelineStart' | 'duration'> {
  const safeDurTotal = Math.max(minDuration, timelineDuration || layer.timelineStart + layer.duration);
  const currentStart = Math.max(0, layer.timelineStart);
  const currentEnd = Math.min(safeDurTotal, currentStart + Math.max(minDuration, layer.duration));

  if (mode === 'move') {
    const dur = Math.min(safeDurTotal, Math.max(minDuration, layer.duration));
    const maxStart = Math.max(0, safeDurTotal - dur);
    const nextStart = Math.max(0, Math.min(maxStart, currentStart + deltaSec));
    return {
      timelineStart: roundTime(nextStart),
      duration: roundTime(dur)
    };
  }

  if (mode === 'trim-start') {
    const maxStart = Math.max(0, currentEnd - minDuration);
    const nextStart = Math.max(0, Math.min(maxStart, currentStart + deltaSec));
    return {
      timelineStart: roundTime(nextStart),
      duration: roundTime(Math.max(minDuration, currentEnd - nextStart))
    };
  }

  // trim-end
  const maxDur = Math.max(minDuration, safeDurTotal - currentStart);
  const nextDur = Math.max(minDuration, Math.min(maxDur, currentEnd - currentStart + deltaSec));
  return {
    timelineStart: roundTime(currentStart),
    duration: roundTime(nextDur)
  };
}

/**
 * Pure helper: moves or trims a V2 overlay item while clamping to timeline bounds.
 */
export function editOverlayInTimeline(
  overlay: OverlayItem,
  mode: SubtitleEditMode,
  deltaSec: number,
  timelineDuration: number,
  minDuration = 0.4
): Pick<OverlayItem, 'timelineStart' | 'duration'> {
  const safeDurTotal = Math.max(
    minDuration,
    timelineDuration || overlay.timelineStart + overlay.duration
  );
  const currentStart = Math.max(0, overlay.timelineStart);
  const currentEnd = Math.min(
    safeDurTotal,
    currentStart + Math.max(minDuration, overlay.duration)
  );

  if (mode === 'move') {
    const dur = Math.min(safeDurTotal, Math.max(minDuration, overlay.duration));
    const maxStart = Math.max(0, safeDurTotal - dur);
    const nextStart = Math.max(0, Math.min(maxStart, currentStart + deltaSec));
    return {
      timelineStart: roundTime(nextStart),
      duration: roundTime(dur)
    };
  }

  if (mode === 'trim-start') {
    const maxStart = Math.max(0, currentEnd - minDuration);
    const nextStart = Math.max(0, Math.min(maxStart, currentStart + deltaSec));
    return {
      timelineStart: roundTime(nextStart),
      duration: roundTime(Math.max(minDuration, currentEnd - nextStart))
    };
  }

  const maxDur = Math.max(minDuration, safeDurTotal - currentStart);
  const nextDur = Math.max(minDuration, Math.min(maxDur, currentEnd - currentStart + deltaSec));
  return {
    timelineStart: roundTime(currentStart),
    duration: roundTime(nextDur)
  };
}

/**
 * Pure helper: detects quiet pause ranges inside mono PCM samples using RMS energy windows.
 */
export function detectAudioSilenceRanges(
  samples: ArrayLike<number>,
  sampleRate: number,
  options?: {
    windowSec?: number;
    silenceThreshold?: number;
    minSilenceSec?: number;
    paddingSec?: number;
  }
): TimeRange[] {
  const totalSamples = samples.length;
  if (!totalSamples || !Number.isFinite(sampleRate) || sampleRate <= 0) return [];

  const windowSec = Math.max(0.02, options?.windowSec ?? 0.05);
  const threshold = Math.max(0.002, options?.silenceThreshold ?? 0.018);
  const minSilenceSec = Math.max(0.15, options?.minSilenceSec ?? 0.45);
  const paddingSec = Math.max(0, options?.paddingSec ?? 0.08);
  const windowSize = Math.max(1, Math.floor(sampleRate * windowSec));

  const ranges: TimeRange[] = [];
  let silenceStartSec: number | null = null;

  for (let offset = 0; offset < totalSamples; offset += windowSize) {
    const end = Math.min(totalSamples, offset + windowSize);
    let sumSq = 0;
    for (let i = offset; i < end; i++) {
      const s = samples[i];
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, end - offset));
    const sec = offset / sampleRate;

    if (rms < threshold) {
      if (silenceStartSec === null) silenceStartSec = sec;
    } else if (silenceStartSec !== null) {
      const dur = sec - silenceStartSec;
      if (dur >= minSilenceSec) {
        const paddedStart = silenceStartSec + paddingSec;
        const paddedEnd = sec - paddingSec;
        if (paddedEnd - paddedStart >= 0.15) {
          ranges.push({ start: roundTime(paddedStart), end: roundTime(paddedEnd) });
        }
      }
      silenceStartSec = null;
    }
  }

  if (silenceStartSec !== null) {
    const endSec = totalSamples / sampleRate;
    const dur = endSec - silenceStartSec;
    if (dur >= minSilenceSec) {
      const paddedStart = silenceStartSec + paddingSec;
      const paddedEnd = endSec - paddingSec * 0.5;
      if (paddedEnd - paddedStart >= 0.15) {
        ranges.push({ start: roundTime(paddedStart), end: roundTime(paddedEnd) });
      }
    }
  }

  return ranges;
}

/**
 * Pure helper: estimates music tempo (BPM) from mono PCM samples via energy onset autocorrelation.
 */
export function detectAudioBeatBpm(
  samples: ArrayLike<number>,
  sampleRate: number
): number | null {
  if (!samples.length || !Number.isFinite(sampleRate) || sampleRate <= 0) return null;

  const hopSec = 0.02;
  const hopSize = Math.max(1, Math.floor(sampleRate * hopSec));
  const maxSeconds = Math.min(60, samples.length / sampleRate);
  const frameCount = Math.floor((maxSeconds * sampleRate) / hopSize);
  if (frameCount < 40) return null;

  const energies = new Float32Array(frameCount);
  for (let f = 0; f < frameCount; f++) {
    const start = f * hopSize;
    let sumSq = 0;
    for (let i = start; i < start + hopSize && i < samples.length; i++) {
      const s = samples[i];
      sumSq += s * s;
    }
    energies[f] = Math.sqrt(sumSq / hopSize);
  }

  // Half-wave rectified energy flux (highlights rhythmic beats / transients).
  const onsets = new Float32Array(frameCount);
  let totalOnset = 0;
  for (let f = 1; f < frameCount; f++) {
    const diff = energies[f] - energies[f - 1];
    const val = diff > 0 ? diff : 0;
    onsets[f] = val;
    totalOnset += val;
  }
  if (totalOnset <= 0.01) return null;

  const minBpm = 65;
  const maxBpm = 180;
  const minLag = Math.max(2, Math.floor(60 / (maxBpm * hopSec)));
  const maxLag = Math.min(frameCount - 1, Math.ceil(60 / (minBpm * hopSec)));

  let bestLag = -1;
  let bestScore = 0;

  for (let lag = minLag; lag <= maxLag; lag++) {
    let score = 0;
    for (let i = 0; i < frameCount - lag; i++) {
      score += onsets[i] * onsets[i + lag];
    }
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }

  if (bestLag <= 0 || bestScore <= 0) return null;
  let bpm = 60 / (bestLag * hopSec);
  while (bpm < 75) bpm *= 2;
  while (bpm > 170) bpm /= 2;
  return Math.round(bpm);
}

/**
 * Pure helper: splits a single video timeline item around detected silence ranges and resequences the timeline.
 */
export function cutSilenceFromVideoItem(
  items: TimelineItem[],
  itemId: string,
  silenceSourceRanges: TimeRange[],
  minKeepSourceSec = 0.35
): TimelineItem[] {
  const index = items.findIndex((i) => i.id === itemId);
  if (index === -1 || silenceSourceRanges.length === 0) return items;

  const target = items[index];
  const speed = Math.max(0.25, Math.min(4, target.speed || 1));
  const sortedSilences = silenceSourceRanges
    .map((r) => ({
      start: Math.max(target.sourceStart, r.start),
      end: Math.min(target.sourceEnd, r.end)
    }))
    .filter((r) => r.end - r.start >= 0.15)
    .sort((a, b) => a.start - b.start);

  if (sortedSilences.length === 0) return items;

  const kept: TimeRange[] = [];
  let cursor = target.sourceStart;
  for (const sil of sortedSilences) {
    if (sil.start - cursor >= minKeepSourceSec) {
      kept.push({ start: roundTime(cursor), end: roundTime(sil.start) });
    }
    cursor = Math.max(cursor, sil.end);
  }
  if (target.sourceEnd - cursor >= minKeepSourceSec) {
    kept.push({ start: roundTime(cursor), end: roundTime(target.sourceEnd) });
  }

  if (kept.length === 0) return items;
  if (
    kept.length === 1 &&
    Math.abs(kept[0].start - target.sourceStart) < 0.05 &&
    Math.abs(kept[0].end - target.sourceEnd) < 0.05
  ) {
    return items;
  }

  const replacements: TimelineItem[] = kept.map((seg, segIdx) => ({
    ...target,
    id: segIdx === 0 ? target.id : `${target.id}_cut_${segIdx}_${Math.random().toString(36).slice(2, 5)}`,
    sourceStart: seg.start,
    sourceEnd: seg.end,
    duration: roundTime(Math.max(0.25, (seg.end - seg.start) / speed)),
    transitionIn: segIdx === 0 ? target.transitionIn : 'cut',
    transitionOut: segIdx === kept.length - 1 ? target.transitionOut : 'cut',
    titleCard: segIdx === 0 ? target.titleCard : undefined,
    outroCard: segIdx === kept.length - 1 ? target.outroCard : undefined
  }));

  const next = [...items.slice(0, index), ...replacements, ...items.slice(index + 1)];
  return resequenceTimelineItems(next);
}

export function formatTimeSimple(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(safe / 60);
  const rem = safe % 60;
  const whole = Math.floor(rem);
  const tenths = Math.floor((rem - whole) * 10);
  return `${mins.toString().padStart(2, '0')}:${whole.toString().padStart(2, '0')}.${tenths}`;
}

export function formatTimePrecise(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(safe / 60);
  const whole = Math.floor(safe % 60);
  const ms = Math.floor((safe % 1) * 100);
  return `${mins.toString().padStart(2, '0')}:${whole.toString().padStart(2, '0')}.${ms.toString().padStart(2, '0')}`;
}

function formatSrtTimestamp(sec: number): string {
  const safe = Math.max(0, sec);
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = Math.floor(safe % 60);
  const ms = Math.floor((safe % 1) * 1000);
  return `${hours.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}:${secs
    .toString()
    .padStart(2, '0')},${ms.toString().padStart(3, '0')}`;
}

export function exportSubtitlesToSrt(layers: TextLayer[]): string {
  const sorted = [...layers].sort((a, b) => a.timelineStart - b.timelineStart);
  return sorted
    .map((layer, index) => {
      const start = formatSrtTimestamp(layer.timelineStart);
      const end = formatSrtTimestamp(layer.timelineStart + layer.duration);
      return `${index + 1}\n${start} --> ${end}\n${layer.text.trim()}\n`;
    })
    .join('\n');
}

export function parseSrtToTextLayers(srtText: string): TextLayer[] {
  const blocks = srtText.replace(/\r/g, '').trim().split(/\n\n+/);
  const layers: TextLayer[] = [];

  const toSeconds = (ts: string): number => {
    const m = ts.trim().match(/(\d{2}):(\d{2}):(\d{2})[,.](\d{3})/);
    if (!m) return 0;
    return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
  };

  blocks.forEach((block, idx) => {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    const timeLineIdx = lines.findIndex((l) => l.includes('-->'));
    if (timeLineIdx === -1) return;
    const [startRaw, endRaw] = lines[timeLineIdx].split('-->');
    const text = lines.slice(timeLineIdx + 1).join(' ');
    if (!text) return;
    const start = toSeconds(startRaw);
    const end = Math.max(start + 0.5, toSeconds(endRaw));
    layers.push({
      id: `srt_${Date.now()}_${idx}`,
      text,
      style: 'cinematic',
      timelineStart: roundTime(start),
      duration: roundTime(end - start),
      positionY: 0.86,
      fontSize: 22,
      color: '#ffffff',
      backgroundColor: 'rgba(11, 12, 14, 0.72)'
    });
  });

  return layers;
}

export function computeColorFilterCss(
  globalGrade: ColorAdjustments,
  itemOverride?: Partial<ColorAdjustments>
): string {
  const b = (globalGrade.brightness + ((itemOverride?.brightness ?? 100) - 100)) / 100;
  const c = (globalGrade.contrast + ((itemOverride?.contrast ?? 100) - 100)) / 100;
  const s = (globalGrade.saturation + ((itemOverride?.saturation ?? 100) - 100)) / 100;
  const w = globalGrade.warmth + (itemOverride?.warmth ?? 0);

  const filters: string[] = [];
  if (Math.abs(b - 1) > 0.01) filters.push(`brightness(${Math.max(0.2, b).toFixed(2)})`);
  if (Math.abs(c - 1) > 0.01) filters.push(`contrast(${Math.max(0.2, c).toFixed(2)})`);
  if (Math.abs(s - 1) > 0.01) filters.push(`saturate(${Math.max(0, s).toFixed(2)})`);
  if (w > 1) filters.push(`sepia(${((w / 100) * 0.35).toFixed(2)})`);
  if (w < -1) filters.push(`hue-rotate(${((w / 50) * 16).toFixed(1)}deg)`);

  return filters.length > 0 ? filters.join(' ') : 'none';
}

export function computeTransitionVisual(
  item: TimelineItem | undefined,
  currentTime: number
): { opacity: number; overlayColor?: string } {
  if (!item) return { opacity: 1 };
  const offset = Math.max(0, currentTime - item.timelineStart);
  const remaining = Math.max(0, item.duration - offset);
  const dur = Math.min(item.transitionDuration || 0.5, item.duration * 0.45);

  let activeType: TransitionType = 'cut';
  let progress = 0;

  if (item.transitionIn !== 'cut' && offset < dur) {
    activeType = item.transitionIn;
    progress = 1 - offset / dur;
  } else if (item.transitionOut !== 'cut' && remaining < dur) {
    activeType = item.transitionOut;
    progress = 1 - remaining / dur;
  }

  if (activeType === 'cut' || progress <= 0.01) {
    return { opacity: 1 };
  }

  const smooth = progress * progress * (3 - 2 * progress);

  if (activeType === 'dip_white') {
    return { opacity: 1, overlayColor: `rgba(255, 255, 255, ${smooth.toFixed(3)})` };
  }
  if (activeType === 'light_leak') {
    return {
      opacity: 1,
      overlayColor: `radial-gradient(circle at 65% 35%, rgba(251, 191, 36, ${(smooth * 0.78).toFixed(
        3
      )}), rgba(234, 88, 12, ${(smooth * 0.42).toFixed(3)}), transparent 75%)`
    };
  }
  if (activeType === 'fade' || activeType === 'dissolve' || activeType === 'dip_black') {
    return { opacity: 1, overlayColor: `rgba(0, 0, 0, ${smooth.toFixed(3)})` };
  }

  return { opacity: 1 };
}

export function computeTimeRulerTicks(totalDuration: number, zoomPercent: number): number[] {
  if (totalDuration <= 0) return [];
  const approxSteps = Math.max(4, Math.min(24, Math.round((zoomPercent / 100) * 8)));
  const rawStep = totalDuration / approxSteps;
  const niceSteps = [1, 2, 5, 10, 15, 30, 60, 120, 300];
  const step = niceSteps.find((s) => s >= rawStep) || 300;
  const ticks: number[] = [];
  for (let t = 0; t <= totalDuration + 0.001; t += step) {
    ticks.push(Math.round(t));
  }
  return ticks;
}

export function getResolutionDimensions(
  resolution: ProjectSettings['targetResolution'],
  aspectRatio: AspectRatioMode
): { width: number; height: number } {
  if (resolution === 'vertical_1080p' || aspectRatio === '9:16') {
    if (resolution === '720p') return { width: 720, height: 1280 };
    if (resolution === '4k') return { width: 2160, height: 3840 };
    return { width: 1080, height: 1920 };
  }
  if (aspectRatio === '1:1') {
    if (resolution === '720p') return { width: 720, height: 720 };
    if (resolution === '4k') return { width: 2160, height: 2160 };
    return { width: 1080, height: 1080 };
  }
  if (aspectRatio === '4:3') {
    if (resolution === '720p') return { width: 960, height: 720 };
    if (resolution === '4k') return { width: 2880, height: 2160 };
    return { width: 1440, height: 1080 };
  }
  // 16:9
  if (resolution === '720p') return { width: 1280, height: 720 };
  if (resolution === '4k') return { width: 3840, height: 2160 };
  return { width: 1920, height: 1080 };
}

export function slugifyFileName(name: string, fallback = 'kapi_studio'): string {
  const ascii = name
    .replace(/ł/g, 'l')
    .replace(/Ł/g, 'L')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return ascii || fallback;
}

export function wrapSubtitleLines(text: string, maxCharsPerLine = 38): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    if (!current) {
      current = word;
    } else if (current.length + 1 + word.length <= maxCharsPerLine) {
      current += ` ${word}`;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

export interface SubtitleStylePalette {
  backgroundColor: string;
  textColor: string;
  activeWordColor: string;
  borderColor: string | null;
  textShadow: string;
  strokeColor: string | null;
  fontWeight: number;
  glowColor?: string | null;
  activeBadgeBg?: string | null;
  activeBadgeText?: string | null;
  bounceScale?: number;
}

/**
 * Checks if a given subtitle style uses dynamic word-by-word animation and sync.
 */
export function isWordSyncedSubtitleStyle(style: SubtitleStyle): boolean {
  return (
    style === 'karaoke' ||
    style === 'tiktok_bounce' ||
    style === 'reel_glow' ||
    style === 'youtube_block'
  );
}

/**
 * Shared visual tokens for subtitle styles across live Preview and Canvas Export.
 */
export function getSubtitleStylePalette(
  style: SubtitleStyle,
  customColor?: string,
  customBackground?: string
): SubtitleStylePalette {
  if (style === 'minimal') {
    return {
      backgroundColor: 'transparent',
      textColor: customColor || '#FFFFFF',
      activeWordColor: '#F1D3A0',
      borderColor: null,
      textShadow: '0 2px 8px rgba(0,0,0,0.95), 0 0 3px rgba(0,0,0,0.9)',
      strokeColor: 'rgba(7, 8, 10, 0.88)',
      fontWeight: 700
    };
  }
  if (style === 'tiktok_bounce') {
    return {
      backgroundColor: customBackground || 'rgba(0, 0, 0, 0.65)',
      textColor: customColor && customColor !== '#D5D8DE' ? customColor : '#FFFFFF',
      activeWordColor: '#FFE600',
      borderColor: 'rgba(255, 230, 0, 0.45)',
      textShadow: '0 2px 6px rgba(0,0,0,0.95), 0 0 2px rgba(0,0,0,0.9)',
      strokeColor: '#000000',
      fontWeight: 900,
      bounceScale: 1.18
    };
  }
  if (style === 'reel_glow') {
    return {
      backgroundColor: customBackground || 'rgba(8, 12, 22, 0.82)',
      textColor: customColor && customColor !== '#D5D8DE' ? customColor : '#E2E8F0',
      activeWordColor: '#00F0FF',
      borderColor: 'rgba(0, 240, 255, 0.45)',
      textShadow: '0 0 10px rgba(0, 240, 255, 0.85), 0 0 20px rgba(0, 240, 255, 0.5)',
      strokeColor: null,
      fontWeight: 800,
      glowColor: '#00F0FF'
    };
  }
  if (style === 'youtube_block') {
    return {
      backgroundColor: customBackground || 'rgba(12, 14, 18, 0.84)',
      textColor: customColor && customColor !== '#D5D8DE' ? customColor : '#FFFFFF',
      activeWordColor: '#000000',
      borderColor: 'rgba(255, 214, 0, 0.4)',
      textShadow: '0 1px 4px rgba(0,0,0,0.75)',
      strokeColor: null,
      fontWeight: 800,
      activeBadgeBg: '#FFD600',
      activeBadgeText: '#000000'
    };
  }
  if (style === 'karaoke') {
    return {
      backgroundColor: customBackground || 'rgba(10, 12, 16, 0.84)',
      textColor: customColor && customColor !== '#D5D8DE' ? customColor : '#E5E9F0',
      activeWordColor: '#00E5EE',
      borderColor: 'rgba(199, 161, 107, 0.72)',
      textShadow: '0 1px 4px rgba(0,0,0,0.75)',
      strokeColor: null,
      fontWeight: 800
    };
  }
  if (style === 'standard') {
    return {
      backgroundColor: customBackground || 'rgba(11, 12, 14, 0.82)',
      textColor: customColor || '#FFFFFF',
      activeWordColor: customColor || '#FFFFFF',
      borderColor: null,
      textShadow: '0 1px 3px rgba(0,0,0,0.65)',
      strokeColor: null,
      fontWeight: 600
    };
  }
  // 'cinematic'
  return {
    backgroundColor: customBackground || 'rgba(11, 12, 16, 0.76)',
    textColor: customColor || '#FFFFFF',
    activeWordColor: customColor || '#FFFFFF',
    borderColor: 'rgba(255, 255, 255, 0.14)',
    textShadow: '0 2px 6px rgba(0,0,0,0.85)',
    strokeColor: null,
    fontWeight: 700
  };
}

/**
 * Computes which word index is currently spoken within a subtitle cue based on progress (0..1).
 * Weights slightly by word character length so longer Polish words hold focus naturally.
 */
export function computeKaraokeWordIndex(text: string, progress01: number): number {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length <= 1) return 0;
  const p = Math.max(0, Math.min(0.9999, Number.isFinite(progress01) ? progress01 : 0));
  const weights = words.map((w) => Math.max(2, w.replace(/[.,!?;:„”"()…—-]/g, '').length) + 1.5);
  const totalWeight = weights.reduce((acc, w) => acc + w, 0);
  const target = p * totalWeight;
  let acc = 0;
  for (let i = 0; i < weights.length; i++) {
    acc += weights[i];
    if (target < acc) return i;
  }
  return words.length - 1;
}

/**
 * Resolves active Karaoke word index using exact word-level timestamps when available and synced
 * with the current cue text, otherwise falling back to proportional character-weighted timing.
 */
export function computeKaraokeWordIndexForLayer(
  layer: Pick<TextLayer, 'text' | 'timelineStart' | 'duration' | 'words'>,
  currentTimeSec: number
): number {
  const renderedWords = layer.text.trim().split(/\s+/).filter(Boolean);
  if (renderedWords.length <= 1) return 0;

  if (Array.isArray(layer.words) && layer.words.length === renderedWords.length) {
    const safeT = Number.isFinite(currentTimeSec) ? currentTimeSec : layer.timelineStart;
    if (safeT <= layer.words[0].startSec) return 0;

    let lastStartedIdx = 0;
    for (let i = 0; i < layer.words.length; i++) {
      const w = layer.words[i];
      if (safeT >= w.startSec - 0.02 && safeT <= w.endSec + 0.02) {
        return i;
      }
      if (safeT >= w.startSec - 0.02) {
        lastStartedIdx = i;
      }
    }
    return Math.max(0, Math.min(layer.words.length - 1, lastStartedIdx));
  }

  const subProgress = (currentTimeSec - layer.timelineStart) / Math.max(0.1, layer.duration);
  return computeKaraokeWordIndex(layer.text, subProgress);
}

/**
 * Clones a sequence with independent IDs for timeline items, audio tracks, and text layers
 * so editing a 9:16 Reels version never mutates the original master sequence.
 */
export function cloneSequenceForFormat(
  source: ProjectSequence,
  name: string,
  aspectRatio: AspectRatioMode,
  idSuffix: string = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
): ProjectSequence {
  const now = new Date().toISOString();
  const isVertical = aspectRatio === '9:16';
  const clonedItems: TimelineItem[] = resequenceTimelineItems(
    (source.timelineItems || []).map((item, idx) => ({
      ...item,
      id: `ti_${idSuffix}_${idx}`,
      fitMode: isVertical ? 'fill' : item.fitMode,
      colorAdjustments: item.colorAdjustments ? { ...item.colorAdjustments } : undefined,
      titleCard: item.titleCard ? { ...item.titleCard } : undefined,
      outroCard: item.outroCard ? { ...item.outroCard } : undefined
    })),
    true
  );
  const clonedAudio: AudioTrackItem[] = (source.audioTracks || []).map((track, idx) => ({
    ...track,
    id: `au_${idSuffix}_${idx}`
  }));
  const clonedOverlays: OverlayItem[] = (source.overlayItems || []).map((overlay, idx) => ({
    ...overlay,
    id: `ov_${idSuffix}_${idx}`
  }));
  const clonedText: TextLayer[] = (source.textLayers || []).map((layer, idx) => ({
    ...layer,
    id: `txt_${idSuffix}_${idx}`,
    ...(layer.words ? { words: layer.words.map((w) => ({ ...w })) } : {})
  }));

  return {
    id: `seq_${idSuffix}`,
    name: name.trim() || (isVertical ? 'Reels / TikTok 9:16' : 'Nowa sekwencja'),
    aspectRatio,
    targetResolution: isVertical ? 'vertical_1080p' : source.targetResolution,
    targetFps: isVertical ? 60 : source.targetFps,
    timelineItems: clonedItems,
    overlayItems: clonedOverlays,
    audioTracks: clonedAudio,
    textLayers: clonedText,
    createdAt: now,
    updatedAt: now
  };
}

/**
 * Snaps a candidate timeline time to nearby clip edges or playhead targets.
 */
export function snapTimeToTargets(
  timeSec: number,
  targets: number[],
  thresholdSec = 0.2
): { time: number; snappedTo: number | null } {
  let bestTarget: number | null = null;
  let bestDiff = thresholdSec;
  for (const target of targets) {
    if (!Number.isFinite(target)) continue;
    const diff = Math.abs(timeSec - target);
    if (diff <= bestDiff) {
      bestDiff = diff;
      bestTarget = target;
    }
  }
  return bestTarget !== null ? { time: roundTime(bestTarget), snappedTo: roundTime(bestTarget) } : { time: roundTime(timeSec), snappedTo: null };
}

/**
 * Quick ripple trim to playhead (Q trims start up to playhead, W trims end down to playhead).
 */
export function trimTimelineItemToPlayhead(
  items: TimelineItem[],
  itemId: string,
  playheadSec: number,
  edge: 'start' | 'end'
): { items: TimelineItem[]; didTrim: boolean } {
  const sorted = resequenceTimelineItems(items);
  const idx = sorted.findIndex((i) => i.id === itemId);
  if (idx === -1) return { items: sorted, didTrim: false };

  const target = sorted[idx];
  const localTime = playheadSec - target.timelineStart;
  const minDur = 0.25;

  if (localTime <= 0.05 || localTime >= target.duration - 0.05) {
    return { items: sorted, didTrim: false };
  }

  const speed = Math.max(0.25, Math.min(4, target.speed || 1));
  if (edge === 'start') {
    const nextDur = roundTime(target.duration - localTime);
    if (nextDur < minDur) return { items: sorted, didTrim: false };
    sorted[idx] = {
      ...target,
      sourceStart: roundTime(target.sourceStart + localTime * speed),
      duration: nextDur
    };
  } else {
    const nextDur = roundTime(localTime);
    if (nextDur < minDur) return { items: sorted, didTrim: false };
    sorted[idx] = {
      ...target,
      sourceEnd: roundTime(target.sourceStart + nextDur * speed),
      duration: nextDur
    };
  }

  return { items: resequenceTimelineItems(sorted, true), didTrim: true };
}

export interface ItemFrameTransform {
  scale: number;
  translateXPct: number;
  translateYPct: number;
  effectiveKenBurns: KenBurnsPreset;
}

/**
 * Shared framing & Ken Burns transform used by both live preview and canvas video export
 * so touch/mouse pan offsets and photo motion render identically.
 */
export function computeItemFrameTransform(
  item: Pick<TimelineItem, 'scale' | 'panX' | 'panY' | 'kenBurns'> | undefined,
  clipType: MediaType | undefined,
  itemProgress: number
): ItemFrameTransform {
  const progress = Math.max(0, Math.min(1, Number.isFinite(itemProgress) ? itemProgress : 0));
  const userScale = Math.max(1, Math.min(3.0, Number(item?.scale) || 1));
  const userPanX = Math.max(-0.5, Math.min(0.5, Number(item?.panX) || 0));
  const userPanY = Math.max(-0.5, Math.min(0.5, Number(item?.panY) || 0));
  const effectiveKenBurns: KenBurnsPreset =
    item?.kenBurns ?? (clipType === 'image' ? 'zoom_in' : 'none');

  let kbScale = 1;
  let kbPanX = 0;
  const kbPanY = 0;

  if (effectiveKenBurns === 'zoom_in') {
    kbScale = 1 + progress * 0.12;
  } else if (effectiveKenBurns === 'zoom_out') {
    kbScale = 1.12 - progress * 0.12;
  } else if (effectiveKenBurns === 'pan_left') {
    kbScale = 1.14;
    kbPanX = 0.055 - progress * 0.11;
  } else if (effectiveKenBurns === 'pan_right') {
    kbScale = 1.14;
    kbPanX = -0.055 + progress * 0.11;
  }

  const clampPct = (val: number) => Math.max(-55, Math.min(55, Math.round(val * 1000) / 1000));

  return {
    scale: Math.round(userScale * kbScale * 10000) / 10000,
    translateXPct: clampPct((userPanX + kbPanX) * 100),
    translateYPct: clampPct((userPanY + kbPanY) * 100),
    effectiveKenBurns
  };
}

export interface MissingProjectAssets {
  missingClips: MediaClip[];
  missingAudioTracks: AudioTrackItem[];
  totalMissingCount: number;
}

/**
 * Finds local media assets missing live objectUrls (for example after loading a cloud project on another device).
 */
export function findMissingProjectAssets(project: ProjectState): MissingProjectAssets {
  const missingClips = (project.mediaLibrary || []).filter(
    (clip) => !clip.isSample && (!clip.objectUrl || clip.objectUrl.trim() === '')
  );
  const missingClipIds = new Set(missingClips.map((c) => c.id));

  const allAudio = Array.from(
    new Map(
      [
        ...(project.audioTracks || []),
        ...(project.sequences || []).flatMap((seq) => seq.audioTracks || [])
      ].map((track) => [track.id, track])
    ).values()
  );

  const missingAudioTracks = allAudio.filter((track) => {
    if (track.sfxId) return false;
    if (track.objectUrl && track.objectUrl.trim() !== '') return false;
    const linked = findAudioSourceClip(track, project.mediaLibrary || []);
    // Avoid double-counting audio tracks already represented by a missing audio MediaClip.
    if (linked && missingClipIds.has(linked.id)) return false;
    return true;
  });

  return {
    missingClips,
    missingAudioTracks,
    totalMissingCount: missingClips.length + missingAudioTracks.length
  };
}

/**
 * Resolves or derives a transient ProjectState snapshot for rendering either 16:9 or 9:16
 * during a single or dual-format export without mutating user sequences.
 */
export function buildExportVariantProject(
  project: ProjectState,
  targetAspect: '16:9' | '9:16',
  fallbackResolution: ExportResolution,
  fallbackFps: 24 | 30 | 60
): {
  variantProject: ProjectState;
  resolution: ExportResolution;
  fps: 24 | 30 | 60;
  aspectRatio: '16:9' | '9:16';
} {
  const flushedSequences = flushActiveSequence(project);
  const activeSeq =
    flushedSequences.find((seq) => seq.id === project.activeSequenceId) || flushedSequences[0];
  const matchingSeq =
    activeSeq?.aspectRatio === targetAspect
      ? activeSeq
      : flushedSequences.find(
          (seq) => seq.aspectRatio === targetAspect && (seq.timelineItems || []).length > 0
        );

  if (matchingSeq && (matchingSeq.timelineItems || []).length > 0) {
    const resolution: ExportResolution =
      targetAspect === '9:16'
        ? 'vertical_1080p'
        : matchingSeq.targetResolution === 'vertical_1080p'
          ? '1080p'
          : matchingSeq.targetResolution || fallbackResolution;
    const fps = matchingSeq.targetFps || fallbackFps;
    return {
      variantProject: {
        ...project,
        timelineItems: matchingSeq.timelineItems,
        overlayItems: matchingSeq.overlayItems || [],
        audioTracks: matchingSeq.audioTracks,
        textLayers: matchingSeq.textLayers,
        settings: {
          ...project.settings,
          aspectRatio: targetAspect,
          targetResolution: resolution,
          targetFps: fps,
          fitMode: targetAspect === '9:16' ? 'fill' : project.settings.fitMode
        }
      },
      resolution,
      fps,
      aspectRatio: targetAspect
    };
  }

  const baseSource: ProjectSequence = activeSeq || {
    id: project.activeSequenceId || 'seq_master',
    name: 'Master',
    aspectRatio: project.settings.aspectRatio,
    targetResolution: project.settings.targetResolution,
    targetFps: project.settings.targetFps,
    timelineItems: project.timelineItems,
    overlayItems: project.overlayItems || [],
    audioTracks: project.audioTracks,
    textLayers: project.textLayers,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt
  };

  const derived = cloneSequenceForFormat(
    baseSource,
    targetAspect === '9:16' ? 'Reels / TikTok 9:16' : 'Master 16:9',
    targetAspect,
    `dual_${targetAspect.replace(':', '_')}`
  );
  const resolution: ExportResolution =
    targetAspect === '9:16'
      ? 'vertical_1080p'
      : fallbackResolution === 'vertical_1080p'
        ? '1080p'
        : fallbackResolution;
  const fps: 24 | 30 | 60 = targetAspect === '9:16' ? 60 : fallbackFps;

  return {
    variantProject: {
      ...project,
      timelineItems: derived.timelineItems,
      overlayItems: derived.overlayItems || [],
      audioTracks: derived.audioTracks,
      textLayers: derived.textLayers,
      settings: {
        ...project.settings,
        aspectRatio: targetAspect,
        targetResolution: resolution,
        targetFps: fps,
        fitMode: targetAspect === '9:16' ? 'fill' : project.settings.fitMode
      }
    },
    resolution,
    fps,
    aspectRatio: targetAspect
  };
}

