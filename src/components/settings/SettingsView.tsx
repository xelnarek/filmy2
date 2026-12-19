import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Cloud,
  Download,
  FolderOpen,
  HardDrive,
  Loader2,
  LogOut,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  Upload
} from 'lucide-react';
import type {
  CloudProjectSummary,
  FitMode,
  LetterboxMode,
  ProjectSettings,
  ProjectState
} from '../../types/project';
import {
  formatTimeSimple,
  migrateProjectToLatest,
  sanitizeProjectForStorage,
  slugifyFileName
} from '../../core/timelineEngine';
import { ConfirmModal } from '../common/ConfirmModal';
import {
  clearWhisperModelCache,
  getWhisperModelCacheStats
} from '../../core/whisperClient';
import { useStudioToast } from '../common/ToastContext';
import {
  getBrowserStorageInfo,
  requestPersistentStorage,
  type BrowserStorageInfo,
  type LocalProjectRecord,
  type SaveDestination
} from '../../core/storage';
import { listCloudProjects } from '../../lib/cloudSync';
import {
  clearAllCachedProxies,
  getProxyCacheStats,
  getProxyTargetResolution,
  isPreviewProxyEnabled,
  subscribeProxyStore
} from '../../core/proxyManager';

function formatStorageBytes(value: number | null): string {
  if (value === null || !Number.isFinite(value) || value < 0) return 'Brak danych';
  if (value < 1024 * 1024) return `${Math.round(value / 1024)} KB`;
  if (value < 1024 * 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  return `${(value / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatDateShort(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('pl-PL', { dateStyle: 'medium', timeStyle: 'short' });
}

interface SettingsViewProps {
  project: ProjectState;
  cloudUser?: User | null;
  cloudStatus?: 'off' | 'syncing' | 'synced' | 'error';
  onCloudSignIn?: () => Promise<void>;
  onCloudSignOut?: () => Promise<void>;
  onForceCloudSync?: () => Promise<boolean>;
  onLoadCloudProject?: (projectId: string) => Promise<void>;
  onDeleteCloudProject?: (projectId: string) => Promise<void>;
  onUpdateSettings: (updates: Partial<ProjectSettings>) => void;
  onImportProjectJson: (project: ProjectState) => Promise<void>;
  onResetProject: (mode: 'empty' | 'demo') => Promise<void>;
  localProjects?: LocalProjectRecord[];
  currentSaveDestination?: SaveDestination;
  onOpenSaveDestination?: () => void;
  onOpenLocalProject?: (projectId: string) => Promise<void>;
  onDeleteLocalProject?: (projectId: string) => Promise<void>;
  onCreateNewProject?: () => Promise<void>;
}

const SAVE_DESTINATION_LABELS: Record<SaveDestination, string> = {
  local: 'Lokalnie (offline)',
  firebase: 'Chmura Firebase',
  drive: 'Dysk Google',
  json: 'Plik JSON'
};

export function SettingsView({
  project,
  cloudUser = null,
  cloudStatus = 'off',
  onCloudSignIn,
  onCloudSignOut,
  onForceCloudSync,
  onLoadCloudProject,
  onDeleteCloudProject,
  onUpdateSettings,
  onImportProjectJson,
  onResetProject,
  localProjects = [],
  currentSaveDestination = 'local',
  onOpenSaveDestination,
  onOpenLocalProject,
  onDeleteLocalProject,
  onCreateNewProject
}: SettingsViewProps) {
  const toast = useStudioToast();
  const jsonInputRef = useRef<HTMLInputElement>(null);
  const [confirmMode, setConfirmMode] = useState<'empty' | null>(null);
  const [browserStorageInfo, setBrowserStorageInfo] = useState<BrowserStorageInfo | null>(null);
  const [isRequestingPersistence, setIsRequestingPersistence] = useState(false);

  const [cloudProjects, setCloudProjects] = useState<CloudProjectSummary[]>([]);
  const [loadingCloud, setLoadingCloud] = useState(false);
  const [cloudBusyId, setCloudBusyId] = useState<string | null>(null);
  const [confirmCloudDelete, setConfirmCloudDelete] = useState<CloudProjectSummary | null>(null);
  const [proxyStats, setProxyStats] = useState<{ count: number; totalBytes: number }>({
    count: 0,
    totalBytes: 0
  });
  const [isClearingProxies, setIsClearingProxies] = useState(false);
  const [whisperCacheStats, setWhisperCacheStats] = useState<{
    available: boolean;
    entryCount: number;
    totalBytes: number | null;
  }>({ available: typeof caches !== 'undefined', entryCount: 0, totalBytes: null });
  const [isClearingWhisperCache, setIsClearingWhisperCache] = useState(false);
  const [confirmWhisperCacheClear, setConfirmWhisperCacheClear] = useState(false);

  const proxyEnabled = isPreviewProxyEnabled(project.settings);
  const proxyTarget = getProxyTargetResolution();

  const refreshProxyStats = useCallback(async () => {
    try {
      const stats = await getProxyCacheStats();
      setProxyStats(stats);
    } catch {
      setProxyStats({ count: 0, totalBytes: 0 });
    }
  }, []);

  useEffect(() => {
    void refreshProxyStats();
    return subscribeProxyStore(() => {
      void refreshProxyStats();
    });
  }, [refreshProxyStats]);

  const refreshWhisperCacheStats = useCallback(async () => {
    const stats = await getWhisperModelCacheStats();
    setWhisperCacheStats(stats);
  }, []);

  useEffect(() => {
    void refreshWhisperCacheStats();
  }, [refreshWhisperCacheStats]);

  const refreshCloudProjects = useCallback(async () => {
    if (!cloudUser) {
      setCloudProjects([]);
      return;
    }
    setLoadingCloud(true);
    try {
      const items = await listCloudProjects();
      setCloudProjects(items);
    } catch {
      setCloudProjects([]);
    } finally {
      setLoadingCloud(false);
    }
  }, [cloudUser]);

  useEffect(() => {
    void refreshCloudProjects();
  }, [refreshCloudProjects]);

  useEffect(() => {
    let active = true;
    getBrowserStorageInfo()
      .then((info) => {
        if (active) setBrowserStorageInfo(info);
      })
      .catch(() => {
        if (active) {
          setBrowserStorageInfo({
            supported: false,
            persistent: false,
            usageBytes: null,
            quotaBytes: null
          });
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const handleProtectLocalStorage = async () => {
    setIsRequestingPersistence(true);
    try {
      const granted = await requestPersistentStorage(true);
      const info = await getBrowserStorageInfo();
      setBrowserStorageInfo(info);
      if (granted || info.persistent) {
        toast.showSuccess('Przeglądarka przyznała trwałą ochronę lokalnym danym Kapi-Studio.');
      } else {
        toast.showInfo(
          'Przeglądarka nie przyznała trwałej ochrony. Włącz synchronizację w chmurze lub kopię na Dysku Google.'
        );
      }
    } catch (reason) {
      toast.showError(
        reason instanceof Error ? reason.message : 'Nie udało się sprawdzić ochrony pamięci przeglądarki.'
      );
    } finally {
      setIsRequestingPersistence(false);
    }
  };

  const handleClearWhisperCache = async () => {
    setConfirmWhisperCacheClear(false);
    setIsClearingWhisperCache(true);
    try {
      await clearWhisperModelCache();
      await refreshWhisperCacheStats();
      const info = await getBrowserStorageInfo();
      setBrowserStorageInfo(info);
      toast.showSuccess('Wyczyszczono cache modelu AI. Projekty, materiały i napisy pozostały bez zmian.');
    } catch (reason) {
      toast.showError(
        reason instanceof Error ? reason.message : 'Nie udało się wyczyścić pamięci modelu AI.'
      );
    } finally {
      setIsClearingWhisperCache(false);
    }
  };

  const handleDownloadJson = () => {
    const clean = sanitizeProjectForStorage(project);
    const blob = new Blob([JSON.stringify(clean, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${slugifyFileName(project.name, 'projekt')}_kapi_studio.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast.showSuccess('Pobrano kopię zapasową projektu (.json).');
  };

  const handleUploadJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const migrated = migrateProjectToLatest(parsed);
      if (!migrated) {
        toast.showError('Wybrany plik nie jest poprawnym projektem Kapi-Studio.');
        return;
      }
      await onImportProjectJson(migrated);
      toast.showSuccess(`Wczytano projekt „${migrated.name}”.`);
    } catch (reason) {
      toast.showError(reason instanceof Error ? reason.message : 'Nie udało się odczytać pliku JSON.');
    } finally {
      e.target.value = '';
    }
  };

  return (
    <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar studio-scroll bg-[#0a0c0e]">
      <div className="max-w-4xl mx-auto w-full px-4 sm:px-6 py-5 sm:py-8 space-y-5 sm:space-y-6">
        <div>
          <h1 className="font-display text-xl sm:text-2xl font-bold text-white tracking-tight">Projekt i chmura</h1>
          <p className="text-xs sm:text-sm text-[#B4BECC] mt-1 leading-relaxed">
            Synchronizacja w chmurze, domyślne kadrowanie, miksowanie dźwięku oraz kopie zapasowe.
            Format i FPS zmienisz bezpośrednio na osi czasu oraz w eksporcie.
          </p>
        </div>

        {/* Multi-Project Hub with Save Destination Picker */}
        <section className="studio-card rounded-2xl bg-[#121518] border border-white/[0.06] p-4 sm:p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="studio-icon-badge w-9 h-9 rounded-xl flex items-center justify-center shrink-0">
                <FolderOpen className="w-4 h-4 text-[#F1D3A0]" />
              </div>
              <div className="min-w-0">
                <h2 className="font-display text-sm font-bold text-white">Moje projekty</h2>
                <p className="text-xs text-[#B4BECC] truncate">
                  Bieżący zapis: {SAVE_DESTINATION_LABELS[currentSaveDestination]}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {onOpenSaveDestination && (
                <button
                  type="button"
                  onClick={onOpenSaveDestination}
                  className="px-3.5 min-h-[40px] rounded-xl bg-[#C7A16B] hover:bg-[#F1D3A0] text-[#1C160D] text-xs font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>Gdzie zapisać?</span>
                </button>
              )}
              {onCreateNewProject && (
                <button
                  type="button"
                  onClick={() => void onCreateNewProject()}
                  className="px-3 min-h-[40px] rounded-xl bg-[#1b2025] hover:bg-[#232930] text-xs font-medium text-[#F5F7FA] flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5 text-[#C7A16B]" />
                  <span>Nowy projekt</span>
                </button>
              )}
            </div>
          </div>

          {/* Active Project Quick Statistics */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 py-3 border-t border-b border-white/[0.06] text-xs">
            <div>
              <span className="text-[11px] text-[#8E99AA] block">Ujęcia (V1)</span>
              <span className="font-mono tabular-nums font-semibold text-white">
                {project.timelineItems.length} ujęć
              </span>
            </div>
            <div>
              <span className="text-[11px] text-[#8E99AA] block">Warstwa V2 / T1</span>
              <span className="font-mono tabular-nums font-semibold text-white">
                {(project.overlayItems || []).length} nakł. · {project.textLayers.length} nap.
              </span>
            </div>
            <div>
              <span className="text-[11px] text-[#8E99AA] block">Ścieżki audio</span>
              <span className="font-mono tabular-nums font-semibold text-white">
                {project.audioTracks.length} ścieżek
              </span>
            </div>
            <div>
              <span className="text-[11px] text-[#8E99AA] block">Czas filmu</span>
              <span className="font-mono tabular-nums font-semibold text-[#F1D3A0]">
                {formatTimeSimple(
                  project.timelineItems.reduce((acc, item) => acc + item.duration, 0)
                )}
              </span>
            </div>
          </div>

          {localProjects.length > 0 && (
            <div className="divide-y divide-white/[0.06] border-b border-white/[0.06]">
              {localProjects.map((item) => {
                const isCurrent = item.id === project.id;
                return (
                  <div
                    key={item.id}
                    className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-semibold text-white truncate flex items-center gap-1.5">
                        <HardDrive className="w-3.5 h-3.5 text-[#C7A16B] shrink-0" />
                        <span className="truncate">{item.name}</span>
                        {isCurrent && (
                          <span className="font-normal text-[#F1D3A0] shrink-0">· Aktywny</span>
                        )}
                      </p>
                      <p className="text-[#A9B3C1] font-mono tabular-nums mt-0.5">
                        {item.aspectRatio} · {item.clipCount} plików · {formatTimeSimple(item.totalDurationSec)} ·{' '}
                        {SAVE_DESTINATION_LABELS[item.saveDestination]} · {formatDateShort(item.updatedAt)}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {!isCurrent && onOpenLocalProject && (
                        <button
                          type="button"
                          onClick={() => void onOpenLocalProject(item.id)}
                          className="px-3 min-h-[36px] rounded-lg bg-[#1b2025] hover:bg-[#C7A16B] hover:text-[#1C160D] text-[#F5F7FA] font-semibold cursor-pointer"
                        >
                          Otwórz
                        </button>
                      )}
                      {!isCurrent && onDeleteLocalProject && (
                        <button
                          type="button"
                          onClick={() => void onDeleteLocalProject(item.id)}
                          aria-label={`Usuń lokalny projekt ${item.name}`}
                          className="w-9 h-9 flex items-center justify-center rounded-lg text-[#A9B3C1] hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Firebase Cloud Sync Section */}
        <section className="studio-card rounded-2xl bg-[#121518] border border-white/[0.06] p-4 sm:p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="studio-icon-badge w-9 h-9 rounded-xl flex items-center justify-center shrink-0">
                <Cloud className="w-4 h-4 text-[#F1D3A0]" />
              </div>
              <div className="min-w-0">
                <h2 className="font-display text-sm font-bold text-white">Synchronizacja w chmurze</h2>
                <p className="text-xs text-[#B4BECC] truncate">
                  {cloudUser
                    ? `${cloudUser.email || 'Konto Google'} · ${
                        cloudStatus === 'syncing'
                          ? 'Synchronizacja...'
                          : cloudStatus === 'error'
                            ? 'Błąd synchronizacji'
                            : 'Zsynchronizowano'
                      }`
                    : 'Zapisuje projekty, sekwencje, napisy i historię eksportów między urządzeniami.'}
                </p>
              </div>
            </div>

            {cloudUser ? (
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={cloudStatus === 'syncing'}
                  onClick={() => {
                    if (onForceCloudSync) {
                      void onForceCloudSync().then(() => void refreshCloudProjects());
                    }
                  }}
                  className="px-3.5 min-h-[40px] rounded-xl bg-[#C7A16B] hover:bg-[#F1D3A0] text-[#1C160D] text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                >
                  {cloudStatus === 'syncing' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5" />
                  )}
                  <span>Synchronizuj teraz</span>
                </button>
                <button
                  type="button"
                  onClick={() => void onCloudSignOut?.()}
                  className="px-3 min-h-[40px] rounded-xl bg-[#1b2025] hover:bg-[#232930] text-xs font-medium text-[#F5F7FA] flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Wyloguj</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => void onCloudSignIn?.()}
                className="gsi-material-button shrink-0"
              >
                <div className="gsi-material-button-state" />
                <div className="gsi-material-button-content-wrapper">
                  <div className="gsi-material-button-icon">
                    <svg viewBox="0 0 48 48" style={{ display: 'block' }}>
                      <path
                        fill="#EA4335"
                        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                      />
                      <path
                        fill="#4285F4"
                        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                      />
                      <path
                        fill="#FBBC05"
                        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                      />
                      <path
                        fill="#34A853"
                        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                      />
                    </svg>
                  </div>
                  <span className="gsi-material-button-contents">Połącz konto Google</span>
                </div>
              </button>
            )}
          </div>

          {cloudUser && (
            <div className="pt-3 border-t border-white/[0.06] space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-[#A9B3C1]">
                  Projekty zapisane w chmurze ({cloudProjects.length})
                </span>
                <button
                  type="button"
                  onClick={() => void refreshCloudProjects()}
                  disabled={loadingCloud}
                  className="text-xs text-[#F1D3A0] hover:text-[#C7A16B] flex items-center gap-1 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingCloud ? 'animate-spin' : ''}`} />
                  <span>Odśwież</span>
                </button>
              </div>

              {loadingCloud && cloudProjects.length === 0 ? (
                <div className="space-y-2">
                  {[0, 1].map((idx) => (
                    <div key={idx} className="h-12 rounded-xl bg-[#1b2025] animate-pulse" />
                  ))}
                </div>
              ) : cloudProjects.length === 0 ? (
                <p className="text-xs text-[#7B8696] py-3">
                  Nie ma jeszcze zapisanych projektów w chmurze. Kliknij „Synchronizuj teraz”, aby zapisać bieżący.
                </p>
              ) : (
                <div className="divide-y divide-white/[0.06] border-t border-b border-white/[0.06]">
                  {cloudProjects.map((item) => {
                    const isCurrent = item.id === project.id;
                    return (
                      <div
                        key={item.id}
                        className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0">
                          <p className="font-semibold text-white truncate">
                            {item.name}
                            {isCurrent && <span className="ml-2 font-normal text-[#F1D3A0]">· Bieżący</span>}
                          </p>
                          <p className="text-[#A9B3C1] font-mono tabular-nums mt-0.5">
                            {item.aspectRatio} · {item.clipCount} plików · {formatTimeSimple(item.totalDurationSec)} ·{' '}
                            {formatDateShort(item.updatedAt)}
                          </p>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {!isCurrent && (
                            <button
                              type="button"
                              disabled={cloudBusyId === item.id}
                              onClick={() => {
                                if (!onLoadCloudProject) return;
                                setCloudBusyId(item.id);
                                void onLoadCloudProject(item.id).finally(() => setCloudBusyId(null));
                              }}
                              className="px-3 min-h-[36px] rounded-lg bg-[#1b2025] hover:bg-[#C7A16B] hover:text-[#1C160D] text-[#F5F7FA] font-semibold cursor-pointer disabled:opacity-50"
                            >
                              {cloudBusyId === item.id ? 'Wczytywanie…' : 'Wczytaj'}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setConfirmCloudDelete(item)}
                            aria-label={`Usuń ${item.name} z chmury`}
                            className="w-9 h-9 flex items-center justify-center rounded-lg text-[#A9B3C1] hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              <p className="text-[11px] text-[#7B8696]">
                Uwaga: chmura przechowuje strukturę osi czasu, napisy i ustawienia. Ciężkie pliki
                wideo/audio zapiszesz w całości przez Dysk Google.
              </p>
            </div>
          )}
        </section>

        {/* Framing & Visual Defaults */}
        <section className="studio-card rounded-2xl bg-[#121518] border border-white/[0.06] p-4 sm:p-5 space-y-4">
          <h2 className="font-display text-sm font-bold text-white">Domyślne kadrowanie i oprawa</h2>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className="space-y-1.5">
              <label htmlFor="set-fit" className="text-[#A9B3C1] font-medium block">
                Domyślne kadrowanie
              </label>
              <select
                id="set-fit"
                value={project.settings.fitMode}
                onChange={(e) => onUpdateSettings({ fitMode: e.target.value as FitMode })}
                className="w-full h-10 px-3 rounded-lg bg-[#0a0c0e] border border-white/[0.06] text-white focus:border-[#C7A16B] focus:outline-none"
              >
                <option value="fit">Dopasuj cały kadr</option>
                <option value="fill">Wypełnij ekran</option>
                <option value="blur">Rozmyte tło po bokach</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="set-letterbox" className="text-[#A9B3C1] font-medium block">
                Pasy kinowe (Letterbox)
              </label>
              <select
                id="set-letterbox"
                value={project.settings.letterbox}
                onChange={(e) => onUpdateSettings({ letterbox: e.target.value as LetterboxMode })}
                className="w-full h-10 px-3 rounded-lg bg-[#0a0c0e] border border-white/[0.06] text-white focus:border-[#C7A16B] focus:outline-none"
              >
                <option value="none">Brak pasów (pełny kadr)</option>
                <option value="1.85:1">Kinowy 1.85:1</option>
                <option value="2.39:1">Anamorficzny 2.39:1</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="set-watermark" className="text-[#A9B3C1] font-medium block">
                Znak wodny projektu
              </label>
              <input
                id="set-watermark"
                type="text"
                value={project.settings.watermarkText}
                placeholder="np. © Kapi-Studio"
                onChange={(e) => onUpdateSettings({ watermarkText: e.target.value })}
                className="w-full h-10 px-3 rounded-lg bg-[#0a0c0e] border border-white/[0.06] text-white placeholder:text-[#7B8696] focus:border-[#C7A16B] focus:outline-none"
              />
            </div>
          </div>

          {/* Preview Proxy Mode (540p mobile / 720p desktop) */}
          <div className="pt-3 border-t border-white/[0.06] flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between text-xs">
            <div className="min-w-0 space-y-0.5">
              <span className="font-semibold text-white block">
                Używaj proxy do podglądu ({proxyTarget.label})
              </span>
              <span className="text-[#A9B3C1] block leading-relaxed">
                Dla klipów powyżej 1080p lub o wysokim bitrate tworzy w tle lekką kopię roboczą w
                OPFS ({proxyTarget.label}). Eksport MP4 zawsze korzysta z oryginalnego pliku 4K.
              </span>
              {proxyStats.count > 0 && (
                <span className="text-[11px] font-mono tabular-nums text-[#7B8696] block">
                  Zapisane kopie proxy: {proxyStats.count} ({formatStorageBytes(proxyStats.totalBytes)})
                </span>
              )}
            </div>
            <div className="flex items-center gap-3 shrink-0">
              {proxyStats.count > 0 && (
                <button
                  type="button"
                  disabled={isClearingProxies}
                  onClick={() => {
                    setIsClearingProxies(true);
                    void clearAllCachedProxies()
                      .then(async () => {
                        await refreshProxyStats();
                        toast.showInfo('Wyczyszczono kopie proxy. Oryginalne pliki pozostały nietknięte.');
                      })
                      .finally(() => setIsClearingProxies(false));
                  }}
                  className="px-3 min-h-[36px] rounded-lg bg-[#1b2025] hover:bg-[#232930] text-[#F5F7FA] text-xs font-medium cursor-pointer disabled:opacity-50 whitespace-nowrap"
                >
                  {isClearingProxies ? 'Czyszczenie…' : 'Wyczyść proxy'}
                </button>
              )}
              <button
                type="button"
                role="switch"
                aria-checked={proxyEnabled}
                aria-label="Używaj proxy do podglądu"
                onClick={() => onUpdateSettings({ usePreviewProxy: !proxyEnabled })}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-[#C7A16B] ${
                  proxyEnabled ? 'bg-[#C7A16B]' : 'bg-[#232930]'
                }`}
              >
                <span
                  className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform duration-200 ${
                    proxyEnabled ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>
          </div>
        </section>

        {/* Audio & Playback Preferences (single-elevation divider layout) */}
        <section className="studio-card rounded-2xl bg-[#121518] border border-white/[0.06] p-4 sm:p-5 space-y-4">
          <h2 className="font-display text-sm font-bold text-white">Miksowanie dźwięku</h2>

          <div className="divide-y divide-white/[0.06] text-xs">
            <div className="flex items-center justify-between gap-4 py-3.5">
              <div className="min-w-0">
                <span className="font-semibold text-white block">
                  Automatyczne ściszanie muzyki (Ducking)
                </span>
                <span className="text-[#A9B3C1]">
                  Ścisza podkład muzyczny podczas mówienia lektora
                </span>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={project.settings.audioDucking}
                aria-label="Automatyczne ściszanie muzyki (Ducking)"
                onClick={() => onUpdateSettings({ audioDucking: !project.settings.audioDucking })}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-[#C7A16B] ${
                  project.settings.audioDucking ? 'bg-[#C7A16B]' : 'bg-[#232930]'
                }`}
              >
                <span
                  className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform duration-200 ${
                    project.settings.audioDucking ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            <div
              className={`py-3.5 space-y-2 transition-opacity ${
                project.settings.audioDucking ? 'opacity-100' : 'opacity-45'
              }`}
            >
              <div className="flex justify-between">
                <span className="font-semibold text-white">Siła ściszania (Ducking)</span>
                <span className="font-mono tabular-nums text-[#F1D3A0]">
                  {project.settings.duckingIntensity}%
                </span>
              </div>
              <input
                type="range"
                min={20}
                max={90}
                disabled={!project.settings.audioDucking}
                value={project.settings.duckingIntensity}
                aria-label="Siła automatycznego ściszania muzyki"
                onChange={(e) =>
                  onUpdateSettings({ duckingIntensity: parseInt(e.target.value, 10) })
                }
                className="w-full accent-[#C7A16B] cursor-pointer disabled:cursor-not-allowed"
              />
            </div>

            <div className="py-3 grid grid-cols-1 sm:grid-cols-2 gap-5">
              <div className="space-y-2">
                <div className="flex justify-between gap-2">
                  <span className="font-semibold text-white">Głośność odsłuchu w edytorze</span>
                  <span className="font-mono tabular-nums text-[#F1D3A0]">
                    {Math.round((project.settings.previewVolume ?? 0.9) * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={Math.round((project.settings.previewVolume ?? 0.9) * 100)}
                  aria-label="Głośność odsłuchu podglądu"
                  onChange={(e) =>
                    onUpdateSettings({ previewVolume: parseInt(e.target.value, 10) / 100 })
                  }
                  className="w-full accent-[#C7A16B] cursor-pointer"
                />
                <p className="text-[11px] text-[#7B8696]">
                  Nie zmienia głośności wyeksportowanego filmu.
                </p>
              </div>

              <div className="space-y-2">
                <div className="flex justify-between gap-2">
                  <span className="font-semibold text-white">Poziom wyjściowy eksportu</span>
                  <span className="font-mono tabular-nums text-[#F1D3A0]">
                    {Math.round((project.settings.masterVolume ?? 0.9) * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={Math.round((project.settings.masterVolume ?? 0.9) * 100)}
                  aria-label="Poziom wyjściowy dźwięku w eksporcie"
                  onChange={(e) =>
                    onUpdateSettings({ masterVolume: parseInt(e.target.value, 10) / 100 })
                  }
                  className="w-full accent-[#C7A16B] cursor-pointer"
                />
                <p className="text-[11px] text-[#7B8696]">
                  Wpływa wyłącznie na miks dźwięku w pliku końcowym.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Local Storage & JSON Backup */}
        <section className="studio-card rounded-2xl bg-[#121518] border border-white/[0.06] p-4 sm:p-5 space-y-4">
          <div>
            <h2 className="font-display text-sm font-bold text-white">Pamięć lokalna i kopia JSON</h2>
            <p className="text-xs text-[#A9B3C1] mt-0.5">
              Nowe pliki mediów zapisywane są strumieniowo w OPFS (z automatycznym powrotem do
              IndexedDB dla starszych projektów i przeglądarek). Plik JSON przenosi strukturę osi
              czasu i napisów bez osadzania ciężkich plików wideo/audio.
            </p>
          </div>

          <div className="flex flex-col gap-3 pt-2 border-t border-white/[0.06] sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <p className="text-xs font-semibold text-white">
                Pamięć przeglądarki ·{' '}
                <span className={browserStorageInfo?.persistent ? 'text-[#22C55E]' : 'text-[#F1D3A0]'}>
                  {browserStorageInfo?.persistent ? 'Ochrona aktywna' : 'Ochrona nieaktywna'}
                </span>
              </p>
              <p className="mt-0.5 text-[11px] font-mono tabular-nums text-[#A9B3C1]">
                Zajętość: {formatStorageBytes(browserStorageInfo?.usageBytes ?? null)} /{' '}
                {formatStorageBytes(browserStorageInfo?.quotaBytes ?? null)}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleProtectLocalStorage()}
              disabled={!browserStorageInfo?.supported || browserStorageInfo.persistent || isRequestingPersistence}
              className="min-h-[40px] shrink-0 rounded-xl bg-[#1b2025] hover:bg-[#232930] px-3.5 text-xs font-semibold text-[#F5F7FA] disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
            >
              {isRequestingPersistence
                ? 'Sprawdzam…'
                : browserStorageInfo?.persistent
                  ? 'Dane chronione'
                  : 'Chroń lokalne dane'}
            </button>
          </div>

          <div className="flex flex-col gap-3 pt-3 border-t border-white/[0.06] sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 space-y-0.5">
              <p className="text-xs font-semibold text-white">Cache modelu AI (Whisper)</p>
              <p className="text-[11px] text-[#A9B3C1] leading-relaxed">
                To pobrane pliki modelu do transkrypcji, a nie napisy ani pliki wideo. Usunięcie
                cache zwolni miejsce; przy następnej transkrypcji model zostanie pobrany ponownie.
              </p>
              <p className="text-[11px] font-mono tabular-nums text-[#7B8696]">
                {!whisperCacheStats.available
                  ? 'Cache Storage niedostępne'
                  : whisperCacheStats.entryCount === 0
                    ? 'Brak pobranych plików modelu'
                    : `${whisperCacheStats.entryCount} plików · ${whisperCacheStats.totalBytes === null ? 'rozmiar niedostępny' : formatStorageBytes(whisperCacheStats.totalBytes)}`}
              </p>
            </div>
            <button
              type="button"
              disabled={!whisperCacheStats.available || whisperCacheStats.entryCount === 0 || isClearingWhisperCache}
              onClick={() => setConfirmWhisperCacheClear(true)}
              className="min-h-[40px] shrink-0 rounded-xl bg-[#1b2025] hover:bg-[#232930] px-3.5 text-xs font-semibold text-[#F5F7FA] disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer whitespace-nowrap"
            >
              {isClearingWhisperCache ? 'Czyszczenie…' : 'Wyczyść cache AI'}
            </button>
          </div>

          <input
            ref={jsonInputRef}
            type="file"
            accept=".json,application/json"
            onChange={(e) => void handleUploadJson(e)}
            className="hidden"
          />

          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={handleDownloadJson}
              className="px-4 min-h-[42px] rounded-xl bg-[#1b2025] hover:bg-[#232930] text-xs sm:text-sm font-medium text-white flex items-center gap-2 cursor-pointer"
            >
              <Download className="w-4 h-4 text-[#C7A16B]" />
              <span>Zapisz strukturę (.json)</span>
            </button>

            <button
              type="button"
              onClick={() => jsonInputRef.current?.click()}
              className="px-4 min-h-[42px] rounded-xl bg-[#1b2025] hover:bg-[#232930] text-xs sm:text-sm font-medium text-white flex items-center gap-2 cursor-pointer"
            >
              <Upload className="w-4 h-4 text-[#C7A16B]" />
              <span>Wczytaj strukturę (.json)</span>
            </button>
          </div>
        </section>

        {/* Reset Zone */}
        <section className="studio-card rounded-2xl bg-[#121518] border border-white/[0.06] p-4 sm:p-5 space-y-4">
          <div>
            <h2 className="font-display text-sm font-bold text-white">Zarządzanie projektem</h2>
            <p className="text-xs text-[#A9B3C1] mt-0.5">
              Usuń lokalne klipy, napisy i ścieżki, aby rozpocząć nowy pusty projekt.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => setConfirmMode('empty')}
              className="px-4 min-h-[42px] rounded-xl bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-xs sm:text-sm font-medium text-rose-300 flex items-center gap-2 cursor-pointer"
            >
              <Trash2 className="w-4 h-4" />
              <span>Nowy pusty projekt</span>
            </button>
          </div>
        </section>

        <ConfirmModal
          isOpen={confirmMode !== null}
          title="Rozpocząć nowy pusty projekt?"
          message="Wszystkie lokalne pliki, napisy i ścieżki z bieżącego projektu zostaną usunięte."
          confirmLabel="Wyczyść projekt"
          destructive
          onConfirm={async () => {
            setConfirmMode(null);
            await onResetProject('empty');
            toast.showSuccess('Utworzono czysty, pusty projekt.');
          }}
          onCancel={() => setConfirmMode(null)}
        />

        <ConfirmModal
          isOpen={confirmWhisperCacheClear}
          title="Wyczyścić cache modelu AI?"
          message="Zostaną usunięte wyłącznie pobrane pliki modelu Whisper z pamięci przeglądarki. Projekty, materiały wideo/audio i wygenerowane napisy pozostaną bez zmian. Następna transkrypcja pobierze model ponownie."
          confirmLabel="Wyczyść cache AI"
          destructive
          onCancel={() => setConfirmWhisperCacheClear(false)}
          onConfirm={() => void handleClearWhisperCache()}
        />

        <ConfirmModal
          isOpen={confirmCloudDelete !== null}
          title="Usunąć projekt z chmury?"
          message={
            confirmCloudDelete
              ? `Czy na pewno usunąć wpis projektu „${confirmCloudDelete.name}” z chmury Firebase?`
              : ''
          }
          confirmLabel="Usuń z chmury"
          destructive
          onCancel={() => setConfirmCloudDelete(null)}
          onConfirm={() => {
            const target = confirmCloudDelete;
            setConfirmCloudDelete(null);
            if (!target || !onDeleteCloudProject) return;
            void onDeleteCloudProject(target.id).then(() => void refreshCloudProjects());
          }}
        />
      </div>
    </div>
  );
}
