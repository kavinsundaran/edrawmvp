/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Mic,
  Square,
  Pause,
  Play,
  RotateCcw,
  Trash2,
  Loader2,
  AlertCircle,
  CheckCircle2,
  Edit3,
  SlidersHorizontal,
  Sparkles,
  Volume2,
  AlertTriangle,
  HelpCircle,
  ArrowRight,
  RefreshCw,
} from 'lucide-react';
import { apiUrl } from '../services/api';
import { HpRelation, PointInput, VpRelation } from '../types/projection';
import { LineProblemInput } from '../types/lines';
import { PlaneProblemInput } from '../types/planes';
import {
  normalizeMasterOcrText,
  parseTextToNormalizedModel,
  solveNormalizedModel,
} from '../utils/straightLineMasterSolver';
import { isPlaneQuestionText, parsePlaneQuestion } from '../utils/planeQuestionParser';
import { computePlaneProjection } from '../utils/planesGeometryEngine';

export type AudioInputState =
  | 'idle'
  | 'requesting_permission'
  | 'recording'
  | 'paused'
  | 'completed'
  | 'preview'
  | 'transcribing'
  | 'interpreting'
  | 'confirming'
  | 'processing'
  | 'solved'
  | 'error';

export type DetectedTopic = 'POINT' | 'LINE' | 'PLANE' | 'SOLID' | 'UNKNOWN';

interface UncertaintyItem {
  field: string;
  heard_value?: string;
  reason: string;
  question: string;
}

interface EditableParams {
  topic: DetectedTopic;
  lineName: string;
  pointName: string;
  startPoint: string;
  endPoint: string;
  trueLength: string;
  thetaDeg: string;
  phiDeg: string;
  frontViewLength: string;
  topViewLength: string;
  dep: string;
  aHpRelation: HpRelation;
  aDistHp: string;
  aVpRelation: VpRelation;
  aDistVp: string;
  bHpRelation: HpRelation;
  bDistHp: string;
  bVpRelation: VpRelation;
  bDistVp: string;
  isParallelHp: boolean;
  isParallelVp: boolean;
  isPerpendicularHp: boolean;
  isPerpendicularVp: boolean;
}

interface AudioQuestionInputProps {
  onApplyPoint: (point: PointInput) => void;
  onApplyLine: (lineInput: LineProblemInput) => void;
  onApplyPlane?: (planeInput: PlaneProblemInput) => void;
  onSolved?: () => void;
  isActive: boolean;
}

const MAX_RECORDING_SECONDS = 120;

const STATE_LABELS: Record<AudioInputState, string> = {
  idle: 'Ready to record',
  requesting_permission: 'Requesting microphone permission…',
  recording: 'Recording in progress',
  paused: 'Recording paused',
  completed: 'Recording completed',
  preview: 'Audio ready for review',
  transcribing: 'Transcribing speech…',
  interpreting: 'Interpreting engineering question…',
  confirming: 'Awaiting your confirmation',
  processing: 'Processing geometry…',
  solved: 'Solution generated',
  error: 'Attention required',
};

function selectSupportedMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
    'audio/wav',
  ];
  for (const type of candidates) {
    if (typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(type)) {
      return type;
    }
  }
  return '';
}

function formatDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function signedToRelation<T extends 'HP' | 'VP'>(
  val: number | null | undefined,
  plane: T
): { relation: T extends 'HP' ? HpRelation : VpRelation; distance: string } {
  if (val === null || val === undefined || Number.isNaN(val)) {
    return {
      relation: (plane === 'HP' ? 'ABOVE' : 'IN_FRONT') as T extends 'HP' ? HpRelation : VpRelation,
      distance: '',
    };
  }
  if (val === 0) {
    return {
      relation: 'ON' as T extends 'HP' ? HpRelation : VpRelation,
      distance: '0',
    };
  }
  if (plane === 'HP') {
    return {
      relation: (val > 0 ? 'ABOVE' : 'BELOW') as T extends 'HP' ? HpRelation : VpRelation,
      distance: String(Math.abs(val)),
    };
  }
  return {
    relation: (val > 0 ? 'IN_FRONT' : 'BEHIND') as T extends 'HP' ? HpRelation : VpRelation,
    distance: String(Math.abs(val)),
  };
}

function numOrEmpty(val: number | null | undefined): string {
  return typeof val === 'number' && Number.isFinite(val) ? String(val) : '';
}

function parseOptionalNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

export const AudioQuestionInput: React.FC<AudioQuestionInputProps> = ({
  onApplyPoint,
  onApplyLine,
  onApplyPlane,
  onSolved,
  isActive,
}) => {
  const [phase, setPhase] = useState<AudioInputState>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [durationSec, setDurationSec] = useState(0);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  const [recordedMime, setRecordedMime] = useState<string>('audio/webm');
  const [pauseSupported, setPauseSupported] = useState(true);

  // Confirmation & editing state
  const [transcript, setTranscript] = useState('');
  const [transcriptionEngine, setTranscriptionEngine] = useState<string | null>(null);
  const [interpretationEngine, setInterpretationEngine] = useState<string | null>(null);
  const [confidence, setConfidence] = useState<'high' | 'medium' | 'low'>('medium');
  const [missingParameters, setMissingParameters] = useState<string[]>([]);
  const [uncertainties, setUncertainties] = useState<UncertaintyItem[]>([]);
  const [editingParams, setEditingParams] = useState(false);
  const [solveError, setSolveError] = useState<string | null>(null);
  const [params, setParams] = useState<EditableParams>({
    topic: 'LINE',
    lineName: 'AB',
    pointName: 'A',
    startPoint: 'A',
    endPoint: 'B',
    trueLength: '',
    thetaDeg: '',
    phiDeg: '',
    frontViewLength: '',
    topViewLength: '',
    dep: '',
    aHpRelation: 'ABOVE',
    aDistHp: '',
    aVpRelation: 'IN_FRONT',
    aDistVp: '',
    bHpRelation: 'ABOVE',
    bDistHp: '',
    bVpRelation: 'IN_FRONT',
    bDistVp: '',
    isParallelHp: false,
    isParallelVp: false,
    isPerpendicularHp: false,
    isPerpendicularVp: false,
  });

  // Refs for hardware & animation cleanup
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const rafRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const transcriptRef = useRef<HTMLTextAreaElement | null>(null);
  const paramsSectionRef = useRef<HTMLDivElement | null>(null);
  const inFlightRef = useRef(false);
  const discardOnStopRef = useRef(false);

  const stopWaveformLoop = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const stopTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const releaseMediaResources = useCallback(() => {
    stopWaveformLoop();
    stopTimer();

    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
      analyserRef.current = null;
    }

    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // ignore
        }
      });
      streamRef.current = null;
    }
  }, [stopTimer, stopWaveformLoop]);

  const clearAudioPreview = useCallback(() => {
    setAudioUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    setAudioBlob(null);
  }, []);

  // Stop active recording & release mic if modal closes or tab becomes inactive
  useEffect(() => {
    if (!isActive) {
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        discardOnStopRef.current = true;
        try {
          recorderRef.current.stop();
        } catch {
          // ignore
        }
      }
      releaseMediaResources();
    }
  }, [isActive, releaseMediaResources]);

  useEffect(() => {
    return () => {
      discardOnStopRef.current = true;
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        try {
          recorderRef.current.stop();
        } catch {
          // ignore
        }
      }
      releaseMediaResources();
      setAudioUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
    };
  }, [releaseMediaResources]);

  // Animated waveform rendering while recording
  const drawWaveform = useCallback(() => {
    const canvas = canvasRef.current;
    const analyser = analyserRef.current;
    if (!canvas || !analyser) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const bufferLength = analyser.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);

    const render = () => {
      rafRef.current = requestAnimationFrame(render);
      analyser.getByteFrequencyData(dataArray);

      const width = canvas.width;
      const height = canvas.height;
      ctx.clearRect(0, 0, width, height);

      const barCount = 44;
      const gap = 3;
      const barWidth = Math.max(2, (width - gap * (barCount - 1)) / barCount);
      const step = Math.max(1, Math.floor(bufferLength / barCount));

      for (let i = 0; i < barCount; i++) {
        let sum = 0;
        for (let j = 0; j < step; j++) {
          sum += dataArray[i * step + j] || 0;
        }
        const avg = sum / step;
        const normalized = avg / 255;
        const barHeight = Math.max(4, normalized * (height - 10));
        const x = i * (barWidth + gap);
        const y = (height - barHeight) / 2;

        const gradient = ctx.createLinearGradient(0, y, 0, y + barHeight);
        gradient.addColorStop(0, '#818cf8');
        gradient.addColorStop(0.5, '#a855f7');
        gradient.addColorStop(1, '#38bdf8');
        ctx.fillStyle = gradient;

        ctx.beginPath();
        ctx.roundRect(x, y, barWidth, barHeight, 3);
        ctx.fill();
      }
    };

    render();
  }, []);

  const stopRecording = useCallback(() => {
    stopTimer();
    stopWaveformLoop();
    const rec = recorderRef.current;
    if (rec && rec.state !== 'inactive') {
      try {
        rec.stop();
      } catch {
        releaseMediaResources();
      }
    } else {
      releaseMediaResources();
    }
  }, [releaseMediaResources, stopTimer, stopWaveformLoop]);

  const startRecording = async () => {
    setErrorMessage(null);
    setSolveError(null);
    clearAudioPreview();
    discardOnStopRef.current = false;

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setPhase('error');
      setErrorMessage(
        'Microphone recording is not supported in this browser. Please use Chrome, Edge, Safari, or Firefox over HTTPS, or switch to Text Input.'
      );
      return;
    }

    if (typeof MediaRecorder === 'undefined') {
      setPhase('error');
      setErrorMessage(
        'Audio recording (MediaRecorder) is unavailable in this browser. Please switch to Text Input or try a modern browser.'
      );
      return;
    }

    setPhase('requesting_permission');

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      streamRef.current = stream;

      // Setup Web Audio AnalyserNode for live waveform
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (AudioCtx) {
        try {
          const ctx = new AudioCtx();
          const source = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 128;
          analyser.smoothingTimeConstant = 0.78;
          source.connect(analyser);
          audioCtxRef.current = ctx;
          analyserRef.current = analyser;
        } catch {
          // Waveform is optional visual feedback; proceed with recording
        }
      }

      const preferredMime = selectSupportedMimeType();
      const recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);

      recorderRef.current = recorder;
      chunksRef.current = [];
      setPauseSupported(typeof recorder.pause === 'function' && typeof recorder.resume === 'function');
      setRecordedMime(recorder.mimeType || preferredMime || 'audio/webm');

      recorder.ondataavailable = (ev: BlobEvent) => {
        if (ev.data && ev.data.size > 0) {
          chunksRef.current.push(ev.data);
        }
      };

      recorder.onerror = () => {
        releaseMediaResources();
        setPhase('error');
        setErrorMessage('An audio recording error occurred. Please check your microphone and try again.');
      };

      recorder.onstop = () => {
        const mime = recorder.mimeType || preferredMime || 'audio/webm';
        const chunks = chunksRef.current;
        chunksRef.current = [];
        releaseMediaResources();

        if (discardOnStopRef.current) {
          discardOnStopRef.current = false;
          return;
        }

        const blob = new Blob(chunks, { type: mime });
        if (blob.size < 400) {
          setPhase('error');
          setErrorMessage('The recording was too short or empty. Please speak clearly and try again.');
          return;
        }

        const url = URL.createObjectURL(blob);
        setAudioBlob(blob);
        setRecordedMime(mime);
        setAudioUrl(url);
        setPhase('completed');
        window.setTimeout(() => {
          setPhase((curr) => (curr === 'completed' ? 'preview' : curr));
        }, 450);
      };

      recorder.start(250);
      setDurationSec(0);
      setPhase('recording');

      timerRef.current = window.setInterval(() => {
        setDurationSec((prev) => {
          if (prev + 1 >= MAX_RECORDING_SECONDS) {
            stopRecording();
            return MAX_RECORDING_SECONDS;
          }
          return prev + 1;
        });
      }, 1000);

      drawWaveform();
    } catch (err: any) {
      releaseMediaResources();
      setPhase('error');
      const name = err?.name || '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setErrorMessage(
          'Microphone permission was denied. Please allow microphone access in your browser settings and try again.'
        );
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        setErrorMessage(
          'No microphone device was detected. Please connect a microphone or use Text / Image Input.'
        );
      } else if (name === 'NotReadableError' || name === 'TrackStartError') {
        setErrorMessage(
          'Your microphone is currently in use by another application. Close other audio apps and retry.'
        );
      } else {
        setErrorMessage(err?.message || 'Unable to access microphone. Please check permissions and retry.');
      }
    }
  };

  const togglePause = () => {
    const rec = recorderRef.current;
    if (!rec) return;
    if (rec.state === 'recording' && typeof rec.pause === 'function') {
      rec.pause();
      stopTimer();
      stopWaveformLoop();
      setPhase('paused');
    } else if (rec.state === 'paused' && typeof rec.resume === 'function') {
      rec.resume();
      setPhase('recording');
      timerRef.current = window.setInterval(() => {
        setDurationSec((prev) => {
          if (prev + 1 >= MAX_RECORDING_SECONDS) {
            stopRecording();
            return MAX_RECORDING_SECONDS;
          }
          return prev + 1;
        });
      }, 1000);
      drawWaveform();
    }
  };

  const handleReset = () => {
    discardOnStopRef.current = true;
    stopRecording();
    clearAudioPreview();
    setDurationSec(0);
    setErrorMessage(null);
    setSolveError(null);
    setTranscript('');
    setTranscriptionEngine(null);
    setInterpretationEngine(null);
    setMissingParameters([]);
    setUncertainties([]);
    setEditingParams(false);
    setPhase('idle');
  };

  const applyApiResultToState = (data: any) => {
    const schema = data.extractedSchema || {};
    const nm = data.normalizedModel || null;
    const topic: DetectedTopic =
      data.topic === 'POINT' ||
      data.topic === 'LINE' ||
      data.topic === 'PLANE' ||
      data.topic === 'SOLID' ||
      data.topic === 'UNKNOWN'
        ? data.topic
        : 'LINE';

    const startPt = (schema.start_point || nm?.endpoint_A?.name || 'A').toString().toUpperCase().slice(0, 2);
    const endPt = (schema.end_point || nm?.endpoint_B?.name || 'B').toString().toUpperCase().slice(0, 2);

    const aHp =
      typeof schema.p_above_hp_mm === 'number'
        ? signedToRelation(schema.p_above_hp_mm, 'HP')
        : {
            relation: (nm?.endpoint_A?.hpRelation || 'ABOVE') as HpRelation,
            distance: nm?.endpoint_A?.distHp !== undefined && nm?.endpoint_A?.distHp !== null ? String(nm.endpoint_A.distHp) : '',
          };
    const aVp =
      typeof schema.p_in_front_of_vp_mm === 'number'
        ? signedToRelation(schema.p_in_front_of_vp_mm, 'VP')
        : {
            relation: (nm?.endpoint_A?.vpRelation || 'IN_FRONT') as VpRelation,
            distance: nm?.endpoint_A?.distVp !== undefined && nm?.endpoint_A?.distVp !== null ? String(nm.endpoint_A.distVp) : '',
          };
    const bHp =
      typeof schema.q_above_hp_mm === 'number'
        ? signedToRelation(schema.q_above_hp_mm, 'HP')
        : {
            relation: (nm?.endpoint_B?.hpRelation || 'ABOVE') as HpRelation,
            distance: nm?.endpoint_B?.distHp !== undefined && nm?.endpoint_B?.distHp !== null ? String(nm.endpoint_B.distHp) : '',
          };
    const bVp =
      typeof schema.q_in_front_of_vp_mm === 'number'
        ? signedToRelation(schema.q_in_front_of_vp_mm, 'VP')
        : {
            relation: (nm?.endpoint_B?.vpRelation || 'IN_FRONT') as VpRelation,
            distance: nm?.endpoint_B?.distVp !== undefined && nm?.endpoint_B?.distVp !== null ? String(nm.endpoint_B.distVp) : '',
          };

    setTranscript(data.normalizedTranscript || data.rawTranscript || '');
    setTranscriptionEngine(data.transcriptionEngine || null);
    setInterpretationEngine(data.interpretationEngine || null);
    setConfidence(
      data.confidence === 'high' || data.confidence === 'medium' || data.confidence === 'low'
        ? data.confidence
        : 'medium'
    );
    setMissingParameters(Array.isArray(data.missingParameters) ? data.missingParameters : []);
    setUncertainties(Array.isArray(data.uncertainties) ? data.uncertainties : []);
    setParams({
      topic,
      lineName: schema.line_name || `${startPt}${endPt}`,
      pointName: schema.point_name || startPt || 'A',
      startPoint: startPt,
      endPoint: endPt,
      trueLength: numOrEmpty(schema.true_length_mm ?? nm?.true_length_mm),
      thetaDeg: numOrEmpty(schema.theta_hp_deg ?? nm?.inclination_hp_deg),
      phiDeg: numOrEmpty(schema.phi_vp_deg ?? nm?.inclination_vp_deg),
      frontViewLength: numOrEmpty(schema.front_view_length_mm ?? nm?.front_view_length_mm),
      topViewLength: numOrEmpty(schema.top_view_length_mm ?? nm?.top_view_length_mm),
      dep: numOrEmpty(schema.dep_projector_distance_mm ?? nm?.dep_projector_distance_mm),
      aHpRelation: aHp.relation,
      aDistHp: aHp.distance,
      aVpRelation: aVp.relation,
      aDistVp: aVp.distance,
      bHpRelation: bHp.relation,
      bDistHp: bHp.distance,
      bVpRelation: bVp.relation,
      bDistVp: bVp.distance,
      isParallelHp: Boolean(schema.is_parallel_to_hp),
      isParallelVp: Boolean(schema.is_parallel_to_vp),
      isPerpendicularHp: Boolean(schema.is_perpendicular_to_hp),
      isPerpendicularVp: Boolean(schema.is_perpendicular_to_vp),
    });
    setPhase('confirming');
  };

  const blobToDataUrl = (blob: Blob): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Failed to read recorded audio data.'));
      reader.readAsDataURL(blob);
    });

  const handleProcessAudio = async () => {
    if (!audioBlob || inFlightRef.current) return;
    inFlightRef.current = true;
    setErrorMessage(null);
    setSolveError(null);
    setPhase('transcribing');

    try {
      const dataUrl = await blobToDataUrl(audioBlob);
      const timerToInterpreting = window.setTimeout(() => {
        setPhase((curr) => (curr === 'transcribing' ? 'interpreting' : curr));
      }, 2200);

      const res = await fetch(apiUrl('/api/audio-question'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          audioBase64: dataUrl,
          mimeType: recordedMime || audioBlob.type || 'audio/webm',
        }),
      });

      window.clearTimeout(timerToInterpreting);
      const data = await res.json().catch(() => ({}));

      if (!res.ok || !data.success) {
        throw new Error(data.error || `Audio processing failed (HTTP ${res.status}).`);
      }

      applyApiResultToState(data);
    } catch (err: any) {
      setPhase('error');
      setErrorMessage(
        err?.message || 'Unable to transcribe and interpret the audio question. Please try again.'
      );
    } finally {
      inFlightRef.current = false;
    }
  };

  const handleReinterpretTranscript = async () => {
    const clean = transcript.trim();
    if (!clean || inFlightRef.current) return;
    inFlightRef.current = true;
    setSolveError(null);
    setErrorMessage(null);
    setPhase('interpreting');

    try {
      const res = await fetch(apiUrl('/api/audio-question'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ transcriptText: clean }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.error || `Could not re-interpret transcript (HTTP ${res.status}).`);
      }
      applyApiResultToState(data);
    } catch (err: any) {
      setPhase('confirming');
      setSolveError(err?.message || 'Failed to re-analyze edited transcription.');
    } finally {
      inFlightRef.current = false;
    }
  };

  const handleConfirmAndSolve = () => {
    setSolveError(null);
    setPhase('processing');

    try {
      if (params.topic === 'SOLID') {
        setPhase('confirming');
        setSolveError(
          'Projection of Solids solver is not yet available. Please confirm a Point, Straight Line, or Plane problem.'
        );
        return;
      }

      if (params.topic === 'PLANE' || (params.topic === 'UNKNOWN' && isPlaneQuestionText(transcript))) {
        const extraction = parsePlaneQuestion(transcript);
        computePlaneProjection(extraction.input);
        if (onApplyPlane) {
          onApplyPlane(extraction.input);
          setPhase('solved');
          window.setTimeout(() => onSolved?.(), 500);
          return;
        }
        setPhase('confirming');
        setSolveError('Plane solver handler is not connected in this view.');
        return;
      }

      if (params.topic === 'POINT') {
        const dHp = parseOptionalNumber(params.aDistHp);
        const dVp = parseOptionalNumber(params.aDistVp);
        if (dHp === null && params.aHpRelation !== 'ON') {
          setPhase('confirming');
          setEditingParams(true);
          setSolveError('Please enter the distance from HP (mm) or set relation to ON HP.');
          return;
        }
        if (dVp === null && params.aVpRelation !== 'ON') {
          setPhase('confirming');
          setEditingParams(true);
          setSolveError('Please enter the distance from VP (mm) or set relation to ON VP.');
          return;
        }
        const pointInput: PointInput = {
          id: `audio-pt-${Date.now()}`,
          name: (params.pointName || 'A').trim().toUpperCase().slice(0, 2) || 'A',
          color: '#7c3aed',
          hpRelation: params.aHpRelation,
          distanceHp: params.aHpRelation === 'ON' ? 0 : Math.abs(dHp ?? 0),
          vpRelation: params.aVpRelation,
          distanceVp: params.aVpRelation === 'ON' ? 0 : Math.abs(dVp ?? 0),
          x: 0,
          showOptionalX: false,
          isHidden: false,
        };
        onApplyPoint(pointInput);
        setPhase('solved');
        window.setTimeout(() => onSolved?.(), 500);
        return;
      }

      // STRAIGHT LINE — Build from confirmed parameters + master solver validation
      const cleanText = normalizeMasterOcrText(transcript);
      const model = parseTextToNormalizedModel(cleanText, 'OCR');

      const tl = parseOptionalNumber(params.trueLength);
      const theta = parseOptionalNumber(params.thetaDeg);
      const phi = parseOptionalNumber(params.phiDeg);
      const fv = parseOptionalNumber(params.frontViewLength);
      const tv = parseOptionalNumber(params.topViewLength);
      const dep = parseOptionalNumber(params.dep);
      const aHp = parseOptionalNumber(params.aDistHp);
      const aVp = parseOptionalNumber(params.aDistVp);
      const bHp = parseOptionalNumber(params.bDistHp);
      const bVp = parseOptionalNumber(params.bDistVp);

      model.endpoint_A.name = (params.startPoint || 'A').trim().toUpperCase().slice(0, 2) || 'A';
      model.endpoint_B.name = (params.endPoint || 'B').trim().toUpperCase().slice(0, 2) || 'B';
      if (tl !== null) model.true_length_mm = tl;
      if (theta !== null) model.inclination_hp_deg = theta;
      if (phi !== null) model.inclination_vp_deg = phi;
      if (fv !== null) model.front_view_length_mm = fv;
      if (tv !== null) model.top_view_length_mm = tv;
      if (dep !== null) model.dep_projector_distance_mm = dep;

      if (params.aHpRelation === 'ON' || aHp !== null) {
        model.endpoint_A.hpRelation = params.aHpRelation;
        model.endpoint_A.distHp = params.aHpRelation === 'ON' ? 0 : Math.abs(aHp ?? 0);
      }
      if (params.aVpRelation === 'ON' || aVp !== null) {
        model.endpoint_A.vpRelation = params.aVpRelation;
        model.endpoint_A.distVp = params.aVpRelation === 'ON' ? 0 : Math.abs(aVp ?? 0);
      }
      if (params.bHpRelation === 'ON' || bHp !== null) {
        model.endpoint_B.hpRelation = params.bHpRelation;
        model.endpoint_B.distHp = params.bHpRelation === 'ON' ? 0 : Math.abs(bHp ?? 0);
      }
      if (params.bVpRelation === 'ON' || bVp !== null) {
        model.endpoint_B.vpRelation = params.bVpRelation;
        model.endpoint_B.distVp = params.bVpRelation === 'ON' ? 0 : Math.abs(bVp ?? 0);
      }

      if (params.isPerpendicularHp) {
        model.perpendicular_to = 'HP';
        model.parallel_to = 'VP';
        model.inclination_hp_deg = 90;
        model.inclination_vp_deg = 0;
      } else if (params.isPerpendicularVp) {
        model.perpendicular_to = 'VP';
        model.parallel_to = 'HP';
        model.inclination_hp_deg = 0;
        model.inclination_vp_deg = 90;
      } else {
        if (params.isParallelHp) model.inclination_hp_deg = 0;
        if (params.isParallelVp) model.inclination_vp_deg = 0;
      }

      const solution = solveNormalizedModel(model);
      if (solution.candidate_solutions && solution.candidate_solutions.length > 0) {
        onApplyLine(solution.candidate_solutions[0].input);
        setPhase('solved');
        window.setTimeout(() => onSolved?.(), 500);
        return;
      }

      // Direct fallback ONLY when user explicitly provided sufficient line values
      if (tl !== null && tl > 0 && aHp !== null && aVp !== null) {
        const lineInput: LineProblemInput = {
          mode: 'TRUE_LENGTH_ANGLES',
          nameA: model.endpoint_A.name,
          nameB: model.endpoint_B.name,
          color: '#7c3aed',
          trueLength: tl,
          thetaDeg: theta ?? 0,
          phiDeg: phi ?? 0,
          endA: {
            name: model.endpoint_A.name,
            hpRelation: params.aHpRelation,
            distanceHp: params.aHpRelation === 'ON' ? 0 : Math.abs(aHp),
            vpRelation: params.aVpRelation,
            distanceVp: params.aVpRelation === 'ON' ? 0 : Math.abs(aVp),
          },
          endB: {
            name: model.endpoint_B.name,
            hpRelation: params.bHpRelation,
            distanceHp: params.bHpRelation === 'ON' ? 0 : Math.abs(bHp ?? aHp),
            vpRelation: params.bVpRelation,
            distanceVp: params.bVpRelation === 'ON' ? 0 : Math.abs(bVp ?? aVp),
          },
          dep: dep ?? 0,
          frontViewLength: fv ?? tl,
          topViewLength: tv ?? tl,
          targetQuadrantB: 'FIRST',
          endBQuadrant: 'ABOVE_FRONT',
        };
        onApplyLine(lineInput);
        setPhase('solved');
        window.setTimeout(() => onSolved?.(), 500);
        return;
      }

      setPhase('confirming');
      setEditingParams(true);
      setSolveError(
        'Some required line parameters are missing. Please fill in True Length, inclinations (or end B distances), and End A position before solving.'
      );
    } catch (err: any) {
      setPhase('confirming');
      setSolveError(err?.message || 'Unable to generate geometry solution from these parameters.');
    }
  };

  const confidenceStyle =
    confidence === 'high'
      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
      : confidence === 'medium'
      ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
      : 'bg-rose-500/15 text-rose-300 border-rose-500/30';

  const isBusy = phase === 'transcribing' || phase === 'interpreting' || phase === 'processing';

  return (
    <div className="flex flex-col gap-3">
      {/* Status Banner */}
      <div className="flex items-center justify-between px-3 py-2 rounded-xl bg-slate-900/90 border border-indigo-500/30 text-slate-200">
        <div className="flex items-center gap-2">
          <span
            className={`w-2 h-2 rounded-full ${
              phase === 'recording'
                ? 'bg-rose-500 animate-pulse'
                : phase === 'paused'
                ? 'bg-amber-400'
                : isBusy
                ? 'bg-indigo-400 animate-pulse'
                : phase === 'solved'
                ? 'bg-emerald-400'
                : phase === 'error'
                ? 'bg-rose-400'
                : 'bg-purple-400'
            }`}
          />
          <span className="text-[11px] font-semibold tracking-wide">{STATE_LABELS[phase]}</span>
        </div>
        <span className="font-mono text-[11px] text-indigo-300">
          {formatDuration(durationSec)} / {formatDuration(MAX_RECORDING_SECONDS)}
        </span>
      </div>

      {/* Recording & Preview Panel */}
      {phase !== 'confirming' && phase !== 'processing' && phase !== 'solved' && (
        <div className="rounded-xl border border-indigo-500/25 bg-gradient-to-b from-slate-950 via-slate-900 to-indigo-950/60 p-5 flex flex-col items-center gap-4 text-center shadow-inner">
          {/* Waveform Canvas */}
          {(phase === 'recording' || phase === 'paused') && (
            <div className="w-full max-w-md h-16 rounded-lg bg-slate-950/80 border border-indigo-500/20 flex items-center justify-center overflow-hidden px-2">
              <canvas ref={canvasRef} width={380} height={56} className="w-full h-14" />
            </div>
          )}

          {/* Primary Microphone Button */}
          {phase === 'idle' || phase === 'error' ? (
            <button
              type="button"
              onClick={startRecording}
              className="w-20 h-20 rounded-full bg-gradient-to-br from-indigo-600 via-purple-600 to-blue-600 hover:from-indigo-500 hover:to-purple-500 text-white shadow-lg shadow-indigo-500/30 flex items-center justify-center transition transform hover:scale-105 active:scale-95 cursor-pointer ring-4 ring-indigo-500/20"
              aria-label="Start recording engineering question"
            >
              <Mic className="w-8 h-8" />
            </button>
          ) : phase === 'requesting_permission' ? (
            <div className="w-20 h-20 rounded-full bg-indigo-900/60 border border-indigo-400/40 text-indigo-200 flex items-center justify-center">
              <Loader2 className="w-8 h-8 animate-spin" />
            </div>
          ) : phase === 'recording' || phase === 'paused' ? (
            <div className="flex items-center gap-3">
              {pauseSupported && (
                <button
                  type="button"
                  onClick={togglePause}
                  className="w-12 h-12 rounded-full bg-slate-800 hover:bg-slate-700 border border-slate-600 text-amber-300 flex items-center justify-center transition cursor-pointer"
                  aria-label={phase === 'paused' ? 'Resume recording' : 'Pause recording'}
                >
                  {phase === 'paused' ? <Play className="w-5 h-5" /> : <Pause className="w-5 h-5" />}
                </button>
              )}
              <button
                type="button"
                onClick={stopRecording}
                className="w-16 h-16 rounded-full bg-rose-600 hover:bg-rose-500 text-white shadow-lg shadow-rose-500/30 flex items-center justify-center transition transform hover:scale-105 cursor-pointer ring-4 ring-rose-500/25"
                aria-label="Stop recording"
              >
                <Square className="w-6 h-6 fill-current" />
              </button>
              <button
                type="button"
                onClick={handleReset}
                className="w-12 h-12 rounded-full bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-300 flex items-center justify-center transition cursor-pointer"
                aria-label="Discard recording"
              >
                <Trash2 className="w-5 h-5" />
              </button>
            </div>
          ) : isBusy ? (
            <div className="flex flex-col items-center gap-2 py-2">
              <div className="w-14 h-14 rounded-full bg-indigo-600/20 border border-indigo-400/40 flex items-center justify-center text-indigo-300">
                <Loader2 className="w-7 h-7 animate-spin" />
              </div>
              <p className="text-xs font-medium text-indigo-200">
                {phase === 'transcribing'
                  ? 'Converting your speech into exact technical text…'
                  : 'Extracting HP/VP conditions, dimensions, and angles…'}
              </p>
            </div>
          ) : null}

          {/* Helper text */}
          {(phase === 'idle' || phase === 'requesting_permission') && (
            <div className="max-w-md space-y-1">
              <p className="text-sm font-semibold text-slate-100">
                Speak your engineering drawing question
              </p>
              <p className="text-[11px] text-slate-400 leading-relaxed">
                Example: &ldquo;Draw a line AB of length 80 millimeters, inclined at 30 degrees to HP and
                45 degrees to VP. Point A is 15 millimeters above HP and 10 millimeters in front of VP.&rdquo;
              </p>
              <p className="text-[10px] text-indigo-300/80 pt-1">
                Microphone activates only when you click Record. Audio is never saved permanently.
              </p>
            </div>
          )}

          {/* Playback Preview */}
          {(phase === 'completed' || phase === 'preview') && audioUrl && (
            <div className="w-full max-w-md flex flex-col gap-3">
              <div className="p-3 rounded-xl bg-slate-900/90 border border-indigo-500/30 flex flex-col gap-2">
                <div className="flex items-center justify-between text-[11px] text-slate-300">
                  <span className="flex items-center gap-1.5 font-semibold">
                    <Volume2 className="w-3.5 h-3.5 text-purple-400" />
                    Preview Recording ({formatDuration(durationSec)})
                  </span>
                  <span className="text-[10px] font-mono text-slate-400">
                    {recordedMime.split(';')[0]}
                  </span>
                </div>
                <audio controls src={audioUrl} className="w-full h-9" />
              </div>

              <div className="flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={handleProcessAudio}
                  className="px-4 py-2 rounded-lg bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-500 hover:to-purple-500 text-white text-xs font-bold flex items-center gap-1.5 shadow-md shadow-indigo-500/25 transition cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>Transcribe &amp; Analyze Question</span>
                </button>
                <button
                  type="button"
                  onClick={startRecording}
                  className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-medium flex items-center gap-1.5 transition cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Record Again</span>
                </button>
                <button
                  type="button"
                  onClick={handleReset}
                  className="px-3 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-400 hover:text-slate-200 text-xs font-medium flex items-center gap-1.5 transition cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Clear</span>
                </button>
              </div>
            </div>
          )}

          {/* Error state */}
          {errorMessage && (
            <div className="w-full max-w-md p-3 rounded-xl bg-rose-950/50 border border-rose-500/40 text-left flex items-start gap-2 text-rose-200 text-[11px]">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-semibold text-rose-300">Audio Input Error</p>
                <p className="leading-relaxed">{errorMessage}</p>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Confirmation Screen before solving */}
      {(phase === 'confirming' || phase === 'processing' || phase === 'solved') && (
        <div className="flex flex-col gap-3 rounded-xl border border-indigo-500/30 bg-slate-950/90 p-4 text-slate-100">
          {/* Header with confidence badge */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
            <div>
              <h4 className="text-xs font-bold text-white flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 text-purple-400" />
                Confirm Recognized Question Before Solving
              </h4>
              <p className="text-[10px] text-slate-400 mt-0.5">
                Verify every number, unit (mm/cm), angle (°), and HP/VP plane condition.
              </p>
            </div>
            <span className={`px-2 py-0.5 rounded border text-[10px] font-bold uppercase ${confidenceStyle}`}>
              {confidence} confidence
            </span>
          </div>

          {/* Section A: Recognized Question (Editable) */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <label className="text-[11px] font-semibold text-indigo-300">
                Section A — Recognized Question (Editable)
              </label>
              <button
                type="button"
                onClick={handleReinterpretTranscript}
                disabled={isBusy || !transcript.trim()}
                className="px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[10px] text-indigo-200 font-medium flex items-center gap-1 disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" />
                Re-analyze Text
              </button>
            </div>
            <textarea
              ref={transcriptRef}
              rows={3}
              value={transcript}
              onChange={(e) => setTranscript(e.target.value)}
              className="w-full p-2.5 rounded-lg bg-slate-900 border border-slate-700 focus:border-purple-500 focus:ring-1 focus:ring-purple-500 text-xs font-mono text-slate-100 leading-relaxed focus:outline-none"
            />
            {(transcriptionEngine || interpretationEngine) && (
              <div className="flex flex-wrap gap-3 text-[10px] text-slate-500 font-mono">
                {transcriptionEngine && <span>STT: {transcriptionEngine}</span>}
                {interpretationEngine && <span>Parser: {interpretationEngine}</span>}
              </div>
            )}
          </div>

          {/* Section B: Extracted Parameters + Missing Parameters */}
          <div ref={paramsSectionRef} className="flex flex-col gap-2 p-3 rounded-lg bg-slate-900/80 border border-slate-800">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-purple-300">
                Section B — Extracted Engineering Parameters
              </span>
              <div className="flex items-center gap-2">
                <select
                  value={params.topic}
                  onChange={(e) => setParams((p) => ({ ...p, topic: e.target.value as DetectedTopic }))}
                  className="px-2 py-0.5 rounded bg-slate-950 border border-slate-700 text-[10px] font-bold text-indigo-200 focus:outline-none"
                >
                  <option value="LINE">Straight Line</option>
                  <option value="POINT">Point</option>
                  <option value="PLANE">Plane (Lamina)</option>
                  <option value="SOLID">Solid</option>
                  <option value="UNKNOWN">Unknown</option>
                </select>
                <button
                  type="button"
                  onClick={() => setEditingParams((v) => !v)}
                  className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[10px] text-slate-200 flex items-center gap-1 cursor-pointer"
                >
                  <SlidersHorizontal className="w-3 h-3" />
                  {editingParams ? 'Done Editing' : 'Edit Values'}
                </button>
              </div>
            </div>

            {params.topic === 'LINE' && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                <label className="flex flex-col gap-0.5">
                  <span className="text-[10px] text-slate-400">Ends</span>
                  <div className="flex gap-1">
                    <input
                      value={params.startPoint}
                      disabled={!editingParams}
                      onChange={(e) => setParams((p) => ({ ...p, startPoint: e.target.value }))}
                      className="w-full px-2 py-1 rounded bg-slate-950 border border-slate-700 font-mono text-white disabled:opacity-80"
                    />
                    <input
                      value={params.endPoint}
                      disabled={!editingParams}
                      onChange={(e) => setParams((p) => ({ ...p, endPoint: e.target.value }))}
                      className="w-full px-2 py-1 rounded bg-slate-950 border border-slate-700 font-mono text-white disabled:opacity-80"
                    />
                  </div>
                </label>

                <label className="flex flex-col gap-0.5">
                  <span className="text-[10px] text-slate-400">True Length (mm)</span>
                  <input
                    value={params.trueLength}
                    placeholder="Missing"
                    disabled={!editingParams}
                    onChange={(e) => setParams((p) => ({ ...p, trueLength: e.target.value }))}
                    className="w-full px-2 py-1 rounded bg-slate-950 border border-slate-700 font-mono text-sky-300 placeholder:text-amber-400/70 disabled:opacity-80"
                  />
                </label>

                <label className="flex flex-col gap-0.5">
                  <span className="text-[10px] text-slate-400">θ to HP (°)</span>
                  <input
                    value={params.thetaDeg}
                    placeholder="Missing"
                    disabled={!editingParams}
                    onChange={(e) => setParams((p) => ({ ...p, thetaDeg: e.target.value }))}
                    className="w-full px-2 py-1 rounded bg-slate-950 border border-slate-700 font-mono text-purple-300 placeholder:text-amber-400/70 disabled:opacity-80"
                  />
                </label>

                <label className="flex flex-col gap-0.5">
                  <span className="text-[10px] text-slate-400">φ to VP (°)</span>
                  <input
                    value={params.phiDeg}
                    placeholder="Missing"
                    disabled={!editingParams}
                    onChange={(e) => setParams((p) => ({ ...p, phiDeg: e.target.value }))}
                    className="w-full px-2 py-1 rounded bg-slate-950 border border-slate-700 font-mono text-purple-300 placeholder:text-amber-400/70 disabled:opacity-80"
                  />
                </label>

                <label className="flex flex-col gap-0.5 col-span-2">
                  <span className="text-[10px] text-slate-400">End {params.startPoint || 'A'} — HP</span>
                  <div className="flex gap-1">
                    <select
                      disabled={!editingParams}
                      value={params.aHpRelation}
                      onChange={(e) => setParams((p) => ({ ...p, aHpRelation: e.target.value as HpRelation }))}
                      className="px-2 py-1 rounded bg-slate-950 border border-slate-700 text-slate-200 disabled:opacity-80"
                    >
                      <option value="ABOVE">Above HP</option>
                      <option value="ON">On HP</option>
                      <option value="BELOW">Below HP</option>
                    </select>
                    <input
                      value={params.aHpRelation === 'ON' ? '0' : params.aDistHp}
                      placeholder="mm"
                      disabled={!editingParams || params.aHpRelation === 'ON'}
                      onChange={(e) => setParams((p) => ({ ...p, aDistHp: e.target.value }))}
                      className="w-full px-2 py-1 rounded bg-slate-950 border border-slate-700 font-mono text-white placeholder:text-amber-400/70 disabled:opacity-80"
                    />
                  </div>
                </label>

                <label className="flex flex-col gap-0.5 col-span-2">
                  <span className="text-[10px] text-slate-400">End {params.startPoint || 'A'} — VP</span>
                  <div className="flex gap-1">
                    <select
                      disabled={!editingParams}
                      value={params.aVpRelation}
                      onChange={(e) => setParams((p) => ({ ...p, aVpRelation: e.target.value as VpRelation }))}
                      className="px-2 py-1 rounded bg-slate-950 border border-slate-700 text-slate-200 disabled:opacity-80"
                    >
                      <option value="IN_FRONT">In front</option>
                      <option value="ON">On VP</option>
                      <option value="BEHIND">Behind</option>
                    </select>
                    <input
                      value={params.aVpRelation === 'ON' ? '0' : params.aDistVp}
                      placeholder="mm"
                      disabled={!editingParams || params.aVpRelation === 'ON'}
                      onChange={(e) => setParams((p) => ({ ...p, aDistVp: e.target.value }))}
                      className="w-full px-2 py-1 rounded bg-slate-950 border border-slate-700 font-mono text-white placeholder:text-amber-400/70 disabled:opacity-80"
                    />
                  </div>
                </label>

                {editingParams && (
                  <>
                    <label className="flex flex-col gap-0.5">
                      <span className="text-[10px] text-slate-400">FV Length (mm)</span>
                      <input
                        value={params.frontViewLength}
                        placeholder="Optional"
                        onChange={(e) => setParams((p) => ({ ...p, frontViewLength: e.target.value }))}
                        className="w-full px-2 py-1 rounded bg-slate-950 border border-slate-700 font-mono text-slate-200"
                      />
                    </label>
                    <label className="flex flex-col gap-0.5">
                      <span className="text-[10px] text-slate-400">TV Length (mm)</span>
                      <input
                        value={params.topViewLength}
                        placeholder="Optional"
                        onChange={(e) => setParams((p) => ({ ...p, topViewLength: e.target.value }))}
                        className="w-full px-2 py-1 rounded bg-slate-950 border border-slate-700 font-mono text-slate-200"
                      />
                    </label>
                    <label className="flex flex-col gap-0.5">
                      <span className="text-[10px] text-slate-400">DEP (mm)</span>
                      <input
                        value={params.dep}
                        placeholder="Optional"
                        onChange={(e) => setParams((p) => ({ ...p, dep: e.target.value }))}
                        className="w-full px-2 py-1 rounded bg-slate-950 border border-slate-700 font-mono text-slate-200"
                      />
                    </label>
                    <label className="flex flex-col gap-0.5">
                      <span className="text-[10px] text-slate-400">End {params.endPoint || 'B'} HP (mm)</span>
                      <input
                        value={params.bDistHp}
                        placeholder="Optional"
                        onChange={(e) => setParams((p) => ({ ...p, bDistHp: e.target.value }))}
                        className="w-full px-2 py-1 rounded bg-slate-950 border border-slate-700 font-mono text-slate-200"
                      />
                    </label>
                  </>
                )}
              </div>
            )}

            {params.topic === 'POINT' && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px]">
                <label className="flex flex-col gap-0.5">
                  <span className="text-[10px] text-slate-400">Point Name</span>
                  <input
                    value={params.pointName}
                    disabled={!editingParams}
                    onChange={(e) => setParams((p) => ({ ...p, pointName: e.target.value }))}
                    className="px-2 py-1 rounded bg-slate-950 border border-slate-700 font-mono text-white disabled:opacity-80"
                  />
                </label>
                <label className="flex flex-col gap-0.5">
                  <span className="text-[10px] text-slate-400">HP Position</span>
                  <div className="flex gap-1">
                    <select
                      disabled={!editingParams}
                      value={params.aHpRelation}
                      onChange={(e) => setParams((p) => ({ ...p, aHpRelation: e.target.value as HpRelation }))}
                      className="px-2 py-1 rounded bg-slate-950 border border-slate-700 text-slate-200 disabled:opacity-80"
                    >
                      <option value="ABOVE">Above</option>
                      <option value="ON">On</option>
                      <option value="BELOW">Below</option>
                    </select>
                    <input
                      value={params.aHpRelation === 'ON' ? '0' : params.aDistHp}
                      placeholder="mm"
                      disabled={!editingParams || params.aHpRelation === 'ON'}
                      onChange={(e) => setParams((p) => ({ ...p, aDistHp: e.target.value }))}
                      className="w-full px-2 py-1 rounded bg-slate-950 border border-slate-700 font-mono text-white disabled:opacity-80"
                    />
                  </div>
                </label>
                <label className="flex flex-col gap-0.5">
                  <span className="text-[10px] text-slate-400">VP Position</span>
                  <div className="flex gap-1">
                    <select
                      disabled={!editingParams}
                      value={params.aVpRelation}
                      onChange={(e) => setParams((p) => ({ ...p, aVpRelation: e.target.value as VpRelation }))}
                      className="px-2 py-1 rounded bg-slate-950 border border-slate-700 text-slate-200 disabled:opacity-80"
                    >
                      <option value="IN_FRONT">In front</option>
                      <option value="ON">On</option>
                      <option value="BEHIND">Behind</option>
                    </select>
                    <input
                      value={params.aVpRelation === 'ON' ? '0' : params.aDistVp}
                      placeholder="mm"
                      disabled={!editingParams || params.aVpRelation === 'ON'}
                      onChange={(e) => setParams((p) => ({ ...p, aDistVp: e.target.value }))}
                      className="w-full px-2 py-1 rounded bg-slate-950 border border-slate-700 font-mono text-white disabled:opacity-80"
                    />
                  </div>
                </label>
              </div>
            )}

            {params.topic === 'PLANE' && (
              <p className="text-[11px] text-indigo-200 leading-relaxed">
                Detected as a Plane (Lamina) question. Confirming will parse the full statement directly with
                Capybara&apos;s Plane Projection engine.
              </p>
            )}

            {params.topic === 'SOLID' && (
              <p className="text-[11px] text-amber-300 leading-relaxed">
                Detected as a Projection of Solids question. Solids solving is not yet enabled in Capybara.
              </p>
            )}

            {missingParameters.length > 0 && (
              <div className="mt-1 p-2 rounded-lg bg-slate-950/80 border border-amber-500/30">
                <span className="text-[10px] font-bold text-amber-300 block mb-1">
                  Missing Parameters (not fabricated)
                </span>
                <ul className="list-disc list-inside text-[11px] text-amber-200/90 space-y-0.5">
                  {missingParameters.map((item, idx) => (
                    <li key={idx}>{item}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          {/* Section C: Uncertainty Alerts */}
          {uncertainties.length > 0 && (
            <div className="p-3 rounded-lg bg-amber-950/35 border border-amber-500/40 flex flex-col gap-1.5">
              <span className="text-[11px] font-bold text-amber-300 flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5" />
                Section C — Items to Double-Check
              </span>
              {uncertainties.map((u, idx) => (
                <div key={idx} className="text-[11px] text-amber-100/90 flex items-start gap-1.5">
                  <HelpCircle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                  <div>
                    <span className="font-semibold text-amber-300">{u.field}</span>
                    {u.heard_value ? ` (“${u.heard_value}”)` : ''}: {u.reason}{' '}
                    <span className="text-amber-200">{u.question}</span>
                  </div>
                </div>
              ))}
            </div>
          )}

          {solveError && (
            <div className="p-2.5 rounded-lg bg-rose-950/50 border border-rose-500/40 text-[11px] text-rose-200 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{solveError}</span>
            </div>
          )}

          {/* Section D: Confirmation Actions */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => transcriptRef.current?.focus()}
                className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] text-slate-200 font-medium flex items-center gap-1 cursor-pointer"
              >
                <Edit3 className="w-3 h-3" />
                Edit Transcription
              </button>
              <button
                type="button"
                onClick={() => {
                  setEditingParams(true);
                  paramsSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                }}
                className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] text-slate-200 font-medium flex items-center gap-1 cursor-pointer"
              >
                <SlidersHorizontal className="w-3 h-3" />
                Correct Parameters
              </button>
              <button
                type="button"
                onClick={handleReset}
                className="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] text-slate-300 font-medium flex items-center gap-1 cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                Record Again
              </button>
            </div>

            <button
              type="button"
              onClick={handleConfirmAndSolve}
              disabled={phase === 'processing' || phase === 'solved' || params.topic === 'SOLID'}
              className="px-4 py-1.5 rounded-lg bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-500 hover:to-purple-500 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5 shadow-md shadow-indigo-500/25 cursor-pointer"
            >
              {phase === 'processing' ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Processing…</span>
                </>
              ) : phase === 'solved' ? (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Solved!</span>
                </>
              ) : (
                <>
                  <span>Confirm &amp; Solve</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </>
              )}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
