/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import express from 'express';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import {
  LinePipelineError,
  app as serverApp,
  createLinesSolveFromImageHandler,
  extractLineProblemWithOpenRouter,
  parseLineModelJson,
  runLinePipelineCli,
  validateSolveFromImageRequest,
} from '../server.ts';
import { pythonGeometryToComputedLine } from '../src/utils/linesMathPythonAdapter.ts';

const TEST_OPENROUTER_KEY = 'sk-or-test-secret-do-not-leak-987654';
const TEST_OCR_KEY = 'ocr-test-secret-do-not-leak-123456';

const SL153_OCR_TEXT =
  'A line AB 50 mm long is inclined at 40° to the HP and parallel to the VP. End A is 30 mm above HP and 25 mm in front of VP. Draw its projections and find its traces.';

function makeSl153Extraction() {
  return {
    schema_version: '1.0',
    module: 'straight_lines',
    raw_text: SL153_OCR_TEXT,
    object_type: 'line',
    parameters: {
      true_length: {
        value: 50,
        unit: 'mm',
        status: 'given',
        source_text: '50 mm long',
        confidence: 1,
      },
      inclination_hp: {
        value: 40,
        unit: '°',
        status: 'given',
        source_text: '40° to the HP',
        confidence: 1,
      },
      point_A_height: {
        value: 30,
        unit: 'mm',
        status: 'given',
        source_text: '30 mm above HP',
        confidence: 1,
      },
      point_A_distance_from_vp: {
        value: 25,
        unit: 'mm',
        status: 'given',
        source_text: '25 mm in front of VP',
        confidence: 1,
      },
    },
    constraints: [{ description: 'Line AB is parallel to VP', kind: 'parallel' }],
    requested_outputs: ['draw its projections', 'traces', 'front_view_length', 'top_view_length'],
    ambiguities: [],
    calculation_status: 'not_started',
  };
}

function makeOpenRouterOkResponse(content: string) {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content } }],
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
}

async function withServer(
  handler: express.RequestHandler,
  fn: (baseUrl: string) => Promise<void>
) {
  const app = express();
  app.use(express.json({ limit: '25mb' }));
  app.post('/api/lines/solve-from-image', handler);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
}

async function postJson(baseUrl: string, body: unknown) {
  const res = await fetch(`${baseUrl}/api/lines/solve-from-image`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  return { status: res.status, body: json as any };
}

async function withTempScript(code: string, fn: (scriptPath: string) => Promise<void>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capybara-line-test-'));
  const scriptPath = path.join(dir, 'mock_cli.py');
  fs.writeFileSync(scriptPath, code, 'utf8');
  try {
    await fn(scriptPath);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function withEnv(
  vars: Record<string, string | undefined>,
  fn: () => Promise<void>
) {
  const saved: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

await test('1. valid ocrText request runs without calling OCR.Space and preserves SL-153 contract', async () => {
  let ocrCalled = false;
  let capturedModel = '';
  let capturedAuth = '';
  let capturedResponseFormat: any = null;

  await withEnv(
    {
      OPENROUTER_API_KEY: TEST_OPENROUTER_KEY,
      OPENROUTER_MODEL: 'google/gemma-3-27b-it',
    },
    async () => {
      const handler = createLinesSolveFromImageHandler({
        ocrRunner: async () => {
          ocrCalled = true;
          throw new Error('OCR must not be called for ocrText input');
        },
        fetchImpl: async (url, init) => {
          assert.equal(String(url), 'https://openrouter.ai/api/v1/chat/completions');
          const headers = init?.headers as Record<string, string>;
          capturedAuth = headers.Authorization;
          const payload = JSON.parse(String(init?.body || '{}'));
          capturedModel = payload.model;
          capturedResponseFormat = payload.response_format;
          return makeOpenRouterOkResponse(JSON.stringify(makeSl153Extraction()));
        },
      });

      await withServer(handler, async (baseUrl) => {
        const { status, body } = await postJson(baseUrl, { ocrText: SL153_OCR_TEXT });
        assert.equal(status, 200);
        assert.equal(ocrCalled, false);
        assert.equal(capturedAuth, `Bearer ${TEST_OPENROUTER_KEY}`);
        assert.equal(capturedModel, 'google/gemma-3-27b-it');
        assert.deepEqual(capturedResponseFormat, { type: 'json_object' });

        assert.equal(body.ok, true);
        assert.equal(body.pipeline_status, 'incomplete');
        assert.equal(body.schema_backend, 'pydantic');
        assert.equal(body.pydantic_available, true);
        assert.equal(body.ocr.source, 'ocr-text-input');
        assert.equal(body.extraction.provider, 'openrouter');
        assert.equal(body.solver.status, 'partial');
        assert.equal(body.geometry_status, 'generated');
        assert.equal(body.geometry.drawing_ready, true);
        assert.equal(body.extraction.problem.parameters.true_length.value, 50);

        assert.ok(Math.abs(body.geometry.point_B.x - 38.302222155948904) < 1e-6);
        assert.ok(Math.abs(body.geometry.point_B.y - 25.0) < 1e-6);
        assert.ok(Math.abs(body.geometry.point_B.z - 62.13938048432696) < 1e-6);

        assert.equal(body.traces.horizontal_trace.status, 'finite');
        assert.ok(Math.abs(body.traces.horizontal_trace.point.x - -35.752607777826306) < 1e-5);
        assert.equal(body.traces.horizontal_trace.point.y, 25);
        assert.equal(body.traces.horizontal_trace.point.z, 0);

        assert.equal(body.traces.vertical_trace.status, 'parallel_to_vp_no_finite_trace');
        assert.equal(body.traces.vertical_trace.point, null);

        // Must stay directly compatible with the existing TypeScript geometry adapter.
        const computed = pythonGeometryToComputedLine({
          geometry: body.geometry,
          traces: body.traces,
        });
        assert.ok(Math.abs(Math.hypot(computed.xB - computed.xA, computed.yB - computed.yA, computed.zB - computed.zA) - 50) < 1e-6);
        assert.equal(computed.ht.exists, true);
        assert.equal(computed.vt.exists, false);

        // Confirm secrets never appear in public output.
        assert.equal(JSON.stringify(body).includes(TEST_OPENROUTER_KEY), false);
      });
    }
  );
});

await test('2. valid image request runs mocked OCR.Space -> OpenRouter -> Python CLI', async () => {
  let receivedMime = '';
  let capturedModel = '';

  await withEnv(
    {
      OPENROUTER_API_KEY: TEST_OPENROUTER_KEY,
      OPENROUTER_MODEL: 'google/gemma-3-27b-it:custom',
    },
    async () => {
      const handler = createLinesSolveFromImageHandler({
        ocrRunner: async (img, opts) => {
          assert.ok(img.startsWith('data:image/png;base64,'));
          receivedMime = opts?.mimeType || '';
          return {
            text: SL153_OCR_TEXT,
            engine: 'ocr-space-engine-2',
            exitCode: 1,
            processingTimeMs: 123,
          };
        },
        fetchImpl: async (_url, init) => {
          const payload = JSON.parse(String(init?.body || '{}'));
          capturedModel = payload.model;
          return makeOpenRouterOkResponse(
            '```json\n' + JSON.stringify(makeSl153Extraction()) + '\n```'
          );
        },
      });

      await withServer(handler, async (baseUrl) => {
        const { status, body } = await postJson(baseUrl, {
          imageBase64: TINY_PNG_DATA_URL,
        });
        assert.equal(status, 200);
        assert.equal(receivedMime, 'image/png');
        assert.equal(capturedModel, 'google/gemma-3-27b-it:custom');
        assert.equal(body.ocr.source, 'ocr-space');
        assert.equal(body.ocr.engine, 'ocr-space-engine-2');
        assert.equal(body.ocr.processing_time_ms, 123);
        assert.equal(body.extraction.model, 'google/gemma-3-27b-it:custom');
        assert.equal(body.pipeline_status, 'incomplete');
        assert.equal(body.geometry.drawing_ready, true);
        assert.equal(body.projections.front_view_length_mm, 50);
      });
    }
  );
});

await test('3. missing OpenRouter and OCR.Space API configuration returns 503', async () => {
  await withEnv(
    {
      OPENROUTER_API_KEY: undefined,
      OCR_SPACE_API_KEY: undefined,
      OCRSPACE_API_KEY: undefined,
    },
    async () => {
      const handler = createLinesSolveFromImageHandler();
      await withServer(handler, async (baseUrl) => {
        const noOpenRouter = await postJson(baseUrl, { ocrText: SL153_OCR_TEXT });
        assert.equal(noOpenRouter.status, 503);
        assert.equal(noOpenRouter.body.ok, false);
        assert.equal(noOpenRouter.body.stage, 'extraction');
        assert.equal(noOpenRouter.body.error_code, 'PROVIDER_UNCONFIGURED');

        const noOcr = await postJson(baseUrl, { imageBase64: TINY_PNG_DATA_URL });
        assert.equal(noOcr.status, 503);
        assert.equal(noOcr.body.ok, false);
        assert.equal(noOcr.body.stage, 'ocr');
        assert.equal(noOcr.body.error_code, 'PROVIDER_UNCONFIGURED');
      });
    }
  );
});

await test('4. invalid image MIME types, malformed base64, and oversized inputs are rejected', async () => {
  // SVG via data URL
  assert.throws(
    () =>
      validateSolveFromImageRequest({
        imageBase64: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
      }),
    (err: unknown) =>
      err instanceof LinePipelineError &&
      err.httpStatus === 415 &&
      err.code === 'UNSUPPORTED_MEDIA_TYPE'
  );

  // PDF via mimeType field
  assert.throws(
    () =>
      validateSolveFromImageRequest({
        imageBase64: 'AAAA',
        mimeType: 'application/pdf',
      }),
    (err: unknown) =>
      err instanceof LinePipelineError &&
      err.httpStatus === 415 &&
      err.code === 'UNSUPPORTED_MEDIA_TYPE'
  );

  // Invalid base64 characters
  assert.throws(
    () =>
      validateSolveFromImageRequest({
        imageBase64: 'not!valid@base64#data',
        mimeType: 'image/png',
      }),
    (err: unknown) =>
      err instanceof LinePipelineError &&
      err.httpStatus === 400 &&
      err.code === 'INVALID_IMAGE'
  );

  // Oversized decoded image (> 10 MB)
  const oversizedBase64 = 'A'.repeat(14 * 1024 * 1024);
  assert.throws(
    () =>
      validateSolveFromImageRequest({
        imageBase64: oversizedBase64,
        mimeType: 'image/jpeg',
      }),
    (err: unknown) =>
      err instanceof LinePipelineError &&
      err.httpStatus === 413 &&
      err.code === 'IMAGE_TOO_LARGE'
  );

  // Oversized ocrText (> 20,000 chars)
  assert.throws(
    () => validateSolveFromImageRequest({ ocrText: 'x'.repeat(20_001) }),
    (err: unknown) =>
      err instanceof LinePipelineError &&
      err.httpStatus === 413 &&
      err.code === 'OCR_TEXT_TOO_LARGE'
  );

  // Missing both imageBase64 and ocrText
  assert.throws(
    () => validateSolveFromImageRequest({}),
    (err: unknown) =>
      err instanceof LinePipelineError &&
      err.httpStatus === 400 &&
      err.code === 'INVALID_REQUEST'
  );
});

await test('5. empty OCR, malformed model JSON, and invalid schema return clean errors', async () => {
  assert.throws(
    () => parseLineModelJson('no json at all'),
    (err: unknown) => err instanceof LinePipelineError && err.code === 'MALFORMED_EXTRACTION'
  );
  assert.deepEqual(parseLineModelJson('Prefix {"a": "{x}"} suffix'), { a: '{x}' });

  await withEnv({ OPENROUTER_API_KEY: TEST_OPENROUTER_KEY }, async () => {
    // Empty OCR result
    const emptyOcrHandler = createLinesSolveFromImageHandler({
      ocrRunner: async () => ({
        text: '   ',
        engine: 'ocr-space-engine-2',
        exitCode: 1,
        processingTimeMs: 50,
      }),
    });
    await withServer(emptyOcrHandler, async (baseUrl) => {
      const { status, body } = await postJson(baseUrl, { imageBase64: TINY_PNG_DATA_URL });
      assert.equal(status, 422);
      assert.equal(body.stage, 'ocr');
      assert.equal(body.error_code, 'EMPTY_OCR_TEXT');
    });

    // Malformed model JSON
    const badJsonHandler = createLinesSolveFromImageHandler({
      fetchImpl: async () => makeOpenRouterOkResponse('{broken json'),
    });
    await withServer(badJsonHandler, async (baseUrl) => {
      const { status, body } = await postJson(baseUrl, { ocrText: SL153_OCR_TEXT });
      assert.equal(status, 502);
      assert.equal(body.stage, 'extraction');
      assert.equal(body.error_code, 'MALFORMED_EXTRACTION');
    });

    // Extra top-level key caught by Node pre-validator
    const badTopLevelHandler = createLinesSolveFromImageHandler({
      fetchImpl: async () =>
        makeOpenRouterOkResponse(JSON.stringify({ module: 'straight_lines', bogus: 1 })),
    });
    await withServer(badTopLevelHandler, async (baseUrl) => {
      const { status, body } = await postJson(baseUrl, { ocrText: SL153_OCR_TEXT });
      assert.equal(status, 422);
      assert.equal(body.stage, 'extraction');
      assert.equal(body.error_code, 'INVALID_EXTRACTION_SCHEMA');
    });

    // Nested invalid Parameter field caught by real Python Pydantic v2 validator
    const badNestedSchema = makeSl153Extraction();
    (badNestedSchema.parameters.true_length as any).confidence = true;
    const badNestedHandler = createLinesSolveFromImageHandler({
      fetchImpl: async () => makeOpenRouterOkResponse(JSON.stringify(badNestedSchema)),
    });
    await withServer(badNestedHandler, async (baseUrl) => {
      const { status, body } = await postJson(baseUrl, { ocrText: SL153_OCR_TEXT });
      assert.equal(status, 422);
      assert.equal(body.stage, 'python_pipeline');
      assert.equal(body.error_code, 'INVALID_EXTRACTION_SCHEMA');
      assert.equal(JSON.stringify(body).includes('Traceback'), false);
    });
  });
});

await test('6. Python subprocess timeout, non-zero exit, malformed stdout, overflow, and stripped env', async () => {
  await withEnv(
    {
      OPENROUTER_API_KEY: TEST_OPENROUTER_KEY,
      OCR_SPACE_API_KEY: TEST_OCR_KEY,
    },
    async () => {
      // Timeout
      await withTempScript('import time; time.sleep(5)', async (scriptPath) => {
        await assert.rejects(
          () => runLinePipelineCli({ module: 'straight_lines' }, { scriptPath, timeoutMs: 200 }),
          (err: unknown) =>
            err instanceof LinePipelineError &&
            err.httpStatus === 504 &&
            err.code === 'PYTHON_TIMEOUT'
        );
      });

      // Non-zero exit with traceback on stderr (must not leak to public error)
      await withTempScript(
        'import sys; sys.stderr.write("Traceback (most recent call last): secret\\n"); sys.exit(2)',
        async (scriptPath) => {
          await assert.rejects(
            () => runLinePipelineCli({ module: 'straight_lines' }, { scriptPath }),
            (err: unknown) =>
              err instanceof LinePipelineError &&
              err.httpStatus === 502 &&
              err.code === 'PYTHON_EXECUTION_ERROR' &&
              !err.message.includes('Traceback')
          );
        }
      );

      // Malformed stdout
      await withTempScript('print("not-json-output")', async (scriptPath) => {
        await assert.rejects(
          () => runLinePipelineCli({ module: 'straight_lines' }, { scriptPath }),
          (err: unknown) =>
            err instanceof LinePipelineError &&
            err.httpStatus === 502 &&
            err.code === 'PYTHON_INVALID_OUTPUT'
        );
      });

      // Oversized stdout
      await withTempScript('print("A" * 5000)', async (scriptPath) => {
        await assert.rejects(
          () =>
            runLinePipelineCli(
              { module: 'straight_lines' },
              { scriptPath, maxStdoutBytes: 512 }
            ),
          (err: unknown) =>
            err instanceof LinePipelineError &&
            err.httpStatus === 502 &&
            err.code === 'PYTHON_OUTPUT_TOO_LARGE'
        );
      });

      // Secret env vars are stripped from Python subprocess
      await withTempScript(
        'import json, os; print(json.dumps({"ok": True, "status": "completed", "geometry_status": "not_ready", "leaked": bool(os.environ.get("OPENROUTER_API_KEY") or os.environ.get("OCR_SPACE_API_KEY"))}))',
        async (scriptPath) => {
          const out = await runLinePipelineCli({ module: 'straight_lines' }, { scriptPath });
          assert.equal((out as any).leaked, false);
        }
      );
    }
  );
});

await test('7. impossible geometry is rejected (422) and unresolved orientation returns no invented geometry', async () => {
  await withEnv({ OPENROUTER_API_KEY: TEST_OPENROUTER_KEY }, async () => {
    const impossible = {
      schema_version: '1.0',
      module: 'straight_lines',
      raw_text: 'L=50, FV=65',
      object_type: 'line',
      parameters: {
        true_length: { value: 50, unit: 'mm', status: 'given', source_text: '50', confidence: 1 },
        front_view_length: { value: 65, unit: 'mm', status: 'given', source_text: '65', confidence: 1 },
      },
      constraints: [],
      requested_outputs: [],
      ambiguities: [],
      calculation_status: 'not_started',
    };

    const handlerImpossible = createLinesSolveFromImageHandler({
      fetchImpl: async () => makeOpenRouterOkResponse(JSON.stringify(impossible)),
    });
    await withServer(handlerImpossible, async (baseUrl) => {
      const { status, body } = await postJson(baseUrl, { ocrText: 'L=50, FV=65' });
      assert.equal(status, 422);
      assert.equal(body.ok, false);
      assert.equal(body.solver.status, 'blocked');
      assert.equal(body.geometry_status, 'blocked_by_solver');
      assert.equal(body.geometry, null);
      assert.ok(body.errors.some((e: string) => e.toLowerCase().includes('front-view length')));
    });

    const unresolved = {
      schema_version: '1.0',
      module: 'straight_lines',
      raw_text: 'Line AB 80 mm long, A 15 above HP, B 45 above HP',
      object_type: 'line',
      parameters: {
        true_length: { value: 80, unit: 'mm', status: 'given', source_text: '80 mm', confidence: 1 },
        point_A_height: { value: 15, unit: 'mm', status: 'given', source_text: '15 above HP', confidence: 1 },
        point_B_height: { value: 45, unit: 'mm', status: 'given', source_text: '45 above HP', confidence: 1 },
      },
      constraints: [],
      requested_outputs: [],
      ambiguities: [],
      calculation_status: 'not_started',
    };

    const handlerUnresolved = createLinesSolveFromImageHandler({
      fetchImpl: async () => makeOpenRouterOkResponse(JSON.stringify(unresolved)),
    });
    await withServer(handlerUnresolved, async (baseUrl) => {
      const { status, body } = await postJson(baseUrl, {
        ocrText: 'Line AB 80 mm long, A 15 above HP, B 45 above HP',
      });
      assert.equal(status, 200);
      assert.equal(body.geometry_status, 'unresolved_for_geometry');
      assert.equal(body.geometry, null);
      assert.equal(body.traces, null);
    });
  });
});

await test('8. public error responses redact secrets and never expose stack traces or oversized text', async () => {
  await withEnv(
    {
      OPENROUTER_API_KEY: TEST_OPENROUTER_KEY,
      OCR_SPACE_API_KEY: TEST_OCR_KEY,
    },
    async () => {
      // Upstream unexpected throw containing a secret & long message
      const handlerSecret = createLinesSolveFromImageHandler({
        extractionRunner: async () => {
          const err = new Error(
            `Upstream failure using ${TEST_OPENROUTER_KEY} and ${TEST_OCR_KEY} ` +
              'Z'.repeat(500)
          );
          err.stack = 'Error: secret stack trace\n  at internal.ts:99:1';
          throw err;
        },
      });

      await withServer(handlerSecret, async (baseUrl) => {
        const { status, body } = await postJson(baseUrl, { ocrText: SL153_OCR_TEXT });
        assert.equal(status, 500);
        assert.equal(body.ok, false);
        assert.equal(body.stage, 'internal');
        assert.equal(body.error_code, 'INTERNAL_ERROR');
        const serialized = JSON.stringify(body);
        assert.equal(serialized.includes(TEST_OPENROUTER_KEY), false);
        assert.equal(serialized.includes(TEST_OCR_KEY), false);
        assert.equal(serialized.includes('secret stack trace'), false);
        assert.ok(body.error.length <= 320);
      });

      // Direct extractLineProblemWithOpenRouter error redaction check
      await assert.rejects(
        () =>
          extractLineProblemWithOpenRouter({
            ocrText: SL153_OCR_TEXT,
            fetchImpl: async () => {
              throw new Error(`boom ${TEST_OPENROUTER_KEY}`);
            },
          }),
        (err: unknown) =>
          err instanceof LinePipelineError &&
          err.httpStatus === 502 &&
          !err.message.includes(TEST_OPENROUTER_KEY)
      );
    }
  );
});

await test('9. OpenRouter response body is bounded before JSON parsing (Content-Length and streaming)', async () => {
  await withEnv({ OPENROUTER_API_KEY: TEST_OPENROUTER_KEY }, async () => {
    // Oversized Content-Length fast-fail
    await assert.rejects(
      () =>
        extractLineProblemWithOpenRouter({
          ocrText: SL153_OCR_TEXT,
          maxResponseBytes: 512,
          fetchImpl: async () =>
            new Response('{"small": true}', {
              status: 200,
              headers: {
                'Content-Type': 'application/json',
                'Content-Length': '4096',
              },
            }),
        }),
      (err: unknown) =>
        err instanceof LinePipelineError &&
        err.httpStatus === 502 &&
        err.code === 'EXTRACTION_RESPONSE_TOO_LARGE'
    );

    // Oversized streamed body with NO Content-Length header
    await assert.rejects(
      () =>
        extractLineProblemWithOpenRouter({
          ocrText: SL153_OCR_TEXT,
          maxResponseBytes: 512,
          fetchImpl: async () => {
            const stream = new ReadableStream<Uint8Array>({
              start(controller) {
                const chunk = new TextEncoder().encode('x'.repeat(300));
                controller.enqueue(chunk);
                controller.enqueue(chunk);
                controller.close();
              },
            });
            return new Response(stream, {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          },
        }),
      (err: unknown) =>
        err instanceof LinePipelineError &&
        err.httpStatus === 502 &&
        err.code === 'EXTRACTION_RESPONSE_TOO_LARGE'
    );

    // Empty upstream body
    await assert.rejects(
      () =>
        extractLineProblemWithOpenRouter({
          ocrText: SL153_OCR_TEXT,
          fetchImpl: async () => new Response('   ', { status: 200 }),
        }),
      (err: unknown) =>
        err instanceof LinePipelineError &&
        err.httpStatus === 502 &&
        err.code === 'MALFORMED_EXTRACTION'
    );

    // Malformed upstream JSON (not just malformed model content)
    await assert.rejects(
      () =>
        extractLineProblemWithOpenRouter({
          ocrText: SL153_OCR_TEXT,
          fetchImpl: async () =>
            new Response('<html>bad gateway</html>', {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }),
        }),
      (err: unknown) =>
        err instanceof LinePipelineError &&
        err.httpStatus === 502 &&
        err.code === 'MALFORMED_EXTRACTION'
    );

    // Non-object upstream JSON
    await assert.rejects(
      () =>
        extractLineProblemWithOpenRouter({
          ocrText: SL153_OCR_TEXT,
          fetchImpl: async () =>
            new Response(JSON.stringify([{ ok: true }]), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }),
        }),
      (err: unknown) =>
        err instanceof LinePipelineError &&
        err.httpStatus === 502 &&
        err.code === 'MALFORMED_EXTRACTION'
    );
  });
});

await test('10. OpenRouter 429, non-2xx, AbortError, and array-form message content', async () => {
  await withEnv({ OPENROUTER_API_KEY: TEST_OPENROUTER_KEY }, async () => {
    await assert.rejects(
      () =>
        extractLineProblemWithOpenRouter({
          ocrText: SL153_OCR_TEXT,
          fetchImpl: async () => new Response('rate limit', { status: 429 }),
        }),
      (err: unknown) =>
        err instanceof LinePipelineError &&
        err.httpStatus === 429 &&
        err.code === 'RATE_LIMIT'
    );

    await assert.rejects(
      () =>
        extractLineProblemWithOpenRouter({
          ocrText: SL153_OCR_TEXT,
          fetchImpl: async () => new Response('server error', { status: 500 }),
        }),
      (err: unknown) =>
        err instanceof LinePipelineError &&
        err.httpStatus === 502 &&
        err.code === 'OPENROUTER_ERROR'
    );

    await assert.rejects(
      () =>
        extractLineProblemWithOpenRouter({
          ocrText: SL153_OCR_TEXT,
          fetchImpl: async () => {
            const abortErr = new Error('aborted');
            abortErr.name = 'AbortError';
            throw abortErr;
          },
        }),
      (err: unknown) =>
        err instanceof LinePipelineError &&
        err.httpStatus === 504 &&
        err.code === 'TIMEOUT'
    );

    // Array-form OpenRouter message.content parts
    const ok = await extractLineProblemWithOpenRouter({
      ocrText: SL153_OCR_TEXT,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: [
                    { type: 'text', text: JSON.stringify(makeSl153Extraction()) },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        ),
    });
    assert.equal(ok.provider, 'openrouter');
    assert.equal(ok.extraction.module, 'straight_lines');
  });
});

await test('11. client cancellation terminates Python subprocess promptly and prevents double settlement', async () => {
  // Pre-aborted signal rejects without spawning
  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(
    () =>
      runLinePipelineCli(
        { module: 'straight_lines' },
        { signal: preAborted.signal }
      ),
    (err: unknown) =>
      err instanceof LinePipelineError &&
      err.httpStatus === 499 &&
      err.code === 'CLIENT_ABORTED'
  );

  // Mid-execution cancellation kills a sleeping Python process well before sleep completes
  await withTempScript('import time; time.sleep(10)', async (scriptPath) => {
    const controller = new AbortController();
    const start = Date.now();
    setTimeout(() => controller.abort(), 150);

    await assert.rejects(
      () =>
        runLinePipelineCli(
          { module: 'straight_lines' },
          { scriptPath, timeoutMs: 8000, signal: controller.signal }
        ),
      (err: unknown) =>
        err instanceof LinePipelineError &&
        err.httpStatus === 499 &&
        err.code === 'CLIENT_ABORTED'
    );

    const elapsedMs = Date.now() - start;
    assert.ok(elapsedMs < 2000, `Expected prompt termination, took ${elapsedMs} ms`);
  });

  // Normal completion still succeeds with an active (non-aborted) signal
  const liveController = new AbortController();
  const ok = await runLinePipelineCli(
    { extraction: makeSl153Extraction(), ocr_text: SL153_OCR_TEXT },
    { signal: liveController.signal }
  );
  assert.equal(ok.ok, true);
  assert.equal(ok.geometry_status, 'generated');
});

await test('12. conflicting inputs, empty text, and absent image behavior at HTTP route', async () => {
  await withEnv({ OPENROUTER_API_KEY: TEST_OPENROUTER_KEY }, async () => {
    const handler = createLinesSolveFromImageHandler({
      ocrRunner: async () => ({
        text: SL153_OCR_TEXT,
        engine: 'ocr-space-engine-2',
        exitCode: 1,
        processingTimeMs: 42,
      }),
      fetchImpl: async () =>
        makeOpenRouterOkResponse(JSON.stringify(makeSl153Extraction())),
    });

    await withServer(handler, async (baseUrl) => {
      // Both non-empty ocrText and imageBase64 -> 400 CONFLICTING_INPUTS
      const both = await postJson(baseUrl, {
        ocrText: SL153_OCR_TEXT,
        imageBase64: TINY_PNG_DATA_URL,
      });
      assert.equal(both.status, 400);
      assert.equal(both.body.error_code, 'CONFLICTING_INPUTS');

      // Empty ocrText with no image -> 400 INVALID_REQUEST
      const emptyText = await postJson(baseUrl, { ocrText: '   ' });
      assert.equal(emptyText.status, 400);
      assert.equal(emptyText.body.error_code, 'INVALID_REQUEST');

      // Empty image with no ocrText -> 400 INVALID_IMAGE
      const emptyImg = await postJson(baseUrl, { imageBase64: '   ' });
      assert.equal(emptyImg.status, 400);
      assert.equal(emptyImg.body.error_code, 'INVALID_IMAGE');

      // Absent both -> 400 INVALID_REQUEST
      const absentBoth = await postJson(baseUrl, {});
      assert.equal(absentBoth.status, 400);
      assert.equal(absentBoth.body.error_code, 'INVALID_REQUEST');

      // Empty whitespace ocrText + valid image -> cleanly uses image path
      const emptyTextWithImg = await postJson(baseUrl, {
        ocrText: '   ',
        imageBase64: TINY_PNG_DATA_URL,
      });
      assert.equal(emptyTextWithImg.status, 200);
      assert.equal(emptyTextWithImg.body.ocr.source, 'ocr-space');
    });
  });
});

await test('13. Pydantic schema rejection redacts raw input_value, model text, and secrets', async () => {
  await withEnv({ OPENROUTER_API_KEY: TEST_OPENROUTER_KEY }, async () => {
    const poisoned = makeSl153Extraction();
    (poisoned.parameters.true_length as any).confidence = `bad-${TEST_OPENROUTER_KEY}-raw-input`;

    const handler = createLinesSolveFromImageHandler({
      fetchImpl: async () => makeOpenRouterOkResponse(JSON.stringify(poisoned)),
    });

    await withServer(handler, async (baseUrl) => {
      const { status, body } = await postJson(baseUrl, { ocrText: SL153_OCR_TEXT });
      assert.equal(status, 422);
      assert.equal(body.ok, false);
      assert.equal(body.stage, 'python_pipeline');
      assert.equal(body.error_code, 'INVALID_EXTRACTION_SCHEMA');
      const serialized = JSON.stringify(body);
      assert.equal(serialized.includes('input_value'), false);
      assert.equal(serialized.includes(TEST_OPENROUTER_KEY), false);
      assert.equal(serialized.includes('raw-input'), false);
      assert.equal(serialized.includes('Traceback'), false);
    });
  });
});

await test('14. blocked_by_ambiguity, unsupported module, OCR text cap, Python stdin cap, and HTTP oversized image', async () => {
  await withEnv({ OPENROUTER_API_KEY: TEST_OPENROUTER_KEY }, async () => {
    // Ambiguous extraction (parallel to VP + inclination_vp = 20)
    const ambiguous = makeSl153Extraction();
    (ambiguous.parameters as any).inclination_vp = {
      value: 20,
      unit: '°',
      status: 'given',
      source_text: '20° to VP',
      confidence: 1,
    };
    await withServer(
      createLinesSolveFromImageHandler({
        fetchImpl: async () => makeOpenRouterOkResponse(JSON.stringify(ambiguous)),
      }),
      async (baseUrl) => {
        const { status, body } = await postJson(baseUrl, { ocrText: SL153_OCR_TEXT });
        assert.equal(status, 200);
        assert.equal(body.geometry_status, 'blocked_by_ambiguity');
        assert.equal(body.geometry, null);
        assert.ok(body.extraction.ambiguities.length >= 1);
      }
    );

    // Unsupported module
    const planes = {
      schema_version: '1.0',
      module: 'planes',
      raw_text: 'A regular hexagonal lamina',
      object_type: 'plane',
      parameters: {},
      constraints: [],
      requested_outputs: [],
      ambiguities: [],
      calculation_status: 'not_started',
    };
    await withServer(
      createLinesSolveFromImageHandler({
        fetchImpl: async () => makeOpenRouterOkResponse(JSON.stringify(planes)),
      }),
      async (baseUrl) => {
        const { status, body } = await postJson(baseUrl, {
          ocrText: 'A regular hexagonal lamina',
        });
        assert.equal(status, 422);
        assert.equal(body.ok, false);
        assert.equal(body.solver.status, 'not_supported');
        assert.equal(body.geometry_status, 'blocked_by_solver');
        assert.equal(body.geometry, null);
      }
    );

    // Extracted OCR text > 20,000 chars
    await withServer(
      createLinesSolveFromImageHandler({
        ocrRunner: async () => ({
          text: 'X'.repeat(20_001),
          engine: 'ocr-space-engine-2',
          exitCode: 1,
          processingTimeMs: 10,
        }),
      }),
      async (baseUrl) => {
        const { status, body } = await postJson(baseUrl, {
          imageBase64: TINY_PNG_DATA_URL,
        });
        assert.equal(status, 413);
        assert.equal(body.stage, 'ocr');
        assert.equal(body.error_code, 'OCR_TEXT_TOO_LARGE');
      }
    );

    // Oversized image sent through actual Express JSON middleware (> 10 MB decoded)
    await withServer(
      createLinesSolveFromImageHandler(),
      async (baseUrl) => {
        const hugeBase64 = 'A'.repeat(14 * 1024 * 1024);
        const { status, body } = await postJson(baseUrl, {
          imageBase64: hugeBase64,
          mimeType: 'image/jpeg',
        });
        assert.equal(status, 413);
        assert.equal(body.stage, 'validation');
        assert.equal(body.error_code, 'IMAGE_TOO_LARGE');
      }
    );

    // Python stdin > 200 KB cap
    await assert.rejects(
      () =>
        runLinePipelineCli({
          extraction: { raw_text: 'A'.repeat(210 * 1024) },
        }),
      (err: unknown) =>
        err instanceof LinePipelineError &&
        err.httpStatus === 413 &&
        err.code === 'PIPELINE_INPUT_TOO_LARGE'
    );
  });
});

await test('15. missing Python script, missing executable, and invalid PYTHON_BIN are explicit', async () => {
  await assert.rejects(
    () =>
      runLinePipelineCli(
        { module: 'straight_lines' },
        { scriptPath: '/nonexistent/capybara/missing_cli.py' }
      ),
    (err: unknown) =>
      err instanceof LinePipelineError &&
      err.httpStatus === 503 &&
      err.code === 'PYTHON_SCRIPT_MISSING'
  );

  await assert.rejects(
    () =>
      runLinePipelineCli(
        { module: 'straight_lines' },
        { pythonBin: 'definitely_nonexistent_python_binary_xyz' }
      ),
    (err: unknown) =>
      err instanceof LinePipelineError &&
      err.httpStatus === 503 &&
      err.code === 'PYTHON_UNAVAILABLE'
  );

  await assert.rejects(
    () =>
      runLinePipelineCli(
        { module: 'straight_lines' },
        { pythonBin: 'python3; echo pwned' }
      ),
    (err: unknown) =>
      err instanceof LinePipelineError &&
      err.httpStatus === 500 &&
      err.code === 'INVALID_PYTHON_CONFIG'
  );
});

await test('16. actual registered Express route and direct server startup smoke test', async () => {
  // Check the real route registered on server.ts's exported Express app
  const directServer = serverApp.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => directServer.once('listening', resolve));
  const { port: appPort } = directServer.address() as AddressInfo;
  try {
    const res = await fetch(`http://127.0.0.1:${appPort}/api/lines/solve-from-image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const body = (await res.json()) as any;
    assert.equal(res.status, 400);
    assert.equal(body.ok, false);
    assert.equal(body.stage, 'validation');
    assert.equal(body.error_code, 'INVALID_REQUEST');
  } finally {
    await new Promise<void>((resolve, reject) =>
      directServer.close((err) => (err ? reject(err) : resolve()))
    );
  }

  // Reserve a free ephemeral port and verify direct entrypoint startup via tsx server.ts
  const probe = net.createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const freePort = (probe.address() as AddressInfo).port;
  await new Promise<void>((resolve, reject) =>
    probe.close((err) => (err ? reject(err) : resolve()))
  );

  const tsxBin = path.resolve(process.cwd(), 'node_modules/.bin/tsx');
  const serverProc = spawn(tsxBin, ['server.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(freePort),
      NODE_ENV: 'production',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Server startup timed out')), 10_000);
      let out = '';
      let stderr = '';
      serverProc.stdout.on('data', (chunk) => {
        out += String(chunk);
        if (out.includes(`Server listening on http://localhost:${freePort}`)) {
          clearTimeout(timer);
          resolve();
        }
      });
      serverProc.stderr.on('data', (chunk) => {
        if (stderr.length < 2048) stderr += String(chunk);
      });
      serverProc.on('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Server exited early with code ${code}: ${stderr.trim()}`));
      });
    });

    const smokeRes = await fetch(`http://127.0.0.1:${freePort}/api/lines/solve-from-image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const smokeBody = (await smokeRes.json()) as any;
    assert.equal(smokeRes.status, 400);
    assert.equal(smokeBody.error_code, 'INVALID_REQUEST');
  } finally {
    if (serverProc.exitCode === null) {
      serverProc.kill('SIGTERM');
      await new Promise<void>((resolve) => {
        const killTimer = setTimeout(() => {
          if (serverProc.exitCode === null) {
            serverProc.kill('SIGKILL');
          }
          resolve();
        }, 2000);
        serverProc.once('close', () => {
          clearTimeout(killTimer);
          resolve();
        });
      });
    }
  }
});

console.log(`ALL ${passed} LINES SOLVE-FROM-IMAGE INTEGRATION TESTS PASSED.`);
