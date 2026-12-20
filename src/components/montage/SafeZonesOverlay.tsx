import React from 'react';
import type { AspectRatioMode } from '../../types/project';

interface SafeZonesOverlayProps {
  aspectMode: AspectRatioMode;
}

/**
 * Preview-only safe area guides (never baked into video export).
 * - 9:16: areas typically covered by TikTok / Reels / Shorts UI
 * - 16:9 / 1:1 / 4:3: 95% action-safe and 90% title-safe frames
 */
export function SafeZonesOverlay({ aspectMode }: SafeZonesOverlayProps) {
  if (aspectMode === '9:16') {
    return (
      <div
        aria-hidden="true"
        data-testid="safe-zones-overlay"
        className="absolute inset-0 z-[45] pointer-events-none select-none overflow-hidden"
      >
        {/* Top bar (status + Following/For You tabs) */}
        <div className="absolute top-0 inset-x-0 h-[10%] bg-amber-500/12 border-b border-dashed border-amber-300/65 flex items-end justify-center pb-0.5">
          <span className="text-[9px] font-mono uppercase tracking-wider text-amber-200/90 drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)]">
            Strefa UI (góra)
          </span>
        </div>

        {/* Right action rail (like, comment, share, audio disc) */}
        <div className="absolute right-0 top-[38%] bottom-[22%] w-[16%] bg-rose-500/12 border-l border-y border-dashed border-rose-300/65 flex items-center justify-center">
          <span className="text-[8px] font-mono uppercase tracking-wider text-rose-200/90 -rotate-90 whitespace-nowrap drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)]">
            Ikony Reels/TT
          </span>
        </div>

        {/* Bottom caption, username, music ticker & navigation */}
        <div className="absolute bottom-0 inset-x-0 h-[22%] bg-rose-500/14 border-t border-dashed border-rose-300/70 flex items-start justify-start pt-1 px-2">
          <span className="text-[9px] font-mono uppercase tracking-wider text-rose-200/95 drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)]">
            Opis / UI TikTok · Reels · Shorts
          </span>
        </div>

        {/* Inner safe frame */}
        <div className="absolute top-[10%] bottom-[22%] left-[4%] right-[16%] border border-[#D6A75F]/55 rounded-sm">
          <span className="absolute top-1 left-1 text-[8px] font-mono uppercase tracking-wider text-[#F4CC86]/90 drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)]">
            Bezpieczne pole
          </span>
        </div>
      </div>
    );
  }

  return (
    <div
      aria-hidden="true"
      data-testid="safe-zones-overlay"
      className="absolute inset-0 z-[45] pointer-events-none select-none overflow-hidden"
    >
      {/* 95% Action Safe */}
      <div className="absolute inset-[2.5%] border border-dashed border-amber-300/55">
        <span className="absolute top-1 right-1.5 text-[9px] font-mono tabular-nums text-amber-200/90 drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)]">
          Akcja 95%
        </span>
      </div>

      {/* 90% Title Safe */}
      <div className="absolute inset-[5%] border border-dashed border-[#D6A75F]/75">
        <span className="absolute bottom-1 left-1.5 text-[9px] font-mono tabular-nums text-[#F4CC86]/95 drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)]">
          Tekst 90%
        </span>
      </div>

      {/* Subtle center crosshair */}
      <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-5 h-px bg-white/35" />
      <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 h-5 w-px bg-white/35" />
    </div>
  );
}
