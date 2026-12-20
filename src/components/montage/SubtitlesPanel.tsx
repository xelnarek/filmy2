import React, { useEffect, useRef, useState } from 'react';
import { apiFetch } from '../../core/apiClient';
import {
  Sparkles,
  Plus,
  Trash2,
  Download,
  Upload,
  Loader2,
  AlertCircle,
  CheckCheck,
  HardDrive,
  Info,
  X
} from 'lucide-react';
import type {
  ProjectState,
  SubtitleEngineMode,
  SubtitleStyle,
  TextLayer,
  TitleEntranceStyle
} from '../../types/project';
import {
  exportSubtitlesToSrt,
  formatTimeSimple,
  getSubtitleStylePalette,
  getTotalTimelineDuration,
  parseSrtToTextLayers,
  slugifyFileName
} from '../../core/timelineEngine';
import {
  ANIMATED_SUBTITLE_PRESETS,
  type AnimatedSubtitlePreset
} from '../../core/overlayTemplates';
import {
  buildSubtitleLayersFromTranscription,
  extractTimelineSpeechPcmWindows,
  transcribeProjectSubtitles
} from '../../core/audioExtractor';
import { mapWhisperWordsToTextLayers, mergeGeneratedSubtitleLayers } from '../../core/localWhisper';
import {
  ensureWhisperModelStorage,
  isLocalWhisperModelCached,
  runLocalWhisperInWorker
} from '../../core/whisperClient';
import { useStudioToast } from '../common/ToastContext';

interface SubtitlesPanelProps {
  project: ProjectState;
  currentTime: number;
  onSaveTextLayers: (layers: TextLayer[]) => void;
  onSeek: (timeSec: number) => void;
}

const POSITION_PRESETS: Array<{ label: string; value: number }> = [
  { label: 'Góra', value: 0.16 },
  { label: 'Środek', value: 0.5 },
  { label: 'Dół', value: 0.85 }
];

const ENGINE_STORAGE_KEY = 'kapi_subtitle_engine_v1';

const ENGINE_OPTIONS: Array<{
  id: SubtitleEngineMode;
  label: string;
  sublabel: string;
  icon: 'webgpu' | 'cpu' | 'cloud';
}> = [
  {
    id: 'local_webgpu',
    label: 'Lokalny AI (Darmowy – Najwyższa jakość WebGPU)',
    sublabel: 'Whisper Large v3 Turbo • Offline w przeglądarce',
    icon: 'webgpu'
  },
  {
    id: 'local_cpu',
    label: 'Lokalny AI (Szybki – Telefon / CPU)',
    sublabel: 'Whisper Small (WASM) • Lżejszy dla starszych urządzeń',
    icon: 'cpu'
  },
  {
    id: 'gemini_cloud',
    label: 'Chmura Gemini',
    sublabel: 'Tryb zapasowy online przez API serwera',
    icon: 'cloud'
  }
];

function formatMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function readStoredEngineMode(): SubtitleEngineMode {
  try {
    const raw = localStorage.getItem(ENGINE_STORAGE_KEY);
    if (raw === 'local_webgpu' || raw === 'local_cpu' || raw === 'gemini_cloud') {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return 'local_webgpu';
}

type SubtitlesSubTab = 'ai' | 'style' | 'list';

export function SubtitlesPanel({
  project,
  currentTime,
  onSaveTextLayers,
  onSeek
}: SubtitlesPanelProps) {
  const toast = useStudioToast();
  const srtInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [subTab, setSubTab] = useState<SubtitlesSubTab>('ai');
  const [confirmClearAll, setConfirmClearAll] = useState(false);

  const [newText, setNewText] = useState('');
  const [newDuration, setNewDuration] = useState('3.0');
  const [newStyle, setNewStyle] = useState<SubtitleStyle>('cinematic');
  const [newAnimation, setNewAnimation] = useState<TitleEntranceStyle>('fade_in');
  const isVerticalAspect = project.settings.aspectRatio === '9:16';
  const safeBottomY = isVerticalAspect ? 0.72 : 0.85;
  const positionPresets = POSITION_PRESETS.map((pos) =>
    pos.label === 'Dół' ? { ...pos, value: safeBottomY } : pos
  );
  const [newPositionY, setNewPositionY] = useState<number>(safeBottomY);
  const [newFontSize, setNewFontSize] = useState<number>(22);
  const [engineMode, setEngineMode] = useState<SubtitleEngineMode>(readStoredEngineMode);
  const [showEngineInfo, setShowEngineInfo] = useState(false);
  const [aiAvailable, setAiAvailable] = useState<boolean | null>(null);
  const [isModelCached, setIsModelCached] = useState<boolean>(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [aiStatus, setAiStatus] = useState('');
  const [aiError, setAiError] = useState('');
  const [fallbackNotice, setFallbackNotice] = useState('');
  const [downloadProgress, setDownloadProgress] = useState<{
    percent: number;
    loadedBytes: number;
    totalBytes: number;
    activeFile?: string;
  } | null>(null);
  const [transcribePercent, setTranscribePercent] = useState<number | null>(null);

  useEffect(() => {
    let active = true;
    apiFetch('/api/capabilities')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (active && data) setAiAvailable(Boolean(data.aiSubtitles));
      })
      .catch(() => {
        if (active) setAiAvailable(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    if (engineMode === 'gemini_cloud') {
      setIsModelCached(false);
      return;
    }
    isLocalWhisperModelCached(engineMode).then((cached) => {
      if (active) setIsModelCached(cached);
    });
    return () => {
      active = false;
    };
  }, [engineMode]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const handleSelectEngine = (mode: SubtitleEngineMode) => {
    setEngineMode(mode);
    setAiError('');
    setFallbackNotice('');
    try {
      localStorage.setItem(ENGINE_STORAGE_KEY, mode);
    } catch {
      // ignore storage errors
    }
  };

  const sortedLayers = [...project.textLayers].sort(
    (a, b) => a.timelineStart - b.timelineStart
  );

  const handleAddCue = () => {
    const trimmed = newText.trim();
    if (!trimmed) return;
    const dur = Math.max(0.4, Math.min(3600, parseFloat(newDuration) || 3));
    const palette = getSubtitleStylePalette(newStyle);
    const layer: TextLayer = {
      id: `txt_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      text: trimmed,
      style: newStyle,
      animation: newAnimation,
      timelineStart: Number(currentTime.toFixed(2)),
      duration: Number(dur.toFixed(2)),
      positionY: newPositionY,
      fontSize: newFontSize,
      color: palette.textColor,
      backgroundColor: palette.backgroundColor
    };
    onSaveTextLayers([...project.textLayers, layer]);
    setNewText('');
    toast.showSuccess('Dodano napis w miejscu kursora.');
  };

  const handleUpdateLayer = (id: string, updates: Partial<TextLayer>) => {
    onSaveTextLayers(
      project.textLayers.map((l) => {
        if (l.id !== id) return l;
        const merged: TextLayer = { ...l, ...updates };
        if (updates.style) {
          const pal = getSubtitleStylePalette(updates.style);
          merged.color = pal.textColor;
          merged.backgroundColor = pal.backgroundColor;
        }
        if (updates.text !== undefined && Array.isArray(l.words)) {
          const nextTokens = updates.text.trim().split(/\s+/).filter(Boolean);
          const sameWordCount =
            nextTokens.length === l.words.length &&
            nextTokens.every((tok, idx) => tok === l.words![idx].text);
          if (!sameWordCount) {
            merged.words = undefined;
          }
        }
        return merged;
      })
    );
  };

  const handleApplyStyleToAll = (override?: AnimatedSubtitlePreset) => {
    if (project.textLayers.length === 0) return;
    const targetStyle = override ? override.style : newStyle;
    const targetAnim = override ? override.animation : newAnimation;
    const targetPosY = override
      ? isVerticalAspect
        ? Math.min(override.positionY, 0.75)
        : override.positionY
      : newPositionY;
    const targetFontSize = override ? override.fontSize : newFontSize;
    const palette = getSubtitleStylePalette(targetStyle);
    onSaveTextLayers(
      project.textLayers.map((l) => ({
        ...l,
        style: targetStyle,
        animation: targetAnim,
        positionY: targetPosY,
        fontSize: targetFontSize,
        color: palette.textColor,
        backgroundColor: palette.backgroundColor
      }))
    );
    toast.showSuccess(
      `Zastosowano szablon, animację i rozmiar do wszystkich napisów (${project.textLayers.length}).`
    );
  };

  const handleSelectSubtitlePreset = (preset: AnimatedSubtitlePreset) => {
    setNewStyle(preset.style);
    setNewAnimation(preset.animation);
    setNewFontSize(preset.fontSize);
    setNewPositionY(isVerticalAspect ? Math.min(preset.positionY, 0.75) : preset.positionY);
    if (project.textLayers.length > 0) {
      handleApplyStyleToAll(preset);
    } else {
      toast.showInfo(`Wybrano szablon „${preset.name}”.`);
    }
  };

  const handleShiftAllSubtitles = (deltaSec: number) => {
    if (project.textLayers.length === 0) return;
    onSaveTextLayers(
      project.textLayers.map((l) => ({
        ...l,
        timelineStart: Math.max(0, Number((l.timelineStart + deltaSec).toFixed(2))),
        words: l.words?.map((w) => ({
          ...w,
          startSec: Math.max(0, Number((w.startSec + deltaSec).toFixed(2))),
          endSec: Math.max(0.05, Number((w.endSec + deltaSec).toFixed(2)))
        }))
      }))
    );
    toast.showSuccess(
      `Przesunięto wszystkie napisy o ${deltaSec > 0 ? '+' : ''}${deltaSec.toFixed(1)}s.`
    );
  };

  const handleDeleteLayer = (id: string) => {
    onSaveTextLayers(project.textLayers.filter((l) => l.id !== id));
  };

  const handleCancelAi = () => {
    abortRef.current?.abort();
  };

  const handleGenerateAi = async () => {
    const hasAudioOverlay = (project.overlayItems || []).some(
      (ov) => (ov.kind === 'pip' || ov.kind === 'broll') && !ov.muted && Boolean(ov.clipId)
    );
    if (
      getTotalTimelineDuration(project.timelineItems) <= 0 &&
      project.audioTracks.length === 0 &&
      !hasAudioOverlay
    ) {
      setAiError('Dodaj najpierw klip z dźwiękiem lub nagranie audio na oś czasu.');
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;

    setIsGenerating(true);
    setAiError('');
    setFallbackNotice('');
    setDownloadProgress(null);
    setTranscribePercent(null);
    setAiStatus('Przygotowuję ścieżkę audio 16 kHz…');

    try {
      if (engineMode === 'gemini_cloud') {
        const { segments, totalDurationSec } = await transcribeProjectSubtitles(
          project,
          (msg) => setAiStatus(msg),
          controller.signal
        );
        if (controller.signal.aborted) return;
        if (segments.length === 0) {
          toast.showInfo('Nie wykryto mowy ludzkiej w tym materiale.');
          return;
        }
        const generated = buildSubtitleLayersFromTranscription(
          segments,
          Math.max(getTotalTimelineDuration(project.timelineItems), totalDurationSec),
          newStyle,
          { positionY: newPositionY, fontSize: newFontSize }
        ).map((l) => ({ ...l, animation: newAnimation }));
        onSaveTextLayers(mergeGeneratedSubtitleLayers(project.textLayers, generated));
        toast.showSuccess(`Wygenerowano ${generated.length} zsynchronizowanych napisów PL (Gemini).`);
        setSubTab('list');
        return;
      }

      await ensureWhisperModelStorage(engineMode);

      const { windows, totalDurationSec } = await extractTimelineSpeechPcmWindows(
        project,
        (msg) => setAiStatus(msg),
        controller.signal
      );

      if (controller.signal.aborted) return;

      if (windows.length === 0) {
        toast.showInfo('Nie wykryto aktywnej mowy (VAD) w ścieżkach dźwiękowych — pominięto ciszę i tło.');
        return;
      }

      setAiStatus(
        `Wykryto ${windows.length} ${windows.length === 1 ? 'fragment mowy' : 'fragmenty mowy'} — uruchamiam lokalny model Whisper…`
      );
      setTranscribePercent(0);

      const result = await runLocalWhisperInWorker(engineMode, windows, {
        signal: controller.signal,
        onStatus: (msg) => setAiStatus(msg),
        onFallbackNotice: (notice) => setFallbackNotice(notice),
        onDownloadProgress: (dl) => {
          if (dl.totalBytes > 0 || dl.percent > 0 || dl.loadedBytes > 0) {
            setDownloadProgress({
              percent: dl.percent,
              loadedBytes: dl.loadedBytes,
              totalBytes: dl.totalBytes,
              activeFile: dl.activeFile
            });
          }
        },
        onTranscribeProgress: (prog) => {
          setDownloadProgress(null);
          setTranscribePercent(prog.percent);
        }
      });

      isLocalWhisperModelCached(
        result.deviceUsed === 'webgpu' ? 'local_webgpu' : 'local_cpu'
      ).then((cached) => setIsModelCached(cached));

      if (result.words.length === 0) {
        toast.showInfo('Lokalny model nie rozpoznał wyraźnych słów w tym materiale.');
        return;
      }

      const generated = mapWhisperWordsToTextLayers(
        result.words,
        Math.max(getTotalTimelineDuration(project.timelineItems), totalDurationSec),
        newStyle,
        { positionY: newPositionY, fontSize: newFontSize }
      ).map((l) => ({ ...l, animation: newAnimation }));

      if (generated.length === 0) {
        toast.showInfo('Nie udało się zbudować napisów z rozpoznanej mowy.');
        return;
      }

      onSaveTextLayers(mergeGeneratedSubtitleLayers(project.textLayers, generated));
      const engineBadge = result.deviceUsed === 'webgpu' ? 'WebGPU' : 'CPU/WASM';
      toast.showSuccess(
        `Wygenerowano ${generated.length} napisów PL ze znacznikami słów (${engineBadge}).`
      );
      setSubTab('list');
    } catch (reason) {
      if (controller.signal.aborted) {
        toast.showInfo('Anulowano generowanie napisów AI.');
      } else {
        setAiError(
          reason instanceof Error ? reason.message : 'Błąd podczas generowania napisów AI.'
        );
      }
    } finally {
      abortRef.current = null;
      setIsGenerating(false);
      setAiStatus('');
      setDownloadProgress(null);
      setTranscribePercent(null);
    }
  };

  const handleExportSrt = () => {
    if (sortedLayers.length === 0) return;
    const srt = exportSubtitlesToSrt(sortedLayers);
    const blob = new Blob([srt], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${slugifyFileName(project.name, 'napisy')}.srt`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast.showSuccess('Pobrano plik napisów (.srt).');
  };

  const handleImportSrt = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const content = await file.text();
      const parsed = parseSrtToTextLayers(content);
      if (parsed.length === 0) {
        toast.showError('Nie znaleziono poprawnych napisów w pliku SRT.');
        return;
      }
      onSaveTextLayers(parsed);
      toast.showSuccess(`Zaimportowano ${parsed.length} napisów z pliku SRT.`);
      setSubTab('list');
    } finally {
      e.target.value = '';
    }
  };

  const isCloudUnavailable = engineMode === 'gemini_cloud' && aiAvailable === false;

  return (
    <div className="space-y-3.5">
      <input
        ref={srtInputRef}
        type="file"
        accept=".srt,text/plain"
        onChange={handleImportSrt}
        className="hidden"
      />

      {/* Segmented Sub-Tab Switcher */}
      <div
        role="tablist"
        aria-label="Sekcje napisów"
        className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[#0a0c0e] border border-white/[0.06]"
      >
        {(
          [
            { id: 'ai', label: 'Auto AI' },
            { id: 'style', label: 'Dodaj i Styl' },
            { id: 'list', label: `Lista (${sortedLayers.length})` }
          ] as const
        ).map((tab) => {
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setSubTab(tab.id)}
              className={`min-h-[36px] px-1.5 rounded-lg text-[11px] font-semibold cursor-pointer transition-colors truncate ${
                active
                  ? 'bg-[#1b2025] text-[#F4CC86] border border-white/[0.06]'
                  : 'text-[#A9B3C1] hover:text-white border border-transparent'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* SUB-TAB 1: Auto AI Transcription & SRT Import/Export */}
      {subTab === 'ai' && (
        <section className="space-y-2.5">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px]">
              <label htmlFor="subtitle-engine-select" className="font-semibold text-[#F5F7FA]">
                Silnik transkrypcji PL
              </label>
              {engineMode !== 'gemini_cloud' && (
                <span className="inline-flex items-center gap-1 text-[10px] text-[#F4CC86]">
                  <HardDrive className="w-3 h-3" />
                  {isModelCached ? 'Model dostępny offline' : 'Model niepobrany'}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              <select
                id="subtitle-engine-select"
                value={engineMode}
                disabled={isGenerating}
                onChange={(e) => handleSelectEngine(e.target.value as SubtitleEngineMode)}
                className="toolbar-select flex-1 min-w-0 min-h-[44px] lg:min-h-[38px] lg:h-[38px] px-2.5 rounded-lg bg-[#0a0c0e] border border-white/[0.06] text-xs text-white focus:border-[#D6A75F] focus:outline-none disabled:opacity-55"
              >
                {ENGINE_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => setShowEngineInfo((v) => !v)}
                aria-expanded={showEngineInfo}
                aria-label="Informacje o modelu transkrypcji"
                title="Informacje o modelu i rozmiarze wag (560–600 MB / 250 MB)"
                className={`min-w-[44px] min-h-[44px] lg:min-w-[38px] lg:min-h-[38px] lg:w-[38px] lg:h-[38px] rounded-lg border flex items-center justify-center shrink-0 cursor-pointer transition-colors ${
                  showEngineInfo
                    ? 'bg-[#D6A75F]/15 border-[#D6A75F] text-[#F4CC86]'
                    : 'bg-[#1b2025] border-white/[0.06] text-[#A9B3C1] hover:text-white'
                }`}
              >
                <Info className="w-4 h-4" />
              </button>
            </div>
          </div>

          {showEngineInfo && (
            <div className="rounded-lg bg-[#0a0c0e] border border-white/[0.06] p-2.5 text-[11px] leading-relaxed text-[#A9B3C1] space-y-1">
              <p className="font-medium text-white">
                {ENGINE_OPTIONS.find((opt) => opt.id === engineMode)?.sublabel}
              </p>
              <p>
                {engineMode === 'local_webgpu'
                  ? 'Whisper Large v3 Turbo: około 560–600 MB przy pierwszym pobraniu. To wagi modelu, nie rozmiar transkrypcji. Po zapisaniu w cache przeglądarki działa offline i nie pobiera ich ponownie.'
                  : engineMode === 'local_cpu'
                    ? 'Whisper Small (WASM): około 250 MB przy pierwszym pobraniu. Mniejszy model jest lżejszy na starszych urządzeniach, ale może rozpoznawać mowę mniej dokładnie niż Large v3 Turbo.'
                    : 'Transkrypcja polskiej mowy online przez API serwera Gemini.'}
              </p>
            </div>
          )}

          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={handleGenerateAi}
              disabled={isGenerating || isCloudUnavailable}
              className="flex-1 min-h-[44px] px-3 rounded-lg bg-[#D6A75F] hover:bg-[#F4CC86] disabled:opacity-45 text-[#1C160D] text-xs font-bold flex items-center justify-center gap-2 cursor-pointer transition-colors"
            >
              {isGenerating ? (
                <Loader2 className="w-4 h-4 animate-spin shrink-0" />
              ) : (
                <Sparkles className="w-4 h-4 shrink-0" />
              )}
              <span>{isGenerating ? 'Rozpoznawanie mowy…' : 'Auto-napisy PL (z dźwięku)'}</span>
            </button>
            {isGenerating && (
              <button
                type="button"
                onClick={handleCancelAi}
                aria-label="Anuluj transkrypcję"
                title="Anuluj transkrypcję"
                className="min-h-[44px] min-w-[44px] px-2.5 rounded-lg bg-[#1b2025] hover:bg-rose-500/20 border border-white/[0.06] text-[#F5F7FA] hover:text-rose-200 flex items-center justify-center cursor-pointer transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          {downloadProgress && (
            <div className="rounded-lg bg-[#121518] border border-[#D6A75F]/30 p-2.5 space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="font-medium text-[#E5E9F0] truncate">
                  Pobieranie wag modelu{downloadProgress.activeFile ? `: ${downloadProgress.activeFile}` : '…'}
                </span>
                <span className="font-mono tabular-nums text-[#D6A75F] shrink-0">
                  {downloadProgress.percent}%
                </span>
              </div>
              <div className="h-2 rounded-full bg-white/[0.08] overflow-hidden">
                <div
                  className="h-full bg-[#D6A75F] transition-all duration-150"
                  style={{ width: `${downloadProgress.percent}%` }}
                />
              </div>
              <div className="flex items-center justify-between text-[10px] text-[#8E99AA]">
                <span>Zapisywane w cache offline (PWA)</span>
                <span className="font-mono tabular-nums">
                  {downloadProgress.totalBytes > 0
                    ? `${formatMb(downloadProgress.loadedBytes)} / ${formatMb(downloadProgress.totalBytes)}`
                    : downloadProgress.loadedBytes > 0
                      ? `${formatMb(downloadProgress.loadedBytes)}`
                      : `${downloadProgress.percent}%`}
                </span>
              </div>
            </div>
          )}

          {transcribePercent !== null && (
            <div className="rounded-lg bg-[#121518] border border-white/[0.06] p-2.5 space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="font-medium text-[#E5E9F0]">Postęp transkrypcji mowy</span>
                <span className="font-mono tabular-nums text-[#F4CC86] font-semibold">
                  {transcribePercent}%
                </span>
              </div>
              <div className="h-2 rounded-full bg-white/[0.08] overflow-hidden">
                <div
                  className="h-full bg-[#F4CC86] transition-all duration-200"
                  style={{ width: `${transcribePercent}%` }}
                />
              </div>
            </div>
          )}

          {aiStatus && <p className="text-[11px] text-[#A9B3C1] leading-snug">{aiStatus}</p>}

          {fallbackNotice && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-400/30 bg-amber-500/10 p-2 text-[11px] text-amber-200">
              <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{fallbackNotice}</span>
            </div>
          )}

          {isCloudUnavailable && (
            <p className="text-[11px] text-[#A9B3C1]">
              Chmura Gemini nie jest skonfigurowana na serwerze. Wybierz jeden z darmowych silników lokalnych powyżej.
            </p>
          )}

          {aiError && (
            <div className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-[11px] text-rose-200">
              <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{aiError}</span>
            </div>
          )}

          <div className="grid grid-cols-2 gap-1.5 pt-1">
            <button
              type="button"
              onClick={() => srtInputRef.current?.click()}
              className="min-h-[44px] lg:min-h-[38px] rounded-lg bg-[#1b2025] hover:bg-[#232930] border border-white/[0.06] text-[#F5F7FA] text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
            >
              <Upload className="w-3.5 h-3.5 text-[#D6A75F]" />
              <span>Wczytaj SRT</span>
            </button>
            <button
              type="button"
              onClick={handleExportSrt}
              disabled={sortedLayers.length === 0}
              className="min-h-[44px] lg:min-h-[38px] rounded-lg bg-[#1b2025] hover:bg-[#232930] border border-white/[0.06] disabled:opacity-40 text-[#F5F7FA] text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
            >
              <Download className="w-3.5 h-3.5 text-[#D6A75F]" />
              <span>Eksport SRT</span>
            </button>
          </div>
        </section>
      )}

      {/* SUB-TAB 2: Style, Animated Presets Gallery & Manual Cue Entry */}
      {subTab === 'style' && (
        <section className="space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-[#F5F7FA]">Biblioteka animowanych napisów</span>
            <span className="font-mono tabular-nums text-[11px] text-[#D6A75F]">
              {formatTimeSimple(currentTime)}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-1.5 pb-1">
            {ANIMATED_SUBTITLE_PRESETS.map((preset) => {
              const isSelected = newStyle === preset.style && newAnimation === preset.animation;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => handleSelectSubtitlePreset(preset)}
                  className={`p-2 rounded-xl border text-left transition-colors cursor-pointer space-y-1 ${
                    isSelected
                      ? 'bg-[#D6A75F]/14 border-[#D6A75F] ring-1 ring-[#D6A75F]/35'
                      : 'bg-[#0a0c0e] border-white/[0.06] hover:border-white/20'
                  }`}
                >
                  <div className="h-8 rounded-md bg-[#121518] border border-white/[0.06] flex items-center justify-center px-1.5 overflow-hidden">
                    <span
                      className={`text-[10.5px] font-extrabold truncate ${
                        preset.style === 'youtube_block'
                          ? 'bg-[#FFD600] text-black px-1.5 py-px rounded'
                          : preset.style === 'cinematic'
                            ? 'bg-black/75 text-white px-2 py-0.5 rounded-full border border-white/15'
                            : ''
                      }`}
                      style={
                        preset.style !== 'youtube_block' && preset.style !== 'cinematic'
                          ? {
                              color: preset.accentColor,
                              textShadow:
                                preset.style === 'reel_glow'
                                  ? `0 0 8px ${preset.accentColor}`
                                  : '0 1px 3px rgba(0,0,0,0.9)'
                            }
                          : undefined
                      }
                    >
                      {preset.sampleText}
                    </span>
                  </div>
                  <div className="min-w-0">
                    <p className="text-[11px] font-semibold text-white truncate leading-tight">
                      {preset.name}
                    </p>
                    <p className="text-[9.5px] text-[#8E99AA] truncate">{preset.badge}</p>
                  </div>
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <select
              value={newStyle}
              onChange={(e) => setNewStyle(e.target.value as SubtitleStyle)}
              aria-label="Styl napisu"
              className="toolbar-select h-10 px-2 rounded-lg bg-[#0a0c0e] border border-white/[0.06] text-xs text-white focus:border-[#D6A75F] focus:outline-none"
            >
              <option value="tiktok_bounce">TikTok Bounce (żółty akcent)</option>
              <option value="reel_glow">Reels Glow (neon turkus)</option>
              <option value="youtube_block">YouTube Shorts Block (badge)</option>
              <option value="karaoke">Karaoke (słowo po słowie)</option>
              <option value="cinematic">Kinowy</option>
              <option value="standard">Klasyczny</option>
              <option value="minimal">Minimalny (bez tła)</option>
            </select>
            <select
              value={newAnimation}
              onChange={(e) => setNewAnimation(e.target.value as TitleEntranceStyle)}
              aria-label="Animacja wejścia napisów"
              className="toolbar-select h-10 px-2 rounded-lg bg-[#0a0c0e] border border-white/[0.06] text-xs text-white focus:border-[#D6A75F] focus:outline-none"
            >
              <option value="pop_scale">Animacja: Pop (sprężysta)</option>
              <option value="slide_up">Animacja: Wysunięcie</option>
              <option value="fade_in">Animacja: Płynne wejście</option>
              <option value="zoom_fade">Animacja: Najazd Zoom</option>
              <option value="typewriter">Animacja: Maszynopis</option>
              <option value="none">Bez animacji wejścia</option>
            </select>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-[#A9B3C1]">Rozmiar</span>
                <span className="font-mono tabular-nums text-white">{newFontSize} px</span>
              </div>
              <input
                type="range"
                min={12}
                max={72}
                step={1}
                value={newFontSize}
                aria-label="Rozmiar czcionki napisów"
                onChange={(e) => setNewFontSize(parseInt(e.target.value, 10))}
                className="w-full cursor-pointer"
              />
            </div>
            <div className="space-y-1">
              <span className="text-[11px] text-[#A9B3C1] block">Czas (s)</span>
              <input
                type="number"
                step="0.5"
                min="0.4"
                max="3600"
                value={newDuration}
                onChange={(e) => setNewDuration(e.target.value)}
                aria-label="Czas trwania w sekundach"
                className="w-full h-9 px-2.5 rounded-lg bg-[#0a0c0e] border border-white/[0.06] text-xs font-mono tabular-nums text-white focus:border-[#D6A75F] focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-1">
            {positionPresets.map((pos) => {
              const active = Math.abs(newPositionY - pos.value) < 0.08;
              return (
                <button
                  key={pos.label}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setNewPositionY(pos.value)}
                  className={`min-h-[44px] lg:min-h-[38px] rounded-lg text-[11px] font-medium cursor-pointer transition-colors ${
                    active
                      ? 'bg-[#D6A75F]/15 border border-[#D6A75F] text-[#F4CC86] font-semibold'
                      : 'bg-[#0a0c0e] border border-white/[0.06] text-[#A9B3C1] hover:text-white'
                  }`}
                >
                  {pos.label}
                </button>
              );
            })}
          </div>

          {sortedLayers.length > 0 && (
            <button
              type="button"
              onClick={() => handleApplyStyleToAll()}
              className="w-full min-h-[44px] lg:min-h-[38px] rounded-lg bg-[#D6A75F]/12 hover:bg-[#D6A75F]/22 border border-[#D6A75F]/35 text-[#F4CC86] text-[11px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
            >
              <CheckCheck className="w-3.5 h-3.5" />
              <span>Zastosuj styl i animację do wszystkich ({sortedLayers.length})</span>
            </button>
          )}

          <textarea
            rows={2}
            value={newText}
            onChange={(e) => setNewText(e.target.value)}
            placeholder="Wpisz treść nowego napisu..."
            className="w-full rounded-lg bg-[#0a0c0e] border border-white/[0.06] px-2.5 py-2 text-xs text-white placeholder:text-[#7B8696] focus:border-[#D6A75F] focus:outline-none resize-none"
          />
          <button
            type="button"
            onClick={handleAddCue}
            disabled={!newText.trim()}
            className="w-full min-h-[44px] lg:min-h-[40px] rounded-lg bg-[#1b2025] hover:bg-[#232930] border border-white/[0.06] disabled:opacity-40 text-white text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
          >
            <Plus className="w-3.5 h-3.5 text-[#D6A75F]" />
            <span>Dodaj napis w miejscu kursora</span>
          </button>
        </section>
      )}

      {/* SUB-TAB 3: Editable Subtitle List & Bulk Utilities */}
      {subTab === 'list' && (
        <section className="space-y-2.5">
          {sortedLayers.length > 0 && (
            <div className="rounded-lg bg-[#0a0c0e] border border-white/[0.06] p-2.5 space-y-2">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="text-[#A9B3C1] font-medium">Przesuń wszystkie napisy</span>
                <div className="flex items-center gap-1">
                  {([-1, -0.5, 0.5, 1] as const).map((delta) => (
                    <button
                      key={delta}
                      type="button"
                      onClick={() => handleShiftAllSubtitles(delta)}
                      className="px-1.5 h-7 rounded bg-[#1b2025] hover:bg-[#232930] border border-white/[0.06] font-mono tabular-nums text-[10px] text-[#F5F7FA] cursor-pointer"
                    >
                      {delta > 0 ? `+${delta}s` : `${delta}s`}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-white/[0.06] text-[11px]">
                <span className="text-[#7B8696]">Kliknij czas, aby przeskoczyć na osi</span>
                {confirmClearAll ? (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        onSaveTextLayers([]);
                        setConfirmClearAll(false);
                        toast.showInfo('Usunięto wszystkie napisy ze ścieżki T1.');
                      }}
                      className="px-2 h-7 rounded bg-rose-500 text-white text-[10px] font-bold cursor-pointer"
                    >
                      Potwierdź
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmClearAll(false)}
                      className="px-2 h-7 rounded bg-[#1b2025] text-[#A9B3C1] text-[10px] cursor-pointer"
                    >
                      Anuluj
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClearAll(true)}
                    className="text-rose-300 hover:text-rose-200 text-[10.5px] font-semibold cursor-pointer"
                  >
                    Usuń wszystkie
                  </button>
                )}
              </div>
            </div>
          )}

          {sortedLayers.length === 0 ? (
            <div className="py-6 text-center space-y-2">
              <p className="text-xs text-[#7B8696]">Brak napisów na ścieżce T1.</p>
              <button
                type="button"
                onClick={() => setSubTab('ai')}
                className="px-3 h-8 rounded-lg bg-[#D6A75F]/15 text-[#F4CC86] text-[11px] font-semibold cursor-pointer"
              >
                Przejdź do Auto AI
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              {sortedLayers.map((layer) => (
                <div
                  key={layer.id}
                  className="rounded-lg bg-[#1b2025] border border-white/[0.06] p-2.5 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => onSeek(layer.timelineStart)}
                      className="font-mono tabular-nums text-[11px] text-[#D6A75F] hover:underline cursor-pointer"
                    >
                      {formatTimeSimple(layer.timelineStart)} → {formatTimeSimple(layer.timelineStart + layer.duration)}
                    </button>
                    <div className="flex items-center gap-1.5">
                      {Array.isArray(layer.words) && layer.words.length > 0 && (
                        <span className="text-[10px] text-[#F4CC86]/80 font-mono tabular-nums">
                          {layer.words.length} sł.
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => handleDeleteLayer(layer.id)}
                        aria-label="Usuń napis"
                        className="w-8 h-8 flex items-center justify-center rounded-md text-[#A9B3C1] hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  <input
                    type="text"
                    value={layer.text}
                    aria-label="Treść napisu"
                    onChange={(e) => handleUpdateLayer(layer.id, { text: e.target.value })}
                    className="w-full bg-[#0a0c0e] border border-white/[0.06] rounded-md px-2 py-1.5 text-xs text-white focus:border-[#D6A75F] focus:outline-none"
                  />
                  <div className="grid grid-cols-2 gap-1.5">
                    <select
                      value={layer.style}
                      onChange={(e) =>
                        handleUpdateLayer(layer.id, { style: e.target.value as SubtitleStyle })
                      }
                      aria-label="Styl tego napisu"
                      className="toolbar-select h-9 px-1.5 rounded-md bg-[#0a0c0e] border border-white/[0.06] text-[11px] text-[#F5F7FA] focus:border-[#D6A75F] focus:outline-none"
                    >
                      <option value="tiktok_bounce">TikTok Bounce</option>
                      <option value="reel_glow">Reels Glow</option>
                      <option value="youtube_block">Shorts Block</option>
                      <option value="karaoke">Karaoke</option>
                      <option value="cinematic">Kinowy</option>
                      <option value="standard">Klasyczny</option>
                      <option value="minimal">Minimalny</option>
                    </select>
                    <select
                      value={layer.animation || 'none'}
                      onChange={(e) =>
                        handleUpdateLayer(layer.id, {
                          animation: e.target.value as TitleEntranceStyle
                        })
                      }
                      aria-label="Animacja tego napisu"
                      className="toolbar-select h-9 px-1.5 rounded-md bg-[#0a0c0e] border border-white/[0.06] text-[11px] text-[#F5F7FA] focus:border-[#D6A75F] focus:outline-none"
                    >
                      <option value="none">Bez animacji</option>
                      <option value="pop_scale">Pop (skala)</option>
                      <option value="slide_up">Wysunięcie</option>
                      <option value="fade_in">Płynne wejście</option>
                      <option value="zoom_fade">Najazd Zoom</option>
                      <option value="typewriter">Maszynopis</option>
                    </select>
                    <input
                      type="number"
                      step="0.5"
                      min="0.4"
                      max="3600"
                      value={layer.duration}
                      aria-label="Czas trwania napisu w sekundach"
                      onChange={(e) => {
                        const next = parseFloat(e.target.value);
                        if (Number.isFinite(next) && next >= 0.4) {
                          handleUpdateLayer(layer.id, {
                            duration: Math.min(3600, Math.round(next * 10) / 10)
                          });
                        }
                      }}
                      className="h-9 px-2 rounded-md bg-[#0a0c0e] border border-white/[0.06] text-[11px] font-mono tabular-nums text-[#F5F7FA] focus:border-[#D6A75F] focus:outline-none"
                    />
                    <input
                      type="number"
                      min={12}
                      max={72}
                      value={layer.fontSize}
                      aria-label="Rozmiar czcionki napisu"
                      onChange={(e) => {
                        const next = parseInt(e.target.value, 10);
                        if (Number.isFinite(next) && next >= 12) {
                          handleUpdateLayer(layer.id, {
                            fontSize: Math.min(72, Math.max(12, next))
                          });
                        }
                      }}
                      className="h-9 px-2 rounded-md bg-[#0a0c0e] border border-white/[0.06] text-[11px] font-mono tabular-nums text-[#F5F7FA] focus:border-[#D6A75F] focus:outline-none"
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
