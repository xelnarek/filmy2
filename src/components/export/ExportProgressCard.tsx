import React from 'react';
import { X, Cpu, HardDrive, Zap } from 'lucide-react';
import {
  formatEtaPl,
  type ExportTelemetry
} from '../../core/export/exportProfiles';
import { formatAccelerationLabelPl } from '../../core/export/mp4Encoder';

interface ExportProgressCardProps {
  telemetry: ExportTelemetry;
  onCancel: () => void;
}

function formatWrittenMb(bytes: number | undefined): string {
  if (!bytes || bytes <= 0) return '—';
  const mb = bytes / (1024 * 1024);
  if (mb >= 10) return `${mb.toFixed(1)} MB`;
  if (mb >= 1) return `${mb.toFixed(2)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function ExportProgressCard({ telemetry, onCancel }: ExportProgressCardProps) {
  const pct = Math.max(0, Math.min(100, Math.round(telemetry.pct)));
  const fpsLabel =
    telemetry.renderFps && Number.isFinite(telemetry.renderFps)
      ? `${telemetry.renderFps.toFixed(1)} FPS`
      : '—';
  const etaLabel = formatEtaPl(telemetry.etaSeconds);
  const sizeLabel = formatWrittenMb(telemetry.bytesWritten);
  const isOpfs = telemetry.fastStartMode === 'opfs-stream';

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row gap-4 items-stretch sm:items-center">
        {/* Live frame preview updated every 0.5–1 s */}
        <div className="w-full sm:w-40 aspect-video sm:aspect-auto sm:h-24 shrink-0 rounded-xl bg-[#0a0c0e] border border-white/[0.06] overflow-hidden flex items-center justify-center relative">
          {telemetry.previewDataUrl ? (
            <img
              src={telemetry.previewDataUrl}
              alt="Podgląd aktualnie renderowanej klatki"
              className="w-full h-full object-contain bg-black"
            />
          ) : (
            <span className="text-[11px] text-[#7B8696] px-2 text-center">
              Przygotowanie klatki…
            </span>
          )}
        </div>

        <div className="flex-1 min-w-0 space-y-2.5">
          <div className="flex items-center justify-between gap-3">
            <span className="text-sm font-semibold text-white truncate">
              {telemetry.statusLabel || 'Renderowanie wideo…'}
            </span>
            <span className="text-base font-mono tabular-nums font-bold text-[#F4CC86] shrink-0">
              {pct}%
            </span>
          </div>

          <div
            role="progressbar"
            aria-valuenow={pct}
            aria-valuemin={0}
            aria-valuemax={100}
            className="h-2.5 w-full rounded-full bg-[#0a0c0e] overflow-hidden"
          >
            <div
              className="h-full bg-[#D6A75F] transition-[width] duration-150 ease-out"
              style={{ width: `${pct}%` }}
            />
          </div>

          {/* Flat typographic telemetry row — no pill clutter */}
          <div className="grid grid-cols-3 gap-x-3 gap-y-1.5 pt-0.5 text-[11px]">
            <div className="min-w-0">
              <div className="text-[#7B8696]">Prędkość</div>
              <div className="font-mono tabular-nums font-semibold text-[#F5F7FA] truncate">
                {fpsLabel}
              </div>
            </div>
            <div className="min-w-0">
              <div className="text-[#7B8696]">Pozostało</div>
              <div className="font-mono tabular-nums font-semibold text-[#F5F7FA] truncate">
                {etaLabel}
              </div>
            </div>
            <div className="min-w-0">
              <div className="text-[#7B8696]">
                {isOpfs ? 'Zapisano' : 'Rozmiar (~)'}
              </div>
              <div className="font-mono tabular-nums font-semibold text-[#F5F7FA] truncate">
                {sizeLabel}
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-white/[0.06]">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#A9B3C1]">
          {telemetry.acceleration && (
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              {telemetry.acceleration === 'remux' ? (
                <Zap className="w-3.5 h-3.5 text-[#F4CC86]" />
              ) : (
                <Cpu className="w-3.5 h-3.5 text-[#D6A75F]" />
              )}
              <span>{formatAccelerationLabelPl(telemetry.acceleration)}</span>
            </span>
          )}
          {telemetry.fastStartMode && (
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <HardDrive className="w-3.5 h-3.5 text-[#7B8696]" />
              <span>
                {isOpfs ? 'Strumień OPFS (fMP4)' : 'Fast-Start w pamięci (moov z przodu)'}
              </span>
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={onCancel}
          className="px-4 min-h-[44px] rounded-xl bg-[#1b2025] hover:bg-rose-500/15 border border-white/[0.06] hover:border-rose-500/35 text-xs font-semibold text-rose-300 flex items-center justify-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap"
        >
          <X className="w-3.5 h-3.5" />
          <span>Anuluj</span>
        </button>
      </div>
    </div>
  );
}
