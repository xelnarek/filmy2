import type { MediaClip } from '../types/project';

type AudioCapableVideoClip = Pick<MediaClip, 'type' | 'hasAudio' | 'objectUrl'> | null | undefined;

/**
 * Returns true only when clip metadata confirms a video audio stream and the
 * source URL is present. Shared by silence detection and audio detachment so
 * both tools enable under the same media conditions.
 */
export function isAudioCapableVideoClip(clip: AudioCapableVideoClip): boolean {
  return Boolean(
    clip &&
      clip.type === 'video' &&
      clip.hasAudio &&
      typeof clip.objectUrl === 'string' &&
      clip.objectUrl.trim().length > 0
  );
}
