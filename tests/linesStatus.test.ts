/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import {
  app,
  probeLinePipelineRuntime,
} from '../server.ts';

let passed = 0;

async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err: unknown) {
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}

console.log('Running GET /api/lines/status tests...\n');

await test('probeLinePipelineRuntime reports Python, Pydantic, SymPy, and CLI presence without leaking secrets', async () => {
  const prevOcr = process.env.OCR_SPACE_API_KEY;
  const prevOr = process.env.OPENROUTER_API_KEY;
  const sentinelOcr = 'test-ocr-sentinel-should-never-appear';
  const sentinelOr = 'test-or-sentinel-should-never-appear';
  process.env.OCR_SPACE_API_KEY = sentinelOcr;
  process.env.OPENROUTER_API_KEY = sentinelOr;

  try {
    const status = await probeLinePipelineRuntime();
    const raw = JSON.stringify(status);
    assert.equal(status.ok, true);
    assert.equal(status.python_found, true);
    assert.equal(status.pydantic_available, true);
    assert.equal(status.sympy_available, true);
    assert.equal(status.cli_present, true);
    assert.equal(status.ocr_space_configured, true);
    assert.equal(status.openrouter_configured, true);
    assert.equal(typeof status.python_version, 'string');
    assert.equal(typeof status.pydantic_version, 'string');
    assert.equal(typeof status.sympy_version, 'string');
    assert.equal(status.error, null);
    assert.equal(raw.includes(sentinelOcr), false, 'OCR key must never appear in status payload');
    assert.equal(raw.includes(sentinelOr), false, 'OpenRouter key must never appear in status payload');
  } finally {
    if (prevOcr === undefined) delete process.env.OCR_SPACE_API_KEY;
    else process.env.OCR_SPACE_API_KEY = prevOcr;
    if (prevOr === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = prevOr;
  }
});

await test('probeLinePipelineRuntime reports false booleans for missing keys and fails cleanly on invalid PYTHON_BIN or missing CLI', async () => {
  const prevOcr = process.env.OCR_SPACE_API_KEY;
  const prevOcrLegacy = process.env.OCRSPACE_API_KEY;
  const prevOr = process.env.OPENROUTER_API_KEY;
  delete process.env.OCR_SPACE_API_KEY;
  delete process.env.OCRSPACE_API_KEY;
  delete process.env.OPENROUTER_API_KEY;

  try {
    const missingCli = await probeLinePipelineRuntime({
      scriptPath: '/nonexistent/cli.py',
    });
    assert.equal(missingCli.ok, false);
    assert.equal(missingCli.cli_present, false);
    assert.equal(missingCli.ocr_space_configured, false);
    assert.equal(missingCli.openrouter_configured, false);

    const invalidBin = await probeLinePipelineRuntime({
      pythonBin: 'python3; echo pwn',
    });
    assert.equal(invalidBin.ok, false);
    assert.equal(invalidBin.python_found, false);
    assert.equal(invalidBin.error?.includes('pwn'), false);

    const missingBin = await probeLinePipelineRuntime({
      pythonBin: '/nonexistent/python3-missing',
    });
    assert.equal(missingBin.ok, false);
    assert.equal(missingBin.python_found, false);
  } finally {
    if (prevOcr === undefined) delete process.env.OCR_SPACE_API_KEY;
    else process.env.OCR_SPACE_API_KEY = prevOcr;
    if (prevOcrLegacy === undefined) delete process.env.OCRSPACE_API_KEY;
    else process.env.OCRSPACE_API_KEY = prevOcrLegacy;
    if (prevOr === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = prevOr;
  }
});

await test('registered Express GET /api/lines/status returns HTTP 200 with expected contract', async () => {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  try {
    const res = await fetch(`http://127.0.0.1:${address.port}/api/lines/status`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body.ok, true);
    assert.equal(body.python_found, true);
    assert.equal(body.pydantic_available, true);
    assert.equal(body.sympy_available, true);
    assert.equal(body.cli_present, true);
    assert.equal(typeof body.ocr_space_configured, 'boolean');
    assert.equal(typeof body.openrouter_configured, 'boolean');
    assert.equal(body.error, null);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

console.log(`\nDone: ${passed} passed.`);
