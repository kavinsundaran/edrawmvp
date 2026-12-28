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
} from 'lucide-react';
import { normalizeTextForSpeech, chunkTextForSpeech } from '../../utils/tts/speechNormalizer.ts';

interface VoiceExplanationPlayerProps {
  explanationText: string;
  title?: string;
}

export const VoiceExplanationPlayer: React.FC<VoiceExplanationPlayerProps> = ({
  explanationText,
  title = 'Explanation Audio',
}) => {
  const [isPlaying, setIsPlaying] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [progress, setProgress] = useState(0); // 0..100
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [speakingRate, setSpeakingRate] = useState<number>(1);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [volume, setVolume] = useState<number>(1);
  const [isMuted, setIsMuted] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [selectedVoice, setSelectedVoice] = useState<'Puck' | 'Aoede' | 'Fenrir'>('Puck');
  const [activeChunkIdx, setActiveChunkIdx] = useState(0);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioCacheRef = useRef<Map<string, string>>(new Map()); // chunkText -> blobUrl
  const chunksRef = useRef<string[]>([]);

  useEffect(() => {
    chunksRef.current = chunkTextForSpeech(explanationText, 450);
    setActiveChunkIdx(0);
    stopPlayback();
    setErrorMsg(null);
  }, [explanationText]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const onTimeUpdate = () => {
      if (audio.duration) {
        setCurrentTime(audio.currentTime);
        setProgress((audio.currentTime / audio.duration) * 100);
      }
    };

    const onEnded = () => {
      // Play next chunk if available
      if (activeChunkIdx < chunksRef.current.length - 1) {
        setActiveChunkIdx((prev) => prev + 1);
      } else {
        setIsPlaying(false);
        setIsPaused(false);
        setProgress(100);
      }
    };

    const onError = () => {
      setIsLoading(false);
      setIsPlaying(false);
      setErrorMsg('Audio playback encountered an error.');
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
  }, [activeChunkIdx]);

  // Handle chunk change playback
  useEffect(() => {
    if (isPlaying && chunksRef.current.length > 0) {
      playChunk(activeChunkIdx);
    }
  }, [activeChunkIdx]);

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
        speakingRate,
      }),
    });

    const data = await resp.json();
    if (!resp.ok || !data.success || !data.audioBase64) {
      throw new Error(data.error || 'Failed to generate speech audio from server.');
    }

    // Convert base64 to Blob URL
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

  const playChunk = async (idx: number) => {
    const chunks = chunksRef.current;
    if (idx < 0 || idx >= chunks.length) return;

    setIsLoading(true);
    setErrorMsg(null);

    try {
      const blobUrl = await fetchAudioBlobUrl(chunks[idx]);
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
      // Fallback to browser SpeechSynthesis if Gemini TTS fails
      console.warn('Gemini TTS failed, attempting browser SpeechSynthesis fallback:', err);
      fallbackBrowserSpeech(chunks[idx], err);
    } finally {
      setIsLoading(false);
    }
  };

  const fallbackBrowserSpeech = (text: string, caughtErr?: any) => {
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
      if (activeChunkIdx < chunksRef.current.length - 1) {
        setActiveChunkIdx((prev) => prev + 1);
      } else {
        setIsPlaying(false);
        setIsPaused(false);
        setProgress(100);
      }
    };
    utterance.onerror = () => {
      setIsLoading(false);
      setIsPlaying(false);
      setErrorMsg('Speech narration failed.');
    };

    window.speechSynthesis.speak(utterance);
  };

  const handleTogglePlay = async () => {
    if (isPlaying) {
      if (audioRef.current && !audioRef.current.paused) {
        audioRef.current.pause();
        setIsPlaying(false);
        setIsPaused(true);
      } else if (typeof window !== 'undefined' && window.speechSynthesis?.speaking) {
        window.speechSynthesis.pause();
        setIsPlaying(false);
        setIsPaused(true);
      }
    } else if (isPaused) {
      if (audioRef.current && audioRef.current.paused && audioRef.current.src) {
        try {
          await audioRef.current.play();
          setIsPlaying(true);
          setIsPaused(false);
        } catch {
          playChunk(activeChunkIdx);
        }
      } else if (typeof window !== 'undefined' && window.speechSynthesis?.paused) {
        window.speechSynthesis.resume();
        setIsPlaying(true);
        setIsPaused(false);
      } else {
        playChunk(activeChunkIdx);
      }
    } else {
      setActiveChunkIdx(0);
      playChunk(0);
    }
  };

  const stopPlayback = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setIsPlaying(false);
    setIsPaused(false);
    setProgress(0);
    setCurrentTime(0);
  };

  const handleReplay = () => {
    stopPlayback();
    setActiveChunkIdx(0);
    playChunk(0);
  };

  const handleSpeedChange = (rate: number) => {
    setPlaybackRate(rate);
    if (audioRef.current) {
      audioRef.current.playbackRate = rate;
    }
  };

  const handleVolumeChange = (vol: number) => {
    setVolume(vol);
    setIsMuted(vol === 0);
    if (audioRef.current) {
      audioRef.current.volume = vol;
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
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="h-8 w-8 rounded-xl bg-purple-100 dark:bg-purple-950/60 text-[#6035B5] dark:text-purple-300 flex items-center justify-center">
            <Sparkles className="w-4 h-4" />
          </div>
          <div>
            <div className="text-xs font-bold text-[#202033] dark:text-slate-200">
              {title}
            </div>
            <div className="text-[11px] text-[#77758A] dark:text-slate-400">
              Gemini AI Spoken Narration
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowSettings(!showSettings)}
            className="h-8 w-8 rounded-lg border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-800 text-[#77758A] dark:text-slate-300 hover:text-[#6035B5] flex items-center justify-center cursor-pointer transition-colors"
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
            Voice &amp; Narration Settings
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
                <option value={2}>2.0x (Double)</option>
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

      {/* Main Controls & Progress */}
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          {/* Play / Pause Button */}
          <button
            type="button"
            disabled={isLoading}
            onClick={handleTogglePlay}
            className="h-10 px-4 rounded-xl bg-[#6035B5] hover:bg-[#4E2B96] text-white font-medium text-xs flex items-center gap-2 shadow-sm disabled:opacity-50 cursor-pointer transition-all"
          >
            {isLoading ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Preparing Audio...</span>
              </>
            ) : isPlaying ? (
              <>
                <Pause className="w-4 h-4" />
                <span>Pause</span>
              </>
            ) : (
              <>
                <Play className="w-4 h-4 fill-white" />
                <span>{isPaused ? 'Resume Narration' : 'Listen to Explanation'}</span>
              </>
            )}
          </button>

          {/* Stop Button */}
          <button
            type="button"
            disabled={!isPlaying && !isPaused}
            onClick={stopPlayback}
            className="h-10 w-10 rounded-xl border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-800 text-[#77758A] dark:text-slate-300 flex items-center justify-center hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
            title="Stop"
          >
            <Square className="w-4 h-4" />
          </button>

          {/* Replay Button */}
          <button
            type="button"
            onClick={handleReplay}
            className="h-10 w-10 rounded-xl border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-800 text-[#77758A] dark:text-slate-300 flex items-center justify-center hover:bg-slate-50 cursor-pointer"
            title="Replay from start"
          >
            <RotateCcw className="w-4 h-4" />
          </button>

          {/* Segment controls if multiple chunks */}
          {chunksRef.current.length > 1 && (
            <div className="flex items-center gap-1 ml-auto text-[11px] font-mono text-[#77758A]">
              <button
                type="button"
                disabled={activeChunkIdx <= 0}
                onClick={() => setActiveChunkIdx((p) => p - 1)}
                className="p-1 rounded border border-[#DFD4F8] dark:border-slate-700 disabled:opacity-30 cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <span>
                Part {activeChunkIdx + 1} of {chunksRef.current.length}
              </span>
              <button
                type="button"
                disabled={activeChunkIdx >= chunksRef.current.length - 1}
                onClick={() => setActiveChunkIdx((p) => p + 1)}
                className="p-1 rounded border border-[#DFD4F8] dark:border-slate-700 disabled:opacity-30 cursor-pointer"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>

        {/* Progress Bar & Time */}
        <div className="space-y-1">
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
          <div className="flex items-center justify-between text-[10px] font-mono text-[#77758A]">
            <span>{formatTime(currentTime)}</span>
            <span>{formatTime(duration)}</span>
          </div>
        </div>
      </div>
    </div>
  );
};
