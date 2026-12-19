import type { CardOverlay, OverlayItem } from '../types/project.ts';
import {
  STICKER_PRESETS,
  computeCardAnimationState,
  computeOverlayVisualState
} from './overlayTemplates.ts';

export type Canvas2DContextLike = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
export type DrawableVisualSource =
  | ImageBitmap
  | OffscreenCanvas
  | HTMLCanvasElement
  | HTMLImageElement
  | HTMLVideoElement;

function measureSourceSize(
  sourceEl: DrawableVisualSource
): { srcW: number; srcH: number } {
  if ('videoWidth' in sourceEl) {
    return {
      srcW: sourceEl.videoWidth || 1280,
      srcH: sourceEl.videoHeight || 720
    };
  }
  if ('naturalWidth' in sourceEl) {
    return {
      srcW: sourceEl.naturalWidth || 1280,
      srcH: sourceEl.naturalHeight || 720
    };
  }
  return {
    srcW: sourceEl.width || 1280,
    srcH: sourceEl.height || 720
  };
}

/**
 * Draws an animated Intro or Outro card onto Canvas2D, matching the React Preview stage.
 */
export function drawAnimatedCardOnCanvas(
  ctx: Canvas2DContextLike,
  card: CardOverlay,
  elapsedSec: number,
  width: number,
  height: number
): void {
  const metrics = computeCardAnimationState(card, elapsedSec);
  const accent = card.accentColor || '#2DD4DF';
  const style = card.templateStyle || 'minimal';
  const minDim = Math.min(width, height);

  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, metrics.opacity));
  ctx.fillStyle = card.backgroundColor || 'rgba(11, 13, 18, 0.78)';
  ctx.fillRect(0, 0, width, height);

  if (style === 'neon_burst' || style === 'tiktok_hook') {
    const glow = ctx.createRadialGradient(
      width / 2,
      height / 2,
      minDim * 0.05,
      width / 2,
      height / 2,
      minDim * 0.55
    );
    glow.addColorStop(0, style === 'tiktok_hook' ? `${accent}30` : `${accent}44`);
    glow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, width, height);
  }

  ctx.translate(width / 2, height / 2 + (metrics.translateYPct / 100) * height);
  ctx.scale(metrics.scale, metrics.scale);

  if (style === 'editorial_card') {
    const cardW = Math.min(width * 0.8, minDim * 1.15);
    const cardH = Math.min(height * 0.44, minDim * 0.52);
    ctx.fillStyle = 'rgba(15, 18, 25, 0.88)';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = Math.max(2, minDim * 0.003);
    ctx.beginPath();
    ctx.roundRect(-cardW / 2, -cardH / 2, cardW, cardH, minDim * 0.028);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = accent;
    ctx.fillRect(-cardW / 2, -cardH / 2 + minDim * 0.04, Math.max(4, minDim * 0.008), cardH - minDim * 0.08);
  } else if (style === 'glass_badge') {
    const cardW = Math.min(width * 0.82, minDim * 1.18);
    const cardH = Math.min(height * 0.46, minDim * 0.54);
    ctx.fillStyle = 'rgba(18, 25, 38, 0.78)';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.24)';
    ctx.lineWidth = Math.max(1.5, minDim * 0.0028);
    ctx.beginPath();
    ctx.roundRect(-cardW / 2, -cardH / 2, cardW, cardH, minDim * 0.055);
    ctx.fill();
    ctx.stroke();

    const pillW = Math.min(cardW * 0.28, minDim * 0.18) * metrics.accentLineProgress;
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.roundRect(-pillW / 2, -cardH / 2 + minDim * 0.032, pillW, Math.max(3, minDim * 0.007), 99);
    ctx.fill();
  } else if (style === 'cinema_bar') {
    const lineW = width * 0.34 * metrics.accentLineProgress;
    ctx.fillStyle = accent;
    ctx.fillRect(-lineW / 2, -minDim * 0.14, lineW, Math.max(2, minDim * 0.004));
    ctx.fillRect(-lineW / 2, minDim * 0.13, lineW, Math.max(2, minDim * 0.004));
  } else if (style === 'tiktok_hook') {
    const pillW = Math.round(minDim * 0.24);
    const pillH = Math.round(minDim * 0.048);
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.roundRect(-pillW / 2, -minDim * 0.145, pillW, pillH, pillH / 2);
    ctx.fill();
    ctx.fillStyle = '#07090D';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `900 ${Math.round(minDim * 0.023)}px "Plus Jakarta Sans", sans-serif`;
    ctx.fillText('UWAGA', 0, -minDim * 0.145 + pillH / 2 + 1);
  }

  const rawText = card.text || '';
  const displayText =
    card.animation === 'typewriter'
      ? rawText.slice(0, metrics.visibleCharsCount) +
        (metrics.visibleCharsCount < rawText.length ? '|' : '')
      : rawText;

  const titleY = card.subtitle ? -minDim * 0.036 : 0;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `800 ${Math.round(minDim * 0.072)}px "Plus Jakarta Sans", sans-serif`;
  if (style === 'tiktok_hook') {
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(4, minDim * 0.01);
    ctx.strokeStyle = '#000000';
    ctx.strokeText(displayText, 0, titleY, width * 0.84);
  }
  ctx.fillStyle = '#FFFFFF';
  ctx.shadowColor = 'rgba(0, 0, 0, 0.65)';
  ctx.shadowBlur = 14;
  ctx.fillText(displayText, 0, titleY, width * 0.82);

  if (style === 'neon_burst' || style === 'minimal' || style === 'split_accent') {
    const targetSpan = style === 'split_accent' ? Math.min(width * 0.44, minDim * 0.6) : Math.min(width * 0.28, minDim * 0.42);
    const barW = targetSpan * metrics.accentLineProgress;
    ctx.shadowBlur = 0;
    ctx.fillStyle = accent;
    ctx.fillRect(-barW / 2, minDim * 0.018, barW, Math.max(2, minDim * (style === 'split_accent' ? 0.0055 : 0.0045)));
  }

  if (card.subtitle) {
    ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
    ctx.shadowBlur = 8;
    ctx.fillStyle = style === 'tiktok_hook' ? '#F8FAFC' : accent;
    ctx.font = `600 ${Math.round(minDim * 0.034)}px "Plus Jakarta Sans", sans-serif`;
    ctx.fillText(card.subtitle, 0, minDim * 0.074, width * 0.78);
  }

  ctx.restore();
}

/**
 * Draws a V2 OverlayItem (PiP, B-roll, Lower-Third, or Vector Sticker) onto Canvas2D.
 */
export function drawOverlayItemOnCanvas(
  ctx: Canvas2DContextLike,
  overlay: OverlayItem,
  elapsedSec: number,
  width: number,
  height: number,
  sourceEl?: DrawableVisualSource
): void {
  const visual = computeOverlayVisualState(overlay, elapsedSec);
  if (visual.opacity <= 0.01) return;

  const minDim = Math.min(width, height);
  const cx = overlay.x * width + (visual.translateXPct / 100) * width * 0.25;
  const cy = overlay.y * height + (visual.translateYPct / 100) * height * 0.25;

  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, visual.opacity));
  ctx.translate(cx, cy);
  if (overlay.rotation) {
    ctx.rotate((overlay.rotation * Math.PI) / 180);
  }
  ctx.scale(visual.scale, visual.scale);

  if (overlay.kind === 'pip' || overlay.kind === 'broll') {
    if (!sourceEl) {
      ctx.restore();
      return;
    }
    const { srcW, srcH } = measureSourceSize(sourceEl);
    const isFullBroll = overlay.kind === 'broll' && overlay.widthPct >= 0.94;
    const targetW = isFullBroll ? width : width * Math.max(0.12, Math.min(1, overlay.widthPct));
    const targetH = isFullBroll ? height : targetW * (srcH / Math.max(1, srcW));
    const radius = isFullBroll ? 0 : Math.min(targetW * 0.25, overlay.borderRadius * (minDim / 540));

    ctx.save();
    if (!isFullBroll) {
      ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
      ctx.shadowBlur = Math.round(minDim * 0.03);
      ctx.shadowOffsetY = Math.round(minDim * 0.01);
    }
    ctx.beginPath();
    ctx.roundRect(-targetW / 2, -targetH / 2, targetW, targetH, radius);
    ctx.clip();

    // Draw source cover inside target rectangle
    const coverScale = Math.max(targetW / srcW, targetH / srcH);
    const dw = srcW * coverScale;
    const dh = srcH * coverScale;
    ctx.drawImage(sourceEl, -dw / 2, -dh / 2, dw, dh);
    ctx.restore();

    if (!isFullBroll && overlay.borderColor && overlay.borderColor !== 'transparent') {
      ctx.beginPath();
      ctx.roundRect(-targetW / 2, -targetH / 2, targetW, targetH, radius);
      ctx.strokeStyle = overlay.borderColor;
      ctx.lineWidth = Math.max(2, minDim * 0.0045);
      ctx.stroke();
    }

    ctx.restore();
    return;
  }

  if (overlay.kind === 'lower_third') {
    const title = (overlay.titleText || overlay.name || 'Tytuł').trim();
    const subtitle = (overlay.subtitleText || '').trim();
    const accent = overlay.accentColor || '#00C2CB';
    const variant = overlay.lowerThirdVariant || 'modern_bar';
    const titleFontPx = Math.round(minDim * 0.042);
    const subFontPx = Math.round(minDim * 0.026);
    const padX = Math.round(minDim * 0.032);
    const padY = Math.round(minDim * 0.022);
    const stripeW = Math.max(4, Math.round(minDim * 0.008));

    ctx.font = `700 ${titleFontPx}px "Plus Jakarta Sans", sans-serif`;
    const titleW = ctx.measureText(title).width;
    ctx.font = `500 ${subFontPx}px "Plus Jakarta Sans", sans-serif`;
    const subW = subtitle ? ctx.measureText(subtitle).width : 0;

    const minBoxW = width * Math.max(0.24, Math.min(0.86, overlay.widthPct));
    const boxW = Math.min(width * 0.9, Math.max(minBoxW, Math.max(titleW, subW) + padX * 2 + stripeW));
    const boxH = padY * 2 + titleFontPx + (subtitle ? subFontPx + minDim * 0.014 : 0);
    const radius = variant === 'glass_pill' ? boxH / 2 : Math.round(minDim * 0.018);

    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
    ctx.shadowBlur = Math.round(minDim * 0.025);
    ctx.fillStyle =
      variant === 'glass_pill'
        ? 'rgba(15, 20, 28, 0.84)'
        : variant === 'editorial_tag'
          ? 'rgba(11, 13, 18, 0.9)'
          : 'rgba(12, 15, 22, 0.88)';
    ctx.beginPath();
    ctx.roundRect(-boxW / 2, -boxH / 2, boxW, boxH, radius);
    ctx.fill();
    ctx.shadowBlur = 0;

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = Math.max(1.5, minDim * 0.0025);
    ctx.stroke();

    if (variant === 'editorial_tag') {
      ctx.fillStyle = accent;
      ctx.fillRect(-boxW / 2 + padX * 0.5, -boxH / 2, Math.min(boxW * 0.35, minDim * 0.16), Math.max(3, minDim * 0.005));
    } else if (variant !== 'glass_pill') {
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.roundRect(-boxW / 2 + minDim * 0.01, -boxH / 2 + minDim * 0.012, stripeW, boxH - minDim * 0.024, stripeW / 2);
      ctx.fill();
    }

    const textX = -boxW / 2 + padX + (variant === 'modern_bar' ? stripeW : 0);
    const titleY = subtitle ? -boxH / 2 + padY + titleFontPx * 0.48 : 0;

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${titleFontPx}px "Plus Jakarta Sans", sans-serif`;
    ctx.fillText(title, textX, titleY, boxW - padX * 2 - stripeW);

    if (subtitle) {
      ctx.fillStyle = variant === 'editorial_tag' ? '#CBD5E1' : accent;
      ctx.font = `500 ${subFontPx}px "Plus Jakarta Sans", sans-serif`;
      ctx.fillText(
        subtitle,
        textX,
        titleY + titleFontPx * 0.68 + subFontPx * 0.45,
        boxW - padX * 2 - stripeW
      );
    }
    ctx.restore();
    ctx.restore();
    return;
  }

  // Vector Sticker Badge
  const preset =
    STICKER_PRESETS.find((p) => p.id === overlay.stickerId) || STICKER_PRESETS[0];
  const label = (overlay.stickerLabel || preset.label || overlay.name).toUpperCase();
  const fontPx = Math.round(minDim * 0.036 * Math.max(0.75, overlay.widthPct / 0.2));
  ctx.font = `800 ${fontPx}px "Plus Jakarta Sans", sans-serif`;
  const textW = ctx.measureText(label).width;
  const padX = Math.round(fontPx * 0.85);
  const padY = Math.round(fontPx * 0.45);
  const dotSpace = preset.id === 'rec_badge' ? fontPx * 0.75 : 0;
  const pillW = Math.min(width * 0.8, textW + padX * 2 + dotSpace);
  const pillH = fontPx + padY * 2;

  ctx.shadowColor = 'rgba(0, 0, 0, 0.5)';
  ctx.shadowBlur = Math.round(minDim * 0.02);
  ctx.fillStyle = preset.bgColor;
  ctx.beginPath();
  ctx.roundRect(-pillW / 2, -pillH / 2, pillW, pillH, Math.min(pillH / 2, overlay.borderRadius || pillH / 2));
  ctx.fill();
  ctx.shadowBlur = 0;

  ctx.strokeStyle = overlay.accentColor || preset.accentColor;
  ctx.lineWidth = Math.max(1.5, minDim * 0.003);
  ctx.stroke();

  if (preset.id === 'rec_badge') {
    ctx.fillStyle = '#EF4444';
    ctx.beginPath();
    ctx.arc(-pillW / 2 + padX * 0.85, 0, fontPx * 0.24, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.fillStyle = preset.textColor;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, dotSpace * 0.45, fontPx * 0.04, pillW - padX);
  ctx.restore();
}
