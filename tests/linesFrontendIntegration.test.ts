/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {
  apiUrl,
  solveLineFromImage,
  type SolveLinePipelineResponse,
} from '../src/services/api.ts';
import {
  LineSolveRequestController,
  createLoadingLineSolveState,
  mapSolveLineResultToViewState,
  shouldUseLinesPipelineRoute,
} from '../src/utils/lineSolveFromImageState.ts';
import {
  pythonGeometryToComputedLine,
  type PythonAdapterPayload,
} from '../src/utils/linesMathPythonAdapter.ts';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err: unknown) {
    failed++;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}

function assertClose(actual: number, expected: number, tol: number, label: string) {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${label}: expected ${expected} ± ${tol}, got ${actual}`,
  );
}

function mockJsonFetch(status: number, body: unknown, onCall?: (url: string, init?: RequestInit) => void): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    onCall?.(url, init);
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
}

const SL153_COMPLETED_FIXTURE: SolveLinePipelineResponse = {
  ok: true,
  pipeline_status: 'completed',
  schema_backend: 'pydantic',
  pydantic_available: true,
  ocr: {
    source: 'ocr-space',
    engine: 'engine2',
    text: 'A line AB 50 mm long is parallel to VP and inclined at 40° to HP. End A is 30 mm above HP and 25 mm in front of VP.',
    char_count: 118,
    processing_time_ms: 420,
  },
  extraction: {
    provider: 'openrouter',
    model: 'google/gemma-3-27b-it',
    problem: { problem_id: 'SL-153', ambiguities: [] },
    ambiguities: [],
    warnings: [],
  },
  solver: {
    status: 'completed',
    calculated_parameters: {
      true_length: 50,
      front_view_length: 50,
      top_view_length: 38.302222155948904,
      theta: 40,
      phi: 0,
    },
    results: {},
    requested_outputs: ['front_view', 'top_view', 'horizontal_trace', 'vertical_trace'],
    drawing_tasks: [],
    unresolved_requested_outputs: [],
    unmapped_requested_outputs: [],
    missing_supported_parameters: [],
    calculation_log: [],
    classification: { orientation: 'INCLINED_HP_PARALLEL_VP' },
    errors: [],
  },
  geometry_status: 'generated',
  geometry: {
    coordinate_system: 'first_angle_xyz_mm',
    orientation_assumption: 'first_quadrant_positive_x',
    point_A: { x: 0, y: 25, z: 30 },
    point_B: { x: 38.302222155948904, y: 25, z: 62.13938048432696 },
    displacements: { dx: 38.302222155948904, dy: 0, dz: 32.13938048432696 },
    drawing_ready: true,
    traces_generated: true,
  },
  projections: {
    front_view_length_mm: 50,
    top_view_length_mm: 38.302222155948904,
    units: 'mm',
    status: 'generated',
  },
  traces: {
    horizontal_trace: {
      status: 'finite',
      point: { x: -35.752607777826306, y: 25, z: 0 },
    },
    vertical_trace: {
      status: 'parallel_to_vp_no_finite_trace',
      point: null,
    },
    units: 'mm',
  },
  warnings: [],
  errors: [],
};

const SL153_INCOMPLETE_FIXTURE: SolveLinePipelineResponse = {
  ...SL153_COMPLETED_FIXTURE,
  pipeline_status: 'incomplete',
  solver: {
    ...SL153_COMPLETED_FIXTURE.solver,
    status: 'partial',
    unresolved_requested_outputs: ['apparent_angle_note'],
    missing_supported_parameters: ['beta_deg'],
    unmapped_requested_outputs: ['construction_steps'],
  },
  warnings: ['Drawing geometry is complete, but one requested annotation could not be computed.'],
};

console.log('Running Phase 3 frontend integration tests...\n');

await test('1. SL-153 result routes through pythonGeometryToComputedLine and matches 2D/3D renderer contract', async () => {
  let adapterCalls = 0;
  let requestedUrl = '';
  let requestedMethod = '';
  let parsedRequestBody: Record<string, unknown> = {};

  const result = await solveLineFromImage(
    { imageBase64: 'data:image/png;base64,iVBORw0KGgo=', mimeType: 'image/png' },
    {
      fetchImpl: mockJsonFetch(200, SL153_COMPLETED_FIXTURE, (url, init) => {
        requestedUrl = url;
        requestedMethod = init?.method || '';
        parsedRequestBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      }),
    },
  );

  assert.equal(requestedUrl, apiUrl('/api/lines/solve-from-image'));
  assert.equal(requestedUrl.includes('openrouter'), false, 'Browser must never call OpenRouter directly');
  assert.equal(requestedMethod, 'POST');
  assert.equal(parsedRequestBody.imageBase64, 'data:image/png;base64,iVBORw0KGgo=');
  assert.equal(parsedRequestBody.mimeType, 'image/png');
  assert.equal('ocrText' in parsedRequestBody, false);

  const viewState = mapSolveLineResultToViewState(result, (payload: PythonAdapterPayload) => {
    adapterCalls++;
    return pythonGeometryToComputedLine(payload);
  });

  assert.ok(viewState);
  assert.equal(adapterCalls, 1, 'Adapter must be called exactly once for drawing-ready geometry');
  assert.equal(viewState.status, 'ready');
  assert.equal(viewState.drawingReady, true);
  assert.equal(viewState.isSolutionIncomplete, false);
  assert.equal(viewState.pipelineStatus, 'completed');
  assert.equal(viewState.solverStatus, 'completed');
  assert.equal(viewState.geometryStatus, 'generated');
  assert.equal(viewState.ocrText, SL153_COMPLETED_FIXTURE.ocr.text);

  const line = viewState.computedLine;
  assert.ok(line, 'Expected ComputedLine from adapter');
  assertClose(line.trueLength, 50, 1e-3, 'trueLength');
  assertClose(line.frontViewLength, 50, 1e-3, 'frontViewLength');
  assertClose(line.topViewLength, 38.302222, 1e-3, 'topViewLength');
  assertClose(line.xA, 0, 1e-4, 'xA');
  assertClose(line.yA, 25, 1e-4, 'yA');
  assertClose(line.zA, 30, 1e-4, 'zA');
  assertClose(line.xB, 38.302222, 1e-4, 'xB');
  assertClose(line.yB, 25, 1e-4, 'yB');
  assertClose(line.zB, 62.13938, 1e-4, 'zB');
  assert.equal(line.ht.exists, true);
  assertClose(line.ht.x, -35.752608, 1e-3, 'ht.x');
  assertClose(line.ht.z, 0, 1e-6, 'ht.z');
  assert.equal(line.vt.exists, false);

  // Fields consumed by LineTwoDOrthographicView and LineThreeDView
  assert.ok(line.aFront && Number.isFinite(line.aFront.x) && Number.isFinite(line.aFront.y));
  assert.ok(line.bFront && Number.isFinite(line.bFront.x) && Number.isFinite(line.bFront.y));
  assert.ok(line.aTop && Number.isFinite(line.aTop.x) && Number.isFinite(line.aTop.y));
  assert.ok(line.bTop && Number.isFinite(line.bTop.x) && Number.isFinite(line.bTop.y));
});

await test('2. Incomplete-but-drawing-ready SL-153 keeps pipeline_status and drawing_ready distinct', async () => {
  let adapterCalls = 0;
  const result = await solveLineFromImage(
    { imageBase64: 'data:image/jpeg;base64,/9j/4AAQ=', mimeType: 'image/jpeg' },
    { fetchImpl: mockJsonFetch(200, SL153_INCOMPLETE_FIXTURE) },
  );

  const viewState = mapSolveLineResultToViewState(result, (payload) => {
    adapterCalls++;
    return pythonGeometryToComputedLine(payload);
  });

  assert.ok(viewState);
  assert.equal(adapterCalls, 1);
  assert.equal(viewState.status, 'incomplete_drawing_ready');
  assert.equal(viewState.pipelineStatus, 'incomplete');
  assert.equal(viewState.solverStatus, 'partial');
  assert.equal(viewState.geometryStatus, 'generated');
  assert.equal(viewState.drawingReady, true);
  assert.equal(viewState.isSolutionIncomplete, true);
  assert.match(viewState.headline, /incomplete/i);
  assert.ok(viewState.computedLine !== null);
  assert.deepEqual(viewState.unresolvedRequestedOutputs, ['apparent_angle_note']);
  assert.deepEqual(viewState.missingSupportedParameters, ['beta_deg']);
  assert.deepEqual(viewState.unmappedRequestedOutputs, ['construction_steps']);
  assert.equal(viewState.warnings.length, 1);
});

await test('3. Unresolved orientation with no geometry never calls adapter or fabricates coords', async () => {
  let adapterCalls = 0;
  const unresolvedResponse: SolveLinePipelineResponse = {
    ...SL153_COMPLETED_FIXTURE,
    pipeline_status: 'incomplete',
    solver: {
      ...SL153_COMPLETED_FIXTURE.solver,
      status: 'underdetermined',
    },
    geometry_status: 'unresolved_for_geometry',
    geometry: null,
    projections: null,
    traces: null,
    warnings: ['Inclination with VP is missing.'],
  };

  const result = await solveLineFromImage(
    { imageBase64: 'data:image/png;base64,AAAA', mimeType: 'image/png' },
    { fetchImpl: mockJsonFetch(200, unresolvedResponse) },
  );

  const viewState = mapSolveLineResultToViewState(result, () => {
    adapterCalls++;
    throw new Error('Adapter must not be invoked when geometry is null');
  });

  assert.ok(viewState);
  assert.equal(adapterCalls, 0);
  assert.equal(viewState.status, 'unresolved');
  assert.equal(viewState.drawingReady, false);
  assert.equal(viewState.computedLine, null);
  assert.equal(viewState.geometryStatus, 'unresolved_for_geometry');
  assert.deepEqual(viewState.warnings, ['Inclination with VP is missing.']);
});

await test('4. Blocked solver (422) and blocked ambiguity (200) never call adapter or invent geometry', async () => {
  let adapterCalls = 0;

  // 4a. blocked_by_ambiguity returns HTTP 200 and ok: true
  const ambiguityResponse: SolveLinePipelineResponse = {
    ...SL153_COMPLETED_FIXTURE,
    ok: true,
    pipeline_status: 'incomplete',
    solver: {
      ...SL153_COMPLETED_FIXTURE.solver,
      status: 'partial',
    },
    geometry_status: 'blocked_by_ambiguity',
    geometry: null,
    projections: null,
    traces: null,
    extraction: {
      ...SL153_COMPLETED_FIXTURE.extraction,
      ambiguities: ['Whether end B lies above or below HP is unspecified.'],
    },
    warnings: ['Ambiguity prevents unique 3D placement.'],
  };

  const ambResult = await solveLineFromImage(
    { imageBase64: 'data:image/png;base64,AAAA', mimeType: 'image/png' },
    { fetchImpl: mockJsonFetch(200, ambiguityResponse) },
  );
  const ambState = mapSolveLineResultToViewState(ambResult, () => {
    adapterCalls++;
    throw new Error('Adapter must not be called for blocked_by_ambiguity');
  });

  assert.ok(ambState);
  assert.equal(ambState.status, 'blocked_ambiguity');
  assert.equal(ambState.drawingReady, false);
  assert.equal(ambState.computedLine, null);
  assert.deepEqual(ambState.ambiguities, ['Whether end B lies above or below HP is unspecified.']);

  // 4b. blocked_by_solver returns HTTP 422 and ok: false
  const blockedResponse: SolveLinePipelineResponse = {
    ...SL153_COMPLETED_FIXTURE,
    ok: false,
    pipeline_status: 'failed',
    solver: {
      ...SL153_COMPLETED_FIXTURE.solver,
      status: 'blocked',
      errors: ['Impossible angles: theta + phi exceeds 90 degrees.'],
    },
    geometry_status: 'blocked_by_solver',
    geometry: null,
    projections: null,
    traces: null,
    errors: ['Impossible angles: theta + phi exceeds 90 degrees.'],
  };

  const blockedResult = await solveLineFromImage(
    { imageBase64: 'data:image/png;base64,AAAA', mimeType: 'image/png' },
    { fetchImpl: mockJsonFetch(422, blockedResponse) },
  );
  const blockedState = mapSolveLineResultToViewState(blockedResult, () => {
    adapterCalls++;
    throw new Error('Adapter must not be called for blocked_by_solver');
  });

  assert.ok(blockedState);
  assert.equal(blockedState.status, 'blocked_solver');
  assert.equal(blockedState.httpStatus, 422);
  assert.equal(blockedState.drawingReady, false);
  assert.equal(blockedState.computedLine, null);
  assert.deepEqual(blockedState.errors, ['Impossible angles: theta + phi exceeds 90 degrees.']);
  assert.equal(adapterCalls, 0);
});

await test('5. Backend validation, config, upstream, and timeout errors surface clean error state', async () => {
  const cases = [
    { status: 400, stage: 'validation', code: 'CONFLICTING_INPUTS', error: 'Send image or text, not both.' },
    { status: 413, stage: 'validation', code: 'IMAGE_TOO_LARGE', error: 'Image exceeds 10 MB limit.' },
    { status: 415, stage: 'validation', code: 'UNSUPPORTED_MEDIA_TYPE', error: 'Unsupported MIME type.' },
    { status: 503, stage: 'extraction', code: 'PROVIDER_UNCONFIGURED', error: 'OpenRouter is not configured.' },
    { status: 502, stage: 'extraction', code: 'MALFORMED_EXTRACTION', error: 'Model returned invalid JSON.' },
    { status: 504, stage: 'python_pipeline', code: 'PYTHON_TIMEOUT', error: 'Geometry solver timed out.' },
  ];

  let adapterCalls = 0;
  for (const item of cases) {
    const res = await solveLineFromImage(
      { imageBase64: 'data:image/png;base64,AAAA', mimeType: 'image/png' },
      {
        fetchImpl: mockJsonFetch(item.status, {
          ok: false,
          stage: item.stage,
          error_code: item.code,
          error: item.error,
        }),
      },
    );
    const state = mapSolveLineResultToViewState(res, () => {
      adapterCalls++;
      throw new Error('Adapter must never run on error responses');
    });

    assert.ok(state);
    assert.equal(state.status, 'error');
    assert.equal(state.drawingReady, false);
    assert.equal(state.computedLine, null);
    assert.equal(state.errorInfo?.httpStatus, item.status);
    assert.equal(state.errorInfo?.stage, item.stage);
    assert.equal(state.errorInfo?.errorCode, item.code);
    assert.equal(state.errorInfo?.message, item.error);
  }

  // Client-side conflicting inputs guard
  const conflict = await solveLineFromImage({
    imageBase64: 'data:image/png;base64,AAAA',
    ocrText: 'A line AB',
  });
  assert.equal(conflict.kind, 'error');
  if (conflict.kind === 'error') {
    assert.equal(conflict.httpStatus, 400);
    assert.equal(conflict.error.error_code, 'CONFLICTING_INPUTS');
  }

  assert.equal(adapterCalls, 0);
});

await test('6. Loading state, request cancellation, and stale out-of-order response discarding', async () => {
  const loading = createLoadingLineSolveState();
  assert.equal(loading.status, 'loading');
  assert.equal(loading.drawingReady, false);
  assert.equal(loading.computedLine, null);

  const controller = new LineSolveRequestController();
  let firstAborted = false;

  // Start request 1 (slow)
  const req1 = controller.begin();
  req1.signal.addEventListener('abort', () => {
    firstAborted = true;
  });

  let resolveFirst!: (value: Response) => void;
  const firstPromise = solveLineFromImage(
    { imageBase64: 'data:image/png;base64,FIRST', mimeType: 'image/png' },
    {
      signal: req1.signal,
      fetchImpl: (() =>
        new Promise<Response>((resolve) => {
          resolveFirst = resolve;
        })) as typeof fetch,
    },
  );

  // Start request 2 (fast) before request 1 finishes — must abort request 1
  const req2 = controller.begin();
  assert.equal(firstAborted, true, 'Starting a newer request must abort the previous one');
  assert.equal(req1.isCurrent(), false);
  assert.equal(req2.isCurrent(), true);

  const secondResult = await solveLineFromImage(
    { imageBase64: 'data:image/png;base64,SECOND', mimeType: 'image/png' },
    {
      signal: req2.signal,
      fetchImpl: mockJsonFetch(200, SL153_COMPLETED_FIXTURE),
    },
  );
  controller.finish(req2.requestId);
  assert.equal(secondResult.kind, 'pipeline');
  assert.equal(req2.isCurrent(), true);

  // Now resolve the stale first request out of order — must be treated as aborted/ignored
  resolveFirst(
    new Response(JSON.stringify(SL153_INCOMPLETE_FIXTURE), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }),
  );
  const firstResult = await firstPromise;
  assert.equal(firstResult.kind, 'aborted');
  assert.equal(mapSolveLineResultToViewState(firstResult), null);
  assert.equal(req1.isCurrent(), false);
});

await test('7. Regression safety: non-line modules keep existing route and adapter error fails closed', () => {
  assert.equal(shouldUseLinesPipelineRoute('points', true), false);
  assert.equal(shouldUseLinesPipelineRoute('planes', true), false);
  assert.equal(shouldUseLinesPipelineRoute('lines', false), false);
  assert.equal(shouldUseLinesPipelineRoute('lines', true), true);

  assert.equal(apiUrl('/api/scan-question'), '/api/scan-question');
  assert.equal(apiUrl('api/lines/solve-from-image'), '/api/lines/solve-from-image');

  // If adapter rejects inconsistent geometry, view state fails closed without inventing coordinates
  const badGeometryResponse: SolveLinePipelineResponse = {
    ...SL153_COMPLETED_FIXTURE,
    geometry: {
      ...SL153_COMPLETED_FIXTURE.geometry!,
      displacements: { dx: 999, dy: 0, dz: 32.13938 },
    },
  };
  const badState = mapSolveLineResultToViewState({
    kind: 'pipeline',
    httpStatus: 200,
    data: badGeometryResponse,
  });
  assert.ok(badState);
  assert.equal(badState.status, 'error');
  assert.equal(badState.drawingReady, false);
  assert.equal(badState.computedLine, null);
  assert.ok(badState.adapterError && /disagree/i.test(badState.adapterError));
});

console.log(`\nDone: ${passed} passed, ${failed} failed.`);
