import type { BlendMode, ChromaKeyConfig, MaskConfig, MaskShape } from '../types/project.ts';
import type { Canvas2DContextLike } from './overlayRenderer.ts';

export const DEFAULT_MASK_CONFIG: MaskConfig = {
  shape: 'none',
  x: 0.5,
  y: 0.5,
  scaleX: 0.68,
  scaleY: 0.68,
  rotation: 0,
  cornerRadius: 18,
  feather: 12,
  invert: false
};

export const DEFAULT_CHROMA_KEY_CONFIG: ChromaKeyConfig = {
  enabled: false,
  colorHex: '#00d95f',
  similarity: 34,
  smoothness: 18,
  spill: 45
};

export const MASK_SHAPE_OPTIONS: Array<{
  id: MaskShape;
  label: string;
}> = [
  { id: 'none', label: 'Brak' },
  { id: 'linear', label: 'Linia' },
  { id: 'mirror', label: 'Lustro' },
  { id: 'circle', label: 'Koło' },
  { id: 'rect', label: 'Prostokąt' },
  { id: 'strip', label: 'Pasek' },
  { id: 'star', label: 'Gwiazda' }
];

export const BLEND_MODE_OPTIONS: Array<{
  id: BlendMode;
  label: string;
}> = [
  { id: 'normal', label: 'Normalny' },
  { id: 'multiply', label: 'Mnożenie' },
  { id: 'screen', label: 'Ekran' },
  { id: 'overlay', label: 'Nakładka' },
  { id: 'soft-light', label: 'Miękkie światło' },
  { id: 'lighten', label: 'Rozjaśnianie' },
  { id: 'darken', label: 'Przyciemnianie' },
  { id: 'difference', label: 'Różnica' },
  { id: 'add', label: 'Dodawanie' }
];

export const CHROMA_PRESET_COLORS: Array<{ hex: string; label: string }> = [
  { hex: '#00d95f', label: 'Zielony' },
  { hex: '#00b140', label: 'Studio G' },
  { hex: '#0066ff', label: 'Niebieski' },
  { hex: '#0a0c0e', label: 'Czarny' }
];

export function hexToRgb01(hex: string): [number, number, number] {
  const cleaned = (hex || '#00d95f').trim().replace(/^#/, '');
  const full =
    cleaned.length === 3
      ? cleaned
          .split('')
          .map((ch) => ch + ch)
          .join('')
      : cleaned.padEnd(6, '0').slice(0, 6);
  const intVal = parseInt(full, 16);
  if (Number.isNaN(intVal)) return [0, 0.85, 0.37];
  return [((intVal >> 16) & 255) / 255, ((intVal >> 8) & 255) / 255, (intVal & 255) / 255];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (n: number) =>
    Math.max(0, Math.min(255, Math.round(n)))
      .toString(16)
      .padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function maskShapeToShaderId(shape: MaskShape | undefined): number {
  switch (shape) {
    case 'linear':
      return 1;
    case 'mirror':
      return 2;
    case 'circle':
      return 3;
    case 'rect':
      return 4;
    case 'strip':
      return 5;
    case 'star':
      return 6;
    case 'none':
    default:
      return 0;
  }
}

export function blendModeToCanvasComposite(mode: BlendMode | undefined): GlobalCompositeOperation {
  if (!mode || mode === 'normal') return 'source-over';
  if (mode === 'add') return 'lighter';
  return mode;
}

export type CssMixBlendMode =
  | 'normal'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'darken'
  | 'lighten'
  | 'soft-light'
  | 'difference'
  | 'plus-lighter';

export function blendModeToCssMixBlend(mode: BlendMode | undefined): CssMixBlendMode {
  if (!mode || mode === 'normal') return 'normal';
  if (mode === 'add') return 'plus-lighter';
  return mode;
}

export function requiresCompositingWebgl(
  chromaKey?: ChromaKeyConfig | null,
  mask?: MaskConfig | null
): boolean {
  return Boolean(chromaKey?.enabled || (mask && mask.shape !== 'none'));
}

export function clampMaskConfig(mask: Partial<MaskConfig> | undefined): MaskConfig {
  return {
    shape: mask?.shape ?? 'none',
    x: Math.max(0, Math.min(1, mask?.x ?? 0.5)),
    y: Math.max(0, Math.min(1, mask?.y ?? 0.5)),
    scaleX: Math.max(0.05, Math.min(2.5, mask?.scaleX ?? 0.68)),
    scaleY: Math.max(0.05, Math.min(2.5, mask?.scaleY ?? 0.68)),
    rotation: Math.max(-180, Math.min(180, mask?.rotation ?? 0)),
    cornerRadius: Math.max(0, Math.min(100, mask?.cornerRadius ?? 18)),
    feather: Math.max(0, Math.min(100, mask?.feather ?? 12)),
    invert: Boolean(mask?.invert)
  };
}

export function clampChromaKeyConfig(config: Partial<ChromaKeyConfig> | undefined): ChromaKeyConfig {
  return {
    enabled: Boolean(config?.enabled),
    colorHex: config?.colorHex || '#00d95f',
    similarity: Math.max(0, Math.min(100, config?.similarity ?? 34)),
    smoothness: Math.max(0, Math.min(100, config?.smoothness ?? 18)),
    spill: Math.max(0, Math.min(100, config?.spill ?? 45))
  };
}

/**
 * Evaluates normalized mask alpha (0..1) at UV coordinate (0..1, 0..1),
 * matching the WebGL fragment shader formula for identical CPU/Canvas/GPU output.
 */
export function evaluateMaskAlphaAtUv(
  u: number,
  v: number,
  mask: MaskConfig,
  aspectRatio = 16 / 9
): number {
  if (!mask || mask.shape === 'none') return 1;

  const rad = (-mask.rotation * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = (u - mask.x) * aspectRatio;
  const dy = v - mask.y;
  const rx = dx * cos - dy * sin;
  const ry = dx * sin + dy * cos;

  const halfW = Math.max(0.02, mask.scaleX * 0.5 * aspectRatio);
  const halfH = Math.max(0.02, mask.scaleY * 0.5);
  const featherWidth = Math.max(0.004, (mask.feather / 100) * 0.28);

  let signedDist = -1; // negative = inside mask
  switch (mask.shape) {
    case 'linear':
      signedDist = ry;
      break;
    case 'mirror':
      signedDist = Math.abs(ry) - halfH * 0.55;
      break;
    case 'circle': {
      const nx = rx / halfW;
      const ny = ry / halfH;
      signedDist = (Math.hypot(nx, ny) - 1) * Math.min(halfW, halfH);
      break;
    }
    case 'rect': {
      const r = (mask.cornerRadius / 100) * Math.min(halfW, halfH);
      const qx = Math.abs(rx) - (halfW - r);
      const qy = Math.abs(ry) - (halfH - r);
      const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
      const inside = Math.min(Math.max(qx, qy), 0);
      signedDist = outside + inside - r;
      break;
    }
    case 'strip': {
      const bandH = halfH * 0.36;
      signedDist = Math.abs(ry) - bandH;
      break;
    }
    case 'star': {
      const outer = Math.min(halfW, halfH);
      const angle = Math.atan2(ry, rx);
      const starWave = 0.72 + 0.28 * Math.cos(5 * angle + Math.PI / 2);
      signedDist = Math.hypot(rx, ry) - outer * starWave;
      break;
    }
  }

  // smoothstep from -featherWidth to +featherWidth
  const t = Math.max(0, Math.min(1, (signedDist + featherWidth) / (2 * featherWidth)));
  const smooth = t * t * (3 - 2 * t);
  const alpha = 1 - smooth;
  return mask.invert ? 1 - alpha : alpha;
}

/**
 * Generates an approximate CSS clip-path for quick preview fallback when WebGL is inactive.
 */
export function buildMaskClipPathCss(mask: MaskConfig | undefined): string | undefined {
  if (!mask || mask.shape === 'none') return undefined;
  const cx = mask.x * 100;
  const cy = mask.y * 100;
  const hw = Math.max(5, Math.min(100, mask.scaleX * 50));
  const hh = Math.max(5, Math.min(100, mask.scaleY * 50));

  switch (mask.shape) {
    case 'circle':
      return `ellipse(${hw.toFixed(1)}% ${hh.toFixed(1)}% at ${cx.toFixed(1)}% ${cy.toFixed(1)}%)`;
    case 'rect': {
      const top = Math.max(0, cy - hh);
      const right = Math.max(0, 100 - (cx + hw));
      const bottom = Math.max(0, 100 - (cy + hh));
      const left = Math.max(0, cx - hw);
      const rad = Math.round(mask.cornerRadius * 0.5);
      return `inset(${top.toFixed(1)}% ${right.toFixed(1)}% ${bottom.toFixed(1)}% ${left.toFixed(1)}% round ${rad}px)`;
    }
    case 'strip': {
      const band = hh * 0.36;
      const top = Math.max(0, cy - band);
      const bottom = Math.max(0, 100 - (cy + band));
      return `inset(${top.toFixed(1)}% 0% ${bottom.toFixed(1)}% 0%)`;
    }
    case 'mirror': {
      const band = hh * 0.55;
      const top = Math.max(0, cy - band);
      const bottom = Math.max(0, 100 - (cy + band));
      return `inset(${top.toFixed(1)}% 0% ${bottom.toFixed(1)}% 0%)`;
    }
    case 'linear':
      return mask.invert
        ? `inset(${Math.max(0, cy).toFixed(1)}% 0% 0% 0%)`
        : `inset(0% 0% ${Math.max(0, 100 - cy).toFixed(1)}% 0%)`;
    case 'star': {
      const pts: string[] = [];
      for (let i = 0; i < 10; i++) {
        const angle = (i * Math.PI) / 5 - Math.PI / 2;
        const rFactor = i % 2 === 0 ? 1 : 0.44;
        const px = cx + Math.cos(angle) * hw * rFactor;
        const py = cy + Math.sin(angle) * hh * rFactor;
        pts.push(`${px.toFixed(1)}% ${py.toFixed(1)}%`);
      }
      return `polygon(${pts.join(', ')})`;
    }
    default:
      return undefined;
  }
}

/**
 * Traces a vector mask shape on Canvas2D (used as reliable fallback for Canvas export / preview).
 */
export function traceMaskPathOnCanvas(
  ctx: Canvas2DContextLike,
  mask: MaskConfig,
  width: number,
  height: number
): void {
  const cx = mask.x * width;
  const cy = mask.y * height;
  const halfW = Math.max(4, (mask.scaleX * width) / 2);
  const halfH = Math.max(4, (mask.scaleY * height) / 2);

  ctx.save();
  ctx.translate(cx, cy);
  if (mask.rotation) ctx.rotate((mask.rotation * Math.PI) / 180);
  ctx.beginPath();

  switch (mask.shape) {
    case 'linear':
      ctx.rect(-width * 2, -height * 2, width * 4, height * 2);
      break;
    case 'mirror':
      ctx.rect(-width * 2, -halfH * 0.55, width * 4, halfH * 1.1);
      break;
    case 'strip':
      ctx.rect(-width * 2, -halfH * 0.36, width * 4, halfH * 0.72);
      break;
    case 'circle':
      ctx.ellipse(0, 0, halfW, halfH, 0, 0, Math.PI * 2);
      break;
    case 'rect': {
      const r = (mask.cornerRadius / 100) * Math.min(halfW, halfH);
      ctx.roundRect(-halfW, -halfH, halfW * 2, halfH * 2, r);
      break;
    }
    case 'star': {
      const outer = Math.min(halfW, halfH);
      const inner = outer * 0.44;
      for (let i = 0; i < 10; i++) {
        const angle = (i * Math.PI) / 5 - Math.PI / 2;
        const rad = i % 2 === 0 ? outer : inner;
        const px = Math.cos(angle) * rad;
        const py = Math.sin(angle) * rad;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      break;
    }
    default:
      ctx.rect(-width, -height, width * 2, height * 2);
  }
  ctx.restore();
}

/**
 * Software CPU fallback for Chroma Key matching the GPU GLSL shader math.
 */
export function applyChromaKeyToRgbPixel(
  r: number,
  g: number,
  b: number,
  a: number,
  config: ChromaKeyConfig
): [number, number, number, number] {
  if (!config.enabled) return [r, g, b, a];
  const [kr, kg, kb] = hexToRgb01(config.colorHex);
  const pr = r / 255;
  const pg = g / 255;
  const pb = b / 255;

  // Chroma-weighted YCbCr distance for robust green/blue screen separation
  const toCb = (cr: number, cg: number, cb: number) => -0.168736 * cr - 0.331264 * cg + 0.5 * cb;
  const toCr = (cr: number, cg: number, cb: number) => 0.5 * cr - 0.418688 * cg - 0.081312 * cb;

  const dist = Math.hypot(toCb(pr, pg, pb) - toCb(kr, kg, kb), toCr(pr, pg, pb) - toCr(kr, kg, kb));
  const sim = Math.max(0.01, (config.similarity / 100) * 0.55);
  const smooth = Math.max(0.005, (config.smoothness / 100) * 0.32);

  const t = Math.max(0, Math.min(1, (dist - sim) / smooth));
  const maskAlpha = t * t * (3 - 2 * t);
  const spillAmt = (config.spill / 100) * (1 - maskAlpha * 0.65);

  let outR = pr;
  let outG = pg;
  let outB = pb;
  if (spillAmt > 0.001) {
    // Suppress dominant key channel spill (green or blue)
    if (kg >= kr && kg >= kb) {
      const limit = Math.max(pr, pb);
      if (pg > limit) outG = pg - (pg - limit) * Math.min(1, spillAmt);
    } else if (kb >= kr && kb >= kg) {
      const limit = Math.max(pr, pg);
      if (pb > limit) outB = pb - (pb - limit) * Math.min(1, spillAmt);
    }
  }

  return [
    Math.round(Math.max(0, Math.min(1, outR)) * 255),
    Math.round(Math.max(0, Math.min(1, outG)) * 255),
    Math.round(Math.max(0, Math.min(1, outB)) * 255),
    Math.round(Math.max(0, Math.min(1, (a / 255) * maskAlpha)) * 255)
  ];
}
