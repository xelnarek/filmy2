import React, { useSyncExternalStore } from 'react';
import { Loader2 } from 'lucide-react';
import type { MediaClip } from '../../types/project';
import {
  getProxyEntry,
  getProxySnapshotVersion,
  shouldGenerateProxy,
  subscribeProxyStore
} from '../../core/proxyManager';

interface ProxyStatusBadgeProps {
  clip: MediaClip;
  useProxy: boolean;
  className?: string;
}

/**
 * Compact thumbnail badge indicating whether preview plays a lightweight Proxy
 * copy or the Original source file. Export always uses the original 4K file.
 */
export function ProxyStatusBadge({
  clip,
  useProxy,
  className = ''
}: ProxyStatusBadgeProps) {
  useSyncExternalStore(
    subscribeProxyStore,
    getProxySnapshotVersion,
    getProxySnapshotVersion
  );

  if (clip.type !== 'video') return null;

  const entry = getProxyEntry(clip.id);
  const eligible = shouldGenerateProxy(clip);

  if (useProxy && entry.status === 'ready' && entry.proxyUrl) {
    return (
      <span
        title="Podgląd używa lekkiej kopii Proxy. Eksport MP4 zawsze korzysta z oryginału."
        className={`inline-flex items-center px-1.5 py-0.5 rounded bg-[#C7A16B]/20 border border-[#C7A16B]/45 text-[9px] font-semibold tracking-wide text-[#F1D3A0] backdrop-blur-sm pointer-events-none ${className}`}
      >
        Proxy
      </span>
    );
  }

  if (useProxy && eligible && (entry.status === 'generating' || entry.status === 'queued')) {
    return (
      <span
        title="Tworzenie lekkiej kopii roboczej Proxy w tle…"
        className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-black/75 border border-white/15 text-[9px] font-medium text-[#E2E8F0] backdrop-blur-sm pointer-events-none ${className}`}
      >
        <Loader2 className="w-2.5 h-2.5 animate-spin text-[#F1D3A0]" />
        <span>Proxy…</span>
      </span>
    );
  }

  return (
    <span
      title={
        eligible && useProxy && entry.status === 'error'
          ? entry.error || 'Proxy niedostępne — podgląd korzysta z oryginału.'
          : 'Podgląd i eksport korzystają z oryginalnego pliku źródłowego.'
      }
      className={`inline-flex items-center px-1.5 py-0.5 rounded bg-black/70 border border-white/10 text-[9px] font-medium text-[#B4BECC] backdrop-blur-sm pointer-events-none ${className}`}
    >
      Oryginał
    </span>
  );
}
