/**
 * Strict validator for Gemini Cloud Smart Montage responses.
 * Ensures valid JSON, existing clip IDs, safe 0 <= sourceStart < sourceEnd <= duration ranges,
 * non-empty plan, and clear Polish fallback messages when API/backend is unavailable.
 */

import type { AspectRatioMode, MediaClip } from '../types/project.ts';
import {
  getSmartMontagePlannedDuration,
  sanitizeSmartMontagePlan,
  type SanitizeSmartMontageOptions,
  type SmartMontagePlan
} from './smartMontage.ts';

export type GeminiValidationErrorCode =
  | 'invalid_json'
  | 'empty_plan'
  | 'unknown_clips'
  | 'api_error'
  | 'rate_limit'
  | 'no_backend';

export type GeminiPlanValidationResult =
  | {
      ok: true;
      plan: SmartMontagePlan;
      warnings: string[];
      droppedUnknownCount: number;
      clampedTimingCount: number;
    }
  | {
      ok: false;
      code: GeminiValidationErrorCode;
      error: string;
    };

/**
 * Produces a clear Polish error message for Gemini API failures, rate limits,
 * or static deployments where /api/smart-montage backend does not exist.
 */
export function describeGeminiFallbackErrorPl(status?: number, rawError?: string): {
  code: GeminiValidationErrorCode;
  message: string;
} {
  const lower = (rawError || '').toLowerCase();
  if (
    (status === 401 || status === 403) &&
    /zaloguj|sesja|zweryfikowane konto|konto google|firebase/i.test(lower)
  ) {
    return {
      code: 'api_error',
      message: 'Aby używać chmurowego montażu Gemini, zaloguj się w aplikacji przez konto Google i spróbuj ponownie.'
    };
  }
  if (status === 429 || /quota|rate|limit|too many/i.test(lower)) {
    return {
      code: 'rate_limit',
      message: 'Przekroczono limit zapytań Gemini AI. Użyj jednym klikiem Reżysera lokalnego — prompt i ustawienia zostaną zachowane.'
    };
  }
  if (
    status === 404 ||
    status === 405 ||
    /failed to fetch|networkerror|unexpected token <|html|no backend|not found/i.test(lower)
  ) {
    return {
      code: 'no_backend',
      message: 'Brak aktywnego serwera AI (tryb statyczny / offline). Możesz ułożyć montaż lokalnym reżyserem bez utraty promptu.'
    };
  }
  const detail = rawError ? ` (${rawError.slice(0, 90)})` : '';
  return {
    code: 'api_error',
    message: `Chmura Gemini nie zwróciła poprawnego planu${detail}. Możesz od razu użyć Reżysera lokalnego.`
  };
}

/**
 * Validates raw Gemini output (JSON string or parsed object) strictly against project clips
 * and timing invariants before allowing it into StoryboardPreview.
 */
export function validateGeminiSmartMontageResponse(
  rawResponse: unknown,
  availableClips: readonly MediaClip[],
  fallbackAspect: AspectRatioMode,
  options?: SanitizeSmartMontageOptions
): GeminiPlanValidationResult {
  if (!availableClips.length) {
    return {
      ok: false,
      code: 'empty_plan',
      error: 'Brak dostępnych klipów do walidacji planu Gemini.'
    };
  }

  let parsed: unknown = rawResponse;
  if (typeof rawResponse === 'string') {
    const trimmed = rawResponse.trim();
    if (!trimmed) {
      return {
        ok: false,
        code: 'invalid_json',
        error: 'Gemini zwróciło pustą odpowiedź zamiast planu JSON.'
      };
    }
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return {
        ok: false,
        code: 'invalid_json',
        error: 'Odpowiedź Gemini nie jest poprawnym formatem JSON.'
      };
    }
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      code: 'invalid_json',
      error: 'Odpowiedź Gemini ma nieprawidłową strukturę (oczekiwano obiektu JSON).'
    };
  }

  const obj = parsed as { clips?: unknown[] };
  if (!Array.isArray(obj.clips) || obj.clips.length === 0) {
    return {
      ok: false,
      code: 'empty_plan',
      error: 'Gemini zwróciło pusty plan montażu (brak wybranych ujęć).'
    };
  }

  const clipMap = new Map(availableClips.map((c) => [c.id, c]));
  let droppedUnknownCount = 0;
  let clampedTimingCount = 0;
  const warnings: string[] = [];

  for (const rawItem of obj.clips) {
    if (!rawItem || typeof rawItem !== 'object') {
      droppedUnknownCount++;
      continue;
    }
    const item = rawItem as {
      clipId?: unknown;
      sourceStart?: unknown;
      sourceEnd?: unknown;
    };
    const id = typeof item.clipId === 'string' ? item.clipId : '';
    const clip = clipMap.get(id);
    if (!clip) {
      droppedUnknownCount++;
      continue;
    }
    if (clip.type === 'video') {
      const start = Number(item.sourceStart);
      const end = Number(item.sourceEnd);
      const maxDur = Math.max(0.5, clip.duration || 0.5);
      if (
        !Number.isFinite(start) ||
        !Number.isFinite(end) ||
        start < 0 ||
        end > maxDur + 0.001 ||
        end <= start
      ) {
        clampedTimingCount++;
      }
    }
  }

  if (droppedUnknownCount === obj.clips.length) {
    return {
      ok: false,
      code: 'unknown_clips',
      error: 'Gemini wskazało wyłącznie nieistniejące ID klipów spoza biblioteki projektu.'
    };
  }

  if (droppedUnknownCount > 0) {
    warnings.push(`Pominięto ${droppedUnknownCount} nieznane ID klipów zwrócone przez Gemini.`);
  }
  if (clampedTimingCount > 0) {
    warnings.push(`Poprawiono zakres czasowy (in–out) dla ${clampedTimingCount} ujęć spoza długości pliku.`);
  }

  const sanitized = sanitizeSmartMontagePlan(parsed, [...availableClips], fallbackAspect, options);
  if (!sanitized.clips.length) {
    return {
      ok: false,
      code: 'empty_plan',
      error: 'Po walidacji plan Gemini nie zawiera żadnego poprawnego ujęcia.'
    };
  }

  // Tag every Gemini-produced shot for clear Storyboard attribution
  sanitized.clips = sanitized.clips.map((c) => ({
    ...c,
    reasonTag: c.reasonTag || 'Gemini'
  }));

  if (options?.targetDurationSec && options.targetDurationSec > 0) {
    const plannedDur = getSmartMontagePlannedDuration(sanitized);
    const diff = Math.abs(plannedDur - options.targetDurationSec);
    if (diff > Math.max(3, options.targetDurationSec * 0.35)) {
      warnings.push(
        `Czas planu (${plannedDur.toFixed(1)} s) odbiega od celu (${options.targetDurationSec} s) — dostosujesz go w Storyboardzie.`
      );
    }
  }

  return {
    ok: true,
    plan: sanitized,
    warnings,
    droppedUnknownCount,
    clampedTimingCount
  };
}
