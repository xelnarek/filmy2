import React, { useCallback, useEffect, useState } from 'react';
import type { GoogleDriveUser } from '../../core/googleDriveAuth';
import {
  AlertCircle,
  Cloud,
  Download,
  Film,
  FolderOpen,
  Image as ImageIcon,
  LoaderCircle,
  LogOut,
  Music,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  UploadCloud,
  X
} from 'lucide-react';
import type { ProjectState } from '../../types/project';
import {
  downloadDriveMediaFile,
  DriveApiError,
  findExistingProjectFolder,
  listDriveMediaFiles,
  listKapiDriveProjects,
  loadProjectFromGoogleDrive,
  saveProjectToGoogleDrive,
  trashDriveProject,
  type DriveMediaFile,
  type GoogleDriveProject
} from '../../core/googleDrive';
import {
  googleSignIn,
  initAuth,
  invalidateAccessToken,
  logout
} from '../../core/googleDriveAuth';
import { ConfirmModal } from '../common/ConfirmModal';

interface GoogleDriveModalProps {
  isOpen: boolean;
  onClose: () => void;
  project: ProjectState;
  onImportProject: (project: ProjectState) => Promise<void>;
  onImportMediaFiles: (files: File[]) => Promise<void>;
  onProjectSavedToDrive?: (folderId: string, clipDriveFileIds: Record<string, string>) => void;
}

type DriveSectionTab = 'projects' | 'media';
type BusyAction = 'save' | 'refresh-projects' | 'load' | 'delete-project' | 'refresh-media' | 'import-media' | null;

type PendingConfirm =
  | { kind: 'overwrite'; existingName: string }
  | { kind: 'trash'; project: GoogleDriveProject }
  | null;

function formatDate(value?: string): string {
  if (!value) return 'Data nieznana';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? 'Data nieznana'
    : date.toLocaleString('pl-PL', { dateStyle: 'medium', timeStyle: 'short' });
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function GoogleSignInButton({
  onClick,
  disabled,
  loading
}: {
  onClick: () => void;
  disabled: boolean;
  loading: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="gsi-material-button"
    >
      <div className="gsi-material-button-state" />
      <div className="gsi-material-button-content-wrapper">
        <div className="gsi-material-button-icon">
          <svg
            version="1.1"
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 48 48"
            style={{ display: 'block' }}
          >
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
            <path fill="none" d="M0 0h48v48H0z" />
          </svg>
        </div>
        <span className="gsi-material-button-contents">
          {loading ? 'Łączenie...' : 'Połącz konto Google'}
        </span>
        <span style={{ display: 'none' }}>Połącz konto Google</span>
      </div>
    </button>
  );
}

export function GoogleDriveModal({
  isOpen,
  onClose,
  project,
  onImportProject,
  onImportMediaFiles,
  onProjectSavedToDrive
}: GoogleDriveModalProps) {
  const [isCheckingAuth, setIsCheckingAuth] = useState(true);
  const [needsAuth, setNeedsAuth] = useState(true);
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<GoogleDriveUser | null>(null);
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [authNotice, setAuthNotice] = useState<string | null>(null);

  const [sectionTab, setSectionTab] = useState<DriveSectionTab>('projects');
  const [savedProjects, setSavedProjects] = useState<GoogleDriveProject[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState('');
  const [mediaFiles, setMediaFiles] = useState<DriveMediaFile[]>([]);
  const [nextMediaPageToken, setNextMediaPageToken] = useState<string | null>(null);
  const [mediaSearch, setMediaSearch] = useState('');
  const [loadingProjects, setLoadingProjects] = useState(false);
  const [loadingMedia, setLoadingMedia] = useState(false);
  const [importingFileId, setImportingFileId] = useState<string | null>(null);

  const [busy, setBusy] = useState<BusyAction>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm>(null);

  useEffect(() => {
    const unsubscribe = initAuth(
      (signedInUser, accessToken) => {
        setUser(signedInUser);
        setToken(accessToken);
        setNeedsAuth(false);
        setIsCheckingAuth(false);
      },
      () => {
        setUser(null);
        setToken(null);
        setNeedsAuth(true);
        setIsCheckingAuth(false);
      }
    );
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!isOpen || pendingConfirm) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, pendingConfirm, onClose]);

  const handleApiError = useCallback((reason: unknown, fallbackMessage: string) => {
    if (reason instanceof DriveApiError && reason.status === 401) {
      invalidateAccessToken();
      setToken(null);
      setNeedsAuth(true);
      setAuthNotice('Sesja Google wygasła. Zaloguj się ponownie, aby uzyskać dostęp do Dysku Google.');
      setError('');
      return;
    }
    setError(reason instanceof Error ? reason.message : fallbackMessage);
  }, []);

  const fetchProjects = useCallback(
    async (accessToken: string) => {
      setLoadingProjects(true);
      try {
        const projects = await listKapiDriveProjects(accessToken);
        setSavedProjects(projects);
        setSelectedProjectId((current) =>
          current && projects.some((entry) => entry.id === current)
            ? current
            : projects[0]?.id || ''
        );
      } finally {
        setLoadingProjects(false);
      }
    },
    []
  );

  const fetchMedia = useCallback(async (
    accessToken: string,
    query = '',
    pageToken?: string
  ) => {
    setLoadingMedia(true);
    try {
      const page = await listDriveMediaFiles(accessToken, query, pageToken);
      setMediaFiles((current) => {
        const merged = pageToken ? [...current, ...page.files] : page.files;
        return Array.from(new Map(merged.map((file) => [file.id, file])).values());
      });
      setNextMediaPageToken(page.nextPageToken || null);
    } finally {
      setLoadingMedia(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    setError('');
    setNotice('');
    if (!needsAuth && token) {
      void fetchProjects(token).catch((reason) =>
        handleApiError(reason, 'Nie udało się pobrać listy projektów z Dysku Google.')
      );
      if (sectionTab === 'media') {
        void fetchMedia(token, mediaSearch).catch((reason) =>
          handleApiError(reason, 'Nie udało się pobrać listy plików multimedialnych z Dysku Google.')
        );
      }
    }
  }, [isOpen, needsAuth, token, sectionTab, fetchProjects, fetchMedia, handleApiError]);

  const handleLogin = async () => {
    setIsLoggingIn(true);
    setAuthNotice(null);
    setError('');
    setNotice('');
    try {
      const result = await googleSignIn();
      setToken(result.accessToken);
      setUser(result.user);
      setNeedsAuth(false);
      await fetchProjects(result.accessToken);
      setNotice('Połączono z Dyskiem Google. Możesz teraz zapisywać projekty i importować media.');
    } catch (reason) {
      setAuthNotice(
        reason instanceof Error && reason.message
          ? reason.message
          : 'Logowanie zostało anulowane lub zablokowane. Zezwól na wyskakujące okna i spróbuj ponownie.'
      );
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    await logout();
    setUser(null);
    setToken(null);
    setNeedsAuth(true);
    setSavedProjects([]);
    setSelectedProjectId('');
    setMediaFiles([]);
    setNotice('');
    setError('');
    setAuthNotice('Wylogowano z konta Google.');
  };

  const executeSave = async () => {
    if (!token) {
      setNeedsAuth(true);
      return;
    }
    setBusy('save');
    setError('');
    setNotice('');
    try {
      const saved = await saveProjectToGoogleDrive(project, token);
      onProjectSavedToDrive?.(saved.id, saved.clipDriveFileIds || {});
      await fetchProjects(token);
      setSelectedProjectId(saved.id);
      setNotice(`Zapisano „${project.name}” wraz z plikami multimedialnymi na Dysku Google.`);
    } catch (reason) {
      handleApiError(reason, 'Nie udało się zapisać projektu na Dysku Google.');
    } finally {
      setBusy(null);
    }
  };

  const handleSaveClick = async () => {
    if (!token) {
      setNeedsAuth(true);
      return;
    }
    setBusy('save');
    setError('');
    setNotice('');
    try {
      const existing = await findExistingProjectFolder(project.id, token);
      if (existing) {
        setBusy(null);
        setPendingConfirm({
          kind: 'overwrite',
          existingName: existing.name.replace(/^Kapi-Studio — /, '')
        });
        return;
      }
      const saved = await saveProjectToGoogleDrive(project, token);
      onProjectSavedToDrive?.(saved.id, saved.clipDriveFileIds || {});
      await fetchProjects(token);
      setSelectedProjectId(saved.id);
      setNotice(`Zapisano nowy projekt „${project.name}” na Dysku Google.`);
    } catch (reason) {
      handleApiError(reason, 'Nie udało się zapisać projektu na Dysku Google.');
    } finally {
      setBusy(null);
    }
  };

  const handleRefreshProjects = async () => {
    if (!token) {
      setNeedsAuth(true);
      return;
    }
    setBusy('refresh-projects');
    setError('');
    setNotice('');
    try {
      await fetchProjects(token);
      setNotice('Lista projektów została odświeżona.');
    } catch (reason) {
      handleApiError(reason, 'Nie udało się pobrać listy projektów.');
    } finally {
      setBusy(null);
    }
  };

  const handleLoadProject = async () => {
    if (!selectedProjectId || !token) return;
    setBusy('load');
    setError('');
    setNotice('');
    try {
      const loaded = await loadProjectFromGoogleDrive(selectedProjectId, token);
      await onImportProject(loaded);
      onClose();
    } catch (reason) {
      handleApiError(reason, 'Nie udało się wczytać projektu z Dysku Google.');
    } finally {
      setBusy(null);
    }
  };

  const executeTrashProject = async (target: GoogleDriveProject) => {
    if (!token) {
      setNeedsAuth(true);
      return;
    }
    setBusy('delete-project');
    setError('');
    setNotice('');
    try {
      await trashDriveProject(target.id, token);
      await fetchProjects(token);
      setNotice(`Przeniesiono kopię „${target.name.replace(/^Kapi-Studio — /, '')}” do kosza na Dysku Google.`);
    } catch (reason) {
      handleApiError(reason, 'Nie udało się usunąć projektu z Dysku Google.');
    } finally {
      setBusy(null);
    }
  };

  const handleSearchMedia = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!token) {
      setNeedsAuth(true);
      return;
    }
    setBusy('refresh-media');
    setError('');
    setMediaFiles([]);
    setNextMediaPageToken(null);
    try {
      await fetchMedia(token, mediaSearch);
    } catch (reason) {
      handleApiError(reason, 'Nie udało się wyszukać plików na Dysku Google.');
    } finally {
      setBusy(null);
    }
  };

  const handleLoadMoreMedia = async () => {
    if (!token || !nextMediaPageToken || loadingMedia) return;
    setError('');
    try {
      await fetchMedia(token, mediaSearch, nextMediaPageToken);
    } catch (reason) {
      handleApiError(reason, 'Nie udało się pobrać kolejnej strony plików z Dysku Google.');
    }
  };

  const handleImportDriveMedia = async (file: DriveMediaFile) => {
    if (!token) {
      setNeedsAuth(true);
      return;
    }
    setBusy('import-media');
    setImportingFileId(file.id);
    setError('');
    setNotice('');
    try {
      const downloaded = await downloadDriveMediaFile(file, token);
      await onImportMediaFiles([downloaded]);
      setNotice(`Zaimportowano „${file.name}” z Dysku Google do osi czasu.`);
      onClose();
    } catch (reason) {
      handleApiError(reason, `Nie udało się pobrać pliku „${file.name}” z Dysku Google.`);
    } finally {
      setImportingFileId(null);
      setBusy(null);
    }
  };

  if (!isOpen) return null;

  const isBusy = busy !== null;
  const selectedProject = savedProjects.find((entry) => entry.id === selectedProjectId) || null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Połączenie z Dyskiem Google"
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/75 p-3 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="flex max-h-[min(90dvh,780px)] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-white/[0.06] bg-[#121518]"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="flex shrink-0 items-center justify-between border-b border-white/[0.06] px-4 py-4 sm:px-5">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#D6A75F]/15 text-[#F4CC86]">
              <Cloud className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 className="truncate text-base font-bold text-white">Dysk Google</h2>
              <p className="text-xs text-[#A9B3C1]">
                Projekty w chmurze i import filmów, zdjęć oraz muzyki z Dysku
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Zamknij okno Dysku Google"
            className="flex h-11 w-11 sm:h-9 sm:w-9 shrink-0 items-center justify-center rounded-lg text-[#A9B3C1] hover:bg-white/[0.06] hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 sm:p-5 custom-scrollbar">
          {isCheckingAuth ? (
            <div className="flex flex-col items-center justify-center gap-3 py-12 text-center">
              <LoaderCircle className="h-7 w-7 animate-spin text-[#D6A75F]" />
              <p className="text-xs text-[#A9B3C1]">Sprawdzanie połączenia z Google...</p>
            </div>
          ) : needsAuth ? (
            <section className="rounded-xl border border-white/[0.06] bg-[#0a0c0e] p-6 text-center space-y-4">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#1b2025] text-[#F4CC86]">
                <Cloud className="h-6 w-6" />
              </div>
              <div className="space-y-1.5 max-w-md mx-auto">
                <h3 className="text-base font-bold text-white">Połącz Kapi-Studio z Dyskiem Google</h3>
                <p className="text-xs leading-relaxed text-[#A9B3C1]">
                  Zaloguj się przez Google, aby zapisywać i otwierać projekty montażowe w chmurze oraz
                  importować materiały wideo, zdjęcia i audio bezpośrednio ze swojego Dysku Google.
                </p>
              </div>

              <p className="mx-auto max-w-md text-[11px] leading-relaxed text-[#7B8696]">
                Aby wyszukiwać także istniejące materiały na całym Dysku, Kapi-Studio prosi o dostęp do plików.
                Uprawnienie możesz w każdej chwili cofnąć na koncie Google.
              </p>

              <div className="flex justify-center pt-1">
                <GoogleSignInButton
                  onClick={handleLogin}
                  disabled={isLoggingIn}
                  loading={isLoggingIn}
                />
              </div>

              {authNotice && (
                <div
                  role="alert"
                  className="mx-auto max-w-md flex items-start gap-2 rounded-lg border border-amber-400/25 bg-amber-400/[0.08] p-3 text-left text-xs text-amber-200"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{authNotice}</span>
                </div>
              )}
            </section>
          ) : (
            <>
              <section className="rounded-xl border border-white/[0.06] bg-[#0a0c0e] p-3.5 sm:p-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex min-w-0 items-center gap-2.5">
                    {user?.photoURL ? (
                      <img
                        src={user.photoURL}
                        alt={user.displayName || 'Konto Google'}
                        referrerPolicy="no-referrer"
                        className="h-9 w-9 shrink-0 rounded-full object-cover border border-white/15"
                      />
                    ) : (
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#D6A75F]/15 text-[#F4CC86]">
                        <ShieldCheck className="h-4 w-4" />
                      </div>
                    )}
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-white">
                        {user?.displayName || 'Połączono z Google'}
                      </p>
                      <p className="truncate text-[11px] text-[#A9B3C1]">
                        {user?.email || 'Aktywna sesja Dysku Google'}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleLogout()}
                    disabled={isBusy}
                    className="inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg border border-white/[0.06] px-3 text-xs text-[#F5F7FA] hover:bg-white/[0.05] disabled:opacity-50 cursor-pointer"
                  >
                    <LogOut className="h-3.5 w-3.5" /> Wyloguj
                  </button>
                </div>
              </section>

              <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-white/[0.06] bg-[#0a0c0e] p-1">
                <button
                  type="button"
                  onClick={() => setSectionTab('projects')}
                  className={`min-h-9 rounded-lg px-3 text-xs font-semibold transition-colors cursor-pointer ${
                    sectionTab === 'projects'
                      ? 'bg-[#D6A75F] text-[#1C160D]'
                      : 'text-[#A9B3C1] hover:text-white'
                  }`}
                >
                  Projekty Kapi-Studio
                </button>
                <button
                  type="button"
                  onClick={() => setSectionTab('media')}
                  className={`min-h-9 rounded-lg px-3 text-xs font-semibold transition-colors cursor-pointer ${
                    sectionTab === 'media'
                      ? 'bg-[#D6A75F] text-[#1C160D]'
                      : 'text-[#A9B3C1] hover:text-white'
                  }`}
                >
                  Import mediów z Dysku
                </button>
              </div>

              {sectionTab === 'projects' ? (
                <>
                  <section className="space-y-3 rounded-xl border border-white/[0.06] bg-[#0a0c0e] p-4">
                    <div className="flex items-start gap-3">
                      <UploadCloud className="mt-0.5 h-5 w-5 shrink-0 text-[#F4CC86]" />
                      <div className="min-w-0 flex-1">
                        <h3 className="text-sm font-semibold text-white">Zapisz bieżący projekt</h3>
                        <p className="mt-1 text-xs leading-relaxed text-[#A9B3C1]">
                          Przesyła oś czasu, napisy, ustawienia oraz multimedia do folderu projektu na Dysku Google.
                        </p>
                        <p className="mt-1.5 truncate text-[11px] text-[#7B8696]">
                          Projekt: {project.name}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleSaveClick()}
                      disabled={isBusy}
                      className="inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-lg bg-[#D6A75F] px-4 text-xs font-bold text-[#1C160D] hover:bg-[#F4CC86] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
                    >
                      {busy === 'save' ? (
                        <LoaderCircle className="h-4 w-4 animate-spin" />
                      ) : (
                        <UploadCloud className="h-4 w-4" />
                      )}
                      Zapisz projekt na Dysku
                    </button>
                  </section>

                  <section className="space-y-3 rounded-xl border border-white/[0.06] bg-[#0a0c0e] p-4">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <FolderOpen className="h-4 w-4 text-[#F4CC86]" />
                        <h3 className="text-sm font-semibold text-white">Zapisane projekty</h3>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleRefreshProjects()}
                        disabled={isBusy || loadingProjects}
                        aria-label="Odśwież listę projektów"
                        title="Odśwież"
                        className="flex h-8 w-8 items-center justify-center rounded-lg text-[#A9B3C1] hover:bg-white/[0.06] hover:text-white disabled:opacity-50 cursor-pointer"
                      >
                        <RefreshCw
                          className={`h-4 w-4 ${
                            busy === 'refresh-projects' || loadingProjects ? 'animate-spin' : ''
                          }`}
                        />
                      </button>
                    </div>

                    {loadingProjects ? (
                      <div className="space-y-2 py-1">
                        {[0, 1, 2].map((skeleton) => (
                          <div
                            key={skeleton}
                            className="h-12 w-full animate-pulse rounded-lg bg-[#121518]"
                          />
                        ))}
                      </div>
                    ) : savedProjects.length === 0 ? (
                      <p className="py-5 text-center text-xs text-[#7B8696]">
                        Brak zapisanych projektów na Dysku Google. Zapisz bieżący projekt powyżej.
                      </p>
                    ) : (
                      <div className="max-h-52 space-y-1.5 overflow-y-auto custom-scrollbar">
                        {savedProjects.map((entry) => (
                          <button
                            key={entry.id}
                            type="button"
                            onClick={() => setSelectedProjectId(entry.id)}
                            aria-pressed={selectedProjectId === entry.id}
                            className={`w-full rounded-lg border px-3 py-2.5 text-left transition-colors cursor-pointer ${
                              selectedProjectId === entry.id
                                ? 'border-[#D6A75F]/70 bg-[#D6A75F]/10'
                                : 'border-white/[0.06] bg-[#121518] hover:bg-[#1b2025]'
                            }`}
                          >
                            <span className="block truncate text-xs font-semibold text-white">
                              {entry.name.replace(/^Kapi-Studio — /, '')}
                            </span>
                            <span className="mt-0.5 block text-[10px] font-mono tabular-nums text-[#7B8696]">
                              {formatDate(entry.modifiedTime)}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}

                    <div className="flex flex-col sm:flex-row gap-2">
                      <button
                        type="button"
                        onClick={() => void handleLoadProject()}
                        disabled={!selectedProjectId || isBusy}
                        className="inline-flex min-h-10 flex-1 items-center justify-center gap-2 rounded-lg border border-[#D6A75F]/40 bg-[#D6A75F]/10 px-4 text-xs font-semibold text-white hover:bg-[#D6A75F]/20 disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
                      >
                        {busy === 'load' ? (
                          <LoaderCircle className="h-4 w-4 animate-spin" />
                        ) : (
                          <Download className="h-4 w-4" />
                        )}
                        Wczytaj wybrany projekt
                      </button>

                      {selectedProject && (
                        <button
                          type="button"
                          onClick={() => setPendingConfirm({ kind: 'trash', project: selectedProject })}
                          disabled={isBusy}
                          aria-label="Usuń wybrany projekt z Dysku Google"
                          className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/20 disabled:opacity-40 cursor-pointer"
                        >
                          <Trash2 className="h-4 w-4" />
                          <span>Usuń</span>
                        </button>
                      )}
                    </div>
                  </section>
                </>
              ) : (
                <section className="space-y-3 rounded-xl border border-white/[0.06] bg-[#0a0c0e] p-4">
                  <form onSubmit={(e) => void handleSearchMedia(e)} className="flex gap-2">
                    <div className="relative flex-1">
                      <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#7B8696]" />
                      <input
                        type="text"
                        value={mediaSearch}
                        onChange={(e) => setMediaSearch(e.target.value)}
                        placeholder="Szukaj wideo, zdjęć lub audio na Dysku..."
                        aria-label="Szukaj plików na Dysku Google"
                        className="h-9 w-full rounded-lg border border-white/[0.06] bg-[#121518] pl-9 pr-3 text-xs text-white placeholder:text-[#7B8696] focus:border-[#D6A75F] focus:outline-none"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={isBusy || loadingMedia}
                      className="inline-flex h-9 items-center justify-center rounded-lg border border-white/[0.06] bg-[#1b2025] px-3 text-xs font-semibold text-[#F5F7FA] hover:bg-[#232930] cursor-pointer"
                    >
                      Szukaj
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleSearchMedia()}
                      disabled={isBusy || loadingMedia}
                      aria-label="Odśwież media z Dysku"
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-white/[0.06] bg-[#1b2025] text-[#F5F7FA] hover:bg-[#232930] hover:text-white cursor-pointer"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${loadingMedia ? 'animate-spin' : ''}`} />
                    </button>
                  </form>

                  {loadingMedia && mediaFiles.length === 0 ? (
                    <div className="space-y-2 py-1">
                      {[0, 1, 2, 3].map((skeleton) => (
                        <div
                          key={skeleton}
                          className="h-14 w-full animate-pulse rounded-lg bg-[#121518]"
                        />
                      ))}
                    </div>
                  ) : mediaFiles.length === 0 ? (
                    <p className="py-6 text-center text-xs text-[#7B8696]">
                      Nie znaleziono pasujących plików wideo, zdjęć ani audio na Twoim Dysku Google.
                    </p>
                  ) : (
                    <div className="max-h-72 space-y-2 overflow-y-auto custom-scrollbar">
                      {mediaFiles.map((file) => {
                        const isVideo = file.mimeType.startsWith('video/');
                        const isAudio = file.mimeType.startsWith('audio/');
                        const Icon = isVideo ? Film : isAudio ? Music : ImageIcon;
                        const isImportingThis = importingFileId === file.id;

                        return (
                          <div
                            key={file.id}
                            className="flex items-center justify-between gap-3 rounded-lg border border-white/[0.06] bg-[#121518] px-3 py-2.5"
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              {file.thumbnailLink ? (
                                <img
                                  src={file.thumbnailLink}
                                  alt={file.name}
                                  referrerPolicy="no-referrer"
                                  className="h-10 w-14 shrink-0 rounded object-cover bg-black"
                                />
                              ) : (
                                <div className="flex h-10 w-14 shrink-0 items-center justify-center rounded bg-[#1b2025] text-[#F5F7FA]">
                                  <Icon className="h-4 w-4" />
                                </div>
                              )}
                              <div className="min-w-0">
                                <p className="truncate text-xs font-semibold text-white">{file.name}</p>
                                <p className="truncate text-[10px] font-mono tabular-nums text-[#7B8696]">
                                  {[formatFileSize(file.sizeBytes), formatDate(file.modifiedTime)]
                                    .filter(Boolean)
                                    .join(' · ')}
                                </p>
                              </div>
                            </div>

                            <button
                              type="button"
                              onClick={() => void handleImportDriveMedia(file)}
                              disabled={isBusy}
                              className="inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-lg bg-[#D6A75F] px-3 text-xs font-bold text-[#1C160D] hover:bg-[#F4CC86] disabled:opacity-50 cursor-pointer"
                            >
                              {isImportingThis ? (
                                <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Download className="h-3.5 w-3.5" />
                              )}
                              <span>Importuj</span>
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {nextMediaPageToken && (
                    <button
                      type="button"
                      onClick={() => void handleLoadMoreMedia()}
                      disabled={isBusy || loadingMedia}
                      className="flex min-h-10 w-full items-center justify-center gap-2 rounded-lg border border-white/[0.06] bg-[#121518] px-3 text-xs font-semibold text-[#F5F7FA] hover:bg-[#1b2025] hover:text-white disabled:opacity-50 cursor-pointer"
                    >
                      {loadingMedia && <LoaderCircle className="h-3.5 w-3.5 animate-spin" />}
                      {loadingMedia ? 'Pobieranie kolejnych plików…' : 'Załaduj kolejne 40 plików'}
                    </button>
                  )}
                </section>
              )}
            </>
          )}

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-rose-500/25 bg-rose-500/[0.08] p-3 text-xs text-rose-200"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}
          {notice && (
            <p
              role="status"
              className="rounded-lg border border-[#D6A75F]/20 bg-[#D6A75F]/[0.07] p-3 text-xs text-[#F4CC86]"
            >
              {notice}
            </p>
          )}
        </div>

        <footer className="flex shrink-0 justify-end border-t border-white/[0.06] px-4 py-3 sm:px-5">
          <button
            type="button"
            onClick={onClose}
            className="min-h-9 rounded-lg px-4 text-xs font-semibold text-[#F5F7FA] hover:bg-white/[0.06] hover:text-white cursor-pointer"
          >
            Zamknij
          </button>
        </footer>
      </div>

      <ConfirmModal
        isOpen={pendingConfirm !== null}
        title={
          pendingConfirm?.kind === 'overwrite'
            ? 'Nadpisać kopię projektu na Dysku Google?'
            : 'Usunąć projekt z Dysku Google?'
        }
        message={
          pendingConfirm?.kind === 'overwrite'
            ? `Na Twoim Dysku Google istnieje już zapisana kopia projektu „${pendingConfirm.existingName}”. Czy zaktualizować ją bieżącą wersją osi czasu i plików?`
            : pendingConfirm?.kind === 'trash'
            ? `Czy na pewno przenieść folder projektu „${pendingConfirm.project.name.replace(
                /^Kapi-Studio — /,
                ''
              )}” wraz z zapisanymi plikami do kosza na Dysku Google?`
            : ''
        }
        confirmLabel={
          pendingConfirm?.kind === 'overwrite' ? 'Nadpisz kopię' : 'Przenieś do kosza'
        }
        destructive={pendingConfirm?.kind === 'trash'}
        onCancel={() => setPendingConfirm(null)}
        onConfirm={() => {
          const action = pendingConfirm;
          setPendingConfirm(null);
          if (!action) return;
          if (action.kind === 'overwrite') {
            void executeSave();
          } else {
            void executeTrashProject(action.project);
          }
        }}
      />
    </div>
  );
}
