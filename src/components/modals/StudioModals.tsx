import React from 'react';
import { X, Bookmark } from 'lucide-react';
import type { ProjectTemplate } from '../../types/project';
import { COLOR_GRADE_PRESETS } from '../../core/timelineEngine';
import { PROJECT_TEMPLATES } from '../../core/demoProject';

function ModalFrame({
  title,
  subtitle,
  onClose,
  children
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-[75] bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[88dvh] bg-[#121518] border border-white/[0.06] rounded-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-white/[0.06] flex items-start justify-between gap-3 shrink-0">
          <div>
            <h2 className="font-display text-base font-bold text-white">{title}</h2>
            {subtitle && <p className="text-xs text-[#A9B3C1] mt-0.5">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={`Zamknij ${title}`}
            className="w-11 h-11 sm:w-9 sm:h-9 flex items-center justify-center rounded-lg text-[#A9B3C1] hover:text-white hover:bg-white/[0.06] cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto p-5 custom-scrollbar">{children}</div>
      </div>
    </div>
  );
}

export function TemplatesModal({
  isOpen,
  onClose,
  onApplyTemplate
}: {
  isOpen: boolean;
  onClose: () => void;
  onApplyTemplate: (template: ProjectTemplate) => void;
}) {
  if (!isOpen) return null;

  return (
    <ModalFrame
      title="Formaty projektów"
      subtitle="Wybierz proporcje, klatkaż i styl kolorów dla bieżącego projektu."
      onClose={onClose}
    >
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
        {PROJECT_TEMPLATES.map((tpl) => (
          <button
            key={tpl.id}
            type="button"
            onClick={() => {
              onApplyTemplate(tpl);
              onClose();
            }}
            className="text-left p-4 rounded-xl bg-[#1b2025] hover:bg-[#232930] border border-white/[0.06] hover:border-[#D6A75F]/60 transition-colors space-y-2 cursor-pointer"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-display text-sm font-bold text-white">{tpl.title}</span>
              <Bookmark className="w-4 h-4 text-[#D6A75F] shrink-0" />
            </div>
            <p className="text-[#A9B3C1] leading-relaxed">{tpl.subtitle}</p>
            <p className="font-mono tabular-nums text-[11px] text-[#F4CC86] pt-1">
              {tpl.aspectRatio} · {tpl.fps} FPS · {COLOR_GRADE_PRESETS[tpl.colorPreset].name}
            </p>
          </button>
        ))}
      </div>
    </ModalFrame>
  );
}

export function KeyboardShortcutsModal({
  isOpen,
  onClose
}: {
  isOpen: boolean;
  onClose: () => void;
}) {
  if (!isOpen) return null;

  const shortcutGroups = [
    {
      title: 'Odtwarzanie i nawigacja',
      items: [
        { keys: ['Spacja'], desc: 'Odtwarzaj / Zatrzymaj podgląd' },
        { keys: ['J', 'K', 'L'], desc: 'Wstecz (1x/2x/4x) · Pauza · Do przodu (1x/2x/4x)' },
        { keys: ['←', '→'], desc: 'Przesunięcie o 1 klatkę' },
        { keys: ['Shift', '← / →'], desc: 'Przesunięcie o 10 klatek' },
        { keys: ['Home', 'End'], desc: 'Początek / Koniec osi czasu' }
      ]
    },
    {
      title: 'Cięcia i edycja ujęć',
      items: [
        { keys: ['S'], desc: 'Rozcięcie aktywnego klipu w pozycji kursora (lub Ctrl+B)' },
        { keys: ['Q'], desc: 'Przycięcie początku klipu do pozycji kursora' },
        { keys: ['W'], desc: 'Przycięcie końca klipu do pozycji kursora' },
        { keys: ['Ctrl', 'D'], desc: 'Duplikuj wybrane ujęcie lub nakładkę' },
        { keys: ['Delete'], desc: 'Usuń zaznaczony klip, nakładkę lub napis' }
      ]
    },
    {
      title: 'Oś czasu i projekt',
      items: [
        { keys: ['+', '-'], desc: 'Powiększenie / Oddalenie skali osi czasu' },
        { keys: ['Ctrl', 'Z'], desc: 'Cofnij ostatnią operację montażu' },
        { keys: ['Ctrl', 'Y'], desc: 'Ponów cofniętą operację (lub Ctrl+Shift+Z)' },
        { keys: ['Ctrl', 'S'], desc: 'Zapisz projekt w pamięci i chmurze' }
      ]
    }
  ];

  return (
    <ModalFrame
      title="Skróty klawiszowe"
      subtitle="Błyskawiczna obsługa montażu i osi czasu za pomocą klawiatury."
      onClose={onClose}
    >
      <div className="space-y-4 text-xs">
        {shortcutGroups.map((group, gIdx) => (
          <div key={gIdx} className="space-y-2">
            <h3 className="font-semibold text-[#D6A75F] uppercase tracking-wider text-[10px]">
              {group.title}
            </h3>
            <div className="rounded-xl bg-[#0a0c0e] border border-white/[0.06] divide-y divide-white/[0.04]">
              {group.items.map((item, iIdx) => (
                <div key={iIdx} className="flex items-center justify-between gap-3 px-3 py-2.5">
                  <span className="text-[#CBD5E1] text-[11px] leading-snug">{item.desc}</span>
                  <div className="flex items-center gap-1 shrink-0">
                    {item.keys.map((k, kIdx) => (
                      <kbd
                        key={kIdx}
                        className="min-w-[24px] px-2 py-1 rounded-md bg-[#1b2025] border border-white/[0.12] text-white font-mono text-[10px] font-semibold text-center shadow-sm"
                      >
                        {k}
                      </kbd>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </ModalFrame>
  );
}
