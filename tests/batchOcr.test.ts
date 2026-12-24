/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {
  BATCH_OCR_SCHEMA_VERSION,
  DEFAULT_BATCH_SETTINGS,
  type BatchJob,
  type BatchOcrRecord,
  type GroundTruthAnnotation,
} from '../src/types/batchOcr.ts';
import {
  compareExtractions,
  computeBatchCounts,
  createEmptyExtractionPayload,
  formatQuestionId,
  revalidateRecord,
  runEngineeringChecks,
  shouldTriggerSelectiveVerification,
  validateBatchIdUniqueness,
  validateBatchRecordSchema,
} from '../src/utils/batchOcr/schemaValidator.ts';
import {
  buildBatchCsvExport,
  buildBatchJsonExport,
} from '../src/utils/batchOcr/exporters.ts';
import {
  computeCer,
  evaluateBatchMetrics,
} from '../src/utils/batchOcr/evaluation.ts';
import { BatchOcrJobQueue } from '../src/utils/batchOcr/jobQueue.ts';
import { parseRawTextToBatchPayload } from '../server/batchOcrProviders.ts';
import {
  normalizeMasterOcrText,
  parseTextToNormalizedModel,
  solveNormalizedModel,
} from '../src/utils/straightLineMasterSolver.ts';
import { isPlaneQuestionText } from '../src/utils/planeQuestionParser.ts';
import {
  detectQuestionBandsFromRowInk,
  detectQuestionStartsFromTextItems,
} from '../src/utils/batchOcr/pdfProcessor.ts';
import {
  buildBatchPdfDocument,
  generateBatchPdfArrayBuffer,
  orderRecordsForBatch,
  sanitizePdfText,
} from '../src/utils/batchOcr/pdfExporter.ts';
import {
  parsePointsFromText,
  solveBatchRecordForSketch,
} from '../src/utils/batchOcr/engineeringSketchRenderer.ts';

function makeRecord(index: number, overrides: Partial<BatchOcrRecord> = {}): BatchOcrRecord {
  const now = new Date().toISOString();
  return {
    schema_version: BATCH_OCR_SCHEMA_VERSION,
    batch_id: 'batch_test_1',
    owner_uid: 'user_123',
    question_id: formatQuestionId(index),
    source: {
      filename: `q${index}.png`,
      mime_type: 'image/png',
      file_size_bytes: 2048,
      width_px: 800,
      height_px: 600,
      image_hash: `hash_${index}`,
      page_number: null,
      crop_region: null,
      is_duplicate: false,
      duplicate_of_question_id: null,
      duplicate_disposition: 'none',
    },
    preprocessing: {
      operations: [],
      parameters: { ...DEFAULT_BATCH_SETTINGS.preprocessing },
      used_preprocessed: false,
    },
    extraction: createEmptyExtractionPayload(),
    validation: {
      schema_valid: true,
      schema_errors: [],
      engineering_checks: [],
      field_disagreements: [],
      warnings: [],
      overall_status: 'queued',
    },
    processing: {
      provider: 'tesseract_local',
      secondary_provider: null,
      model: 'tesseract.js-eng',
      operating_mode: 'standard',
      attempt_count: 0,
      max_attempts: 3,
      latency_ms: null,
      error_code: null,
      error_message: null,
      started_at: null,
      completed_at: null,
      status: 'queued',
    },
    review: {
      required: true,
      review_status: 'pending',
      corrected_by_user: false,
      original_model_snapshot: null,
      corrections: [],
      reviewed_at: null,
      reviewer_note: null,
    },
    created_at: now,
    updated_at: now,
    ...overrides,
  };
}

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`PASS: ${name}`);
}

await test('empty batch counts satisfy invariant', () => {
  const counts = computeBatchCounts([]);
  assert.equal(counts.total, 0);
  assert.equal(counts.invariant_ok, true);
});

await test('multi-image ID uniqueness & schema validity', () => {
  const recs = [1, 2, 3].map((i) => makeRecord(i));
  assert.equal(validateBatchIdUniqueness(recs).valid, true);
  for (const r of recs) {
    assert.equal(validateBatchRecordSchema(r).valid, true);
  }
  const dup = [makeRecord(1), makeRecord(1)];
  assert.equal(validateBatchIdUniqueness(dup).valid, false);
});

await test('schema validator flags duplicate without reference and user edit without snapshot', () => {
  const badDup = makeRecord(1, {
    source: {
      ...makeRecord(1).source,
      is_duplicate: true,
      duplicate_of_question_id: null,
    },
  });
  assert.equal(validateBatchRecordSchema(badDup).valid, false);

  const badReview = makeRecord(2, {
    review: {
      ...makeRecord(2).review,
      corrected_by_user: true,
      original_model_snapshot: null,
    },
  });
  assert.equal(validateBatchRecordSchema(badReview).valid, false);
});

await test('engineering checks catch conflicting straight-line parameters', () => {
  const ext = createEmptyExtractionPayload();
  ext.question_text.value =
    'A straight line AB is parallel to HP and parallel to VP with true length 60 mm.';
  ext.object_type = 'LINE';
  ext.dimensions = [
    {
      id: 'd1',
      label: 'True Length',
      raw_text: '60 mm',
      value: 60,
      unit: 'mm',
      evidence_regions: [],
      status: 'extracted',
      origin: 'visual_observation',
    },
    {
      id: 'd2',
      label: 'Front View Length',
      raw_text: '75 mm',
      value: 75,
      unit: 'mm',
      evidence_regions: [],
      status: 'extracted',
      origin: 'visual_observation',
    },
    {
      id: 'd3',
      label: 'Top View Length',
      raw_text: '80 mm',
      value: 80,
      unit: 'mm',
      evidence_regions: [],
      status: 'extracted',
      origin: 'visual_observation',
    },
    {
      id: 'd4',
      label: 'DEP',
      raw_text: '90 mm',
      value: 90,
      unit: 'mm',
      evidence_regions: [],
      status: 'extracted',
      origin: 'visual_observation',
    },
  ];
  ext.angles = [
    {
      id: 'a1',
      label: 'θ',
      reference_plane: 'HP',
      angle_type: 'true',
      raw_text: '55°',
      value_deg: 55,
      evidence_regions: [],
      status: 'extracted',
      origin: 'visual_observation',
    },
    {
      id: 'a2',
      label: 'φ',
      reference_plane: 'VP',
      angle_type: 'true',
      raw_text: '45°',
      value_deg: 45,
      evidence_regions: [],
      status: 'extracted',
      origin: 'visual_observation',
    },
  ];

  const { checks } = runEngineeringChecks(ext);
  const codes = new Set(checks.map((c) => c.code));
  assert.ok(codes.has('FV_EXCEEDS_TL'));
  assert.ok(codes.has('TV_EXCEEDS_TL'));
  assert.ok(codes.has('DEP_EXCEEDS_TL'));
  assert.ok(codes.has('THETA_PLUS_PHI_OVER_90'));
  assert.ok(codes.has('PARALLEL_HP_CONFLICT'));
  assert.ok(codes.has('PARALLEL_VP_CONFLICT'));
});

await test('engineering checks catch negative lengths, missing units, and mixed units', () => {
  const ext = createEmptyExtractionPayload();
  ext.question_text.value = 'A pentagonal lamina of side -30 and diagonal 5 cm.';
  ext.object_type = 'PLANE';
  ext.dimensions = [
    {
      id: 'd1',
      label: 'Side',
      raw_text: '-30',
      value: -30,
      unit: 'unknown',
      evidence_regions: [],
      status: 'extracted',
      origin: 'visual_observation',
    },
    {
      id: 'd2',
      label: 'Diagonal',
      raw_text: '5 cm',
      value: 5,
      unit: 'cm',
      evidence_regions: [],
      status: 'extracted',
      origin: 'visual_observation',
    },
    {
      id: 'd3',
      label: 'Thickness',
      raw_text: '2 mm',
      value: 2,
      unit: 'mm',
      evidence_regions: [],
      status: 'extracted',
      origin: 'visual_observation',
    },
  ];
  const { checks } = runEngineeringChecks(ext);
  const codes = new Set(checks.map((c) => c.code));
  assert.ok(codes.has('NEGATIVE_LENGTH'));
  assert.ok(codes.has('MISSING_UNITS'));
  assert.ok(codes.has('MIXED_UNITS'));
});

await test('deterministic parser does not invent mm when unit is missing', () => {
  const parsed = parseRawTextToBatchPayload(
    'A line AB has true length 80 long and is inclined at 30° to HP.'
  );
  assert.equal(parsed.object_type, 'LINE');
  const tl = parsed.dimensions.find((d) => d.value === 80);
  assert.ok(tl, 'Expected true length 80 to be extracted');
  assert.equal(tl.unit, 'unknown');
  assert.equal(tl.status, 'ambiguous');
});

await test('cross-model disagreement detection preserves both values', () => {
  const p = parseRawTextToBatchPayload('A line AB of true length 70 mm inclined at 30° to HP.');
  const s = parseRawTextToBatchPayload('A pentagonal lamina of side 40 mm resting on HP at 45° to HP.');
  const diffs = compareExtractions('tesseract_local', p, 'gemini_interactions', s);
  assert.ok(diffs.some((d) => d.field_path === 'extraction.object_type'));
  assert.ok(diffs.some((d) => d.field_path === 'extraction.dimensions'));
  assert.ok(diffs.some((d) => d.field_path === 'extraction.angles'));
});

await test('selective verification triggers only on uncertain/invalid records', () => {
  const clean = makeRecord(1);
  clean.extraction = parseRawTextToBatchPayload(
    'A line AB of true length 75 mm is inclined at 30° to HP and 45° to VP. Draw its projections.'
  );
  const cleanValidated = revalidateRecord(clean, DEFAULT_BATCH_SETTINGS.review_thresholds);
  assert.equal(shouldTriggerSelectiveVerification(cleanValidated).needed, false);

  const ambiguous = makeRecord(2);
  ambiguous.extraction.question_text.value = 'Line?';
  const ambValidated = revalidateRecord(ambiguous, DEFAULT_BATCH_SETTINGS.review_thresholds);
  assert.equal(shouldTriggerSelectiveVerification(ambValidated).needed, true);
});

await test('job queue handles partial failure, bounded retry, and preserves 1:1 count invariant', async () => {
  const queue = new BatchOcrJobQueue();
  const records = [1, 2, 3].map((i) => makeRecord(i));
  const attempts = new Map<string, number>();

  const out = await queue.run(
    records,
    { ...DEFAULT_BATCH_SETTINGS, concurrency: 2, max_retries: 1, base_backoff_ms: 10, min_interval_ms: 0 },
    async (rec) => {
      const n = (attempts.get(rec.question_id) || 0) + 1;
      attempts.set(rec.question_id, n);
      if (rec.question_id === 'Q0002' && n === 1) {
        return {
          ok: false,
          provider: 'tesseract_local',
          secondary_provider: null,
          model: 'mock',
          latency_ms: 5,
          error_code: 'TIMEOUT',
          error_message: 'Simulated transient timeout',
        };
      }
      if (rec.question_id === 'Q0003') {
        return {
          ok: false,
          provider: 'tesseract_local',
          secondary_provider: null,
          model: 'mock',
          latency_ms: 5,
          error_code: 'UNSUPPORTED_MIME_TYPE',
          error_message: 'Simulated permanent failure',
        };
      }
      return {
        ok: true,
        provider: 'tesseract_local',
        secondary_provider: null,
        model: 'mock',
        latency_ms: 12,
        extraction: parseRawTextToBatchPayload(
          'A line AB of true length 70 mm is inclined at 30° to HP. Draw its projections.'
        ),
      };
    },
    { onRecordUpdate: () => {} }
  );

  assert.equal(out.length, 3);
  assert.equal(attempts.get('Q0001'), 1);
  assert.equal(attempts.get('Q0002'), 2); // retried once and succeeded
  assert.equal(attempts.get('Q0003'), 1); // non-retryable failed immediately
  const counts = computeBatchCounts(out);
  assert.equal(counts.total, 3);
  assert.equal(counts.validated, 2);
  assert.equal(counts.failed, 1);
  assert.equal(counts.invariant_ok, true);
});

await test('job queue cancellation marks remaining queued items cleanly', async () => {
  const queue = new BatchOcrJobQueue();
  const records = [1, 2, 3].map((i) => makeRecord(i));
  const out = await queue.run(
    records,
    { ...DEFAULT_BATCH_SETTINGS, concurrency: 1, min_interval_ms: 0 },
    async (rec) => {
      if (rec.question_id === 'Q0001') {
        queue.cancel();
      }
      return {
        ok: true,
        provider: 'tesseract_local',
        secondary_provider: null,
        model: 'mock',
        latency_ms: 5,
        extraction: parseRawTextToBatchPayload('A line AB of true length 50 mm inclined at 30° to HP.'),
      };
    },
    { onRecordUpdate: () => {} }
  );
  const counts = computeBatchCounts(out);
  assert.equal(counts.total, 3);
  assert.equal(counts.invariant_ok, true);
  assert.ok(counts.failed >= 2);
});

await test('CSV export neutralizes formula injection & JSON supports partial export', () => {
  const r1 = makeRecord(1);
  r1.extraction.question_text.value = '=CMD|"/C calc"!A0';
  r1.validation.overall_status = 'validated';
  const r2 = makeRecord(2);
  r2.source.filename = '+malicious.png';
  r2.validation.overall_status = 'failed';

  const csv = buildBatchCsvExport([r1, r2]);
  assert.ok(csv.includes("'=CMD"), 'Expected leading = formula to be prefixed with quote');
  assert.ok(csv.includes("'+malicious.png"), 'Expected leading + formula to be prefixed with quote');

  const job: BatchJob = {
    batch_id: 'batch_test_1',
    owner_uid: 'user_123',
    name: 'Export Test',
    status: 'completed',
    question_ids: ['Q0001', 'Q0002'],
    settings: DEFAULT_BATCH_SETTINGS,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  const partial = JSON.parse(
    buildBatchJsonExport(job, [r1, r2], { onlyCompletedOrValidated: true })
  );
  assert.equal(partial.is_partial_export, true);
  assert.equal(partial.records.length, 1);
  assert.equal(partial.summary.total, 2);
});

await test('evaluation returns honest null without ground truth and accurate math with annotations', () => {
  const r1 = makeRecord(1);
  r1.extraction = parseRawTextToBatchPayload(
    'A line AB of true length 70 mm is inclined at θ = 30° to HP.'
  );
  r1.processing.latency_ms = 120;
  r1.validation.overall_status = 'validated';

  const unannotated = evaluateBatchMetrics([r1], []);
  assert.equal(unannotated.annotated_count, 0);
  assert.equal(unannotated.char_error_rate, null);
  assert.equal(unannotated.numeric_exact_match_rate, null);

  assert.equal(computeCer('abc', 'abc'), 0);
  assert.equal(computeCer('abcd', 'abxd'), 0.25);

  const gt: GroundTruthAnnotation = {
    id: 'gt1',
    owner_uid: 'user_123',
    batch_id: 'batch_test_1',
    question_id: 'Q0001',
    expected_question_text: 'A line AB of true length 70 mm is inclined at θ = 30° to HP.',
    expected_object_type: 'LINE',
    expected_dimensions: [{ label: 'TL', value: 70, unit: 'mm' }],
    expected_angles: [{ label: 'θ', value_deg: 30 }],
    expected_symbols: ['θ'],
    expected_has_ambiguity: false,
    image_quality: 'clean',
    annotated_at: new Date().toISOString(),
  };

  const annotated = evaluateBatchMetrics([r1], [gt]);
  assert.equal(annotated.annotated_count, 1);
  assert.equal(annotated.char_error_rate, 0);
  assert.equal(annotated.numeric_exact_match_rate, 1);
  assert.equal(annotated.dimension_accuracy, 1);
  assert.equal(annotated.angle_accuracy, 1);
  assert.equal(annotated.complete_question_accuracy, 1);
  assert.equal(annotated.false_acceptance_rate, 0);
  assert.equal(annotated.latency_median_ms, 120);
});

await test('noisy real-scan OCR text is handled honestly without inventing missing values', () => {
  const noisy = ': AR SC 7e AB 251 m is pars to the P and oerpen dic ulaBr 2 0mm. B is 10 mm above the HP.';
  const parsed = parseRawTextToBatchPayload(noisy);
  assert.ok(parsed.question_text.value && parsed.question_text.value.length > 0);
  const aboveHp = parsed.dimensions.find((d) => d.label === 'Distance above HP');
  assert.ok(aboveHp && aboveHp.value === 10 && aboveHp.unit === 'mm');
  assert.equal(parsed.angles.length, 0);
});

await test('PDF text-anchor detector splits multi-question digital PDF page cleanly', () => {
  const bands = detectQuestionStartsFromTextItems([
    { text: 'Q1. A line AB 70 mm long inclined at 30° to HP.', yTopNormalized: 0.08, xLeftNormalized: 0.06 },
    { text: 'Find its projections.', yTopNormalized: 0.14, xLeftNormalized: 0.06 },
    { text: 'Q2. A pentagonal lamina of side 30 mm rests on HP.', yTopNormalized: 0.42, xLeftNormalized: 0.06 },
    { text: 'Problem 3. A circular plate of dia 50 mm.', yTopNormalized: 0.72, xLeftNormalized: 0.06 },
  ]);
  assert.equal(bands.length, 3);
  assert.ok(bands[0].y < bands[1].y && bands[1].y < bands[2].y);
});

await test('PDF whitespace-gap detector splits scanned page into distinct question bands', () => {
  const rows = new Array<number>(200).fill(0);
  // Question 1: rows 10..60
  for (let i = 10; i < 60; i++) rows[i] = 0.25;
  // Blank gap: rows 60..90 (30 rows = 15% > 4.5% threshold)
  // Question 2: rows 90..140
  for (let i = 90; i < 140; i++) rows[i] = 0.3;
  // Blank gap: rows 140..165
  // Question 3: rows 165..195
  for (let i = 165; i < 195; i++) rows[i] = 0.2;
  const bands = detectQuestionBandsFromRowInk(rows);
  assert.equal(bands.length, 3);
});

await test('PDF glyph sanitizer converts engineering Unicode safely without garbling', () => {
  const clean = sanitizePdfText('θ = 30°, φ = 45°, Ø50 mm, a′ → b′, x ≤ 10');
  assert.ok(clean.includes('theta = 30 deg'));
  assert.ok(clean.includes('phi = 45 deg'));
  assert.ok(clean.includes('Dia.50 mm'));
  assert.ok(clean.includes("a' -> b'"));
  assert.ok(clean.includes('x <= 10'));
});

await test('PDF output generator produces valid %PDF- binary with Summary + N distinct question pages', () => {
  const r1 = makeRecord(1);
  r1.source.page_number = 1;
  r1.source.source_pdf_filename = 'assignment.pdf';
  r1.source.source_pdf_total_pages = 2;
  r1.extraction = parseRawTextToBatchPayload(
    'A line AB of true length 70 mm is inclined at θ = 30° to HP.'
  );
  r1.validation.overall_status = 'validated';

  const r2 = makeRecord(2);
  r2.source.page_number = 1;
  r2.source.source_pdf_filename = 'assignment.pdf';
  r2.source.source_pdf_total_pages = 2;
  r2.extraction = parseRawTextToBatchPayload(
    'A pentagonal lamina of side 35 mm rests on HP inclined at 45° to HP.'
  );
  r2.validation.overall_status = 'needs_review';

  const r3 = makeRecord(3);
  r3.processing.status = 'failed';
  r3.processing.error_code = 'TIMEOUT';
  r3.processing.error_message = 'Simulated timeout';
  r3.validation.overall_status = 'failed';

  const job: BatchJob = {
    batch_id: 'batch_pdf_test',
    owner_uid: 'user_123',
    name: 'Assignment PDF Test',
    status: 'completed',
    question_ids: ['Q0001', 'Q0002', 'Q0003'],
    settings: DEFAULT_BATCH_SETTINGS,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  const doc = buildBatchPdfDocument(job, [r1, r2, r3], {}, {
    pdfMode: 'report',
    includeSummaryPage: true,
    includeSourceImages: false,
  });
  // 1 summary cover page + 3 distinct question output pages = 4 pages
  assert.equal(doc.getNumberOfPages(), 4);

  const buf = generateBatchPdfArrayBuffer(job, [r1, r2, r3], {}, {
    pdfMode: 'report',
    includeSummaryPage: true,
    includeSourceImages: false,
  });
  const header = new TextDecoder().decode(new Uint8Array(buf.slice(0, 5)));
  assert.equal(header, '%PDF-');
  assert.ok(buf.byteLength > 2000);
});

await test('sketch solver routes Line, 3-stage Plane, Point accurately and stays honest on failed/incomplete records', () => {
  const rLine = makeRecord(1);
  rLine.extraction = parseRawTextToBatchPayload(
    'A line AB 70 mm long has end A 20 mm above HP and 25 mm in front of VP. It is inclined at 30° to HP and 45° to VP. Draw its projections.'
  );
  const sLine = solveBatchRecordForSketch(rLine);
  assert.equal(sLine.ready, true);
  assert.equal(sLine.kind, 'LINE');
  assert.ok(sLine.line && sLine.line.trueLength > 69 && sLine.line.trueLength < 71);

  const rPlane = makeRecord(2);
  rPlane.extraction = parseRawTextToBatchPayload(
    'A square lamina ABCD of 40 mm side rests on one of its edges on the HP with its surface inclined at 45° to the HP and the resting edge inclined at 30° to the VP. Draw its projections.'
  );
  const sPlane = solveBatchRecordForSketch(rPlane);
  assert.equal(sPlane.ready, true);
  assert.equal(sPlane.kind, 'PLANE');
  assert.ok(sPlane.plane && sPlane.plane.stages.length === 3);

  const pts = parsePointsFromText('Point A is 30 mm above HP and 40 mm in front of VP.');
  assert.equal(pts.length, 1);
  const rPoint = makeRecord(3);
  rPoint.extraction.object_type = 'POINT';
  rPoint.extraction.question_text.value = 'Point A is 30 mm above HP and 40 mm in front of VP.';
  const sPoint = solveBatchRecordForSketch(rPoint);
  assert.equal(sPoint.ready, true);
  assert.equal(sPoint.kind, 'POINT');

  const rFailed = makeRecord(4);
  rFailed.processing.status = 'failed';
  rFailed.processing.error_message = 'Blurry image';
  const sFailed = solveBatchRecordForSketch(rFailed);
  assert.equal(sFailed.ready, false);
  assert.equal(sFailed.kind, 'UNAVAILABLE');
});

await test('drawing sheets PDF mode outputs A4 Landscape index + N dedicated CAD vector sketch sheets', () => {
  const r1 = makeRecord(1);
  r1.extraction = parseRawTextToBatchPayload(
    'A line AB 70 mm long has end A 20 mm above HP and 25 mm in front of VP. It is inclined at 30° to HP and 45° to VP. Draw its projections.'
  );
  const r2 = makeRecord(2);
  r2.extraction = parseRawTextToBatchPayload(
    'A square lamina ABCD of 40 mm side rests on one of its edges on the HP with its surface inclined at 45° to the HP and the resting edge inclined at 30° to the VP. Draw its projections.'
  );
  const r3 = makeRecord(3);
  r3.extraction.object_type = 'POINT';
  r3.extraction.question_text.value = 'Point A is 30 mm above HP and 40 mm in front of VP.';
  const r4 = makeRecord(4);
  r4.processing.status = 'failed';
  r4.processing.error_message = 'Simulated OCR failure';

  const job: BatchJob = {
    batch_id: 'batch_sketch_pdf_test',
    owner_uid: 'user_123',
    name: 'Engineering Drawing Sketch Set',
    status: 'completed',
    question_ids: ['Q0001', 'Q0002', 'Q0003', 'Q0004'],
    settings: DEFAULT_BATCH_SETTINGS,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  const doc = buildBatchPdfDocument(job, [r1, r2, r3, r4], {}, {
    pdfMode: 'sketch_sheets',
    includeSummaryPage: true,
    includeSourceImages: false,
  });
  // 1 index sheet + 4 dedicated drawing sheets (incl. unavailable sheet for failed Q4) = 5 pages
  assert.equal(doc.getNumberOfPages(), 5);
  assert.ok(doc.internal.pageSize.getWidth() > doc.internal.pageSize.getHeight()); // Landscape

  const buf = generateBatchPdfArrayBuffer(job, [r1, r2, r3, r4], {}, {
    pdfMode: 'sketch_sheets',
    includeSummaryPage: true,
    includeSourceImages: false,
  });
  const header = new TextDecoder().decode(new Uint8Array(buf.slice(0, 5)));
  assert.equal(header, '%PDF-');
  assert.ok(buf.byteLength > 8000);
});

await test('default pipeline: 5-question batch exports EXACTLY 5 ordered drawing sheets, 2-question batch exports 2', () => {
  assert.equal(DEFAULT_BATCH_SETTINGS.primary_provider, 'existing_scan_adapter');
  assert.equal(DEFAULT_BATCH_SETTINGS.concurrency, 1);

  const qText = (i: number) =>
    `Q${i}. A line AB ${50 + i * 5} mm long has end A 20 mm above HP and 25 mm in front of VP. It is inclined at 30° to HP and 45° to VP. Draw its projections.`;
  const batch1Records = [1, 2, 3, 4, 5].map((i) => {
    const r = makeRecord(i);
    r.batch_id = 'batch_1';
    r.extraction = parseRawTextToBatchPayload(qText(i));
    return r;
  });
  const batch1Job: BatchJob = {
    batch_id: 'batch_1',
    owner_uid: 'user_123',
    name: 'Batch 1',
    status: 'completed',
    question_ids: ['Q0001', 'Q0002', 'Q0003', 'Q0004', 'Q0005'],
    settings: DEFAULT_BATCH_SETTINGS,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  // Intentionally shuffle input array to prove strict output ordering
  const shuffled = [
    batch1Records[3],
    batch1Records[1],
    batch1Records[4],
    batch1Records[0],
    batch1Records[2],
  ];
  const ordered = orderRecordsForBatch(batch1Job, shuffled);
  assert.deepEqual(
    ordered.map((r) => r.question_id),
    ['Q0001', 'Q0002', 'Q0003', 'Q0004', 'Q0005']
  );

  // Default options: MUST emit EXACTLY 5 pages (5 sketchings, strictly ordered 1..5)
  const doc5 = buildBatchPdfDocument(batch1Job, shuffled, {});
  assert.equal(doc5.getNumberOfPages(), 5);
  assert.ok(doc5.internal.pageSize.getWidth() > doc5.internal.pageSize.getHeight());

  // Batch 2 with 2 questions -> EXACTLY 2 pages
  const batch2Job: BatchJob = {
    ...batch1Job,
    batch_id: 'batch_2',
    name: 'Batch 2',
    question_ids: ['Q0001', 'Q0002'],
  };
  const doc2 = buildBatchPdfDocument(batch2Job, batch1Records.slice(0, 2), {});
  assert.equal(doc2.getNumberOfPages(), 2);
});

await test('single-question OCR parity: reuses exact ComputedLine snapshot when unedited', () => {
  const txt =
    'A line AB 72 mm long has end A 15 mm above HP and 20 mm in front of VP. It is inclined at 30° to HP and 45° to VP. Draw its projections.';
  const model = parseTextToNormalizedModel(normalizeMasterOcrText(txt), 'OCR');
  const solved = solveNormalizedModel(model);
  const line = solved.candidate_solutions[0];
  assert.ok(line);

  const rec = makeRecord(1);
  rec.extraction = parseRawTextToBatchPayload(txt);
  rec.extraction.single_ocr_solution = {
    topic: 'LINE',
    source: 'tesseract-ocr',
    raw_text: txt,
    validation_status: solved.validation_status,
    computed_line: line as unknown as Record<string, any>,
  };

  const sketch = solveBatchRecordForSketch(rec);
  assert.equal(sketch.ready, true);
  assert.equal(sketch.kind, 'LINE');
  assert.equal(sketch.statusLabel, 'SOLVED (OCR PARITY)');
  assert.equal(sketch.line?.trueLength, line.trueLength);
});

await test('regression baseline: existing single-image solver & plane detector unchanged', () => {
  const cleaned = normalizeMasterOcrText('A linc AB 75mm lone parallel to the HP');
  assert.ok(cleaned.includes('line'));
  assert.ok(cleaned.includes('long'));
  const model = parseTextToNormalizedModel(cleaned, 'OCR');
  const solution = solveNormalizedModel(model);
  assert.ok(solution !== null);
  assert.equal(isPlaneQuestionText('A pentagonal lamina of side 30 mm rests on HP.'), true);
  assert.equal(isPlaneQuestionText('A straight line AB 70 mm long inclined at 30° to HP.'), false);
});

console.log(`\nALL ${passed} BATCH OCR & REGRESSION TESTS PASSED.`);
