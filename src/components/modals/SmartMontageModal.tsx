import React, { useEffect, useMemo, useRef, useState } from 'react';
import { apiFetch } from '../../core/apiClient';
import {
  Wand2,
  X,
  Plus,
  Check,
  Loader2,
  AlertCircle,
  Star,
  Music,
  Film,
  Image as ImageIcon,
  Info,
  SlidersHorizontal,
  ChevronDown,
  ChevronUp,
  Sparkles
} from 'lucide-react';
import type {
  AspectRatioMode,
  MediaClip,
  ProjectState,
  SubtitleStyle,
  TextLayer
} from '../../types/project';
import {
  applySmartMontagePlan,
  analyzeSmartMontageFrames,
  extractClipKeyframes,
  generateLocalSmartMontagePlan,
  type SmartMontageApplyToggles,
  type SmartMontageClipVisualInsight,
  type SmartMontagePacing,
  type SmartMontagePlan
} from '../../core/smartMontage';
import { formatTimeSimple, getTotalTimelineDuration } from '../../core/timelineEngine';
import {
  buildSubtitleLayersFromTranscription,
  extractTimelineSpeechPcmWindows,
  transcribeProjectSubtitles
} from '../../core/audioExtractor';
import { mapWhisperWordsToTextLayers, mergeGeneratedSubtitleLayers } from '../../core/localWhisper';
import { runLocalWhisperInWorker } from '../../core/whisperClient';
import { computeWeightedBeatMarkers } from '../../core/beatMarkers';
import { MAX_LOCAL_SMART_MONTAGE_CLIPS } from '../../core/smartMontageScoring';
import {
  describeGeminiFallbackErrorPl,
  validateGeminiSmartMontageResponse
} from '../../core/smartMontageValidator';
import {
  cycleStoryboardTransition,
  moveStoryboardClip,
  replaceStoryboardClip,
  shiftStoryboardClipMoment,
  toggleSkipStoryboardClip,
  updateStoryboardClipSpeed
} from '../../core/smartMontageStoryboard';
import { StoryboardPreview } from './StoryboardPreview';

interface SmartMontageModalProps {
  isOpen: boolean;
  onClose: () => void;
  project: ProjectState;
  onImportFiles: (files: FileList | File[]) => Promise<void>;
  onApplyPlanProject: (nextProject: ProjectState, generatedSubtitles?: TextLayer[]) => void;
}

const PACING_OPTIONS: Array<{ id: SmartMontagePacing; label: string }> = [
  { id: 'dynamic', label: 'Dynamiczny (TikTok / Reels)' },
  { id: 'balanced', label: 'Zrównoważony' },
  { id: 'vlog', label: 'Kinowy Vlog' },
  { id: 'calm', label: 'Spokojny' }
];

const SUBTITLE_STYLE_OPTIONS: Array<{ id: SubtitleStyle; label: string; badge?: string }> = [
  { id: 'tiktok_bounce', label: 'TikTok Bounce', badge: '⚡' },
  { id: 'reel_glow', label: 'Reels Glow', badge: '✨' },
  { id: 'youtube_block', label: 'Shorts Block', badge: '🟨' },
  { id: 'karaoke', label: 'Karaoke', badge: '🎤' },
  { id: 'cinematic', label: 'Kinowy', badge: '🎬' },
  { id: 'minimal', label: 'Minimalny' }
];

interface DirectorRecipe {
  id: string;
  title: string;
  meta: string;
  prompt: string;
  pacing: SmartMontagePacing;
  aspectRatio?: AspectRatioMode;
  targetDurationSec: number;
  subtitleStyle: SubtitleStyle;
  includeCards: boolean;
  includeTransitions: boolean;
  includeColor: boolean;
  includeSfxAccents: boolean;
  muteOriginalAudio: boolean;
}

const DIRECTOR_RECIPES: DirectorRecipe[] = [
  {
    id: 'viral_reel',
    title: 'Rolka Viral 9:16',
    meta: '30s · szybkie cięcia · SFX',
    prompt: 'Rolka 9:16 — mocny hook w pierwszych 2 sekundach, szybkie cięcia, żywe kolory i napisy',
    pacing: 'dynamic',
    aspectRatio: '9:16',
    targetDurationSec: 30,
    subtitleStyle: 'tiktok_bounce',
    includeCards: true,
    includeTransitions: true,
    includeColor: true,
    includeSfxAccents: true,
    muteOriginalAudio: false
  },
  {
    id: 'travel_vlog',
    title: 'Kinowy Vlog',
    meta: '60s · 16:9 · płynna opowieść',
    prompt: 'Kinowy Vlog podróżniczy — naturalne ciepłe barwy, płynne przejścia i oddech między ujęciami',
    pacing: 'vlog',
    aspectRatio: '16:9',
    targetDurationSec: 60,
    subtitleStyle: 'cinematic',
    includeCards: true,
    includeTransitions: true,
    includeColor: true,
    includeSfxAccents: false,
    muteOriginalAudio: false
  },
  {
    id: 'beat_edit',
    title: 'Teledysk pod Beat',
    meta: 'Beat-Sync · akcenty SFX',
    prompt: 'Dynamiczny skrót pod muzykę — cięcia na mocnym bicie i wyciszony dźwięk z kamery',
    pacing: 'dynamic',
    targetDurationSec: 30,
    subtitleStyle: 'reel_glow',
    includeCards: false,
    includeTransitions: true,
    includeColor: true,
    includeSfxAccents: true,
    muteOriginalAudio: true
  },
  {
    id: 'explainer',
    title: 'Poradnik / Produkt',
    meta: 'Auto · bez ciszy · napisy',
    prompt: 'Przejrzysta prezentacja — usuń ciszę między zdaniami, stabilne kadry i czytelne napisy',
    pacing: 'balanced',
    aspectRatio: '16:9',
    targetDurationSec: 0,
    subtitleStyle: 'youtube_block',
    includeCards: true,
    includeTransitions: true,
    includeColor: true,
    includeSfxAccents: false,
    muteOriginalAudio: false
  }
];

export function SmartMontageModal({
  isOpen,
  onClose,
  project,
  onImportFiles,
  onApplyPlanProject
}: SmartMontageModalProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const wasOpenRef = useRef(false);
  const prevClipIdsRef = useRef<Set<string>>(new Set());
  const appliedPlanRef = useRef(false);
  const appliedProjectRef = useRef<ProjectState | null>(null);
  const busyAbortRef = useRef<AbortController | null>(null);

  const visualClips = useMemo(
    () => project.mediaLibrary.filter((c) => c.type === 'video' || c.type === 'image'),
    [project.mediaLibrary]
  );

  const musicTrack = useMemo(
    () => project.audioTracks.find((t) => t.trackType === 'music' && !t.muted) || null,
    [project.audioTracks]
  );
  const hasVoiceover = useMemo(
    () => project.audioTracks.some((t) => t.trackType === 'voiceover' && !t.muted),
    [project.audioTracks]
  );

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [prompt, setPrompt] = useState('');
  const [pacing, setPacing] = useState<SmartMontagePacing>('balanced');
  const [targetAspect, setTargetAspect] = useState<AspectRatioMode>(project.settings.aspectRatio);
  const [targetDuration, setTargetDuration] = useState<number>(0); // 0 = auto
  const [introText, setIntroText] = useState('');
  const [outroText, setOutroText] = useState('');
  const [includeTransitions, setIncludeTransitions] = useState(true);
  const [includeCards, setIncludeCards] = useState(true);
  const [includeColor, setIncludeColor] = useState(true);
  const [muteOriginalAudio, setMuteOriginalAudio] = useState(false);
  const [generateSubtitles, setGenerateSubtitles] = useState(true);
  const [subtitleStyle, setSubtitleStyle] = useState<SubtitleStyle>('cinematic');

  // Rich AI Montage configuration options
  const [engineMode, setEngineMode] = useState<'local_ai' | 'gemini_cloud'>('local_ai');
  const [beatSync, setBeatSync] = useState(Boolean(musicTrack));
  const [customBpm, setCustomBpm] = useState<number>(musicTrack?.bpm || 120);
  const [boostFavorites, setBoostFavorites] = useState(true);
  const [trimSilence, setTrimSilence] = useState(true);
  const [includeSfxAccents, setIncludeSfxAccents] = useState(false);
  const [seed, setSeed] = useState<number>(1);
  const [activeRecipeId, setActiveRecipeId] = useState<string | null>(null);
  const [showAdvancedOptions, setShowAdvancedOptions] = useState(false);
  const [validationWarnings, setValidationWarnings] = useState<string[]>([]);
  const [geminiFallbackOffer, setGeminiFallbackOffer] = useState<string>('');
  const lastVisualAnalysisRef = useRef<Record<string, SmartMontageClipVisualInsight>>({});
  const userPickedEngineRef = useRef(false);

  const [step, setStep] = useState<'setup' | 'preview'>('setup');
  const [plan, setPlan] = useState<SmartMontagePlan | null>(null);
  const [feedback, setFeedback] = useState('');
  const [applyToggles, setApplyToggles] = useState<SmartMontageApplyToggles>({
    applyOrderAndCuts: true,
    applyTransitions: true,
    applyCards: true,
    applyColorAndFormat: true
  });

  const [isBusy, setIsBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [fallbackNotice, setFallbackNotice] = useState('');
  const [aiReady, setAiReady] = useState<boolean | null>(null);

  // Initialize once per modal open (never reset user choices when importing clips inside modal)
  useEffect(() => {
    if (!isOpen) {
      busyAbortRef.current?.abort();
      busyAbortRef.current = null;
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    userPickedEngineRef.current = false;
    appliedPlanRef.current = false;
    appliedProjectRef.current = null;
    setFallbackNotice('');

    setTargetAspect(project.settings.aspectRatio);
    if (project.settings.aspectRatio === '9:16') {
      setSubtitleStyle('tiktok_bounce');
    }
    if (musicTrack?.bpm) {
      setCustomBpm(musicTrack.bpm);
      setBeatSync(true);
    }
    setSelectedIds(visualClips.map((c) => c.id));
    prevClipIdsRef.current = new Set(visualClips.map((c) => c.id));
    setErrorMsg('');

    let active = true;
    apiFetch('/api/capabilities')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active) return;
        const canCloud = Boolean(data?.smartMontage ?? data?.aiSubtitles);
        setAiReady(canCloud);
        if (canCloud && !userPickedEngineRef.current) {
          setEngineMode('gemini_cloud');
        }
      })
      .catch(() => {
        if (active) setAiReady(false);
      });
    return () => {
      active = false;
    };
  }, [isOpen, project.settings.aspectRatio, visualClips, musicTrack]);

  // Keep selectedIds synchronized when user imports new files while modal is open
  useEffect(() => {
    if (!isOpen) return;
    const currentSet = new Set(visualClips.map((c) => c.id));
    const newlyAdded = visualClips
      .filter((c) => !prevClipIdsRef.current.has(c.id))
      .map((c) => c.id);
    prevClipIdsRef.current = currentSet;

    setSelectedIds((prev) => {
      const kept = prev.filter((id) => currentSet.has(id));
      const merged = Array.from(new Set([...kept, ...newlyAdded]));
      return merged.length > 0 ? merged : visualClips.map((c) => c.id);
    });
  }, [isOpen, visualClips]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isBusy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, isBusy, onClose]);

  if (!isOpen) return null;

  const clipMap = new Map<string, MediaClip>(visualClips.map((c) => [c.id, c]));
  const chosenClips = selectedIds
    .map((id) => clipMap.get(id))
    .filter((c): c is MediaClip => Boolean(c));

  const toggleClip = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  const collectLocalVisualAnalysis = async (): Promise<Record<string, SmartMontageClipVisualInsight>> => {
    const analysis: Record<string, SmartMontageClipVisualInsight> = {};
    const clipsToInspect = chosenClips.slice(0, 12);
    let cursor = 0;
    const workerCount = Math.min(3, clipsToInspect.length);

    const worker = async () => {
      while (cursor < clipsToInspect.length) {
        const index = cursor++;
        const clip = clipsToInspect[index];
        setBusyLabel(`Lokalna analiza klatek (${index + 1}/${clipsToInspect.length}): ${clip.name}`);
        try {
          const frames = await extractClipKeyframes(clip, 240);
          const insight = await analyzeSmartMontageFrames(frames);
          if (insight) analysis[clip.id] = insight;
        } catch {
          // A media decoding issue only skips visual scoring for this clip.
        }
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    return analysis;
  };

  const applyDirectorRecipe = (recipe: DirectorRecipe) => {
    setActiveRecipeId(recipe.id);
    setPrompt(recipe.prompt);
    setPacing(recipe.pacing);
    if (recipe.aspectRatio) setTargetAspect(recipe.aspectRatio);
    setTargetDuration(recipe.targetDurationSec);
    setSubtitleStyle(recipe.subtitleStyle);
    setIncludeCards(recipe.includeCards);
    setIncludeTransitions(recipe.includeTransitions);
    setIncludeColor(recipe.includeColor);
    setIncludeSfxAccents(recipe.includeSfxAccents);
    setMuteOriginalAudio(recipe.muteOriginalAudio);
    if (recipe.id === 'beat_edit' && musicTrack) {
      setBeatSync(true);
    }
  };

  const handleCancelBusy = () => {
    busyAbortRef.current?.abort();
  };

  const handleGenerate = async (
    withFeedback = false,
    override?: { mode?: 'local_ai' | 'gemini_cloud'; seed?: number; targetDurationSec?: number }
  ) => {
    if (chosenClips.length === 0) {
      setErrorMsg('Wybierz lub dodaj co najmniej jedno wideo albo zdjęcie.');
      return;
    }

    const activeMode = override?.mode ?? engineMode;
    const activeSeed = override?.seed ?? seed;
    const activeTargetDur =
      override?.targetDurationSec !== undefined ? override.targetDurationSec : targetDuration;

    const controller = new AbortController();
    busyAbortRef.current = controller;
    setErrorMsg('');
    setFallbackNotice('');
    setGeminiFallbackOffer('');
    setValidationWarnings([]);
    setIsBusy(true);
    appliedPlanRef.current = false;
    appliedProjectRef.current = null;
    try {
      const currentTimeline =
        project.timelineItems.length > 0
          ? {
              items: project.timelineItems.map((it) => ({
                id: it.id,
                clipId: it.clipId,
                name: clipMap.get(it.clipId)?.name || it.clipId,
                timelineStart: it.timelineStart,
                duration: it.duration,
                sourceStart: it.sourceStart,
                sourceEnd: it.sourceEnd,
                speed: it.speed,
                volume: it.volume,
                muted: it.muted,
                scale: it.scale,
                rotation: it.rotation,
                fitMode: it.fitMode,
                transitionIn: it.transitionIn,
                transitionOut: it.transitionOut
              })),
              colorPreset: project.settings.colorPreset,
              letterbox: project.settings.letterbox,
              targetFps: project.settings.targetFps,
              watermarkText: project.settings.watermarkText,
              subtitleCount: project.textLayers.length
            }
          : undefined;

      if (activeMode === 'local_ai') {
        const hasCachedAnalysis = Object.keys(lastVisualAnalysisRef.current).length > 0;
        const visualAnalysis =
          override?.seed !== undefined && hasCachedAnalysis
            ? lastVisualAnalysisRef.current
            : await collectLocalVisualAnalysis();
        if (controller.signal.aborted) return;
        lastVisualAnalysisRef.current = visualAnalysis;
        setBusyLabel('Układam narrację, tempo i cięcia...');
        const directorPrompt = [prompt.trim(), withFeedback ? feedback.trim() : '']
          .filter(Boolean)
          .join('. ');
        const clipsForLocal = chosenClips.slice(0, MAX_LOCAL_SMART_MONTAGE_CLIPS);
        const beatMarkers =
          beatSync && musicTrack
            ? computeWeightedBeatMarkers(
                customBpm,
                Math.max(30, activeTargetDur || musicTrack.duration || 120),
                musicTrack.timelineStart || 0
              )
            : [];
        const localPlan = generateLocalSmartMontagePlan(clipsForLocal, currentTimeline?.items, {
          visualAnalysis,
          prompt: directorPrompt,
          pacing,
          targetAspectRatio: targetAspect,
          targetDurationSec: activeTargetDur > 0 ? activeTargetDur : undefined,
          introText,
          outroText,
          includeCards,
          includeTransitions,
          includeColor,
          muteOriginalAudio,
          subtitleStyle,
          hasMusicTrack: Boolean(musicTrack),
          musicBpm: beatSync ? customBpm : undefined,
          musicDurationSec: musicTrack?.duration,
          beatSync,
          boostFavorites,
          trimSilence,
          includeSfxAccents,
          seed: activeSeed,
          beatMarkers
        });

        if (muteOriginalAudio) {
          localPlan.muteOriginalAudio = true;
          localPlan.clips = localPlan.clips.map((c) => ({ ...c, muted: true }));
        }

        setPlan(localPlan);
        setApplyToggles({
          applyOrderAndCuts: true,
          applyTransitions: includeTransitions,
          applyCards: includeCards,
          applyColorAndFormat: includeColor
        });
        setStep('preview');
        if (withFeedback) setFeedback('');
        return;
      }

      // Gemini Cloud engine mode
      const results = new Array(chosenClips.length);
      const cloudVisualInsights: Record<string, { score: number; bestTimeSec: number; frameCount: number }> = {};
      let cursor = 0;
      let doneCount = 0;
      const workerCount = Math.min(3, chosenClips.length);

      const extractWorker = async () => {
        while (cursor < chosenClips.length) {
          if (controller.signal.aborted) return;
          const idx = cursor++;
          const clip = chosenClips[idx];
          setBusyLabel(`Analiza klatek (${doneCount + 1}/${chosenClips.length}): ${clip.name}`);
          const frames = await extractClipKeyframes(clip, 360);
          try {
            const insight = await analyzeSmartMontageFrames(frames);
            if (insight) {
              lastVisualAnalysisRef.current[clip.id] = insight;
              cloudVisualInsights[clip.id] = {
                score: insight.score,
                bestTimeSec: insight.bestTimeSec,
                frameCount: insight.frameCount
              };
            }
          } catch {
            // Best-effort scoring hint for Gemini Cloud
          }
          results[idx] = {
            id: clip.id,
            name: clip.name,
            type: clip.type === 'image' ? 'image' : 'video',
            duration: clip.duration,
            width: clip.width,
            height: clip.height,
            orientation: clip.orientation,
            aspectRatio: clip.aspectRatio,
            hasAudio: clip.hasAudio,
            isFavorite: clip.isFavorite,
            frames
          };
          doneCount++;
          setBusyLabel(`Przeanalizowano ${doneCount}/${chosenClips.length} materiałów…`);
        }
      };

      await Promise.all(Array.from({ length: workerCount }, () => extractWorker()));
      if (controller.signal.aborted) return;

      setBusyLabel('Chmura Gemini analizuje kompozycję i plan montażu…');
      const res = await apiFetch('/api/smart-montage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          clips: results,
          currentTimeline,
          prompt,
          pacing,
          targetAspectRatio: targetAspect,
          targetDurationSec: activeTargetDur > 0 ? activeTargetDur : undefined,
          introText,
          outroText,
          includeCards,
          includeTransitions,
          includeColor,
          muteOriginalAudio,
          includeSfxAccents,
          seed: activeSeed,
          visualInsights: cloudVisualInsights,
          subtitleStyle,
          hasMusicTrack: Boolean(musicTrack),
          musicTrackName: musicTrack?.name,
          musicBpm: beatSync ? customBpm : musicTrack?.bpm,
          musicDurationSec: musicTrack?.duration,
          hasVoiceover,
          feedback: withFeedback ? feedback : undefined
        })
      });

      const data = (await res.json().catch(() => ({}))) as { plan?: unknown; error?: string };
      if (!res.ok || !data.plan) {
        const desc = describeGeminiFallbackErrorPl(res.status, data.error);
        setGeminiFallbackOffer(desc.message);
        setErrorMsg('');
        return;
      }

      const check = validateGeminiSmartMontageResponse(data.plan, chosenClips, targetAspect, {
        targetDurationSec: activeTargetDur > 0 ? activeTargetDur : undefined,
        forcedIntroText: introText,
        forcedOutroText: outroText,
        includeCards,
        includeTransitions,
        includeColor,
        musicBpm: beatSync ? customBpm : musicTrack?.bpm
      });
      if (!check.ok) {
        setGeminiFallbackOffer(check.error);
        return;
      }

      const validated = check.plan;
      validated.includeSfxAccents = includeSfxAccents;
      validated.seed = activeSeed;
      if (muteOriginalAudio) {
        validated.muteOriginalAudio = true;
        validated.clips = validated.clips.map((c) => ({ ...c, muted: true }));
      }
      setValidationWarnings(check.warnings);
      setPlan(validated);
      setApplyToggles({
        applyOrderAndCuts: true,
        applyTransitions: includeTransitions,
        applyCards: includeCards,
        applyColorAndFormat: includeColor
      });
      setStep('preview');
      if (withFeedback) setFeedback('');
    } catch (err) {
      if (controller.signal.aborted) {
        setBusyLabel('');
      } else if (activeMode === 'gemini_cloud') {
        const rawMsg = err instanceof Error ? err.message : '';
        const desc = describeGeminiFallbackErrorPl(undefined, rawMsg);
        setGeminiFallbackOffer(desc.message);
      } else {
        setErrorMsg(err instanceof Error ? err.message : 'Wystąpił błąd podczas generowania montażu AI.');
      }
    } finally {
      busyAbortRef.current = null;
      setIsBusy(false);
      setBusyLabel('');
    }
  };

  const handleApply = async () => {
    if (!plan) return;
    setErrorMsg('');
    const baseApplied =
      appliedPlanRef.current && appliedProjectRef.current
        ? appliedProjectRef.current
        : applySmartMontagePlan(project, plan, applyToggles);
    const nextProject = baseApplied;

    const hasSpeechSources =
      nextProject.timelineItems.some((item) => {
        const clip = clipMap.get(item.clipId);
        return clip?.type === 'video' && clip.hasAudio && !item.muted;
      }) ||
      (nextProject.overlayItems || []).some((ov) => {
        if ((ov.kind !== 'pip' && ov.kind !== 'broll') || ov.muted || !ov.clipId) return false;
        const clip = clipMap.get(ov.clipId);
        return clip?.type === 'video' && clip.hasAudio;
      }) ||
      nextProject.audioTracks.some(
        (track) => track.trackType === 'voiceover' && !track.muted && Boolean(track.objectUrl)
      );

    if (!generateSubtitles || !hasSpeechSources) {
      if (!appliedPlanRef.current) {
        onApplyPlanProject(nextProject);
        appliedPlanRef.current = true;
        appliedProjectRef.current = nextProject;
      }
      onClose();
      return;
    }

    const controller = new AbortController();
    busyAbortRef.current = controller;
    setIsBusy(true);
    try {
      let generated: TextLayer[] = [];
      const subtitleStyleToUse = plan.subtitleStyle || subtitleStyle;

      if (engineMode === 'gemini_cloud' && aiReady === true) {
        setBusyLabel('Gemini rozpoznaje polską mowę i synchronizuje napisy...');
        const { segments, totalDurationSec } = await transcribeProjectSubtitles(
          nextProject,
          setBusyLabel,
          controller.signal
        );
        if (controller.signal.aborted) return;
        generated = buildSubtitleLayersFromTranscription(
          segments,
          totalDurationSec,
          subtitleStyleToUse
        );
      } else {
        setBusyLabel('Przygotowuję dźwięk z gotowego montażu...');
        const { windows, totalDurationSec } = await extractTimelineSpeechPcmWindows(
          nextProject,
          setBusyLabel,
          controller.signal
        );
        if (controller.signal.aborted) return;
        if (windows.length > 0) {
          setBusyLabel('Whisper Large v3 Turbo rozpoznaje polską mowę...');
          const result = await runLocalWhisperInWorker('local_webgpu', windows, {
            signal: controller.signal,
            onStatus: setBusyLabel,
            onFallbackNotice: (notice) => setFallbackNotice(notice),
            onDownloadProgress: (progress) => {
              const file = progress.activeFile ? ` · ${progress.activeFile}` : '';
              setBusyLabel(`Pobieranie modelu Whisper: ${progress.percent}%${file}`);
            },
            onTranscribeProgress: (progress) => {
              setBusyLabel(
                `Transkrypcja polskiej mowy: ${progress.percent}% (${progress.completedWindows}/${progress.totalWindows} fragmentów)`
              );
            }
          });
          generated = mapWhisperWordsToTextLayers(
            result.words,
            Math.max(totalDurationSec, getTotalTimelineDuration(nextProject.timelineItems)),
            subtitleStyleToUse
          );
        }
      }

      const mergedSubtitles = mergeGeneratedSubtitleLayers(nextProject.textLayers, generated);
      const updatedProject = { ...nextProject, textLayers: mergedSubtitles };
      appliedProjectRef.current = updatedProject;
      appliedPlanRef.current = true;
      onApplyPlanProject(updatedProject);

      if (generated.length === 0) {
        setErrorMsg('Montaż zastosowano. Nie wykryto polskiej mowy do utworzenia napisów.');
        return;
      }
      onClose();
    } catch (err) {
      if (!appliedPlanRef.current) {
        onApplyPlanProject(nextProject);
        appliedPlanRef.current = true;
        appliedProjectRef.current = nextProject;
      }
      if (controller.signal.aborted) {
        setErrorMsg('Montaż zastosowano, ale generowanie napisów AI zostało anulowane. Możesz ponowić lub zamknąć okno.');
      } else {
        setErrorMsg(
          err instanceof Error
            ? `Montaż zastosowano, ale generowanie napisów nie powiodło się: ${err.message}`
            : 'Montaż zastosowano, ale nie udało się wygenerować napisów.'
        );
      }
    } finally {
      busyAbortRef.current = null;
      setIsBusy(false);
      setBusyLabel('');
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Inteligentny Montażysta AI"
      className="fixed inset-0 z-[90] flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm p-0 sm:p-4"
      onClick={() => {
        if (!isBusy) onClose();
      }}
    >
      <div
        className="animate-sheet-up studio-card w-full sm:max-w-3xl xl:max-w-4xl max-h-[min(94dvh,920px)] rounded-t-3xl sm:rounded-2xl bg-[#121518] border border-white/[0.06] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="video/*,image/*,.mp4,.mov,.webm,.jpg,.jpeg,.png,.webp"
          className="hidden"
          onChange={(e) => {
            if (e.target.files?.length) void onImportFiles(e.target.files);
            e.target.value = '';
          }}
        />

        {/* Mobile drag handle */}
        <div className="sm:hidden pt-2.5 flex justify-center shrink-0">
          <span className="w-10 h-1 rounded-full bg-white/20" />
        </div>

        {/* Header */}
        <div className="px-3 sm:px-5 py-3 sm:py-4 border-b border-white/[0.06] flex items-start justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <h2 className="font-display text-base font-bold text-white flex items-center gap-2">
              <Wand2 className="w-4 h-4 text-[#D6A75F] shrink-0" />
              <span>{step === 'setup' ? 'Inteligentny Montażysta AI' : 'Podgląd propozycji montażu'}</span>
            </h2>
            <p className="text-xs text-[#A9B3C1] mt-0.5">
              {step === 'setup'
                ? 'Wybierz klipy i kierunek — AI wybierze najlepsze fragmenty, przejścia, karty, kolor i napisy.'
                : 'Sprawdź i dostosuj kolejność ujęć przed nałożeniem na oś czasu (możesz cofnąć Ctrl+Z).'}
            </p>
          </div>
          <button
            type="button"
            disabled={isBusy}
            onClick={onClose}
            aria-label="Zamknij"
            className="w-11 h-11 sm:w-9 sm:h-9 rounded-lg flex items-center justify-center text-[#A9B3C1] hover:text-white hover:bg-white/[0.06] disabled:opacity-40 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body: Setup scrolls normally; StoryboardPreview manages its own scrollable list + sticky footer */}
        <div
          className={
            step === 'preview' && plan
              ? 'flex-1 min-h-0 flex flex-col overflow-hidden text-xs'
              : 'flex-1 min-h-0 overflow-y-auto studio-scroll custom-scrollbar px-3 sm:px-5 py-3 sm:py-4 space-y-4 sm:space-y-5 text-xs'
          }
        >
          {step === 'setup' && (
            <>
          {/* Engine Selector */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[#A9B3C1] font-semibold text-[11px]">
              <span>SILNIK MONTAŻYSTY AI</span>
              <span className="text-[#D6A75F]">
                {engineMode === 'local_ai' ? 'Lokalna analiza · bez wysyłania plików' : 'Gemini · wymaga serwera API'}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[#0a0c0e] border border-white/[0.06]">
              <button
                type="button"
                onClick={() => {
                  userPickedEngineRef.current = true;
                  setEngineMode('local_ai');
                }}
                className={`min-h-[44px] sm:min-h-[36px] py-2 px-3 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                  engineMode === 'local_ai'
                    ? 'bg-[#D6A75F] text-[#1C160D]'
                    : 'text-[#A9B3C1] hover:text-white'
                }`}
              >
                <span>⚡ Reżyser lokalny</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  userPickedEngineRef.current = true;
                  setEngineMode('gemini_cloud');
                }}
                disabled={aiReady !== true || isBusy}
                title={aiReady === false ? 'Gemini wymaga osobnego serwera API; dostępny jest lokalny reżyser.' : 'Analiza klatek przez Gemini'}
                className={`min-h-[44px] sm:min-h-[36px] py-2 px-3 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                  engineMode === 'gemini_cloud'
                    ? 'bg-[#D6A75F] text-[#1C160D]'
                    : 'text-[#A9B3C1] hover:text-white'
                }`}
              >
                <span>☁️ Gemini — analiza AI</span>
              </button>
            </div>
          </div>

          {engineMode === 'gemini_cloud' && aiReady === false && (
            <div className="rounded-xl bg-amber-500/10 border border-amber-400/30 p-3 flex items-start gap-2.5 text-amber-200">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                Publiczna wersja na GitHub Pages jest statyczna i nie ma własnego endpointu Gemini. Lokalny reżyser działa bez serwera i nadal przygotuje montaż oraz polskie napisy.
              </span>
            </div>
          )}

          {engineMode === 'local_ai' && (
            <div className="rounded-xl bg-[#0a0c0e] border border-white/[0.06] px-3 py-2.5 text-[11px] leading-relaxed text-[#A9B3C1]">
              Reżyser lokalny ocenia ekspozycję, kontrast i szczegóły kadrów, uwzględnia ulubione materiały,
              proporcje obrazu i rytm BPM. Analizuje maksymalnie 12 wybranych materiałów; pliki nie opuszczają urządzenia.
            </div>
          )}


          {fallbackNotice && (
            <div className="rounded-xl bg-amber-500/10 border border-amber-400/30 p-3 flex items-start gap-2.5 text-amber-200">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{fallbackNotice}</span>
            </div>
          )}

          {geminiFallbackOffer && (
            <div className="rounded-xl bg-amber-500/12 border border-amber-400/40 p-3 space-y-2.5 text-amber-100">
              <div className="flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-300" />
                <span className="text-xs leading-relaxed">{geminiFallbackOffer}</span>
              </div>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => {
                  setEngineMode('local_ai');
                  setGeminiFallbackOffer('');
                  void handleGenerate(false, { mode: 'local_ai' });
                }}
                className="w-full min-h-[44px] px-3 rounded-lg bg-[#D6A75F] hover:bg-[#F4CC86] text-[#1C160D] text-xs font-bold cursor-pointer transition-colors"
              >
                Ułóż przez Reżyser lokalny (zachowaj prompt i ustawienia)
              </button>
            </div>
          )}

          {errorMsg && (
            <div className="rounded-xl bg-rose-500/12 border border-rose-500/35 p-3 flex items-start gap-2.5 text-rose-200">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}
            </>
          )}

          {step === 'setup' ? (
            <>
              {/* Clip Selection */}
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-white">
                    Materiały ({chosenClips.length}/
                    {engineMode === 'local_ai' ? MAX_LOCAL_SMART_MONTAGE_CLIPS : visualClips.length})
                  </span>
                  <div className="flex items-center gap-1.5">
                    {visualClips.length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedIds(
                            chosenClips.length === visualClips.length
                              ? []
                              : visualClips.map((c) => c.id)
                          )
                        }
                        className="h-9 sm:h-8 px-2.5 rounded-lg bg-[#0a0c0e] hover:bg-[#1b2025] border border-white/[0.06] text-[#A9B3C1] hover:text-white font-medium cursor-pointer"
                      >
                        {chosenClips.length === visualClips.length ? 'Odznacz' : 'Wszystkie'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="h-9 sm:h-8 px-3 rounded-lg bg-[#1b2025] hover:bg-[#232930] border border-white/[0.06] text-[#F4CC86] font-medium flex items-center gap-1.5 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Dodaj pliki</span>
                    </button>
                  </div>
                </div>

                {engineMode === 'local_ai' && chosenClips.length > MAX_LOCAL_SMART_MONTAGE_CLIPS && (
                  <div
                    role="status"
                    className="rounded-xl bg-amber-500/12 border border-amber-400/35 p-2.5 flex items-start gap-2 text-amber-100 text-[11px] leading-relaxed"
                  >
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-300" />
                    <span>
                      Wybrano <strong>{chosenClips.length}</strong> materiałów. Reżyser lokalny analizuje
                      maksymalnie <strong>{MAX_LOCAL_SMART_MONTAGE_CLIPS}</strong> naraz — do tego montażu użyte
                      zostaną pierwsze {MAX_LOCAL_SMART_MONTAGE_CLIPS} zaznaczone pliki. Odznacz nadmiarowe, jeśli
                      chcesz wybrać inne.
                    </span>
                  </div>
                )}

                {visualClips.length === 0 ? (
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="w-full py-7 px-4 rounded-xl border border-dashed border-white/[0.12] hover:border-[#D6A75F]/70 bg-[#0a0c0e] flex flex-col items-center gap-2 text-center cursor-pointer transition-colors"
                  >
                    <Film className="w-6 h-6 text-[#D6A75F]" />
                    <span className="text-sm font-semibold text-white">Dodaj filmy lub zdjęcia</span>
                    <span className="text-[11px] text-[#7B8696]">
                      Możesz zaznaczyć kilka plików naraz z galerii lub dysku
                    </span>
                  </button>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2 max-h-[30dvh] sm:max-h-56 overflow-y-auto studio-scroll custom-scrollbar pr-0.5">
                    {visualClips.map((clip) => {
                      const active = selectedIds.includes(clip.id);
                      return (
                        <button
                          key={clip.id}
                          type="button"
                          onClick={() => toggleClip(clip.id)}
                          className={`relative h-20 rounded-xl overflow-hidden text-left border transition-colors cursor-pointer ${
                            active
                              ? 'border-[#D6A75F] ring-1 ring-[#D6A75F]/50'
                              : 'border-white/[0.06] opacity-65 hover:opacity-100'
                          }`}
                        >
                          {clip.thumbnailUrl ? (
                            <img
                              src={clip.thumbnailUrl}
                              alt={clip.name}
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <div className="w-full h-full bg-[#1b2025] flex items-center justify-center">
                              {clip.type === 'image' ? (
                                <ImageIcon className="w-5 h-5 text-[#7B8696]" />
                              ) : (
                                <Film className="w-5 h-5 text-[#7B8696]" />
                              )}
                            </div>
                          )}
                          <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/25 to-transparent" />
                          {clip.isFavorite && (
                            <Star className="w-3.5 h-3.5 text-amber-300 fill-amber-300 absolute top-1.5 left-1.5" />
                          )}
                          <div
                            className={`absolute top-1.5 right-1.5 w-5 h-5 rounded-md flex items-center justify-center ${
                              active ? 'bg-[#D6A75F] text-[#1C160D]' : 'bg-black/60 text-transparent border border-white/25'
                            }`}
                          >
                            <Check className="w-3 h-3 stroke-[3]" />
                          </div>
                          <div className="absolute inset-x-1.5 bottom-1">
                            <p className="text-[10px] font-medium text-white truncate">{clip.name}</p>
                            <p className="text-[10px] font-mono tabular-nums text-[#F4CC86]">
                              {formatTimeSimple(clip.duration)}
                            </p>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Music / Audio Context Notice */}
              {musicTrack && (
                <div className="rounded-xl bg-[#D6A75F]/10 border border-[#D6A75F]/25 px-3 py-2 flex items-center justify-between gap-2 text-[11px] text-[#F4CC86]">
                  <div className="flex items-center gap-2 min-w-0">
                    <Music className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">
                      Muzyka na osi: <strong className="text-white">{musicTrack.name}</strong>
                      {musicTrack.bpm ? ` (${musicTrack.bpm} BPM)` : ''}
                    </span>
                  </div>
                  <span className="text-[10px] text-[#A9B3C1] shrink-0">AI zsynchronizuje cięcia</span>
                </div>
              )}

              {/* 1-Tap Director Recipes + Creative Prompt */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-white flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-[#D6A75F]" />
                    <span>Gotowy kierunek montażu (1 kliknięcie)</span>
                  </span>
                  {activeRecipeId && (
                    <button
                      type="button"
                      onClick={() => setActiveRecipeId(null)}
                      className="text-[11px] text-[#7B8696] hover:text-white cursor-pointer"
                    >
                      Wyczyść preset
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                  {DIRECTOR_RECIPES.map((recipe) => {
                    const active = activeRecipeId === recipe.id;
                    return (
                      <button
                        key={recipe.id}
                        type="button"
                        onClick={() => applyDirectorRecipe(recipe)}
                        className={`p-2.5 rounded-xl border text-left transition-colors cursor-pointer space-y-0.5 ${
                          active
                            ? 'bg-[#D6A75F]/15 border-[#D6A75F] text-white'
                            : 'bg-[#0a0c0e] border-white/[0.06] hover:border-white/20 text-[#F5F7FA]'
                        }`}
                      >
                        <p className="text-[11px] font-semibold truncate">{recipe.title}</p>
                        <p className="text-[10px] text-[#8E99AA] truncate">{recipe.meta}</p>
                      </button>
                    );
                  })}
                </div>

                <label htmlFor="sm-prompt" className="font-semibold text-white block pt-0.5">
                  Własny opis lub polecenie dla AI (opcjonalnie)
                </label>
                <textarea
                  id="sm-prompt"
                  rows={2}
                  value={prompt}
                  onChange={(e) => {
                    setPrompt(e.target.value);
                    setActiveRecipeId(null);
                  }}
                  placeholder="np. Dynamiczny montaż ok. 30 s, żywe kolory, slow-mo w 2 ujęciu, napisy i przejścia"
                  className="w-full rounded-xl bg-[#0a0c0e] border border-white/[0.06] px-3 py-2 text-xs text-white placeholder:text-[#7B8696] focus:border-[#D6A75F] focus:outline-none resize-none"
                />
              </div>

              {/* Pacing & Format */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <span className="font-semibold text-white block">Tempo montażu</span>
                  <div className="grid grid-cols-2 gap-1.5">
                    {PACING_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setPacing(opt.id)}
                        className={`min-h-[44px] sm:min-h-[36px] rounded-lg font-medium transition-colors cursor-pointer ${
                          pacing === opt.id
                            ? 'bg-[#D6A75F] text-[#1C160D] font-bold'
                            : 'bg-[#0a0c0e] text-[#A9B3C1] hover:text-white border border-white/[0.06]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <label htmlFor="sm-aspect" className="text-[#A9B3C1] font-medium block">
                        Format
                      </label>
                      <select
                        id="sm-aspect"
                        value={targetAspect}
                        onChange={(e) => setTargetAspect(e.target.value as AspectRatioMode)}
                        className="w-full h-10 sm:h-9 px-2.5 rounded-lg bg-[#0a0c0e] border border-white/[0.06] text-white focus:border-[#D6A75F] focus:outline-none"
                      >
                        <option value="16:9">16:9 Poziomo</option>
                        <option value="9:16">9:16 Pionowo</option>
                        <option value="1:1">1:1 Kwadrat</option>
                        <option value="4:3">4:3 Klasyczny</option>
                      </select>
                    </div>
                    <div className="space-y-1">
                      <span className="text-[#A9B3C1] font-medium block">Czas trwania filmu</span>
                      <div className="grid grid-cols-2 gap-1 p-0.5 rounded-lg bg-[#0a0c0e] border border-white/[0.06]">
                        <button
                          type="button"
                          aria-pressed={targetDuration === 0}
                          onClick={() => setTargetDuration(0)}
                          className={`h-9 sm:h-8 rounded-md text-[11px] font-semibold cursor-pointer transition-colors ${
                            targetDuration === 0
                              ? 'bg-[#D6A75F] text-[#1C160D]'
                              : 'text-[#A9B3C1] hover:text-white'
                          }`}
                        >
                          Auto
                        </button>
                        <button
                          type="button"
                          aria-pressed={targetDuration > 0}
                          onClick={() => setTargetDuration((prev) => (prev > 0 ? prev : 30))}
                          className={`h-9 sm:h-8 rounded-md text-[11px] font-semibold cursor-pointer transition-colors ${
                            targetDuration > 0
                              ? 'bg-[#D6A75F] text-[#1C160D]'
                              : 'text-[#A9B3C1] hover:text-white'
                          }`}
                        >
                          Własna
                        </button>
                      </div>
                    </div>
                  </div>

                  {targetDuration === 0 ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#0a0c0e] border border-white/[0.06] px-2.5 py-1.5">
                      <span className="text-[11px] text-[#A9B3C1]">
                        Auto (dopasuje do ujęć)
                      </span>
                      <div className="flex flex-wrap gap-1">
                        {[
                          { val: 0, label: 'Auto' },
                          { val: 15, label: '15s' },
                          { val: 30, label: '30s' },
                          { val: 60, label: '60s' },
                          { val: 120, label: '2m' }
                        ].map((preset) => (
                          <button
                            key={preset.val}
                            type="button"
                            onClick={() => setTargetDuration(preset.val)}
                            className={`px-2 h-6 rounded text-[10px] font-mono tabular-nums cursor-pointer transition-colors ${
                              targetDuration === preset.val
                                ? 'bg-[#D6A75F]/20 text-[#F4CC86] border border-[#D6A75F]/45'
                                : 'bg-[#1b2025] text-[#A9B3C1] border border-white/[0.06] hover:text-white'
                            }`}
                          >
                            {preset.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="relative w-24">
                        <input
                          id="sm-dur"
                          type="number"
                          min={5}
                          step={5}
                          inputMode="numeric"
                          aria-label="Czas trwania w sekundach"
                          value={targetDuration}
                          onChange={(e) => {
                            const v = parseInt(e.target.value, 10);
                            setTargetDuration(Number.isFinite(v) && v > 0 ? v : 5);
                          }}
                          className="w-full h-9 pl-2.5 pr-6 rounded-lg bg-[#0a0c0e] border border-white/[0.06] font-mono tabular-nums text-white focus:border-[#D6A75F] focus:outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                        />
                        <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[11px] font-mono text-[#7B8696]">
                          s
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {[
                          { val: 0, label: 'Auto' },
                          { val: 15, label: '15s' },
                          { val: 30, label: '30s' },
                          { val: 60, label: '60s' },
                          { val: 120, label: '2m' }
                        ].map((preset) => (
                          <button
                            key={preset.val}
                            type="button"
                            onClick={() => setTargetDuration(preset.val)}
                            className={`px-2 h-7 rounded text-[10px] font-mono tabular-nums cursor-pointer transition-colors ${
                              targetDuration === preset.val
                                ? 'bg-[#D6A75F]/20 text-[#F4CC86] border border-[#D6A75F]/45'
                                : 'bg-[#0a0c0e] text-[#A9B3C1] border border-white/[0.06] hover:text-white'
                            }`}
                          >
                            {preset.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Optional Title/Outro Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label htmlFor="sm-intro" className="text-[#A9B3C1] font-medium block">
                    Karta na początek (opcjonalnie)
                  </label>
                  <input
                    id="sm-intro"
                    type="text"
                    value={introText}
                    onChange={(e) => setIntroText(e.target.value)}
                    placeholder="np. Podsumowanie roku"
                    className="w-full h-10 sm:h-9 px-3 rounded-lg bg-[#0a0c0e] border border-white/[0.06] text-white placeholder:text-[#7B8696] focus:border-[#D6A75F] focus:outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="sm-outro" className="text-[#A9B3C1] font-medium block">
                    Karta na koniec (opcjonalnie)
                  </label>
                  <input
                    id="sm-outro"
                    type="text"
                    value={outroText}
                    onChange={(e) => setOutroText(e.target.value)}
                    placeholder="np. Dziękujemy za oglądanie"
                    className="w-full h-10 sm:h-9 px-3 rounded-lg bg-[#0a0c0e] border border-white/[0.06] text-white placeholder:text-[#7B8696] focus:border-[#D6A75F] focus:outline-none"
                  />
                </div>
              </div>

              {/* Core Toggles + Collapsible Advanced AI Options */}
              <div className="pt-2 border-t border-white/[0.06] space-y-2.5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <label className="flex items-center gap-2.5 px-3 py-2.5 rounded-lg bg-[#0a0c0e] border border-white/[0.06] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={includeTransitions}
                      onChange={(e) => setIncludeTransitions(e.target.checked)}
                      className="accent-[#D6A75F] w-4 h-4 rounded"
                    />
                    <span className="text-[#F5F7FA]">Dobierz przejścia wideo</span>
                  </label>

                  <label className="flex items-center gap-2.5 px-3 py-2.5 rounded-lg bg-[#0a0c0e] border border-white/[0.06] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={includeColor}
                      onChange={(e) => setIncludeColor(e.target.checked)}
                      className="accent-[#D6A75F] w-4 h-4 rounded"
                    />
                    <span className="text-[#F5F7FA]">Kolorystyka i kadrowanie</span>
                  </label>

                  <label className="flex items-center gap-2.5 px-3 py-2.5 rounded-lg bg-[#0a0c0e] border border-white/[0.06] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={generateSubtitles}
                      onChange={(e) => setGenerateSubtitles(e.target.checked)}
                      className="accent-[#D6A75F] w-4 h-4 rounded"
                    />
                    <span className="text-[#F5F7FA]">Napisy AI z mowy (PL)</span>
                  </label>

                  <label className="flex items-center gap-2.5 px-3 py-2.5 rounded-lg bg-[#0a0c0e] border border-white/[0.06] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={muteOriginalAudio}
                      onChange={(e) => setMuteOriginalAudio(e.target.checked)}
                      className="accent-[#D6A75F] w-4 h-4 rounded"
                    />
                    <span className="text-[#F5F7FA]">Wycisz dźwięk z klipów pod muzykę</span>
                  </label>
                </div>

                {generateSubtitles && (
                  <div className="space-y-1.5 pt-1">
                    <span className="text-[#A9B3C1] text-[11px] font-semibold block">Styl napisów AI:</span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {SUBTITLE_STYLE_OPTIONS.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setSubtitleStyle(opt.id)}
                          className={`h-9 sm:h-8 px-2.5 rounded-lg text-[11px] font-semibold cursor-pointer transition-colors flex items-center gap-1.5 ${
                            subtitleStyle === opt.id
                              ? 'bg-[#D6A75F] text-[#1C160D]'
                              : 'bg-[#0a0c0e] text-[#A9B3C1] border border-white/[0.06] hover:text-white hover:border-white/20'
                          }`}
                        >
                          {opt.badge && <span>{opt.badge}</span>}
                          <span>{opt.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <button
                  type="button"
                  aria-expanded={showAdvancedOptions}
                  onClick={() => setShowAdvancedOptions((v) => !v)}
                  className="w-full min-h-[40px] px-3 rounded-lg bg-[#0a0c0e] hover:bg-[#171b20] border border-white/[0.06] flex items-center justify-between text-[11px] font-semibold text-[#A9B3C1] hover:text-white cursor-pointer transition-colors"
                >
                  <span className="flex items-center gap-1.5">
                    <SlidersHorizontal className="w-3.5 h-3.5 text-[#D6A75F]" />
                    <span>Opcje zaawansowane AI (Beat-Sync, SFX, cisza, ulubione)</span>
                  </span>
                  {showAdvancedOptions ? (
                    <ChevronUp className="w-4 h-4 shrink-0" />
                  ) : (
                    <ChevronDown className="w-4 h-4 shrink-0" />
                  )}
                </button>

                {showAdvancedOptions && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                    <label
                      title={
                        !musicTrack
                          ? 'Najpierw dodaj utwór muzyczny na oś Audio (A1), aby odblokować Beat-Sync.'
                          : 'Synchronizuj rytm cięć z muzyką.'
                      }
                      className={`flex items-center gap-2.5 px-3 py-2.5 rounded-lg bg-[#0a0c0e] border border-white/[0.06] ${
                        !musicTrack ? 'opacity-70 cursor-not-allowed' : 'cursor-pointer'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={beatSync}
                        disabled={!musicTrack}
                        onChange={(e) => setBeatSync(e.target.checked)}
                        className="accent-[#D6A75F] w-4 h-4 rounded disabled:opacity-40"
                      />
                      <div className="flex-1 min-w-0 flex items-center justify-between gap-1.5">
                        <div className="min-w-0">
                          <span className={musicTrack ? 'text-[#F5F7FA] block' : 'text-[#8E99AA] block'}>
                            Rytm muzyki (Beat-Sync)
                          </span>
                          {!musicTrack && (
                            <span className="text-[10px] text-[#7B8696] block truncate">
                              Wymaga utworu na osi Audio (A1)
                            </span>
                          )}
                        </div>
                        {!musicTrack ? (
                          <Info className="w-3.5 h-3.5 text-[#7B8696] shrink-0" aria-hidden="true" />
                        ) : (
                          beatSync && (
                            <div
                              className="flex items-center gap-1 shrink-0"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <input
                                type="number"
                                min={50}
                                max={220}
                                value={customBpm}
                                onChange={(e) =>
                                  setCustomBpm(Math.max(50, Math.min(220, parseInt(e.target.value) || 120)))
                                }
                                className="w-12 h-6 px-1 text-center bg-[#1b2025] border border-white/[0.06] rounded text-[11px] font-mono tabular-nums text-[#D6A75F]"
                              />
                              <span className="text-[10px] text-[#A9B3C1]">BPM</span>
                            </div>
                          )
                        )}
                      </div>
                    </label>

                    <label className="flex items-center gap-2.5 px-3 py-2.5 rounded-lg bg-[#0a0c0e] border border-white/[0.06] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={boostFavorites}
                        onChange={(e) => setBoostFavorites(e.target.checked)}
                        className="accent-[#D6A75F] w-4 h-4 rounded"
                      />
                      <span className="text-[#F5F7FA]">Wyróżnij ulubione ujęcia (★)</span>
                    </label>

                    <label className="flex items-center gap-2.5 px-3 py-2.5 rounded-lg bg-[#0a0c0e] border border-white/[0.06] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={trimSilence}
                        onChange={(e) => setTrimSilence(e.target.checked)}
                        className="accent-[#D6A75F] w-4 h-4 rounded"
                      />
                      <span className="text-[#F5F7FA]">Pomijaj ciszę / pauzy (offline RMS)</span>
                    </label>

                    <label className="flex items-center gap-2.5 px-3 py-2.5 rounded-lg bg-[#0a0c0e] border border-white/[0.06] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={includeSfxAccents}
                        onChange={(e) => setIncludeSfxAccents(e.target.checked)}
                        className="accent-[#D6A75F] w-4 h-4 rounded"
                      />
                      <div className="min-w-0">
                        <span className="text-[#F5F7FA] block">Przejścia i akcenty SFX</span>
                        <span className="text-[10px] text-[#7B8696] block truncate">
                          Tylko Hook, kulminacja i finał
                        </span>
                      </div>
                    </label>

                    <label className="flex items-center gap-2.5 px-3 py-2.5 rounded-lg bg-[#0a0c0e] border border-white/[0.06] cursor-pointer sm:col-span-2">
                      <input
                        type="checkbox"
                        checked={includeCards}
                        onChange={(e) => setIncludeCards(e.target.checked)}
                        className="accent-[#D6A75F] w-4 h-4 rounded"
                      />
                      <span className="text-[#F5F7FA]">Karty tytułowe (Intro / Outro) i napisy śródtytułowe</span>
                    </label>
                  </div>
                )}
              </div>
            </>
          ) : (
            plan && (
              <StoryboardPreview
                plan={plan}
                allClips={visualClips}
                targetDurationSec={targetDuration}
                isBusy={isBusy}
                fallbackNotice={fallbackNotice}
                validationWarnings={validationWarnings}
                applyToggles={applyToggles}
                feedback={feedback}
                onFeedbackChange={setFeedback}
                onRefineWithFeedback={() => void handleGenerate(true)}
                onToggleApplyOption={(key) =>
                  setApplyToggles((prev) => ({ ...prev, [key]: !prev[key] }))
                }
                onChangeTargetDuration={(sec) => {
                  setTargetDuration(sec);
                  void handleGenerate(false, {
                    mode: engineMode,
                    seed,
                    targetDurationSec: sec
                  });
                }}
                onRegenerateVariant={() => {
                  const nextSeed = seed + 1;
                  setSeed(nextSeed);
                  void handleGenerate(false, {
                    mode: engineMode,
                    seed: nextSeed,
                    targetDurationSec: targetDuration
                  });
                }}
                onMoveClip={(index, delta) => {
                  setPlan((prev) => (prev ? moveStoryboardClip(prev, index, delta) : prev));
                }}
                onShiftMoment={(index) => {
                  setPlan((prev) => {
                    if (!prev) return prev;
                    const item = prev.clips[index];
                    const clip = item ? clipMap.get(item.clipId) : undefined;
                    if (!clip) return prev;
                    return shiftStoryboardClipMoment(prev, index, clip, {
                      visualInsight: lastVisualAnalysisRef.current[clip.id],
                      trimSilence
                    });
                  });
                }}
                onCycleTransition={(index) => {
                  setPlan((prev) => (prev ? cycleStoryboardTransition(prev, index) : prev));
                }}
                onChangeClipSpeed={(index, nextSpeed) => {
                  setPlan((prev) => {
                    if (!prev) return prev;
                    const item = prev.clips[index];
                    const clip = item ? clipMap.get(item.clipId) : undefined;
                    return updateStoryboardClipSpeed(prev, index, nextSpeed, clip?.type);
                  });
                }}
                onReplaceClip={(index, nextClipId) => {
                  const nextClip = clipMap.get(nextClipId);
                  if (!nextClip) return;
                  setPlan((prev) => (prev ? replaceStoryboardClip(prev, index, nextClip) : prev));
                }}
                onToggleSkipClip={(index) => {
                  setPlan((prev) => (prev ? toggleSkipStoryboardClip(prev, index) : prev));
                }}
                onSelectColorPreset={(preset) => {
                  setPlan((prev) => (prev ? { ...prev, colorPreset: preset } : prev));
                }}
                onSelectSubtitleStyle={(style) => {
                  setSubtitleStyle(style);
                  setPlan((prev) => (prev ? { ...prev, subtitleStyle: style } : prev));
                }}
                onBack={() => setStep('setup')}
                onApplyToTimeline={() => void handleApply()}
              />
            )
          )}
        </div>

        {/* Sticky Footer */}
        <div className="px-3 sm:px-5 py-3 border-t border-white/[0.06] bg-[#121518] flex items-center justify-between gap-2 sm:gap-3 pb-safe shrink-0">
          {isBusy ? (
            <div className="flex items-center justify-between gap-3 w-full min-w-0">
              <div className="flex items-center gap-2.5 text-xs text-[#F4CC86] min-w-0">
                <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                <span className="truncate">{busyLabel || 'Przetwarzanie…'}</span>
              </div>
              <button
                type="button"
                onClick={handleCancelBusy}
                className="min-h-[44px] sm:h-9 sm:min-h-[36px] px-3 rounded-lg bg-[#1b2025] hover:bg-rose-500/20 border border-white/[0.06] text-xs font-medium text-[#F5F7FA] hover:text-rose-200 shrink-0 cursor-pointer transition-colors"
              >
                Anuluj
              </button>
            </div>
          ) : step === 'preview' ? null : (
            <>
              <button
                type="button"
                onClick={onClose}
                className="min-h-[44px] sm:h-10 sm:min-h-[40px] px-4 rounded-xl bg-[#1b2025] hover:bg-[#232930] border border-white/[0.06] text-xs font-medium text-[#F5F7FA] cursor-pointer"
              >
                Anuluj
              </button>
              <button
                type="button"
                disabled={chosenClips.length === 0}
                onClick={() => void handleGenerate(false)}
                className="min-h-[44px] sm:h-10 sm:min-h-[40px] px-3.5 sm:px-5 rounded-xl bg-[#D6A75F] hover:bg-[#F4CC86] disabled:opacity-40 text-[#1C160D] text-xs font-bold flex items-center gap-1.5 cursor-pointer"
              >
                <Wand2 className="w-4 h-4" />
                <span>Ułóż montaż AI</span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
