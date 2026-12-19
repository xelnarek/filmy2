import React, { useRef, useState } from 'react';

interface DesktopPanelSplitterProps {
  label: string;
  onResizeDelta: (deltaPx: number) => void;
}

/**
 * Subtle hairline draggable vertical splitter between desktop studio panels.
 * Accessible via ArrowLeft/ArrowRight keyboard adjustments.
 */
export function DesktopPanelSplitter({ label, onResizeDelta }: DesktopPanelSplitterProps) {
  const [dragging, setDragging] = useState(false);
  const lastXRef = useRef(0);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    lastXRef.current = e.clientX;
    setDragging(true);
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    const dx = e.clientX - lastXRef.current;
    if (Math.abs(dx) >= 1) {
      lastXRef.current = e.clientX;
      onResizeDelta(dx);
    }
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    setDragging(false);
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => setDragging(false)}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          onResizeDelta(-16);
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          onResizeDelta(16);
        }
      }}
      title={label}
      className="hidden lg:flex w-1.5 -mx-0.5 shrink-0 cursor-col-resize items-center justify-center group focus:outline-none z-20"
    >
      <span
        className={`w-[2px] h-10 rounded-full transition-colors ${
          dragging
            ? 'bg-[#F1D3A0] h-16'
            : 'bg-white/[0.08] group-hover:bg-[#C7A16B]/75 group-focus-visible:bg-[#F1D3A0]'
        }`}
      />
    </div>
  );
}
