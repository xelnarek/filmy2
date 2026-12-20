import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
  Plus,
  Search,
  Grid,
  List,
  Star,
  Trash2,
  Film,
  Image as ImageIcon,
  Music,
  MoreHorizontal,
  CheckSquare,
  Square,
  ArrowRight,
  Eye,
  X,
  Zap,
  Play,
  Layers,
  Bookmark
} from 'lucide-react';
import type { AudioTrackItem, MediaClip, MediaType } from '../../types/project';
import { formatTimeSimple } from '../../core/timelineEngine';
import {
  SFX_LIBRARY,
  createSfxAudioTrackItem,
  getOrCreateSfxWavUrl,
  type SfxCategory,
  type SfxPreset
} from '../../core/sfxLibrary';
import { TITLE_CARD_TEMPLATES } from '../../core/overlayTemplates';
import { ConfirmModal } from '../common/ConfirmModal';
import { ProxyStatusBadge } from '../common/ProxyStatusBadge';
import { useStudioToast } from '../common/ToastContext';
import { isPreviewProxyEnabled } from '../../core/proxyManager';

interface MediaManagerProps {
  clips: MediaClip[];
  isImporting: boolean;
  onImportFiles: (files: FileList | File[]) => Promise<void>;
  onAddClipsToTimeline: (clips: MediaClip[]) => void;
  onAddAudioTrack?: (track: AudioTrackItem) => void;
  onOpenEditorOverlays?: () => void;
  onOpenTemplates?: () => void;
  onUpdateClip: (clipId: string, updates: Partial<MediaClip>) => void;
  onRemoveClips: (clipIds: string[]) => void;
  usePreviewProxy?: boolean;
}

type FilterMode = 'all' | MediaType | 'favorites';
type SortMode = 'newest' | 'name' | 'duration';
type LibrarySection = 'files' | 'assets';

export function MediaManager({
  clips,
  isImporting,
  onImportFiles,
  onAddClipsToTimeline,
  onAddAudioTrack,
  onOpenEditorOverlays,
  onOpenTemplates,
  onUpdateClip,
  onRemoveClips,
  usePreviewProxy
}: MediaManagerProps) {
  const proxyActive = typeof usePreviewProxy === 'boolean' ? usePreviewProxy : isPreviewProxyEnabled();
  const safeClips = Array.isArray(clips) ? clips : [];
  const toast = useStudioToast();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const overflowRef = useRef<HTMLDivElement>(null);
  const sfxAudioRef = useRef<HTMLAudioElement | null>(null);

  const [section, setSection] = useState<LibrarySection>('files');
  const [search, setSearch] = useState('');
  const [filterMode, setFilterMode] = useState<FilterMode>('all');
  const [sortMode, setSortMode] = useState<SortMode>('newest');
  const [sfxFilter, setSfxFilter] = useState<'all' | SfxCategory>('all');
  const [auditioningSfxId, setAuditioningSfxId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [isOverflowOpen, setIsOverflowOpen] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [confirmClearUnused, setConfirmClearUnused] = useState(false);
  const [previewClip, setPreviewClip] = useState<MediaClip | null>(null);

  useEffect(() => {
    return () => {
      if (sfxAudioRef.current) {
        sfxAudioRef.current.pause();
        sfxAudioRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!isOverflowOpen) return;
    const onDown = (e: MouseEvent) => {
      if (overflowRef.current && !overflowRef.current.contains(e.target as Node)) {
        setIsOverflowOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [isOverflowOpen]);

  useEffect(() => {
    if (!previewClip) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPreviewClip(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [previewClip]);

  const unusedClips = useMemo(
    () => safeClips.filter((clip) => clip.usageCount === 0),
    [safeClips]
  );

  const favoriteClips = useMemo(
    () => safeClips.filter((clip) => clip.isFavorite),
    [safeClips]
  );

  const filteredClips = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = safeClips.filter((clip) => {
      if (filterMode === 'favorites' && !clip.isFavorite) return false;
      if (filterMode !== 'all' && filterMode !== 'favorites' && clip.type !== filterMode) {
        return false;
      }
      if (q && !clip.name.toLowerCase().includes(q) && !clip.tags.some((t) => t.toLowerCase().includes(q))) {
        return false;
      }
      return true;
    });
    if (sortMode === 'name') {
      return [...list].sort((a, b) => a.name.localeCompare(b.name, 'pl'));
    }
    if (sortMode === 'duration') {
      return [...list].sort((a, b) => (b.duration || 0) - (a.duration || 0));
    }
    return list;
  }, [safeClips, search, filterMode, sortMode]);

  const filteredSfx = useMemo(() => {
    const q = search.trim().toLowerCase();
    return SFX_LIBRARY.filter((item) => {
      if (sfxFilter !== 'all' && item.category !== sfxFilter) return false;
      if (q && !item.name.toLowerCase().includes(q) && !item.description.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [sfxFilter, search]);

  const handleAuditionSfx = (preset: SfxPreset) => {
    if (auditioningSfxId === preset.id && sfxAudioRef.current) {
      sfxAudioRef.current.pause();
      setAuditioningSfxId(null);
      return;
    }
    if (sfxAudioRef.current) {
      sfxAudioRef.current.pause();
    }
    const url = getOrCreateSfxWavUrl(preset.id);
    const audio = new Audio(url);
    audio.volume = 0.85;
    audio.onended = () => setAuditioningSfxId(null);
    sfxAudioRef.current = audio;
    setAuditioningSfxId(preset.id);
    void audio.play().catch(() => setAuditioningSfxId(null));
  };

  const handleAddSfx = (preset: SfxPreset) => {
    if (!onAddAudioTrack) return;
    onAddAudioTrack(createSfxAudioTrackItem(preset, 0));
    toast.showSuccess(`Dodano efekt SFX „${preset.name}” na początek osi czasu.`);
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const visibleIds = filteredClips.map((clip) => clip.id);
  const allVisibleSelected =
    visibleIds.length > 0 && visibleIds.every((id) => selectedIds.includes(id));

  const toggleSelectAll = () => {
    const visibleSet = new Set(visibleIds);
    setSelectedIds((prev) => {
      if (allVisibleSelected) return prev.filter((id) => !visibleSet.has(id));
      return Array.from(new Set([...prev, ...visibleIds]));
    });
  };

  useEffect(() => {
    const availableIds = new Set(safeClips.map((clip) => clip.id));
    setSelectedIds((prev) => prev.filter((id) => availableIds.has(id)));
  }, [safeClips]);

  const handleAddSelectedToTimeline = () => {
    const chosen = safeClips.filter((c) => selectedIds.includes(c.id));
    if (chosen.length === 0) return;
    onAddClipsToTimeline(chosen);
    setSelectedIds([]);
  };

  const handleDeleteSelected = () => {
    if (selectedIds.length === 0) return;
    onRemoveClips(selectedIds);
    toast.showInfo(`Usunięto ${selectedIds.length} plików z biblioteki.`);
    setSelectedIds([]);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      void onImportFiles(e.dataTransfer.files);
    }
  };

  return (
    <div
      className="flex-1 min-h-0 overflow-y-auto studio-scroll custom-scrollbar bg-[#0a0c0e]"
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragOver(true);
      }}
      onDragLeave={() => setIsDragOver(false)}
      onDrop={handleDrop}
    >
      <div className="max-w-7xl mx-auto w-full px-4 sm:px-6 lg:px-8 py-6 space-y-5">
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="video/*,image/*,audio/*,.mp4,.mov,.webm,.jpg,.jpeg,.png,.webp,.mp3,.wav,.m4a"
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0) {
              void onImportFiles(e.target.files);
              e.target.value = '';
            }
          }}
          className="hidden"
        />

        {/* Header Row */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <h1 className="font-display text-xl sm:text-2xl font-bold text-white">Biblioteka i zasoby</h1>
            <p className="text-xs sm:text-sm text-[#A9B3C1] font-mono tabular-nums">
              {safeClips.length} plików · {safeClips.filter((c) => c.usageCount > 0).length} na osi czasu ·{' '}
              {SFX_LIBRARY.length} SFX · {TITLE_CARD_TEMPLATES.length} plansz
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Unified section switch: Project Media vs Built-in Assets */}
            <div className="flex items-center p-1 rounded-xl bg-[#121518] border border-white/[0.06]">
              <button
                type="button"
                onClick={() => setSection('files')}
                className={`px-3 min-h-[40px] lg:min-h-8 rounded-lg text-xs font-semibold cursor-pointer transition-colors whitespace-nowrap ${
                  section === 'files'
                    ? 'bg-[#1b2025] text-[#F4CC86] border border-white/[0.06]'
                    : 'text-[#A9B3C1] hover:text-white border border-transparent'
                }`}
              >
                Moje media
              </button>
              <button
                type="button"
                onClick={() => setSection('assets')}
                className={`px-3 min-h-[40px] lg:min-h-8 rounded-lg text-xs font-semibold cursor-pointer transition-colors whitespace-nowrap ${
                  section === 'assets'
                    ? 'bg-[#1b2025] text-[#F4CC86] border border-white/[0.06]'
                    : 'text-[#A9B3C1] hover:text-white border border-transparent'
                }`}
              >
                Zasoby (SFX i plansze)
              </button>
            </div>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={isImporting}
              className="px-4 py-2 min-h-[44px] rounded-xl bg-[#D6A75F] hover:bg-[#F4CC86] text-[#1C160D] text-xs sm:text-sm font-bold flex items-center gap-2 cursor-pointer whitespace-nowrap disabled:opacity-50"
            >
              <Plus className="w-4 h-4 stroke-[2.5]" />
              <span>{isImporting ? 'Wczytywanie...' : 'Dodaj do biblioteki'}</span>
            </button>

            <div ref={overflowRef} className="relative">
              <button
                type="button"
                onClick={() => setIsOverflowOpen((p) => !p)}
                aria-expanded={isOverflowOpen}
                aria-label="Więcej akcji biblioteki"
                className="min-w-[44px] min-h-[44px] px-2.5 rounded-xl bg-[#121518] hover:bg-[#1b2025] border border-white/[0.06] text-[#A9B3C1] hover:text-white flex items-center justify-center cursor-pointer"
              >
                <MoreHorizontal className="w-4 h-4" />
              </button>

              {isOverflowOpen && (
                <div className="absolute right-0 mt-2 w-56 rounded-xl bg-[#121518] border border-white/[0.06] shadow-2xl p-1.5 z-30 space-y-1 animate-fade-in">
                  {onOpenTemplates && (
                    <button
                      type="button"
                      onClick={() => {
                        setIsOverflowOpen(false);
                        onOpenTemplates();
                      }}
                      className="w-full px-3 py-2 min-h-[44px] rounded-lg text-left text-xs text-[#F5F7FA] hover:bg-[#1b2025] flex items-center gap-2 cursor-pointer"
                    >
                      <Bookmark className="w-3.5 h-3.5 text-[#D6A75F]" />
                      <span>Formaty projektów</span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={visibleIds.length === 0}
                    onClick={() => {
                      setIsOverflowOpen(false);
                      toggleSelectAll();
                    }}
                    className="w-full px-3 py-2 min-h-[44px] rounded-lg text-left text-xs text-[#F5F7FA] hover:bg-[#1b2025] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                  >
                    {allVisibleSelected ? 'Odznacz widoczne' : 'Zaznacz wszystkie widoczne'}
                  </button>
                  <button
                    type="button"
                    disabled={favoriteClips.length === 0}
                    onClick={() => {
                      setIsOverflowOpen(false);
                      favoriteClips.forEach((clip) => onUpdateClip(clip.id, { isFavorite: false }));
                      toast.showInfo('Wyczyszczono oznaczenia ulubionych.');
                    }}
                    className="w-full px-3 py-2 min-h-[44px] rounded-lg text-left text-xs text-[#F5F7FA] hover:bg-[#1b2025] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                  >
                    Wyczyść gwiazdki ulubionych ({favoriteClips.length})
                  </button>
                  <button
                    type="button"
                    disabled={unusedClips.length === 0}
                    onClick={() => {
                      setIsOverflowOpen(false);
                      setConfirmClearUnused(true);
                    }}
                    className="w-full px-3 py-2 min-h-[44px] rounded-lg text-left text-xs text-amber-300 hover:bg-amber-500/10 disabled:opacity-40 cursor-pointer"
                  >
                    Usuń nieużywane ({unusedClips.length})
                  </button>
                  <div className="h-px bg-white/[0.06] my-1" />
                  <button
                    type="button"
                    disabled={safeClips.length === 0}
                    onClick={() => {
                      setIsOverflowOpen(false);
                      setConfirmClearAll(true);
                    }}
                    className="w-full px-3 py-2 min-h-[44px] rounded-lg text-left text-xs text-rose-400 hover:bg-rose-500/10 disabled:opacity-40 cursor-pointer"
                  >
                    Wyczyść całą bibliotekę
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {section === 'assets' ? (
          <div className="space-y-6">
            {/* Search & SFX category filter */}
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div className="relative flex-1 lg:max-w-md">
                <Search className="w-4 h-4 text-[#7B8696] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Szukaj efektu SFX lub planszy..."
                  aria-label="Szukaj w zasobach"
                  className="w-full pl-9 pr-3 h-11 rounded-xl bg-[#121518] border border-white/[0.06] text-sm text-white placeholder:text-[#7B8696] focus:border-[#D6A75F] focus:outline-none"
                />
              </div>

              <div className="flex items-center gap-1 p-1 rounded-xl bg-[#121518] border border-white/[0.06] overflow-x-auto no-scrollbar max-w-full">
                {(
                  [
                    { id: 'all', label: 'Wszystkie SFX' },
                    { id: 'transitions', label: 'Przejścia' },
                    { id: 'impacts', label: 'Akcenty' },
                    { id: 'ui', label: 'UI / Pop' }
                  ] as const
                ).map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setSfxFilter(cat.id)}
                    className={`px-3 min-h-[40px] lg:min-h-8 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                      sfxFilter === cat.id
                        ? 'bg-[#D6A75F] text-[#1C160D] font-semibold'
                        : 'text-[#A9B3C1] hover:text-white'
                    }`}
                  >
                    {cat.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Built-in SFX Library */}
            <section className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Zap className="w-4 h-4 text-violet-300" />
                  <h2 className="text-sm font-semibold text-white">Efekty dźwiękowe (SFX offline)</h2>
                </div>
                <span className="text-xs text-[#7B8696] font-mono tabular-nums">
                  {filteredSfx.length} / {SFX_LIBRARY.length}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {filteredSfx.map((preset) => {
                  const isPlayingThis = auditioningSfxId === preset.id;
                  return (
                    <div
                      key={preset.id}
                      className="rounded-xl bg-[#121518] border border-white/[0.06] p-3.5 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center gap-2">
                          <p className="text-sm font-medium text-white truncate">{preset.name}</p>
                          <span className="text-[11px] font-mono tabular-nums text-[#7B8696] shrink-0">
                            {preset.durationSec.toFixed(1)} s
                          </span>
                        </div>
                        <p className="text-xs text-[#A9B3C1] truncate">{preset.description}</p>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleAuditionSfx(preset)}
                          aria-label={isPlayingThis ? `Zatrzymaj ${preset.name}` : `Odsłuchaj ${preset.name}`}
                          className={`w-11 h-11 lg:w-9 lg:h-9 rounded-lg border flex items-center justify-center cursor-pointer transition-colors ${
                            isPlayingThis
                              ? 'bg-[#D6A75F]/15 border-[#D6A75F]/45 text-[#F4CC86]'
                              : 'bg-[#1b2025] border-white/[0.06] text-[#A9B3C1] hover:text-white'
                          }`}
                        >
                          <Play className="w-3.5 h-3.5" />
                        </button>
                        {onAddAudioTrack && (
                          <button
                            type="button"
                            onClick={() => handleAddSfx(preset)}
                            className="px-3 min-h-[44px] lg:min-h-9 rounded-lg bg-[#1b2025] hover:bg-[#D6A75F] hover:text-[#1C160D] border border-white/[0.06] text-xs font-semibold text-[#F5F7FA] cursor-pointer whitespace-nowrap transition-colors"
                          >
                            + Na oś
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Built-in Title Cards & Intros */}
            <section className="space-y-3 pt-2 border-t border-white/[0.06]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Layers className="w-4 h-4 text-[#D6A75F]" />
                  <h2 className="text-sm font-semibold text-white">Plansze tytułowe Intro / Outro</h2>
                </div>
                <div className="flex items-center gap-2">
                  {onOpenEditorOverlays && (
                    <button
                      type="button"
                      onClick={onOpenEditorOverlays}
                      className="px-3 min-h-[44px] lg:min-h-8 rounded-lg bg-[#1b2025] hover:bg-[#232930] border border-white/[0.06] text-xs font-semibold text-[#F4CC86] cursor-pointer whitespace-nowrap"
                    >
                      Otwórz w Edytorze (Nakładki)
                    </button>
                  )}
                  {onOpenTemplates && (
                    <button
                      type="button"
                      onClick={onOpenTemplates}
                      className="px-3 min-h-[44px] lg:min-h-8 rounded-lg bg-[#121518] hover:bg-[#1b2025] border border-white/[0.06] text-xs font-medium text-[#A9B3C1] hover:text-white cursor-pointer whitespace-nowrap"
                    >
                      Formaty projektów
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {TITLE_CARD_TEMPLATES.map((tpl) => (
                  <div
                    key={tpl.id}
                    className="rounded-xl bg-[#121518] border border-white/[0.06] p-4 flex flex-col justify-between gap-3"
                  >
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-sm font-semibold text-white">{tpl.name}</p>
                        <span
                          className="w-3 h-3 rounded-full shrink-0 border border-white/20"
                          style={{ backgroundColor: tpl.accentColor }}
                          aria-hidden="true"
                        />
                      </div>
                      <p className="text-xs text-[#A9B3C1]">{tpl.description}</p>
                    </div>
                    <div className="pt-2 border-t border-white/[0.06] flex items-center justify-between gap-2">
                      <span className="text-[11px] font-mono text-[#7B8696] truncate">
                        {tpl.defaultIntroText}
                      </span>
                      {onOpenEditorOverlays && (
                        <button
                          type="button"
                          onClick={onOpenEditorOverlays}
                          className="px-3 min-h-[44px] lg:min-h-8 rounded-lg bg-[#1b2025] hover:bg-[#D6A75F] hover:text-[#1C160D] border border-white/[0.06] text-xs font-semibold text-white cursor-pointer whitespace-nowrap transition-colors"
                        >
                          Użyj w nakładkach
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </div>
        ) : (
          <>
            {/* Search, Filter Segmented Bar & View Toggle */}
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div className="flex items-center gap-2 flex-1 lg:max-w-md">
                <div className="relative flex-1 min-w-0">
                  <Search className="w-4 h-4 text-[#7B8696] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Szukaj po nazwie lub tagu..."
                    aria-label="Szukaj plików w bibliotece"
                    className="w-full pl-9 pr-3 h-11 rounded-xl bg-[#121518] border border-white/[0.06] text-sm text-white placeholder:text-[#7B8696] focus:border-[#D6A75F] focus:outline-none"
                  />
                </div>

                <div className="lg:hidden flex items-center bg-[#121518] border border-white/[0.06] rounded-xl p-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => setViewMode('grid')}
                    aria-label="Widok siatki"
                    className={`w-11 h-11 flex items-center justify-center rounded-lg cursor-pointer ${
                      viewMode === 'grid' ? 'bg-[#1b2025] text-[#D6A75F]' : 'text-[#A9B3C1] hover:text-white'
                    }`}
                  >
                    <Grid className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('list')}
                    aria-label="Widok listy"
                    className={`w-11 h-11 flex items-center justify-center rounded-lg cursor-pointer ${
                      viewMode === 'list' ? 'bg-[#1b2025] text-[#D6A75F]' : 'text-[#A9B3C1] hover:text-white'
                    }`}
                  >
                    <List className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between sm:justify-end gap-2">
                <div className="flex items-center gap-1 p-1 rounded-xl bg-[#121518] border border-white/[0.06] overflow-x-auto no-scrollbar max-w-full">
                  {(
                    [
                      { id: 'all', label: 'Wszystkie' },
                      { id: 'video', label: 'Wideo' },
                      { id: 'image', label: 'Zdjęcia' },
                      { id: 'audio', label: 'Audio' },
                      { id: 'favorites', label: 'Ulubione' }
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setFilterMode(tab.id)}
                      className={`px-3 min-h-[40px] lg:min-h-8 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                        filterMode === tab.id
                          ? 'bg-[#D6A75F] text-[#1C160D] font-semibold'
                          : 'text-[#A9B3C1] hover:text-white'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                <select
                  value={sortMode}
                  onChange={(e) => setSortMode(e.target.value as SortMode)}
                  aria-label="Sortuj pliki"
                  className="h-11 lg:h-10 px-2.5 rounded-xl bg-[#121518] border border-white/[0.06] text-xs text-[#F5F7FA] focus:border-[#D6A75F] focus:outline-none cursor-pointer"
                >
                  <option value="newest">Najnowsze</option>
                  <option value="name">Nazwa A–Z</option>
                  <option value="duration">Najdłuższe</option>
                </select>

                {unusedClips.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setConfirmClearUnused(true)}
                    className="hidden sm:inline-flex px-3 min-h-[40px] rounded-xl bg-[#121518] hover:bg-amber-500/10 border border-white/[0.06] hover:border-amber-400/35 text-xs font-medium text-amber-300 items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Usuń nieużywane ({unusedClips.length})</span>
                  </button>
                )}

                <div className="hidden lg:flex items-center bg-[#121518] border border-white/[0.06] rounded-xl p-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => setViewMode('grid')}
                    aria-label="Widok siatki"
                    className={`p-2 rounded-lg cursor-pointer ${
                      viewMode === 'grid' ? 'bg-[#1b2025] text-[#D6A75F]' : 'text-[#A9B3C1] hover:text-white'
                    }`}
                  >
                    <Grid className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('list')}
                    aria-label="Widok listy"
                    className={`p-2 rounded-lg cursor-pointer ${
                      viewMode === 'list' ? 'bg-[#1b2025] text-[#D6A75F]' : 'text-[#A9B3C1] hover:text-white'
                    }`}
                  >
                    <List className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>

            {/* Batch Action Bar */}
            {selectedIds.length > 0 && (
              <div className="rounded-xl bg-[#1b2025] border border-[#D6A75F]/40 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 animate-fade-in">
                <span className="text-xs sm:text-sm font-medium text-white">
                  Zaznaczono: <strong className="font-mono tabular-nums text-[#F4CC86]">{selectedIds.length}</strong>
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleAddSelectedToTimeline}
                    className="px-3.5 min-h-[44px] lg:min-h-[38px] rounded-lg bg-[#D6A75F] hover:bg-[#F4CC86] text-[#1C160D] text-xs font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    <span>Dodaj na oś czasu</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={handleDeleteSelected}
                    className="px-3 min-h-[44px] lg:min-h-[38px] rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-rose-300 text-xs font-medium flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Usuń</span>
                  </button>
                </div>
              </div>
            )}

            {/* Drag & Drop Visual Notice */}
            {isDragOver && (
              <div className="rounded-2xl border-2 border-dashed border-[#D6A75F] bg-[#D6A75F]/10 py-10 text-center text-sm font-semibold text-[#F4CC86]">
                Upuść pliki wideo, zdjęcia lub muzykę, aby zapisać je w bibliotece
              </div>
            )}

            {/* Media Items */}
            {filteredClips.length === 0 ? (
              <div className="rounded-2xl bg-[#121518] border border-white/[0.06] py-14 px-6 text-center space-y-3">
                <p className="text-sm font-semibold text-white">
                  {safeClips.length === 0
                    ? 'Biblioteka jest pusta'
                    : 'Brak plików pasujących do wybranego filtra'}
                </p>
                <p className="text-xs text-[#A9B3C1]">
                  {safeClips.length === 0
                    ? 'Przeciągnij tutaj pliki MP4, MOV, JPG, PNG lub MP3 albo kliknij „Dodaj do biblioteki”. Import nie przerywa pracy ani nie zmienia osi czasu.'
                    : 'Zmień wyszukiwaną frazę lub wyłącz aktywny filtr kategorii.'}
                </p>
                {safeClips.length > 0 && (search.trim() !== '' || filterMode !== 'all') && (
                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setSearch('');
                        setFilterMode('all');
                      }}
                      className="px-4 min-h-[44px] lg:min-h-[40px] rounded-xl bg-[#1b2025] hover:bg-[#232930] border border-white/[0.06] text-xs font-semibold text-[#F4CC86] cursor-pointer transition-colors"
                    >
                      Wyczyść filtr
                    </button>
                  </div>
                )}
              </div>
            ) : viewMode === 'grid' ? (
              <div className="grid grid-cols-1 min-[520px]:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
                {filteredClips.map((clip) => {
                  const isSelected = selectedIds.includes(clip.id);
                  const TypeIcon =
                    clip.type === 'image' ? ImageIcon : clip.type === 'audio' ? Music : Film;
                  return (
                    <div
                      key={clip.id}
                      className={`rounded-xl overflow-hidden bg-[#121518] border transition-colors flex flex-col ${
                        isSelected ? 'border-[#D6A75F]' : 'border-white/[0.06] hover:border-white/[0.14]'
                      }`}
                    >
                      <div className="relative aspect-video bg-[#0a0c0e] flex items-center justify-center overflow-hidden">
                        <button
                          type="button"
                          onClick={() => setPreviewClip(clip)}
                          aria-label={`Podgląd ${clip.name}`}
                          className="w-full h-full flex items-center justify-center cursor-pointer group/thumb focus-visible:outline-none"
                        >
                          {clip.thumbnailUrl ? (
                            <img
                              src={clip.thumbnailUrl}
                              alt={clip.name}
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover transition-transform duration-300 group-hover/thumb:scale-[1.03]"
                            />
                          ) : (
                            <TypeIcon className="w-7 h-7 text-[#7B8696]" />
                          )}
                          <span className="opacity-0 group-hover/thumb:opacity-100 transition-opacity absolute inset-0 bg-black/40 flex items-center justify-center pointer-events-none">
                            <span className="w-10 h-10 rounded-full bg-black/80 border border-white/20 flex items-center justify-center text-white">
                              <Eye className="w-4 h-4" />
                            </span>
                          </span>
                        </button>

                        <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-black/30 pointer-events-none" />

                        <button
                          type="button"
                          onClick={() => toggleSelect(clip.id)}
                          aria-label={isSelected ? `Odznacz ${clip.name}` : `Zaznacz ${clip.name}`}
                          className="absolute top-1.5 left-1.5 w-11 h-11 lg:w-9 lg:h-9 rounded-lg bg-black/70 text-white flex items-center justify-center cursor-pointer hover:bg-black z-10"
                        >
                          {isSelected ? (
                            <CheckSquare className="w-4 h-4 text-[#D6A75F]" />
                          ) : (
                            <Square className="w-4 h-4 text-zinc-300" />
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={() => onUpdateClip(clip.id, { isFavorite: !clip.isFavorite })}
                          aria-label={
                            clip.isFavorite
                              ? `Usuń ${clip.name} z ulubionych`
                              : `Dodaj ${clip.name} do ulubionych`
                          }
                          className="absolute top-1.5 right-1.5 w-11 h-11 lg:w-9 lg:h-9 rounded-lg bg-black/70 flex items-center justify-center cursor-pointer hover:bg-black z-10"
                        >
                          <Star
                            className={`w-4 h-4 ${
                              clip.isFavorite ? 'text-[#D6A75F] fill-[#D6A75F]' : 'text-zinc-300'
                            }`}
                          />
                        </button>

                        <ProxyStatusBadge
                          clip={clip}
                          useProxy={proxyActive}
                          className="absolute bottom-2 left-2.5 z-10"
                        />

                        <span className="absolute bottom-2 right-2.5 text-[11px] font-mono tabular-nums text-white pointer-events-none">
                          {formatTimeSimple(clip.duration)}
                        </span>
                      </div>

                      <div className="p-3.5 flex-1 flex flex-col justify-between gap-3">
                        <div className="space-y-1">
                          <p className="text-sm font-medium text-white truncate" title={clip.name}>
                            {clip.name}
                          </p>
                          <p className="text-xs text-[#A9B3C1] font-mono tabular-nums truncate">
                            {clip.type === 'audio'
                              ? `Audio · ${clip.usageCount > 0 ? `Użyty ×${clip.usageCount}` : 'Nieużyty'}`
                              : `${clip.width}×${clip.height} · ${clip.aspectRatio} · ${
                                  clip.usageCount > 0 ? `Użyty ×${clip.usageCount}` : 'Nieużyty'
                                }`}
                          </p>
                        </div>

                        <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/[0.06]">
                          <button
                            type="button"
                            onClick={() => onAddClipsToTimeline([clip])}
                            className="flex-1 min-h-[44px] lg:min-h-[38px] px-2.5 rounded-lg bg-[#1b2025] hover:bg-[#D6A75F] hover:text-[#1C160D] text-[#F5F7FA] text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                          >
                            + Na oś
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              onRemoveClips([clip.id]);
                              toast.showInfo(`Usunięto „${clip.name}”.`);
                            }}
                            aria-label={`Usuń ${clip.name}`}
                            className="w-11 h-11 lg:w-9 lg:h-9 flex items-center justify-center rounded-lg text-[#A9B3C1] hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="rounded-xl bg-[#121518] border border-white/[0.06] divide-y divide-white/[0.06] overflow-hidden">
                {filteredClips.map((clip) => {
                  const isSelected = selectedIds.includes(clip.id);
                  return (
                    <div
                      key={clip.id}
                      className="px-3.5 py-2.5 flex items-center justify-between gap-3 hover:bg-[#1b2025]/60 transition-colors"
                    >
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <button
                          type="button"
                          onClick={() => toggleSelect(clip.id)}
                          aria-label={`Zaznacz ${clip.name}`}
                          className="text-[#A9B3C1] hover:text-white cursor-pointer shrink-0 min-w-[44px] min-h-[44px] lg:min-w-0 lg:min-h-0 flex items-center justify-center p-1"
                        >
                          {isSelected ? (
                            <CheckSquare className="w-4 h-4 text-[#D6A75F]" />
                          ) : (
                            <Square className="w-4 h-4" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => setPreviewClip(clip)}
                          className="w-14 h-10 rounded-md bg-[#0a0c0e] overflow-hidden shrink-0 flex items-center justify-center cursor-pointer"
                        >
                          {clip.thumbnailUrl ? (
                            <img
                              src={clip.thumbnailUrl}
                              alt={clip.name}
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                            />
                          ) : clip.type === 'audio' ? (
                            <Music className="w-4 h-4 text-[#7B8696]" />
                          ) : (
                            <Film className="w-4 h-4 text-[#7B8696]" />
                          )}
                        </button>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 min-w-0">
                            <p className="text-sm font-medium text-white truncate">{clip.name}</p>
                            <ProxyStatusBadge clip={clip} useProxy={proxyActive} className="shrink-0" />
                          </div>
                          <p className="text-xs text-[#A9B3C1] font-mono tabular-nums truncate">
                            {formatTimeSimple(clip.duration)}
                            {clip.type !== 'audio' ? ` · ${clip.width}×${clip.height}` : ' · Audio'} ·{' '}
                            {clip.usageCount > 0 ? `Na osi (${clip.usageCount})` : 'Nieużyty'}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => onAddClipsToTimeline([clip])}
                          className="px-3 min-h-[44px] lg:min-h-[38px] rounded-lg bg-[#1b2025] hover:bg-[#D6A75F] hover:text-[#1C160D] text-xs font-semibold text-[#F5F7FA] transition-colors cursor-pointer whitespace-nowrap"
                        >
                          + Na oś
                        </button>
                        <button
                          type="button"
                          onClick={() => onRemoveClips([clip.id])}
                          aria-label={`Usuń ${clip.name}`}
                          className="w-11 h-11 lg:w-9 lg:h-9 flex items-center justify-center rounded-lg text-[#A9B3C1] hover:text-rose-400 cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}

        <ConfirmModal
          isOpen={confirmClearAll}
          title="Wyczyścić bibliotekę mediów?"
          message="Wszystkie pliki z biblioteki oraz powiązane z nimi ujęcia na osi czasu zostaną usunięte."
          confirmLabel="Wyczyść bibliotekę"
          destructive
          onConfirm={() => {
            setConfirmClearAll(false);
            onRemoveClips(safeClips.map((c) => c.id));
            setSelectedIds([]);
            toast.showInfo('Biblioteka mediów została wyczyszczona.');
          }}
          onCancel={() => setConfirmClearAll(false)}
        />

        <ConfirmModal
          isOpen={confirmClearUnused}
          title="Usunąć nieużywane pliki?"
          message={`Z biblioteki zostanie usuniętych ${unusedClips.length} plików nieużywanych na osi czasu. Ujęcia na osi pozostaną nietknięte.`}
          confirmLabel="Usuń nieużywane"
          destructive
          onConfirm={() => {
            const ids = unusedClips.map((c) => c.id);
            setConfirmClearUnused(false);
            if (ids.length > 0) {
              onRemoveClips(ids);
              setSelectedIds((prev) => prev.filter((id) => !ids.includes(id)));
              toast.showSuccess(`Usunięto ${ids.length} nieużywanych plików.`);
            }
          }}
          onCancel={() => setConfirmClearUnused(false)}
        />

        {/* Media Lightbox Preview Modal */}
        {previewClip && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Podgląd materiału ${previewClip.name}`}
            className="fixed inset-0 z-[75] bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5 animate-fade-in"
            onClick={() => setPreviewClip(null)}
          >
            <div
              className="w-full max-w-2xl bg-[#121518] border border-white/[0.06] rounded-2xl overflow-hidden flex flex-col"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="px-4 py-3 border-b border-white/[0.06] flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-bold text-white truncate">{previewClip.name}</p>
                  <p className="text-[11px] text-[#A9B3C1] font-mono tabular-nums">
                    {previewClip.type === 'audio'
                      ? `Audio · ${formatTimeSimple(previewClip.duration)}`
                      : `${previewClip.width}×${previewClip.height} · ${previewClip.aspectRatio} · ${formatTimeSimple(
                          previewClip.duration
                        )}`}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setPreviewClip(null)}
                  aria-label="Zamknij podgląd"
                  className="w-11 h-11 lg:w-9 lg:h-9 flex items-center justify-center rounded-lg text-[#A9B3C1] hover:text-white hover:bg-white/[0.06] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="bg-black flex items-center justify-center p-4 min-h-[240px] max-h-[60dvh]">
                {previewClip.type === 'video' ? (
                  <video
                    src={previewClip.objectUrl || previewClip.thumbnailUrl}
                    controls
                    autoPlay
                    playsInline
                    className="max-h-[54dvh] w-full object-contain rounded-lg"
                  />
                ) : previewClip.type === 'audio' ? (
                  <div className="w-full max-w-md py-6 space-y-4 text-center">
                    <div className="w-14 h-14 mx-auto rounded-2xl bg-[#1b2025] flex items-center justify-center text-[#D6A75F]">
                      <Music className="w-7 h-7" />
                    </div>
                    <audio
                      src={previewClip.objectUrl}
                      controls
                      autoPlay
                      className="w-full"
                    />
                  </div>
                ) : (
                  <img
                    src={previewClip.objectUrl || previewClip.thumbnailUrl}
                    alt={previewClip.name}
                    referrerPolicy="no-referrer"
                    className="max-h-[54dvh] w-full object-contain rounded-lg"
                  />
                )}
              </div>

              <div className="px-4 py-3 border-t border-white/[0.06] flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() =>
                    onUpdateClip(previewClip.id, { isFavorite: !previewClip.isFavorite })
                  }
                  className="px-3 min-h-[44px] lg:min-h-[40px] rounded-xl bg-[#1b2025] hover:bg-[#232930] text-xs font-medium text-[#F5F7FA] flex items-center gap-1.5 cursor-pointer"
                >
                  <Star
                    className={`w-3.5 h-3.5 ${
                      previewClip.isFavorite ? 'text-[#D6A75F] fill-[#D6A75F]' : 'text-[#A9B3C1]'
                    }`}
                  />
                  <span>{previewClip.isFavorite ? 'Ulubione' : 'Dodaj do ulubionych'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    onAddClipsToTimeline([previewClip]);
                    setPreviewClip(null);
                  }}
                  className="px-4 min-h-[44px] lg:min-h-[40px] rounded-xl bg-[#D6A75F] hover:bg-[#F4CC86] text-[#1C160D] text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
                  <span>Dodaj na oś</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
