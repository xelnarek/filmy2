import { useEffect, useRef } from 'react';

interface PinchZoomOptions {
  ref: React.RefObject<HTMLElement | null>;
  zoom: number;
  minZoom?: number;
  maxZoom?: number;
  onZoomChange: (nextZoom: number) => void;
}

function getTouchDistance(t1: Touch, t2: Touch): number {
  return Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
}

/**
 * Two-finger pinch-to-zoom handler for the mobile timeline track area.
 * Leaves single-finger scrolling completely unaffected.
 */
export function usePinchZoom({
  ref,
  zoom,
  minZoom = 100,
  maxZoom = 300,
  onZoomChange
}: PinchZoomOptions) {
  const stateRef = useRef<{ startDist: number; startZoom: number } | null>(null);
  const zoomRef = useRef(zoom);
  const cbRef = useRef(onZoomChange);
  const pendingZoomRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  zoomRef.current = zoom;
  cbRef.current = onZoomChange;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    const flushPendingZoom = () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      const next = pendingZoomRef.current;
      pendingZoomRef.current = null;
      if (next !== null && next !== zoomRef.current) {
        cbRef.current(next);
      }
    };

    const scheduleZoom = (next: number) => {
      pendingZoomRef.current = next;
      if (rafRef.current !== null) return;
      // Coalesce high-frequency touchmove events into at most one React update per frame.
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null;
        const scheduled = pendingZoomRef.current;
        pendingZoomRef.current = null;
        if (scheduled !== null && scheduled !== zoomRef.current) {
          cbRef.current(scheduled);
        }
      });
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        const dist = getTouchDistance(e.touches[0], e.touches[1]);
        if (dist > 10) {
          stateRef.current = { startDist: dist, startZoom: zoomRef.current };
        }
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      const st = stateRef.current;
      if (!st || e.touches.length !== 2) return;
      const dist = getTouchDistance(e.touches[0], e.touches[1]);
      if (dist <= 10) return;
      e.preventDefault();
      const rawNext = st.startZoom * (dist / st.startDist);
      const clamped = Math.round(Math.max(minZoom, Math.min(maxZoom, rawNext)) / 5) * 5;
      const latestZoom = pendingZoomRef.current ?? zoomRef.current;
      if (clamped !== latestZoom) scheduleZoom(clamped);
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) {
        stateRef.current = null;
        flushPendingZoom();
      }
    };

    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', onTouchEnd, { passive: true });

    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
      stateRef.current = null;
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      pendingZoomRef.current = null;
    };
  }, [ref, minZoom, maxZoom]);
}
