import React, { useMemo, useState } from 'react';
import { Film, Layers, Palette, Plus, Music, Type, Mic, Search, PanelLeftClose } from 'lucide-react';
import type {
  AudioTrackItem,
  ColorAdjustments,
  ColorGradePreset,
  LutMetadata,
  MediaClip,
  MediaType,
  OverlayItem,
  ProjectSettings,
  ProjectState,
  TextLayer,
  TimelineItem
} from '../../types/project';
import type { TitleCardTemplatePreset } from '../../core/overlayTemplates';
import { formatTimeSimple } from '../../core/timelineEngine';
import { ColorPanel } from './ColorPanel';
import { SubtitlesPanel } from './SubtitlesPanel';
import { AudioPanel } from './AudioPanel';
import { OverlaysPanel } from './OverlaysPanel';
import { ProxyStatusBadge } from '../common/ProxyStatusBadge';
import { isPreviewProxyEnabled } from '../../core/proxyManager';

export type ResourcePanelTab = 'media' | 'overlays' | 'subtitles' | 'audio' | 'color';

interface ResourceBrowserProps {
  project: ProjectState;
  selectedItem: TimelineItem | null;
  selectedClip: MediaClip | null;
  activeTab: ResourcePanelTab;
  onTabChange: (tab: ResourcePanelTab) => void;
  currentTime: number;
  onSeek: (timeSec: number) => void;
  onAddClipToTimeline: (clip: MediaClip) => void;
  onImportClick: () => void;
  onAddOverlayItem: (item: OverlayItem) => void;
  onImportOverlayFiles: (files: FileList | File[], mode: 'pip' | 'broll') => Promise<void>;
  onApplyCardTemplate: (preset: TitleCardTemplatePreset, mode: 'intro' | 'outro') => void;
  onSelectOverlay?: (id: string) => void;
  onSelectColorPreset: (preset: ColorGradePreset) => void;
  onUpdateColorGrade: (updates: Partial<ColorAdjustments>) => void;
  onUpdateLut?: (lut: LutMetadata | undefined) => void;
  missingLocalLut?: boolean;
  bypassColorGrade?: boolean;
  onToggleBypassColorGrade?: () => void;
  onSaveTextLayers: (layers: TextLayer[]) => void;
  onAddAudioTrack: (track: AudioTrackItem) => void;
  onUpdateAudioTrack: (id: string, updates: Partial<AudioTrackItem>) => void;
  onRemoveAudioTrack: (id: string) => void;
  onReplaceTimelineItems: (items: TimelineItem[]) => void;
  onUpdateSettings: (updates: Partial<ProjectSettings>) => void;
  onDetachAudioFromSelected?: () => void;
  onCollapsePanel?: () => void;
}

const TABS: Array<{
  id: ResourcePanelTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'media', label: 'Wstaw', icon: Film },
  { id: 'overlays', label: 'Nakładki', icon: Layers },
  { id: 'subtitles', label: 'Napisy', icon: Type },
  { id: 'audio', label: 'Audio', icon: Mic },
  { id: 'color', label: 'Kolor', icon: Palette }
];

export function ResourceBrowser({
  project,
  selectedItem,
  selectedClip,
  activeTab,
  onTabChange,
  currentTime,
  onSeek,
  onAddClipToTimeline,
  onImportClick,
  onAddOverlayItem,
  onImportOverlayFiles,
  onApplyCardTemplate,
  onSelectOverlay,
  onSelectColorPreset,
  onUpdateColorGrade,
  onUpdateLut,
  missingLocalLut = false,
  bypassColorGrade = false,
  onToggleBypassColorGrade,
  onSaveTextLayers,
  onAddAudioTrack,
  onUpdateAudioTrack,
  onRemoveAudioTrack,
  onReplaceTimelineItems,
  onUpdateSettings,
  onDetachAudioFromSelected,
  onCollapsePanel
}: ResourceBrowserProps) {
  const [mediaSearch, setMediaSearch] = useState('');
  const [mediaTypeFilter, setMediaTypeFilter] = useState<'all' | MediaType>('all');

  const filteredMedia = useMemo(() => {
    const q = mediaSearch.trim().toLowerCase();
    return project.mediaLibrary.filter((clip) => {
      if (mediaTypeFilter !== 'all' && clip.type !== mediaTypeFilter) return false;
      if (q && !clip.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [project.mediaLibrary, mediaSearch, mediaTypeFilter]);

  return (
    <div className="h-full bg-[#121518] border border-white/[0.06] rounded-xl flex flex-col overflow-hidden">
      <div className="hidden lg:grid grid-cols-[repeat(5,minmax(0,1fr))_32px] px-1 border-b border-white/[0.06] shrink-0">
        {TABS.map((t) => {
          const Icon = t.icon;
          const isActive = activeTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => onTabChange(t.id)}
              title={t.label}
              aria-pressed={isActive}
              className={`relative h-[50px] px-0.5 flex flex-col items-center justify-center gap-1 cursor-pointer transition-colors min-w-0 ${
                isActive
                  ? 'text-[#F1D3A0]'
                  : 'text-[#94A0B2] hover:text-white hover:bg-white/[0.03]'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span className="text-[10px] leading-none font-medium truncate max-w-full">
                {t.label}
              </span>
              {isActive && (
                <span
                  aria-hidden="true"
                  className="absolute bottom-0 inset-x-2 h-[2px] rounded-full bg-[#C7A16B]"
                />
              )}
            </button>
          );
        })}
        {onCollapsePanel && (
          <button
            type="button"
            onClick={onCollapsePanel}
            title="Zwiń panel narzędzi"
            aria-label="Zwiń panel narzędzi"
            className="h-[50px] w-full flex items-center justify-center rounded-lg text-[#8490A2] hover:text-white hover:bg-white/[0.05] transition-colors cursor-pointer"
          >
            <PanelLeftClose className="w-4 h-4" />
          </button>
        )}
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto studio-scroll p-3 custom-scrollbar space-y-3">
        {activeTab === 'media' && (
          <>
            <button
              type="button"
              onClick={onImportClick}
              className="w-full min-h-[44px] lg:min-h-[40px] px-3 rounded-lg bg-[#C7A16B]/15 hover:bg-[#C7A16B]/25 border border-[#C7A16B]/40 text-[#F1D3A0] text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
            >
              <Plus className="w-4 h-4" />
              <span>Dodaj wideo, zdjęcie lub audio</span>
            </button>

            {project.mediaLibrary.length > 0 && (
              <div className="space-y-1.5">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-[#7B8696] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={mediaSearch}
                    onChange={(e) => setMediaSearch(e.target.value)}
                    placeholder="Szukaj w mediach..."
                    aria-label="Szukaj w mediach projektu"
                    className="w-full h-8 pl-8 pr-2.5 rounded-lg bg-[#0a0c0e] border border-white/[0.06] text-xs text-white placeholder:text-[#7B8696] focus:border-[#C7A16B] focus:outline-none"
                  />
                </div>
                <div className="grid grid-cols-4 gap-1 text-[10.5px]">
                  {(
                    [
                      { id: 'all', label: 'Wszystkie' },
                      { id: 'video', label: 'Wideo' },
                      { id: 'image', label: 'Foto' },
                      { id: 'audio', label: 'Audio' }
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setMediaTypeFilter(f.id)}
                      className={`h-7 rounded-md font-medium cursor-pointer transition-colors ${
                        mediaTypeFilter === f.id
                          ? 'bg-[#C7A16B]/15 border border-[#C7A16B]/60 text-[#F1D3A0] font-semibold'
                          : 'bg-[#0a0c0e] border border-white/[0.06] text-[#A9B3C1] hover:text-white'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {project.mediaLibrary.length === 0 ? (
              <p className="py-8 text-center text-xs text-[#7B8696]">
                Brak plików w projekcie. Dodaj pierwsze ujęcia powyżej.
              </p>
            ) : filteredMedia.length === 0 ? (
              <p className="py-6 text-center text-xs text-[#7B8696]">
                Brak plików pasujących do filtra.
              </p>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                {filteredMedia.map((clip) => (
                  <button
                    key={clip.id}
                    type="button"
                    onClick={() => onAddClipToTimeline(clip)}
                    title={`Dodaj „${clip.name}” na oś czasu`}
                    className="group text-left rounded-lg overflow-hidden bg-[#1b2025] border border-white/[0.06] hover:border-[#C7A16B]/70 transition-colors cursor-pointer"
                  >
                    <div className="relative aspect-video bg-[#0a0c0e] flex items-center justify-center overflow-hidden">
                      {clip.thumbnailUrl ? (
                        <img
                          src={clip.thumbnailUrl}
                          alt={clip.name}
                          referrerPolicy="no-referrer"
                          className={`w-full h-full object-cover ${
                            clip.orientation === 'portrait' ? 'object-[50%_30%]' : 'object-center'
                          } group-hover:scale-105 transition-transform duration-200`}
                        />
                      ) : clip.type === 'audio' ? (
                        <Music className="w-5 h-5 text-emerald-300" />
                      ) : (
                        <Film className="w-5 h-5 text-[#7B8696]" />
                      )}
                      <div className="absolute inset-0 bg-gradient-to-t from-black/65 via-transparent to-transparent pointer-events-none" />
                      <ProxyStatusBadge
                        clip={clip}
                        useProxy={isPreviewProxyEnabled(project.settings)}
                        className="absolute bottom-1 left-1.5"
                      />
                      <span className="absolute bottom-1 right-1.5 text-[10px] font-mono tabular-nums font-medium text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)]">
                        {formatTimeSimple(clip.duration)}
                      </span>
                    </div>
                    <div className="px-2 py-1.5 flex items-center justify-between gap-1">
                      <p className="text-[11px] font-medium text-[#F5F7FA] truncate">{clip.name}</p>
                      <Plus className="w-3.5 h-3.5 text-[#C7A16B] shrink-0 opacity-75 group-hover:opacity-100" />
                    </div>
                  </button>
                ))}
              </div>
            )}
          </>
        )}

        {activeTab === 'overlays' && (
          <OverlaysPanel
            project={project}
            currentTime={currentTime}
            onAddOverlayItem={onAddOverlayItem}
            onImportOverlayFiles={onImportOverlayFiles}
            onApplyCardTemplate={onApplyCardTemplate}
            onSelectOverlay={onSelectOverlay}
          />
        )}

        {activeTab === 'subtitles' && (
          <SubtitlesPanel
            project={project}
            currentTime={currentTime}
            onSaveTextLayers={onSaveTextLayers}
            onSeek={onSeek}
          />
        )}

        {activeTab === 'audio' && (
          <AudioPanel
            project={project}
            selectedItem={selectedItem}
            selectedClip={selectedClip}
            audioTracks={project.audioTracks}
            audioDucking={project.settings.audioDucking}
            duckingIntensity={project.settings.duckingIntensity}
            currentTime={currentTime}
            onAddAudioTrack={onAddAudioTrack}
            onUpdateAudioTrack={onUpdateAudioTrack}
            onRemoveAudioTrack={onRemoveAudioTrack}
            onReplaceTimelineItems={onReplaceTimelineItems}
            onUpdateSettings={onUpdateSettings}
            onDetachAudioFromSelected={onDetachAudioFromSelected}
          />
        )}

        {activeTab === 'color' && (
          <ColorPanel
            colorPreset={project.settings.colorPreset}
            colorGrade={project.settings.colorGrade}
            lut={project.settings.lut}
            missingLocalLut={missingLocalLut}
            bypassColorGrade={bypassColorGrade}
            onToggleBypassColorGrade={onToggleBypassColorGrade}
            onSelectPreset={onSelectColorPreset}
            onUpdateGrade={onUpdateColorGrade}
            onUpdateLut={onUpdateLut || ((nextLut) => onUpdateSettings({ lut: nextLut }))}
          />
        )}
      </div>
    </div>
  );
}
