import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  LutParseError,
  MAX_LUT_FILE_BYTES,
  buildIdentityCubeLut,
  computeLutContentHash,
  parseCubeLut,
  sampleCubeLutRgb
} from './lutParser.ts';
import {
  NEUTRAL_COLOR_ADJUSTMENTS,
  STUDIO_COLOR_PRESETS,
  clampColorAdjustments,
  hasActiveColorGrading,
  requiresWebglColorPipeline,
  resolveEffectiveColorGrade,
  sanitizeLutMetadataForCloud
} from './colorPresets.ts';

function makeIdentityCubeText(
  size: number,
  options?: {
    title?: string;
    domainMin?: [number, number, number];
    domainMax?: [number, number, number];
    withComments?: boolean;
  }
): string {
  const lines: string[] = [];
  if (options?.withComments) {
    lines.push('# Generated test LUT');
    lines.push('');
  }
  if (options?.title) {
    lines.push(`TITLE "${options.title}"`);
  }
  lines.push(`LUT_3D_SIZE ${size}`);
  if (options?.domainMin) {
    lines.push(`DOMAIN_MIN ${options.domainMin.join(' ')}`);
  }
  if (options?.domainMax) {
    lines.push(`DOMAIN_MAX ${options.domainMax.join(' ')}`);
  }
  const denom = Math.max(1, size - 1);
  for (let b = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++) {
        const suffix = options?.withComments && r === 0 && g === 0 && b === 0 ? ' # black' : '';
        lines.push(`${(r / denom).toFixed(4)} ${(g / denom).toFixed(4)} ${(b / denom).toFixed(4)}${suffix}`);
      }
    }
  }
  return lines.join('\n');
}

describe('lutParser (.cube 3D LUT)', () => {
  it('parses a valid 3D .cube LUT with TITLE, comments, blanks, and DOMAIN_MIN/MAX', () => {
    const raw = makeIdentityCubeText(2, {
      title: 'Ciepły Kino',
      domainMin: [0.05, 0.05, 0.05],
      domainMax: [0.95, 0.95, 0.95],
      withComments: true
    });
    const parsed = parseCubeLut(raw);
    assert.equal(parsed.title, 'Ciepły Kino');
    assert.equal(parsed.size, 2);
    assert.deepEqual(parsed.domainMin, [0.05, 0.05, 0.05]);
    assert.deepEqual(parsed.domainMax, [0.95, 0.95, 0.95]);
    assert.equal(parsed.data.length, 2 * 2 * 2 * 3);
    assert.equal(parsed.rgbaData.length, 2 * 2 * 2 * 4);
    assert.equal(parsed.hash, computeLutContentHash(raw));
    assert.equal(parsed.rgbaData[3], 255);
  });

  it('produces deterministic identity sampling via sampleCubeLutRgb', () => {
    const identity = buildIdentityCubeLut(5);
    const [r, g, b] = sampleCubeLutRgb(identity, 0.25, 0.5, 0.75);
    assert.ok(Math.abs(r - 0.25) < 1e-4);
    assert.ok(Math.abs(g - 0.5) < 1e-4);
    assert.ok(Math.abs(b - 0.75) < 1e-4);

    // Out-of-range inputs are safely clamped
    const clamped = sampleCubeLutRgb(identity, -0.5, 1.4, 0.5);
    assert.equal(clamped[0], 0);
    assert.equal(clamped[1], 1);
    assert.ok(Math.abs(clamped[2] - 0.5) < 1e-4);
  });

  it('rejects unsupported LUT_1D_SIZE with a Polish error message', () => {
    const raw = 'LUT_1D_SIZE 16\n0 0 0\n';
    assert.throws(
      () => parseCubeLut(raw),
      (err: unknown) => err instanceof LutParseError && /1D/i.test(err.message)
    );
  });

  it('rejects files exceeding MAX_LUT_FILE_BYTES (8 MB)', () => {
    assert.throws(
      () =>
        parseCubeLut('LUT_3D_SIZE 2', {
          byteLength: MAX_LUT_FILE_BYTES + 1
        }),
      (err: unknown) => err instanceof LutParseError && /za duży/i.test(err.message)
    );
  });

  it('rejects empty or missing LUT_3D_SIZE payloads', () => {
    assert.throws(() => parseCubeLut('   \n# only comment\n'), LutParseError);
    assert.throws(() => parseCubeLut('TITLE "Brak rozmiaru"\n0 0 0\n'), LutParseError);
  });

  it('rejects out-of-range LUT_3D_SIZE (1 or 65)', () => {
    assert.throws(() => parseCubeLut('LUT_3D_SIZE 1\n0 0 0\n'), LutParseError);
    assert.throws(() => parseCubeLut('LUT_3D_SIZE 65\n'), LutParseError);
  });

  it('rejects wrong entry count (not equal to N^3)', () => {
    const raw = 'LUT_3D_SIZE 2\n0 0 0\n1 1 1\n';
    assert.throws(
      () => parseCubeLut(raw),
      (err: unknown) => err instanceof LutParseError && /8/.test(err.message) && /2/.test(err.message)
    );
  });

  it('rejects malformed numeric rows and invalid DOMAIN_MAX <= DOMAIN_MIN', () => {
    const badRow = 'LUT_3D_SIZE 2\n0 0 abc\n';
    assert.throws(() => parseCubeLut(badRow), LutParseError);

    const badDomain = [
      'LUT_3D_SIZE 2',
      'DOMAIN_MIN 0.8 0 0',
      'DOMAIN_MAX 0.2 1 1',
      ...Array.from({ length: 8 }, () => '0 0 0')
    ].join('\n');
    assert.throws(() => parseCubeLut(badDomain), LutParseError);
  });

  it('produces identical deterministic FNV-1a hashes', () => {
    const raw = makeIdentityCubeText(2, { title: 'HashTest' });
    assert.equal(computeLutContentHash(raw), computeLutContentHash(raw));
    assert.notEqual(computeLutContentHash(raw), computeLutContentHash(`${raw}\n# diff`));
  });
});

describe('colorPresets & LutMetadata sanitization', () => {
  it('defines all 6 curated Etap 4A color presets', () => {
    assert.equal(STUDIO_COLOR_PRESETS.length, 6);
    const names = STUDIO_COLOR_PRESETS.map((p) => p.name);
    for (const required of [
      'Naturalny',
      'Ciepły Ślubny',
      'Filmowy Teal-Orange',
      'Klasyczny B&W',
      'Kontrastowy',
      'Nocny Chłodny'
    ]) {
      assert.ok(names.includes(required), `Brakuje presetu: ${required}`);
    }
  });

  it('clamps out-of-range and NaN adjustment values safely', () => {
    const clamped = clampColorAdjustments({
      brightness: 999,
      contrast: -20,
      saturation: Number.NaN,
      warmth: 200,
      vignette: -5,
      exposure: 500,
      highlights: -500,
      shadows: 250,
      tint: -99,
      grain: 150,
      strength: 120
    });
    assert.equal(clamped.brightness, 150);
    assert.equal(clamped.contrast, 50);
    assert.equal(clamped.saturation, NEUTRAL_COLOR_ADJUSTMENTS.saturation);
    assert.equal(clamped.warmth, 50);
    assert.equal(clamped.vignette, 0);
    assert.equal(clamped.exposure, 100);
    assert.equal(clamped.highlights, -100);
    assert.equal(clamped.shadows, 100);
    assert.equal(clamped.tint, -50);
    assert.equal(clamped.grain, 100);
    assert.equal(clamped.strength, 100);
  });

  it('scales effective color grading deltas smoothly by strength (0% -> neutral, 50% -> midpoint)', () => {
    const grade = {
      ...NEUTRAL_COLOR_ADJUSTMENTS,
      contrast: 120,
      exposure: 40,
      warmth: 20,
      grain: 30,
      strength: 0
    };
    const zero = resolveEffectiveColorGrade(grade);
    assert.equal(zero.contrast, 100);
    assert.equal(zero.exposure, 0);
    assert.equal(zero.warmth, 0);
    assert.equal(zero.grain, 0);

    const half = resolveEffectiveColorGrade({ ...grade, strength: 50 });
    assert.equal(half.contrast, 110);
    assert.equal(half.exposure, 20);
    assert.equal(half.warmth, 10);
    assert.equal(half.grain, 15);
  });

  it('detects active color grading and WebGL pipeline requirements accurately', () => {
    assert.equal(hasActiveColorGrading(NEUTRAL_COLOR_ADJUSTMENTS, null), false);
    assert.equal(requiresWebglColorPipeline(NEUTRAL_COLOR_ADJUSTMENTS, null), false);
    assert.equal(requiresWebglColorPipeline(NEUTRAL_COLOR_ADJUSTMENTS, { strength: 0 }), false);
    assert.equal(requiresWebglColorPipeline(NEUTRAL_COLOR_ADJUSTMENTS, { strength: 45 }), true);
    assert.equal(
      requiresWebglColorPipeline({ ...NEUTRAL_COLOR_ADJUSTMENTS, exposure: 10 }, null),
      true
    );
    assert.equal(
      hasActiveColorGrading({ ...NEUTRAL_COLOR_ADJUSTMENTS, exposure: 10, strength: 0 }, null),
      false
    );
  });

  it('strips unexpected raw payload fields when sanitizing LutMetadata for Firestore', () => {
    const raw = {
      id: 'lut_123',
      name: '  Moj LUT.cube  ',
      hash: 'deadbeef',
      size: 99,
      strength: 140,
      rawCubeText: 'HUGE_TEXT_MUST_NOT_SYNC'
    } as unknown as Parameters<typeof sanitizeLutMetadataForCloud>[0];

    const sanitized = sanitizeLutMetadataForCloud(raw);
    assert.deepEqual(sanitized, {
      id: 'lut_123',
      name: 'Moj LUT.cube',
      hash: 'deadbeef',
      size: 64,
      strength: 100
    });
    assert.equal('rawCubeText' in (sanitized || {}), false);

    assert.equal(sanitizeLutMetadataForCloud({ id: '', name: 'x', hash: 'abc', size: 17, strength: 50 }), undefined);
  });
});
