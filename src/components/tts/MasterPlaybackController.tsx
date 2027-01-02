/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  Play,
  Pause,
  Square,
  RotateCcw,
  Sparkles,
  Loader2,
  Settings,
  Volume1,
  Compass,
} from 'lucide-react';
import { normalizeTextForSpeech } from '../../utils/tts/speechNormalizer.ts';

export interface NarrationStep {
  stepNumber: number;
  title?: string;
  text: string;
}

interface MasterPlaybackControllerProps {
  steps: NarrationStep[];
  activeStepIndex: number;
  onStepChange: (index: number) => void;
  title?: string;
}

export type PlaybackState = 'idle' | 'playing' | 'paused' | 'completed';

export const MasterPlaybackController: React.FC<MasterPlaybackControllerProps> = ({
  steps,
  activeStepIndex,
  onStepChange,
  title = 'Unified Master Playback Controller',
}) => {
  const [currentStepIdx, setCurrentStepIdx] = useState<number>(activeStepIndex);
  const [playbackState, setPlaybackState] = useState<PlaybackState>('idle');
  const [isLoadingAudio, setIsLoadingAudio] = useState<boolean>(false);
  const [audioProgress, setAudioProgress] = useState<number>(0);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [duration, setDuration] = useState<number>(0);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [volume, setVolume] = useState<number>(1);
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [selectedVoice, setSelectedVoice] = useState<'Puck' | 'Aoede' | 'Fenrir'>('Puck');
  const [showSettings, setShowSettings] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioCacheRef = useRef<Map<string, string>>(new Map());
  const sessionIdRef = useRef<number>(0);

  useEffect(() => {
    if (activeStepIndex >= 0 && activeStepIndex < steps.length && activeStepIndex !== currentStepIdx) {
      if (playbackState === 'idle' || playbackState === 'completed') {
        setCurrentStepIdx(activeStepIndex);
      }
    }
  }, [activeStepIndex, steps.length, playbackState, currentStepIdx]);

  const stopActiveAudio = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
      audioRef.current.src = '';
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }, []);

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

  const playStepNarration = useCallback(
    async (stepIndex: number, currentSessionId: number): Promise<void> => {
      if (stepIndex < 0 || stepIndex >= steps.length) return;
      const stepText = steps[stepIndex]?.text || '';
      if (!stepText.trim()) return;

      // Enforce single active audio instance: stop any existing audio/synth
      stopActiveAudio();

      setIsLoadingAudio(true);
      setErrorMessage(null);
      console.log(`[MasterPlayback] Audio started for step ${stepIndex + 1}:`, stepText.slice(0, 40));

      try {
        const blobUrl = await fetchAudioBlobUrl(stepText);
        if (sessionIdRef.current !== currentSessionId) {
          console.log(`[MasterPlayback] Session cancelled during fetch for step ${stepIndex + 1}`);
          return;
        }

        if (!audioRef.current) {
          audioRef.current = new Audio();
        }
        const audio = audioRef.current;
        audio.src = blobUrl;
        audio.playbackRate = playbackRate;
        audio.volume = isMuted ? 0 : volume;

        setIsLoadingAudio(false);

        await new Promise<void>((resolve, reject) => {
          if (sessionIdRef.current !== currentSessionId) {
            resolve();
            return;
          }

          const onTimeUpdate = () => {
            if (audio.duration && audio.duration > 0) {
              setCurrentTime(audio.currentTime);
              setAudioProgress((audio.currentTime / audio.duration) * 100);
            }
          };

          const onLoadedMetadata = () => {
            setDuration(audio.duration || 0);
          };

          const onEnded = () => {
            audio.removeEventListener('timeupdate', onTimeUpdate);
            audio.removeEventListener('ended', onEnded);
            audio.removeEventListener('error', onError);
            audio.removeEventListener('loadedmetadata', onLoadedMetadata);
            console.log(`[MasterPlayback] Audio completed for step ${stepIndex + 1}`);
            resolve();
          };

          const onError = () => {
            audio.removeEventListener('timeupdate', onTimeUpdate);
            audio.removeEventListener('ended', onEnded);
            audio.removeEventListener('error', onError);
            audio.removeEventListener('loadedmetadata', onLoadedMetadata);
            reject(new Error('Audio playback stream failed.'));
          };

          audio.addEventListener('timeupdate', onTimeUpdate);
          audio.addEventListener('ended', onEnded);
          audio.addEventListener('error', onError);
          audio.addEventListener('loadedmetadata', onLoadedMetadata);

          audio.play().catch((playErr) => {
            audio.removeEventListener('timeupdate', onTimeUpdate);
            audio.removeEventListener('ended', onEnded);
            audio.removeEventListener('error', onError);
            audio.removeEventListener('loadedmetadata', onLoadedMetadata);
            reject(playErr);
          });
        });
      } catch (err: any) {
        if (sessionIdRef.current !== currentSessionId) return;
        setIsLoadingAudio(false);
        await new Promise<void>((resolve) => {
          if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
            resolve();
            return;
          }
          window.speechSynthesis.cancel();
          const utt = new SpeechSynthesisUtterance(normalizeTextForSpeech(stepText).speechText);
          utt.rate = playbackRate;
          utt.volume = isMuted ? 0 : volume;
          utt.onend = () => {
            console.log(`[MasterPlayback] Fallback speech completed for step ${stepIndex + 1}`);
            resolve();
          };
          utt.onerror = () => resolve();
          window.speechSynthesis.speak(utt);
        });
      }
    },
    [steps, playbackRate, volume, isMuted, stopActiveAudio]
  );

  useEffect(() => {
    let isCancelled = false;

    const runMasterSequence = async () => {
      if (playbackState !== 'playing') return;
      const session = sessionIdRef.current;

      console.log(`[MasterPlayback] Starting master sequence from step ${currentStepIdx + 1}`);

      for (let i = currentStepIdx; i < steps.length; i++) {
        if (isCancelled || sessionIdRef.current !== session || playbackState !== 'playing') {
          console.log(`[MasterPlayback] Session cancelled or paused before step ${i + 1}`);
          break;
        }

        console.log(`[MasterPlayback] Current step index initiated: ${i + 1}`);
        setCurrentStepIdx(i);
        onStepChange(i);
        console.log(`[MasterPlayback] Animation started for step ${i + 1}`);

        try {
          await Promise.all([
            playStepNarration(i, session),
            new Promise<void>((resolve) => {
              const timer = setTimeout(resolve, 15000);
              const checkEnd = () => {
                clearTimeout(timer);
                resolve();
              };
              const audio = audioRef.current;
              if (audio && audio.ended) {
                checkEnd();
              } else {
                audio?.addEventListener('ended', checkEnd, { once: true });
              }
            })
          ]);
          console.log(`[MasterPlayback] Both operations completed for step ${i + 1}`);
          console.log(`[MasterPlayback] Next step initiated: ${i + 2 <= steps.length ? i + 2 : 'Completed'}`);
        } catch (audioErr) {
          console.warn(`[MasterPlayback] Step ${i + 1} narration error:`, audioErr);
        }

        if (isCancelled || sessionIdRef.current !== session || playbackState !== 'playing') {
          break;
        }
      }

      if (!isCancelled && sessionIdRef.current === session && playbackState === 'playing') {
        console.log(`[MasterPlayback] Sequence completed across all ${steps.length} steps.`);
        setPlaybackState('completed');
      }
    };

    if (playbackState === 'playing') {
      runMasterSequence();
    }

    return () => {
      isCancelled = true;
    };
  }, [playbackState, playStepNarration, onStepChange]);

  const handleMasterPlay = () => {
    if (playbackState === 'paused') {
      if (audioRef.current && audioRef.current.paused && audioRef.current.src) {
        audioRef.current.play().catch(() => {});
      } else if (typeof window !== 'undefined' && window.speechSynthesis?.paused) {
        window.speechSynthesis.resume();
      }
      setPlaybackState('playing');
      return;
    }

    sessionIdRef.current += 1;
    stopActiveAudio();
    setAudioProgress(0);
    setCurrentTime(0);
    setPlaybackState('playing');
  };

  const handleMasterPause = () => {
    if (audioRef.current && !audioRef.current.paused) {
      audioRef.current.pause();
    }
    if (typeof window !== 'undefined' && window.speechSynthesis?.speaking) {
      window.speechSynthesis.pause();
    }
    sessionIdRef.current += 1;
    setPlaybackState('paused');
  };

  const handleMasterRestart = () => {
    sessionIdRef.current += 1;
    stopActiveAudio();
    setAudioProgress(0);
    setCurrentTime(0);
    setDuration(0);
    setCurrentStepIdx(0);
    onStepChange(0);
    setPlaybackState('idle');
  };

  const handleStepSelect = (idx: number) => {
    sessionIdRef.current += 1;
    stopActiveAudio();
    setAudioProgress(0);
    setCurrentTime(0);
    setCurrentStepIdx(idx);
    onStepChange(idx);
    setPlaybackState('idle');
  };

  const formatTime = (secs: number) => {
    if (isNaN(secs) || secs <= 0) return '0:00';
    const m = Math.floor(secs / 60);
    const s = Math.floor(secs % 60);
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  };

  return (
    <div className="rounded-2xl border border-[#DFD4F8] dark:border-slate-800 bg-gradient-to-br from-[#F8F7FC] to-white dark:from-slate-900 dark:to-slate-950 p-4 shadow-sm space-y-4">
      {/* Top Header & MASTER PLAYBACK CONTROLS */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#ECE8F8] dark:border-slate-800">
        <div className="flex items-center gap-2.5">
          <div className="h-9 w-9 rounded-xl bg-gradient-to-tr from-[#6035B5] to-purple-600 text-white flex items-center justify-center shadow-md shadow-purple-500/20">
            <Compass className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold text-[#202033] dark:text-slate-200">
                {title}
              </span>
              <span
                className={`px-2 py-0.5 rounded-full font-mono font-bold text-[10px] ${
                  playbackState === 'playing'
                    ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300 animate-pulse'
                    : playbackState === 'paused'
                    ? 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                    : playbackState === 'completed'
                    ? 'bg-purple-100 text-purple-800 dark:bg-purple-950 dark:text-purple-300'
                    : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                }`}
              >
                {playbackState === 'playing'
                  ? `SYNC ACTIVE — STEP ${currentStepIdx + 1} OF ${steps.length}`
                  : playbackState === 'paused'
                  ? 'PAUSED'
                  : playbackState === 'completed'
                  ? 'SEQUENCE COMPLETED'
                  : 'READY'}
              </span>
            </div>
            <div className="text-[11px] text-[#77758A] dark:text-slate-400">
              One centralized master controller synchronizing Gemini TTS and geometry construction
            </div>
          </div>
        </div>

        {/* Master Playback Controls */}
        <div className="flex flex-wrap items-center gap-2">
          {playbackState === 'playing' ? (
            <button
              type="button"
              onClick={handleMasterPause}
              className="h-9 px-4 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs flex items-center gap-1.5 shadow-sm cursor-pointer transition-all"
            >
              <Pause className="w-4 h-4 fill-white" />
              <span>Pause</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={isLoadingAudio}
              onClick={handleMasterPlay}
              className="h-9 px-5 rounded-xl bg-gradient-to-r from-[#6035B5] to-purple-600 hover:opacity-95 text-white font-bold text-xs flex items-center gap-1.5 shadow-md shadow-purple-500/20 disabled:opacity-50 cursor-pointer transition-all"
            >
              {isLoadingAudio ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Play className="w-4 h-4 fill-white" />
              )}
              <span>{playbackState === 'paused' ? 'Resume' : 'Master Play'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleMasterRestart}
            className="h-9 px-3 rounded-xl border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-800 text-[#77758A] dark:text-slate-300 text-xs font-semibold flex items-center gap-1.5 hover:bg-slate-50 cursor-pointer transition-all"
            title="Restart from Step 1"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Restart</span>
          </button>

          <button
            type="button"
            onClick={() => setShowSettings(!showSettings)}
            className="h-9 w-9 rounded-xl border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-800 text-[#77758A] dark:text-slate-300 hover:text-[#6035B5] flex items-center justify-center cursor-pointer transition-colors"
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
                onChange={(e) => setPlaybackRate(Number(e.target.value))}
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
      {errorMessage && (
        <div className="rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 p-2 text-xs text-rose-800 dark:text-rose-200">
          {errorMessage}
        </div>
      )}

      {/* Global Synchronized Progress Bar */}
      {playbackState === 'playing' && (
        <div className="space-y-1.5 bg-[#F1EBFF]/70 dark:bg-purple-950/40 p-3 rounded-xl border border-[#DFD4F8] dark:border-purple-900/50">
          <div className="flex items-center justify-between text-[11px] font-bold text-[#6035B5] dark:text-purple-300">
            <span>
              Synchronized Narration — Step {currentStepIdx + 1} of {steps.length}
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
                setAudioProgress(pct * 100);
              }
            }}
            className="h-2.5 rounded-full bg-[#ECE8F8] dark:bg-slate-800 overflow-hidden cursor-pointer relative shadow-inner"
          >
            <div
              className="h-full bg-gradient-to-r from-[#6035B5] to-purple-600 transition-all duration-150"
              style={{ width: `${audioProgress}%` }}
            />
          </div>
        </div>
      )}

      {/* Steps List with Manual Selection (Synchronized) */}
      <div className="space-y-2">
        {steps.map((st, idx) => {
          const isCurrentActive = currentStepIdx === idx;

          return (
            <div
              key={idx}
              onClick={() => handleStepSelect(idx)}
              className={`p-3 rounded-xl border transition-all flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 cursor-pointer ${
                isCurrentActive
                  ? 'bg-[#F1EBFF] dark:bg-purple-950/60 border-[#7138E8] shadow-xs ring-1 ring-[#7138E8]/30'
                  : 'bg-white dark:bg-slate-900 border-[#DFD4F8] dark:border-slate-800 hover:border-purple-300'
              }`}
            >
              <div className="flex items-start gap-2.5 min-w-0">
                <span
                  className={`w-6 h-6 rounded-full font-mono font-bold text-xs flex items-center justify-center shrink-0 mt-0.5 ${
                    isCurrentActive
                      ? 'bg-[#7138E8] text-white shadow-xs'
                      : 'bg-[#F1EBFF] dark:bg-purple-950/70 text-[#7138E8] dark:text-purple-300'
                  }`}
                >
                  {st.stepNumber}
                </span>
                <div className="min-w-0 space-y-0.5">
                  {st.title && (
                    <div className="text-xs font-bold text-[#202033] dark:text-slate-100 flex items-center gap-1.5">
                      <span>{st.title}</span>
                      {isCurrentActive && playbackState === 'playing' && (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300 font-mono text-[9px] font-bold">
                          Active Sync
                        </span>
                      )}
                    </div>
                  )}
                  <div className="text-xs text-[#56546A] dark:text-slate-300 leading-relaxed">
                    {st.text}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0 ml-auto sm:ml-0 text-[11px] font-mono font-medium text-[#77758A]">
                {isCurrentActive ? (
                  <span className="text-[#6035B5] dark:text-purple-300 font-bold">
                    {playbackState === 'playing' ? '▶ Narrating & Animating' : 'Selected'}
                  </span>
                ) : (
                  <span>Click to Jump</span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
