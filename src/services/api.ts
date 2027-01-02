import type { PythonPoint } from '../utils/linesMathPythonAdapter.ts';

const API_BASE_URL = (
  typeof import.meta !== 'undefined' && import.meta.env
    ? import.meta.env.VITE_API_BASE_URL || ''
    : ''
).replace(/\/$/, '');

export const apiUrl = (path: string): string => {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${API_BASE_URL}${normalizedPath}`;
};

export interface SolveLineFromImageRequest {
  imageBase64?: string;
  mimeType?: string;
  ocrText?: string;
}

export interface SolveLineOcrMetadata {
  source: 'ocr-space' | 'ocr-text-input' | string;
  engine: string;
  text: string;
  char_count: number;
  processing_time_ms: number;
}

export interface SolveLineExtractionMetadata {
  provider: string;
  model: string;
  problem: Record<string, unknown> | null;
  ambiguities: string[];
  warnings: string[];
}

export interface SolveLineSolverPayload {
  status: string;
  calculated_parameters: Record<string, unknown>;
  results: Record<string, unknown>;
  requested_outputs: unknown[];
  drawing_tasks: unknown[];
  unresolved_requested_outputs: unknown[];
  unmapped_requested_outputs: unknown[];
  missing_supported_parameters: unknown[];
  calculation_log: unknown[];
  classification: Record<string, unknown> | null;
  errors: string[];
}

export interface SolveLineGeometryPayload {
  coordinate_system?: string;
  orientation_assumption?: string;
  point_A: PythonPoint;
  point_B: PythonPoint;
  displacements: { dx: number; dy: number; dz: number };
  drawing_ready: boolean;
  traces_generated?: boolean;
}

export interface SolveLineTraceEntry {
  status: string;
  point: PythonPoint | null;
  parameter_t?: number | null;
}

export interface SolveLineTracesPayload {
  horizontal_trace: SolveLineTraceEntry;
  vertical_trace: SolveLineTraceEntry;
  units?: string;
}

export interface SolveLinePipelineResponse {
  ok: boolean;
  pipeline_status: string;
  schema_backend?: string;
  pydantic_available?: boolean;
  ocr: SolveLineOcrMetadata;
  extraction: SolveLineExtractionMetadata;
  solver: SolveLineSolverPayload;
  geometry_status: string;
  geometry: SolveLineGeometryPayload | null;
  projections: Record<string, unknown> | null;
  traces: SolveLineTracesPayload | null;
  warnings: string[];
  errors: string[];
}

export interface SolveLineErrorEnvelope {
  ok: false;
  stage: 'validation' | 'ocr' | 'extraction' | 'python_pipeline' | 'internal' | string;
  error_code: string;
  error: string;
}

export type SolveLineApiResult =
  | {
      kind: 'pipeline';
      httpStatus: number;
      data: SolveLinePipelineResponse;
    }
  | {
      kind: 'error';
      httpStatus: number;
      error: SolveLineErrorEnvelope;
    }
  | {
      kind: 'aborted';
    };

export interface SolveLineFromImageOptions {
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPipelineResponseShape(value: unknown): value is SolveLinePipelineResponse {
  if (!isPlainRecord(value)) return false;
  return (
    typeof value.pipeline_status === 'string' &&
    typeof value.geometry_status === 'string' &&
    isPlainRecord(value.solver) &&
    typeof value.solver.status === 'string' &&
    isPlainRecord(value.ocr) &&
    isPlainRecord(value.extraction)
  );
}

function isErrorEnvelopeShape(value: unknown): value is SolveLineErrorEnvelope {
  if (!isPlainRecord(value)) return false;
  return (
    value.ok === false &&
    typeof value.stage === 'string' &&
    typeof value.error_code === 'string' &&
    typeof value.error === 'string'
  );
}

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = (err as { name?: unknown }).name;
  return name === 'AbortError';
}

/**
 * Calls the Express straight-line solver route (`POST /api/lines/solve-from-image`)
 * using the configured `VITE_API_BASE_URL`. Never contacts OpenRouter directly.
 */
export async function solveLineFromImage(
  request: SolveLineFromImageRequest,
  options: SolveLineFromImageOptions = {},
): Promise<SolveLineApiResult> {
  const { signal, fetchImpl = fetch } = options;

  const hasImage = typeof request.imageBase64 === 'string' && request.imageBase64.trim().length > 0;
  const hasOcrText = typeof request.ocrText === 'string' && request.ocrText.trim().length > 0;

  if (hasImage && hasOcrText) {
    return {
      kind: 'error',
      httpStatus: 400,
      error: {
        ok: false,
        stage: 'validation',
        error_code: 'CONFLICTING_INPUTS',
        error: 'Provide either an image or OCR text, not both.',
      },
    };
  }

  if (!hasImage && !hasOcrText) {
    return {
      kind: 'error',
      httpStatus: 400,
      error: {
        ok: false,
        stage: 'validation',
        error_code: 'INVALID_REQUEST',
        error: 'Provide an image or OCR text to solve a straight-line problem.',
      },
    };
  }

  const body: SolveLineFromImageRequest = hasImage
    ? {
        imageBase64: request.imageBase64,
        ...(request.mimeType ? { mimeType: request.mimeType } : {}),
      }
    : { ocrText: request.ocrText };

  let response: Response;
  try {
    response = await fetchImpl(apiUrl('/api/lines/solve-from-image'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err: unknown) {
    if (signal?.aborted || isAbortError(err)) {
      return { kind: 'aborted' };
    }
    return {
      kind: 'error',
      httpStatus: 0,
      error: {
        ok: false,
        stage: 'network',
        error_code: 'NETWORK_ERROR',
        error:
          err instanceof Error && err.message
            ? err.message
            : 'Unable to reach the straight-line solver service.',
      },
    };
  }

  if (signal?.aborted) {
    return { kind: 'aborted' };
  }

  let parsedBody: unknown = null;
  try {
    parsedBody = await response.json();
  } catch {
    if (signal?.aborted) {
      return { kind: 'aborted' };
    }
    return {
      kind: 'error',
      httpStatus: response.status,
      error: {
        ok: false,
        stage: 'internal',
        error_code: 'INVALID_SERVER_RESPONSE',
        error: `Solver returned an unreadable response (HTTP ${response.status}).`,
      },
    };
  }

  if (isPipelineResponseShape(parsedBody)) {
    return {
      kind: 'pipeline',
      httpStatus: response.status,
      data: parsedBody,
    };
  }

  if (isErrorEnvelopeShape(parsedBody)) {
    return {
      kind: 'error',
      httpStatus: response.status,
      error: parsedBody,
    };
  }

  return {
    kind: 'error',
    httpStatus: response.status,
    error: {
      ok: false,
      stage: 'internal',
      error_code: 'INVALID_SERVER_RESPONSE',
      error:
        isPlainRecord(parsedBody) && typeof parsedBody.error === 'string'
          ? parsedBody.error
          : `Solver returned an unexpected response (HTTP ${response.status}).`,
    },
  };
}

