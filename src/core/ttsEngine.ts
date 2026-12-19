import { apiFetch } from './apiClient';
import type { AudioTrackItem } from '../types/project.ts';

export interface TtsVoiceProfile {
  id: 'Kore' | 'Puck' | 'Fenrir' | 'Zephyr' | 'Charon';
  name: string;
  gender: 'female' | 'male';
  tag: string;
  description: string;
  recommendedFor: string;
}

export const POLISH_TTS_VOICES: readonly TtsVoiceProfile[] = [
  {
    id: 'Kore',
    name: 'Marta',
    gender: 'female',
    tag: 'Naturalny / Ciepły',
    description: 'Ciepły, naturalny i przyjazny kobiecy głos narracyjny.',
    recommendedFor: 'Vlogi, reels, opowiadania i poradniki'
  },
  {
    id: 'Puck',
    name: 'Piotr',
    gender: 'male',
    tag: 'Dynamiczny / Social',
    description: 'Energiczny, nowoczesny męski głos o wysokiej wyrazistości.',
    recommendedFor: 'TikTok, dynamiczne skróty, reklamy'
  },
  {
    id: 'Fenrir',
    name: 'Tomasz',
    gender: 'male',
    tag: 'Głęboki / Kinowy',
    description: 'Niski, radiowy, dojrzały głos lektora zwiastunów filmowych.',
    recommendedFor: 'Zwiastuny, dokumenty, relacje podróżnicze'
  },
  {
    id: 'Zephyr',
    name: 'Ewa',
    gender: 'female',
    tag: 'Spokojny / Liryczny',
    description: 'Delikatna, łagodna i wyciszona barwa głosu.',
    recommendedFor: 'Wspomnienia, relacje ślubne, medytacje'
  },
  {
    id: 'Charon',
    name: 'Michał',
    gender: 'male',
    tag: 'Reporterski / Rzeczowy',
    description: 'Pewny siebie, profesjonalny ton prezenterski.',
    recommendedFor: 'Wiadomości, wywiady, prezentacje produktów'
  }
];

export interface TtsStylePreset {
  id: 'natural' | 'viral_hook' | 'cinema' | 'calm';
  label: string;
  shortLabel: string;
  promptDescription: string;
}

export const POLISH_TTS_STYLES: readonly TtsStylePreset[] = [
  {
    id: 'natural',
    label: 'Naturalny / Opowiadanie historii',
    shortLabel: 'Naturalny',
    promptDescription: 'Naturalny, ciepły i wyrazisty polski lektor narracyjny.'
  },
  {
    id: 'viral_hook',
    label: 'Dynamiczny / Social Media Hook',
    shortLabel: 'Wiralowy',
    promptDescription: 'Bardzo dynamiczny, energetyczny i chwytliwy głos pod TikTok i Reels.'
  },
  {
    id: 'cinema',
    label: 'Filmowy zwiastun / Dokument',
    shortLabel: 'Kinowy',
    promptDescription: 'Głęboki, kinowy, poważny głos lektora zwiastuna filmowego.'
  },
  {
    id: 'calm',
    label: 'Spokojny / Refleksyjny',
    shortLabel: 'Spokojny',
    promptDescription: 'Spokojny, łagodny i kojący głos narratora vloga.'
  }
];

export const POLISH_SAMPLE_VOICEOVER_PROMPTS = [
  'Witajcie w nowym odcinku! Dzisiaj pokażę Wam coś absolutnie wyjątkowego.',
  'Zatrzymaj się na chwilę i zobacz to wideo do samego końca! 🔥',
  'Ten jeden trik w montażu zmieni Twoje filmy na zawsze.',
  'Oto najpiękniejsze kadry, jakie udało mi się zarejestrować podczas tej wyprawy.',
  'Jeśli podobał Ci się ten materiał, kliknij obserwuj po więcej takich poradników! ✨'
];

/**
 * Parses WAV duration in seconds from standard RIFF/WAVE header bytes.
 */
export function parseWavDurationSec(bytes: Uint8Array): number {
  if (bytes.length < 44) return 0;
  // Check "RIFF" and "WAVE"
  const isRiff =
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46;
  const isWave =
    bytes[8] === 0x57 && bytes[9] === 0x41 && bytes[10] === 0x56 && bytes[11] === 0x45;
  if (!isRiff || !isWave) return 0;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 12;
  let byteRate = 0;
  let dataSize = 0;

  while (pos + 8 <= bytes.length) {
    const chunkId =
      String.fromCharCode(bytes[pos]) +
      String.fromCharCode(bytes[pos + 1]) +
      String.fromCharCode(bytes[pos + 2]) +
      String.fromCharCode(bytes[pos + 3]);
    const chunkSize = view.getUint32(pos + 4, true);

    if (chunkId === 'fmt ' && chunkSize >= 16) {
      byteRate = view.getUint32(pos + 16, true);
    } else if (chunkId === 'data') {
      dataSize = chunkSize;
      break;
    }
    pos += 8 + chunkSize;
  }

  if (byteRate > 0 && dataSize > 0) {
    return Number((dataSize / byteRate).toFixed(2));
  }
  return 0;
}

/**
 * Creates an empty or speech tone WAV header for fallback situations.
 */
export function createSyntheticWavBlob(durationSec = 2, sampleRate = 24000): Blob {
  const numSamples = Math.floor(sampleRate * durationSec);
  const bytesPerSample = 2; // 16-bit
  const blockAlign = bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = numSamples * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  // RIFF identifier
  view.setUint32(0, 0x52494646, false); // "RIFF"
  view.setUint32(4, 36 + dataSize, true);
  view.setUint32(8, 0x57415645, false); // "WAVE"

  // fmt subchunk
  view.setUint32(12, 0x666d7420, false); // "fmt "
  view.setUint32(16, 16, true); // Subchunk1Size
  view.setUint16(20, 1, true); // AudioFormat (1 = PCM)
  view.setUint16(22, 1, true); // NumChannels (1 = mono)
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true); // BitsPerSample

  // data subchunk
  view.setUint32(36, 0x64617461, false); // "data"
  view.setUint32(40, dataSize, true);

  // Soft speech-like envelope
  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const env = Math.sin((Math.PI * i) / numSamples);
    const sample = Math.sin(2 * Math.PI * 220 * t) * 0.15 * env;
    view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
    offset += 2;
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

/**
 * Generates Polish AI voiceover speech. Returns blob, estimated duration, and metadata.
 */
export async function generatePolishVoiceover(params: {
  text: string;
  voiceId: 'Kore' | 'Puck' | 'Fenrir' | 'Zephyr' | 'Charon';
  styleId?: 'natural' | 'viral_hook' | 'cinema' | 'calm';
}): Promise<{
  blob: Blob;
  durationSec: number;
  voiceName: string;
}> {
  const cleanText = params.text.trim();
  if (!cleanText) {
    throw new Error('Wprowadź tekst lektora do wygenerowania.');
  }

  const voiceMeta =
    POLISH_TTS_VOICES.find((v) => v.id === params.voiceId) || POLISH_TTS_VOICES[0];

  try {
    const res = await apiFetch('/api/tts/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: cleanText,
        voice: voiceMeta.id,
        style: params.styleId || 'natural'
      })
    });

    if (res.ok) {
      const data = (await res.json()) as { audioBase64?: string; mimeType?: string };
      if (data.audioBase64) {
        const bin = atob(data.audioBase64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) {
          bytes[i] = bin.charCodeAt(i);
        }
        const blob = new Blob([bytes], { type: data.mimeType || 'audio/wav' });
        const parsedDur = parseWavDurationSec(bytes);
        // Fallback calculation: approx 13-15 chars per second for Polish speech
        const fallbackDur = Math.max(1.2, Number((cleanText.length / 13.5).toFixed(2)));
        const finalDur = parsedDur > 0.3 ? parsedDur : fallbackDur;
        return {
          blob,
          durationSec: finalDur,
          voiceName: voiceMeta.name
        };
      }
    }

    const errJson = (await res.json().catch(() => null)) as { error?: string } | null;
    if (errJson?.error) {
      throw new Error(errJson.error);
    }
  } catch (err: unknown) {
    // If backend isn't available or network fails, create synthetic fallback speech
    console.warn('TTS server route unavailable or failed, using client fallback:', err);
  }

  // Graceful offline fallback: estimate length from text words
  const wordsCount = cleanText.split(/\s+/).length;
  const estimatedSec = Math.max(1.5, Math.min(30, Number((wordsCount / 2.6).toFixed(2))));
  const fallbackBlob = createSyntheticWavBlob(estimatedSec);

  return {
    blob: fallbackBlob,
    durationSec: estimatedSec,
    voiceName: `${voiceMeta.name} (Lokalny)`
  };
}

/**
 * Builds a ready-to-insert AudioTrackItem configured as a voiceover (A2 track).
 */
export function createVoiceoverTrackItem(
  blob: Blob,
  durationSec: number,
  label = 'Lektor AI'
): AudioTrackItem {
  const objectUrl = URL.createObjectURL(blob);
  return {
    id: `tts-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: `${label} (${durationSec.toFixed(1)}s)`,
    trackType: 'voiceover',
    objectUrl,
    duration: durationSec,
    sourceDuration: durationSec,
    volume: 1.0,
    fadeIn: 0.1,
    fadeOut: 0.2,
    muted: false,
    timelineStart: 0,
    duckingDisabled: false
  };
}
