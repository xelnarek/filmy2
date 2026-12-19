import type {
  ColorAdjustments,
  FitMode,
  LetterboxMode,
  OverlayItem,
  TextLayer,
  TimelineItem
} from '../../types/project.ts';
import {
  computeColorFilterCss,
  computeItemFrameTransform,
  computeKaraokeWordIndexForLayer,
  computeTransitionVisual,
  getSubtitleStylePalette,
  isWordSyncedSubtitleStyle
} from '../timelineEngine.ts';
import { computeSubtitleAnimationState } from '../overlayTemplates.ts';
import {
  drawAnimatedCardOnCanvas,
  drawOverlayItemOnCanvas,
  type Canvas2DContextLike,
  type DrawableVisualSource
} from '../overlayRenderer.ts';
import type { ParsedCubeLut } from '../lutParser.ts';
import type { WebglColorGrader } from '../webglColorGrader.ts';
import { requiresWebglColorPipeline } from '../colorPresets.ts';
import {
  evaluateOverlayItemKeyframes,
  evaluateTimelineItemKeyframes
} from '../keyframeEngine.ts';
import {
  blendModeToCanvasComposite,
  requiresCompositingWebgl,
  traceMaskPathOnCanvas
} from '../compositingEngine.ts';

export interface ActiveOverlayRenderInput {
  overlay: OverlayItem;
  elapsedSec: number;
  source?: DrawableVisualSource;
}

export interface FrameCompositionInput {
  timeSec: number;
  width: number;
  height: number;
  activeItem: TimelineItem | null;
  activeClipType: 'video' | 'image' | 'audio' | null;
  activeSource?: DrawableVisualSource;
  activeSourceWidth?: number;
  activeSourceHeight?: number;
  globalColorGrade: ColorAdjustments;
  defaultFitMode: FitMode;
  overlays: ActiveOverlayRenderInput[];
  subtitles: TextLayer[];
  includeSubtitles: boolean;
  includeLetterbox: boolean;
  letterbox: LetterboxMode;
  watermarkText: string;
  /** Optional blur scratch canvas (regular Canvas or OffscreenCanvas) to accelerate fitMode === 'blur'. */
  blurCanvas?: HTMLCanvasElement | OffscreenCanvas | null;
  blurCtx?: Canvas2DContextLike | null;
  vignetteGradient?: CanvasGradient | null;
  /** If true, settles near-0 subtitle entrance so cover thumbnails look sharp. */
  settleSubtitleAnimation?: boolean;
  /** Uses target-ratio letterbox math (for cover thumbnails) instead of fixed bar ratio. */
  letterboxByAspect?: boolean;
  /** Shared WebGL color grader matching live preview shader order & 3D LUT exactly. */
  colorGrader?: WebglColorGrader | null;
  lut?: ParsedCubeLut | null;
  lutStrength?: number;
}

/**
 * Wraps text into lines that fit within maxWidthPx on either Canvas2D or OffscreenCanvas2D.
 */
export function wrapCanvasTextByWidth(
  ctx: Canvas2DContextLike,
  text: string,
  maxWidthPx: number
): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (!current || ctx.measureText(candidate).width <= maxWidthPx) {
      current = candidate;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

/**
 * Creates a cached radial vignette gradient for a given frame size & vignette intensity.
 */
export function createVignetteGradient(
  ctx: Canvas2DContextLike,
  width: number,
  height: number,
  vignetteIntensity: number
): CanvasGradient | null {
  if (!vignetteIntensity || vignetteIntensity <= 0) return null;
  const vAlpha = (vignetteIntensity / 100) * 0.78;
  const grad = ctx.createRadialGradient(
    width / 2,
    height / 2,
    Math.min(width, height) * 0.28,
    width / 2,
    height / 2,
    Math.max(width, height) * 0.72
  );
  grad.addColorStop(0, 'rgba(0,0,0,0)');
  grad.addColorStop(1, `rgba(0,0,0,${vAlpha.toFixed(3)})`);
  return grad;
}

/**
 * Pure frame composer shared identically by:
 * - Web Worker (OffscreenCanvas + ImageBitmap)
 * - Main-thread WebCodecs & MediaRecorder fallback
 * - 1080p thumbnail cover generator
 *
 * NOTE: Safe Zones (TikTok/Reels/Shorts guides) are intentionally NEVER drawn here.
 */
export function composeTimelineFrame(
  ctx: Canvas2DContextLike,
  input: FrameCompositionInput
): void {
  const {
    timeSec,
    width,
    height,
    activeItem,
    activeClipType,
    activeSource,
    activeSourceWidth,
    activeSourceHeight,
    globalColorGrade,
    defaultFitMode,
    overlays,
    subtitles,
    includeSubtitles,
    includeLetterbox,
    letterbox,
    watermarkText,
    blurCanvas,
    blurCtx,
    vignetteGradient,
    settleSubtitleAnimation = false,
    letterboxByAspect = false,
    colorGrader = null,
    lut = null,
    lutStrength = 100
  } = input;

  ctx.save();
  ctx.fillStyle = '#090A0C';
  ctx.fillRect(0, 0, width, height);

  if (activeItem && activeClipType) {
    const itemOffset = Math.max(0, Math.min(activeItem.duration, timeSec - activeItem.timelineStart));
    const itemProgress = Math.min(1, itemOffset / Math.max(0.1, activeItem.duration));
    const kfState = evaluateTimelineItemKeyframes(activeItem, itemOffset);
    let usedWebglVignette = false;

    if (activeSource) {
      const srcW = Math.max(1, activeSourceWidth || width);
      const srcH = Math.max(1, activeSourceHeight || height);
      const fitMode = activeItem.fitMode || defaultFitMode;
      const filterCss = computeColorFilterCss(globalColorGrade, activeItem.colorAdjustments);

      if (fitMode === 'blur') {
        if (blurCanvas && blurCtx) {
          const bw = blurCanvas.width;
          const bh = blurCanvas.height;
          const coverScale = Math.max(bw / srcW, bh / srcH) * 1.15;
          const dwBlur = srcW * coverScale;
          const dhBlur = srcH * coverScale;
          blurCtx.save();
          blurCtx.fillStyle = '#090A0C';
          blurCtx.fillRect(0, 0, bw, bh);
          blurCtx.filter = 'blur(8px) brightness(0.55)';
          blurCtx.drawImage(activeSource, (bw - dwBlur) / 2, (bh - dhBlur) / 2, dwBlur, dhBlur);
          blurCtx.restore();
          ctx.drawImage(blurCanvas, 0, 0, width, height);
        } else {
          ctx.save();
          ctx.filter = 'blur(20px) brightness(0.55)';
          const coverScale = Math.max(width / srcW, height / srcH) * 1.15;
          const bw = srcW * coverScale;
          const bh = srcH * coverScale;
          ctx.drawImage(activeSource, (width - bw) / 2, (height - bh) / 2, bw, bh);
          ctx.restore();
        }
      }

      const effectiveItemForTransform: TimelineItem = {
        ...activeItem,
        scale: kfState.scale,
        panX: kfState.panX,
        panY: kfState.panY
      };
      const frameTransform = computeItemFrameTransform(effectiveItemForTransform, activeClipType, itemProgress);
      const shouldUseWebgl =
        Boolean(colorGrader && colorGrader.backend !== 'canvas2d') &&
        (requiresWebglColorPipeline(globalColorGrade, lut ? { strength: lutStrength } : null) ||
          requiresCompositingWebgl(activeItem.chromaKey, kfState.mask));

      let drawSource: DrawableVisualSource = activeSource;
      let appliedWebgl = false;
      if (shouldUseWebgl && colorGrader) {
        appliedWebgl = colorGrader.render({
          source: activeSource,
          width: Math.min(width, Math.max(2, srcW)),
          height: Math.min(height, Math.max(2, srcH)),
          grade: globalColorGrade,
          itemOverride: activeItem.colorAdjustments,
          lut,
          lutStrength,
          timeSec,
          chromaKey: activeItem.chromaKey,
          mask: kfState.mask
        });
        if (appliedWebgl) {
          drawSource = colorGrader.canvas;
          usedWebglVignette = true;
        }
      }

      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, kfState.opacity));
      if (activeItem.blendMode && activeItem.blendMode !== 'normal') {
        ctx.globalCompositeOperation = blendModeToCanvasComposite(activeItem.blendMode);
        ctx.globalAlpha *= Math.max(0, Math.min(100, activeItem.blendStrength ?? 100)) / 100;
      }
      if (!appliedWebgl && filterCss !== 'none') {
        ctx.filter = filterCss;
      }
      // Canvas2D mask fallback if WebGL isn't available
      if (!appliedWebgl && kfState.mask && kfState.mask.shape !== 'none' && !kfState.mask.invert) {
        traceMaskPathOnCanvas(ctx, kfState.mask, width, height);
        ctx.clip();
      }
      ctx.translate(
        width / 2 + (frameTransform.translateXPct / 100) * width,
        height / 2 + (frameTransform.translateYPct / 100) * height
      );
      if (kfState.rotation) {
        ctx.rotate((kfState.rotation * Math.PI) / 180);
      }

      const baseScale =
        fitMode === 'fill'
          ? Math.max(width / srcW, height / srcH)
          : Math.min(width / srcW, height / srcH);
      const dw = srcW * baseScale * frameTransform.scale;
      const dh = srcH * baseScale * frameTransform.scale;
      ctx.drawImage(drawSource, -dw / 2, -dh / 2, dw, dh);
      ctx.restore();
    }

    if (!usedWebglVignette) {
      const activeVignette =
        vignetteGradient !== undefined
          ? vignetteGradient
          : createVignetteGradient(ctx, width, height, globalColorGrade.vignette);
      if (activeVignette) {
        ctx.fillStyle = activeVignette;
        ctx.fillRect(0, 0, width, height);
      }
    }

    const trans = computeTransitionVisual(activeItem, timeSec);
    if (trans.overlayColor) {
      ctx.fillStyle = trans.overlayColor.startsWith('radial')
        ? 'rgba(251,191,36,0.35)'
        : trans.overlayColor;
      ctx.fillRect(0, 0, width, height);
    }

    if (activeItem.titleCard?.enabled && itemOffset < activeItem.titleCard.duration) {
      drawAnimatedCardOnCanvas(ctx, activeItem.titleCard, itemOffset, width, height);
    }

    if (
      activeItem.outroCard?.enabled &&
      itemOffset >= Math.max(0, activeItem.duration - activeItem.outroCard.duration)
    ) {
      const outroStart = Math.max(0, activeItem.duration - activeItem.outroCard.duration);
      drawAnimatedCardOnCanvas(ctx, activeItem.outroCard, Math.max(0, itemOffset - outroStart), width, height);
    }
  }

  // V2 Overlays: PiP, B-roll, Lower-Thirds, and Stickers (with Keyframes, Blend, Mask & Chroma Key)
  for (const ovEntry of overlays) {
    const ovKf = evaluateOverlayItemKeyframes(ovEntry.overlay, ovEntry.elapsedSec);
    const effectiveOverlay: OverlayItem = {
      ...ovEntry.overlay,
      x: ovKf.x,
      y: ovKf.y,
      widthPct: ovKf.widthPct,
      rotation: ovKf.rotation,
      opacity: ovKf.opacity,
      mask: ovKf.mask
    };

    let overlaySource = ovEntry.source;
    let appliedOverlayWebgl = false;
    if (
      overlaySource &&
      colorGrader &&
      colorGrader.backend !== 'canvas2d' &&
      requiresCompositingWebgl(effectiveOverlay.chromaKey, effectiveOverlay.mask)
    ) {
      const ow = 'videoWidth' in overlaySource ? overlaySource.videoWidth || width : 'naturalWidth' in overlaySource ? overlaySource.naturalWidth || width : overlaySource.width || width;
      const oh = 'videoHeight' in overlaySource ? overlaySource.videoHeight || height : 'naturalHeight' in overlaySource ? overlaySource.naturalHeight || height : overlaySource.height || height;
      appliedOverlayWebgl = colorGrader.render({
        source: overlaySource,
        width: Math.min(width, Math.max(2, ow)),
        height: Math.min(height, Math.max(2, oh)),
        grade: globalColorGrade,
        chromaKey: effectiveOverlay.chromaKey,
        mask: effectiveOverlay.mask,
        bypassGrade: true,
        timeSec
      });
      if (appliedOverlayWebgl) {
        overlaySource = colorGrader.canvas;
      }
    }

    ctx.save();
    if (effectiveOverlay.blendMode && effectiveOverlay.blendMode !== 'normal') {
      ctx.globalCompositeOperation = blendModeToCanvasComposite(effectiveOverlay.blendMode);
      ctx.globalAlpha = Math.max(0, Math.min(100, effectiveOverlay.blendStrength ?? 100)) / 100;
    }
    if (!appliedOverlayWebgl && effectiveOverlay.mask && effectiveOverlay.mask.shape !== 'none' && !effectiveOverlay.mask.invert) {
      traceMaskPathOnCanvas(ctx, effectiveOverlay.mask, width, height);
      ctx.clip();
    }
    drawOverlayItemOnCanvas(
      ctx,
      effectiveOverlay,
      ovEntry.elapsedSec,
      width,
      height,
      overlaySource
    );
    ctx.restore();
  }

  // T1 Subtitles (multi-line & word-synced Polish styles)
  if (includeSubtitles && subtitles.length > 0) {
    const maxTextWidth = width * 0.84;

    for (const sub of subtitles) {
      const palette = getSubtitleStylePalette(sub.style, sub.color, sub.backgroundColor);
      const sizeRatio = Math.max(0.6, Math.min(2.2, (sub.fontSize || 22) / 22));
      const fontPx = Math.round(Math.min(width, height) * 0.038 * sizeRatio);
      const lineHeight = Math.round(fontPx * 1.32);
      const isWordSynced = isWordSyncedSubtitleStyle(sub.style);
      const rawElapsed = Math.max(0, timeSec - sub.timelineStart);
      const effectiveElapsed =
        settleSubtitleAnimation && rawElapsed < 0.08
          ? Math.min(0.45, sub.duration * 0.4)
          : rawElapsed;
      const subAnim = computeSubtitleAnimationState(sub, effectiveElapsed);
      const effectiveSubText =
        sub.animation === 'typewriter' && !isWordSynced
          ? sub.text.slice(0, subAnim.visibleCharsCount) +
            (subAnim.visibleCharsCount < sub.text.length ? '|' : '')
          : sub.text;

      ctx.save();
      ctx.font = `${palette.fontWeight} ${fontPx}px "Plus Jakarta Sans", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';

      const lines = wrapCanvasTextByWidth(ctx, effectiveSubText, maxTextWidth);
      if (lines.length === 0 || subAnim.opacity <= 0.01) {
        ctx.restore();
        continue;
      }

      const maxLineW = Math.max(...lines.map((l) => ctx.measureText(l).width));
      const padX = Math.round(fontPx * 0.72);
      const padY = Math.round(fontPx * 0.42);
      const boxW = Math.min(width * 0.92, maxLineW + padX * 2);
      const boxH = lines.length * lineHeight + padY * 1.5;
      const cy = Math.round(height * Math.max(0.08, Math.min(0.92, sub.positionY)));

      ctx.globalAlpha = ctx.globalAlpha * subAnim.opacity;
      if (subAnim.translateYPct !== 0 || subAnim.scale !== 1) {
        ctx.translate(width / 2, cy + (subAnim.translateYPct / 100) * fontPx * 2);
        ctx.scale(subAnim.scale, subAnim.scale);
        ctx.translate(-width / 2, -cy);
      }

      if (palette.backgroundColor !== 'transparent') {
        ctx.fillStyle = palette.backgroundColor;
        ctx.beginPath();
        ctx.roundRect((width - boxW) / 2, cy - boxH / 2, boxW, boxH, Math.round(fontPx * 0.42));
        ctx.fill();

        if (palette.borderColor) {
          ctx.strokeStyle = palette.borderColor;
          ctx.lineWidth = Math.max(1.5, Math.round(fontPx * 0.07));
          ctx.stroke();
        }
      }

      if (isWordSynced) {
        const activeWordIdx = computeKaraokeWordIndexForLayer(sub, timeSec);
        let globalWordCursor = 0;

        ctx.textAlign = 'left';
        const spaceW = ctx.measureText(' ').width;
        lines.forEach((line, idx) => {
          const words = line.split(/\s+/).filter(Boolean);
          const totalW = ctx.measureText(line).width;
          let cursorX = (width - totalW) / 2;
          const ly = cy - boxH / 2 + padY * 0.75 + fontPx * 0.95 + idx * lineHeight;

          for (let wi = 0; wi < words.length; wi++) {
            const word = words[wi];
            const isHighlighted = globalWordCursor === activeWordIdx;
            const isPast = globalWordCursor < activeWordIdx;
            const wordW = ctx.measureText(word).width;

            if (sub.style === 'youtube_block' && isHighlighted) {
              const bPadX = Math.round(fontPx * 0.22);
              ctx.save();
              ctx.fillStyle = '#FFD600';
              ctx.shadowColor = 'rgba(0,0,0,0.45)';
              ctx.shadowBlur = 4;
              ctx.beginPath();
              ctx.roundRect(
                cursorX - bPadX,
                ly - fontPx * 0.88,
                wordW + bPadX * 2,
                fontPx * 1.08,
                Math.round(fontPx * 0.2)
              );
              ctx.fill();
              ctx.restore();

              ctx.save();
              ctx.fillStyle = '#000000';
              ctx.shadowColor = 'transparent';
              ctx.fillText(word, cursorX, ly);
              ctx.restore();
            } else if (sub.style === 'tiktok_bounce' && isHighlighted) {
              ctx.save();
              const wordCenter = cursorX + wordW / 2;
              ctx.translate(wordCenter, ly - fontPx * 0.35);
              ctx.scale(1.16, 1.16);
              ctx.translate(-wordCenter, -(ly - fontPx * 0.35));
              ctx.lineWidth = Math.max(3, Math.round(fontPx * 0.16));
              ctx.lineJoin = 'round';
              ctx.strokeStyle = '#000000';
              ctx.strokeText(word, cursorX, ly);
              ctx.fillStyle = '#FFE600';
              ctx.shadowColor = 'rgba(0,0,0,0.95)';
              ctx.shadowBlur = 4;
              ctx.fillText(word, cursorX, ly);
              ctx.restore();
            } else if (sub.style === 'tiktok_bounce') {
              ctx.save();
              ctx.lineWidth = Math.max(2, Math.round(fontPx * 0.12));
              ctx.lineJoin = 'round';
              ctx.strokeStyle = 'rgba(0,0,0,0.85)';
              ctx.strokeText(word, cursorX, ly);
              ctx.fillStyle = isPast ? '#FFFFFF' : 'rgba(255,255,255,0.82)';
              ctx.fillText(word, cursorX, ly);
              ctx.restore();
            } else if (sub.style === 'reel_glow' && isHighlighted) {
              ctx.save();
              ctx.shadowColor = '#00F0FF';
              ctx.shadowBlur = 14;
              ctx.fillStyle = '#00F0FF';
              ctx.fillText(word, cursorX, ly);
              ctx.fillText(word, cursorX, ly);
              ctx.restore();
            } else {
              ctx.shadowColor = 'rgba(0,0,0,0.8)';
              ctx.shadowBlur = 4;
              ctx.fillStyle = isHighlighted
                ? palette.activeWordColor
                : isPast
                  ? '#FFFFFF'
                  : palette.textColor;
              ctx.fillText(word, cursorX, ly);
            }

            cursorX += wordW + spaceW;
            globalWordCursor++;
          }
        });
      } else {
        ctx.shadowColor = 'rgba(0, 0, 0, 0.88)';
        ctx.shadowBlur = sub.style === 'minimal' ? 8 : 4;
        ctx.shadowOffsetY = 2;

        lines.forEach((line, idx) => {
          const ly = cy - boxH / 2 + padY * 0.75 + fontPx * 0.95 + idx * lineHeight;
          if (palette.strokeColor) {
            ctx.lineWidth = Math.max(3, Math.round(fontPx * 0.16));
            ctx.lineJoin = 'round';
            ctx.strokeStyle = palette.strokeColor;
            ctx.strokeText(line, width / 2, ly, width * 0.88);
          }
          ctx.fillStyle = palette.textColor;
          ctx.fillText(line, width / 2, ly, width * 0.88);
        });
      }

      ctx.restore();
    }
  }

  // Letterbox bars
  if (includeLetterbox && letterbox !== 'none') {
    if (letterboxByAspect) {
      const targetRatio = letterbox === '2.39:1' ? 2.39 : 1.85;
      const currentRatio = width / height;
      if (targetRatio > currentRatio) {
        const activeH = width / targetRatio;
        const barH = Math.round((height - activeH) / 2);
        ctx.fillStyle = '#000000';
        ctx.fillRect(0, 0, width, barH);
        ctx.fillRect(0, height - barH, width, barH);
      }
    } else {
      const barRatio = letterbox === '2.39:1' ? 0.12 : 0.06;
      const barH = Math.round(height * barRatio);
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, width, barH);
      ctx.fillRect(0, height - barH, width, barH);
    }
  }

  // Watermark
  const trimmedWatermark = watermarkText?.trim();
  if (trimmedWatermark) {
    ctx.save();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.56)';
    ctx.textAlign = 'right';
    ctx.font = `600 ${Math.round(height * 0.022)}px "Plus Jakarta Sans", sans-serif`;
    ctx.fillText(trimmedWatermark, width - 24, 34);
    ctx.restore();
  }

  ctx.restore();
}
