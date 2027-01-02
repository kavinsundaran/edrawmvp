/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {
  DeepSeekError,
  buildAndValidateDeepSeekResult,
  extractEngineeringParametersWithDeepSeek,
  normalizeAngleToDeg,
  normalizeLengthToMm,
} from '../server/deepseekExtractor.ts';

async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  console.log(`PASS: ${name}`);
}

await test('length normalization converts cm, m, in to mm and preserves unknown unit', () => {
  assert.deepEqual(normalizeLengthToMm(8, 'cm'), { valueMm: 80, sourceUnit: 'cm', converted: true });
  assert.deepEqual(normalizeLengthToMm(0.075, 'm'), { valueMm: 75, sourceUnit: 'm', converted: true });
  assert.deepEqual(normalizeLengthToMm(2, 'in'), { valueMm: 50.8, sourceUnit: 'in', converted: true });
  assert.deepEqual(normalizeLengthToMm(40, 'mm'), { valueMm: 40, sourceUnit: 'mm', converted: false });
  assert.deepEqual(normalizeLengthToMm(40, null), { valueMm: null, sourceUnit: 'unknown', converted: false });
});

await test('angle normalization converts rad to deg and preserves unknown unit', () => {
  assert.deepEqual(normalizeAngleToDeg(30, '°'), { valueDeg: 30, sourceUnit: 'deg', converted: false });
  const rad = normalizeAngleToDeg(Math.PI / 6, 'rad');
  assert.equal(rad.valueDeg, 30);
  assert.equal(rad.converted, true);
  assert.deepEqual(normalizeAngleToDeg(45, undefined), { valueDeg: null, sourceUnit: 'unknown', converted: false });
});

await test('missing values stay null and unknown units trigger ambiguity warnings', () => {
  const result = buildAndValidateDeepSeekResult(
    {
      problem_type: 'LINE',
      question_text: 'A line AB of length 8 cm is inclined at 30° to HP. End A is 15 above HP.',
      known_parameters: [
        { name: 'True Length', value: 8, unit: 'cm', source_phrase: 'length 8 cm', category: 'length' },
        { name: 'Theta', value: 30, unit: 'deg', source_phrase: '30° to HP', category: 'angle', reference_plane: 'HP', angle_type: 'true' },
        { name: 'End A above HP', value: 15, unit: 'unknown', source_phrase: '15 above HP', category: 'offset' },
      ],
      unknown_parameters: ['Distance of end A from VP', 'Inclination to VP'],
      ambiguities: [
        { field: 'End A above HP', source_phrase: '15 above HP', reason: 'Unit omitted in OCR text.', severity: 'warning' },
      ],
      legacy_line_fields: {
        line_name: 'AB',
        start_point: 'A',
        end_point: 'B',
        true_length_mm: null,
        p_above_hp_mm: null,
        p_in_front_of_vp_mm: null,
        q_above_hp_mm: null,
        q_in_front_of_vp_mm: null,
        theta_hp_deg: 30,
        phi_vp_deg: null,
        is_parallel_to_hp: false,
        is_parallel_to_vp: false,
        is_perpendicular_to_hp: false,
        is_perpendicular_to_vp: false,
      },
    },
    'A line AB of length 8 cm is inclined at 30° to HP. End A is 15 above HP.',
    'deepseek-chat',
    120
  );

  assert.equal(result.solver_schema.true_length_mm, 80); // normalized from 8 cm
  assert.equal(result.solver_schema.p_in_front_of_vp_mm, null); // never invented
  assert.equal(result.solver_schema.phi_vp_deg, null); // never invented
  assert.equal(result.unknown_parameters.length, 2);
  assert.ok(result.ambiguities.length >= 1);
  assert.equal(result.extraction.object_type, 'LINE');
  assert.ok(result.validation.warnings.some((w) => w.includes('Converted length')));
});

await test('contradictory parameters set ready_for_solver=false', () => {
  const result = buildAndValidateDeepSeekResult(
    {
      problem_type: 'LINE',
      question_text: 'A line AB 60 mm long has front view 75 mm and is inclined at 60° to HP and 45° to VP.',
      known_parameters: [
        { name: 'True Length', value: 60, unit: 'mm', source_phrase: '60 mm long', category: 'length' },
        { name: 'Front View Length', value: 75, unit: 'mm', source_phrase: 'front view 75 mm', category: 'length' },
        { name: 'Theta', value: 60, unit: 'deg', source_phrase: '60° to HP', category: 'angle', reference_plane: 'HP', angle_type: 'true' },
        { name: 'Phi', value: 45, unit: 'deg', source_phrase: '45° to VP', category: 'angle', reference_plane: 'VP', angle_type: 'true' },
      ],
      unknown_parameters: [],
      ambiguities: [],
      legacy_line_fields: {
        is_parallel_to_hp: true,
        is_perpendicular_to_hp: true,
      },
    },
    'A line AB 60 mm long has front view 75 mm and is inclined at 60° to HP and 45° to VP.',
    'deepseek-chat',
    50
  );

  assert.equal(result.validation.ready_for_solver, false);
  const codes = result.validation.engineering_checks.map((c) => c.code);
  assert.ok(codes.includes('FV_EXCEEDS_TL'));
  assert.ok(codes.includes('THETA_PLUS_PHI_OVER_90'));
  assert.ok(codes.includes('HP_PARALLEL_PERPENDICULAR_CONFLICT'));
});

await test('missing API key returns PROVIDER_UNCONFIGURED (503)', async () => {
  const prev = process.env.DEEPSEEK_API_KEY;
  delete process.env.DEEPSEEK_API_KEY;
  delete process.env.DEEPSEEK_KEY;
  try {
    await assert.rejects(
      () => extractEngineeringParametersWithDeepSeek({ ocrText: 'A line AB 70 mm long.' }),
      (err: unknown) => err instanceof DeepSeekError && err.code === 'PROVIDER_UNCONFIGURED' && err.httpStatus === 503
    );
  } finally {
    if (prev !== undefined) process.env.DEEPSEEK_API_KEY = prev;
  }
});

await test('handles rate limit (429), malformed JSON (502), blank JSON (502), and valid response', async () => {
  const prev = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = 'sk-test-placeholder-key-123456';
  try {
    // Rate limit
    await assert.rejects(
      () =>
        extractEngineeringParametersWithDeepSeek({
          ocrText: 'A line AB 70 mm long.',
          fetchImpl: async () => new Response('rate limit', { status: 429 }),
        }),
      (err: unknown) => err instanceof DeepSeekError && err.code === 'RATE_LIMIT' && err.httpStatus === 429
    );

    // Blank JSON (DeepSeek documented edge case)
    await assert.rejects(
      () =>
        extractEngineeringParametersWithDeepSeek({
          ocrText: 'A line AB 70 mm long.',
          fetchImpl: async () =>
            new Response(JSON.stringify({ choices: [{ message: { content: '   ' } }] }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }),
        }),
      (err: unknown) => err instanceof DeepSeekError && err.code === 'MALFORMED_RESPONSE'
    );

    // Malformed JSON
    await assert.rejects(
      () =>
        extractEngineeringParametersWithDeepSeek({
          ocrText: 'A line AB 70 mm long.',
          fetchImpl: async () =>
            new Response(JSON.stringify({ choices: [{ message: { content: '{bad json' } }] }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }),
        }),
      (err: unknown) => err instanceof DeepSeekError && err.code === 'MALFORMED_RESPONSE'
    );

    // Valid mocked DeepSeek response
    let capturedUrl = '';
    let capturedBody: any = null;
    const ok = await extractEngineeringParametersWithDeepSeek({
      ocrText: 'Draw a line AB 80 mm long inclined at 30° to HP and 45° to VP. Point A is 15 mm above HP and 10 mm in front of VP.',
      fetchImpl: async (url, init) => {
        capturedUrl = String(url);
        capturedBody = JSON.parse(String(init?.body || '{}'));
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    problem_type: 'LINE',
                    question_text:
                      'Draw a line AB 80 mm long inclined at 30° to HP and 45° to VP. Point A is 15 mm above HP and 10 mm in front of VP.',
                    object_name: 'AB',
                    required_task: 'Draw projections',
                    known_parameters: [
                      { name: 'True Length', value: 80, unit: 'mm', source_phrase: '80 mm long', category: 'length' },
                      { name: 'Theta', value: 30, unit: 'deg', source_phrase: '30° to HP', category: 'angle', reference_plane: 'HP', angle_type: 'true' },
                      { name: 'Phi', value: 45, unit: 'deg', source_phrase: '45° to VP', category: 'angle', reference_plane: 'VP', angle_type: 'true' },
                      { name: 'End A above HP', value: 15, unit: 'mm', source_phrase: '15 mm above HP', category: 'offset' },
                      { name: 'End A in front of VP', value: 10, unit: 'mm', source_phrase: '10 mm in front of VP', category: 'offset' },
                    ],
                    unknown_parameters: [],
                    ambiguities: [],
                    legacy_line_fields: {
                      line_name: 'AB',
                      start_point: 'A',
                      end_point: 'B',
                      true_length_mm: 80,
                      p_above_hp_mm: 15,
                      p_in_front_of_vp_mm: 10,
                      theta_hp_deg: 30,
                      phi_vp_deg: 45,
                      is_parallel_to_hp: false,
                      is_parallel_to_vp: false,
                      is_perpendicular_to_hp: false,
                      is_perpendicular_to_vp: false,
                    },
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      },
    });

    assert.equal(capturedUrl, 'https://api.deepseek.com/chat/completions');
    assert.equal(capturedBody.response_format.type, 'json_object');
    assert.equal(capturedBody.model, 'deepseek-chat');
    assert.equal(ok.validation.schema_valid, true);
    assert.equal(ok.validation.ready_for_solver, true);
    assert.equal(ok.solver_schema.true_length_mm, 80);
    assert.equal(ok.solver_schema.theta_hp_deg, 30);
    assert.equal(ok.solver_schema.phi_vp_deg, 45);
    assert.equal(ok.solver_schema.p_above_hp_mm, 15);
    assert.equal(ok.solver_schema.p_in_front_of_vp_mm, 10);
  } finally {
    if (prev !== undefined) process.env.DEEPSEEK_API_KEY = prev;
    else delete process.env.DEEPSEEK_API_KEY;
  }
});

console.log('ALL 6 DEEPSEEK EXTRACTOR TESTS PASSED.');
