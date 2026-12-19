import {
  ArrayBufferTarget,
  Muxer,
  StreamTarget
} from 'mp4-muxer';
import {
  computeCfrTimestampUs,
  pickH264CodecCandidates,
  type ExportAccelerationMode,
  type ExportFastStartMode
} from './exportProfiles.ts';
import {
  EXPORT_AUDIO_CHANNELS,
  EXPORT_AUDIO_SAMPLE_RATE,
  pickAacBitrateCandidates
} from './audioMastering.ts';

export interface ResolvedVideoEncoderConfig {
  config: VideoEncoderConfig;
  acceleration: 'hardware' | 'software';
}

/**
 * Selects the best supported H.264 AVC encoder configuration,
 * strictly preferring hardware acceleration first and automatically falling back
 * to software encoding (crucial when mobile GPUs reject 4K 60 FPS profiles).
 */
export async function resolveVideoEncoderConfig(
  width: number,
  height: number,
  fps: number,
  bitrate: number
): Promise<ResolvedVideoEncoderConfig | null> {
  if (typeof VideoEncoder === 'undefined') return null;
  const codecCandidates = pickH264CodecCandidates(width, height, fps);

  // Pass 1: prefer-hardware across all codec candidates
  for (const codec of codecCandidates) {
    try {
      const check = await VideoEncoder.isConfigSupported({
        codec,
        width,
        height,
        bitrate,
        framerate: fps,
        hardwareAcceleration: 'prefer-hardware'
      });
      if (check.supported && check.config) {
        return { config: check.config, acceleration: 'hardware' };
      }
    } catch {
      // continue candidate search
    }
  }

  // Pass 2: explicit prefer-software fallback
  for (const codec of codecCandidates) {
    try {
      const check = await VideoEncoder.isConfigSupported({
        codec,
        width,
        height,
        bitrate,
        framerate: fps,
        hardwareAcceleration: 'prefer-software'
      });
      if (check.supported && check.config) {
        return { config: check.config, acceleration: 'software' };
      }
    } catch {
      // continue candidate search
    }
  }

  return null;
}

/**
 * Returns a supported software-only H.264 config for retry when a hardware encoder
 * throws during configure/encode (e.g. mobile driver crash on 4K 60 FPS).
 */
export async function resolveSoftwareFallbackVideoConfig(
  width: number,
  height: number,
  fps: number,
  bitrate: number
): Promise<ResolvedVideoEncoderConfig | null> {
  if (typeof VideoEncoder === 'undefined') return null;
  const codecCandidates = pickH264CodecCandidates(width, height, fps);
  for (const codec of codecCandidates) {
    try {
      const check = await VideoEncoder.isConfigSupported({
        codec,
        width,
        height,
        bitrate,
        framerate: fps,
        hardwareAcceleration: 'prefer-software'
      });
      if (check.supported && check.config) {
        return { config: check.config, acceleration: 'software' };
      }
    } catch {
      // ignore
    }
  }
  return null;
}

export interface AudioEncoderConfigOptions {
  width?: number;
  height?: number;
  bitrateBps?: number;
}

/**
 * Resolves a supported 48 kHz stereo AAC-LC AudioEncoderConfig.
 * Tries the profile target bitrate first (256 kbps for 4K, 192 kbps for 720p/1080p)
 * and safely falls back to 192 kbps / 128 kbps when a browser rejects higher bitrates.
 */
export async function resolveAudioEncoderConfig(
  options?: AudioEncoderConfigOptions
): Promise<AudioEncoderConfig | null> {
  if (typeof AudioEncoder === 'undefined') return null;

  const baseCandidates = pickAacBitrateCandidates(
    options?.width ?? 1920,
    options?.height ?? 1080
  );
  const candidates =
    typeof options?.bitrateBps === 'number' && options.bitrateBps > 0
      ? Array.from(new Set([options.bitrateBps, ...baseCandidates]))
      : baseCandidates;

  for (const bitrate of candidates) {
    try {
      const audioCheck = await AudioEncoder.isConfigSupported({
        codec: 'mp4a.40.2',
        sampleRate: EXPORT_AUDIO_SAMPLE_RATE,
        numberOfChannels: EXPORT_AUDIO_CHANNELS,
        bitrate
      });
      if (audioCheck.supported && audioCheck.config) {
        return audioCheck.config;
      }
    } catch {
      // continue to next safer bitrate fallback
    }
  }
  return null;
}

const OPFS_ROOT_DIR = 'kapi_studio';
const OPFS_EXPORTS_DIR = 'exports';

async function getExportsDirectory(create: boolean): Promise<FileSystemDirectoryHandle | null> {
  if (typeof navigator === 'undefined' || typeof navigator.storage?.getDirectory !== 'function') {
    return null;
  }
  try {
    const root = await navigator.storage.getDirectory();
    const appDir = await root.getDirectoryHandle(OPFS_ROOT_DIR, { create });
    return await appDir.getDirectoryHandle(OPFS_EXPORTS_DIR, { create });
  } catch {
    return null;
  }
}

export async function deleteExportTempFile(tempKey: string | undefined): Promise<void> {
  if (!tempKey) return;
  const dir = await getExportsDirectory(false);
  if (!dir) return;
  try {
    await dir.removeEntry(tempKey);
  } catch {
    // ignore missing temp files
  }
}

export interface ManagedMp4Muxer {
  muxer: Muxer<ArrayBufferTarget | StreamTarget>;
  fastStartMode: ExportFastStartMode;
  opfsTempKey?: string;
  getBytesWritten: () => number;
  finalizeToBlob: () => Promise<Blob>;
  abortCleanup: () => Promise<void>;
}

/**
 * Creates a hybrid faststart MP4 muxer powered by the existing `mp4-muxer`:
 * - 'in-memory': classic MP4 with `moov` atom at the very start (≤ 150 MB)
 * - 'opfs-stream': fragmented MP4 streamed straight into OPFS (> 150 MB), protecting mobile RAM
 * Falls back cleanly to 'in-memory' if OPFS writable streams are unavailable.
 */
export async function createManagedMp4Muxer(options: {
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  preferredFastStartMode: ExportFastStartMode;
}): Promise<ManagedMp4Muxer> {
  const { width, height, fps, hasAudio, preferredFastStartMode } = options;

  let bytesWritten = 0;

  if (preferredFastStartMode === 'opfs-stream') {
    const exportsDir = await getExportsDirectory(true);
    if (exportsDir) {
      const tempKey = `exp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.mp4`;
      let writable: FileSystemWritableFileStream | null = null;
      let fileHandle: FileSystemFileHandle | null = null;
      let writeChain: Promise<void> = Promise.resolve();
      let streamError: unknown = null;

      try {
        fileHandle = await exportsDir.getFileHandle(tempKey, { create: true });
        if (typeof fileHandle.createWritable === 'function') {
          writable = await fileHandle.createWritable();
          const target = new StreamTarget({
            chunked: true,
            chunkSize: 4 * 1024 * 1024, // 4 MB write chunks keep RAM bounded on phones
            onData: (data, position) => {
              const copy = data.slice();
              const endPos = position + copy.byteLength;
              if (endPos > bytesWritten) bytesWritten = endPos;
              writeChain = writeChain.then(async () => {
                if (!writable || streamError) return;
                try {
                  await writable.write({
                    type: 'write',
                    position,
                    data: copy
                  });
                } catch (err) {
                  streamError = err;
                }
              });
            }
          });

          const muxer = new Muxer({
            target,
            video: {
              codec: 'avc',
              width,
              height,
              frameRate: fps
            },
            ...(hasAudio
              ? {
                  audio: {
                    codec: 'aac',
                    numberOfChannels: 2,
                    sampleRate: 48_000
                  }
                }
              : {}),
            fastStart: 'fragmented',
            minFragmentDuration: 1,
            firstTimestampBehavior: 'offset'
          });

          return {
            muxer,
            fastStartMode: 'opfs-stream',
            opfsTempKey: tempKey,
            getBytesWritten: () => bytesWritten,
            finalizeToBlob: async () => {
              muxer.finalize();
              await writeChain;
              if (streamError) {
                throw streamError instanceof Error
                  ? streamError
                  : new Error('Błąd strumieniowego zapisu MP4 do pamięci OPFS.');
              }
              if (writable) {
                await writable.close();
                writable = null;
              }
              if (!fileHandle) {
                throw new Error('Nie można odczytać zapisanego pliku MP4 z OPFS.');
              }
              const file = await fileHandle.getFile();
              return new Blob([file], { type: 'video/mp4' });
            },
            abortCleanup: async () => {
              await writeChain.catch(() => {});
              if (writable) {
                await writable.abort().catch(() => {});
                writable = null;
              }
              await exportsDir.removeEntry(tempKey).catch(() => {});
            }
          };
        }
      } catch {
        if (writable) {
          await writable.abort().catch(() => {});
        }
        await exportsDir.removeEntry(tempKey).catch(() => {});
      }
    }
  }

  // Default / fallback: classic in-memory faststart MP4 with moov atom at front
  const bufferTarget = new ArrayBufferTarget();

  const muxer = new Muxer({
    target: bufferTarget,
    video: {
      codec: 'avc',
      width,
      height,
      frameRate: fps
    },
    ...(hasAudio
      ? {
          audio: {
            codec: 'aac',
            numberOfChannels: 2,
            sampleRate: 48_000
          }
        }
      : {}),
    fastStart: 'in-memory',
    firstTimestampBehavior: 'offset'
  });

  return {
    muxer,
    fastStartMode: 'in-memory',
    getBytesWritten: () => bytesWritten,
    finalizeToBlob: async () => {
      muxer.finalize();
      bytesWritten = bufferTarget.buffer.byteLength;
      return new Blob([bufferTarget.buffer], { type: 'video/mp4' });
    },
    abortCleanup: async () => {
      // In-memory target is GC'd immediately.
    }
  };
}

/**
 * Waits while the VideoEncoder queue is saturated to protect mobile RAM from OOM.
 */
export async function waitForVideoEncodeQueue(
  encoder: VideoEncoder,
  isAborted: () => boolean,
  getFatalError: () => Error | null,
  maxQueueSize = 6
): Promise<void> {
  while (encoder.encodeQueueSize >= maxQueueSize) {
    if (isAborted()) throw new Error('Eksport został anulowany.');
    const fatal = getFatalError();
    if (fatal) throw fatal;
    await new Promise((r) => setTimeout(r, 8));
  }
}

/**
 * Encodes a single Canvas / OffscreenCanvas / ImageBitmap frame at strict CFR timestamp
 * and guarantees `frame.close()` in a `finally` block.
 */
export function encodeCfrVideoFrame(params: {
  encoder: VideoEncoder;
  source: HTMLCanvasElement | OffscreenCanvas | ImageBitmap;
  frameIndex: number;
  fps: number;
  gopInterval: number;
}): void {
  const { encoder, source, frameIndex, fps, gopInterval } = params;
  const timestampUs = computeCfrTimestampUs(frameIndex, fps);
  const durationUs = Math.round(1_000_000 / Math.max(1, fps));
  const frame = new VideoFrame(source, {
    timestamp: timestampUs,
    duration: durationUs
  });
  try {
    encoder.encode(frame, {
      keyFrame: frameIndex === 0 || frameIndex % gopInterval === 0
    });
  } finally {
    frame.close();
  }
}

/**
 * Encodes stereo planar Float32 PCM chunks into AAC AudioEncoder with backpressure
 * and guaranteed `AudioData.close()`.
 */
export async function encodePlanarStereoPcm(params: {
  encoder: AudioEncoder;
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
  isAborted: () => boolean;
  getFatalError: () => Error | null;
}): Promise<void> {
  const { encoder, left, right, sampleRate, isAborted, getFatalError } = params;
  const totalSamples = Math.min(left.length, right.length);
  const chunkFrames = 1024;
  for (let offset = 0; offset < totalSamples; offset += chunkFrames) {
    if (isAborted()) throw new Error('Eksport został anulowany.');
    const fatal = getFatalError();
    if (fatal) throw fatal;
    while (encoder.encodeQueueSize > 16) {
      if (isAborted()) throw new Error('Eksport został anulowany.');
      const err = getFatalError();
      if (err) throw err;
      await new Promise((r) => setTimeout(r, 4));
    }
    const count = Math.min(chunkFrames, totalSamples - offset);
    const planar = new Float32Array(count * 2);
    planar.set(left.subarray(offset, offset + count), 0);
    planar.set(right.subarray(offset, offset + count), count);
    const audioData = new AudioData({
      format: 'f32-planar',
      sampleRate,
      numberOfFrames: count,
      numberOfChannels: 2,
      timestamp: Math.round((offset * 1_000_000) / sampleRate),
      data: planar
    });
    try {
      encoder.encode(audioData);
    } finally {
      audioData.close();
    }
  }
}

export function formatAccelerationLabelPl(accel: ExportAccelerationMode): string {
  switch (accel) {
    case 'hardware':
      return 'Sprzętowe (GPU)';
    case 'software':
      return 'Programowe (CPU)';
    case 'remux':
      return 'Bezstratny remux (Błysk)';
    default:
      return 'MediaRecorder';
  }
}
