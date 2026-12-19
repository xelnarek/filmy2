import type { AspectRatioMode } from '../types/project';

export interface ProbedMediaMeta {
  duration: number;
  width: number;
  height: number;
  aspectRatio: AspectRatioMode;
  orientation: 'landscape' | 'portrait' | 'square';
  fps: number;
  hasAudio: boolean;
  thumbnailUrl: string;
}

export interface VideoAudioTrackHints {
  mozHasAudio?: boolean;
  audioTracks?: { length: number };
}

/**
 * Metadata-only audio detection must not treat a zero decoded-byte counter as
 * proof that a video is silent: Chrome commonly reports zero before playback.
 * When the browser exposes no reliable track metadata, default to true and let
 * export decode the actual source rather than silently dropping its audio.
 */
export function detectVideoHasAudio(hints: VideoAudioTrackHints): boolean {
  if (typeof hints.mozHasAudio === 'boolean') return hints.mozHasAudio;
  if (typeof hints.audioTracks?.length === 'number') return hints.audioTracks.length > 0;
  return true;
}

function classifyDimensions(width: number, height: number): {
  aspectRatio: AspectRatioMode;
  orientation: 'landscape' | 'portrait' | 'square';
} {
  const ratio = width / Math.max(1, height);
  if (Math.abs(ratio - 1) < 0.12) {
    return { aspectRatio: '1:1', orientation: 'square' };
  }
  if (height > width) {
    return { aspectRatio: '9:16', orientation: 'portrait' };
  }
  if (Math.abs(ratio - 4 / 3) < 0.15) {
    return { aspectRatio: '4:3', orientation: 'landscape' };
  }
  return { aspectRatio: '16:9', orientation: 'landscape' };
}

function getMediaLabel(file: File): string {
  return file.name?.trim() || 'wybrany plik';
}

export async function probeImageMetadata(file: File, objectUrl: string): Promise<ProbedMediaMeta> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    let settled = false;
    const timeout = window.setTimeout(() => {
      finish(new Error(`Nie udało się odczytać obrazu „${getMediaLabel(file)}” (przekroczono limit 15 s).`));
    }, 15_000);

    const finish = (error?: Error, meta?: ProbedMediaMeta) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      img.onload = null;
      img.onerror = null;
      if (error) reject(error);
      else if (meta) resolve(meta);
      else reject(new Error(`Nie udało się odczytać obrazu „${getMediaLabel(file)}”.`));
    };

    img.onload = () => {
      const width = img.naturalWidth;
      const height = img.naturalHeight;
      if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        finish(new Error(`Obraz „${getMediaLabel(file)}” nie zawiera prawidłowych wymiarów.`));
        return;
      }

      const { aspectRatio, orientation } = classifyDimensions(width, height);
      let thumbnailUrl = objectUrl;
      try {
        const canvas = document.createElement('canvas');
        const scale = Math.min(1, 320 / Math.max(width, height));
        canvas.width = Math.max(64, Math.round(width * scale));
        canvas.height = Math.max(64, Math.round(height * scale));
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          thumbnailUrl = canvas.toDataURL('image/jpeg', 0.72);
        }
        canvas.width = 0;
        canvas.height = 0;
      } catch {
        // A thumbnail is optional; the full-size source remains usable.
      }

      finish(undefined, {
        duration: 4.5,
        width,
        height,
        aspectRatio,
        orientation,
        fps: 30,
        hasAudio: false,
        thumbnailUrl
      });
    };

    img.onerror = () => {
      finish(new Error(`Przeglądarka nie potrafi odczytać obrazu „${getMediaLabel(file)}”. Plik może być uszkodzony lub mieć nieobsługiwany format.`));
    };
    img.src = objectUrl;
  });
}

export async function probeVideoMetadata(file: File, objectUrl: string): Promise<ProbedMediaMeta> {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;

    let settled = false;
    let thumbnailTimer: number | null = null;
    const masterTimeout = window.setTimeout(() => {
      finish(new Error(`Nie udało się odczytać parametrów filmu „${getMediaLabel(file)}” w ciągu 15 s. Sprawdź kodek lub przekonwertuj plik do MP4 (H.264).`));
    }, 15_000);

    const cleanup = () => {
      window.clearTimeout(masterTimeout);
      if (thumbnailTimer !== null) window.clearTimeout(thumbnailTimer);
      video.onloadedmetadata = null;
      video.ondurationchange = null;
      video.onseeked = null;
      video.onerror = null;
      try {
        video.pause();
        video.removeAttribute('src');
        video.load();
      } catch {
        // Cleanup is best-effort; metadata result/error is already settled.
      }
    };

    const finish = (error?: Error, meta?: ProbedMediaMeta) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else if (meta) resolve(meta);
      else reject(new Error(`Nie udało się odczytać filmu „${getMediaLabel(file)}”.`));
    };

    const captureThumbAndFinish = (duration: number, width: number, height: number) => {
      if (!Number.isFinite(duration) || duration <= 0) {
        finish(new Error(`Film „${getMediaLabel(file)}” nie ma prawidłowej długości.`));
        return;
      }
      if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        finish(new Error(`Nie można odczytać rozdzielczości filmu „${getMediaLabel(file)}”.`));
        return;
      }

      const { aspectRatio, orientation } = classifyDimensions(width, height);
      const anyVideo = video as HTMLVideoElement & VideoAudioTrackHints;
      const hasAudio = detectVideoHasAudio(anyVideo);

      let thumbSettled = false;
      const finishNow = (thumbnailUrl: string) => {
        if (thumbSettled || settled) return;
        thumbSettled = true;
        finish(undefined, {
          duration,
          width,
          height,
          aspectRatio,
          orientation,
          fps: 30,
          hasAudio,
          thumbnailUrl
        });
      };

      thumbnailTimer = window.setTimeout(() => finishNow(''), 2_200);
      video.onseeked = () => {
        let thumbnailUrl = '';
        try {
          const canvas = document.createElement('canvas');
          const scale = Math.min(1, 360 / Math.max(width, height));
          canvas.width = Math.max(64, Math.round(width * scale));
          canvas.height = Math.max(64, Math.round(height * scale));
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            thumbnailUrl = canvas.toDataURL('image/jpeg', 0.78);
          }
          canvas.width = 0;
          canvas.height = 0;
        } catch {
          // A thumbnail is optional; keep valid media metadata.
        }
        finishNow(thumbnailUrl);
      };

      const seekTarget = Math.min(Math.max(0.02, duration * 0.15), Math.max(0.02, duration - 0.02));
      try {
        video.currentTime = seekTarget;
      } catch {
        finishNow('');
      }
    };

    const readResolvedMeta = () => {
      const rawDuration = video.duration;
      const width = video.videoWidth;
      const height = video.videoHeight;
      if (!Number.isFinite(rawDuration) || rawDuration <= 0) return;
      captureThumbAndFinish(Math.round(rawDuration * 100) / 100, width, height);
    };

    video.onloadedmetadata = () => {
      if (Number.isFinite(video.duration) && video.duration > 0) {
        readResolvedMeta();
        return;
      }

      // Some WebM containers initially report Infinity. Ask the browser to seek
      // to the end; durationchange then exposes the actual finite duration.
      video.ondurationchange = () => {
        if (Number.isFinite(video.duration) && video.duration > 0) {
          video.ondurationchange = null;
          readResolvedMeta();
        }
      };
      try {
        video.currentTime = 1e9;
      } catch {
        // Wait for durationchange or the master timeout; never invent a 10-second duration.
      }
    };

    video.onerror = () => {
      finish(new Error(`Przeglądarka nie potrafi odczytać filmu „${getMediaLabel(file)}”. Sprawdź kodek; najpewniejszy format to MP4 (H.264).`));
    };
    video.src = objectUrl;
    video.load();
  });
}

export async function probeAudioDuration(objectUrl: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const audio = new Audio();
    audio.preload = 'metadata';
    let settled = false;

    const finish = (error?: Error, duration?: number) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      audio.onloadedmetadata = null;
      audio.onerror = null;
      audio.removeAttribute('src');
      audio.load();
      if (error) reject(error);
      else resolve(duration as number);
    };

    const timeout = window.setTimeout(
      () => finish(new Error('Nie udało się odczytać długości pliku audio. Sprawdź format pliku i spróbuj ponownie.')),
      10_000
    );

    audio.onloadedmetadata = () => {
      const duration = audio.duration;
      if (Number.isFinite(duration) && duration > 0) {
        finish(undefined, Math.round(duration * 100) / 100);
      } else {
        finish(new Error('Plik audio nie zawiera prawidłowych informacji o czasie trwania.'));
      }
    };
    audio.onerror = () => finish(new Error('Nie można odtworzyć tego pliku audio w przeglądarce.'));
    audio.src = objectUrl;
    audio.load();
  });
}
