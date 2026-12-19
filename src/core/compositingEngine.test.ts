import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CHROMA_KEY_CONFIG,
  DEFAULT_MASK_CONFIG,
  applyChromaKeyToRgbPixel,
  blendModeToCanvasComposite,
  buildMaskClipPathCss,
  evaluateMaskAlphaAtUv,
  hexToRgb01,
  requiresCompositingWebgl
} from './compositingEngine';

test('hexToRgb01 parses 3- and 6-digit hex codes safely', () => {
  const [r, g, b] = hexToRgb01('#00ff00');
  assert.equal(r, 0);
  assert.equal(g, 1);
  assert.equal(b, 0);

  const [sr, sg, sb] = hexToRgb01('#fff');
  assert.equal(sr, 1);
  assert.equal(sg, 1);
  assert.equal(sb, 1);
});

test('blend mode maps add to lighter on Canvas2D', () => {
  assert.equal(blendModeToCanvasComposite('normal'), 'source-over');
  assert.equal(blendModeToCanvasComposite('add'), 'lighter');
  assert.equal(blendModeToCanvasComposite('screen'), 'screen');
});

test('mask alpha evaluation respects center, outside, and invert flags', () => {
  const circle = { ...DEFAULT_MASK_CONFIG, shape: 'circle' as const, x: 0.5, y: 0.5, scaleX: 0.5, scaleY: 0.5, feather: 5 };
  assert.ok(evaluateMaskAlphaAtUv(0.5, 0.5, circle, 16 / 9) > 0.95);
  assert.ok(evaluateMaskAlphaAtUv(0.05, 0.05, circle, 16 / 9) < 0.05);

  const inverted = { ...circle, invert: true };
  assert.ok(evaluateMaskAlphaAtUv(0.5, 0.5, inverted, 16 / 9) < 0.05);
  assert.ok(evaluateMaskAlphaAtUv(0.05, 0.05, inverted, 16 / 9) > 0.95);

  assert.equal(buildMaskClipPathCss(DEFAULT_MASK_CONFIG), undefined);
  assert.ok(buildMaskClipPathCss(circle)?.startsWith('ellipse('));
});

test('chroma key removes matching green pixel and keeps skin-tone pixel opaque', () => {
  const cfg = { ...DEFAULT_CHROMA_KEY_CONFIG, enabled: true, colorHex: '#00d95f', similarity: 36, smoothness: 14, spill: 50 };
  const [, , , greenAlpha] = applyChromaKeyToRgbPixel(0, 217, 95, 255, cfg);
  assert.equal(greenAlpha, 0);

  const [, , , skinAlpha] = applyChromaKeyToRgbPixel(220, 170, 140, 255, cfg);
  assert.equal(skinAlpha, 255);

  assert.equal(requiresCompositingWebgl(cfg, null), true);
  assert.equal(requiresCompositingWebgl(DEFAULT_CHROMA_KEY_CONFIG, DEFAULT_MASK_CONFIG), false);
});
