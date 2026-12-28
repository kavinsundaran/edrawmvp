/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useRef, useState } from 'react';
import {
  Play,
  Pause,
  Square,
  RotateCcw,
  Volume2,
  VolumeX,
  Sparkles,
  Loader2,
  Settings,
  ChevronRight,
  ChevronLeft,
  Volume1,
} from 'lucide-react';
import { normalizeTextForSpeech, chunkTextForSpeech } from '../../utils/tts/speechNormalizer.ts';

export interface NarrationStep {
  stepNumber: number;
  title?: string;
  text: string;
}

interface StepByStepNarrationPlayerProps {
  steps: NarrationStep[];
  activeStepIndex?: number;
  onStepChange?: (index: number) => void;
  title?: string;
}

export const StepByStepNarrationPlayer: React.FC<StepByStepNarrationPlayerProps> = ({
  steps,
  activeStepIndex = 0,
  onStepChange,
  title = 'Step-by-Step Voice Guidance',
}) => {
  const [currentStepIdx, setCurrentStepIdx] = useState<number>(activeStepIndex);
  const [isPlayAll, setIsPlayAll] = useState<boolean>(false);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [isPaused, setIsPaused] = useState<boolean>(false);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [progress, setProgress] = useState<number>(0);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [duration, setDuration] = useState<number>(0);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [volume, setVolume] = useState<number>(1);
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState<boolean>(false);
  const [selectedVoice, setSelectedVoice] = useState<'Puck' | 'Aoede' | 'Fenrir'>('Puck');

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioCacheRef = useRef<Map<string, string>>(new Map()); // cacheKey -> blobUrl
  const isPlayAllRef = useRef<boolean>(false);
  isPlayAllRef.current = isPlayAll;
  const currentStepRef = useRef<number>(currentStepIdx);
  currentStepRef.current = currentStepIdx;

  useEffect(() => {
    setCurrentStepIdx(Math.max(0, Math.min(steps.length - 1, activeStepIndex)));
  }, [activeStepIndex, steps.length]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const onTimeUpdate = () => {
      if (audio.duration && audio.duration > 0) {
        setCurrentTime(audio.currentTime);
        setProgress((audio.currentTime / audio.duration) * 100);
      }
    };

    const onEnded = () => {
      if (isPlayAllRef.current && currentStepRef.current < steps.length - 1) {
        // Automatically advance to next step in Play All mode
        const nextIdx = currentStepRef.current + 1;
        setCurrentStepIdx(nextIdx);
        if (onStepChange) onStepChange(nextIdx);
        playStep(nextIdx, true);
      } else {
        setIsPlaying(false);
        setIsPaused(false);
        setProgress(100);
        setIsPlayAll(false);
      }
    };

    const onError = () => {
      setIsLoading(false);
      setIsPlaying(false);
      setErrorMsg('Audio playback error encountered.');
    };

    const onLoadedMetadata = () => {
      setDuration(audio.duration || 0);
    };

    audio.addEventListener('timeupdate', onTimeUpdate);
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('error', onError);
    audio.addEventListener('loadedmetadata', onLoadedMetadata);

    return () => {
      audio.removeEventListener('timeupdate', onTimeUpdate);
      audio.removeEventListener('ended', onEnded);
      audio.removeEventListener('error', onError);
      audio.removeEventListener('loadedmetadata', onLoadedMetadata);
    };
  }, [steps.length, onStepChange]);

  const fetchAudioBlobUrl = async (text: string): Promise<string> => {
    const cacheKey = `${selectedVoice}_${text}`;
    if (audioCacheRef.current.has(cacheKey)) {
      return audioCacheRef.current.get(cacheKey)!;
    }

    const { speechText } = normalizeTextForSpeech(text);
    const resp = await fetch('/api/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: speechText,
        voice: selectedVoice,
        speakingRate: playbackRate,
      }),
    });

    const data = await resp.json();
    if (!resp.ok || !data.success || !data.audioBase64) {
      throw new Error(data.error || 'Failed to generate speech audio from server.');
    }

    const binaryString = atob(data.audioBase64);
    const len = binaryString.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }
    const blob = new Blob([bytes], { type: data.mimeType || 'audio/mp3' });
    const url = URL.createObjectURL(blob);

    audioCacheRef.current.set(cacheKey, url);
    return url;
  };

  const playStep = async (idx: number, playAllFlag: boolean = false) => {
    if (idx < 0 || idx >= steps.length) return;
    setCurrentStepIdx(idx);
    if (onStepChange) onStepChange(idx);
    setIsPlayAll(playAllFlag);
    setIsLoading(true);
    setErrorMsg(null);

    const stepText = steps[idx]?.text || '';
    if (!stepText.trim()) {
      setIsLoading(false);
      return;
    }

    try {
      const blobUrl = await fetchAudioBlobUrl(stepText);
      if (!audioRef.current) {
        audioRef.current = new Audio();
      }
      const audio = audioRef.current;
      audio.src = blobUrl;
      audio.playbackRate = playbackRate;
      audio.volume = isMuted ? 0 : volume;

      await audio.play();
      setIsPlaying(true);
      setIsPaused(false);
    } catch (err: any) {
      console.warn('Gemini TTS failed, falling back to browser SpeechSynthesis:', err);
      fallbackBrowserSpeech(stepText, playAllFlag, err);
    } finally {
      setIsLoading(false);
    }
  };

  const fallbackBrowserSpeech = (text: string, playAllFlag: boolean, caughtErr?: any) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      setErrorMsg(caughtErr?.message || 'Audio generation failed and browser speech synthesis is unavailable.');
      setIsLoading(false);
      setIsPlaying(false);
      return;
    }

    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(normalizeTextForSpeech(text).speechText);
    utterance.rate = playbackRate;
    utterance.volume = isMuted ? 0 : volume;

    utterance.onstart = () => {
      setIsLoading(false);
      setIsPlaying(true);
      setIsPaused(false);
    };
    utterance.onend = () => {
      if (playAllFlag && currentStepRef.current < steps.length - 1) {
        const nextIdx = currentStepRef.current + 1;
        setCurrentStepIdx(nextIdx);
        if (onStepChange) onStepChange(nextIdx);
        playStep(nextIdx, true);
      } else {
        setIsPlaying(false);
        setIsPaused(false);
        setProgress(100);
        setIsPlayAll(false);
      }
    };
    utterance.onerror = () => {
      setIsLoading(false);
      setIsPlaying(false);
      setErrorMsg('Speech narration failed.');
    };

    window.speechSynthesis.speak(utterance);
  };

  const handleTogglePlayPause = async (idx: number) => {
    if (currentStepIdx === idx && isPlaying) {
      // Pause
      if (audioRef.current && !audioRef.current.paused) {
        audioRef.current.pause();
        setIsPlaying(false);
        setIsPaused(true);
      } else if (typeof window !== 'undefined' && window.speechSynthesis?.speaking) {
        window.speechSynthesis.pause();
        setIsPlaying(false);
        setIsPaused(true);
      }
    } else if (currentStepIdx === idx && isPaused) {
      // Resume
      if (audioRef.current && audioRef.current.paused && audioRef.current.src) {
        try {
          await audioRef.current.play();
          setIsPlaying(true);
          setIsPaused(false);
        } catch {
          playStep(idx, isPlayAll);
        }
      } else if (typeof window !== 'undefined' && window.speechSynthesis?.paused) {
        window.speechSynthesis.resume();
        setIsPlaying(true);
        setIsPaused(false);
      } else {
        playStep(idx, isPlayAll);
      }
    } else {
      // Start new step
      playStep(idx, false);
    }
  };

  const handlePlayAll = () => {
    setIsPlayAll(true);
    playStep(0, true);
  };

  const handleStop = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setIsPlaying(false);
    setIsPaused(false);
    setIsPlayAll(false);
    setProgress(0);
    setCurrentTime(0);
  };

  const handleReplay = (idx: number) => {
    if (audioRef.current) {
      audioRef.current.currentTime = 0;
    }
    playStep(idx, isPlayAll);
  };

  const handleSpeedChange = (rate: number) => {
    setPlaybackRate(rate);
    if (audioRef.current) {
      audioRef.current.playbackRate = rate;
    }
  };

  const formatTime = (secs: number) => {
    if (isNaN(secs) || secs <= 0) return '0:00';
    const m = Math.floor(secs / 60);
    const s = Math.floor(secs % 60);
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  };

  return (
    <div className="rounded-2xl border border-[#DFD4F8] dark:border-slate-800 bg-gradient-to-br from-[#F8F7FC] to-white dark:from-slate-900 dark:to-slate-950 p-4 shadow-sm space-y-3">
      {/* Top Header & Master Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[#ECE8F8] dark:border-slate-800">
        <div className="flex items-center gap-2">
          <div className="h-8 w-8 rounded-xl bg-purple-100 dark:bg-purple-950/60 text-[#6035B5] dark:text-purple-300 flex items-center justify-center">
            <Sparkles className="w-4 h-4" />
          </div>
          <div>
            <div className="text-xs font-bold text-[#202033] dark:text-slate-200">
              {title}
            </div>
            <div className="text-[11px] text-[#77758A] dark:text-slate-400">
              {steps.length} Interactive Construction Steps
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Play All Button */}
          <button
            type="button"
            disabled={isLoading}
            onClick={handlePlayAll}
            className="h-8 px-3 rounded-xl bg-[#6035B5] hover:bg-[#4E2B96] text-white font-medium text-xs flex items-center gap-1.5 shadow-sm disabled:opacity-50 cursor-pointer transition-all"
          >
            {isLoading && isPlayAll ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Play className="w-3.5 h-3.5 fill-white" />
            )}
            <span>{isPlayAll && isPlaying ? 'Playing All...' : 'Play All Steps'}</span>
          </button>

          {/* Stop / Reset */}
          <button
            type="button"
            disabled={!isPlaying && !isPaused}
            onClick={handleStop}
            className="h-8 px-2.5 rounded-xl border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-800 text-[#77758A] dark:text-slate-300 text-xs font-medium flex items-center gap-1 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
            title="Stop Narration"
          >
            <Square className="w-3.5 h-3.5" />
            <span>Stop</span>
          </button>

          {/* Voice Settings Toggle */}
          <button
            type="button"
            onClick={() => setShowSettings(!showSettings)}
            className="h-8 w-8 rounded-xl border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-800 text-[#77758A] dark:text-slate-300 hover:text-[#6035B5] flex items-center justify-center cursor-pointer transition-colors"
            title="Voice Settings"
          >
            <Settings className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Settings Drawer */}
      {showSettings && (
        <div className="rounded-xl border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-900 p-3 space-y-3 text-xs animate-fadeIn">
          <div className="font-semibold text-[#202033] dark:text-slate-200">
            Voice &amp; Speed Settings
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="space-y-1">
              <span className="text-[11px] text-[#77758A]">Professor Voice</span>
              <select
                value={selectedVoice}
                onChange={(e) => setSelectedVoice(e.target.value as any)}
                className="w-full h-8 px-2.5 rounded-lg border border-[#DFD4F8] dark:border-slate-700 bg-[#F8F7FC] dark:bg-slate-950 text-xs"
              >
                <option value="Puck">American Male — American English (Warm & Professional)</option>
                <option value="Aoede">British Female — British English (Clear & Articulate)</option>
                <option value="Fenrir">Indian Female — Indian English (Educational & Natural)</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-[11px] text-[#77758A]">Speaking Speed</span>
              <select
                value={playbackRate}
                onChange={(e) => handleSpeedChange(Number(e.target.value))}
                className="w-full h-8 px-2.5 rounded-lg border border-[#DFD4F8] dark:border-slate-700 bg-[#F8F7FC] dark:bg-slate-950 text-xs"
              >
                <option value={0.75}>0.75x (Slow)</option>
                <option value={1}>1.0x (Normal)</option>
                <option value={1.25}>1.25x (Fast)</option>
                <option value={1.5}>1.5x (Very Fast)</option>
                <option value={2.0}>2.0x (Double)</option>
              </select>
            </label>
          </div>
        </div>
      )}

      {/* Error Banner */}
      {errorMsg && (
        <div className="rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 p-2 text-xs text-rose-800 dark:text-rose-200">
          {errorMsg}
        </div>
      )}

      {/* Active Global Progress Bar (When playing) */}
      {(isPlaying || isPaused) && (
        <div className="space-y-1 bg-[#F1EBFF]/60 dark:bg-purple-950/40 p-2.5 rounded-xl border border-[#DFD4F8] dark:border-purple-900/50">
          <div className="flex items-center justify-between text-[11px] font-semibold text-[#6035B5] dark:text-purple-300">
            <span>
              Now Narrating: Step {currentStepIdx + 1} of {steps.length}
            </span>
            <span className="font-mono">
              {formatTime(currentTime)} / {formatTime(duration)}
            </span>
          </div>
          <div
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              const clickX = e.clientX - rect.left;
              const pct = Math.max(0, Math.min(1, clickX / rect.width));
              if (audioRef.current && audioRef.current.duration) {
                audioRef.current.currentTime = pct * audioRef.current.duration;
                setProgress(pct * 100);
              }
            }}
            className="h-2 rounded-full bg-[#ECE8F8] dark:bg-slate-800 overflow-hidden cursor-pointer relative"
          >
            <div
              className="h-full bg-[#6035B5] transition-all duration-150"
              style={{ width: `${progress}%` }}
            />
          </div>
        </div>
      )}

      {/* Steps List with Individual Listen / Pause / Replay controls */}
      <div className="space-y-2">
        {steps.map((st, idx) => {
          const isCurrentActive = currentStepIdx === idx;
          const isThisPlaying = isCurrentActive && isPlaying;
          const isThisPaused = isCurrentActive && isPaused;

          return (
            <div
              key={idx}
              className={`p-3 rounded-xl border transition-all flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 ${
                isCurrentActive && (isPlaying || isPaused)
                  ? 'bg-[#F1EBFF] dark:bg-purple-950/60 border-[#7138E8] shadow-xs ring-1 ring-[#7138E8]/30'
                  : 'bg-white dark:bg-slate-900 border-[#DFD4F8] dark:border-slate-800'
              }`}
            >
              <div className="flex items-start gap-2.5 min-w-0">
                <span
                  className={`w-6 h-6 rounded-full font-mono font-bold text-xs flex items-center justify-center shrink-0 mt-0.5 ${
                    isCurrentActive && (isPlaying || isPaused)
                      ? 'bg-[#7138E8] text-white'
                      : 'bg-[#F1EBFF] dark:bg-purple-950/70 text-[#7138E8] dark:text-purple-300'
                  }`}
                >
                  {st.stepNumber}
                </span>
                <div className="min-w-0 space-y-0.5">
                  {st.title && (
                    <div className="text-xs font-bold text-[#202033] dark:text-slate-100">
                      {st.title}
                    </div>
                  )}
                  <div className="text-xs text-[#56546A] dark:text-slate-300 leading-relaxed">
                    {st.text}
                  </div>
                </div>
              </div>

              {/* Individual Step Action Controls */}
              <div className="flex items-center gap-1.5 shrink-0 ml-auto sm:ml-0">
                <button
                  type="button"
                  disabled={isLoading && isCurrentActive}
                  onClick={() => handleTogglePlayPause(idx)}
                  className={`h-8 px-3 rounded-lg text-xs font-medium flex items-center gap-1.5 cursor-pointer transition-all ${
                    isThisPlaying
                      ? 'bg-amber-600 text-white hover:bg-amber-700'
                      : isThisPaused
                      ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                      : 'bg-[#F1EBFF] dark:bg-purple-950/60 text-[#6035B5] dark:text-purple-300 hover:bg-[#E6DAFF]'
                  }`}
                >
                  {isLoading && isCurrentActive ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : isThisPlaying ? (
                    <Pause className="w-3.5 h-3.5" />
                  ) : (
                    <Volume1 className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {isThisPlaying ? 'Pause' : isThisPaused ? 'Resume' : 'Listen'}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={!isCurrentActive || (!isPlaying && !isPaused)}
                  onClick={() => handleReplay(idx)}
                  className="h-8 w-8 rounded-lg border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-800 text-[#77758A] dark:text-slate-300 flex items-center justify-center hover:bg-slate-50 disabled:opacity-30 cursor-pointer"
                  title="Replay Step"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
