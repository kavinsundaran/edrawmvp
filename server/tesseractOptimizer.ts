/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Isolated Tesseract.js (7.0.0) OCR Optimizer.
 *
 * Responsibility A (strictly OCR pixel -> text recognition ONLY):
 * - Preserves the existing tesseract.js 7.0.0 engine and `eng` traineddata.
 * - Does NOT apply a global restrictive character whitelist.
 * - Does NOT inject domain formulas or math prompts into Tesseract.
 * - Selects PSM based on layout hint and empirical multi-PSM scoring.
 * - Rejects empty/0-word high-confidence false positives.
 * - Extracts real word-level confidence scores directly from Tesseract output.
 * - Rollback switch: set TESSERACT_OPTIMIZER=off to revert to baseline bare recognize().
 */

export type TesseractLayoutHint = 'auto' | 'single_block' | 'single_line' | 'sparse_text';

export interface TesseractWordConfidence {
  text: string;
  confidence: number;
}

export interface TesseractCandidateSummary {
  psm: number;
  psm_label: string;
  dpi: string;
  char_count: number;
  word_count: number;
  mean_word_confidence: number;
  page_confidence: number;
  eng_token_hits: number;
  score: number;
  latency_ms: number;
  selected: boolean;
  rejected_reason?: string;
}

export interface TesseractOptimizedResult {
  rawText: string;
  confidence: number;
  words: TesseractWordConfidence[];
  psmUsed: number;
  psmLabel: string;
  oemUsed: number;
  dpiUsed: string;
  optimizerEnabled: boolean;
  candidates: TesseractCandidateSummary[];
  latencyMs: number;
  engineVersion: string;
}

export interface TesseractOptimizerOptions {
  layoutHint?: TesseractLayoutHint;
  dpi?: string;
  /** Force baseline bare recognize() even if TESSERACT_OPTIMIZER is not 'off' */
  forceBaseline?: boolean;
  /** When false, evaluates all candidate PSMs without early exit (useful for benchmarking). */
  allowEarlyExit?: boolean;
  /** Optional explicit PSM list override (numeric Tesseract PSM values). */
  psmCandidates?: number[];
  /** Optional custom abort signal */
  signal?: AbortSignal;
}

const PSM_LABELS: Record<number, string> = {
  0: 'OSD_ONLY',
  1: 'AUTO_OSD',
  2: 'AUTO_ONLY',
  3: 'AUTO',
  4: 'SINGLE_COLUMN',
  5: 'SINGLE_BLOCK_VERT_TEXT',
  6: 'SINGLE_BLOCK',
  7: 'SINGLE_LINE',
  8: 'SINGLE_WORD',
  9: 'CIRCLE_WORD',
  10: 'SINGLE_CHAR',
  11: 'SPARSE_TEXT',
  12: 'SPARSE_TEXT_OSD',
  13: 'RAW_LINE',
};

// Lightweight lexical anchor count for scoring OCR readability ONLY (never alters text)
const READABILITY_ANCHOR_RE =
  /\b(?:line|point|plane|hp|vp|xy|fv|tv|mm|cm|above|below|front|behind|inclined|parallel|perpendicular|draw|projections?|trace|elevation|plan|end|length|theta|phi|deg|degrees?)\b/gi;

function extractWordsFromData(data: any): TesseractWordConfidence[] {
  const words: TesseractWordConfidence[] = [];
  if (!data) return words;

  // Tesseract.js v7 nests words under blocks -> paragraphs -> lines -> words
  if (Array.isArray(data.blocks)) {
    for (const block of data.blocks) {
      if (!Array.isArray(block?.paragraphs)) continue;
      for (const para of block.paragraphs) {
        if (!Array.isArray(para?.lines)) continue;
        for (const line of para.lines) {
          if (!Array.isArray(line?.words)) continue;
          for (const w of line.words) {
            const text = typeof w?.text === 'string' ? w.text.trim() : '';
            if (!text) continue;
            const conf = typeof w?.confidence === 'number' && Number.isFinite(w.confidence)
              ? w.confidence
              : 0;
            words.push({ text, confidence: Math.round(conf * 10) / 10 });
          }
        }
      }
    }
  }

  // Fallback for older/flat shapes
  if (words.length === 0 && Array.isArray(data.words)) {
    for (const w of data.words) {
      const text = typeof w?.text === 'string' ? w.text.trim() : '';
      if (!text) continue;
      const conf = typeof w?.confidence === 'number' && Number.isFinite(w.confidence)
        ? w.confidence
        : 0;
      words.push({ text, confidence: Math.round(conf * 10) / 10 });
    }
  }

  return words;
}

function countAlnumChars(text: string): number {
  const matches = text.match(/[A-Za-z0-9]/g);
  return matches ? matches.length : 0;
}

function countEngineeringAnchors(text: string): number {
  const matches = text.match(READABILITY_ANCHOR_RE);
  return matches ? new Set(matches.map((m) => m.toLowerCase())).size : 0;
}

/**
 * Honest candidate scoring:
 * - Strictly rejects empty or zero-alnum outputs (prevents the Tesseract 95%-confidence empty-output trap).
 * - Balances meaningful character yield, word-level confidence, and readability anchors.
 * - Does NOT penalize or drop prose, punctuation, math symbols, or units.
 */
function scoreCandidate(
  text: string,
  pageConf: number,
  words: TesseractWordConfidence[]
): { score: number; meanWordConf: number; alnumCount: number; anchorHits: number; rejectedReason?: string } {
  const trimmed = (text || '').trim();
  const alnumCount = countAlnumChars(trimmed);
  const wordCount = words.length;
  const meanWordConf =
    wordCount > 0
      ? Math.round((words.reduce((sum, w) => sum + w.confidence, 0) / wordCount) * 10) / 10
      : 0;

  if (!trimmed || alnumCount < 2) {
    return {
      score: 0,
      meanWordConf: 0,
      alnumCount,
      anchorHits: 0,
      rejectedReason: 'empty_or_insufficient_text',
    };
  }

  const effectiveConf = wordCount > 0 ? meanWordConf : Math.max(0, Math.min(100, pageConf || 0));
  const anchorHits = countEngineeringAnchors(trimmed);

  // Measure alpha/digit coherence so noisy symbol soup doesn't outscore clean prose
  const symbolNoiseRatio = Math.max(0, 1 - alnumCount / Math.max(1, trimmed.replace(/\s+/g, '').length));
  const noisePenalty = symbolNoiseRatio > 0.45 ? (symbolNoiseRatio - 0.45) * 40 : 0;

  // Sub-linear length factor rewards recovering full sentences without infinitely inflating garbage
  const lengthFactor = Math.min(1.6, Math.log10(alnumCount + 10) - 0.85);
  const anchorBonus = Math.min(24, anchorHits * 3.5);
  const baseScore = effectiveConf * Math.max(0.25, lengthFactor) + anchorBonus - noisePenalty;

  return {
    score: Math.round(Math.max(0, baseScore) * 100) / 100,
    meanWordConf,
    alnumCount,
    anchorHits,
  };
}

function getCandidatePsmList(layoutHint: TesseractLayoutHint, override?: number[]): number[] {
  if (override && override.length > 0) {
    return Array.from(new Set(override.filter((n) => Number.isInteger(n) && n >= 0 && n <= 13)));
  }
  switch (layoutHint) {
    case 'single_line':
      return [7, 6]; // SINGLE_LINE, fallback SINGLE_BLOCK
    case 'single_block':
      return [6, 3, 11]; // SINGLE_BLOCK, AUTO, SPARSE_TEXT
    case 'sparse_text':
      return [11, 3, 6]; // SPARSE_TEXT, AUTO, SINGLE_BLOCK
    case 'auto':
    default:
      // Real-world benchmark showed SINGLE_BLOCK recovers text on single-card photos
      // where AUTO returns 0 chars, while AUTO & SPARSE_TEXT excel on dense/multi-region pages.
      return [6, 3, 11];
  }
}

export function isTesseractOptimizerEnabled(): boolean {
  const flag = (process.env.TESSERACT_OPTIMIZER || '').trim().toLowerCase();
  return flag !== 'off' && flag !== 'false' && flag !== '0';
}

export async function runOptimizedTesseract(
  imageInput: Buffer | string,
  options: TesseractOptimizerOptions = {}
): Promise<TesseractOptimizedResult> {
  const totalStart = Date.now();
  const optimizerEnabled = !options.forceBaseline && isTesseractOptimizerEnabled();
  const layoutHint: TesseractLayoutHint = options.layoutHint || 'auto';
  const dpiUsed = options.dpi || '300';
  const allowEarlyExit = options.allowEarlyExit !== false;

  const { createWorker, OEM } = await import('tesseract.js');
  const oemUsed = OEM.LSTM_ONLY; // 1 — standard LSTM engine in Tesseract 7.0.0

  let worker: any = null;
  try {
    // Baseline rollback path — exact original bare createWorker('eng') -> recognize()
    if (!optimizerEnabled) {
      worker = await createWorker('eng');
      const passStart = Date.now();
      const ret = await worker.recognize(imageInput, {}, { blocks: true });
      const rawText = typeof ret?.data?.text === 'string' ? ret.data.text : '';
      const pageConf = typeof ret?.data?.confidence === 'number' ? Math.round(ret.data.confidence * 10) / 10 : 0;
      const words = extractWordsFromData(ret?.data);
      const scored = scoreCandidate(rawText, pageConf, words);
      const passMs = Date.now() - passStart;
      return {
        rawText,
        confidence: words.length > 0 ? scored.meanWordConf : scored.alnumCount > 0 ? pageConf : 0,
        words,
        psmUsed: 3,
        psmLabel: PSM_LABELS[3],
        oemUsed: OEM.DEFAULT,
        dpiUsed: 'default',
        optimizerEnabled: false,
        candidates: [
          {
            psm: 3,
            psm_label: PSM_LABELS[3],
            dpi: 'default',
            char_count: rawText.trim().length,
            word_count: words.length,
            mean_word_confidence: scored.meanWordConf,
            page_confidence: pageConf,
            eng_token_hits: scored.anchorHits,
            score: scored.score,
            latency_ms: passMs,
            selected: true,
            rejected_reason: scored.rejectedReason,
          },
        ],
        latencyMs: Date.now() - totalStart,
        engineVersion: '7.0.0',
      };
    }

    // Optimized path: reuse a single worker across candidate PSM evaluations
    worker = await createWorker('eng', oemUsed);
    const psmList = getCandidatePsmList(layoutHint, options.psmCandidates);

    const candidateRecords: TesseractCandidateSummary[] = [];
    let best: {
      rawText: string;
      confidence: number;
      words: TesseractWordConfidence[];
      psm: number;
      score: number;
      index: number;
    } | null = null;

    for (let i = 0; i < psmList.length; i++) {
      if (options.signal?.aborted) {
        throw new Error('OCR aborted');
      }
      const psm = psmList[i];
      const passStart = Date.now();

      // NOTE: Deliberately NO global tessedit_char_whitelist — engineering questions
      // mix prose, labels, units, punctuation, degree signs, and math symbols.
      await worker.setParameters({
        tessedit_pageseg_mode: String(psm) as any,
        preserve_interword_spaces: '1',
        user_defined_dpi: dpiUsed,
      });

      const ret = await worker.recognize(imageInput, {}, { blocks: true });
      const rawText = typeof ret?.data?.text === 'string' ? ret.data.text : '';
      const pageConf =
        typeof ret?.data?.confidence === 'number' && Number.isFinite(ret.data.confidence)
          ? Math.round(ret.data.confidence * 10) / 10
          : 0;
      const words = extractWordsFromData(ret?.data);
      const scored = scoreCandidate(rawText, pageConf, words);
      const passMs = Date.now() - passStart;

      const summary: TesseractCandidateSummary = {
        psm,
        psm_label: PSM_LABELS[psm] || `PSM_${psm}`,
        dpi: dpiUsed,
        char_count: rawText.trim().length,
        word_count: words.length,
        mean_word_confidence: scored.meanWordConf,
        page_confidence: pageConf,
        eng_token_hits: scored.anchorHits,
        score: scored.score,
        latency_ms: passMs,
        selected: false,
        rejected_reason: scored.rejectedReason,
      };
      candidateRecords.push(summary);

      const effectiveConfidence =
        words.length > 0 ? scored.meanWordConf : scored.alnumCount >= 2 ? pageConf : 0;

      if (!best || scored.score > best.score) {
        best = {
          rawText,
          confidence: effectiveConfidence,
          words,
          psm,
          score: scored.score,
          index: i,
        };
      }

      // Fast early-exit only when primary candidate is genuinely strong & legible
      if (
        allowEarlyExit &&
        i === 0 &&
        words.length >= 12 &&
        scored.meanWordConf >= 80 &&
        scored.anchorHits >= 4 &&
        !scored.rejectedReason
      ) {
        break;
      }
    }

    if (best) {
      candidateRecords[best.index].selected = true;
    }

    return {
      rawText: best ? best.rawText : '',
      confidence: best ? best.confidence : 0,
      words: best ? best.words : [],
      psmUsed: best ? best.psm : psmList[0] ?? 6,
      psmLabel: PSM_LABELS[best ? best.psm : psmList[0] ?? 6] || 'SINGLE_BLOCK',
      oemUsed,
      dpiUsed,
      optimizerEnabled: true,
      candidates: candidateRecords,
      latencyMs: Date.now() - totalStart,
      engineVersion: '7.0.0',
    };
  } finally {
    if (worker) {
      try {
        await worker.terminate();
      } catch {
        // ignore cleanup failure
      }
    }
  }
}
