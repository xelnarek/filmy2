/**
 * Resilient parser for Adobe/Resolve `.cube` 3D LUT files.
 * Pure TypeScript module (Node-testable, zero DOM dependencies).
 */

export const MAX_LUT_FILE_BYTES = 8 * 1024 * 1024; // 8 MB safety limit
export const MIN_LUT_3D_SIZE = 2;
export const MAX_LUT_3D_SIZE = 64;

export interface ParsedCubeLut {
  title: string;
  size: number;
  domainMin: [number, number, number];
  domainMax: [number, number, number];
  /** RGB float32 values ordered R-fastest, then G, then B (length = size^3 * 3). */
  data: Float32Array;
  /** RGBA Uint8 values ready for WebGL2 texImage3D / WebGL1 2D strip upload (length = size^3 * 4). */
  rgbaData: Uint8Array;
  /** Fast deterministic FNV-1a hex hash of the raw `.cube` payload. */
  hash: string;
}

export class LutParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LutParseError';
  }
}

/** Deterministic fast FNV-1a 32-bit hex hash (zero crypto dependency, safe in Node & Worker). */
export function computeLutContentHash(rawText: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < rawText.length; i++) {
    hash ^= rawText.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function packLutRgba8(rgbData: Float32Array, entryCount: number): Uint8Array {
  const rgba = new Uint8Array(entryCount * 4);
  for (let i = 0; i < entryCount; i++) {
    const r = rgbData[i * 3];
    const g = rgbData[i * 3 + 1];
    const b = rgbData[i * 3 + 2];
    rgba[i * 4] = Math.max(0, Math.min(255, Math.round(r * 255)));
    rgba[i * 4 + 1] = Math.max(0, Math.min(255, Math.round(g * 255)));
    rgba[i * 4 + 2] = Math.max(0, Math.min(255, Math.round(b * 255)));
    rgba[i * 4 + 3] = 255;
  }
  return rgba;
}

function parseTriplet(tokens: string[], lineNo: number, label: string): [number, number, number] {
  if (tokens.length !== 3) {
    throw new LutParseError(`Nieprawidłowy format ${label} w linii ${lineNo} (oczekiwano 3 liczb).`);
  }
  const a = Number(tokens[0]);
  const b = Number(tokens[1]);
  const c = Number(tokens[2]);
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c)) {
    throw new LutParseError(`Nienumeryczna wartość ${label} w linii ${lineNo}.`);
  }
  return [a, b, c];
}

/**
 * Parses a `.cube` 3D LUT string with strict validation and Polish error messages.
 */
export function parseCubeLut(rawText: string, options?: { fallbackTitle?: string; byteLength?: number }): ParsedCubeLut {
  if (typeof rawText !== 'string') {
    throw new LutParseError('Nie udało się odczytać zawartości pliku LUT.');
  }
  const estimatedBytes = options?.byteLength ?? rawText.length;
  if (estimatedBytes > MAX_LUT_FILE_BYTES) {
    const maxMb = Math.round(MAX_LUT_FILE_BYTES / (1024 * 1024));
    throw new LutParseError(`Plik LUT jest za duży (maks. ${maxMb} MB).`);
  }
  if (!rawText.trim()) {
    throw new LutParseError('Plik LUT (.cube) jest pusty.');
  }

  let title = options?.fallbackTitle?.replace(/\.cube$/i, '').trim() || 'Własny LUT';
  let size: number | null = null;
  let domainMin: [number, number, number] = [0, 0, 0];
  let domainMax: [number, number, number] = [1, 1, 1];
  const entries: number[] = [];

  const lines = rawText.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    // Strip inline comments starting with '#'
    const hashIdx = lines[i].indexOf('#');
    const cleaned = (hashIdx >= 0 ? lines[i].slice(0, hashIdx) : lines[i]).trim();
    if (!cleaned) continue;

    const parts = cleaned.split(/\s+/);
    const keyword = parts[0].toUpperCase();

    if (keyword === 'TITLE') {
      const rawTitle = cleaned.slice(parts[0].length).trim();
      const unquoted = rawTitle.replace(/^"(.*)"$/, '$1').trim();
      if (unquoted) title = unquoted.slice(0, 120);
      continue;
    }

    if (keyword === 'LUT_1D_SIZE') {
      throw new LutParseError(
        'Pliki 1D LUT (LUT_1D_SIZE) nie są obsługiwane — zaimportuj plik 3D LUT (.cube).'
      );
    }

    if (keyword === 'LUT_3D_SIZE') {
      if (parts.length < 2) {
        throw new LutParseError(`Brak wartości rozmiaru LUT_3D_SIZE w linii ${lineNo}.`);
      }
      const parsedSize = Number(parts[1]);
      if (
        !Number.isInteger(parsedSize) ||
        parsedSize < MIN_LUT_3D_SIZE ||
        parsedSize > MAX_LUT_3D_SIZE
      ) {
        throw new LutParseError(
          `Nieobsługiwany rozmiar LUT_3D_SIZE (${parts[1]}). Dozwolony zakres: ${MIN_LUT_3D_SIZE}–${MAX_LUT_3D_SIZE}.`
        );
      }
      size = parsedSize;
      continue;
    }

    if (keyword === 'DOMAIN_MIN') {
      domainMin = parseTriplet(parts.slice(1), lineNo, 'DOMAIN_MIN');
      continue;
    }

    if (keyword === 'DOMAIN_MAX') {
      domainMax = parseTriplet(parts.slice(1), lineNo, 'DOMAIN_MAX');
      continue;
    }

    if (keyword === 'LUT_3D_INPUT_RANGE' || keyword === 'LUT_1D_INPUT_RANGE') {
      // Optional Resolve metadata header — ignore cleanly for 3D LUTs
      continue;
    }

    // Numeric RGB triplet row
    if (parts.length === 3) {
      const r = Number(parts[0]);
      const g = Number(parts[1]);
      const b = Number(parts[2]);
      if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
        throw new LutParseError(`Nieprawidłowe wartości RGB w linii ${lineNo}.`);
      }
      entries.push(r, g, b);
      continue;
    }

    throw new LutParseError(`Nierozpoznana składnia w linii ${lineNo}: „${cleaned.slice(0, 48)}”.`);
  }

  if (size === null) {
    throw new LutParseError('Brak nagłówka LUT_3D_SIZE w pliku .cube.');
  }

  for (let ch = 0; ch < 3; ch++) {
    if (domainMax[ch] <= domainMin[ch]) {
      throw new LutParseError('Nieprawidłowy zakres DOMAIN_MIN / DOMAIN_MAX (MAX musi być większe niż MIN).');
    }
  }

  const expectedEntries = size * size * size;
  const actualEntries = entries.length / 3;
  if (actualEntries !== expectedEntries) {
    throw new LutParseError(
      `Nieprawidłowa liczba próbek w pliku LUT: znaleziono ${actualEntries}, oczekiwano ${expectedEntries} (${size}³).`
    );
  }

  const data = new Float32Array(entries);
  const rgbaData = packLutRgba8(data, expectedEntries);

  return {
    title,
    size,
    domainMin,
    domainMax,
    data,
    rgbaData,
    hash: computeLutContentHash(rawText)
  };
}

/**
 * Generates an identity 3D LUT (useful for tests and safe fallback verification).
 */
export function buildIdentityCubeLut(size = 17): ParsedCubeLut {
  const safeSize = Math.max(MIN_LUT_3D_SIZE, Math.min(MAX_LUT_3D_SIZE, Math.round(size)));
  const total = safeSize * safeSize * safeSize;
  const data = new Float32Array(total * 3);
  const denom = Math.max(1, safeSize - 1);
  let ptr = 0;
  for (let b = 0; b < safeSize; b++) {
    for (let g = 0; g < safeSize; g++) {
      for (let r = 0; r < safeSize; r++) {
        data[ptr++] = r / denom;
        data[ptr++] = g / denom;
        data[ptr++] = b / denom;
      }
    }
  }
  return {
    title: 'Neutralny Identity LUT',
    size: safeSize,
    domainMin: [0, 0, 0],
    domainMax: [1, 1, 1],
    data,
    rgbaData: packLutRgba8(data, total),
    hash: `identity_${safeSize}`
  };
}

/**
 * CPU reference trilinear LUT lookup matching the WebGL shader sampling order.
 */
export function sampleCubeLutRgb(
  lut: ParsedCubeLut,
  inR: number,
  inG: number,
  inB: number
): [number, number, number] {
  const n = lut.size;
  const norm = (val: number, ch: number) =>
    Math.max(0, Math.min(1, (val - lut.domainMin[ch]) / (lut.domainMax[ch] - lut.domainMin[ch])));

  const rf = norm(inR, 0) * (n - 1);
  const gf = norm(inG, 1) * (n - 1);
  const bf = norm(inB, 2) * (n - 1);

  const r0 = Math.floor(rf);
  const g0 = Math.floor(gf);
  const b0 = Math.floor(bf);
  const r1 = Math.min(n - 1, r0 + 1);
  const g1 = Math.min(n - 1, g0 + 1);
  const b1 = Math.min(n - 1, b0 + 1);

  const dr = rf - r0;
  const dg = gf - g0;
  const db = bf - b0;

  const at = (r: number, g: number, b: number, c: number) =>
    lut.data[((b * n + g) * n + r) * 3 + c];

  const out: [number, number, number] = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const c000 = at(r0, g0, b0, c);
    const c100 = at(r1, g0, b0, c);
    const c010 = at(r0, g1, b0, c);
    const c110 = at(r1, g1, b0, c);
    const c001 = at(r0, g0, b1, c);
    const c101 = at(r1, g0, b1, c);
    const c011 = at(r0, g1, b1, c);
    const c111 = at(r1, g1, b1, c);

    const c00 = c000 + (c100 - c000) * dr;
    const c10 = c010 + (c110 - c010) * dr;
    const c01 = c001 + (c101 - c001) * dr;
    const c11 = c011 + (c111 - c011) * dr;
    const c0 = c00 + (c10 - c00) * dg;
    const c1 = c01 + (c11 - c01) * dg;
    out[c] = c0 + (c1 - c0) * db;
  }
  return out;
}
