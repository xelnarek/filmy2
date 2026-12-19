import React, { useState, useEffect, useRef } from 'react';
import {
  Film,
  Scissors,
  Download,
  Settings,
  Undo2,
  Redo2,
  X,
  Save,
  Edit2,
  Cloud,
  Smartphone,
  AlertCircle,
  Check,
  Loader2,
  MoreVertical,
  Share2,
  Keyboard
} from 'lucide-react';
import { useToast } from '../common/ToastContext';

export type StudioTab = 'montage' | 'media' | 'export' | 'settings';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

interface StudioLayoutProps {
  children: React.ReactNode;
  activeTab: StudioTab;
  onTabChange: (tab: StudioTab) => void;
  projectName: string;
  onProjectNameChange: (name: string) => void;
  saveStatus: 'saved' | 'saving' | 'unsaved' | 'error';
  lastSavedAt: string | null;
  cloudStatus?: 'off' | 'syncing' | 'synced' | 'error';
  cloudUserEmail?: string | null;
  onSaveNow: () => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onOpenDrive: () => void;
  onOpenSaveDestination?: () => void;
  onOpenShortcuts?: () => void;
}

const NAV_ITEMS: Array<{
  id: StudioTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'montage', label: 'Edytor', icon: Scissors },
  { id: 'media', label: 'Biblioteka', icon: Film },
  { id: 'export', label: 'Eksport', icon: Download },
  { id: 'settings', label: 'Projekt', icon: Settings }
];

export function StudioLayout({
  children,
  activeTab,
  onTabChange,
  projectName,
  onProjectNameChange,
  saveStatus,
  lastSavedAt,
  cloudStatus = 'off',
  cloudUserEmail = null,
  onSaveNow,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onOpenDrive,
  onOpenSaveDestination,
  onOpenShortcuts
}: StudioLayoutProps) {
  const toast = useToast();
  const [isMoreMenuOpen, setIsMoreMenuOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const [isEditingName, setIsEditingName] = useState(false);
  const [draftName, setDraftName] = useState(projectName);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [installHelpOpen, setInstallHelpOpen] = useState(false);
  const [appInstalled, setAppInstalled] = useState(
    typeof window !== 'undefined' &&
      (window.matchMedia('(display-mode: standalone)').matches ||
        Boolean((navigator as Navigator & { standalone?: boolean }).standalone))
  );

  useEffect(() => {
    if (!isEditingName) setDraftName(projectName);
  }, [projectName, isEditingName]);

  useEffect(() => {
    const onBeforeInstall = (event: Event) => {
      event.preventDefault();
      setInstallPrompt(event as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setAppInstalled(true);
      setInstallPrompt(null);
      setInstallHelpOpen(false);
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  useEffect(() => {
    if (!isMoreMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setIsMoreMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [isMoreMenuOpen]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) return;
      if (e.key === 'Escape') {
        setIsMoreMenuOpen(false);
        setInstallHelpOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const commitName = () => {
    setIsEditingName(false);
    const cleaned = draftName.trim();
    if (cleaned && cleaned !== projectName) {
      onProjectNameChange(cleaned);
    } else {
      setDraftName(projectName);
    }
  };

  const handleInstallApp = async () => {
    if (appInstalled) return;
    if (!installPrompt) {
      setInstallHelpOpen(true);
      return;
    }
    try {
      await installPrompt.prompt();
      const result = await installPrompt.userChoice;
      if (result.outcome === 'accepted') setAppInstalled(true);
    } finally {
      setInstallPrompt(null);
    }
  };

  const isBusySaving = saveStatus === 'saving' || cloudStatus === 'syncing';
  const hasError = saveStatus === 'error' || cloudStatus === 'error';

  const saveLabel = isBusySaving
    ? 'Zapisywanie'
    : hasError
      ? 'Błąd zapisu'
      : saveStatus === 'unsaved'
        ? 'Zapisz'
        : cloudStatus === 'synced'
          ? 'W chmurze'
          : lastSavedAt
            ? `${lastSavedAt}`
            : 'Zapisano';

  const saveTitle =
    hasError
      ? 'Nie udało się zapisać zmian — kliknij, aby spróbować ponownie (Ctrl+S)'
      : cloudUserEmail && cloudStatus === 'synced'
        ? `Zapisano lokalnie i zsynchronizowano z kontem ${cloudUserEmail} (Ctrl+S)`
        : 'Zapisz projekt (Ctrl+S)';

  const driveStatusTitle =
    cloudStatus === 'syncing'
      ? 'Dysk Google i chmura — trwa synchronizacja…'
      : cloudStatus === 'error'
        ? 'Dysk Google — problem z synchronizacją. Kliknij, aby otworzyć.'
        : cloudStatus === 'synced'
          ? `Dysk Google${cloudUserEmail ? ` (${cloudUserEmail})` : ''} — połączenie aktywne`
          : 'Dysk Google — kliknij, aby zapisać lub wczytać kopię projektu';

  const driveDotClass =
    cloudStatus === 'syncing'
      ? 'bg-[#00C2CB] animate-pulse'
      : cloudStatus === 'error'
        ? 'bg-rose-400'
        : cloudStatus === 'synced'
          ? 'bg-[#22C55E]'
          : '';

  return (
    <div className="studio-shell h-[100dvh] min-h-0 w-full max-w-full flex flex-col overflow-hidden bg-[#0a0c0e] text-[#F5F7FA]">
      {/* Unified Header: Brand + Project Name + History + 4 Main Tabs + Drive Pill + Save */}
      <header className="min-h-[calc(48px+env(safe-area-inset-top))] shrink-0 pt-[env(safe-area-inset-top)] bg-[#121518] border-b border-white/[0.06] px-2.5 sm:px-4 flex items-center justify-between gap-1 sm:gap-3 z-30">
        {/* Zone 1: Brand Mark + Editable Project Title */}
        <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 flex-1">
          <button
            type="button"
            onClick={() => onTabChange('montage')}
            className="flex items-center gap-2 shrink-0 cursor-pointer group min-h-[44px] min-w-[44px] lg:min-h-8 lg:min-w-0 justify-center lg:justify-start lg:pr-3 lg:mr-0.5 lg:border-r lg:border-white/[0.06]"
            title="Kapi-Studio"
            aria-label="Kapi-Studio — przejdź do edytora"
          >
            <div className="w-[26px] h-[26px] rounded-lg bg-[#00C2CB] text-[#051416] flex items-center justify-center transition-transform group-hover:scale-105">
              <Scissors className="w-3.5 h-3.5 stroke-[2.4]" />
            </div>
            <span className="hidden lg:inline font-display font-bold text-[15px] tracking-tight text-white whitespace-nowrap">
              Kapi-Studio
            </span>
          </button>

          {isEditingName ? (
            <input
              type="text"
              value={draftName}
              onChange={(e) => setDraftName(e.target.value)}
              onBlur={commitName}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitName();
                if (e.key === 'Escape') {
                  setDraftName(projectName);
                  setIsEditingName(false);
                }
              }}
              aria-label="Nazwa projektu"
              autoFocus
              className="bg-[#0a0c0e] border border-[#00C2CB] rounded-lg px-2.5 py-1.5 text-sm font-semibold text-white w-full max-w-[220px] focus:outline-none"
            />
          ) : (
            <button
              type="button"
              onClick={() => setIsEditingName(true)}
              className="flex items-center gap-1 px-1.5 min-h-[40px] lg:min-h-8 rounded-lg hover:bg-white/[0.05] text-left min-w-0 max-w-[108px] sm:max-w-[180px] xl:max-w-[240px] cursor-pointer group transition-colors"
              title="Kliknij, aby zmienić nazwę projektu"
            >
              <span className="font-display font-semibold text-[12px] sm:text-sm text-white truncate">
                {projectName}
              </span>
              <Edit2 className="w-3.5 h-3.5 text-[#8894A6] group-hover:text-[#2DD4DF] shrink-0 transition-colors" />
            </button>
          )}
        </div>

        {/* Zone 2: History Controls */}
        <div className="hidden sm:flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={onUndo}
            disabled={!canUndo}
            className="w-9 h-9 sm:w-10 sm:h-10 lg:w-8 lg:h-8 flex items-center justify-center rounded-lg text-[#B4BECC] hover:text-white hover:bg-[#1b2025] disabled:opacity-30 active:scale-95 cursor-pointer transition-all"
            aria-label="Cofnij"
            title="Cofnij (Ctrl+Z)"
          >
            <Undo2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={onRedo}
            disabled={!canRedo}
            className="w-9 h-9 sm:w-10 sm:h-10 lg:w-8 lg:h-8 flex items-center justify-center rounded-lg text-[#B4BECC] hover:text-white hover:bg-[#1b2025] disabled:opacity-30 active:scale-95 cursor-pointer transition-all"
            aria-label="Ponów"
            title="Ponów (Ctrl+Y)"
          >
            <Redo2 className="w-4 h-4" />
          </button>
        </div>

        {/* Desktop primary navigation: unified 4 tabs */}
        <nav
          aria-label="Nawigacja główna"
          className="hidden lg:flex items-center gap-0.5 shrink-0 rounded-xl border border-white/[0.06] bg-[#0a0c0e] p-1"
        >
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  onTabChange(item.id);
                  setIsMoreMenuOpen(false);
                }}
                aria-current={isActive ? 'page' : undefined}
                className={`h-8 px-3 xl:px-3.5 rounded-lg flex items-center justify-center gap-1.5 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors duration-150 cursor-pointer ${
                  isActive
                    ? 'bg-[#00C2CB]/16 text-[#2DD4DF] border border-[#00C2CB]/35'
                    : 'text-[#B2BCCB] hover:text-white hover:bg-[#1b2025] border border-transparent'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Google Drive Sync Pill + Save + Optional PWA Install */}
        <div className="flex items-center gap-1 sm:gap-2 shrink-0">
          <button
            type="button"
            onClick={onOpenDrive}
            title={driveStatusTitle}
            aria-label={driveStatusTitle}
            className="w-8 h-8 sm:min-h-[40px] sm:min-w-[40px] lg:min-h-8 lg:min-w-0 lg:w-auto lg:px-2.5 flex items-center justify-center gap-1.5 rounded-lg bg-[#1b2025] hover:bg-[#232930] border border-white/[0.06] text-xs font-medium text-[#C8D0DC] hover:text-white active:scale-95 transition-all cursor-pointer whitespace-nowrap shrink-0"
          >
            <span className="relative flex items-center justify-center shrink-0">
              <Cloud className="w-3.5 h-3.5 text-[#00C2CB]" />
              {driveDotClass && (
                <span
                  aria-hidden="true"
                  className={`absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full ring-1 ring-[#1b2025] ${driveDotClass}`}
                />
              )}
            </span>
            <span className="hidden xl:inline">Dysk Google</span>
          </button>

          <button
            type="button"
            onClick={onOpenSaveDestination || onSaveNow}
            title={onOpenSaveDestination ? 'Wybierz miejsce zapisu projektu (Ctrl+S)' : saveTitle}
            aria-label={onOpenSaveDestination ? 'Wybierz miejsce zapisu projektu' : saveTitle}
            className={`w-8 h-8 sm:w-auto sm:min-h-[40px] sm:min-w-[40px] lg:min-h-8 lg:min-w-0 sm:px-2.5 flex items-center justify-center gap-1.5 rounded-lg text-xs font-medium active:scale-95 transition-all cursor-pointer whitespace-nowrap shrink-0 ${
              hasError
                ? 'bg-rose-500/15 text-rose-300 border border-rose-500/35 hover:bg-rose-500/25'
                : saveStatus === 'unsaved'
                  ? 'bg-[#00C2CB]/15 text-[#2DD4DF] border border-[#00C2CB]/40 hover:bg-[#00C2CB]/25'
                  : 'bg-[#1b2025] text-[#B4BECC] hover:text-white hover:bg-[#232930] border border-white/[0.06]'
            }`}
          >
            {isBusySaving ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#00C2CB]" />
            ) : hasError ? (
              <AlertCircle className="w-3.5 h-3.5" />
            ) : saveStatus === 'saved' ? (
              <Check className="w-3.5 h-3.5 text-[#22C55E]" />
            ) : (
              <Save className="w-3.5 h-3.5" />
            )}
            <span className="hidden sm:inline font-mono tabular-nums text-[11px]">{saveLabel}</span>
          </button>

          <div ref={moreMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setIsMoreMenuOpen((prev) => !prev)}
              aria-label="Opcje aplikacji"
              aria-expanded={isMoreMenuOpen}
              aria-haspopup="menu"
              className="w-8 h-8 sm:w-10 sm:h-10 lg:w-8 lg:h-8 flex items-center justify-center rounded-lg bg-[#1b2025] hover:bg-[#232930] border border-white/[0.06] text-[#B4BECC] hover:text-white active:scale-95 transition-all cursor-pointer"
            >
              <MoreVertical className="w-4 h-4" />
            </button>

            {isMoreMenuOpen && (
              <div
                role="menu"
                aria-label="Opcje aplikacji"
                className="animate-fade-slide-in absolute right-0 top-12 lg:top-10 w-[min(17rem,calc(100vw-1rem))] rounded-2xl bg-[#121518] border border-white/[0.08] shadow-[0_16px_40px_rgba(0,0,0,0.72)] p-1.5 z-50 divide-y divide-white/[0.04]"
              >
                <div className="space-y-0.5 pb-1 sm:hidden">
                  <button
                    type="button"
                    role="menuitem"
                    disabled={!canUndo}
                    onClick={() => {
                      setIsMoreMenuOpen(false);
                      onUndo();
                    }}
                    className="w-full flex items-center gap-2.5 px-3 min-h-[42px] rounded-xl text-xs font-medium text-[#F5F7FA] hover:bg-[#1b2025] disabled:opacity-35 disabled:cursor-not-allowed transition-all cursor-pointer text-left"
                  >
                    <Undo2 className="w-4 h-4 text-[#2DD4DF] shrink-0" />
                    <span>Cofnij ostatnią zmianę</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={!canRedo}
                    onClick={() => {
                      setIsMoreMenuOpen(false);
                      onRedo();
                    }}
                    className="w-full flex items-center gap-2.5 px-3 min-h-[42px] rounded-xl text-xs font-medium text-[#F5F7FA] hover:bg-[#1b2025] disabled:opacity-35 disabled:cursor-not-allowed transition-all cursor-pointer text-left"
                  >
                    <Redo2 className="w-4 h-4 text-[#2DD4DF] shrink-0" />
                    <span>Ponów ostatnią zmianę</span>
                  </button>
                </div>

                <div className="space-y-0.5 pb-1">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setIsMoreMenuOpen(false);
                      const appUrl = new URL('./', window.location.href).toString();
                      if (!navigator.clipboard?.writeText) {
                        toast.showInfo(appUrl);
                        return;
                      }
                      void navigator.clipboard
                        .writeText(appUrl)
                        .then(() => toast.showSuccess('Skopiowano pełny link do aplikacji do schowka!'))
                        .catch(() => toast.showInfo(appUrl));
                    }}
                    className="w-full flex items-center gap-2.5 px-3 min-h-[42px] rounded-xl text-xs font-medium text-[#F5F7FA] hover:bg-[#1b2025] active:scale-[0.98] transition-all cursor-pointer text-left"
                  >
                    <Share2 className="w-4 h-4 text-[#00C2CB] shrink-0" />
                    <span className="truncate">Kopiuj publiczny link</span>
                  </button>

                  {onOpenShortcuts && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setIsMoreMenuOpen(false);
                        onOpenShortcuts();
                      }}
                      className="w-full flex items-center gap-2.5 px-3 min-h-[42px] rounded-xl text-xs font-medium text-[#F5F7FA] hover:bg-[#1b2025] active:scale-[0.98] transition-all cursor-pointer text-left"
                    >
                      <Keyboard className="w-4 h-4 text-[#2DD4DF] shrink-0" />
                      <span className="truncate">Skróty klawiszowe (Ctrl+/)</span>
                    </button>
                  )}
                </div>

                {!appInstalled && (
                  <div className="pt-1">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setIsMoreMenuOpen(false);
                        void handleInstallApp();
                      }}
                      className="w-full flex items-center gap-2.5 px-3 min-h-[42px] rounded-xl text-xs font-medium text-[#F5F7FA] hover:bg-[#1b2025] active:scale-[0.98] transition-all cursor-pointer text-left"
                    >
                      <Smartphone className="w-4 h-4 text-[#2DD4DF] shrink-0" />
                      <span className="truncate">Zainstaluj aplikację</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Active View Viewport (100% full width across all breakpoints) */}
      <main className="flex-1 min-h-0 w-full overflow-hidden flex flex-col pb-[calc(56px+env(safe-area-inset-bottom))] lg:pb-0">
        {children}
      </main>

      {/* Mobile and tablet navigation; desktop uses the top navigation. */}
      <nav
        aria-label="Nawigacja główna"
        className="fixed bottom-0 left-0 right-0 z-40 h-[calc(56px+env(safe-area-inset-bottom))] lg:hidden bg-[#121518]/98 border-t border-white/[0.06] px-1.5 pb-safe flex items-center justify-center backdrop-blur-md"
      >
        <div className="w-full max-w-2xl grid grid-cols-4 gap-1 items-center">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  onTabChange(item.id);
                  setIsMoreMenuOpen(false);
                }}
                aria-current={isActive ? 'page' : undefined}
                className={`relative flex flex-col items-center justify-center gap-1 min-h-[44px] rounded-xl active:scale-[0.97] transition-colors duration-150 cursor-pointer whitespace-nowrap ${
                  isActive
                    ? 'text-[#2DD4DF] font-semibold bg-[#00C2CB]/[0.12]'
                    : 'text-[#B2BCCB] hover:text-white hover:bg-[#1b2025] font-medium'
                }`}
              >
                {isActive && (
                  <span
                    aria-hidden="true"
                    className="absolute top-0 left-1/2 -translate-x-1/2 w-7 h-[2px] rounded-full bg-[#2DD4DF]"
                  />
                )}
                <Icon className="w-[18px] h-[18px] shrink-0" />
                <span className="text-[11px] leading-none">{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {installHelpOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Instalacja Kapi-Studio"
          className="fixed inset-0 z-[95] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm animate-fade-in"
          onClick={() => setInstallHelpOpen(false)}
        >
          <div
            className="studio-card w-full max-w-md space-y-4 rounded-2xl border border-white/[0.06] bg-[#121518] p-5"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-white">Zainstaluj Kapi-Studio</h2>
                <p className="mt-1 text-xs text-[#B4BECC]">
                  Aplikacja uruchomi się w osobnym oknie i zachowa lokalne projekty offline.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInstallHelpOpen(false)}
                aria-label="Zamknij"
                className="w-11 h-11 lg:w-9 lg:h-9 flex items-center justify-center rounded-lg text-[#B4BECC] hover:bg-[#1b2025] hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="divide-y divide-white/[0.06] text-xs leading-relaxed text-[#B4BECC]">
              <div className="py-2.5">
                <p className="font-semibold text-white">Android / Chrome</p>
                <p className="mt-0.5">Otwórz menu przeglądarki i wybierz „Zainstaluj aplikację” lub „Dodaj do ekranu głównego”.</p>
              </div>
              <div className="py-2.5">
                <p className="font-semibold text-white">iPhone / iPad</p>
                <p className="mt-0.5">W Safari kliknij „Udostępnij”, a następnie „Do ekranu początkowego”.</p>
              </div>
              <div className="py-2.5">
                <p className="font-semibold text-white">Komputer / Chrome / Edge</p>
                <p className="mt-0.5">Kliknij ikonę instalacji w pasku adresu przeglądarki.</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setInstallHelpOpen(false)}
              className="min-h-[44px] w-full rounded-xl bg-[#00C2CB] text-xs font-bold text-[#061517] hover:bg-[#2DD4DF] active:scale-[0.98] transition-all cursor-pointer"
            >
              Gotowe
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
