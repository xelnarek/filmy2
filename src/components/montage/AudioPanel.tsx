import React, { useEffect, useRef, useState } from 'react';
import {
  Headphones,
  Loader2,
  Mic,
  Music,
  Play,
  Plus,
  Scissors,
  Sparkles,
  Square,
  Trash2,
  Unlink,
  Upload,
  Volume2,
  VolumeX,
  Wand2,
  Zap
} from 'lucide-react';
import type { AudioTrackItem, MediaClip, ProjectSettings, ProjectState, TimelineItem } from '../../types/project';
import {
  alignTimelineToBpm,
  cutSilenceFromVideoItem,
  formatTimeSimple
} from '../../core/timelineEngine';
import {
  analyzeClipSilencesFromUrl,
  analyzeMusicBpmFromUrl
} from '../../core/audioAnalyzer';
import {
  SFX_LIBRARY,
  createSfxAudioTrackItem,
  getOrCreateSfxWavUrl,
  type SfxCategory,
  type SfxPreset
} from '../../core/sfxLibrary';
import {
  POLISH_SAMPLE_VOICEOVER_PROMPTS,
  POLISH_TTS_STYLES,
  POLISH_TTS_VOICES,
  createVoiceoverTrackItem,
  generatePolishVoiceover,
  type TtsStylePreset,
  type TtsVoiceProfile
} from '../../core/ttsEngine';
import { probeAudioDuration } from '../../core/mediaProber';
import { isAudioCapableVideoClip } from '../../core/audioPanelUtils';
import { studioStorage, urlRegistry } from '../../core/storage';
import { useStudioToast } from '../common/ToastContext';

interface AudioPanelProps {
  project: ProjectState;
  selectedItem: TimelineItem | null;
  selectedClip: MediaClip | null;
  audioTracks: AudioTrackItem[];
  audioDucking: boolean;
  duckingIntensity: number;
  currentTime: number;
  onAddAudioTrack: (track: AudioTrackItem) => void;
  onUpdateAudioTrack: (id: string, updates: Partial<AudioTrackItem>) => void;
  onRemoveAudioTrack: (id: string) => void;
  onReplaceTimelineItems: (items: TimelineItem[]) => void;
  onUpdateSettings: (updates: Partial<ProjectSettings>) => void;
  onDetachAudioFromSelected?: () => void;
}

type AudioSubTab = 'voice' | 'rhythm' | 'tracks';

export function AudioPanel({
  project,
  selectedItem,
  selectedClip,
  audioTracks,
  audioDucking,
  duckingIntensity,
  currentTime,
  onAddAudioTrack,
  onUpdateAudioTrack,
  onRemoveAudioTrack,
  onReplaceTimelineItems,
  onUpdateSettings,
  onDetachAudioFromSelected
}: AudioPanelProps) {
  const toast = useStudioToast();
  const audioInputRef = useRef<HTMLInputElement>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordingStreamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);

  const [subTab, setSubTab] = useState<AudioSubTab>('voice');
  const [isRecording, setIsRecording] = useState(false);
  const [isStartingRecording, setIsStartingRecording] = useState(false);
  const isMountedRef = useRef(true);
  const [recordingSec, setRecordingSec] = useState(0);

  // Gemini Polish AI TTS Voiceover state
  const [ttsText, setTtsText] = useState('');
  const [ttsVoice, setTtsVoice] = useState<TtsVoiceProfile['id']>('Kore');
  const [ttsStyle, setTtsStyle] = useState<TtsStylePreset['id']>('natural');
  const [isGeneratingTts, setIsGeneratingTts] = useState(false);
  const [ttsPreviewUrl, setTtsPreviewUrl] = useState<string | null>(null);

  // Rhythm & Silence state
  const [bpm, setBpm] = useState<number>(120);
  const [beatsPerCut, setBeatsPerCut] = useState<number>(4);
  const [isAnalyzingBpm, setIsAnalyzingBpm] = useState(false);
  const [isCuttingSilence, setIsCuttingSilence] = useState(false);

  // SFX state
  const [sfxFilter, setSfxFilter] = useState<'all' | SfxCategory>('all');
  const [auditioningSfxId, setAuditioningSfxId] = useState<string | null>(null);
  const sfxPreviewAudioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    return () => {
      if (sfxPreviewAudioRef.current) {
        sfxPreviewAudioRef.current.pause();
        sfxPreviewAudioRef.current = null;
      }
    };
  }, []);

  // A panel switch or route change must never leave the microphone running.
  // Let MediaRecorder emit its final data before its onstop handler releases tracks.
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      const recorder = mediaRecorderRef.current;
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          recordingStreamRef.current?.getTracks().forEach((track) => track.stop());
          recordingStreamRef.current = null;
        }
      } else {
        recordingStreamRef.current?.getTracks().forEach((track) => track.stop());
        recordingStreamRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    return () => {
      if (ttsPreviewUrl) {
        URL.revokeObjectURL(ttsPreviewUrl);
      }
    };
  }, [ttsPreviewUrl]);

  const handleAuditionSfx = (preset: SfxPreset) => {
    if (auditioningSfxId === preset.id && sfxPreviewAudioRef.current) {
      sfxPreviewAudioRef.current.pause();
      setAuditioningSfxId(null);
      return;
    }
    if (sfxPreviewAudioRef.current) {
      sfxPreviewAudioRef.current.pause();
    }
    const url = getOrCreateSfxWavUrl(preset.id);
    const audio = new Audio(url);
    audio.volume = 0.85;
    audio.onended = () => setAuditioningSfxId(null);
    sfxPreviewAudioRef.current = audio;
    setAuditioningSfxId(preset.id);
    void audio.play().catch(() => setAuditioningSfxId(null));
  };

  const handleAddSfxToTimeline = (preset: SfxPreset) => {
    const track = createSfxAudioTrackItem(preset, currentTime);
    onAddAudioTrack(track);
    toast.showSuccess(`Dodano efekt SFX „${preset.name}” na osi czasu.`);
  };

  const filteredSfx =
    sfxFilter === 'all' ? SFX_LIBRARY : SFX_LIBRARY.filter((item) => item.category === sfxFilter);

  const musicTrack = audioTracks.find((t) => t.trackType === 'music' && t.objectUrl) || null;
  const hasSelectedVideoAudio = isAudioCapableVideoClip(selectedClip);
  const canCutSilence = Boolean(selectedItem && hasSelectedVideoAudio);
  const canDetachAudio = Boolean(onDetachAudioFromSelected && selectedItem && hasSelectedVideoAudio);

  const handleGenerateTts = async () => {
    const clean = ttsText.trim();
    if (!clean) {
      toast.showInfo('Wpisz treść dla polskiego lektora AI.');
      return;
    }
    setIsGeneratingTts(true);
    try {
      const result = await generatePolishVoiceover({
        text: clean,
        voiceId: ttsVoice,
        styleId: ttsStyle
      });
      const track = createVoiceoverTrackItem(
        result.blob,
        result.durationSec,
        `Lektor ${result.voiceName}`
      );
      track.timelineStart = Number(Math.max(0, currentTime).toFixed(2));
      const file = new File([result.blob], `${track.id}.wav`, {
        type: result.blob.type || 'audio/wav'
      });
      track.file = file;
      await studioStorage.saveMediaBlob(track.id, file);
      if (ttsPreviewUrl) URL.revokeObjectURL(ttsPreviewUrl);
      setTtsPreviewUrl(URL.createObjectURL(result.blob));
      onAddAudioTrack(track);
      toast.showSuccess(
        `Dodano lektora „${result.voiceName}” (${result.durationSec.toFixed(1)} s) na ścieżkę A2.`
      );
    } catch (err) {
      toast.showError(
        err instanceof Error ? err.message : 'Nie udało się wygenerować nagrania lektora AI.'
      );
    } finally {
      setIsGeneratingTts(false);
    }
  };

  const handleDetectBpm = async () => {
    if (!musicTrack?.objectUrl) {
      toast.showInfo('Dodaj najpierw podkład muzyczny, aby wykryć jego tempo.');
      return;
    }
    setIsAnalyzingBpm(true);
    try {
      const detected = await analyzeMusicBpmFromUrl(musicTrack.objectUrl);
      if (!detected) {
        toast.showInfo('Nie wykryto wyraźnego rytmu — ustaw BPM ręcznie.');
      } else {
        setBpm(detected);
        toast.showSuccess(`Wykryto tempo: ${detected} BPM.`);
      }
    } catch {
      toast.showError('Nie udało się przeanalizować pliku muzycznego.');
    } finally {
      setIsAnalyzingBpm(false);
    }
  };

  const handleAlignToBpm = () => {
    if (project.timelineItems.length === 0) {
      toast.showInfo('Dodaj najpierw ujęcia na oś czasu.');
      return;
    }
    const mediaMap = new Map(project.mediaLibrary.map((c) => [c.id, c]));
    const aligned = alignTimelineToBpm(project.timelineItems, mediaMap, bpm, beatsPerCut);
    onReplaceTimelineItems(aligned);
    toast.showSuccess(`Dopasowano ujęcia (${aligned.length}) do siatki ${bpm} BPM (co ${beatsPerCut} uderz.).`);
  };

  const handleCutSilences = async () => {
    if (!selectedItem || !selectedClip || selectedClip.type !== 'video' || !selectedClip.objectUrl) {
      toast.showInfo('Zaznacz klip wideo z dźwiękiem, aby wyciąć pauzy.');
      return;
    }
    setIsCuttingSilence(true);
    try {
      const silences = await analyzeClipSilencesFromUrl(
        selectedClip.objectUrl,
        selectedItem.sourceStart,
        selectedItem.sourceEnd
      );
      if (silences.length === 0) {
        toast.showInfo('Nie wykryto dłuższych pauz ciszy w zaznaczonym klipie.');
        return;
      }
      const next = cutSilenceFromVideoItem(project.timelineItems, selectedItem.id, silences);
      if (next.length === project.timelineItems.length && next === project.timelineItems) {
        toast.showInfo('Wykryte pauzy są zbyt krótkie do bezpiecznego cięcia.');
        return;
      }
      onReplaceTimelineItems(next);
      toast.showSuccess(`Wycięto ${silences.length} pauz ciszy (cofniesz przez Ctrl+Z).`);
    } catch {
      toast.showError('Nie udało się przeanalizować ścieżki audio tego ujęcia.');
    } finally {
      setIsCuttingSilence(false);
    }
  };

  useEffect(() => {
    if (!isRecording) {
      setRecordingSec(0);
      return;
    }
    const timer = window.setInterval(() => {
      setRecordingSec((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isRecording]);

  const handleUploadAudio = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    let objectUrl: string | null = null;
    try {
      const id = `au_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
      objectUrl = urlRegistry.create(file);
      const duration = await probeAudioDuration(objectUrl);
      if (!Number.isFinite(duration) || duration <= 0) {
        throw new Error('Nie można odczytać czasu trwania pliku audio.');
      }
      await studioStorage.saveMediaBlob(id, file);
      onAddAudioTrack({
        id,
        name: file.name,
        trackType: 'music',
        objectUrl,
        file,
        duration,
        sourceDuration: duration,
        timelineStart: 0,
        volume: 0.75,
        fadeIn: Math.min(1.0, duration / 2),
        fadeOut: Math.min(1.5, duration / 2),
        muted: false
      });
      objectUrl = null;
      toast.showSuccess(`Dodano podkład „${file.name}”.`);
    } catch (error) {
      if (objectUrl) urlRegistry.release(objectUrl);
      toast.showError(
        error instanceof Error ? error.message : 'Nie udało się wczytać pliku audio.'
      );
    } finally {
      e.target.value = '';
    }
  };

  const handleToggleRecording = async () => {
    if (isRecording) {
      const recorder = mediaRecorderRef.current;
      if (recorder && recorder.state !== 'inactive') recorder.stop();
      setIsRecording(false);
      return;
    }
    if (isStartingRecording) return;

    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      toast.showError('Ta przeglądarka nie obsługuje nagrywania mikrofonu.');
      return;
    }

    setIsStartingRecording(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!isMountedRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      recordingStreamRef.current = stream;
      const recorder = new MediaRecorder(stream);
      chunksRef.current = [];
      const startTime = Number(currentTime.toFixed(2));

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((track) => track.stop());
        if (recordingStreamRef.current === stream) recordingStreamRef.current = null;
        if (mediaRecorderRef.current === recorder) mediaRecorderRef.current = null;

        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        chunksRef.current = [];
        if (blob.size === 0) {
          if (isMountedRef.current) toast.showInfo('Nagranie jest puste — nie dodano ścieżki.');
          return;
        }

        const ext = blob.type.includes('mp4') ? 'm4a' : 'webm';
        const name = `Lektor ${new Date().toLocaleTimeString('pl-PL', {
          hour: '2-digit',
          minute: '2-digit'
        })}.${ext}`;
        const file = new File([blob], name, { type: blob.type });
        const id = `vo_${Date.now()}`;
        const objectUrl = urlRegistry.create(file);
        try {
          const detectedDuration = await probeAudioDuration(objectUrl);
          if (!Number.isFinite(detectedDuration) || detectedDuration <= 0) {
            throw new Error('Nie można odczytać czasu trwania nagrania.');
          }
          await studioStorage.saveMediaBlob(id, file);
          const duration = detectedDuration;
          onAddAudioTrack({
            id,
            name,
            trackType: 'voiceover',
            objectUrl,
            file,
            duration,
            sourceDuration: duration,
            timelineStart: startTime,
            volume: 1.0,
            fadeIn: Math.min(0.15, duration / 2),
            fadeOut: Math.min(0.25, duration / 2),
            muted: false
          });
          if (isMountedRef.current) toast.showSuccess('Dodano nagranie lektora na oś czasu.');
        } catch (error) {
          urlRegistry.release(objectUrl);
          if (isMountedRef.current) {
            toast.showError(
              error instanceof Error ? error.message : 'Nie udało się zapisać nagrania z mikrofonu.'
            );
          }
        }
      };

      mediaRecorderRef.current = recorder;
      recorder.start();
      setIsRecording(true);
    } catch {
      recordingStreamRef.current?.getTracks().forEach((track) => track.stop());
      recordingStreamRef.current = null;
      if (isMountedRef.current) {
        toast.showError('Brak dostępu do mikrofonu lub nie udało się uruchomić nagrywania.');
      }
    } finally {
      if (isMountedRef.current) setIsStartingRecording(false);
    }
  };

  return (
    <div className="space-y-3.5">
      <input
        ref={audioInputRef}
        type="file"
        accept="audio/*,.mp3,.wav,.m4a,.ogg,.aac,.flac"
        onChange={handleUploadAudio}
        className="hidden"
      />

      {/* Segmented Sub-Tab Switcher */}
      <div
        role="tablist"
        aria-label="Sekcje audio"
        className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[#0a0c0e] border border-white/[0.06]"
      >
        {(
          [
            { id: 'voice', label: 'Lektor AI' },
            { id: 'rhythm', label: 'Muzyka BPM' },
            { id: 'tracks', label: 'SFX + tory' }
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

      {/* SUB-TAB 1: AI Polish Voiceover (TTS), Microphone & Detach Audio */}
      {subTab === 'voice' && (
        <div className="space-y-3.5">
          <section className="rounded-xl bg-[#0a0c0e] border border-white/[0.06] p-3 space-y-2.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-semibold text-white flex items-center gap-1.5">
                <Wand2 className="w-3.5 h-3.5 text-[#D6A75F]" />
                <span>Lektor AI (Polski głos)</span>
              </h3>
              <span className="text-[10px] font-mono tabular-nums text-[#F4CC86]">
                Start: {formatTimeSimple(currentTime)}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <select
                value={ttsVoice}
                onChange={(e) => setTtsVoice(e.target.value as TtsVoiceProfile['id'])}
                aria-label="Głos lektora AI"
                className="toolbar-select h-9 px-2 rounded-lg bg-[#121518] border border-white/[0.06] text-[11px] text-white focus:border-[#D6A75F] focus:outline-none"
              >
                {POLISH_TTS_VOICES.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name} — {v.tag}
                  </option>
                ))}
              </select>
              <select
                value={ttsStyle}
                onChange={(e) => setTtsStyle(e.target.value as TtsStylePreset['id'])}
                aria-label="Styl mówienia lektora AI"
                className="toolbar-select h-9 px-2 rounded-lg bg-[#121518] border border-white/[0.06] text-[11px] text-white focus:border-[#D6A75F] focus:outline-none"
              >
                {POLISH_TTS_STYLES.map((s) => (
                  <option key={s.id} value={s.id}>
                    Styl: {s.shortLabel}
                  </option>
                ))}
              </select>
            </div>

            <textarea
              rows={3}
              value={ttsText}
              onChange={(e) => setTtsText(e.target.value)}
              placeholder="Wpisz tekst lektora po polsku, np. Zobacz ten szybki trik montażowy..."
              aria-label="Tekst do przeczytania przez lektora AI"
              className="w-full rounded-lg bg-[#121518] border border-white/[0.06] px-2.5 py-2 text-xs text-white placeholder:text-[#7B8696] focus:border-[#D6A75F] focus:outline-none resize-none"
            />

            <div className="flex flex-wrap gap-1">
              {POLISH_SAMPLE_VOICEOVER_PROMPTS.slice(0, 3).map((sample, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => setTtsText(sample)}
                  className="px-2 py-1 rounded-md bg-[#121518] hover:bg-[#1b2025] border border-white/[0.06] text-[10px] text-[#A9B3C1] hover:text-white cursor-pointer truncate max-w-full transition-colors"
                >
                  {sample.slice(0, 32)}…
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => void handleGenerateTts()}
              disabled={isGeneratingTts || !ttsText.trim()}
              className="w-full min-h-[42px] px-3 rounded-lg bg-[#D6A75F] hover:bg-[#F4CC86] disabled:opacity-45 text-[#1C160D] text-xs font-bold flex items-center justify-center gap-2 cursor-pointer transition-colors"
            >
              {isGeneratingTts ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Sparkles className="w-4 h-4" />
              )}
              <span>{isGeneratingTts ? 'Generuję głos PL…' : 'Generuj głos i dodaj na A2'}</span>
            </button>

            {ttsPreviewUrl && (
              <audio
                controls
                src={ttsPreviewUrl}
                className="w-full h-8 rounded-lg"
                aria-label="Podgląd ostatnio wygenerowanego głosu AI"
              />
            )}
          </section>

          {/* Mic Recording & Detach Video Audio */}
          <section className="space-y-2 pt-2 border-t border-white/[0.06]">
            <button
              type="button"
              onClick={handleToggleRecording}
              disabled={isStartingRecording}
              className={`w-full min-h-[42px] px-3 rounded-lg text-xs font-bold flex items-center justify-center gap-2 cursor-pointer transition-colors ${
                isRecording
                  ? 'bg-rose-500 hover:bg-rose-400 text-white'
                  : 'bg-[#1b2025] hover:bg-[#232930] border border-white/[0.06] text-[#F5F7FA]'
              }`}
            >
              {isRecording ? (
                <>
                  <span className="w-2 h-2 rounded-full bg-white animate-pulse" aria-hidden="true" />
                  <Square className="w-3.5 h-3.5 fill-current" />
                  <span className="font-mono tabular-nums">
                    Zatrzymaj ({formatTimeSimple(recordingSec)})
                  </span>
                </>
              ) : isStartingRecording ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin text-[#D6A75F]" />
                  <span>Otwieram mikrofon…</span>
                </>
              ) : (
                <>
                  <Mic className="w-4 h-4 text-[#D6A75F]" />
                  <span>Nagraj własny głos (mikrofon)</span>
                </>
              )}
            </button>

            {onDetachAudioFromSelected && (
              <button
                type="button"
                onClick={onDetachAudioFromSelected}
                disabled={!canDetachAudio}
                title={
                  canDetachAudio
                    ? 'Wyodrębnia ścieżkę audio z zaznaczonego klipu wideo na oddzielną ścieżkę A2'
                    : 'Zaznacz klip wideo z dźwiękiem na osi V1'
                }
                className="w-full min-h-[40px] px-3 rounded-lg bg-[#1b2025] hover:bg-[#232930] disabled:opacity-40 border border-white/[0.06] text-xs font-semibold text-[#F5F7FA] flex items-center justify-center gap-2 cursor-pointer transition-colors"
              >
                <Unlink className="w-3.5 h-3.5 text-[#D6A75F]" />
                <span>Odłącz audio z zaznaczonego wideo</span>
              </button>
            )}
          </section>
        </div>
      )}

      {/* SUB-TAB 2: Music Upload, BPM Sync, Silence Cut & Ducking */}
      {subTab === 'rhythm' && (
        <div className="space-y-4">
          <button
            type="button"
            onClick={() => audioInputRef.current?.click()}
            className="w-full min-h-[42px] px-3 rounded-lg bg-[#D6A75F]/15 hover:bg-[#D6A75F]/25 border border-[#D6A75F]/40 text-[#F4CC86] text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer transition-colors"
          >
            <Upload className="w-4 h-4" />
            <span>Dodaj muzykę z urządzenia</span>
          </button>

          {/* Smart Rhythm & Silence Cutting */}
          <section className="space-y-2.5 pt-2 border-t border-white/[0.06]">
            <h3 className="text-xs font-semibold text-[#F5F7FA]">
              Cięcie do rytmu i pauz
            </h3>

            <div className="rounded-xl bg-[#0a0c0e] border border-white/[0.06] p-3 space-y-3 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#A9B3C1] font-medium">Tempo muzyki</span>
                <div className="flex items-center gap-1.5">
                  <input
                    type="number"
                    min={40}
                    max={240}
                    value={bpm}
                    aria-label="Tempo BPM"
                    onChange={(e) => {
                      const val = parseInt(e.target.value, 10);
                      if (Number.isFinite(val)) setBpm(Math.max(40, Math.min(240, val)));
                    }}
                    inputMode="numeric"
                    className="w-20 h-8 px-2.5 rounded-lg bg-[#121518] border border-white/[0.06] font-mono tabular-nums text-white text-center [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none focus:border-[#D6A75F] focus:outline-none"
                  />
                  <span className="font-mono text-[11px] text-[#7B8696]">BPM</span>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-1">
                {[2, 4, 8].map((count) => {
                  const active = beatsPerCut === count;
                  return (
                    <button
                      key={count}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setBeatsPerCut(count)}
                      className={`h-8 rounded-lg text-[11px] font-medium cursor-pointer transition-colors ${
                        active
                          ? 'bg-[#D6A75F]/15 border border-[#D6A75F] text-[#F4CC86] font-semibold'
                          : 'bg-[#121518] border border-white/[0.06] text-[#A9B3C1] hover:text-white'
                      }`}
                    >
                      Co {count} uderz.
                    </button>
                  );
                })}
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={handleDetectBpm}
                  disabled={isAnalyzingBpm || !musicTrack}
                  title={!musicTrack ? 'Najpierw dodaj podkład muzyczny' : 'Wykryj tempo z podkładu muzycznego'}
                  className="min-h-[36px] px-2 rounded-lg bg-[#1b2025] hover:bg-[#232930] disabled:opacity-40 text-[#F5F7FA] text-[11px] font-medium flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                >
                  {isAnalyzingBpm ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[#D6A75F]" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5 text-[#D6A75F]" />
                  )}
                  <span>Wykryj BPM</span>
                </button>
                <button
                  type="button"
                  onClick={handleAlignToBpm}
                  disabled={project.timelineItems.length === 0}
                  className="min-h-[36px] px-2 rounded-lg bg-[#D6A75F]/15 hover:bg-[#D6A75F]/25 border border-[#D6A75F]/40 disabled:opacity-40 text-[#F4CC86] text-[11px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                >
                  <Music className="w-3.5 h-3.5" />
                  <span>Dopasuj cięcia</span>
                </button>
              </div>

              <div className="pt-2.5 border-t border-white/[0.06] space-y-2">
                <button
                  type="button"
                  onClick={handleCutSilences}
                  disabled={isCuttingSilence || !canCutSilence}
                  title={
                    canCutSilence
                      ? 'Automatycznie usuwa długie przerwy ciszy z zaznaczonego filmu wideo'
                      : 'Zaznacz klip wideo na osi czasu, aby wyciąć pauzy'
                  }
                  className="w-full min-h-[38px] px-3 rounded-lg bg-[#1b2025] hover:bg-[#232930] disabled:opacity-40 text-[#F5F7FA] text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                >
                  {isCuttingSilence ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[#D6A75F]" />
                  ) : (
                    <Scissors className="w-3.5 h-3.5 text-[#D6A75F]" />
                  )}
                  <span>{isCuttingSilence ? 'Analizuję pauzy…' : 'Wytnij pauzy ciszy z wideo'}</span>
                </button>
                {!canCutSilence && (
                  <p className="text-[11px] text-[#7B8696] leading-snug">
                    Zaznacz ujęcie wideo z dźwiękiem, aby usunąć martwe pauzy.
                  </p>
                )}
              </div>
            </div>
          </section>

          {/* Controlled Audio Ducking Mixer synced with Project Settings */}
          <section className="space-y-2.5 pt-2 border-t border-white/[0.06]">
            <h3 className="text-xs font-semibold text-[#F5F7FA]">
              Wyciszanie muzyki i normalizacja
            </h3>

            <div className="rounded-xl bg-[#0a0c0e] border border-white/[0.06] p-3 space-y-3 text-xs">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-medium text-white">Auto-ducking</p>
                  <p className="text-[11px] text-[#A9B3C1] leading-snug mt-0.5">
                    Obniża muzykę pod lektora (A2) i mowę w klipach wideo (V1)
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={audioDucking}
                  aria-label="Automatyczne wyciszanie muzyki pod lektora i mowę w klipach"
                  onClick={() => onUpdateSettings({ audioDucking: !audioDucking })}
                  className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-[#D6A75F] ${
                    audioDucking ? 'bg-[#D6A75F]' : 'bg-[#262A32]'
                  }`}
                >
                  <span
                    className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform duration-200 ${
                      audioDucking ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              <div
                className={`space-y-1.5 pt-2.5 border-t border-white/[0.06] transition-opacity ${
                  audioDucking ? 'opacity-100' : 'opacity-45'
                }`}
              >
                <div className="flex items-center justify-between">
                  <label htmlFor="audio-panel-ducking" className="text-[#A9B3C1]">
                    Redukcja muzyki w tle
                  </label>
                  <span className="font-mono tabular-nums text-[#F4CC86] font-semibold">
                    {duckingIntensity}%
                  </span>
                </div>
                <input
                  id="audio-panel-ducking"
                  type="range"
                  min={20}
                  max={90}
                  value={duckingIntensity}
                  disabled={!audioDucking}
                  aria-label="Siła wyciszenia muzyki"
                  onChange={(e) =>
                    onUpdateSettings({ duckingIntensity: parseInt(e.target.value, 10) })
                  }
                  className="w-full cursor-pointer disabled:cursor-not-allowed"
                />
              </div>

              <div className="flex items-center justify-between gap-3 pt-2.5 border-t border-white/[0.06]">
                <div className="min-w-0">
                  <p className="font-medium text-white">Auto-normalizacja (-14 LUFS)</p>
                  <p className="text-[11px] text-[#A9B3C1] leading-snug mt-0.5">
                    Wyrównuje głośność eksportu (maks. +9 dB) z limiterem -1 dBTP
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={project.settings.autoNormalizeLoudness !== false}
                  aria-label="Auto-normalizacja głośności (-14 LUFS)"
                  onClick={() =>
                    onUpdateSettings({
                      autoNormalizeLoudness: project.settings.autoNormalizeLoudness === false
                    })
                  }
                  className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-[#D6A75F] ${
                    project.settings.autoNormalizeLoudness !== false ? 'bg-[#D6A75F]' : 'bg-[#262A32]'
                  }`}
                >
                  <span
                    className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform duration-200 ${
                      project.settings.autoNormalizeLoudness !== false
                        ? 'translate-x-5'
                        : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>
            </div>
          </section>
        </div>
      )}

      {/* SUB-TAB 3: SFX Library & Audio Tracks List */}
      {subTab === 'tracks' && (
        <div className="space-y-4">
          {/* Built-in Offline SFX Library */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-[#F5F7FA] flex items-center gap-1.5">
                <Zap className="w-3.5 h-3.5 text-violet-300" />
                <span>Biblioteka efektów SFX</span>
              </h3>
              <span className="text-[10px] font-mono text-[#7B8696]">{SFX_LIBRARY.length} efektów</span>
            </div>

            <div className="grid grid-cols-4 gap-1 text-[10.5px]">
              {(
                [
                  { id: 'all', label: 'Wszystkie' },
                  { id: 'transitions', label: 'Przejścia' },
                  { id: 'impacts', label: 'Akcenty' },
                  { id: 'ui', label: 'UI' }
                ] as const
              ).map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setSfxFilter(cat.id)}
                  className={`h-7 rounded-md font-medium cursor-pointer transition-colors ${
                    sfxFilter === cat.id
                      ? 'bg-violet-500/20 border border-violet-400/50 text-violet-200 font-semibold'
                      : 'bg-[#0a0c0e] border border-white/[0.06] text-[#A9B3C1] hover:text-white'
                  }`}
                >
                  {cat.label}
                </button>
              ))}
            </div>

            <div className="space-y-1.5 max-h-56 overflow-y-auto custom-scrollbar pr-0.5">
              {filteredSfx.map((preset) => {
                const isPreviewing = auditioningSfxId === preset.id;
                return (
                  <div
                    key={preset.id}
                    className="rounded-lg bg-[#0a0c0e] border border-white/[0.06] px-2.5 py-2 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <p className="text-xs font-medium text-white truncate">{preset.name}</p>
                        <span className="text-[10px] font-mono tabular-nums text-[#7B8696] shrink-0">
                          {preset.durationSec.toFixed(2)}s
                        </span>
                      </div>
                      <p className="text-[10.5px] text-[#A9B3C1] truncate">{preset.description}</p>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleAuditionSfx(preset)}
                        aria-label={isPreviewing ? `Zatrzymaj ${preset.name}` : `Odsłuchaj ${preset.name}`}
                        title="Odsłuchaj efekt"
                        className={`w-8 h-8 rounded-md flex items-center justify-center cursor-pointer transition-colors ${
                          isPreviewing
                            ? 'bg-violet-500 text-white'
                            : 'bg-[#1b2025] hover:bg-[#232930] text-[#A9B3C1] hover:text-white'
                        }`}
                      >
                        {isPreviewing ? (
                          <Square className="w-3 h-3 fill-current" />
                        ) : (
                          <Play className="w-3 h-3 fill-current ml-0.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleAddSfxToTimeline(preset)}
                        className="h-8 px-2 rounded-md bg-violet-500/20 hover:bg-violet-500/30 border border-violet-400/40 text-violet-200 text-[11px] font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors"
                      >
                        <Plus className="w-3 h-3" />
                        <span>Na oś</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="space-y-2.5 pt-3 border-t border-white/[0.06]">
            <h3 className="text-xs font-semibold text-[#F5F7FA]">
              Ścieżki na osi ({audioTracks.length})
            </h3>
            {audioTracks.some((track) => track.solo && !track.muted && track.duration > 0) && (
              <p className="rounded-lg border border-amber-400/25 bg-amber-400/[0.08] px-2.5 py-2 text-[10px] leading-relaxed text-amber-200">
                SOLO aktywne — słychać tylko oznaczone ścieżki audio. Dźwięk z klipów wideo jest wyciszony.
              </p>
            )}
            {audioTracks.length === 0 ? (
              <p className="text-[11px] text-[#7B8696] py-3 text-center">
                Brak ścieżek muzycznych, SFX lub lektora.
              </p>
            ) : (
              <div className="space-y-2">
                {audioTracks.map((track) => {
                  const isVoice = track.trackType === 'voiceover';
                  const isSfx = track.trackType === 'sfx';
                  return (
                    <div
                      key={track.id}
                      className={`rounded-lg p-2.5 space-y-2 border ${
                        isVoice
                          ? 'bg-[#44331F]/35 border-[#D6A75F]/35'
                          : isSfx
                            ? 'bg-violet-950/35 border-violet-400/30'
                            : 'bg-[#302B25]/65 border-[#B99A6B]/30'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          {isVoice ? (
                            <Mic className="w-3.5 h-3.5 text-[#D6A75F] shrink-0" />
                          ) : isSfx ? (
                            <Zap className="w-3.5 h-3.5 text-violet-300 shrink-0" />
                          ) : (
                            <Music className="w-3.5 h-3.5 text-[#D6A75F] shrink-0" />
                          )}
                          <span className="text-xs font-medium text-white truncate">{track.name}</span>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => onUpdateAudioTrack(track.id, { solo: !track.solo })}
                            aria-label={track.solo ? `Wyłącz solo: ${track.name}` : `Odsłuchuj tylko: ${track.name}`}
                            aria-pressed={Boolean(track.solo)}
                            title={track.solo ? 'Wyłącz odsłuch solo tej ścieżki' : 'Odsłuchuj tylko tę ścieżkę'}
                            className={`w-8 h-8 flex items-center justify-center rounded-md cursor-pointer transition-colors ${
                              track.solo
                                ? 'bg-amber-400/20 text-amber-300'
                                : 'text-[#A9B3C1] hover:text-white hover:bg-white/[0.06]'
                            }`}
                          >
                            <Headphones className="w-3.5 h-3.5" />
                          </button>
                          {!isVoice && !isSfx && (
                            <button
                              type="button"
                              onClick={() =>
                                onUpdateAudioTrack(track.id, {
                                  duckingDisabled: !track.duckingDisabled
                                })
                              }
                              aria-pressed={!track.duckingDisabled}
                              title={
                                track.duckingDisabled
                                  ? 'Ta ścieżka nie jest ściszana pod lektora'
                                  : 'Ściszana automatycznie pod lektora'
                              }
                              className={`px-2 h-7 rounded text-[10px] font-semibold cursor-pointer transition-colors ${
                                track.duckingDisabled
                                  ? 'bg-white/[0.08] text-[#A9B3C1] hover:text-white'
                                  : 'bg-[#D6A75F]/20 text-[#F4CC86]'
                              }`}
                            >
                              {track.duckingDisabled ? 'Bez duck.' : 'Auto-duck'}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onUpdateAudioTrack(track.id, { muted: !track.muted })}
                            aria-label={track.muted ? 'Włącz dźwięk' : 'Wycisz'}
                            className="w-8 h-8 flex items-center justify-center rounded-md text-[#A9B3C1] hover:text-white hover:bg-white/[0.06] cursor-pointer"
                          >
                            {track.muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                          </button>
                          <button
                            type="button"
                            onClick={() => onRemoveAudioTrack(track.id)}
                            aria-label="Usuń ścieżkę"
                            className="w-8 h-8 flex items-center justify-center rounded-md text-[#A9B3C1] hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <input
                          type="range"
                          min={0}
                          max={150}
                          value={Math.round(track.volume * 100)}
                          aria-label={`Głośność ${track.name}`}
                          onChange={(e) =>
                            onUpdateAudioTrack(track.id, {
                              volume: parseInt(e.target.value, 10) / 100
                            })
                          }
                          className="flex-1 cursor-pointer"
                        />
                        <span className="font-mono tabular-nums text-[11px] text-[#F5F7FA] w-10 text-right">
                          {Math.round(track.volume * 100)}%
                        </span>
                      </div>
                      <div className="flex justify-between text-[11px] font-mono tabular-nums text-[#A9B3C1]">
                        <span>Start: {formatTimeSimple(track.timelineStart)}</span>
                        <span>Dł.: {formatTimeSimple(track.duration)}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
