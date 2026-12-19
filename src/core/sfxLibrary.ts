import type { AudioTrackItem } from '../types/project.ts';

export type SfxCategory = 'transitions' | 'impacts' | 'ui';

export interface SfxPreset {
  id: string;
  name: string;
  description: string;
  category: SfxCategory;
  durationSec: number;
}

export const SFX_LIBRARY: SfxPreset[] = [
  {
    id: 'sfx_whoosh_soft',
    name: 'Miękki Whoosh',
    description: 'Płynny przelot powietrza do łagodnych przejść',
    category: 'transitions',
    durationSec: 0.65
  },
  {
    id: 'sfx_swoosh_fast',
    name: 'Szybki Swoosh',
    description: 'Dynamiczny świst cięcia i pojawienia belki',
    category: 'transitions',
    durationSec: 0.45
  },
  {
    id: 'sfx_cinematic_boom',
    name: 'Kinowy Boom',
    description: 'Głębokie sub-basowe uderzenie na mocny start',
    category: 'impacts',
    durationSec: 1.8
  },
  {
    id: 'sfx_riser',
    name: 'Narastanie (Riser)',
    description: 'Rosnące napięcie przed ważnym momentem',
    category: 'impacts',
    durationSec: 2.1
  },
  {
    id: 'sfx_pop',
    name: 'Pop / Bąbel',
    description: 'Czysty wyskok dla naklejek i ikon',
    category: 'ui',
    durationSec: 0.22
  },
  {
    id: 'sfx_shutter',
    name: 'Migawka / Klik',
    description: 'Precyzyjne kliknięcie do zdjęć i cięć',
    category: 'ui',
    durationSec: 0.18
  },
  {
    id: 'sfx_chime',
    name: 'Akcent Dzwonek',
    description: 'Szklany akord do wyróżnienia informacji',
    category: 'ui',
    durationSec: 1.1
  },
  {
    id: 'sfx_glitch',
    name: 'Digital Glitch',
    description: 'Krótki cyfrowy impuls do dynamicznych Reels',
    category: 'transitions',
    durationSec: 0.4
  }
];

function pseudoNoise(index: number): number {
  const x = Math.sin(index * 12.9898 + 78.233) * 43758.5453;
  return (x - Math.floor(x)) * 2 - 1;
}

/**
 * Pure deterministic PCM synthesis for built-in studio sound effects.
 * Guarantees finite samples in [-1, 1] with zero external network dependencies.
 */
export function synthesizeSfxPcmSamples(
  sfxId: string,
  sampleRate = 44100
): Float32Array {
  const preset = SFX_LIBRARY.find((item) => item.id === sfxId) || SFX_LIBRARY[0];
  const length = Math.max(1024, Math.round(preset.durationSec * sampleRate));
  const out = new Float32Array(length);
  const dur = length / sampleRate;

  let lpState = 0;
  let hpState = 0;
  let phase = 0;

  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    const p = i / Math.max(1, length - 1);
    const white = pseudoNoise(i);
    let sample = 0;

    if (preset.id === 'sfx_whoosh_soft') {
      const env = Math.sin(Math.PI * p) ** 1.35;
      const cutoff = 0.03 + Math.sin(Math.PI * p) * 0.24;
      lpState += cutoff * (white - lpState);
      sample = lpState * env * 0.9;
    } else if (preset.id === 'sfx_swoosh_fast') {
      const env = Math.sin(Math.PI * p) ** 0.95 * (1 - p * 0.25);
      const cutoff = 0.08 + Math.sin(Math.PI * p) * 0.45;
      lpState += cutoff * (white - lpState);
      hpState += 0.02 * (lpState - hpState);
      const freq = 340 + 900 * Math.sin(Math.PI * p);
      phase += (2 * Math.PI * freq) / sampleRate;
      sample = ((lpState - hpState) * 0.85 + Math.sin(phase) * 0.14) * env;
    } else if (preset.id === 'sfx_cinematic_boom') {
      const env = Math.min(1, t / 0.014) * Math.exp(-t * 2.15);
      const freq = 38 + 78 * Math.exp(-t * 10);
      phase += (2 * Math.PI * freq) / sampleRate;
      const sub = Math.sin(phase) * 0.85 + Math.sin(phase * 2) * 0.16;
      const punchNoise = white * Math.exp(-t * 28) * 0.35;
      sample = Math.tanh((sub + punchNoise) * 1.25) * env;
    } else if (preset.id === 'sfx_riser') {
      const env = Math.pow(p, 1.8) * (p > 0.94 ? (1 - p) / 0.06 : 1);
      const freq = 110 + Math.pow(p, 2.2) * 780;
      phase += (2 * Math.PI * freq) / sampleRate;
      const shimmer = Math.sin(phase) * 0.5 + Math.sin(phase * 1.5) * 0.28;
      lpState += (0.04 + p * 0.35) * (white - lpState);
      sample = (shimmer * 0.55 + lpState * 0.5) * env * 0.85;
    } else if (preset.id === 'sfx_pop') {
      const env = Math.min(1, t / 0.005) * Math.exp(-t * 22);
      const freq = 260 + 620 * Math.exp(-t * 28);
      phase += (2 * Math.PI * freq) / sampleRate;
      sample = Math.sin(phase) * env * 0.88;
    } else if (preset.id === 'sfx_shutter') {
      const click1 = Math.exp(-t * 95) * (Math.sin(2 * Math.PI * 1850 * t) * 0.5 + white * 0.6);
      const t2 = t - 0.055;
      const click2 =
        t2 > 0
          ? Math.exp(-t2 * 85) * (Math.sin(2 * Math.PI * 1420 * t2) * 0.45 + white * 0.5)
          : 0;
      sample = (click1 + click2) * 0.82;
    } else if (preset.id === 'sfx_chime') {
      const env = Math.min(1, t / 0.008) * Math.exp(-t * 3.1);
      const n1 = Math.sin(2 * Math.PI * 1046.5 * t) * 0.45;
      const n2 = Math.sin(2 * Math.PI * 1318.5 * Math.max(0, t - 0.04)) * (t >= 0.04 ? 0.36 : 0);
      const n3 = Math.sin(2 * Math.PI * 1567.98 * Math.max(0, t - 0.08)) * (t >= 0.08 ? 0.32 : 0);
      sample = (n1 + n2 + n3) * env * 0.85;
    } else {
      // sfx_glitch
      const stepIdx = Math.floor(t * 28);
      const gate = stepIdx % 2 === 0 || stepIdx % 5 === 0 ? 1 : 0.25;
      const env = Math.sin(Math.PI * (t / dur)) * gate;
      const freq = 220 + ((stepIdx * 173) % 950);
      phase += (2 * Math.PI * freq) / sampleRate;
      const sq = Math.sin(phase) >= 0 ? 0.55 : -0.55;
      sample = (sq * 0.6 + white * 0.4) * env * 0.72;
    }

    out[i] = Math.max(-0.98, Math.min(0.98, Number.isFinite(sample) ? sample : 0));
  }

  return out;
}

/** Encodes mono [-1..1] PCM samples into a standard 16-bit PCM RIFF WAV byte buffer. */
export function encodePcmToWavBytes(samples: Float32Array, sampleRate = 44100): Uint8Array {
  const numSamples = samples.length;
  const dataBytes = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }

  return new Uint8Array(buffer);
}

const cachedSfxUrls = new Map<string, string>();

export function getOrCreateSfxWavUrl(sfxId: string): string {
  const existing = cachedSfxUrls.get(sfxId);
  if (existing) return existing;
  const samples = synthesizeSfxPcmSamples(sfxId, 44100);
  const wavBytes = encodePcmToWavBytes(samples, 44100);
  const copy = new Uint8Array(wavBytes.byteLength);
  copy.set(wavBytes);
  const blob = new Blob([copy.buffer], { type: 'audio/wav' });
  const url = URL.createObjectURL(blob);
  cachedSfxUrls.set(sfxId, url);
  return url;
}

export function releaseAllSfxUrls(): void {
  cachedSfxUrls.forEach((url) => {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // ignore revocation error
    }
  });
  cachedSfxUrls.clear();
}

export function createSfxAudioTrackItem(
  preset: SfxPreset,
  timelineStartSec: number
): AudioTrackItem {
  return {
    id: `sfx_${preset.id}_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
    name: preset.name,
    trackType: 'sfx',
    sfxId: preset.id,
    objectUrl: typeof URL !== 'undefined' && typeof Blob !== 'undefined' ? getOrCreateSfxWavUrl(preset.id) : '',
    duration: preset.durationSec,
    sourceDuration: preset.durationSec,
    timelineStart: Math.max(0, Math.round(timelineStartSec * 1000) / 1000),
    volume: 0.9,
    fadeIn: 0,
    fadeOut: 0.05,
    muted: false,
    duckingDisabled: true
  };
}
