import React, { useEffect, useRef, useState } from 'react';
import {
  getWaveformEntry,
  resampleCachedPeaks,
  subscribeWaveformCache,
  type WaveformEntry
} from '../../core/waveformCache';

interface WaveformCanvasProps {
  /** Cache key returned by buildWaveformKey(). */
  waveformKey: string;
  /** Visible normalized slice inside the source clip [0..1]. */
  startRatio?: number;
  endRatio?: number;
  /** Bar fill color. */
  color?: string;
  /** Alignment mode: 'center' for A1/A2 tracks, 'bottom' for V1 video clips. */
  align?: 'center' | 'bottom';
  /** Optional fade-in/fade-out seconds relative to displayed clip duration. */
  fadeInSec?: number;
  fadeOutSec?: number;
  durationSec?: number;
  className?: string;
}

/**
 * Lightweight DPR-aware <canvas> waveform renderer consuming pre-computed peak buckets
 * from waveformCache. Never re-decodes audio when zooming or scrubbing.
 */
export function WaveformCanvas({
  waveformKey,
  startRatio = 0,
  endRatio = 1,
  color = '#2DD4DF',
  align = 'center',
  fadeInSec = 0,
  fadeOutSec = 0,
  durationSec = 0,
  className = ''
}: WaveformCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [entry, setEntry] = useState<WaveformEntry>(() => getWaveformEntry(waveformKey));

  useEffect(() => {
    setEntry(getWaveformEntry(waveformKey));
    return subscribeWaveformCache(() => {
      const next = getWaveformEntry(waveformKey);
      setEntry((prev) =>
        prev.status === next.status && prev.peaks === next.peaks ? prev : next
      );
    });
  }, [waveformKey]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () => {
      const w = Math.floor(el.clientWidth);
      const h = Math.floor(el.clientHeight);
      setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || size.w <= 0 || size.h <= 0) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const targetW = Math.round(size.w * dpr);
    const targetH = Math.round(size.h * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.w, size.h);

    if (entry.status !== 'ready' || entry.peaks.length === 0) return;

    const barWidth = 2;
    const barGap = 1.5;
    const step = barWidth + barGap;
    const count = Math.max(4, Math.min(280, Math.floor(size.w / step)));
    const bins = resampleCachedPeaks(entry.peaks, startRatio, endRatio, count);

    const safeDur = Math.max(0.05, durationSec || 0);
    const fiRatio = fadeInSec > 0.04 && durationSec > 0 ? Math.min(0.45, fadeInSec / safeDur) : 0;
    const foRatio = fadeOutSec > 0.04 && durationSec > 0 ? Math.min(0.45, fadeOutSec / safeDur) : 0;

    ctx.fillStyle = color;
    const maxBarH = Math.max(2, size.h - 2);
    for (let i = 0; i < count; i++) {
      const posRatio = count > 1 ? i / (count - 1) : 0;
      let env = 1;
      if (fiRatio > 0 && posRatio < fiRatio) {
        env = Math.min(env, posRatio / fiRatio);
      }
      if (foRatio > 0 && posRatio > 1 - foRatio) {
        env = Math.min(env, (1 - posRatio) / foRatio);
      }
      const amp = bins[i] * Math.max(0.1, env);
      const h = Math.max(2, amp * maxBarH);
      const x = (i / count) * size.w;
      const y = align === 'bottom' ? size.h - h : (size.h - h) / 2;
      ctx.globalAlpha = 0.25 + amp * 0.65;
      ctx.fillRect(x, y, Math.min(barWidth, size.w - x), h);
    }
    ctx.globalAlpha = 1;
  }, [entry, size.w, size.h, startRatio, endRatio, color, align, fadeInSec, fadeOutSec, durationSec]);

  return (
    <div ref={containerRef} aria-hidden="true" className={`relative overflow-hidden ${className}`}>
      {entry.status === 'loading' && (
        <div className="absolute inset-x-0 bottom-0 h-full bg-gradient-to-r from-transparent via-white/10 to-transparent animate-pulse" />
      )}
      <canvas ref={canvasRef} className="w-full h-full block" />
    </div>
  );
}
