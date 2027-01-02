/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ComputedLine } from '../types/lines.ts';
import type {
  SolveLineApiResult,
  SolveLinePipelineResponse,
} from '../services/api.ts';
import {
  pythonGeometryToComputedLine,
  type PythonAdapterPayload,
} from './linesMathPythonAdapter.ts';

export type LineSolveUiStatus =
  | 'idle'
  | 'loading'
  | 'ready'
  | 'incomplete_drawing_ready'
  | 'unresolved'
  | 'blocked_ambiguity'
  | 'blocked_solver'
  | 'error';

export interface LineSolveErrorInfo {
  stage: string;
  errorCode: string;
  message: string;
  httpStatus: number;
}

export interface LineSolveViewState {
  status: LineSolveUiStatus;
  headline: string;
  summary: string;
  httpStatus: number | null;
  pipelineStatus: string | null;
  solverStatus: string | null;
  geometryStatus: string | null;
  drawingReady: boolean;
  isSolutionIncomplete: boolean;
  computedLine: ComputedLine | null;
  adapterError: string | null;
  schemaBackend: string | null;
  ocrText: string;
  warnings: string[];
  ambiguities: string[];
  errors: string[];
  unresolvedRequestedOutputs: string[];
  unmappedRequestedOutputs: string[];
  missingSupportedParameters: string[];
  drawingTasks: string[];
  errorInfo: LineSolveErrorInfo | null;
  rawPayload: SolveLinePipelineResponse | null;
}

export interface LineSolveAppliedPayload {
  computedLine: ComputedLine;
  viewState: LineSolveViewState;
}

export type AdapterFn = (payload: PythonAdapterPayload) => ComputedLine;

function toStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      if (typeof item === 'string') return item.trim();
      if (typeof item === 'number' || typeof item === 'boolean') return String(item);
      if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>;
        if (typeof rec.label === 'string' && rec.label.trim()) return rec.label.trim();
        if (typeof rec.name === 'string' && rec.name.trim()) return rec.name.trim();
        if (typeof rec.task === 'string' && rec.task.trim()) return rec.task.trim();
        if (typeof rec.description === 'string' && rec.description.trim()) {
          return rec.description.trim();
        }
        try {
          return JSON.stringify(item);
        } catch {
          return '';
        }
      }
      return '';
    })
    .filter((entry) => entry.length > 0);
}

export function createIdleLineSolveState(): LineSolveViewState {
  return {
    status: 'idle',
    headline: '',
    summary: '',
    httpStatus: null,
    pipelineStatus: null,
    solverStatus: null,
    geometryStatus: null,
    drawingReady: false,
    isSolutionIncomplete: false,
    computedLine: null,
    adapterError: null,
    schemaBackend: null,
    ocrText: '',
    warnings: [],
    ambiguities: [],
    errors: [],
    unresolvedRequestedOutputs: [],
    unmappedRequestedOutputs: [],
    missingSupportedParameters: [],
    drawingTasks: [],
    errorInfo: null,
    rawPayload: null,
  };
}

export function createLoadingLineSolveState(): LineSolveViewState {
  return {
    ...createIdleLineSolveState(),
    status: 'loading',
    headline: 'Solving Straight-Line Problem',
    summary: 'Running OCR, extraction, and deterministic geometry validation...',
  };
}

function formatErrorHeadline(stage: string, errorCode: string, httpStatus: number): string {
  if (httpStatus === 413) return 'Upload Too Large';
  if (httpStatus === 415) return 'Unsupported Image Format';
  if (httpStatus === 429) return 'Rate Limit Reached';
  if (httpStatus === 503 || errorCode === 'PROVIDER_UNCONFIGURED') return 'Solver Service Unavailable';
  if (httpStatus === 504 || errorCode.includes('TIMEOUT')) return 'Solver Request Timed Out';
  if (stage === 'validation') return 'Invalid Request';
  if (stage === 'ocr') return 'Text Recognition Failed';
  if (stage === 'extraction') return 'Parameter Extraction Failed';
  if (stage === 'python_pipeline') return 'Geometry Pipeline Failed';
  if (stage === 'network') return 'Network Error';
  return 'Solve Request Failed';
}

/**
 * Converts a `solveLineFromImage` result into UI view state.
 *
 * Strictly distinguishes:
 * - `pipeline_status` (overall requested solution completeness)
 * - `solver.status` (deterministic solver outcome)
 * - `geometry_status` (why geometry was or was not produced)
 * - `drawingReady` (true only when Python reported `geometry.drawing_ready === true`,
 *   traces were returned, and `pythonGeometryToComputedLine` succeeded)
 *
 * Never invokes the adapter when geometry is missing or not ready, and never
 * fabricates endpoint or trace coordinates.
 */
export function mapSolveLineResultToViewState(
  result: SolveLineApiResult,
  adapter: AdapterFn = pythonGeometryToComputedLine,
): LineSolveViewState | null {
  if (result.kind === 'aborted') {
    return null;
  }

  if (result.kind === 'error') {
    const { error, httpStatus } = result;
    return {
      ...createIdleLineSolveState(),
      status: 'error',
      headline: formatErrorHeadline(error.stage, error.error_code, httpStatus),
      summary: error.error,
      httpStatus,
      errors: [error.error],
      errorInfo: {
        stage: error.stage,
        errorCode: error.error_code,
        message: error.error,
        httpStatus,
      },
    };
  }

  const { data, httpStatus } = result;
  const pipelineStatus = data.pipeline_status;
  const solverStatus = data.solver.status;
  const geometryStatus = data.geometry_status;
  const ocrText = typeof data.ocr?.text === 'string' ? data.ocr.text : '';
  const warnings = toStringList(data.warnings?.length ? data.warnings : data.extraction?.warnings);
  const ambiguities = toStringList(data.extraction?.ambiguities);
  const errors = toStringList(data.errors?.length ? data.errors : data.solver?.errors);
  const unresolvedRequestedOutputs = toStringList(data.solver.unresolved_requested_outputs);
  const unmappedRequestedOutputs = toStringList(data.solver.unmapped_requested_outputs);
  const missingSupportedParameters = toStringList(data.solver.missing_supported_parameters);
  const drawingTasks = toStringList(data.solver.drawing_tasks);
  const schemaBackend = typeof data.schema_backend === 'string' ? data.schema_backend : null;

  const baseState: LineSolveViewState = {
    status: 'unresolved',
    headline: '',
    summary: '',
    httpStatus,
    pipelineStatus,
    solverStatus,
    geometryStatus,
    drawingReady: false,
    isSolutionIncomplete: pipelineStatus !== 'completed',
    computedLine: null,
    adapterError: null,
    schemaBackend,
    ocrText,
    warnings,
    ambiguities,
    errors,
    unresolvedRequestedOutputs,
    unmappedRequestedOutputs,
    missingSupportedParameters,
    drawingTasks,
    errorInfo: null,
    rawPayload: data,
  };

  // Explicit non-drawing branches must never invoke the adapter or invent coordinates.
  if (geometryStatus === 'blocked_by_ambiguity') {
    return {
      ...baseState,
      status: 'blocked_ambiguity',
      headline: 'Ambiguity Blocked Geometry Generation',
      summary:
        ambiguities.length > 0
          ? 'The problem statement has unresolved ambiguities. No coordinates or drawings were generated.'
          : 'The extracted problem is ambiguous. Review the warnings before plotting.',
    };
  }

  const isSolverBlocked =
    geometryStatus === 'blocked_by_solver' ||
    solverStatus === 'failed' ||
    solverStatus === 'blocked' ||
    solverStatus === 'not_supported' ||
    httpStatus === 422;

  if (isSolverBlocked) {
    return {
      ...baseState,
      status: 'blocked_solver',
      headline:
        solverStatus === 'not_supported'
          ? 'Problem Type Not Yet Supported'
          : 'Geometry Blocked by Solver',
      summary:
        errors[0] ||
        'The constraints could not produce a valid straight-line drawing. No coordinates were generated.',
    };
  }

  const hasReadyGeometryAndTraces =
    data.geometry !== null &&
    data.geometry.drawing_ready === true &&
    data.traces !== null;

  if (!hasReadyGeometryAndTraces) {
    return {
      ...baseState,
      status: 'unresolved',
      headline: 'Geometry Not Resolved',
      summary:
        geometryStatus === 'unresolved_for_geometry'
          ? 'Orientation or placement constraints are not yet sufficient to generate 3D endpoints and views.'
          : 'No drawing-ready geometry was returned for this problem. No coordinates were fabricated.',
    };
  }

  // Invoke the existing Python -> ComputedLine adapter directly on authoritative geometry/traces.
  let computedLine: ComputedLine;
  try {
    computedLine = adapter({
      geometry: {
        point_A: data.geometry!.point_A,
        point_B: data.geometry!.point_B,
        displacements: data.geometry!.displacements,
        drawing_ready: data.geometry!.drawing_ready,
      },
      traces: {
        horizontal_trace: {
          status: data.traces!.horizontal_trace.status,
          point: data.traces!.horizontal_trace.point,
        },
        vertical_trace: {
          status: data.traces!.vertical_trace.status,
          point: data.traces!.vertical_trace.point,
        },
      },
    });
  } catch (err: unknown) {
    const message =
      err instanceof Error && err.message
        ? err.message
        : 'Returned geometry could not be validated for rendering.';
    return {
      ...baseState,
      status: 'error',
      drawingReady: false,
      computedLine: null,
      adapterError: message,
      headline: 'Geometry Validation Failed',
      summary: message,
      errors: [...errors, message],
      errorInfo: {
        stage: 'adapter',
        errorCode: 'ADAPTER_VALIDATION_ERROR',
        message,
        httpStatus,
      },
    };
  }

  const isIncomplete = pipelineStatus !== 'completed' || solverStatus !== 'completed';
  if (isIncomplete) {
    return {
      ...baseState,
      status: 'incomplete_drawing_ready',
      drawingReady: true,
      isSolutionIncomplete: true,
      computedLine,
      headline: 'Drawing Ready — Full Solution Incomplete',
      summary:
        '3D and orthographic drawing geometry is ready to plot, but one or more requested outputs or solver items remain incomplete.',
    };
  }

  return {
    ...baseState,
    status: 'ready',
    drawingReady: true,
    isSolutionIncomplete: false,
    computedLine,
    headline: 'Drawing Geometry Ready',
    summary: 'Validated 3D endpoints, projections, and traces are ready to plot.',
  };
}

export interface ManagedLineRequest {
  requestId: number;
  signal: AbortSignal;
  isCurrent: () => boolean;
}

/**
 * Coordinates in-flight straight-line solver requests so rapid re-uploads,
 * rescans, tab changes, or modal closes abort previous requests and discard
 * any stale responses arriving out of order.
 */
export class LineSolveRequestController {
  private latestRequestId = 0;
  private activeAbortController: AbortController | null = null;

  begin(): ManagedLineRequest {
    this.cancel();
    const requestId = ++this.latestRequestId;
    const abortController = new AbortController();
    this.activeAbortController = abortController;

    return {
      requestId,
      signal: abortController.signal,
      isCurrent: () =>
        requestId === this.latestRequestId && !abortController.signal.aborted,
    };
  }

  isCurrent(requestId: number): boolean {
    return requestId === this.latestRequestId;
  }

  cancel(): void {
    this.latestRequestId += 1;
    if (this.activeAbortController) {
      this.activeAbortController.abort();
      this.activeAbortController = null;
    }
  }

  finish(requestId: number): void {
    if (requestId === this.latestRequestId) {
      this.activeAbortController = null;
    }
  }
}

export function shouldUseLinesPipelineRoute(
  initialTopic: 'points' | 'lines' | 'planes',
  hasSolvedLineHandler: boolean,
): boolean {
  return initialTopic === 'lines' && hasSolvedLineHandler;
}
