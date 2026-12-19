import 'dotenv/config';
import express from 'express';
import type { RequestHandler } from 'express';
import path from 'path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';
import {
  normalizeSegments,
  splitPlainTranscriptIntoSegments,
  type SpeechWindowHint
} from './src/core/transcription.ts';
import {
  sanitizeSmartMontagePlan,
  type SmartMontageClipInput,
  type SmartMontageCurrentTimelineItem
} from './src/core/smartMontage.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function getFirebaseWebApiKey(): string {
  const configuredKey = process.env.FIREBASE_WEB_API_KEY?.trim();
  if (configuredKey) return configuredKey;

  try {
    const configPath = path.resolve(__dirname, 'firebase-applet-config.json');
    const config = JSON.parse(readFileSync(configPath, 'utf8')) as { apiKey?: unknown };
    return typeof config.apiKey === 'string' ? config.apiKey.trim() : '';
  } catch {
    return '';
  }
}

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

// General Gemini client (default v1/SDK behavior)
let cachedAi: GoogleGenAI | null = null;
// Dedicated audio client pinned to v1beta for gemini-3.5-transcribe
let cachedAudioAi: GoogleGenAI | null = null;

function getErrorStatus(error: unknown): number {
  if (typeof error !== 'object' || error === null) return 0;
  const record = error as { status?: unknown; statusCode?: unknown };
  const status = Number(record.status ?? record.statusCode ?? 0);
  return Number.isFinite(status) ? status : 0;
}

function getErrorMessage(error: unknown, fallback: string): string {
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message.trim()) return message;
  }
  return fallback;
}

function getAiClient(): GoogleGenAI {
  if (!cachedAi) {
    cachedAi = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build'
        }
      }
    });
  }
  return cachedAi;
}

function getAudioAiClient(): GoogleGenAI {
  if (!cachedAudioAi) {
    cachedAudioAi = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build'
        }
      }
    });
  }
  return cachedAudioAi;
}

async function runWithRetry<T>(fn: () => Promise<T>, maxAttempts = 3): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err: unknown) {
      lastError = err;
      const status = getErrorStatus(err);
      const retryable = status === 429 || status >= 500 || status === 0;
      if (!retryable || attempt === maxAttempts) break;
      await new Promise((r) => setTimeout(r, 700 * Math.pow(2, attempt - 1)));
    }
  }
  throw lastError;
}

function parseJsonArrayOutput(rawJson: string): unknown {
  try {
    return JSON.parse(rawJson);
  } catch {
    const match = rawJson.match(/\[[\s\S]*\]/);
    return match ? JSON.parse(match[0]) : null;
  }
}


function createCorsMiddleware(): RequestHandler {
  const defaultOrigins = [
    'https://xelnarek.github.io',
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://localhost:3000',
    'http://127.0.0.1:3000'
  ];
  const origins = new Set(
    (process.env.ALLOWED_ORIGINS || defaultOrigins.join(','))
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean)
  );

  return (req, res, next) => {
    const origin = req.get('origin');
    const requestOrigin = `${req.protocol}://${req.get('host')}`;
    if (origin && origin !== requestOrigin && !origins.has(origin)) {
      res.status(403).json({ error: 'Ta domena nie ma dostępu do API Kapi-Studio.' });
      return;
    }

    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      res.setHeader('Access-Control-Max-Age', '600');
    }

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  };
}

function createRateLimiter(
  scope: string,
  maxRequests: number,
  windowMs: number
): RequestHandler {
  const buckets = new Map<string, { count: number; resetAt: number }>();

  return (req, res, next) => {
    const now = Date.now();
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const key = `${scope}:${clientIp}`;
    let bucket = buckets.get(key);

    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(key, bucket);
    }

    if (bucket.count >= maxRequests) {
      const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      res.setHeader('RateLimit-Limit', String(maxRequests));
      res.setHeader('RateLimit-Remaining', '0');
      res.setHeader('RateLimit-Reset', String(Math.ceil(bucket.resetAt / 1000)));
      res.status(429).json({
        error: 'Osiągnięto tymczasowy limit użycia AI. Odczekaj chwilę i spróbuj ponownie.',
        retryAfterSec: retryAfter
      });
      return;
    }

    bucket.count += 1;
    res.setHeader('RateLimit-Limit', String(maxRequests));
    res.setHeader('RateLimit-Remaining', String(Math.max(0, maxRequests - bucket.count)));
    res.setHeader('RateLimit-Reset', String(Math.ceil(bucket.resetAt / 1000)));

    // Prevent abandoned IP keys from growing forever on long-lived instances.
    if (buckets.size > 5000) {
      for (const [candidate, value] of buckets) {
        if (value.resetAt <= now) buckets.delete(candidate);
      }
    }
    next();
  };
}


function createFirebaseAuthMiddleware(): RequestHandler {
  const required =
    process.env.REQUIRE_FIREBASE_AUTH === 'true' ||
    (isProduction && process.env.REQUIRE_FIREBASE_AUTH !== 'false');
  const verifiedTokenCache = new Map<string, { expiresAt: number }>();

  return (req, res, next) => {
    if (!required) {
      next();
      return;
    }

    const apiKey = getFirebaseWebApiKey();
    if (!apiKey) {
      res.status(503).json({
        error: 'Backend wymaga konfiguracji FIREBASE_WEB_API_KEY do weryfikacji kont użytkowników.'
      });
      return;
    }

    const authorization = req.get('authorization') || '';
    const match = authorization.match(/^Bearer\s+(.+)$/i);
    const token = match?.[1]?.trim() || '';
    if (!token || token.length > 8192) {
      res.status(401).json({
        error: 'Zaloguj się przez konto Google w aplikacji, aby korzystać z chmurowych funkcji AI.'
      });
      return;
    }

    const now = Date.now();
    const cached = verifiedTokenCache.get(token);
    if (cached && cached.expiresAt > now) {
      next();
      return;
    }
    if (cached) verifiedTokenCache.delete(token);

    void (async () => {
      const response = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ idToken: token })
        }
      );

      if (!response.ok) {
        res.status(401).json({
          error: 'Sesja logowania wygasła lub jest nieprawidłowa. Zaloguj się ponownie przez konto Google.'
        });
        return;
      }

      const payload = (await response.json()) as {
        users?: Array<{ localId?: string; emailVerified?: boolean; disabled?: boolean }>;
      };
      const user = payload.users?.[0];
      if (!user?.localId || user.disabled || user.emailVerified !== true) {
        res.status(403).json({
          error: 'Do korzystania z chmurowego AI wymagane jest aktywne, zweryfikowane konto Google.'
        });
        return;
      }

      verifiedTokenCache.set(token, { expiresAt: now + 5 * 60 * 1000 });
      if (verifiedTokenCache.size > 3000) {
        for (const [cachedToken, value] of verifiedTokenCache) {
          if (value.expiresAt <= now) verifiedTokenCache.delete(cachedToken);
        }
      }
      next();
    })().catch(() => {
      if (!res.headersSent) {
        res.status(503).json({
          error: 'Nie udało się potwierdzić sesji Firebase. Sprawdź połączenie i spróbuj ponownie.'
        });
      }
    });
  };
}

function jsonBodyWithLimit(limit: string): RequestHandler {
  const parser = express.json({ limit });
  return (req, res, next) => {
    parser(req, res, (error?: unknown) => {
      if (!error) {
        next();
        return;
      }

      const details = error as { type?: string; status?: number };
      if (details?.type === 'entity.too.large') {
        res.status(413).json({ error: 'Żądanie jest zbyt duże. Podziel materiał na mniejsze fragmenty.' });
        return;
      }
      if (details?.status === 400) {
        res.status(400).json({ error: 'Nieprawidłowy format danych JSON.' });
        return;
      }
      next(error);
    });
  };
}

async function createServer() {
  const app = express();
  // Cloud Run terminates TLS in front of one trusted proxy hop.
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use('/api', createCorsMiddleware());

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.get('/api/capabilities', (_req, res) => {
    res.json({
      aiSubtitles: Boolean(process.env.GEMINI_API_KEY),
      aiTts: Boolean(process.env.GEMINI_API_KEY),
      smartMontage: Boolean(process.env.GEMINI_API_KEY),
      transcriptionModel: 'gemini-3.5-transcribe',
      ttsModel: 'gemini-3.8-flash-lite-tts',
      smartMontageModel: 'gemini-4-hydrogen',
      cloudSync: true
    });
  });

  app.post(
    '/api/tts/generate',
    createRateLimiter('tts', 20, 10 * 60 * 1000),
    createFirebaseAuthMiddleware(),
    jsonBodyWithLimit('16kb'),
    async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        res.status(500).json({
          error:
            'Brak skonfigurowanego klucza GEMINI_API_KEY na serwerze. Użyto lub wybierz tryb lokalny.'
        });
        return;
      }

      const body = req.body as {
        text?: string;
        voice?: string;
        style?: string;
      };
      const text = typeof body?.text === 'string' ? body.text.replace(/\s+/g, ' ').trim() : '';
      if (!text || text.length > 2500) {
        res.status(400).json({
          error: 'Podaj poprawny tekst lektora (od 1 do 2500 znaków).'
        });
        return;
      }

      const validVoices = new Set(['Kore', 'Puck', 'Fenrir', 'Zephyr', 'Charon']);
      const voice = typeof body?.voice === 'string' && validVoices.has(body.voice) ? body.voice : 'Kore';

      const stylePrompts: Record<string, string> = {
        natural: 'Mów wyraźnie, naturalnym i przyjaznym tonem polskiego lektora wideo.',
        viral_hook: 'Mów energicznie, dynamicznie i z mocnym akcentem otwierającym rolkę TikTok lub Reels.',
        cinema: 'Mów spokojnym, głębokim, filmowym głosem narratorskim z wyraźnymi pauzami.',
        calm: 'Mów ciepłym, miękkim, relaksującym i łagodnym głosem poradnikowym.'
      };
      const styleInstruction =
        stylePrompts[typeof body?.style === 'string' ? body.style : 'natural'] ||
        stylePrompts.natural;

      const audioAi = getAudioAiClient();
      const ttsInteraction = await runWithRetry(() =>
        audioAi.interactions.create({
          model: 'gemini-3.8-flash-lite-tts',
          input: [
            {
              type: 'text',
              text,
              annotations: [{ type: 'speech_metadata', style: styleInstruction }]
            }
          ] as unknown as string,
          response_format: { type: 'audio' } as never,
          generation_config: {
            speech_config: [{ language: 'pl-PL', voice }]
          } as never,
          store: false
        })
      );

      const outputAudio = (ttsInteraction as unknown as {
        output_audio?: { data?: string; mime_type?: string };
      })?.output_audio;

      if (!outputAudio?.data) {
        res.status(502).json({
          error: 'Model głosowy Gemini nie zwrócił ścieżki dźwiękowej.'
        });
        return;
      }

      res.json({
        audioBase64: outputAudio.data,
        mimeType: outputAudio.mime_type || 'audio/wav'
      });
    } catch (err: unknown) {
      const status = getErrorStatus(err) || 500;
      const message = getErrorMessage(
        err,
        'Nie udało się wygenerować głosu lektora AI.'
      );
      res.status(status >= 400 && status < 600 ? status : 500).json({ error: message });
    }
  });

  app.post(
    '/api/transcribe-subtitles',
    createRateLimiter('transcription', 40, 10 * 60 * 1000),
    createFirebaseAuthMiddleware(),
    jsonBodyWithLimit('48mb'),
    async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        res.status(500).json({
          error:
            'Brak skonfigurowanego klucza GEMINI_API_KEY na serwerze. Dodaj klucz w Settings > Secrets.'
        });
        return;
      }

      const { audioBase64, mimeType, totalDurationSec, speechWindows } = req.body as {
        audioBase64?: string;
        mimeType?: string;
        totalDurationSec?: number;
        speechWindows?: SpeechWindowHint[];
      };

      if (!audioBase64 || typeof audioBase64 !== 'string' || audioBase64.length < 32) {
        res.status(400).json({
          error: 'Nie przekazano ścieżki dźwiękowej do rozpoznania mowy.'
        });
        return;
      }

      if (audioBase64.length > 40 * 1024 * 1024) {
        res.status(413).json({
          error: 'Fragment audio jest zbyt duży. Skróć materiał lub użyj mniejszych fragmentów transkrypcji.'
        });
        return;
      }

      const requestedDuration =
        typeof totalDurationSec === 'number' && Number.isFinite(totalDurationSec)
          ? totalDurationSec
          : 0;
      if (requestedDuration <= 0 || requestedDuration > 240) {
        res.status(400).json({
          error: 'Nieprawidłowa długość fragmentu audio (maksymalnie 240 sekund na żądanie).'
        });
        return;
      }

      const allowedAudioMimes = new Set([
        'audio/wav',
        'audio/x-wav',
        'audio/mpeg',
        'audio/mp4',
        'audio/aac',
        'audio/webm',
        'audio/ogg',
        'audio/flac'
      ]);
      const requestedMime = typeof mimeType === 'string' ? mimeType.split(';')[0].trim().toLowerCase() : '';
      const safeMime = allowedAudioMimes.has(requestedMime) ? requestedMime : 'audio/wav';
      const maxDur = requestedDuration;
      const validSpeechWindows = Array.isArray(speechWindows)
        ? speechWindows
            .slice(0, 120)
            .filter(
              (w) =>
                w &&
                typeof w.startSec === 'number' &&
                typeof w.endSec === 'number' &&
                Number.isFinite(w.startSec) &&
                Number.isFinite(w.endSec) &&
                w.endSec > w.startSec &&
                w.endSec > 0 &&
                w.startSec < maxDur
            )
            .map((w) => ({
              startSec: Math.max(0, w.startSec),
              endSec: Math.min(maxDur, w.endSec)
            }))
            .filter((w) => w.endSec > w.startSec)
        : [];

      // 1. Primary verbatim Polish speech transcription using gemini-3.5-transcribe (v1beta)
      const audioAi = getAudioAiClient();
      const transcribeInteraction = await runWithRetry(() =>
        audioAi.interactions.create({
          model: 'gemini-3.5-transcribe',
          input: [
            {
              type: 'audio',
              mime_type: safeMime,
              data: audioBase64
            },
            {
              type: 'text',
              text:
                `Przepisz dokładnie słowo w słowo wyłącznie polską mowę z nagrania (długość ${maxDur.toFixed(2)} s). ` +
                `Nie tłumacz wypowiedzi z innych języków; fragmenty niepolskie pomiń całkowicie i nie zapisuj ich fonetycznie. ` +
                `Stosuj poprawną polską ortografię i wszystkie polskie znaki diakrytyczne (ą, ć, ę, ł, ń, ó, ś, ź, ż), ` +
                `naturalną interpunkcję (kropki, przecinki, znaki zapytania, wykrzykniki) oraz czytelny zapis liczb i dat. ` +
                `Pomiń opisy muzyki, szumy, odgłosy tła i nawiasy kwadratowe typu [muzyka]. Jeśli nie słychać ludzkiej mowy, zwróć pusty tekst.`
            }
          ],
          store: false
        })
      );

      const rawTranscript = transcribeInteraction.output_text?.trim() || '';
      const transcriptText = rawTranscript
        .replace(/\[[^\]]*\]|\([^)]*\)|[♪♫]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (!transcriptText) {
        res.json({ segments: [] });
        return;
      }

      const windowsHint =
        validSpeechWindows.length > 0
          ? `Wykryte przedziały aktywnej mowy (w sekundach): ${validSpeechWindows
              .slice(0, 80)
              .map((w) => `${w.startSec.toFixed(2)}–${w.endSec.toFixed(2)}s`)
              .join(', ')}.`
          : 'Brak wykrytych okien ciszy — dopasuj czasy bezpośrednio ze ścieżki audio.';

      const alignSchema = {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            startSec: { type: 'number', description: 'Dokładny czas rozpoczęcia wypowiedzi w sekundach.' },
            endSec: { type: 'number', description: 'Dokładny czas zakończenia wypowiedzi w sekundach.' },
            text: { type: 'string', description: 'Zwięzły tekst napisu po polsku (max 2 krótkie linie).' }
          },
          required: ['startSec', 'endSec', 'text']
        }
      };

      // 2. Audio-grounded timestamp alignment using gemini-4-hydrogen listening to the audio + acoustic speech windows + transcript
      let parsed: unknown = null;
      const ai = getAiClient();
      try {
        const audioAligned = await runWithRetry(() =>
          ai.interactions.create({
            model: 'gemini-4-hydrogen',
            system_instruction:
              'Jesteś precyzyjnym edytorem i synchronizatorem polskich napisów filmowych. ' +
              'Odsłuchaj załączone nagranie audio, użyj podanych przedziałów aktywnej mowy oraz zweryfikowanej transkrypcji, ' +
              'i przypisz każdemu zdaniu/frazie dokładne znaczniki czasu startSec oraz endSec (w sekundach od początku pliku). ' +
              'Zasady:\n' +
              '- Nigdy nie umieszczaj napisów w momentach ciszy lub muzyki przed/po mowie (trzymaj się realnego głosu w audio).\n' +
              '- Dziel wypowiedzi na naturalne, czytelne bloki po 1.2–4.2 s (max ok. 65 znaków na napis).\n' +
              '- Nie tłumacz żadnych obcych wypowiedzi; fragmenty niepolskie pomiń całkowicie.\n' +
              '- Zachowaj dokładnie polskie słowa i znaki diakrytyczne (ą, ć, ę, ł, ń, ó, ś, ź, ż) bez zmyślania nowych zdań.',
            input: [
              {
                type: 'audio',
                mime_type: safeMime,
                data: audioBase64
              },
              {
                type: 'text',
                text:
                  `Całkowita długość fragmentu audio: ${maxDur.toFixed(2)} s.\n` +
                  `${windowsHint}\n\n` +
                  `Zweryfikowana transkrypcja do zsynchronizowania:\n${transcriptText}`
              }
            ],
            generation_config: { thinking_level: 'low' },
            response_format: {
              type: 'text',
              mime_type: 'application/json',
              schema: alignSchema
            },
            store: false
          })
        );
        parsed = parseJsonArrayOutput(audioAligned.output_text?.trim() || '[]');
      } catch {
        // Fallback: text + acoustic speech windows alignment if inline audio alignment is unavailable/too large
        try {
          const textAligned = await runWithRetry(() =>
            ai.interactions.create({
              model: 'gemini-4-hydrogen',
              system_instruction:
                'Jesteś precyzyjnym edytorem polskich napisów filmowych. Podziel podaną transkrypcję na zwięzłe segmenty (1.2–4.2 s, max ~65 znaków) i rozmieść je dokładnie wewnątrz podanych przedziałów aktywnej mowy. Nie tłumacz i nie dodawaj wypowiedzi obcojęzycznych; zachowaj wyłącznie oryginalną polską mowę.',
              input: [
                {
                  type: 'text',
                  text:
                    `Całkowita długość nagrania: ${maxDur.toFixed(2)} s.\n` +
                    `${windowsHint}\n\nTranskrypcja:\n${transcriptText}`
                }
              ],
              generation_config: { thinking_level: 'low' },
              response_format: {
                type: 'text',
                mime_type: 'application/json',
                schema: alignSchema
              },
              store: false
            })
          );
          parsed = parseJsonArrayOutput(textAligned.output_text?.trim() || '[]');
        } catch {
          parsed = null;
        }
      }

      const fallbackSegments = splitPlainTranscriptIntoSegments(
        transcriptText,
        maxDur,
        validSpeechWindows
      );
      const segments = normalizeSegments(
        Array.isArray(parsed) && parsed.length > 0 ? parsed : fallbackSegments,
        maxDur
      );

      res.json({ segments });
    } catch (err: unknown) {
      const status = getErrorStatus(err) || 500;
      const message = getErrorMessage(
        err,
        'Nie udało się rozpoznać mowy w języku polskim. Spróbuj ponownie.'
      );
      if (status === 403 || status === 400) {
        res.status(status).json({
          error:
            'Klucz Gemini API jest nieprawidłowy lub nieaktywny. Sprawdź konfigurację w Settings > Secrets.'
        });
        return;
      }
      if (status === 429) {
        res.status(429).json({
          error: 'Przekroczono limit zapytań Gemini API. Odczekaj chwilę i spróbuj ponownie.'
        });
        return;
      }
      res.status(status >= 400 && status < 600 ? status : 500).json({ error: message });
    }
  });

  app.post(
    '/api/smart-montage',
    createRateLimiter('smart-montage', 8, 10 * 60 * 1000),
    createFirebaseAuthMiddleware(),
    jsonBodyWithLimit('32mb'),
    async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        res.status(500).json({
          error:
            'Brak skonfigurowanego klucza GEMINI_API_KEY na serwerze. Dodaj klucz w Settings > Secrets.'
        });
        return;
      }

      const body = req.body as {
        clips?: SmartMontageClipInput[];
        currentTimeline?: {
          items?: SmartMontageCurrentTimelineItem[];
          colorPreset?: string;
          letterbox?: string;
          targetFps?: number;
          watermarkText?: string;
          subtitleCount?: number;
        };
        prompt?: string;
        pacing?: string;
        targetAspectRatio?: string;
        targetDurationSec?: number;
        introText?: string;
        outroText?: string;
        includeCards?: boolean;
        includeTransitions?: boolean;
        includeColor?: boolean;
        subtitleStyle?: string;
        hasMusicTrack?: boolean;
        musicTrackName?: string;
        musicBpm?: number;
        musicDurationSec?: number;
        hasVoiceover?: boolean;
        muteOriginalAudio?: boolean;
        includeSfxAccents?: boolean;
        cardTemplateId?: string;
        seed?: number;
        visualInsights?: Record<string, { score: number; bestTimeSec: number; frameCount: number }>;
        speechSummaryByClipId?: Record<string, { count: number; firstSec?: number; lastSec?: number }>;
        feedback?: string;
      };

      const rawClips = Array.isArray(body?.clips) ? body.clips : [];
      if (rawClips.length > 80) {
        res.status(400).json({
          error: 'Automatyczny montaż obsługuje maksymalnie 80 źródłowych klipów w jednym przebiegu.'
        });
        return;
      }
      const validClips = rawClips.filter(
        (c) =>
          c &&
          typeof c.id === 'string' &&
          c.id.length > 0 &&
          (c.type === 'video' || c.type === 'image') &&
          Number.isFinite(c.duration)
      );

      if (validClips.length === 0) {
        res.status(400).json({
          error: 'Wybierz co najmniej jedno wideo lub zdjęcie do automatycznego montażu.'
        });
        return;
      }

      const fallbackAspect =
        body.targetAspectRatio === '9:16' ||
        body.targetAspectRatio === '1:1' ||
        body.targetAspectRatio === '4:3'
          ? body.targetAspectRatio
          : '16:9';

      const contentBlocks: Array<
        | { type: 'text'; text: string }
        | { type: 'image'; mime_type: string; data: string }
      > = [];

      const clipDescriptions = validClips.map((clip, idx) => {
        const frames = Array.isArray(clip.frames) ? clip.frames : [];
        const insight = body.visualInsights?.[clip.id];
        const speech = body.speechSummaryByClipId?.[clip.id];
        const insightNote = insight
          ? ` | ostrość/ekspozycja=${Math.round(insight.score * 100)}%, najlepszy_moment=${insight.bestTimeSec.toFixed(1)}s`
          : '';
        const speechNote =
          speech && speech.count > 0
            ? ` | mowa_aktywna=${speech.count}_frag (${(speech.firstSec ?? 0).toFixed(1)}–${(speech.lastSec ?? clip.duration).toFixed(1)}s)`
            : '';
        return (
          `${idx + 1}. clipId="${clip.id}" | nazwa="${clip.name}" | typ=${clip.type} | ` +
          `długość=${Number(clip.duration).toFixed(2)}s | orientacja=${clip.orientation} ` +
          `(${clip.width}x${clip.height}) | audio=${clip.hasAudio ? 'tak' : 'nie'}` +
          `${clip.isFavorite ? ' | ULUBIONE' : ''} | klatki=${frames.length}${insightNote}${speechNote}`
        );
      });

      const currentTimelineDesc =
        body.currentTimeline?.items && body.currentTimeline.items.length > 0
          ? [
              '',
              `Aktualny stan osi czasu (klipów: ${body.currentTimeline.items.length}, napisów: ${body.currentTimeline.subtitleCount ?? 0}, ` +
                `kolor=${body.currentTimeline.colorPreset || 'none'}, pasy=${body.currentTimeline.letterbox || 'none'}, ` +
                `fps=${body.currentTimeline.targetFps || 30}${body.currentTimeline.watermarkText ? `, znak="${body.currentTimeline.watermarkText}"` : ''}):`,
              ...body.currentTimeline.items.map(
                (it, i) =>
                  `  #${i + 1} clipId="${it.clipId}" (${it.name}) | ${it.timelineStart.toFixed(1)}–${(it.timelineStart + it.duration).toFixed(1)}s | ` +
                  `źródło=${it.sourceStart.toFixed(1)}–${it.sourceEnd.toFixed(1)}s | speed=${it.speed}x | vol=${Math.round(it.volume * 100)}%${it.muted ? ' (wyciszony)' : ''} | ` +
                  `scale=${it.scale}x | rot=${it.rotation}° | fit=${it.fitMode} | in=${it.transitionIn} | out=${it.transitionOut}`
              )
            ]
          : [];

      const orientations = new Set(validClips.map((c) => c.orientation));
      const mixedOrientations = orientations.size > 1;

      const instructions = [
        'Lista dostępnych klipów:',
        ...clipDescriptions,
        ...currentTimelineDesc,
        '',
        `Docelowe proporcje: ${fallbackAspect}`,
        mixedOrientations
          ? 'Uwaga: materiały mają różne orientacje — jeśli pasuje estetycznie, rozważ fitMode="blur" lub "fill".'
          : '',
        `Preferowane tempo: ${body.pacing || 'balanced'}`,
        body.targetDurationSec ? `Docelowa długość filmu: ok. ${Math.round(body.targetDurationSec)} s` : '',
        body.hasMusicTrack
          ? `W projekcie jest podkład muzyczny${body.musicTrackName ? ` ("${body.musicTrackName}")` : ''}${body.musicBpm ? `, tempo ok. ${Math.round(body.musicBpm)} BPM` : ''}${body.musicDurationSec ? `, długość ${Math.round(body.musicDurationSec)}s` : ''}.`
          : '',
        body.hasVoiceover ? 'W projekcie jest nagrana ścieżka lektora.' : '',
        body.muteOriginalAudio ? 'Użytkownik wyraźnie zaznaczył: wycisz oryginalny dźwięk z klipów wideo pod muzykę.' : '',
        body.introText?.trim() ? `WYMAGANY tekst karty początkowej od użytkownika: "${body.introText.trim()}"` : '',
        body.outroText?.trim() ? `WYMAGANY tekst karty końcowej od użytkownika: "${body.outroText.trim()}"` : '',
        body.includeCards === false
          ? 'Nie dodawaj kart początkowych, końcowych ani overlayText na ujęciach.'
          : 'Karty introCard/outroCard oraz napisy na ujęciach (overlayText z overlayPosition: top/center/bottom, overlayStyle, overlayColor) dodawaj wtedy, gdy użytkownik o nie prosi lub wyraźnie buduje to narrację. Zero wymyślonych tematów nieobecnych w poleceniu.',
        body.includeTransitions === false
          ? 'Ustaw transitionIn="cut" i transitionOut="cut" dla wszystkich klipów.'
          : 'Dobierz przemyślane przejścia (pierwszy klip transitionIn="cut"; możesz też ustawić transitionOut na końcu klipu, np. dip_black lub fade na finale).',
        body.includeColor === false
          ? 'Ustaw colorPreset="none" i letterbox="none".'
          : 'Dobierz spójny colorPreset, colorAdjustments (brightness/contrast/saturation/warmth/vignette/glow) oraz letterbox do polecenia użytkownika i analizowanych klatek.',
        body.subtitleStyle ? `Preferowany styl napisów: ${body.subtitleStyle}` : '',
        body.prompt?.trim()
          ? `POLECENIE UŻYTKOWNIKA (PRIORYTETOWE DO WYKONANIA): ${body.prompt.trim()}`
          : 'Brak dodatkowego opisu — ułóż spójny, profesjonalny, uniwersalny montaż na podstawie klatek.',
        body.feedback?.trim() ? `POPRAWKA UŻYTKOWNIKA DO POPRZEDNIEJ WERSJI (ZASTOSUJ DOKŁADNIE): ${body.feedback.trim()}` : ''
      ]
        .filter(Boolean)
        .join('\n');

      contentBlocks.push({ type: 'text', text: instructions });

      // Attach lightweight JPEG keyframes across clips (up to 48 frames so large projects get real visual coverage)
      const perClipLimit = validClips.length <= 8 ? 3 : validClips.length <= 20 ? 2 : 1;
      let attached = 0;
      for (const clip of validClips) {
        const frames = Array.isArray(clip.frames) ? clip.frames.slice(0, perClipLimit) : [];
        for (const frame of frames) {
          if (attached >= 48) break;
          if (
            frame &&
            typeof frame.dataBase64 === 'string' &&
            frame.dataBase64.length > 32 &&
            frame.dataBase64.length < 1_500_000
          ) {
            contentBlocks.push({
              type: 'text',
              text: `Klatka z klipu clipId="${clip.id}" (${frame.label || 'podgląd'}):`
            });
            contentBlocks.push({
              type: 'image',
              mime_type:
                typeof frame.mimeType === 'string' && frame.mimeType.startsWith('image/')
                  ? frame.mimeType
                  : 'image/jpeg',
              data: frame.dataBase64
            });
            attached++;
          }
        }
      }

      const ai = getAiClient();
      const interaction = await runWithRetry(() =>
        ai.interactions.create({
          model: 'gemini-4-hydrogen',
          system_instruction:
            'Jesteś mistrzem montażu i reżyserem w Kapi-Studio. Analizujesz przekazane klatki, metadane klipów oraz ewentualny aktualny stan osi czasu i tworzysz kompletny, wykonywalny plan montażu w JSON.\n' +
            'Zasady bezwzględnego wykonywania poleceń:\n' +
            '1. KRYTYCZNE: Każde konkretne polecenie użytkownika z pola POLECENIE lub POPRAWKA wykonaj co do joty! Jeśli użytkownik prosi o przyspieszenie (speed np. 1.5–4x), slow-motion (0.25–0.75x), przybliżenie (scale 1.1–3.0x), obrót (rotation 90/180/270), wyciszenie lub podgłośnienie ujęcia (muted / volume 0–1.5), napis na konkretnym miejscu (overlayText + overlayPosition top/center/bottom + overlayColor + overlayStyle), pasy kinowe (letterbox 2.39:1 / 1.85:1), znak wodny (watermarkText), 60 FPS (targetFps), zmianę tylko wybranego klipu z aktualnej osi czasu lub konkretny wygląd (np. czarno-biały = saturation: 0 / moody_noir, cieplej = warmth > 0, winieta = vignette > 0) — ustaw dokładnie te pola w JSON.\n' +
            '2. Jeśli przekazano aktualny stan osi czasu i użytkownik prosi o zmodyfikowanie obecnego montażu (np. „przyspiesz drugie ujęcie”, „dodaj przejścia”, „zrób cieplejsze kolory”), zachowaj sensowną strukturę dotychczasowych ujęć i zmień wskazane parametry zamiast niszczyć gotową pracę.\n' +
            '3. Buduj mocny łuk narracyjny przy nowym montażu: najlepsze otwarcie, zróżnicowany rytm (przycinaj martwe początki i końcówki przez sourceStart/sourceEnd), dopasowanie cięć do BPM jeśli jest muzyka, priorytet dla ULUBIONYCH klipów.\n' +
            '4. Dla zdjęć zawsze speed=1 i ustaw kenBurns (zoom_in, zoom_out, pan_left, pan_right). Dla wideo speed może wynosić 0.25–4.0, a kenBurns może dodać subtelny ruch kamery jeśli pasuje. Pierwszy klip zawsze transitionIn="cut".\n' +
            '5. Używaj wyłącznie przekazanych clipId. Pisz summary i reason rzeczowo po polsku, opisując konkretnie wykonane zmiany.',
          input: contentBlocks,
          generation_config: { thinking_level: 'high' },
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: {
              type: 'object',
              properties: {
                summary: { type: 'string', description: 'Rzeczowe polskie podsumowanie planu i wykonanych poleceń.' },
                aspectRatio: { type: 'string', enum: ['16:9', '9:16', '1:1', '4:3'] },
                fitMode: { type: 'string', enum: ['fit', 'fill', 'blur'] },
                letterbox: { type: 'string', enum: ['none', '1.85:1', '2.39:1'] },
                colorPreset: {
                  type: 'string',
                  enum: [
                    'none',
                    'cinematic_warm',
                    'teal_orange',
                    'beauty_glow',
                    'nordic_frost',
                    'vintage_35mm',
                    'moody_noir',
                    'vibrant_pop'
                  ]
                },
                colorAdjustments: {
                  type: 'object',
                  properties: {
                    brightness: { type: 'number' },
                    contrast: { type: 'number' },
                    saturation: { type: 'number' },
                    warmth: { type: 'number' },
                    vignette: { type: 'number' },
                    glow: { type: 'number' }
                  }
                },
                subtitleStyle: {
                  type: 'string',
                  enum: [
                    'standard',
                    'cinematic',
                    'karaoke',
                    'minimal',
                    'tiktok_bounce',
                    'reel_glow',
                    'youtube_block'
                  ]
                },
                targetFps: { type: 'number', enum: [24, 30, 60] },
                watermarkText: { type: 'string' },
                audioDucking: { type: 'boolean' },
                muteOriginalAudio: { type: 'boolean' },
                introCard: {
                  type: 'object',
                  properties: {
                    enabled: { type: 'boolean' },
                    text: { type: 'string' },
                    subtitle: { type: 'string' },
                    duration: { type: 'number' },
                    animation: {
                      type: 'string',
                      enum: ['none', 'fade_in', 'slide_up', 'typewriter', 'pop_scale', 'zoom_fade']
                    }
                  },
                  required: ['enabled', 'text', 'duration', 'animation']
                },
                outroCard: {
                  type: 'object',
                  properties: {
                    enabled: { type: 'boolean' },
                    text: { type: 'string' },
                    subtitle: { type: 'string' },
                    duration: { type: 'number' },
                    animation: {
                      type: 'string',
                      enum: ['none', 'fade_in', 'slide_up', 'typewriter', 'pop_scale', 'zoom_fade']
                    }
                  },
                  required: ['enabled', 'text', 'duration', 'animation']
                },
                clips: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      clipId: { type: 'string' },
                      sourceStart: { type: 'number' },
                      sourceEnd: { type: 'number' },
                      speed: { type: 'number' },
                      volume: { type: 'number' },
                      scale: { type: 'number' },
                      rotation: { type: 'number', enum: [0, 90, 180, 270] },
                      fitMode: { type: 'string', enum: ['fit', 'fill', 'blur'] },
                      transitionIn: {
                        type: 'string',
                        enum: ['cut', 'fade', 'dissolve', 'dip_black', 'dip_white', 'light_leak']
                      },
                      transitionOut: {
                        type: 'string',
                        enum: ['cut', 'fade', 'dissolve', 'dip_black', 'dip_white', 'light_leak']
                      },
                      transitionDuration: { type: 'number' },
                      kenBurns: {
                        type: 'string',
                        enum: ['none', 'zoom_in', 'zoom_out', 'pan_left', 'pan_right']
                      },
                      muted: { type: 'boolean' },
                      colorAdjustments: {
                        type: 'object',
                        properties: {
                          brightness: { type: 'number' },
                          contrast: { type: 'number' },
                          saturation: { type: 'number' },
                          warmth: { type: 'number' },
                          vignette: { type: 'number' },
                          glow: { type: 'number' }
                        }
                      },
                      overlayText: { type: 'string' },
                      overlayPosition: { type: 'string', enum: ['top', 'center', 'bottom'] },
                      overlayStyle: {
                        type: 'string',
                        enum: [
                          'standard',
                          'cinematic',
                          'karaoke',
                          'minimal',
                          'tiktok_bounce',
                          'reel_glow',
                          'youtube_block'
                        ]
                      },
                      overlayColor: { type: 'string' },
                      reason: { type: 'string' }
                    },
                    required: ['clipId', 'sourceStart', 'sourceEnd', 'speed', 'transitionIn', 'transitionDuration', 'kenBurns']
                  }
                }
              },
              required: [
                'summary',
                'aspectRatio',
                'fitMode',
                'letterbox',
                'colorPreset',
                'subtitleStyle',
                'introCard',
                'outroCard',
                'clips'
              ]
            }
          },
          store: false
        })
      );

      const rawText = interaction.output_text?.trim() || '';
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        const match = rawText.match(/\{[\s\S]*\}/);
        if (match) parsed = JSON.parse(match[0]);
      }

      if (!parsed || typeof parsed !== 'object') {
        res.status(502).json({
          error: 'Model AI zwrócił nieprawidłową odpowiedź montażu. Spróbuj ponownie.'
        });
        return;
      }

      const plan = sanitizeSmartMontagePlan(parsed, validClips, fallbackAspect, {
        targetDurationSec: body.targetDurationSec,
        forcedIntroText: body.introText,
        forcedOutroText: body.outroText,
        includeCards: body.includeCards,
        includeTransitions: body.includeTransitions,
        includeColor: body.includeColor,
        musicBpm: body.musicBpm,
        includeSfxAccents: body.includeSfxAccents,
        cardTemplateId: body.cardTemplateId,
        seed: body.seed
      });
      res.json({ plan });
    } catch (err: unknown) {
      const status = getErrorStatus(err) || 500;
      const message = getErrorMessage(
        err,
        'Nie udało się wygenerować planu montażu AI. Spróbuj ponownie.'
      );
      if (status === 403 || status === 400) {
        res.status(status).json({
          error:
            'Klucz Gemini API jest nieprawidłowy lub nieaktywny. Sprawdź konfigurację w Settings > Secrets.'
        });
        return;
      }
      if (status === 429) {
        res.status(429).json({
          error: 'Przekroczono limit zapytań Gemini API. Odczekaj chwilę i spróbuj ponownie.'
        });
        return;
      }
      res.status(status >= 400 && status < 600 ? status : 500).json({ error: message });
    }
  });

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Kapi-Studio server listening on http://0.0.0.0:${PORT}`);
  });
}

createServer().catch((err) => {
  console.error('Failed to start Kapi-Studio server:', err);
  process.exit(1);
});
