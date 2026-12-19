import { useEffect, useRef } from 'react';

export interface TimelineShortcutsOptions {
  totalDuration: number;
  targetFps: number;
  currentTime: number;
  selectedItemId: string | null;
  selectedOverlayId: string | null;
  timelineZoom: number;
  onTogglePlay: () => void;
  onSetPlaying: (playing: boolean) => void;
  onSeek: (timeSec: number) => void;
  onSplit: () => void;
  onTrimStart: () => void;
  onTrimEnd: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onZoomChange: (nextZoom: number) => void;
  onUndo?: () => void;
  onRedo?: () => void;
}

/**
 * Desktop editor keyboard shortcuts with J/K/L shuttle scrub, S / Ctrl+B split,
 * +/- zoom, ArrowLeft/Right ±1 frame (Shift ±10 frames), Q/W trim, Delete, Ctrl+D.
 * Safely ignores keystrokes inside inputs, textareas, selects, and contentEditable elements.
 */
export function useTimelineShortcuts({
  totalDuration,
  targetFps,
  currentTime,
  selectedItemId,
  selectedOverlayId,
  timelineZoom,
  onTogglePlay,
  onSetPlaying,
  onSeek,
  onSplit,
  onTrimStart,
  onTrimEnd,
  onDuplicate,
  onDelete,
  onZoomChange,
  onUndo,
  onRedo
}: TimelineShortcutsOptions) {
  const shuttleRateRef = useRef<number>(0); // -4, -2, -1, 0, 1, 2, 4
  const shuttleRafRef = useRef<number | null>(null);
  const shuttleLastRef = useRef<number>(0);
  const currentTimeRef = useRef<number>(currentTime);
  const totalDurationRef = useRef<number>(totalDuration);

  currentTimeRef.current = currentTime;
  totalDurationRef.current = totalDuration;

  const stopShuttle = () => {
    shuttleRateRef.current = 0;
    if (shuttleRafRef.current !== null) {
      cancelAnimationFrame(shuttleRafRef.current);
      shuttleRafRef.current = null;
    }
  };

  const startShuttleLoop = (rate: number) => {
    shuttleRateRef.current = rate;
    onSetPlaying(false);
    if (shuttleRafRef.current !== null) return;

    shuttleLastRef.current = performance.now();
    const tick = (now: number) => {
      const r = shuttleRateRef.current;
      if (r === 0 || totalDurationRef.current <= 0) {
        shuttleRafRef.current = null;
        return;
      }
      const dt = Math.min(0.1, (now - shuttleLastRef.current) / 1000);
      shuttleLastRef.current = now;
      const next = currentTimeRef.current + dt * r;
      if (next <= 0) {
        onSeek(0);
        stopShuttle();
        return;
      }
      if (next >= totalDurationRef.current) {
        onSeek(totalDurationRef.current);
        stopShuttle();
        return;
      }
      onSeek(next);
      shuttleRafRef.current = requestAnimationFrame(tick);
    };
    shuttleRafRef.current = requestAnimationFrame(tick);
  };

  useEffect(() => {
    return () => {
      stopShuttle();
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      const key = e.key.toLowerCase();
      const mod = e.ctrlKey || e.metaKey;

      if (e.code === 'Space') {
        e.preventDefault();
        stopShuttle();
        if (totalDuration > 0) onTogglePlay();
      } else if (key === 'k') {
        e.preventDefault();
        if (shuttleRateRef.current !== 0) {
          stopShuttle();
          onSetPlaying(false);
        } else {
          onSetPlaying(false);
        }
      } else if (key === 'j' && !mod) {
        e.preventDefault();
        if (totalDuration <= 0) return;
        const cur = shuttleRateRef.current;
        const nextRate = cur === -1 ? -2 : cur <= -2 ? -4 : -1;
        startShuttleLoop(nextRate);
      } else if (key === 'l' && !mod) {
        e.preventDefault();
        if (totalDuration <= 0) return;
        const cur = shuttleRateRef.current;
        const nextRate = cur === 1 ? 2 : cur >= 2 ? 4 : 1;
        startShuttleLoop(nextRate);
      } else if ((key === 's' && !mod) || (mod && key === 'b')) {
        e.preventDefault();
        stopShuttle();
        onSplit();
      } else if (key === 'q' && !mod) {
        e.preventDefault();
        onTrimStart();
      } else if (key === 'w' && !mod) {
        e.preventDefault();
        onTrimEnd();
      } else if (key === 'home') {
        e.preventDefault();
        stopShuttle();
        onSeek(0);
      } else if (key === 'end') {
        e.preventDefault();
        stopShuttle();
        onSeek(totalDuration);
      } else if (mod && key === 'd') {
        if (selectedOverlayId || selectedItemId) {
          e.preventDefault();
          onDuplicate();
        }
      } else if (mod && !e.shiftKey && key === 'z' && onUndo) {
        e.preventDefault();
        onUndo();
      } else if (((mod && key === 'y') || (mod && e.shiftKey && key === 'z')) && onRedo) {
        e.preventDefault();
        onRedo();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedOverlayId || selectedItemId) {
          e.preventDefault();
          onDelete();
        }
      } else if ((e.key === '+' || e.key === '=') && !mod) {
        e.preventDefault();
        onZoomChange(Math.min(300, timelineZoom + 25));
      } else if ((e.key === '-' || e.key === '_') && !mod) {
        e.preventDefault();
        onZoomChange(Math.max(100, timelineZoom - 25));
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        stopShuttle();
        const fps = Math.max(1, targetFps || 30);
        const stepFrames = e.shiftKey ? 10 : 1;
        onSeek(currentTime - stepFrames / fps);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        stopShuttle();
        const fps = Math.max(1, targetFps || 30);
        const stepFrames = e.shiftKey ? 10 : 1;
        onSeek(currentTime + stepFrames / fps);
      }
    };

    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    totalDuration,
    targetFps,
    currentTime,
    selectedItemId,
    selectedOverlayId,
    timelineZoom,
    onTogglePlay,
    onSetPlaying,
    onSeek,
    onSplit,
    onTrimStart,
    onTrimEnd,
    onDuplicate,
    onDelete,
    onZoomChange,
    onUndo,
    onRedo
  ]);
}
