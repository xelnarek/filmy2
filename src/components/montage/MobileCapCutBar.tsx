import React from 'react';
import {
  Wand2,
  Film,
  Type,
  Music,
  Palette,
  Maximize,
  ChevronLeft,
  ChevronDown,
  Scissors,
  Gauge,
  Volume2,
  Blend,
  Copy,
  Layers,
  MoreHorizontal,
  Move
} from 'lucide-react';

export type MobileCapCutSheet =
  | null
  | 'media'
  | 'overlays'
  | 'subtitles'
  | 'audio'
  | 'color'
  | 'inspector'
  | 'format'
  | 'more';

export type MobileSelectionKind = 'clip' | 'overlay' | null;

interface MobileCapCutBarProps {
  selectionKind: MobileSelectionKind;
  activeSheet: MobileCapCutSheet;
  activeInspectorSection?: 'basic' | 'comp' | 'fx';
  onDeselectClip: () => void;
  onOpenSmartMontage: () => void;
  onOpenSheet: (sheet: Exclude<MobileCapCutSheet, null>) => void;
  onOpenInspectorSection?: (section: 'basic' | 'comp' | 'fx') => void;
  onSplitAtPlayhead: () => void;
}

interface BarAction {
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  active?: boolean;
  accent?: boolean;
  onClick: () => void;
}

export function MobileCapCutBar({
  selectionKind,
  activeSheet,
  activeInspectorSection = 'basic',
  onDeselectClip,
  onOpenSmartMontage,
  onOpenSheet,
  onOpenInspectorSection,
  onSplitAtPlayhead
}: MobileCapCutBarProps) {
  const openSection = (section: 'basic' | 'comp' | 'fx') => {
    if (onOpenInspectorSection) {
      onOpenInspectorSection(section);
    } else {
      onOpenSheet('inspector');
    }
  };

  const defaultActions: BarAction[] = [
    {
      id: 'smart',
      label: 'Auto AI',
      icon: Wand2,
      accent: true,
      onClick: onOpenSmartMontage
    },
    {
      id: 'media',
      label: 'Media',
      icon: Film,
      active: activeSheet === 'media',
      onClick: () => onOpenSheet('media')
    },
    {
      id: 'overlays',
      label: 'Warstwy',
      icon: Layers,
      active: activeSheet === 'overlays',
      onClick: () => onOpenSheet('overlays')
    },
    {
      id: 'subtitles',
      label: 'Tekst',
      icon: Type,
      active: activeSheet === 'subtitles',
      onClick: () => onOpenSheet('subtitles')
    },
    {
      id: 'audio',
      label: 'Audio',
      icon: Music,
      active: activeSheet === 'audio',
      onClick: () => onOpenSheet('audio')
    },
    {
      id: 'more',
      label: 'Więcej',
      icon: MoreHorizontal,
      active: activeSheet === 'more',
      onClick: () => onOpenSheet('more')
    }
  ];

  const clipActions: BarAction[] = [
    {
      id: 'back',
      label: 'Wstecz',
      icon: ChevronLeft,
      onClick: onDeselectClip
    },
    {
      id: 'split',
      label: 'Podziel',
      icon: Scissors,
      accent: true,
      onClick: onSplitAtPlayhead
    },
    {
      id: 'speed',
      label: 'Prędkość',
      icon: Gauge,
      active: activeSheet === 'inspector' && activeInspectorSection === 'basic',
      onClick: () => openSection('basic')
    },
    {
      id: 'audio',
      label: 'Audio',
      icon: Volume2,
      active: activeSheet === 'audio',
      onClick: () => onOpenSheet('audio')
    },
    {
      id: 'transitions',
      label: 'Przejścia',
      icon: Blend,
      active: activeSheet === 'inspector' && activeInspectorSection === 'fx',
      onClick: () => openSection('fx')
    },
    {
      id: 'more',
      label: 'Więcej',
      icon: MoreHorizontal,
      active: activeSheet === 'more',
      onClick: () => onOpenSheet('more')
    }
  ];

  const overlayActions: BarAction[] = [
    {
      id: 'back',
      label: 'Wstecz',
      icon: ChevronLeft,
      onClick: onDeselectClip
    },
    {
      id: 'position',
      label: 'Pozycja',
      icon: Move,
      active: activeSheet === 'inspector' && activeInspectorSection === 'basic',
      onClick: () => openSection('basic')
    },
    {
      id: 'composition',
      label: 'Kompozycja',
      icon: Blend,
      active: activeSheet === 'inspector' && activeInspectorSection === 'comp',
      onClick: () => openSection('comp')
    },
    {
      id: 'audio',
      label: 'Audio',
      icon: Volume2,
      active: activeSheet === 'audio',
      onClick: () => onOpenSheet('audio')
    },
    {
      id: 'more',
      label: 'Więcej',
      icon: MoreHorizontal,
      active: activeSheet === 'more',
      onClick: () => onOpenSheet('more')
    }
  ];

  const actions =
    selectionKind === 'overlay'
      ? overlayActions
      : selectionKind === 'clip'
        ? clipActions
        : defaultActions;

  return (
    <div
      role="toolbar"
      aria-label={
        selectionKind === 'overlay'
          ? 'Narzędzia zaznaczonej nakładki'
          : selectionKind === 'clip'
            ? 'Narzędzia zaznaczonego klipu'
            : 'Narzędzia edytora'
      }
      data-testid="mobile-capcut-bar"
      className="mobile-editor-toolbar lg:hidden shrink-0 bg-[#121518] border border-white/[0.06] rounded-xl px-1 py-1"
    >
      <div className="w-full grid grid-cols-6 gap-0.5">
        {actions.map((action) => {
          const Icon = action.icon;
          const colorClass = action.active
            ? 'text-[#2DD4DF] bg-[#00C2CB]/[0.14]'
            : action.accent
              ? 'text-[#2DD4DF] hover:text-white'
              : 'text-[#B4BECC] hover:text-white';
          return (
            <button
              key={action.id}
              type="button"
              onClick={action.onClick}
              aria-pressed={Boolean(action.active)}
              className={`relative min-w-0 min-h-[42px] px-0.5 rounded-lg flex flex-col items-center justify-center gap-0.5 active:scale-95 transition-all cursor-pointer ${colorClass}`}
            >
              <Icon className="w-[16px] h-[16px] shrink-0" />
              <span className="text-[9.5px] sm:text-[10px] leading-none font-medium whitespace-nowrap truncate max-w-full">
                {action.label}
              </span>
              {action.id === 'more' && <ChevronDown className="sr-only" aria-hidden="true" />}
            </button>
          );
        })}
      </div>
    </div>
  );
}
