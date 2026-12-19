export const CURRENT_PROJECT_SCHEMA_VERSION = 4;

export type MediaType = 'video' | 'image' | 'audio';
export type AspectRatioMode = '16:9' | '9:16' | '1:1' | '4:3';
export type FitMode = 'fit' | 'fill' | 'blur';
export type TransitionType =
  | 'cut'
  | 'fade'
  | 'dissolve'
  | 'dip_black'
  | 'dip_white'
  | 'light_leak'
  | 'blur'
  | 'slide'
  | 'zoom'
  | 'wipe';
export type ClipCategory = 'opening' | 'main' | 'broll' | 'action' | 'climax' | 'ending' | 'unassigned';
export type SubtitleStyle =
  | 'standard'
  | 'cinematic'
  | 'karaoke'
  | 'minimal'
  | 'tiktok_bounce'
  | 'reel_glow'
  | 'youtube_block';
export type LetterboxMode = 'none' | '2.39:1' | '1.85:1';
export type ExportResolution = '720p' | '1080p' | '4k' | 'vertical_1080p';
export type ExportQuality = 'standard' | 'high' | 'maximum';

export type ColorGradePreset =
  | 'none'
  | 'cinematic_warm'
  | 'teal_orange'
  | 'beauty_glow'
  | 'nordic_frost'
  | 'vintage_35mm'
  | 'moody_noir'
  | 'vibrant_pop';

export interface ColorAdjustments {
  brightness: number; // 50..150 (100 neutral)
  contrast: number;   // 50..160 (100 neutral)
  saturation: number; // 0..200 (100 neutral)
  warmth: number;     // -50..50 (0 neutral)
  vignette: number;   // 0..100 (0 neutral)
  glow: number;       // 0..100 (0 neutral)
  // Etap 4A WebGL color grading controls (all optional for full backward compatibility)
  exposure?: number;   // -100..100 (0 neutral, maps to -2..+2 EV)
  highlights?: number; // -100..100 (0 neutral)
  shadows?: number;    // -100..100 (0 neutral)
  tint?: number;       // -50..50 (0 neutral, green/magenta)
  grain?: number;      // 0..100 (0 neutral, film grain)
  strength?: number;   // 0..100 (100 default overall effect/preset intensity)
}

/** Lightweight LUT metadata synced to cloud — raw .cube contents stay strictly local (OPFS/IndexedDB). */
export interface LutMetadata {
  id: string;
  name: string;
  hash: string;
  size: number;
  strength: number; // 0..100
}

export interface MediaClip {
  id: string;
  name: string;
  type: MediaType;
  mimeType?: string;
  duration: number;
  width: number;
  height: number;
  aspectRatio: AspectRatioMode;
  orientation: 'landscape' | 'portrait' | 'square';
  fps: number;
  size: number;
  /** Original source file modification time, used to skip exact repeated imports. */
  fileLastModified?: number;
  category: ClipCategory;
  status: 'used' | 'unused';
  usageCount: number;
  isFavorite: boolean;
  tags: string[];
  thumbnailUrl: string;
  objectUrl: string;
  hasAudio: boolean;
  createdAt: string;
  capturedAt?: string;
  driveFileId?: string;
  file?: File;
  isSample?: boolean;
}

export type TitleEntranceStyle =
  | 'none'
  | 'fade_in'
  | 'slide_up'
  | 'typewriter'
  | 'pop_scale'
  | 'zoom_fade';

export type CardTemplateStyle =
  | 'minimal'
  | 'cinema_bar'
  | 'neon_burst'
  | 'editorial_card'
  | 'tiktok_hook'
  | 'glass_badge'
  | 'split_accent';

export interface CardOverlay {
  enabled: boolean;
  text: string;
  subtitle?: string;
  duration: number;
  backgroundColor?: string;
  accentColor?: string;
  animation?: TitleEntranceStyle;
  templateStyle?: CardTemplateStyle;
}

export type OverlayKind = 'pip' | 'broll' | 'lower_third' | 'sticker';
export type OverlayAnimation = 'none' | 'fade' | 'slide_up' | 'slide_left' | 'pop';
export type LowerThirdVariant = 'modern_bar' | 'glass_pill' | 'editorial_tag';

export type KeyframeEasing = 'linear' | 'ease_in' | 'ease_out' | 'ease_in_out' | 'spring';

export type KeyframeProperty =
  | 'x'
  | 'y'
  | 'scale'
  | 'rotation'
  | 'opacity'
  | 'widthPct'
  | 'volume'
  | 'maskX'
  | 'maskY'
  | 'maskScale'
  | 'maskFeather';

export interface KeyframePoint {
  id: string;
  timeSec: number; // local offset relative to item start (0..duration)
  value: number;
  easing: KeyframeEasing;
}

export type KeyframeTrackMap = Partial<Record<KeyframeProperty, KeyframePoint[]>>;

export type MaskShape = 'none' | 'linear' | 'mirror' | 'circle' | 'rect' | 'strip' | 'star';

export interface MaskConfig {
  shape: MaskShape;
  x: number; // 0..1 normalized center
  y: number; // 0..1 normalized center
  scaleX: number; // 0.05..2.0
  scaleY: number; // 0.05..2.0
  rotation: number; // degrees (-180..180)
  cornerRadius: number; // 0..100 (%)
  feather: number; // 0..100 (%)
  invert: boolean;
}

export type BlendMode =
  | 'normal'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'darken'
  | 'lighten'
  | 'soft-light'
  | 'difference'
  | 'add';

export interface ChromaKeyConfig {
  enabled: boolean;
  colorHex: string; // e.g. '#00d95f'
  similarity: number; // 0..100
  smoothness: number; // 0..100
  spill: number; // 0..100
}

export interface OverlayItem {
  id: string;
  kind: OverlayKind;
  name: string;
  clipId?: string;
  timelineStart: number;
  duration: number;
  sourceStart?: number;
  x: number; // 0..1 normalized horizontal center
  y: number; // 0..1 normalized vertical center
  widthPct: number; // 0.1..1.0 normalized width relative to canvas
  opacity: number; // 0.1..1.0
  borderRadius: number; // 0..32 px
  borderColor?: string;
  muted?: boolean;
  volume?: number;
  animation: OverlayAnimation;
  titleText?: string;
  subtitleText?: string;
  accentColor?: string;
  lowerThirdVariant?: LowerThirdVariant;
  stickerId?: string;
  stickerLabel?: string;
  rotation?: number; // degrees (-180..180)
  blendMode?: BlendMode;
  blendStrength?: number; // 0..100
  mask?: MaskConfig;
  chromaKey?: ChromaKeyConfig;
  keyframes?: KeyframeTrackMap;
}

export type KenBurnsPreset = 'none' | 'zoom_in' | 'zoom_out' | 'pan_left' | 'pan_right';

export interface TimelineItem {
  id: string;
  clipId: string;
  trackId: string;
  sourceStart: number;
  sourceEnd: number;
  timelineStart: number;
  duration: number;
  speed: number;
  volume: number;
  muted: boolean;
  fitMode: FitMode;
  scale: number;
  panX?: number;
  panY?: number;
  opacity?: number; // 0..1 (1 default)
  kenBurns?: KenBurnsPreset;
  rotation: 0 | 90 | 180 | 270;
  transitionIn: TransitionType;
  transitionOut: TransitionType;
  transitionDuration: number;
  fadeIn?: number;
  fadeOut?: number;
  colorAdjustments?: Partial<ColorAdjustments>;
  titleCard?: CardOverlay;
  outroCard?: CardOverlay;
  blendMode?: BlendMode;
  blendStrength?: number; // 0..100
  mask?: MaskConfig;
  chromaKey?: ChromaKeyConfig;
  keyframes?: KeyframeTrackMap;
}

export interface AudioTrackItem {
  id: string;
  name: string;
  trackType: 'music' | 'voiceover' | 'sfx';
  objectUrl: string;
  duration: number;
  sourceDuration?: number;
  /** Optional link to an audio asset in the media library for reliable restore and cleanup. */
  mediaClipId?: string;
  /** Built-in SFX preset ID for deterministic offline re-synthesis. */
  sfxId?: string;
  timelineStart: number;
  volume: number;
  fadeIn: number;
  fadeOut: number;
  muted: boolean;
  duckingDisabled?: boolean;
  solo?: boolean;
  bpm?: number;
  file?: File;
  keyframes?: KeyframeTrackMap;
}

export interface SubtitleWordTimestamp {
  text: string;
  startSec: number;
  endSec: number;
}

export type SubtitleEngineMode = 'local_webgpu' | 'local_cpu' | 'gemini_cloud';

export interface TextLayer {
  id: string;
  text: string;
  style: SubtitleStyle;
  animation?: TitleEntranceStyle;
  timelineStart: number;
  duration: number;
  positionY: number; // 0.1..0.92
  positionX?: number; // 0.1..0.9 (default 0.5 centered)
  rotation?: number; // degrees (-180..180)
  fontSize: number;
  color: string;
  backgroundColor: string;
  words?: SubtitleWordTimestamp[];
}

export interface ProjectSequence {
  id: string;
  name: string;
  aspectRatio: AspectRatioMode;
  targetResolution: ExportResolution;
  targetFps: 24 | 30 | 60;
  timelineItems: TimelineItem[];
  overlayItems?: OverlayItem[];
  audioTracks: AudioTrackItem[];
  textLayers: TextLayer[];
  createdAt: string;
  updatedAt: string;
}

export interface ProjectSettings {
  aspectRatio: AspectRatioMode;
  targetResolution: ExportResolution;
  targetFps: 24 | 30 | 60;
  fitMode: FitMode;
  colorPreset: ColorGradePreset;
  colorGrade: ColorAdjustments;
  letterbox: LetterboxMode;
  audioDucking: boolean;
  duckingIntensity: number; // 0..100
  duckUnderVideoSpeech?: boolean;
  /** Automatically measure K-weighted loudness and normalize export mix toward -14 LUFS (max +9 dB, silence-gated). */
  autoNormalizeLoudness?: boolean;
  videoTrackVolume?: number; // 0..1.5
  masterVolume: number;     // 0..1, export mix
  previewVolume: number;    // 0..1, editor monitoring only
  watermarkText: string;
  /** Lightweight metadata referencing a locally stored .cube 3D LUT file (never raw LUT text in Firestore). */
  lut?: LutMetadata;
  /** Use lightweight background proxy copies (540p mobile / 720p desktop) in preview only; export always uses originals. */
  usePreviewProxy?: boolean;
}

export interface ProjectState {
  projectSchemaVersion: number;
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  settings: ProjectSettings;
  mediaLibrary: MediaClip[];
  timelineItems: TimelineItem[];
  overlayItems?: OverlayItem[];
  audioTracks: AudioTrackItem[];
  textLayers: TextLayer[];
  sequences: ProjectSequence[];
  activeSequenceId: string;
  driveFolderId?: string;
}

export interface ProjectTemplate {
  id: string;
  title: string;
  subtitle: string;
  aspectRatio: AspectRatioMode;
  resolution: ExportResolution;
  fps: 24 | 30 | 60;
  colorPreset: ColorGradePreset;
  letterbox: LetterboxMode;
  clipDurationSec: number;
  transition: TransitionType;
  introTitle: string;
  introSubtitle: string;
  outroTitle: string;
}

export interface ExportHistoryItem {
  id: string;
  fileName: string;
  resolutionLabel: string;
  aspectRatio: AspectRatioMode;
  fps: number;
  durationSec: number;
  sizeBytes: number;
  createdAt: string;
  blobUrl: string;
  mimeType: string;
  driveWebViewLink?: string;
  blob?: Blob;
}

export interface CloudProjectSummary {
  id: string;
  ownerId: string;
  name: string;
  activeSequenceId: string;
  clipCount: number;
  totalDurationSec: number;
  aspectRatio: AspectRatioMode;
  updatedAt: string;
}

export interface CloudExportRecord {
  id: string;
  ownerId: string;
  projectId: string;
  fileName: string;
  resolutionLabel: string;
  aspectRatio: AspectRatioMode;
  fps: number;
  durationSec: number;
  sizeBytes: number;
  mimeType: string;
  driveWebViewLink?: string;
  createdAt: string;
}
