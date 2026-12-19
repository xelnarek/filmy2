import type { ColorAdjustments, ColorGradePreset, LutMetadata } from '../types/project.ts';

export interface StudioColorPresetDef {
  id: string;
  legacyPreset: ColorGradePreset;
  name: string;
  description: string;
  swatch: string;
  adjustments: Required<ColorAdjustments>;
}

export const NEUTRAL_COLOR_ADJUSTMENTS: Required<ColorAdjustments> = {
  brightness: 100,
  contrast: 100,
  saturation: 100,
  warmth: 0,
  vignette: 0,
  glow: 0,
  exposure: 0,
  highlights: 0,
  shadows: 0,
  tint: 0,
  grain: 0,
  strength: 100
};

/**
 * Curated Etap 4A color grading presets (used identically by WebGL preview and export).
 */
export const STUDIO_COLOR_PRESETS: StudioColorPresetDef[] = [
  {
    id: 'natural',
    legacyPreset: 'none',
    name: 'Naturalny',
    description: 'Neutralny, wierny kolor wyjściowy bez stylizacji',
    swatch: 'from-[#3B4252] via-[#5E677A] to-[#9AA5B8]',
    adjustments: { ...NEUTRAL_COLOR_ADJUSTMENTS }
  },
  {
    id: 'warm_wedding',
    legacyPreset: 'cinematic_warm',
    name: 'Ciepły Ślubny',
    description: 'Miękkie złote tony, otwarte cienie i delikatna cera',
    swatch: 'from-[#4A3222] via-[#C28452] to-[#F6DFC4]',
    adjustments: {
      brightness: 104,
      contrast: 104,
      saturation: 106,
      warmth: 20,
      vignette: 14,
      glow: 18,
      exposure: 12,
      highlights: -18,
      shadows: 26,
      tint: 6,
      grain: 8,
      strength: 100
    }
  },
  {
    id: 'teal_orange',
    legacyPreset: 'teal_orange',
    name: 'Filmowy Teal-Orange',
    description: 'Kinowa separacja chłodnych cieni i ciepłych świateł',
    swatch: 'from-[#0F3D4C] via-[#2B7A78] to-[#E68A3E]',
    adjustments: {
      brightness: 100,
      contrast: 116,
      saturation: 118,
      warmth: -8,
      vignette: 26,
      glow: 10,
      exposure: 0,
      highlights: 16,
      shadows: -14,
      tint: -6,
      grain: 12,
      strength: 100
    }
  },
  {
    id: 'classic_bw',
    legacyPreset: 'moody_noir',
    name: 'Klasyczny B&W',
    description: 'Szlachetna czerń i biel z głębokim kontrastem i ziarnem',
    swatch: 'from-[#0C0D10] via-[#4A4E57] to-[#E2E6EC]',
    adjustments: {
      brightness: 100,
      contrast: 128,
      saturation: 0,
      warmth: 0,
      vignette: 32,
      glow: 0,
      exposure: 2,
      highlights: 10,
      shadows: -16,
      tint: 0,
      grain: 24,
      strength: 100
    }
  },
  {
    id: 'punchy_contrast',
    legacyPreset: 'vibrant_pop',
    name: 'Kontrastowy',
    description: 'Dynamiczna klarowność i soczyste barwy pod Reels / Shorts',
    swatch: 'from-[#1E2B4A] via-[#C44569] to-[#F5B041]',
    adjustments: {
      brightness: 102,
      contrast: 124,
      saturation: 128,
      warmth: 4,
      vignette: 18,
      glow: 8,
      exposure: 6,
      highlights: -8,
      shadows: -18,
      tint: 2,
      grain: 4,
      strength: 100
    }
  },
  {
    id: 'cool_night',
    legacyPreset: 'nordic_frost',
    name: 'Nocny Chłodny',
    description: 'Chłodny błękit nocy z kontrolowanymi światłami i czystymi cieniami',
    swatch: 'from-[#0F1B2B] via-[#3B6285] to-[#9FC3DF]',
    adjustments: {
      brightness: 98,
      contrast: 112,
      saturation: 88,
      warmth: -26,
      vignette: 28,
      glow: 6,
      exposure: -10,
      highlights: -22,
      shadows: 12,
      tint: -10,
      grain: 16,
      strength: 100
    }
  }
];

function clampNum(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

/**
 * Safely validates and clamps all basic & WebGL color grading adjustments.
 */
export function clampColorAdjustments(
  input: Partial<ColorAdjustments> | undefined
): Required<ColorAdjustments> {
  const src = input || {};
  return {
    brightness: Math.round(clampNum(src.brightness, 50, 150, NEUTRAL_COLOR_ADJUSTMENTS.brightness)),
    contrast: Math.round(clampNum(src.contrast, 50, 160, NEUTRAL_COLOR_ADJUSTMENTS.contrast)),
    saturation: Math.round(clampNum(src.saturation, 0, 200, NEUTRAL_COLOR_ADJUSTMENTS.saturation)),
    warmth: Math.round(clampNum(src.warmth, -50, 50, NEUTRAL_COLOR_ADJUSTMENTS.warmth)),
    vignette: Math.round(clampNum(src.vignette, 0, 100, NEUTRAL_COLOR_ADJUSTMENTS.vignette)),
    glow: Math.round(clampNum(src.glow, 0, 100, NEUTRAL_COLOR_ADJUSTMENTS.glow)),
    exposure: Math.round(clampNum(src.exposure, -100, 100, NEUTRAL_COLOR_ADJUSTMENTS.exposure)),
    highlights: Math.round(clampNum(src.highlights, -100, 100, NEUTRAL_COLOR_ADJUSTMENTS.highlights)),
    shadows: Math.round(clampNum(src.shadows, -100, 100, NEUTRAL_COLOR_ADJUSTMENTS.shadows)),
    tint: Math.round(clampNum(src.tint, -50, 50, NEUTRAL_COLOR_ADJUSTMENTS.tint)),
    grain: Math.round(clampNum(src.grain, 0, 100, NEUTRAL_COLOR_ADJUSTMENTS.grain)),
    strength: Math.round(clampNum(src.strength, 0, 100, NEUTRAL_COLOR_ADJUSTMENTS.strength))
  };
}

/**
 * Combines global color grade with optional per-clip overrides and scales deltas
 * toward neutral using `strength` (0..100%).
 */
export function resolveEffectiveColorGrade(
  globalGrade: ColorAdjustments | undefined,
  itemOverride?: Partial<ColorAdjustments>
): Required<ColorAdjustments> {
  const g = clampColorAdjustments(globalGrade);
  const merged = clampColorAdjustments({
    ...g,
    ...(itemOverride || {})
  });
  const mix = merged.strength / 100;
  const lerp = (neutral: number, target: number) => neutral + (target - neutral) * mix;

  return {
    brightness: lerp(100, merged.brightness),
    contrast: lerp(100, merged.contrast),
    saturation: lerp(100, merged.saturation),
    warmth: lerp(0, merged.warmth),
    vignette: lerp(0, merged.vignette),
    glow: lerp(0, merged.glow),
    exposure: lerp(0, merged.exposure),
    highlights: lerp(0, merged.highlights),
    shadows: lerp(0, merged.shadows),
    tint: lerp(0, merged.tint),
    grain: lerp(0, merged.grain),
    strength: merged.strength
  };
}

/**
 * Checks whether any grading adjustment or LUT is visually active (non-neutral).
 */
export function hasActiveColorGrading(
  grade: ColorAdjustments | undefined,
  lut?: Pick<LutMetadata, 'strength'> | null
): boolean {
  if (lut && lut.strength > 0) return true;
  if (!grade) return false;
  const eff = resolveEffectiveColorGrade(grade);
  return (
    Math.abs(eff.brightness - 100) > 0.25 ||
    Math.abs(eff.contrast - 100) > 0.25 ||
    Math.abs(eff.saturation - 100) > 0.25 ||
    Math.abs(eff.warmth) > 0.25 ||
    eff.vignette > 0.25 ||
    eff.glow > 0.25 ||
    Math.abs(eff.exposure) > 0.25 ||
    Math.abs(eff.highlights) > 0.25 ||
    Math.abs(eff.shadows) > 0.25 ||
    Math.abs(eff.tint) > 0.25 ||
    eff.grain > 0.25
  );
}

/**
 * Returns true if the grading uses WebGL-only parameters (exposure/highlights/shadows/tint/grain)
 * or an active 3D LUT.
 */
export function requiresWebglColorPipeline(
  grade: ColorAdjustments | undefined,
  lut?: Pick<LutMetadata, 'strength'> | null
): boolean {
  if (lut && lut.strength > 0) return true;
  if (!grade) return false;
  const eff = resolveEffectiveColorGrade(grade);
  return (
    Math.abs(eff.exposure) > 0.25 ||
    Math.abs(eff.highlights) > 0.25 ||
    Math.abs(eff.shadows) > 0.25 ||
    Math.abs(eff.tint) > 0.25 ||
    eff.grain > 0.25 ||
    Math.abs(eff.warmth) > 0.25 ||
    Math.abs(eff.contrast - 100) > 0.25 ||
    Math.abs(eff.saturation - 100) > 0.25 ||
    Math.abs(eff.brightness - 100) > 0.25 ||
    eff.vignette > 0.25
  );
}

export function sanitizeLutMetadataForCloud(
  lut: LutMetadata | undefined | null
): LutMetadata | undefined {
  if (!lut || typeof lut !== 'object') return undefined;
  const id = typeof lut.id === 'string' ? lut.id.trim().slice(0, 120) : '';
  const name = typeof lut.name === 'string' ? lut.name.trim().slice(0, 120) : '';
  const hash = typeof lut.hash === 'string' ? lut.hash.trim().slice(0, 64) : '';
  const size = Math.round(clampNum(lut.size, 2, 64, 33));
  const strength = Math.round(clampNum(lut.strength, 0, 100, 100));
  if (!id || !hash) return undefined;
  return {
    id,
    name: name || 'Własny LUT',
    hash,
    size,
    strength
  };
}
