import type { ChromaKeyConfig, ColorAdjustments, MaskConfig } from '../types/project.ts';
import type { ParsedCubeLut } from './lutParser.ts';
import { resolveEffectiveColorGrade } from './colorPresets.ts';
import { hexToRgb01, maskShapeToShaderId } from './compositingEngine.ts';

export type WebglBackend = 'webgl2' | 'webgl1' | 'canvas2d';

export interface GradeRenderOptions {
  source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement | OffscreenCanvas | ImageBitmap;
  width: number;
  height: number;
  grade: ColorAdjustments | undefined;
  itemOverride?: Partial<ColorAdjustments>;
  lut?: ParsedCubeLut | null;
  lutStrength?: number; // 0..100
  timeSec?: number;
  chromaKey?: ChromaKeyConfig | null;
  mask?: MaskConfig | null;
  /** Skip color grading (e.g. for V2 overlay Chroma Key / Mask pass only). */
  bypassGrade?: boolean;
}

const VERTEX_SHADER_GL2 = `#version 300 es
in vec2 a_pos;
in vec2 a_uv;
out vec2 v_uv;
void main() {
  v_uv = a_uv;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

const FRAGMENT_SHADER_GL2 = `#version 300 es
precision highp float;
precision highp sampler3D;

in vec2 v_uv;
out vec4 outColor;

uniform sampler2D u_tex;
uniform sampler3D u_lut3d;
uniform float u_hasLut;
uniform float u_lutStrength;
uniform vec3 u_domainMin;
uniform vec3 u_domainMax;
uniform float u_lutSize;

uniform float u_brightness;
uniform float u_exposureEv;
uniform float u_contrast;
uniform float u_saturation;
uniform float u_warmth;
uniform float u_tint;
uniform float u_highlights;
uniform float u_shadows;
uniform float u_vignette;
uniform float u_grain;
uniform float u_time;
uniform float u_bypassGrade;
uniform float u_aspect;

// Chroma Key uniforms
uniform float u_chromaEnabled;
uniform vec3 u_chromaColor;
uniform float u_chromaSim;
uniform float u_chromaSmooth;
uniform float u_chromaSpill;

// Mask uniforms
uniform float u_maskShape;
uniform vec2 u_maskCenter;
uniform vec2 u_maskScale;
uniform float u_maskRot;
uniform float u_maskRadius;
uniform float u_maskFeather;
uniform float u_maskInvert;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

vec4 applyChromaKey(vec4 rgba) {
  if (u_chromaEnabled < 0.5) return rgba;
  vec3 c = rgba.rgb;
  float cb = -0.168736 * c.r - 0.331264 * c.g + 0.5 * c.b;
  float cr =  0.5 * c.r - 0.418688 * c.g - 0.081312 * c.b;
  float kCb = -0.168736 * u_chromaColor.r - 0.331264 * u_chromaColor.g + 0.5 * u_chromaColor.b;
  float kCr =  0.5 * u_chromaColor.r - 0.418688 * u_chromaColor.g - 0.081312 * u_chromaColor.b;
  float dist = length(vec2(cb - kCb, cr - kCr));
  float maskAlpha = smoothstep(u_chromaSim, u_chromaSim + u_chromaSmooth, dist);
  float spillAmt = u_chromaSpill * (1.0 - maskAlpha * 0.65);
  if (spillAmt > 0.001) {
    if (u_chromaColor.g >= u_chromaColor.r && u_chromaColor.g >= u_chromaColor.b) {
      float limit = max(c.r, c.b);
      if (c.g > limit) c.g = mix(c.g, limit, clamp(spillAmt, 0.0, 1.0));
    } else if (u_chromaColor.b >= u_chromaColor.r && u_chromaColor.b >= u_chromaColor.g) {
      float limit = max(c.r, c.g);
      if (c.b > limit) c.b = mix(c.b, limit, clamp(spillAmt, 0.0, 1.0));
    }
  }
  return vec4(clamp(c, 0.0, 1.0), rgba.a * maskAlpha);
}

float evalMaskAlpha(vec2 uv) {
  if (u_maskShape < 0.5) return 1.0;
  float cs = cos(-u_maskRot);
  float sn = sin(-u_maskRot);
  vec2 d = vec2((uv.x - u_maskCenter.x) * u_aspect, uv.y - u_maskCenter.y);
  vec2 r = vec2(d.x * cs - d.y * sn, d.x * sn + d.y * cs);
  float hw = max(0.02, u_maskScale.x * 0.5 * u_aspect);
  float hh = max(0.02, u_maskScale.y * 0.5);
  float featherW = max(0.004, u_maskFeather * 0.28);
  float sd = -1.0;
  if (u_maskShape < 1.5) {
    sd = r.y;
  } else if (u_maskShape < 2.5) {
    sd = abs(r.y) - hh * 0.55;
  } else if (u_maskShape < 3.5) {
    vec2 n = vec2(r.x / hw, r.y / hh);
    sd = (length(n) - 1.0) * min(hw, hh);
  } else if (u_maskShape < 4.5) {
    float rad = u_maskRadius * min(hw, hh);
    vec2 q = abs(r) - (vec2(hw, hh) - vec2(rad));
    sd = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - rad;
  } else if (u_maskShape < 5.5) {
    sd = abs(r.y) - hh * 0.36;
  } else {
    float outer = min(hw, hh);
    float ang = atan(r.y, r.x);
    float wave = 0.72 + 0.28 * cos(5.0 * ang + 1.5707963);
    sd = length(r) - outer * wave;
  }
  float alpha = 1.0 - smoothstep(-featherW, featherW, sd);
  return u_maskInvert > 0.5 ? (1.0 - alpha) : alpha;
}

vec3 applyColorGrade(vec3 c, vec2 uv) {
  if (u_bypassGrade > 0.5) return clamp(c, 0.0, 1.0);
  // 1. Exposure (EV) + Brightness
  c *= exp2(u_exposureEv) * u_brightness;

  // 2. White balance: temperature (warm/cool) + tint (green/magenta)
  c.r += u_warmth * 0.16;
  c.b -= u_warmth * 0.16;
  c.g -= u_tint * 0.14;
  c.r += u_tint * 0.07;
  c.b += u_tint * 0.07;
  c = clamp(c, 0.0, 1.0);

  // 3. Highlights & Shadows (smooth luminance-weighted lift/compress)
  float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float shadowMask = pow(1.0 - luma, 2.0);
  float highlightMask = pow(luma, 2.0);
  c += u_shadows * 0.28 * shadowMask;
  c += u_highlights * 0.26 * highlightMask;
  c = clamp(c, 0.0, 1.0);

  // 4. Contrast around mid-gray pivot (0.5)
  c = (c - 0.5) * u_contrast + 0.5;
  c = clamp(c, 0.0, 1.0);

  // 5. Saturation (Rec.709 luminance)
  float postLuma = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(postLuma), c, u_saturation);
  c = clamp(c, 0.0, 1.0);

  // 6. 3D LUT lookup (hardware trilinear sampler3D)
  if (u_hasLut > 0.5 && u_lutStrength > 0.001) {
    vec3 norm = clamp((c - u_domainMin) / max(vec3(0.0001), u_domainMax - u_domainMin), 0.0, 1.0);
    float scale = (u_lutSize - 1.0) / u_lutSize;
    float offset = 0.5 / u_lutSize;
    vec3 lutColor = texture(u_lut3d, norm * scale + offset).rgb;
    c = mix(c, lutColor, u_lutStrength);
  }

  // 7. Radial vignette
  if (u_vignette > 0.001) {
    vec2 centered = uv - 0.5;
    float dist = length(centered) * 1.4142135;
    float vig = smoothstep(0.45, 1.15, dist);
    c *= 1.0 - vig * u_vignette * 0.72;
  }

  // 8. Subtle animated film grain
  if (u_grain > 0.001) {
    float n = hash21(uv * vec2(1024.0, 1024.0) + fract(u_time * 17.31) * 100.0) - 0.5;
    c += n * u_grain * 0.095;
  }

  return clamp(c, 0.0, 1.0);
}

void main() {
  vec4 src = texture(u_tex, v_uv);
  vec4 keyed = applyChromaKey(src);
  float mAlpha = evalMaskAlpha(v_uv);
  outColor = vec4(applyColorGrade(keyed.rgb, v_uv), keyed.a * mAlpha);
}`;

const VERTEX_SHADER_GL1 = `
attribute vec2 a_pos;
attribute vec2 a_uv;
varying vec2 v_uv;
void main() {
  v_uv = a_uv;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

const FRAGMENT_SHADER_GL1 = `
precision highp float;

varying vec2 v_uv;

uniform sampler2D u_tex;
uniform sampler2D u_lut2d;
uniform float u_hasLut;
uniform float u_lutStrength;
uniform vec3 u_domainMin;
uniform vec3 u_domainMax;
uniform float u_lutSize;

uniform float u_brightness;
uniform float u_exposureEv;
uniform float u_contrast;
uniform float u_saturation;
uniform float u_warmth;
uniform float u_tint;
uniform float u_highlights;
uniform float u_shadows;
uniform float u_vignette;
uniform float u_grain;
uniform float u_time;
uniform float u_bypassGrade;
uniform float u_aspect;
uniform float u_chromaEnabled;
uniform vec3 u_chromaColor;
uniform float u_chromaSim;
uniform float u_chromaSmooth;
uniform float u_chromaSpill;
uniform float u_maskShape;
uniform vec2 u_maskCenter;
uniform vec2 u_maskScale;
uniform float u_maskRot;
uniform float u_maskRadius;
uniform float u_maskFeather;
uniform float u_maskInvert;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

// 2D horizontal strip LUT lookup (N*N x N, R-fastest within each B slice)
vec3 sampleLut2dStrip(vec3 rgb) {
  float n = u_lutSize;
  float sliceCount = n - 1.0;
  float bCoord = rgb.b * sliceCount;
  float slice0 = floor(bCoord);
  float slice1 = min(sliceCount, slice0 + 1.0);
  float fracB = bCoord - slice0;

  float uInner = (0.5 + rgb.r * (n - 1.0)) / (n * n);
  float v = (0.5 + rgb.g * (n - 1.0)) / n;

  vec3 c0 = texture2D(u_lut2d, vec2(slice0 / n + uInner, v)).rgb;
  vec3 c1 = texture2D(u_lut2d, vec2(slice1 / n + uInner, v)).rgb;
  return mix(c0, c1, fracB);
}

vec4 applyChromaKey(vec4 rgba) {
  if (u_chromaEnabled < 0.5) return rgba;
  vec3 c = rgba.rgb;
  float cb = -0.168736 * c.r - 0.331264 * c.g + 0.5 * c.b;
  float cr =  0.5 * c.r - 0.418688 * c.g - 0.081312 * c.b;
  float kCb = -0.168736 * u_chromaColor.r - 0.331264 * u_chromaColor.g + 0.5 * u_chromaColor.b;
  float kCr =  0.5 * u_chromaColor.r - 0.418688 * u_chromaColor.g - 0.081312 * u_chromaColor.b;
  float dist = length(vec2(cb - kCb, cr - kCr));
  float maskAlpha = smoothstep(u_chromaSim, u_chromaSim + u_chromaSmooth, dist);
  float spillAmt = u_chromaSpill * (1.0 - maskAlpha * 0.65);
  if (spillAmt > 0.001) {
    if (u_chromaColor.g >= u_chromaColor.r && u_chromaColor.g >= u_chromaColor.b) {
      float limit = max(c.r, c.b);
      if (c.g > limit) c.g = mix(c.g, limit, clamp(spillAmt, 0.0, 1.0));
    } else if (u_chromaColor.b >= u_chromaColor.r && u_chromaColor.b >= u_chromaColor.g) {
      float limit = max(c.r, c.g);
      if (c.b > limit) c.b = mix(c.b, limit, clamp(spillAmt, 0.0, 1.0));
    }
  }
  return vec4(clamp(c, 0.0, 1.0), rgba.a * maskAlpha);
}

float evalMaskAlpha(vec2 uv) {
  if (u_maskShape < 0.5) return 1.0;
  float cs = cos(-u_maskRot);
  float sn = sin(-u_maskRot);
  vec2 d = vec2((uv.x - u_maskCenter.x) * u_aspect, uv.y - u_maskCenter.y);
  vec2 r = vec2(d.x * cs - d.y * sn, d.x * sn + d.y * cs);
  float hw = max(0.02, u_maskScale.x * 0.5 * u_aspect);
  float hh = max(0.02, u_maskScale.y * 0.5);
  float featherW = max(0.004, u_maskFeather * 0.28);
  float sd = -1.0;
  if (u_maskShape < 1.5) {
    sd = r.y;
  } else if (u_maskShape < 2.5) {
    sd = abs(r.y) - hh * 0.55;
  } else if (u_maskShape < 3.5) {
    vec2 n = vec2(r.x / hw, r.y / hh);
    sd = (length(n) - 1.0) * min(hw, hh);
  } else if (u_maskShape < 4.5) {
    float rad = u_maskRadius * min(hw, hh);
    vec2 q = abs(r) - (vec2(hw, hh) - vec2(rad));
    sd = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - rad;
  } else if (u_maskShape < 5.5) {
    sd = abs(r.y) - hh * 0.36;
  } else {
    float outer = min(hw, hh);
    float ang = atan(r.y, r.x);
    float wave = 0.72 + 0.28 * cos(5.0 * ang + 1.5707963);
    sd = length(r) - outer * wave;
  }
  float alpha = 1.0 - smoothstep(-featherW, featherW, sd);
  return u_maskInvert > 0.5 ? (1.0 - alpha) : alpha;
}

void main() {
  vec4 src = texture2D(u_tex, v_uv);
  vec4 keyed = applyChromaKey(src);
  float mAlpha = evalMaskAlpha(v_uv);
  vec3 c = keyed.rgb;

  if (u_bypassGrade < 0.5) {
    // 1. Exposure (EV) + Brightness
    c *= exp2(u_exposureEv) * u_brightness;

    // 2. White balance: temperature + tint
    c.r += u_warmth * 0.16;
    c.b -= u_warmth * 0.16;
    c.g -= u_tint * 0.14;
    c.r += u_tint * 0.07;
    c.b += u_tint * 0.07;
    c = clamp(c, 0.0, 1.0);

    // 3. Highlights & Shadows
    float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
    float shadowMask = pow(1.0 - luma, 2.0);
    float highlightMask = pow(luma, 2.0);
    c += u_shadows * 0.28 * shadowMask;
    c += u_highlights * 0.26 * highlightMask;
    c = clamp(c, 0.0, 1.0);

    // 4. Contrast
    c = (c - 0.5) * u_contrast + 0.5;
    c = clamp(c, 0.0, 1.0);

    // 5. Saturation
    float postLuma = dot(c, vec3(0.2126, 0.7152, 0.0722));
    c = mix(vec3(postLuma), c, u_saturation);
    c = clamp(c, 0.0, 1.0);

    // 6. 3D LUT via 2D horizontal strip fallback
    if (u_hasLut > 0.5 && u_lutStrength > 0.001) {
      vec3 norm = clamp((c - u_domainMin) / max(vec3(0.0001), u_domainMax - u_domainMin), 0.0, 1.0);
      vec3 lutColor = sampleLut2dStrip(norm);
      c = mix(c, lutColor, u_lutStrength);
    }

    // 7. Vignette
    if (u_vignette > 0.001) {
      vec2 centered = v_uv - 0.5;
      float dist = length(centered) * 1.4142135;
      float vig = smoothstep(0.45, 1.15, dist);
      c *= 1.0 - vig * u_vignette * 0.72;
    }

    // 8. Film grain
    if (u_grain > 0.001) {
      float n = hash21(v_uv * vec2(1024.0, 1024.0) + fract(u_time * 17.31) * 100.0) - 0.5;
      c += n * u_grain * 0.095;
    }
  }

  gl_FragColor = vec4(clamp(c, 0.0, 1.0), keyed.a * mAlpha);
}`;

function compileShader(
  gl: WebGLRenderingContext | WebGL2RenderingContext,
  type: number,
  source: string
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function createProgram(
  gl: WebGLRenderingContext | WebGL2RenderingContext,
  vsSrc: string,
  fsSrc: string
): WebGLProgram | null {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    return null;
  }
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return null;
  }
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }
  return program;
}

/**
 * Packs R-fastest, G, B 3D LUT RGBA buffer into a horizontal 2D strip of width (N*N) and height N
 * so WebGL1 devices without sampler3D support run the exact same LUT math.
 */
function buildLut2dStripRgba(lut: ParsedCubeLut): Uint8Array {
  const n = lut.size;
  const stripW = n * n;
  const out = new Uint8Array(stripW * n * 4);
  for (let b = 0; b < n; b++) {
    for (let g = 0; g < n; g++) {
      for (let r = 0; r < n; r++) {
        const srcIdx = ((b * n + g) * n + r) * 4;
        const dstX = b * n + r;
        const dstIdx = (g * stripW + dstX) * 4;
        out[dstIdx] = lut.rgbaData[srcIdx];
        out[dstIdx + 1] = lut.rgbaData[srcIdx + 1];
        out[dstIdx + 2] = lut.rgbaData[srcIdx + 2];
        out[dstIdx + 3] = 255;
      }
    }
  }
  return out;
}

export class WebglColorGrader {
  readonly canvas: HTMLCanvasElement | OffscreenCanvas;
  private gl: WebGL2RenderingContext | WebGLRenderingContext | null = null;
  private isWebgl2 = false;
  private program: WebGLProgram | null = null;
  private quadBuffer: WebGLBuffer | null = null;
  private srcTexture: WebGLTexture | null = null;
  private lutTexture: WebGLTexture | null = null;
  private uploadedLutHash = '';
  private contextLost = false;
  private disposed = false;
  private uniforms: Record<string, WebGLUniformLocation | null> = {};
  private onLostListener: ((e: Event) => void) | null = null;
  private onRestoredListener: (() => void) | null = null;

  constructor(canvas?: HTMLCanvasElement | OffscreenCanvas) {
    if (canvas) {
      this.canvas = canvas;
    } else if (typeof OffscreenCanvas !== 'undefined') {
      this.canvas = new OffscreenCanvas(2, 2);
    } else if (typeof document !== 'undefined') {
      this.canvas = document.createElement('canvas');
      this.canvas.width = 2;
      this.canvas.height = 2;
    } else {
      throw new Error('Środowisko nie wspiera Canvas ani WebGL.');
    }

    this.initContext();
  }

  get backend(): WebglBackend {
    if (this.contextLost || !this.gl || !this.program) return 'canvas2d';
    return this.isWebgl2 ? 'webgl2' : 'webgl1';
  }

  private initContext(): void {
    const attrs: WebGLContextAttributes = {
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: true,
      premultipliedAlpha: false
    };

    try {
      const gl2 = this.canvas.getContext('webgl2', attrs) as WebGL2RenderingContext | null;
      if (gl2) {
        this.gl = gl2;
        this.isWebgl2 = true;
      } else {
        const gl1 =
          (this.canvas.getContext('webgl', attrs) as WebGLRenderingContext | null) ||
          (typeof HTMLCanvasElement !== 'undefined' && this.canvas instanceof HTMLCanvasElement
            ? (this.canvas.getContext('experimental-webgl', attrs) as WebGLRenderingContext | null)
            : null);
        if (gl1) {
          this.gl = gl1;
          this.isWebgl2 = false;
        }
      }
    } catch {
      this.gl = null;
    }

    if (!this.gl) return;

    if (typeof HTMLCanvasElement !== 'undefined' && this.canvas instanceof HTMLCanvasElement) {
      this.onLostListener = (e: Event) => {
        e.preventDefault();
        this.contextLost = true;
      };
      this.onRestoredListener = () => {
        this.contextLost = false;
        this.uploadedLutHash = '';
        this.setupPipeline();
      };
      this.canvas.addEventListener('webglcontextlost', this.onLostListener, false);
      this.canvas.addEventListener('webglcontextrestored', this.onRestoredListener, false);
    }

    this.setupPipeline();
  }

  private setupPipeline(): void {
    const gl = this.gl;
    if (!gl || this.contextLost) return;

    const program = createProgram(
      gl,
      this.isWebgl2 ? VERTEX_SHADER_GL2 : VERTEX_SHADER_GL1,
      this.isWebgl2 ? FRAGMENT_SHADER_GL2 : FRAGMENT_SHADER_GL1
    );
    if (!program) {
      this.gl = null;
      return;
    }
    this.program = program;
    gl.useProgram(program);

    // Interleaved quad: (x, y, u, v) with top-left UV flipped for HTML image/video textures
    const verts = new Float32Array([
      -1, -1, 0, 1,
       1, -1, 1, 1,
      -1,  1, 0, 0,
       1,  1, 1, 0
    ]);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
    this.quadBuffer = buf;

    const aPos = gl.getAttribLocation(program, 'a_pos');
    const aUv = gl.getAttribLocation(program, 'a_uv');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(aUv);
    gl.vertexAttribPointer(aUv, 2, gl.FLOAT, false, 16, 8);

    const srcTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, srcTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    this.srcTexture = srcTex;

    const uniformNames = [
      'u_tex',
      this.isWebgl2 ? 'u_lut3d' : 'u_lut2d',
      'u_hasLut',
      'u_lutStrength',
      'u_domainMin',
      'u_domainMax',
      'u_lutSize',
      'u_brightness',
      'u_exposureEv',
      'u_contrast',
      'u_saturation',
      'u_warmth',
      'u_tint',
      'u_highlights',
      'u_shadows',
      'u_vignette',
      'u_grain',
      'u_time',
      'u_bypassGrade',
      'u_aspect',
      'u_chromaEnabled',
      'u_chromaColor',
      'u_chromaSim',
      'u_chromaSmooth',
      'u_chromaSpill',
      'u_maskShape',
      'u_maskCenter',
      'u_maskScale',
      'u_maskRot',
      'u_maskRadius',
      'u_maskFeather',
      'u_maskInvert'
    ];
    this.uniforms = {};
    for (const name of uniformNames) {
      this.uniforms[name] = gl.getUniformLocation(program, name);
    }
    if (this.uniforms.u_tex) gl.uniform1i(this.uniforms.u_tex, 0);
    if (this.isWebgl2 && this.uniforms.u_lut3d) gl.uniform1i(this.uniforms.u_lut3d, 1);
    if (!this.isWebgl2 && this.uniforms.u_lut2d) gl.uniform1i(this.uniforms.u_lut2d, 1);
  }

  private ensureLutUploaded(lut: ParsedCubeLut): boolean {
    const gl = this.gl;
    if (!gl || this.contextLost) return false;
    if (this.lutTexture && this.uploadedLutHash === lut.hash) return true;

    if (this.lutTexture) {
      gl.deleteTexture(this.lutTexture);
      this.lutTexture = null;
      this.uploadedLutHash = '';
    }

    const tex = gl.createTexture();
    if (!tex) return false;
    gl.activeTexture(gl.TEXTURE1);

    try {
      if (this.isWebgl2) {
        const gl2 = gl as WebGL2RenderingContext;
        gl2.bindTexture(gl2.TEXTURE_3D, tex);
        gl2.texParameteri(gl2.TEXTURE_3D, gl2.TEXTURE_WRAP_S, gl2.CLAMP_TO_EDGE);
        gl2.texParameteri(gl2.TEXTURE_3D, gl2.TEXTURE_WRAP_T, gl2.CLAMP_TO_EDGE);
        gl2.texParameteri(gl2.TEXTURE_3D, gl2.TEXTURE_WRAP_R, gl2.CLAMP_TO_EDGE);
        gl2.texParameteri(gl2.TEXTURE_3D, gl2.TEXTURE_MIN_FILTER, gl2.LINEAR);
        gl2.texParameteri(gl2.TEXTURE_3D, gl2.TEXTURE_MAG_FILTER, gl2.LINEAR);
        gl2.pixelStorei(gl2.UNPACK_ALIGNMENT, 1);
        gl2.texImage3D(
          gl2.TEXTURE_3D,
          0,
          gl2.RGBA8,
          lut.size,
          lut.size,
          lut.size,
          0,
          gl2.RGBA,
          gl2.UNSIGNED_BYTE,
          lut.rgbaData
        );
      } else {
        const strip = buildLut2dStripRgba(lut);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA,
          lut.size * lut.size,
          lut.size,
          0,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          strip
        );
      }
      this.lutTexture = tex;
      this.uploadedLutHash = lut.hash;
      return true;
    } catch {
      gl.deleteTexture(tex);
      return false;
    }
  }

  /**
   * Renders the graded visual source onto `this.canvas`.
   * Returns `true` if WebGL rendered successfully, or `false` so callers fall back cleanly to Canvas 2D/CSS.
   */
  render(options: GradeRenderOptions): boolean {
    if (this.disposed || this.contextLost || !this.gl || !this.program || !this.srcTexture) {
      return false;
    }
    const gl = this.gl;
    const targetW = Math.max(2, Math.round(options.width));
    const targetH = Math.max(2, Math.round(options.height));

    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }

    const eff = resolveEffectiveColorGrade(options.grade, options.itemOverride);
    const hasLut = Boolean(options.lut && (options.lutStrength ?? 100) > 0);
    const lutReady = hasLut && options.lut ? this.ensureLutUploaded(options.lut) : false;

    try {
      gl.viewport(0, 0, targetW, targetH);
      gl.useProgram(this.program);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.srcTexture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        options.source as TexImageSource
      );
      gl.uniform1i(this.uniforms.u_tex, 0);

      if (lutReady && options.lut && this.lutTexture) {
        gl.activeTexture(gl.TEXTURE1);
        if (this.isWebgl2) {
          gl.bindTexture((gl as WebGL2RenderingContext).TEXTURE_3D, this.lutTexture);
          gl.uniform1i(this.uniforms.u_lut3d, 1);
        } else {
          gl.bindTexture(gl.TEXTURE_2D, this.lutTexture);
          gl.uniform1i(this.uniforms.u_lut2d, 1);
        }
        gl.uniform1f(this.uniforms.u_hasLut, 1);
        gl.uniform1f(this.uniforms.u_lutStrength, Math.max(0, Math.min(1, (options.lutStrength ?? 100) / 100)));
        gl.uniform3fv(this.uniforms.u_domainMin, options.lut.domainMin);
        gl.uniform3fv(this.uniforms.u_domainMax, options.lut.domainMax);
        gl.uniform1f(this.uniforms.u_lutSize, options.lut.size);
      } else {
        if (this.isWebgl2 && this.uniforms.u_lut3d) gl.uniform1i(this.uniforms.u_lut3d, 1);
        if (!this.isWebgl2 && this.uniforms.u_lut2d) gl.uniform1i(this.uniforms.u_lut2d, 1);
        gl.uniform1f(this.uniforms.u_hasLut, 0);
        gl.uniform1f(this.uniforms.u_lutStrength, 0);
      }

      gl.uniform1f(this.uniforms.u_brightness, eff.brightness / 100);
      gl.uniform1f(this.uniforms.u_exposureEv, (eff.exposure / 100) * 1.6);
      gl.uniform1f(this.uniforms.u_contrast, eff.contrast / 100);
      gl.uniform1f(this.uniforms.u_saturation, eff.saturation / 100);
      gl.uniform1f(this.uniforms.u_warmth, eff.warmth / 50);
      gl.uniform1f(this.uniforms.u_tint, eff.tint / 50);
      gl.uniform1f(this.uniforms.u_highlights, eff.highlights / 100);
      gl.uniform1f(this.uniforms.u_shadows, eff.shadows / 100);
      gl.uniform1f(this.uniforms.u_vignette, eff.vignette / 100);
      gl.uniform1f(this.uniforms.u_grain, eff.grain / 100);
      gl.uniform1f(this.uniforms.u_time, options.timeSec ?? 0);
      gl.uniform1f(this.uniforms.u_bypassGrade, options.bypassGrade ? 1 : 0);
      gl.uniform1f(this.uniforms.u_aspect, targetW / Math.max(1, targetH));

      // Chroma Key uniforms
      const ck = options.chromaKey;
      if (ck && ck.enabled) {
        const [kr, kg, kb] = hexToRgb01(ck.colorHex);
        gl.uniform1f(this.uniforms.u_chromaEnabled, 1);
        gl.uniform3f(this.uniforms.u_chromaColor, kr, kg, kb);
        gl.uniform1f(this.uniforms.u_chromaSim, Math.max(0.01, (ck.similarity / 100) * 0.55));
        gl.uniform1f(this.uniforms.u_chromaSmooth, Math.max(0.005, (ck.smoothness / 100) * 0.32));
        gl.uniform1f(this.uniforms.u_chromaSpill, Math.max(0, Math.min(1, ck.spill / 100)));
      } else {
        gl.uniform1f(this.uniforms.u_chromaEnabled, 0);
        gl.uniform3f(this.uniforms.u_chromaColor, 0, 0.85, 0.37);
        gl.uniform1f(this.uniforms.u_chromaSim, 0.2);
        gl.uniform1f(this.uniforms.u_chromaSmooth, 0.08);
        gl.uniform1f(this.uniforms.u_chromaSpill, 0);
      }

      // Mask uniforms
      const mk = options.mask;
      const maskId = maskShapeToShaderId(mk?.shape);
      if (mk && maskId > 0) {
        gl.uniform1f(this.uniforms.u_maskShape, maskId);
        gl.uniform2f(this.uniforms.u_maskCenter, mk.x, mk.y);
        gl.uniform2f(this.uniforms.u_maskScale, mk.scaleX, mk.scaleY);
        gl.uniform1f(this.uniforms.u_maskRot, (mk.rotation * Math.PI) / 180);
        gl.uniform1f(this.uniforms.u_maskRadius, mk.cornerRadius / 100);
        gl.uniform1f(this.uniforms.u_maskFeather, mk.feather / 100);
        gl.uniform1f(this.uniforms.u_maskInvert, mk.invert ? 1 : 0);
      } else {
        gl.uniform1f(this.uniforms.u_maskShape, 0);
        gl.uniform2f(this.uniforms.u_maskCenter, 0.5, 0.5);
        gl.uniform2f(this.uniforms.u_maskScale, 1, 1);
        gl.uniform1f(this.uniforms.u_maskRot, 0);
        gl.uniform1f(this.uniforms.u_maskRadius, 0);
        gl.uniform1f(this.uniforms.u_maskFeather, 0);
        gl.uniform1f(this.uniforms.u_maskInvert, 0);
      }

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      return true;
    } catch {
      return false;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.gl) {
      if (this.srcTexture) this.gl.deleteTexture(this.srcTexture);
      if (this.lutTexture) this.gl.deleteTexture(this.lutTexture);
      if (this.quadBuffer) this.gl.deleteBuffer(this.quadBuffer);
      if (this.program) this.gl.deleteProgram(this.program);
    }
    this.srcTexture = null;
    this.lutTexture = null;
    this.quadBuffer = null;
    this.program = null;
    this.uploadedLutHash = '';
    if (
      this.onLostListener &&
      typeof HTMLCanvasElement !== 'undefined' &&
      this.canvas instanceof HTMLCanvasElement
    ) {
      this.canvas.removeEventListener('webglcontextlost', this.onLostListener);
      if (this.onRestoredListener) {
        this.canvas.removeEventListener('webglcontextrestored', this.onRestoredListener);
      }
    }
    this.canvas.width = 0;
    this.canvas.height = 0;
    this.gl = null;
  }
}

let sharedPreviewGrader: WebglColorGrader | null = null;
let previewGraderRefCount = 0;

/**
 * Returns the single shared WebGL color grader used across preview frames
 * (never allocates a new WebGL context per frame).
 */
export function acquireSharedPreviewColorGrader(): WebglColorGrader | null {
  try {
    if (!sharedPreviewGrader) {
      sharedPreviewGrader = new WebglColorGrader();
    }
    previewGraderRefCount++;
    return sharedPreviewGrader;
  } catch {
    return null;
  }
}

export function releaseSharedPreviewColorGrader(): void {
  previewGraderRefCount = Math.max(0, previewGraderRefCount - 1);
  if (previewGraderRefCount === 0 && sharedPreviewGrader) {
    sharedPreviewGrader.dispose();
    sharedPreviewGrader = null;
  }
}

/**
 * Creates an isolated grader instance for export workers / main-thread export runs.
 * Caller MUST call `.dispose()` in a `finally` block.
 */
export function createExportColorGrader(): WebglColorGrader | null {
  try {
    const grader = new WebglColorGrader();
    if (grader.backend === 'canvas2d') {
      grader.dispose();
      return null;
    }
    return grader;
  } catch {
    return null;
  }
}
