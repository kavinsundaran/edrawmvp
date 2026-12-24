/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  type BatchEvaluationMetrics,
  type BatchOcrRecord,
  type GroundTruthAnnotation,
} from '../../types/batchOcr.ts';

/**
 * Standard Levenshtein edit distance for Character Error Rate (CER).
 */
export function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Array<number>(n + 1);
  let curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[n];
}

export function computeCer(expected: string, actual: string): number | null {
  const ref = expected.trim();
  if (!ref) return null;
  const hyp = actual.trim();
  return levenshteinDistance(ref, hyp) / ref.length;
}

function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function mean(nums: number[]): number | null {
  if (nums.length === 0) return null;
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}

/**
 * Honest evaluation engine: returns null for metrics that cannot be computed
 * without manual ground-truth annotations. Never fabricates scores.
 */
export function evaluateBatchMetrics(
  records: BatchOcrRecord[],
  annotations: GroundTruthAnnotation[]
): BatchEvaluationMetrics {
  const notes: string[] = [];
  const annMap = new Map<string, GroundTruthAnnotation>();
  for (const a of annotations) annMap.set(a.question_id, a);

  const latencies = records
    .map((r) => r.processing.latency_ms)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
    .sort((a, b) => a - b);

  const reviewCount = records.filter((r) => r.validation.overall_status === 'needs_review').length;
  const manual_review_rate = records.length > 0 ? reviewCount / records.length : null;

  const matchedPairs: Array<{ rec: BatchOcrRecord; gt: GroundTruthAnnotation }> = [];
  for (const rec of records) {
    const gt = annMap.get(rec.question_id);
    if (gt) matchedPairs.push({ rec, gt });
  }

  if (matchedPairs.length === 0) {
    notes.push(
      'No ground-truth annotations recorded yet. Accuracy metrics remain N/A until you annotate expected values.'
    );
    return {
      annotated_count: 0,
      char_error_rate: null,
      numeric_exact_match_rate: null,
      dimension_accuracy: null,
      angle_accuracy: null,
      symbol_accuracy: null,
      complete_question_accuracy: null,
      false_acceptance_rate: null,
      ambiguity_detection_recall: null,
      manual_review_rate,
      latency_mean_ms: mean(latencies),
      latency_median_ms: percentile(latencies, 50),
      latency_p95_ms: percentile(latencies, 95),
      breakdown_by_provider: buildProviderBreakdown(records, annMap),
      breakdown_by_quality: [],
      notes,
    };
  }

  let cerSum = 0;
  let cerCount = 0;
  let numExactHits = 0;
  let numTotal = 0;
  let dimHits = 0;
  let dimTotal = 0;
  let angHits = 0;
  let angTotal = 0;
  let symHits = 0;
  let symTotal = 0;
  let completeHits = 0;
  let autoValidatedCount = 0;
  let falseAcceptedCount = 0;
  let gtAmbiguousCount = 0;
  let gtAmbiguousCaught = 0;

  for (const { rec, gt } of matchedPairs) {
    const cer = computeCer(gt.expected_question_text, rec.extraction.question_text.value || '');
    if (cer !== null) {
      cerSum += cer;
      cerCount++;
    }

    const actualDimVals = rec.extraction.dimensions
      .map((d) => d.value)
      .filter((v): v is number => v !== null);
    let qDimAllHit = true;
    for (const expDim of gt.expected_dimensions) {
      dimTotal++;
      numTotal++;
      const hit = rec.extraction.dimensions.some(
        (d) => d.value !== null && Math.abs(d.value - expDim.value) < 0.01 && (expDim.unit === 'unknown' || d.unit === expDim.unit)
      );
      const valHit = actualDimVals.some((v) => Math.abs(v - expDim.value) < 0.01);
      if (hit) dimHits++;
      else qDimAllHit = false;
      if (valHit) numExactHits++;
    }

    const actualAngVals = rec.extraction.angles
      .map((a) => a.value_deg)
      .filter((v): v is number => v !== null);
    let qAngAllHit = true;
    for (const expAng of gt.expected_angles) {
      angTotal++;
      numTotal++;
      const hit = actualAngVals.some((v) => Math.abs(v - expAng.value_deg) < 0.1);
      if (hit) {
        angHits++;
        numExactHits++;
      } else {
        qAngAllHit = false;
      }
    }

    let qSymAllHit = true;
    const actualSyms = new Set(rec.extraction.symbols.map((s) => s.raw_symbol.toLowerCase()));
    for (const expSym of gt.expected_symbols) {
      symTotal++;
      if (actualSyms.has(expSym.toLowerCase())) {
        symHits++;
      } else {
        qSymAllHit = false;
      }
    }

    const objTypeMatch =
      gt.expected_object_type === 'UNKNOWN' ||
      rec.extraction.object_type === gt.expected_object_type;
    const isCompleteMatch = objTypeMatch && qDimAllHit && qAngAllHit && qSymAllHit;
    if (isCompleteMatch) completeHits++;

    if (rec.validation.overall_status === 'validated' && !rec.review.corrected_by_user) {
      autoValidatedCount++;
      if (!isCompleteMatch) falseAcceptedCount++;
    }

    if (gt.expected_has_ambiguity) {
      gtAmbiguousCount++;
      if (
        rec.validation.overall_status === 'needs_review' ||
        rec.extraction.missing_information.length > 0
      ) {
        gtAmbiguousCaught++;
      }
    }
  }

  return {
    annotated_count: matchedPairs.length,
    char_error_rate: cerCount > 0 ? cerSum / cerCount : null,
    numeric_exact_match_rate: numTotal > 0 ? numExactHits / numTotal : null,
    dimension_accuracy: dimTotal > 0 ? dimHits / dimTotal : null,
    angle_accuracy: angTotal > 0 ? angHits / angTotal : null,
    symbol_accuracy: symTotal > 0 ? symHits / symTotal : null,
    complete_question_accuracy: completeHits / matchedPairs.length,
    false_acceptance_rate: autoValidatedCount > 0 ? falseAcceptedCount / autoValidatedCount : null,
    ambiguity_detection_recall: gtAmbiguousCount > 0 ? gtAmbiguousCaught / gtAmbiguousCount : null,
    manual_review_rate,
    latency_mean_ms: mean(latencies),
    latency_median_ms: percentile(latencies, 50),
    latency_p95_ms: percentile(latencies, 95),
    breakdown_by_provider: buildProviderBreakdown(records, annMap),
    breakdown_by_quality: buildQualityBreakdown(matchedPairs),
    notes,
  };
}

function buildProviderBreakdown(
  records: BatchOcrRecord[],
  annMap: Map<string, GroundTruthAnnotation>
) {
  const groups = new Map<string, BatchOcrRecord[]>();
  for (const r of records) {
    const key = r.processing.provider || 'unassigned';
    const arr = groups.get(key) || [];
    arr.push(r);
    groups.set(key, arr);
  }

  return Array.from(groups.entries()).map(([provider, recs]) => {
    const lats = recs
      .map((r) => r.processing.latency_ms)
      .filter((v): v is number => typeof v === 'number');
    let cerSum = 0;
    let cerCount = 0;
    let numHits = 0;
    let numTotal = 0;
    for (const r of recs) {
      const gt = annMap.get(r.question_id);
      if (!gt) continue;
      const cer = computeCer(gt.expected_question_text, r.extraction.question_text.value || '');
      if (cer !== null) {
        cerSum += cer;
        cerCount++;
      }
      for (const d of gt.expected_dimensions) {
        numTotal++;
        if (r.extraction.dimensions.some((x) => x.value !== null && Math.abs(x.value - d.value) < 0.01)) {
          numHits++;
        }
      }
    }
    return {
      provider,
      count: recs.length,
      cer: cerCount > 0 ? cerSum / cerCount : null,
      numeric_exact_match: numTotal > 0 ? numHits / numTotal : null,
      review_rate: recs.filter((r) => r.validation.overall_status === 'needs_review').length / recs.length,
      mean_latency_ms: mean(lats),
    };
  });
}

function buildQualityBreakdown(
  matchedPairs: Array<{ rec: BatchOcrRecord; gt: GroundTruthAnnotation }>
) {
  const groups = new Map<string, Array<{ rec: BatchOcrRecord; gt: GroundTruthAnnotation }>>();
  for (const pair of matchedPairs) {
    const key = pair.gt.image_quality || 'unknown';
    const arr = groups.get(key) || [];
    arr.push(pair);
    groups.set(key, arr);
  }
  return Array.from(groups.entries()).map(([quality, pairs]) => {
    let cerSum = 0;
    let cerCount = 0;
    let numHits = 0;
    let numTotal = 0;
    for (const { rec, gt } of pairs) {
      const cer = computeCer(gt.expected_question_text, rec.extraction.question_text.value || '');
      if (cer !== null) {
        cerSum += cer;
        cerCount++;
      }
      for (const d of gt.expected_dimensions) {
        numTotal++;
        if (rec.extraction.dimensions.some((x) => x.value !== null && Math.abs(x.value - d.value) < 0.01)) {
          numHits++;
        }
      }
    }
    return {
      quality,
      count: pairs.length,
      cer: cerCount > 0 ? cerSum / cerCount : null,
      numeric_exact_match: numTotal > 0 ? numHits / numTotal : null,
    };
  });
}
