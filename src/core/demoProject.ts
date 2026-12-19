import {
  CURRENT_PROJECT_SCHEMA_VERSION,
  type ProjectState,
  type ProjectTemplate
} from '../types/project';
import { DEFAULT_PROJECT_SETTINGS } from './timelineEngine.ts';

export const PROJECT_TEMPLATES: ProjectTemplate[] = [
  {
    id: 'tpl_landscape_16_9',
    title: 'Poziomy 16:9',
    subtitle: 'Uniwersalny format na YouTube, ekran komputera i telewizor',
    aspectRatio: '16:9',
    resolution: '1080p',
    fps: 30,
    colorPreset: 'none',
    letterbox: 'none',
    clipDurationSec: 4.0,
    transition: 'cut',
    introTitle: '',
    introSubtitle: '',
    outroTitle: ''
  },
  {
    id: 'tpl_vertical_9_16',
    title: 'Pionowy 9:16',
    subtitle: 'Format pionowy na telefon, Reels, Shorts i TikTok',
    aspectRatio: '9:16',
    resolution: 'vertical_1080p',
    fps: 60,
    colorPreset: 'vibrant_pop',
    letterbox: 'none',
    clipDurationSec: 3.0,
    transition: 'dissolve',
    introTitle: '',
    introSubtitle: '',
    outroTitle: ''
  },
  {
    id: 'tpl_cinema_24fps',
    title: 'Kinowy 16:9 (24 FPS)',
    subtitle: 'Płynne przenikania, ciepła gradacja i pasy 2.39:1',
    aspectRatio: '16:9',
    resolution: '1080p',
    fps: 24,
    colorPreset: 'cinematic_warm',
    letterbox: '2.39:1',
    clipDurationSec: 4.5,
    transition: 'dissolve',
    introTitle: '',
    introSubtitle: '',
    outroTitle: ''
  },
  {
    id: 'tpl_square_1_1',
    title: 'Kwadrat 1:1',
    subtitle: 'Zbalansowany kadr do postów, galerii i prezentacji',
    aspectRatio: '1:1',
    resolution: '1080p',
    fps: 30,
    colorPreset: 'none',
    letterbox: 'none',
    clipDurationSec: 3.5,
    transition: 'fade',
    introTitle: '',
    introSubtitle: '',
    outroTitle: ''
  }
];

export function resolveBundledSampleMediaUrl(_clipId: string): string | null {
  return null;
}

export function resolveBundledSampleThumbnailUrl(_clipId: string): string | null {
  return null;
}

export function isLegacyStarterDraft(project: ProjectState | null | undefined): boolean {
  if (!project) return false;
  if (project.mediaLibrary.length === 0) return false;
  if (
    project.name === 'Podróż przez Alpy' &&
    project.mediaLibrary.every((clip) => clip.id.startsWith('demo_clip_'))
  ) {
    return true;
  }
  if (
    project.name === 'Wesele Piotra i Joanny' &&
    project.mediaLibrary.every((clip) => clip.id === 'wedding_clip_cake')
  ) {
    return true;
  }
  return false;
}

export function createEmptyProject(): ProjectState {
  const now = new Date().toISOString();
  return {
    projectSchemaVersion: CURRENT_PROJECT_SCHEMA_VERSION,
    id: 'main-project',
    name: 'Nowy projekt',
    createdAt: now,
    updatedAt: now,
    settings: { ...DEFAULT_PROJECT_SETTINGS },
    mediaLibrary: [],
    timelineItems: [],
    overlayItems: [],
    audioTracks: [],
    textLayers: [],
    activeSequenceId: 'seq_master',
    sequences: [
      {
        id: 'seq_master',
        name: 'Główna oś',
        aspectRatio: '16:9',
        targetResolution: '1080p',
        targetFps: 30,
        timelineItems: [],
        overlayItems: [],
        audioTracks: [],
        textLayers: [],
        createdAt: now,
        updatedAt: now
      }
    ]
  };
}

export function createDemoProject(): ProjectState {
  return createEmptyProject();
}
