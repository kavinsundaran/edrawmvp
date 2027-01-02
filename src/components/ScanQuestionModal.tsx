/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useRef, useEffect } from 'react';
import { apiUrl, solveLineFromImage } from '../services/api';
import {
  LineSolveRequestController,
  createIdleLineSolveState,
  createLoadingLineSolveState,
  mapSolveLineResultToViewState,
  shouldUseLinesPipelineRoute,
  type LineSolveAppliedPayload,
  type LineSolveViewState,
} from '../utils/lineSolveFromImageState';
import {
  Sparkles,
  Camera,
  FileText,
  Upload,
  CheckCircle2,
  AlertCircle,
  X,
  BookOpen,
  Zap,
  Loader2,
  Image as ImageIcon,
  Check,
  Info,
  Layers,
  HelpCircle,
  Mic,
  RotateCcw,
  Play,
} from 'lucide-react';
import { AudioQuestionInput } from './AudioQuestionInput';
import { PointInput, HpRelation, VpRelation } from '../types/projection';
import { LineProblemInput, TargetQuadrantB, LineInputMode, ComputedLine } from '../types/lines';
import { PlaneProblemInput, ComputedPlane } from '../types/planes';
import {
  parseTextToNormalizedModel,
  solveNormalizedModel,
  normalizeMasterOcrText,
} from '../utils/straightLineMasterSolver';
import {
  NormalizedConstraintModel,
  MasterValidationStatus,
} from '../types/masterLines';
import { buildLineParameterPreview } from '../utils/straightLineParameterPreview';
import {
  isPlaneQuestionText,
  parsePlaneQuestion,
  PLANE_PRESET_PROBLEMS,
} from '../utils/planeQuestionParser';
import { computePlaneProjection } from '../utils/planesGeometryEngine';

export interface ExtractedQuestionSchema {
  line_name: string;
  start_point: string;
  end_point: string;
  true_length_mm: number | null;
  p_above_hp_mm: number | null;
  p_in_front_of_vp_mm: number | null;
  q_above_hp_mm: number | null;
  q_in_front_of_vp_mm: number | null;
  theta_hp_deg: number | null;
  phi_vp_deg: number | null;
  alpha_apparent_fv_deg: number | null;
  beta_apparent_tv_deg: number | null;
  front_view_length_mm: number | null;
  top_view_length_mm: number | null;
  dep_projector_distance_mm: number | null;
  is_parallel_to_hp: boolean;
  is_parallel_to_vp: boolean;
  is_perpendicular_to_hp: boolean;
  is_perpendicular_to_vp: boolean;
  transcribed_question?: string;
  heading?: string;
}

export interface ParsedPointResult {
  type: 'POINT';
  name: string;
  hpRelation: HpRelation;
  distanceHp: number;
  vpRelation: VpRelation;
  distanceVp: number;
  isHidden: boolean;
  explanation?: string;
}

export interface ParsedLineResult {
  type: 'LINE';
  nameA: string;
  nameB: string;
  trueLength: number;
  thetaDeg: number;
  phiDeg: number;
  orientation?: string;
  endA: {
    name?: string;
    hpRelation: HpRelation;
    distanceHp: number;
    vpRelation: VpRelation;
    distanceVp: number;
  };
  endB?: {
    name?: string;
    hpRelation: HpRelation;
    distanceHp: number;
    vpRelation: VpRelation;
    distanceVp: number;
  };
  mode: LineInputMode;
  frontViewLength?: number;
  topViewLength?: number;
  dep?: number;
  targetQuadrantB?: TargetQuadrantB;
  hiddenA?: boolean;
  hiddenB?: boolean;
  topViewLabel?: string;
  frontViewLabelA?: string;
  frontViewLabelB?: string;
  explanation?: string;
}

export interface ParsedPlaneResult {
  type: 'PLANE';
  planeInput: PlaneProblemInput;
  computed: ComputedPlane;
  extractedNotes: string[];
  warnings: string[];
  missingFields: string[];
  explanation?: string;
}

export type ParsedQuestionResult = ParsedPointResult | ParsedLineResult | ParsedPlaneResult;

interface ScanQuestionModalProps {
  isOpen: boolean;
  onClose: () => void;
  onApplyPoint: (point: PointInput) => void;
  onApplyLine: (lineInput: LineProblemInput) => void;
  onApplySolvedLine?: (payload: LineSolveAppliedPayload) => void;
  onApplyPlane?: (planeInput: PlaneProblemInput) => void;
  isDark?: boolean;
  initialTopic?: 'points' | 'lines' | 'planes';
}

const SAMPLE_TEXTBOOK_QUESTIONS = [
  {
    title: 'Perpendicular to HP and Parallel to VP (Classroom Problem)',
    topic: 'lines' as const,
    text: 'A Line AB 25mm is parallel to the VP and perpendicular to the HP. Point A is 35mm above the HP and 20mm in front of the VP. B is 10 mm above the HP. Draw its projections.',
  },
  {
    title: 'Parallel to HP and Inclined to VP (Standard Heading)',
    topic: 'lines' as const,
    text: 'A Line PQ 70mm long is parallel to the HP and inclined at 30° to the VP. Point P is 25mm above the HP and 20mm in front of the VP. Draw its projections.',
  },
  {
    title: 'Parallel to VP and Inclined to HP',
    topic: 'lines' as const,
    text: 'A line CD 80 mm long is parallel to the VP and inclined at 45° to the HP. End C is in the HP and 30 mm in front of the VP. Draw its front view and top view.',
  },
  {
    title: 'Line Inclined to Both Planes (N.D. Bhatt Classic)',
    topic: 'lines' as const,
    text: 'A line AB 80 mm long is inclined at 30° to the HP and 45° to the VP. Its end A is 20 mm above HP and 30 mm in front of VP. Draw its projections.',
  },
  {
    title: 'Line Parallel to Both Planes',
    topic: 'lines' as const,
    text: 'A straight line EF 75 mm long is parallel to both HP and VP. It is 30 mm above HP and 40 mm in front of VP. Draw its projections.',
  },
  {
    title: 'Point in 1st Quadrant (Classic)',
    topic: 'points' as const,
    text: 'A point A is 30 mm above HP and 40 mm in front of VP. Draw its orthographic projections and state its quadrant.',
  },
  {
    title: 'Point on HP, Behind VP (Boundary Condition)',
    topic: 'points' as const,
    text: 'A point B is in the HP and 35 mm behind the VP. Draw its front and top views.',
  },
  {
    title: 'Point on Both Planes (Ground Line)',
    topic: 'points' as const,
    text: 'A point P lies in both HP and VP. Determine the position of its projections with respect to XY line.',
  },
  {
    title: 'Square Lamina Inclined to HP & VP Edge',
    topic: 'planes' as const,
    text: PLANE_PRESET_PROBLEMS[4].questionText,
  },
  {
    title: 'Hexagon Resting on Corner on HP',
    topic: 'planes' as const,
    text: PLANE_PRESET_PROBLEMS[8].questionText,
  },
  {
    title: 'Circular Lamina Inclined to HP & VP',
    topic: 'planes' as const,
    text: PLANE_PRESET_PROBLEMS[10].questionText,
  },
];

type AppliedPayload =
  | { kind: 'LINE'; input: LineProblemInput; label: string }
  | { kind: 'SOLVED_LINE'; payload: LineSolveAppliedPayload; label: string }
  | { kind: 'POINT'; input: PointInput; label: string }
  | { kind: 'PLANE'; input: PlaneProblemInput; label: string };

function buildParsedLineFromCandidate(cand: ComputedLine): ParsedLineResult {
  return {
    type: 'LINE',
    nameA: cand.nameA,
    nameB: cand.nameB,
    trueLength: cand.trueLength,
    thetaDeg: cand.thetaDeg,
    phiDeg: cand.phiDeg,
    orientation: cand.orientation,
    endA: {
      name: cand.nameA,
      hpRelation: cand.input.endA.hpRelation,
      distanceHp: cand.input.endA.distanceHp,
      vpRelation: cand.input.endA.vpRelation,
      distanceVp: cand.input.endA.distanceVp,
    },
    endB: {
      name: cand.nameB,
      hpRelation: cand.input.endB.hpRelation,
      distanceHp: cand.input.endB.distanceHp,
      vpRelation: cand.input.endB.vpRelation,
      distanceVp: cand.input.endB.distanceVp,
    },
    mode: cand.input.mode,
    dep: cand.dep,
    frontViewLength: cand.frontViewLength,
    topViewLength: cand.topViewLength,
    explanation: cand.orientationDesc,
  };
}

export const ScanQuestionModal: React.FC<ScanQuestionModalProps> = ({
  isOpen,
  onClose,
  onApplyPoint,
  onApplyLine,
  onApplySolvedLine,
  onApplyPlane,
  isDark = false,
  initialTopic = 'lines',
}) => {
  const [activeTab, setActiveTab] = useState<'upload' | 'camera' | 'audio' | 'text' | 'samples'>('upload');
  const [questionText, setQuestionText] = useState('');
  const [selectedImage, setSelectedImage] = useState<string | null>(null);
  const [selectedImageMime, setSelectedImageMime] = useState<string>('image/jpeg');
  const [parsedResult, setParsedResult] = useState<ParsedQuestionResult | null>(null);
  const [normalizedModel, setNormalizedModel] = useState<NormalizedConstraintModel | null>(null);
  const [lineSolveState, setLineSolveState] = useState<LineSolveViewState>(createIdleLineSolveState);
  const [candidateSolutions, setCandidateSolutions] = useState<ComputedLine[]>([]);
  const [selectedCandidateIndex, setSelectedCandidateIndex] = useState<number>(0);
  const [appliedPayload, setAppliedPayload] = useState<AppliedPayload | null>(null);
  const [extractedSchema, setExtractedSchema] = useState<ExtractedQuestionSchema | null>(null);
  const [appliedNotification, setAppliedNotification] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);

  const lineRequestControllerRef = useRef<LineSolveRequestController>(new LineSolveRequestController());
  const useLinesPipeline = shouldUseLinesPipelineRoute(initialTopic, Boolean(onApplySolvedLine));

  // Camera state & graceful fallback
  const [isCameraActive, setIsCameraActive] = useState(false);
  const [cameraPermissionError, setCameraPermissionError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const nativeCameraInputRef = useRef<HTMLInputElement | null>(null);

  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    setIsCameraActive(false);
  };

  useEffect(() => {
    const controller = lineRequestControllerRef.current;
    return () => {
      controller.cancel();
      stopCamera();
    };
  }, []);

  useEffect(() => {
    if (!isOpen) {
      lineRequestControllerRef.current.cancel();
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const resetExtractionState = () => {
    setParsedResult(null);
    setNormalizedModel(null);
    setLineSolveState(createIdleLineSolveState());
    setCandidateSolutions([]);
    setSelectedCandidateIndex(0);
    setAppliedPayload(null);
    setAppliedNotification(false);
    setExtractedSchema(null);
    setScanError(null);
  };

  const parsePlaneText = (text: string) => {
    const extraction = parsePlaneQuestion(text);
    const computed = computePlaneProjection(extraction.input);
    setNormalizedModel(null);
    setCandidateSolutions([]);
    setSelectedCandidateIndex(0);
    setAppliedPayload(null);
    setAppliedNotification(false);
    setExtractedSchema(null);
    setParsedResult({
      type: 'PLANE',
      planeInput: extraction.input,
      computed,
      extractedNotes: extraction.extractedNotes,
      warnings: extraction.warnings,
      missingFields: extraction.missingFields,
      explanation: `${computed.summary.shapeName} · ${computed.summary.orientationCategory} · θ=${computed.summary.effectiveThetaDeg}°, φ=${computed.summary.effectivePhiDeg}°`,
    });
  };

  /**
   * Deterministic Master Solver parser connecting straightLineMasterSolver & planesGeometryEngine
   */
  const parseWithMasterSolver = (
    text: string,
    source: 'CLIPBOARD' | 'OCR' | 'SAMPLE' = 'CLIPBOARD'
  ) => {
    const cleanText = normalizeMasterOcrText(text.trim());
    if (!cleanText || cleanText.length < 6) {
      resetExtractionState();
      return;
    }

    setScanError(null);
    setAppliedPayload(null);
    setAppliedNotification(false);
    setExtractedSchema(null);

    if (isPlaneQuestionText(cleanText)) {
      parsePlaneText(cleanText);
      return;
    }

    const model = parseTextToNormalizedModel(cleanText, source);
    const solution = solveNormalizedModel(model);
    const candidates = Array.isArray(solution.candidate_solutions)
      ? solution.candidate_solutions
      : [];
    setNormalizedModel(solution);
    setCandidateSolutions(candidates);
    setSelectedCandidateIndex(0);

    if (candidates.length > 0) {
      setParsedResult(buildParsedLineFromCandidate(candidates[0]));
    } else {
      setParsedResult(null);
    }
  };

  /**
   * Process uploaded image:
   * - Straight-line workspace (`initialTopic === 'lines'` with `onApplySolvedLine`)
   *   routes through `POST /api/lines/solve-from-image` with abort & stale-response guards.
   * - Points, Planes, and global modal calls preserve the existing `/api/scan-question` route.
   */
  const processImageOcr = async (dataUrl: string, mimeType = 'image/jpeg') => {
    const requestController = lineRequestControllerRef.current;
    const req = requestController.begin();
    setIsScanning(true);
    resetExtractionState();

    if (useLinesPipeline) {
      setLineSolveState(createLoadingLineSolveState());
      try {
        const result = await solveLineFromImage(
          { imageBase64: dataUrl, mimeType },
          { signal: req.signal },
        );
        if (!req.isCurrent() || result.kind === 'aborted') {
          return;
        }
        const nextState = mapSolveLineResultToViewState(result);
        if (!nextState) {
          return;
        }
        setLineSolveState(nextState);
        if (nextState.ocrText) {
          setQuestionText(nextState.ocrText);
        }
        if (nextState.status === 'error') {
          setScanError(nextState.summary);
        }
      } catch (err: any) {
        if (!req.isCurrent()) {
          return;
        }
        const message =
          err?.message ||
          'Unable to solve this straight-line problem image. Please upload a sharper image, rescan, or enter the question text.';
        setScanError(message);
        setLineSolveState({
          ...createIdleLineSolveState(),
          status: 'error',
          headline: 'Solve Request Failed',
          summary: message,
          errors: [message],
          errorInfo: {
            stage: 'internal',
            errorCode: 'UNEXPECTED_ERROR',
            message,
            httpStatus: 0,
          },
        });
      } finally {
        requestController.finish(req.requestId);
        if (requestController.isCurrent(req.requestId)) {
          setIsScanning(false);
        }
      }
      return;
    }

    try {
      const res = await fetch(apiUrl('/api/scan-question'), {
        signal: req.signal,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: dataUrl,
          mimeType,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || `Server returned status ${res.status}`);
      }
      if (data.success) {
        const text = typeof data.rawText === 'string' ? data.rawText : '';
        setQuestionText(text);

        if (data.topic === 'PLANE' || isPlaneQuestionText(text)) {
          parsePlaneText(text);
          if (data.extractedSchema) {
            setExtractedSchema(data.extractedSchema);
          }
        } else if (data.topic === 'POINT' && data.parsed && data.parsed.type === 'POINT') {
          setNormalizedModel(null);
          setCandidateSolutions([]);
          setSelectedCandidateIndex(0);
          setParsedResult(data.parsed as ParsedPointResult);
          if (data.extractedSchema) {
            setExtractedSchema(data.extractedSchema);
          }
        } else {
          const baseModel =
            data.normalizedModel || parseTextToNormalizedModel(normalizeMasterOcrText(text), 'OCR');
          const solution: NormalizedConstraintModel =
            data.solution && typeof data.solution === 'object'
              ? { ...baseModel, ...data.solution }
              : solveNormalizedModel(baseModel);
          const candidates = Array.isArray(solution.candidate_solutions)
            ? solution.candidate_solutions
            : [];
          setNormalizedModel(solution);
          setCandidateSolutions(candidates);
          setSelectedCandidateIndex(0);

          if (candidates.length > 0) {
            setParsedResult(buildParsedLineFromCandidate(candidates[0]));
          } else {
            setParsedResult(null);
          }
          if (data.extractedSchema) {
            setExtractedSchema(data.extractedSchema);
          }
        }
      } else {
        throw new Error(data.error || 'Failed to extract drawing values');
      }
    } catch (err: any) {
      if (!req.isCurrent() || err?.name === 'AbortError') {
        return;
      }
      console.warn('Server OCR error:', err);
      setScanError(
        err?.message ||
          'Unable to recognize text from this photo. Please upload a sharper image, rescan, or type the question directly.'
      );
    } finally {
      requestController.finish(req.requestId);
      if (requestController.isCurrent(req.requestId)) {
        setIsScanning(false);
      }
    }
  };

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const mime = file.type || 'image/jpeg';
    // Reset previous question state completely so no stale values display
    setQuestionText('');
    resetExtractionState();
    setSelectedImageMime(mime);

    const reader = new FileReader();
    reader.onload = (event) => {
      const dataUrl = event.target?.result as string;
      setSelectedImage(dataUrl);
      processImageOcr(dataUrl, mime);
    };
    reader.readAsDataURL(file);
  };

  const handleRescanImage = () => {
    if (!selectedImage || isScanning) return;
    setQuestionText('');
    processImageOcr(selectedImage, selectedImageMime);
  };

  // Safe Camera Start Handler with Permission Handling
  const startCamera = async () => {
    setCameraPermissionError(null);
    try {
      if (!navigator?.mediaDevices?.getUserMedia) {
        setCameraPermissionError('Camera is not directly supported in this browser window. Please upload a photo or use the system camera file picker below.');
        setIsCameraActive(false);
        return;
      }

      setIsCameraActive(true);
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.play();
      }
    } catch (err: any) {
      console.warn('Camera access unavailable:', err?.message || err);
      setIsCameraActive(false);
      setCameraPermissionError(
        'Camera permission was not granted by your browser or is restricted in this frame. You can snap a photo with your device camera using the button below or upload an image.'
      );
    }
  };



  const capturePhoto = () => {
    if (!videoRef.current) return;
    const canvas = document.createElement('canvas');
    canvas.width = videoRef.current.videoWidth || 640;
    canvas.height = videoRef.current.videoHeight || 480;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(videoRef.current, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.92);

    // Reset old state immediately
    setQuestionText('');
    resetExtractionState();
    setSelectedImageMime('image/jpeg');

    setSelectedImage(dataUrl);
    stopCamera();
    setActiveTab('upload');
    processImageOcr(dataUrl, 'image/jpeg');
  };

  const handleTextChange = (val: string) => {
    lineRequestControllerRef.current.cancel();
    setIsScanning(false);
    setLineSolveState(createIdleLineSolveState());
    setQuestionText(val);
    parseWithMasterSolver(val, 'CLIPBOARD');
  };

  const handleSelectSample = (sample: typeof SAMPLE_TEXTBOOK_QUESTIONS[0]) => {
    lineRequestControllerRef.current.cancel();
    setIsScanning(false);
    setLineSolveState(createIdleLineSolveState());
    setQuestionText(sample.text);
    parseWithMasterSolver(sample.text, 'SAMPLE');
    setActiveTab('text');
  };

  const handleSelectCandidate = (idx: number) => {
    if (idx < 0 || idx >= candidateSolutions.length) return;
    setSelectedCandidateIndex(idx);
    setAppliedPayload(null);
    setAppliedNotification(false);
    setParsedResult(buildParsedLineFromCandidate(candidateSolutions[idx]));
  };

  const selectedCandidate =
    candidateSolutions.length > 0
      ? candidateSolutions[selectedCandidateIndex] || candidateSolutions[0]
      : null;

  const linePreview = normalizedModel
    ? buildLineParameterPreview(normalizedModel, selectedCandidate)
    : null;

  const hasActiveLineSolveResult =
    lineSolveState.status !== 'idle' &&
    lineSolveState.status !== 'loading' &&
    lineSolveState.status !== 'error';

  const canApplyCurrent = Boolean(
    !isScanning &&
      (hasActiveLineSolveResult
        ? lineSolveState.drawingReady && lineSolveState.computedLine !== null
        : normalizedModel
        ? linePreview?.canApply
        : parsedResult?.type === 'POINT'
        ? true
        : parsedResult?.type === 'PLANE'
        ? parsedResult.computed.isValid
        : false)
  );

  const canPlotApplied = Boolean(!isScanning && appliedPayload !== null);

  const footerBlockReason = (() => {
    if (isScanning) return 'Scanning and validating problem...';
    if (appliedPayload) return `Applied ${appliedPayload.label}. Ready to plot.`;
    if (scanError) return 'Resolve the scan error before applying.';
    if (hasActiveLineSolveResult) {
      if (lineSolveState.drawingReady && lineSolveState.computedLine) {
        return lineSolveState.isSolutionIncomplete
          ? 'Drawing ready (solution incomplete). Click Apply to lock geometry, then Plot.'
          : 'Click Apply to lock validated Python geometry, then Plot.';
      }
      return lineSolveState.headline || 'Geometry is not ready to plot.';
    }
    if (normalizedModel && linePreview && !linePreview.canApply) {
      return linePreview.blockReason;
    }
    if (parsedResult?.type === 'PLANE' && !parsedResult.computed.isValid) {
      return parsedResult.computed.validationMessages[0] || 'Plane constraints are invalid or incomplete.';
    }
    if (!normalizedModel && !parsedResult) {
      return 'Upload an image, paste text, or pick a curated problem.';
    }
    return 'Click Apply to lock verified parameters, then Plot.';
  })();

  const handleApply = () => {
    if (!canApplyCurrent) return;

    if (hasActiveLineSolveResult && lineSolveState.drawingReady && lineSolveState.computedLine) {
      setAppliedPayload({
        kind: 'SOLVED_LINE',
        payload: {
          computedLine: lineSolveState.computedLine,
          viewState: lineSolveState,
        },
        label: `Line ${lineSolveState.computedLine.nameA}${lineSolveState.computedLine.nameB}`,
      });
      setAppliedNotification(true);
      return;
    }

    if (normalizedModel && linePreview?.canApply && selectedCandidate) {
      setAppliedPayload({
        kind: 'LINE',
        input: selectedCandidate.input,
        label: `Line ${selectedCandidate.nameA}${selectedCandidate.nameB}`,
      });
      setAppliedNotification(true);
      return;
    }

    if (parsedResult?.type === 'PLANE' && parsedResult.computed.isValid) {
      setAppliedPayload({
        kind: 'PLANE',
        input: parsedResult.planeInput,
        label: `Plane (${parsedResult.computed.summary.shapeName})`,
      });
      setAppliedNotification(true);
      return;
    }

    if (parsedResult?.type === 'POINT') {
      const pointInput: PointInput = {
        id: `scanned-${Date.now()}`,
        name: parsedResult.name,
        color: '#2563eb',
        hpRelation: parsedResult.hpRelation,
        distanceHp: parsedResult.distanceHp,
        vpRelation: parsedResult.vpRelation,
        distanceVp: parsedResult.distanceVp,
        x: 0,
        showOptionalX: false,
        isHidden: parsedResult.isHidden,
      };
      setAppliedPayload({
        kind: 'POINT',
        input: pointInput,
        label: `Point ${parsedResult.name}`,
      });
      setAppliedNotification(true);
    }
  };

  const handlePlot = () => {
    if (!appliedPayload || isScanning) return;

    if (appliedPayload.kind === 'SOLVED_LINE' && onApplySolvedLine) {
      onApplySolvedLine(appliedPayload.payload);
    } else if (appliedPayload.kind === 'LINE') {
      onApplyLine(appliedPayload.input);
    } else if (appliedPayload.kind === 'POINT') {
      onApplyPoint(appliedPayload.input);
    } else if (appliedPayload.kind === 'PLANE' && onApplyPlane) {
      onApplyPlane(appliedPayload.input);
    }

    lineRequestControllerRef.current.cancel();
    stopCamera();
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-950/75 backdrop-blur-sm animate-in fade-in duration-150">
      <div className="relative w-full max-w-3xl bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden flex flex-col max-h-[92dvh] min-h-0">
        {/* Header */}
        <div className="shrink-0 flex items-center justify-between px-4 sm:px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/70">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-blue-600 via-indigo-600 to-purple-600 flex items-center justify-center text-white shadow-md shadow-indigo-500/20">
              <Sparkles className="w-4 h-4" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-bold text-sm text-slate-900 dark:text-slate-100">
                  Engineering Graphics Problem Parser
                </h3>
                <span className="px-1.5 py-0.5 text-[9px] font-mono font-bold bg-indigo-100 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300 rounded border border-indigo-200 dark:border-indigo-800">
                  First-Angle Orthographic
                </span>
                <span className="px-1.5 py-0.5 text-[9px] font-semibold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300 rounded border border-emerald-200 dark:border-emerald-800">
                  OCR.space + Audio
                </span>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Extract True Length, inclinations, and end positions directly from problem statements
              </p>
            </div>
          </div>
          <button
            onClick={() => {
              stopCamera();
              onClose();
            }}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="shrink-0 flex items-center gap-1 px-4 sm:px-5 pt-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/40 dark:bg-slate-900/40 text-xs overflow-x-auto">
          <button
            onClick={() => {
              stopCamera();
              setActiveTab('upload');
            }}
            className={`px-3 py-2 border-b-2 font-medium flex items-center gap-1.5 transition cursor-pointer shrink-0 ${
              activeTab === 'upload'
                ? 'border-blue-600 text-blue-600 dark:text-blue-400 font-bold'
                : 'border-transparent text-slate-500 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Image Input</span>
          </button>
          <button
            onClick={() => {
              setActiveTab('camera');
              startCamera();
            }}
            className={`px-3 py-2 border-b-2 font-medium flex items-center gap-1.5 transition cursor-pointer shrink-0 ${
              activeTab === 'camera'
                ? 'border-blue-600 text-blue-600 dark:text-blue-400 font-bold'
                : 'border-transparent text-slate-500 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <Camera className="w-3.5 h-3.5" />
            <span>Live Camera</span>
          </button>
          <button
            onClick={() => {
              stopCamera();
              setActiveTab('audio');
            }}
            className={`px-3 py-2 border-b-2 font-medium flex items-center gap-1.5 transition cursor-pointer shrink-0 ${
              activeTab === 'audio'
                ? 'border-purple-600 text-purple-600 dark:text-purple-400 font-bold'
                : 'border-transparent text-slate-500 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <Mic className="w-3.5 h-3.5" />
            <span>Audio Input</span>
          </button>
          <button
            onClick={() => {
              stopCamera();
              setActiveTab('text');
            }}
            className={`px-3 py-2 border-b-2 font-medium flex items-center gap-1.5 transition cursor-pointer shrink-0 ${
              activeTab === 'text'
                ? 'border-blue-600 text-blue-600 dark:text-blue-400 font-bold'
                : 'border-transparent text-slate-500 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <FileText className="w-3.5 h-3.5" />
            <span>Text Input</span>
          </button>
          <button
            onClick={() => {
              stopCamera();
              setActiveTab('samples');
            }}
            className={`px-3 py-2 border-b-2 font-medium flex items-center gap-1.5 transition cursor-pointer shrink-0 ${
              activeTab === 'samples'
                ? 'border-blue-600 text-blue-600 dark:text-blue-400 font-bold'
                : 'border-transparent text-slate-500 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>Curated Problems</span>
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-4 sm:p-5 overflow-y-auto flex-1 min-h-0 flex flex-col gap-4 text-xs">
          {/* Tab: Upload Photo */}
          {activeTab === 'upload' && (
            <div className="flex flex-col gap-3">
              <div
                onClick={() => fileInputRef.current?.click()}
                className="border-2 border-dashed border-slate-300 dark:border-slate-700 hover:border-blue-500 dark:hover:border-blue-400 rounded-xl p-5 flex flex-col items-center justify-center text-center gap-2 cursor-pointer transition bg-slate-50/50 dark:bg-slate-800/20"
              >
                <input
                  type="file"
                  ref={fileInputRef}
                  onChange={handleImageUpload}
                  accept="image/*"
                  className="hidden"
                />
                <div className="w-10 h-10 rounded-full bg-blue-50 dark:bg-blue-950 flex items-center justify-center text-blue-600 dark:text-blue-400 shadow-xs">
                  <Upload className="w-5 h-5" />
                </div>
                <div>
                  <span className="font-semibold text-slate-800 dark:text-slate-200 text-sm">
                    Upload physical paper photo, textbook page, or screenshot
                  </span>
                  <p className="text-[11px] text-slate-400 mt-1">
                    Supports JPG, PNG, WEBP, or device photo capture
                  </p>
                </div>
              </div>

              {selectedImage && (
                <div className="flex flex-col gap-2 p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/40">
                  <div className="flex items-start gap-3">
                    <img
                      src={selectedImage}
                      alt="Uploaded question"
                      className="w-16 h-16 object-cover rounded-lg border border-slate-300 dark:border-slate-700 shrink-0"
                    />
                    <div className="flex-1 min-w-0">
                      <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                        <span className="text-[11px] font-bold text-slate-800 dark:text-slate-200">
                          Review / Edit Extracted Problem Statement:
                        </span>
                        <div className="flex items-center gap-2">
                          <span className="text-[10px] text-slate-400">
                            Editable before applying
                          </span>
                          <button
                            type="button"
                            onClick={handleRescanImage}
                            disabled={isScanning}
                            className="px-2 py-0.5 rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 text-[10px] font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1 cursor-pointer"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>Rescan</span>
                          </button>
                        </div>
                      </div>
                      <textarea
                        rows={3}
                        value={questionText}
                        onChange={(e) => handleTextChange(e.target.value)}
                        placeholder={isScanning ? 'Reading textbook problem image...' : 'Enter or edit extracted question text...'}
                        className="w-full p-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 font-mono text-[11px] leading-relaxed focus:outline-none focus:ring-2 focus:ring-blue-500"
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Tab: Live Camera */}
          {activeTab === 'camera' && (
            <div className="flex flex-col gap-3">
              {cameraPermissionError ? (
                <div className="p-4 rounded-xl border border-amber-200 dark:border-amber-900 bg-amber-50/60 dark:bg-amber-950/30 flex flex-col gap-3 text-slate-800 dark:text-slate-200">
                  <div className="flex items-start gap-2.5">
                    <AlertCircle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                    <div>
                      <span className="font-bold text-xs block text-amber-900 dark:text-amber-300">
                        Direct Camera Access Restricted
                      </span>
                      <p className="text-[11px] text-amber-800 dark:text-amber-400 mt-0.5 leading-relaxed">
                        {cameraPermissionError}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <input
                      type="file"
                      ref={nativeCameraInputRef}
                      onChange={handleImageUpload}
                      accept="image/*"
                      capture="environment"
                      className="hidden"
                    />
                    <button
                      onClick={() => nativeCameraInputRef.current?.click()}
                      className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-bold flex items-center gap-1.5 text-xs shadow-xs cursor-pointer"
                    >
                      <Camera className="w-3.5 h-3.5" />
                      <span>Take Photo with Device Camera</span>
                    </button>
                    <button
                      onClick={() => setActiveTab('upload')}
                      className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 text-xs font-medium cursor-pointer"
                    >
                      Upload File Instead
                    </button>
                    <button
                      onClick={startCamera}
                      className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 text-xs font-medium cursor-pointer"
                    >
                      Retry Camera
                    </button>
                  </div>
                </div>
              ) : (
                <div className="relative rounded-xl overflow-hidden bg-black aspect-video flex items-center justify-center border border-slate-700">
                  <video
                    ref={videoRef}
                    autoPlay
                    playsInline
                    muted
                    className="w-full h-full object-cover"
                  />
                  <div className="absolute inset-x-0 bottom-4 flex items-center justify-center gap-3">
                    <button
                      onClick={capturePhoto}
                      className="px-5 py-2 rounded-full bg-blue-600 hover:bg-blue-700 text-white font-bold flex items-center gap-2 shadow-lg cursor-pointer text-xs"
                    >
                      <Camera className="w-4 h-4" />
                      <span>Snap Question Photo</span>
                    </button>
                    <button
                      onClick={stopCamera}
                      className="px-3 py-2 rounded-full bg-slate-800/80 text-white text-xs hover:bg-slate-700 transition cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Tab: Audio Input */}
          {activeTab === 'audio' && (
            <AudioQuestionInput
              isActive={isOpen && activeTab === 'audio'}
              onApplyPoint={onApplyPoint}
              onApplyLine={onApplyLine}
              onApplyPlane={onApplyPlane}
              onSolved={() => {
                stopCamera();
                onClose();
              }}
            />
          )}

          {/* Tab: Type / Edit Text */}
          {activeTab === 'text' && (
            <div className="flex flex-col gap-2">
              <label className="font-semibold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                <span>Engineering Problem Statement:</span>
                <span className="text-[10px] text-slate-400 font-normal">
                  Heading, problem text, angles, and constraints
                </span>
              </label>
              <textarea
                rows={4}
                value={questionText}
                onChange={(e) => handleTextChange(e.target.value)}
                placeholder="e.g. A Line PQ 70mm long is parallel to the HP and inclined at 30° to the VP. Point P is 25mm above the HP and 20mm in front of the VP. Draw its projections."
                className="w-full p-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-mono text-xs focus:ring-2 focus:ring-blue-500 focus:outline-none leading-relaxed"
              />
            </div>
          )}

          {/* Tab: Curated Problems */}
          {activeTab === 'samples' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {SAMPLE_TEXTBOOK_QUESTIONS.map((sample, idx) => (
                <div
                  key={idx}
                  onClick={() => handleSelectSample(sample)}
                  className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/40 hover:border-blue-500 cursor-pointer transition flex flex-col gap-1.5"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-slate-800 dark:text-slate-200 text-xs line-clamp-1">
                      {sample.title}
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[9px] font-mono font-bold shrink-0 ${
                        sample.topic === 'points'
                          ? 'bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300'
                          : sample.topic === 'planes'
                          ? 'bg-purple-100 text-purple-700 dark:bg-purple-950 dark:text-purple-300'
                          : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                      }`}
                    >
                      {sample.topic.toUpperCase()}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-600 dark:text-slate-400 line-clamp-2 leading-relaxed">
                    {sample.text}
                  </p>
                </div>
              ))}
            </div>
          )}

          {/* Scanning Progress */}
          {isScanning && (
            <div className="p-4 rounded-xl border border-blue-200 dark:border-blue-900 bg-blue-50/50 dark:bg-blue-950/30 flex items-center gap-3">
              <Loader2 className="w-5 h-5 text-blue-600 dark:text-blue-400 animate-spin" />
              <div>
                <span className="font-bold text-blue-900 dark:text-blue-300 text-xs">
                  Reading Textbook Problem &amp; Extracting Geometry...
                </span>
                <p className="text-[11px] text-blue-700 dark:text-blue-400">
                  Extracting true length, inclinations, and reference plane positions.
                </p>
              </div>
            </div>
          )}

          {/* Scan Error Banner */}
          {scanError && !isScanning && (
            <div
              role="alert"
              className="p-3.5 rounded-xl border border-red-200 dark:border-red-900/70 bg-red-50/70 dark:bg-red-950/30 flex items-start justify-between gap-3 text-red-900 dark:text-red-200"
            >
              <div className="flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
                <div className="flex flex-col gap-1">
                  <span className="font-bold text-xs">
                    {lineSolveState.errorInfo ? lineSolveState.headline : 'Scan Failed'}
                  </span>
                  <p className="text-[11px] leading-relaxed">{scanError}</p>
                  {lineSolveState.errorInfo && (
                    <span className="text-[10px] font-mono text-red-700 dark:text-red-300">
                      Stage: {lineSolveState.errorInfo.stage} · Code: {lineSolveState.errorInfo.errorCode}
                      {lineSolveState.errorInfo.httpStatus > 0
                        ? ` · HTTP ${lineSolveState.errorInfo.httpStatus}`
                        : ''}
                    </span>
                  )}
                </div>
              </div>
              {selectedImage && (
                <button
                  type="button"
                  onClick={handleRescanImage}
                  className="shrink-0 px-2.5 py-1 rounded-lg border border-red-300 dark:border-red-800 bg-white dark:bg-slate-900 hover:bg-red-50 dark:hover:bg-red-950/60 text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Retry</span>
                </button>
              )}
            </div>
          )}

          {/* Python Straight-Line Pipeline Result Preview */}
          {!isScanning && hasActiveLineSolveResult && activeTab !== 'audio' && (
            <div
              data-testid="python-line-solve-preview"
              className={`p-4 rounded-xl border flex flex-col gap-3 animate-in fade-in duration-200 ${
                lineSolveState.status === 'blocked_solver'
                  ? 'border-red-200 dark:border-red-900/60 bg-red-50/30 dark:bg-red-950/20'
                  : lineSolveState.status === 'incomplete_drawing_ready' ||
                    lineSolveState.status === 'unresolved' ||
                    lineSolveState.status === 'blocked_ambiguity'
                  ? 'border-amber-200 dark:border-amber-900/60 bg-amber-50/30 dark:bg-amber-950/20'
                  : 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/40 dark:bg-emerald-950/20'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  {lineSolveState.status === 'ready' ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  ) : (
                    <AlertCircle
                      className={`w-4 h-4 shrink-0 ${
                        lineSolveState.status === 'blocked_solver'
                          ? 'text-red-600 dark:text-red-400'
                          : 'text-amber-600 dark:text-amber-400'
                      }`}
                    />
                  )}
                  <span className="font-bold text-slate-900 dark:text-slate-100 text-xs">
                    {lineSolveState.headline}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                  {lineSolveState.pipelineStatus && (
                    <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200">
                      pipeline: {lineSolveState.pipelineStatus}
                    </span>
                  )}
                  {lineSolveState.solverStatus && (
                    <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200">
                      solver: {lineSolveState.solverStatus}
                    </span>
                  )}
                  {lineSolveState.geometryStatus && (
                    <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200">
                      geometry: {lineSolveState.geometryStatus}
                    </span>
                  )}
                  <span
                    className={`px-2 py-0.5 rounded font-semibold ${
                      lineSolveState.drawingReady
                        ? 'bg-emerald-200 text-emerald-900 dark:bg-emerald-900/80 dark:text-emerald-200'
                        : 'bg-slate-200 text-slate-800 dark:bg-slate-700 dark:text-slate-200'
                    }`}
                  >
                    drawing_ready: {lineSolveState.drawingReady ? 'true' : 'false'}
                  </span>
                </div>
              </div>

              <p className="text-[11px] text-slate-700 dark:text-slate-300 leading-relaxed">
                {lineSolveState.summary}
              </p>

              {lineSolveState.drawingReady && lineSolveState.computedLine && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <div className="p-2 rounded-md border border-slate-200/80 dark:border-slate-800 bg-white/80 dark:bg-slate-900/70">
                    <span className="text-[10px] text-slate-500 block">True Length</span>
                    <span className="font-mono font-bold text-slate-900 dark:text-slate-100">
                      {lineSolveState.computedLine.trueLength.toFixed(2)} mm
                    </span>
                  </div>
                  <div className="p-2 rounded-md border border-slate-200/80 dark:border-slate-800 bg-white/80 dark:bg-slate-900/70">
                    <span className="text-[10px] text-slate-500 block">FV / TV Length</span>
                    <span className="font-mono font-bold text-slate-900 dark:text-slate-100">
                      {lineSolveState.computedLine.frontViewLength.toFixed(2)} / {lineSolveState.computedLine.topViewLength.toFixed(2)} mm
                    </span>
                  </div>
                  <div className="p-2 rounded-md border border-slate-200/80 dark:border-slate-800 bg-white/80 dark:bg-slate-900/70">
                    <span className="text-[10px] text-slate-500 block">θ (HP) / φ (VP)</span>
                    <span className="font-mono font-bold text-slate-900 dark:text-slate-100">
                      {lineSolveState.computedLine.thetaDeg.toFixed(1)}° / {lineSolveState.computedLine.phiDeg.toFixed(1)}°
                    </span>
                  </div>
                  <div className="p-2 rounded-md border border-slate-200/80 dark:border-slate-800 bg-white/80 dark:bg-slate-900/70">
                    <span className="text-[10px] text-slate-500 block">Traces (HT / VT)</span>
                    <span className="font-mono font-bold text-slate-900 dark:text-slate-100">
                      {lineSolveState.computedLine.ht.exists ? 'Finite' : 'None'} / {lineSolveState.computedLine.vt.exists ? 'Finite' : 'None'}
                    </span>
                  </div>
                </div>
              )}

              {(lineSolveState.ambiguities.length > 0 ||
                lineSolveState.errors.length > 0 ||
                lineSolveState.warnings.length > 0 ||
                lineSolveState.unresolvedRequestedOutputs.length > 0 ||
                lineSolveState.missingSupportedParameters.length > 0 ||
                lineSolveState.unmappedRequestedOutputs.length > 0) && (
                <div className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white/80 dark:bg-slate-900/60 flex flex-col gap-1.5 text-[11px]">
                  {lineSolveState.ambiguities.map((msg, i) => (
                    <div key={`amb-${i}`} className="flex items-start gap-1.5 text-amber-900 dark:text-amber-300">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>Ambiguity: {msg}</span>
                    </div>
                  ))}
                  {lineSolveState.errors.map((msg, i) => (
                    <div key={`err-${i}`} className="flex items-start gap-1.5 text-red-800 dark:text-red-300">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>{msg}</span>
                    </div>
                  ))}
                  {lineSolveState.warnings.map((msg, i) => (
                    <div key={`warn-${i}`} className="flex items-start gap-1.5 text-amber-800 dark:text-amber-300">
                      <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>{msg}</span>
                    </div>
                  ))}
                  {lineSolveState.unresolvedRequestedOutputs.length > 0 && (
                    <div className="text-slate-700 dark:text-slate-300 font-mono text-[10px]">
                      Unresolved outputs: {lineSolveState.unresolvedRequestedOutputs.join(', ')}
                    </div>
                  )}
                  {lineSolveState.missingSupportedParameters.length > 0 && (
                    <div className="text-slate-700 dark:text-slate-300 font-mono text-[10px]">
                      Missing parameters: {lineSolveState.missingSupportedParameters.join(', ')}
                    </div>
                  )}
                  {lineSolveState.unmappedRequestedOutputs.length > 0 && (
                    <div className="text-slate-700 dark:text-slate-300 font-mono text-[10px]">
                      Unmapped outputs: {lineSolveState.unmappedRequestedOutputs.join(', ')}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Parsed Result & Parameter Preview (always visible when model OR parsedResult exists) */}
          {!isScanning && (normalizedModel || parsedResult) && activeTab !== 'audio' && (
            <div
              data-testid="parameter-preview"
              className={`p-4 rounded-xl border flex flex-col gap-3 animate-in fade-in duration-200 ${
                normalizedModel?.validation_status === 'INCONSISTENT_CONSTRAINTS'
                  ? 'border-red-200 dark:border-red-900/60 bg-red-50/30 dark:bg-red-950/20'
                  : normalizedModel?.validation_status === 'UNDERDETERMINED' ||
                    normalizedModel?.validation_status === 'UNCERTAIN_OCR'
                  ? 'border-amber-200 dark:border-amber-900/60 bg-amber-50/30 dark:bg-amber-950/20'
                  : normalizedModel?.validation_status === 'MULTIPLE_SOLUTIONS'
                  ? 'border-purple-200 dark:border-purple-900/60 bg-purple-50/30 dark:bg-purple-950/20'
                  : 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/40 dark:bg-emerald-950/20'
              }`}
            >
              {/* Status Header */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  {normalizedModel?.validation_status === 'VALID' ||
                  (!normalizedModel && parsedResult?.type !== 'PLANE') ||
                  (parsedResult?.type === 'PLANE' && parsedResult.computed.isValid) ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  ) : (
                    <AlertCircle
                      className={`w-4 h-4 shrink-0 ${
                        normalizedModel?.validation_status === 'INCONSISTENT_CONSTRAINTS'
                          ? 'text-red-600 dark:text-red-400'
                          : normalizedModel?.validation_status === 'MULTIPLE_SOLUTIONS'
                          ? 'text-purple-600 dark:text-purple-400'
                          : 'text-amber-600 dark:text-amber-400'
                      }`}
                    />
                  )}
                  <span className="font-bold text-slate-900 dark:text-slate-100 text-xs">
                    {normalizedModel?.categoryTitle
                      ? normalizedModel.categoryTitle
                      : parsedResult?.type === 'PLANE'
                      ? `Plane: ${parsedResult.computed.summary.shapeName}`
                      : parsedResult?.type === 'POINT'
                      ? `Point ${parsedResult.name}`
                      : parsedResult?.type === 'LINE'
                      ? `Line ${parsedResult.nameA}${parsedResult.nameB}`
                      : 'Straight-Line Problem Analysis'}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {normalizedModel && (
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                        normalizedModel.validation_status === 'VALID'
                          ? 'bg-emerald-200 text-emerald-900 dark:bg-emerald-900/80 dark:text-emerald-200'
                          : normalizedModel.validation_status === 'INCONSISTENT_CONSTRAINTS'
                          ? 'bg-red-200 text-red-900 dark:bg-red-900/80 dark:text-red-200'
                          : normalizedModel.validation_status === 'UNDERDETERMINED'
                          ? 'bg-amber-200 text-amber-900 dark:bg-amber-900/80 dark:text-amber-200'
                          : normalizedModel.validation_status === 'UNCERTAIN_OCR'
                          ? 'bg-orange-200 text-orange-900 dark:bg-orange-900/80 dark:text-orange-200'
                          : 'bg-purple-200 text-purple-900 dark:bg-purple-900/80 dark:text-purple-200'
                      }`}
                    >
                      {normalizedModel.validation_status === 'VALID'
                        ? 'Valid'
                        : normalizedModel.validation_status === 'INCONSISTENT_CONSTRAINTS'
                        ? 'Inconsistent Constraints'
                        : normalizedModel.validation_status === 'UNDERDETERMINED'
                        ? 'Underdetermined'
                        : normalizedModel.validation_status === 'UNCERTAIN_OCR'
                        ? 'Uncertain OCR'
                        : 'Multiple Solutions'}
                    </span>
                  )}
                  {appliedPayload && (
                    <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-blue-100 text-blue-800 dark:bg-blue-900/70 dark:text-blue-200">
                      Applied — Ready to Plot
                    </span>
                  )}
                </div>
              </div>

              {/* Validation Warnings / Contradictions / Missing Constraints */}
              {normalizedModel &&
                (normalizedModel.validation_messages.length > 0 ||
                  normalizedModel.contradiction_explanation ||
                  normalizedModel.missing_constraints_explanation) && (
                  <div
                    className={`p-2.5 rounded-lg border flex flex-col gap-1 text-[11px] ${
                      normalizedModel.validation_status === 'INCONSISTENT_CONSTRAINTS'
                        ? 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900/60 text-red-900 dark:text-red-200'
                        : 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-900/60 text-amber-900 dark:text-amber-300'
                    }`}
                  >
                    {normalizedModel.validation_messages.length > 0 ? (
                      normalizedModel.validation_messages.map((msg, i) => (
                        <div key={i} className="flex items-start gap-1.5">
                          <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                          <span>{msg}</span>
                        </div>
                      ))
                    ) : (
                      <div className="flex items-start gap-1.5">
                        <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                        <span>
                          {normalizedModel.contradiction_explanation ||
                            normalizedModel.missing_constraints_explanation}
                        </span>
                      </div>
                    )}
                  </div>
                )}

              {/* Candidate Branch Selector when multiple verified placements exist */}
              {normalizedModel && candidateSolutions.length > 1 && (
                <div className="flex flex-col gap-1.5 p-2.5 rounded-lg bg-white/80 dark:bg-slate-900/70 border border-purple-200 dark:border-purple-900/60">
                  <span className="text-[11px] font-bold text-purple-900 dark:text-purple-300">
                    Select Valid Solution Branch ({candidateSolutions.length} found):
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {candidateSolutions.map((cand, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => handleSelectCandidate(idx)}
                        className={`px-2.5 py-1 rounded-md border text-[10px] font-mono transition cursor-pointer ${
                          selectedCandidateIndex === idx
                            ? 'bg-purple-600 text-white border-purple-600 font-bold'
                            : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700 hover:border-purple-400'
                        }`}
                      >
                        #{idx + 1}: {cand.nameB} ({cand.input.endB.distanceHp}mm {cand.input.endB.hpRelation}, {cand.input.endB.distanceVp}mm {cand.input.endB.vpRelation})
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* STRAIGHT-LINE TWO-SECTION PREVIEW: GIVEN vs CALCULATED */}
              {normalizedModel && linePreview && (
                <div className="flex flex-col gap-3">
                  {/* Unresolved OCR Candidates */}
                  {linePreview.ocrCandidates.length > 0 && (
                    <div className="p-2.5 rounded-lg border border-orange-200 dark:border-orange-900/60 bg-orange-50/70 dark:bg-orange-950/30 flex flex-col gap-1.5">
                      <span className="text-[11px] font-bold text-orange-900 dark:text-orange-300 flex items-center gap-1.5">
                        <HelpCircle className="w-3.5 h-3.5 shrink-0" />
                        <span>Unresolved OCR Candidates</span>
                      </span>
                      <div className="flex flex-wrap gap-2">
                        {linePreview.ocrCandidates.map((group) => (
                          <div
                            key={group.key}
                            className="px-2 py-1 rounded bg-white/80 dark:bg-slate-900/80 border border-orange-200 dark:border-orange-800/60 text-[11px] font-mono text-orange-900 dark:text-orange-200"
                          >
                            <span className="font-sans font-semibold mr-1">{group.label}:</span>
                            {group.candidates.map((c) => (group.unit ? `${c}${group.unit}` : c)).join(' or ')}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Section 1: Given Parameters */}
                  <section
                    aria-label="Given parameters"
                    className="p-3 rounded-lg bg-white/85 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-700/80 flex flex-col gap-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="text-[11px] font-bold uppercase tracking-wide text-slate-700 dark:text-slate-200">
                        Given Parameters
                      </h4>
                      <span className="text-[10px] text-slate-500 dark:text-slate-400">
                        Explicitly stated in question
                      </span>
                    </div>
                    {linePreview.given.length > 0 ? (
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                        {linePreview.given.map((row) => (
                          <div
                            key={row.key}
                            className="p-2 rounded-md border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 flex flex-col gap-0.5"
                          >
                            <div className="flex items-center justify-between gap-1">
                              <span className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                                {row.label}
                              </span>
                              {row.source && (
                                <span className="px-1.5 py-0.5 rounded text-[9px] font-mono font-semibold bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300 shrink-0">
                                  {row.source}
                                </span>
                              )}
                            </div>
                            <span className="font-mono font-bold text-slate-900 dark:text-slate-100 text-[12px] break-words">
                              {row.value}
                              {row.unit ? ` ${row.unit}` : ''}
                            </span>
                            {row.note && (
                              <span className="text-[9px] text-slate-400 line-clamp-1" title={row.note}>
                                {row.note}
                              </span>
                            )}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 italic">
                        No explicit given parameters could be confirmed from the text.
                      </p>
                    )}
                  </section>

                  {/* Section 2: Calculated Parameters */}
                  <section
                    aria-label="Calculated parameters"
                    className="p-3 rounded-lg bg-white/85 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-700/80 flex flex-col gap-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="text-[11px] font-bold uppercase tracking-wide text-slate-700 dark:text-slate-200">
                        Calculated Parameters
                      </h4>
                      <span className="text-[10px] text-slate-500 dark:text-slate-400">
                        Derived or verified by solver
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                      {linePreview.calculated.map((row) => (
                        <div
                          key={row.key}
                          className="p-2 rounded-md border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 flex flex-col gap-0.5"
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                              {row.label}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded text-[9px] font-semibold shrink-0 ${
                                row.status === 'Derived'
                                  ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                                  : row.status === 'Verified'
                                  ? 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-300'
                                  : row.status === 'None'
                                  ? 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                                  : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                              }`}
                            >
                              {row.status}
                            </span>
                          </div>
                          <span
                            className={`font-mono font-bold text-[12px] break-words ${
                              row.isDetermined
                                ? 'text-slate-900 dark:text-slate-100'
                                : 'text-slate-400 dark:text-slate-500 font-normal italic'
                            }`}
                          >
                            {row.value}
                            {row.isDetermined && row.unit ? ` ${row.unit}` : ''}
                          </span>
                          {row.note && (
                            <span className="text-[9px] text-slate-400 line-clamp-1" title={row.note}>
                              {row.note}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  </section>
                </div>
              )}

              {/* POINT PREVIEW */}
              {!normalizedModel && parsedResult?.type === 'POINT' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <section aria-label="Given parameters" className="p-3 rounded-lg bg-white/85 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-700/80 flex flex-col gap-2">
                    <h4 className="text-[11px] font-bold uppercase tracking-wide text-slate-700 dark:text-slate-200">
                      Given Parameters
                    </h4>
                    <div className="font-mono text-[12px] text-slate-900 dark:text-slate-100 flex flex-col gap-1">
                      <span>HP: {parsedResult.distanceHp} mm {parsedResult.hpRelation}</span>
                      <span>VP: {parsedResult.distanceVp} mm {parsedResult.vpRelation}</span>
                    </div>
                  </section>
                  <section aria-label="Calculated parameters" className="p-3 rounded-lg bg-white/85 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-700/80 flex flex-col gap-2">
                    <h4 className="text-[11px] font-bold uppercase tracking-wide text-slate-700 dark:text-slate-200">
                      Calculated Parameters
                    </h4>
                    <div className="font-mono text-[12px] text-slate-900 dark:text-slate-100">
                      {parsedResult.explanation || `Point ${parsedResult.name} ready to plot`}
                    </div>
                  </section>
                </div>
              )}

              {/* PLANE PREVIEW */}
              {!normalizedModel && parsedResult?.type === 'PLANE' && (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <section aria-label="Given parameters" className="p-3 rounded-lg bg-white/85 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-700/80 flex flex-col gap-2">
                      <h4 className="text-[11px] font-bold uppercase tracking-wide text-slate-700 dark:text-slate-200">
                        Given Parameters
                      </h4>
                      <div className="flex flex-col gap-1 font-mono text-[12px] text-slate-900 dark:text-slate-100">
                        <span>Shape: {parsedResult.computed.summary.shapeName}</span>
                        <span>Resting: {parsedResult.planeInput.restingFeature} on {parsedResult.planeInput.restingOn}</span>
                      </div>
                    </section>
                    <section aria-label="Calculated parameters" className="p-3 rounded-lg bg-white/85 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-700/80 flex flex-col gap-2">
                      <h4 className="text-[11px] font-bold uppercase tracking-wide text-slate-700 dark:text-slate-200">
                        Calculated Parameters
                      </h4>
                      <div className="flex flex-col gap-1 font-mono text-[12px] text-slate-900 dark:text-slate-100">
                        <span>θ = {parsedResult.computed.summary.effectiveThetaDeg}°, φ = {parsedResult.computed.summary.effectivePhiDeg}°</span>
                        <span
                          className={
                            parsedResult.computed.isValid
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }
                        >
                          Status: {parsedResult.computed.validationStatus}
                        </span>
                      </div>
                    </section>
                  </div>
                  {(parsedResult.computed.validationMessages.length > 0 || parsedResult.warnings.length > 0) && (
                    <div className="p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900/60 flex flex-col gap-1 text-[11px] text-amber-900 dark:text-amber-300">
                      {[...parsedResult.warnings, ...parsedResult.computed.validationMessages].map((msg, i) => (
                        <div key={i} className="flex items-start gap-1.5">
                          <AlertCircle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                          <span>{msg}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}

              {parsedResult?.explanation && (
                <p className="text-[11px] text-slate-700 dark:text-slate-300 font-mono bg-white/70 dark:bg-slate-900/60 p-2 rounded border border-slate-200/70 dark:border-slate-800 leading-relaxed">
                  {parsedResult.explanation}
                </p>
              )}
            </div>
          )}
        </div>

        {/* Footer Actions — always visible & reachable via shrink-0 + flex-wrap */}
        <div className="shrink-0 px-4 sm:px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-900/95 flex flex-wrap items-center justify-between gap-2">
          <div className="text-[11px] text-slate-500 dark:text-slate-400 min-w-0 flex-1">
            {activeTab === 'audio' ? (
              <span className="font-mono">First-Angle Projection • Audio Mode</span>
            ) : (
              <span className="block truncate" title={footerBlockReason || undefined}>
                {footerBlockReason}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                stopCamera();
                onClose();
              }}
              className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium transition cursor-pointer"
            >
              Cancel
            </button>
            {activeTab !== 'audio' && (
              <>
                <button
                  type="button"
                  onClick={handleApply}
                  disabled={!canApplyCurrent}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 shadow-sm disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer ${
                    appliedPayload
                      ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                      : 'bg-blue-600 hover:bg-blue-700 text-white'
                  }`}
                >
                  {appliedNotification && appliedPayload ? (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Applied</span>
                    </>
                  ) : (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      <span>Apply</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={handlePlot}
                  disabled={!canPlotApplied}
                  className="px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-bold transition flex items-center gap-1.5 shadow-sm cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>Plot</span>
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
