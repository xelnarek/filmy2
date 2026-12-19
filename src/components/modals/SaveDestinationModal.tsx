import React, { useEffect, useState } from 'react';
import {
  HardDrive,
  Cloud,
  FolderUp,
  FileJson,
  X,
  Check,
  Loader2
} from 'lucide-react';
import type { SaveDestination } from '../../core/storage';

interface SaveDestinationModalProps {
  isOpen: boolean;
  onClose: () => void;
  projectName: string;
  currentDestination: SaveDestination;
  cloudUserEmail: string | null;
  onChooseDestination: (
    destination: SaveDestination,
    options: { name: string; saveAsCopy: boolean }
  ) => Promise<void>;
}

const DESTINATION_OPTIONS: Array<{
  id: SaveDestination;
  title: string;
  pill: string;
  subtitle: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    id: 'local',
    title: 'Tylko na tym urządzeniu (offline)',
    pill: 'Offline + pliki',
    subtitle: 'Zapisuje projekt i wszystkie pliki wideo/audio lokalnie w pamięci przeglądarki.',
    icon: HardDrive
  },
  {
    id: 'firebase',
    title: 'Chmura Firebase',
    pill: 'Tylko struktura',
    subtitle: 'Synchronizuje strukturę projektu, sekwencje i napisy między urządzeniami.',
    icon: Cloud
  },
  {
    id: 'drive',
    title: 'Dysk Google',
    pill: 'Pełna kopia',
    subtitle: 'Otwiera zapis pełnej kopii projektu razem z plikami wideo i audio na Dysku.',
    icon: FolderUp
  },
  {
    id: 'json',
    title: 'Plik kopii (.json)',
    pill: 'Backup JSON',
    subtitle: 'Pobiera lekką strukturę osi czasu i napisów jako plik do archiwum lub przeniesienia.',
    icon: FileJson
  }
];

export function SaveDestinationModal({
  isOpen,
  onClose,
  projectName,
  currentDestination,
  cloudUserEmail,
  onChooseDestination
}: SaveDestinationModalProps) {
  const [name, setName] = useState(projectName);
  const [saveAsCopy, setSaveAsCopy] = useState(false);
  const [busyId, setBusyId] = useState<SaveDestination | null>(null);

  useEffect(() => {
    if (isOpen) {
      setName(projectName);
      setSaveAsCopy(false);
      setBusyId(null);
    }
  }, [isOpen, projectName]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busyId) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, busyId, onClose]);

  if (!isOpen) return null;

  const handlePick = async (dest: SaveDestination) => {
    const cleaned = name.trim() || projectName || 'Nowy projekt';
    setBusyId(dest);
    try {
      await onChooseDestination(dest, { name: cleaned, saveAsCopy });
      onClose();
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Gdzie zapisać projekt?"
      className="fixed inset-0 z-[92] flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm sm:p-4"
      onClick={() => {
        if (!busyId) onClose();
      }}
    >
      <div
        className="animate-sheet-up studio-card w-full sm:max-w-lg rounded-t-3xl sm:rounded-2xl bg-[#121518] border border-white/[0.06] overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sm:hidden pt-2.5 flex justify-center">
          <span className="w-10 h-1 rounded-full bg-white/20" />
        </div>

        <div className="px-5 py-4 border-b border-white/[0.06] flex items-start justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-bold text-white">Gdzie zapisać projekt?</h2>
            <p className="text-xs text-[#A9B3C1] mt-0.5">
              Wybierz miejsce zapisu dla tego projektu. Możesz je zmienić w każdej chwili.
            </p>
          </div>
          <button
            type="button"
            disabled={Boolean(busyId)}
            onClick={onClose}
            aria-label="Zamknij"
            className="w-11 h-11 sm:w-9 sm:h-9 rounded-lg flex items-center justify-center text-[#A9B3C1] hover:text-white hover:bg-white/[0.06] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-xs pb-safe">
          <div className="space-y-2">
            <label htmlFor="save-proj-name" className="font-medium text-[#A9B3C1] block">
              Nazwa projektu
            </label>
            <input
              id="save-proj-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Nowy projekt"
              className="w-full h-11 sm:h-10 px-3 rounded-xl bg-[#0a0c0e] border border-white/[0.06] text-white focus:border-[#C7A16B] focus:outline-none"
            />
            <label className="flex items-center gap-2 pt-0.5 min-h-[36px] cursor-pointer text-[#A9B3C1]">
              <input
                type="checkbox"
                checked={saveAsCopy}
                onChange={(e) => setSaveAsCopy(e.target.checked)}
                className="accent-[#C7A16B] w-4 h-4"
              />
              <span>Zapisz jako osobną kopię projektu</span>
            </label>
          </div>

          <div className="divide-y divide-white/[0.06] border-t border-b border-white/[0.06]">
            {DESTINATION_OPTIONS.map((opt) => {
              const Icon = opt.icon;
              const isCurrent = currentDestination === opt.id;
              const isBusy = busyId === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={Boolean(busyId)}
                  onClick={() => void handlePick(opt.id)}
                  className="w-full min-h-[44px] py-3.5 flex items-start gap-3 text-left hover:bg-white/[0.03] transition-colors cursor-pointer disabled:opacity-50"
                >
                  <div
                    className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 mt-0.5 ${
                      isCurrent ? 'bg-[#C7A16B] text-[#1C160D]' : 'bg-[#1b2025] text-[#C7A16B]'
                    }`}
                  >
                    {isBusy ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Icon className="w-4 h-4" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-white text-sm">{opt.title}</span>
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-semibold border ${
                          isCurrent
                            ? 'bg-[#C7A16B]/15 border-[#C7A16B]/40 text-[#F1D3A0]'
                            : 'bg-[#1b2025] border-white/[0.06] text-[#A9B3C1]'
                        }`}
                      >
                        {opt.pill}
                      </span>
                      {isCurrent && (
                        <span className="text-[11px] font-medium text-[#F1D3A0] inline-flex items-center gap-1">
                          <Check className="w-3 h-3" />
                          <span>Domyślne</span>
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-[#A9B3C1] mt-0.5 leading-relaxed">
                      {opt.subtitle}
                      {opt.id === 'firebase' && cloudUserEmail
                        ? ` (${cloudUserEmail})`
                        : ''}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
