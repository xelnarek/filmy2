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
  zoomRef.current = zoom;
  cbRef.current = onZoomChange;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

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
      if (clamped !== zoomRef.current) {
        cbRef.current(clamped);
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) {
        stateRef.current = null;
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
    };
  }, [ref, minZoom, maxZoom]);
}
