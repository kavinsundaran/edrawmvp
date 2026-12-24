/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  BATCH_OCR_SCHEMA_VERSION,
  type BatchJob,
  type BatchOcrRecord,
} from '../../types/batchOcr.ts';
import { computeBatchCounts } from './schemaValidator.ts';

/**
 * Neutralizes spreadsheet formula injection (CSV/Excel/Sheets)
 * by prefixing leading =, +, -, @, \t, or \r with a single quote.
 */
function sanitizeSpreadsheetCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let str = String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  // RFC-4180 quoting
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Strips any internal/sensitive fields before exporting JSON.
 */
export function buildBatchJsonExport(
  job: BatchJob,
  records: BatchOcrRecord[],
  options?: { onlyCompletedOrValidated?: boolean }
): string {
  const filtered = options?.onlyCompletedOrValidated
    ? records.filter(
        (r) =>
          r.validation.overall_status === 'validated' ||
          r.validation.overall_status === 'needs_review'
      )
    : records;

  const counts = computeBatchCounts(records);
  const safeRecords = filtered.map((r) => ({
    schema_version: r.schema_version,
    batch_id: r.batch_id,
    question_id: r.question_id,
    source: {
      filename: r.source.filename,
      mime_type: r.source.mime_type,
      file_size_bytes: r.source.file_size_bytes,
      width_px: r.source.width_px,
      height_px: r.source.height_px,
      image_hash: r.source.image_hash,
      page_number: r.source.page_number,
      is_duplicate: r.source.is_duplicate,
      duplicate_of_question_id: r.source.duplicate_of_question_id,
      duplicate_disposition: r.source.duplicate_disposition,
    },
    preprocessing: r.preprocessing,
    extraction: r.extraction,
    validation: r.validation,
    processing: r.processing,
    review: r.review,
    created_at: r.created_at,
    updated_at: r.updated_at,
  }));

  return JSON.stringify(
    {
      schema_version: BATCH_OCR_SCHEMA_VERSION,
      exported_at: new Date().toISOString(),
      batch_id: job.batch_id,
      batch_name: job.name,
      summary: counts,
      is_partial_export: Boolean(options?.onlyCompletedOrValidated && filtered.length < records.length),
      records: safeRecords,
    },
    null,
    2
  );
}

export function buildBatchCsvExport(records: BatchOcrRecord[]): string {
  const headers = [
    'question_id',
    'batch_id',
    'filename',
    'is_duplicate',
    'processing_status',
    'validation_status',
    'review_status',
    'provider',
    'model',
    'operating_mode',
    'object_type',
    'question_number',
    'question_text',
    'dimensions',
    'angles',
    'symbols',
    'missing_information',
    'warnings',
    'disagreements_count',
    'latency_ms',
    'error_code',
    'error_message',
    'corrected_by_user',
  ];

  const rows: string[] = [headers.join(',')];

  for (const r of records) {
    const dimsStr = r.extraction.dimensions
      .map((d) => `${d.label}: ${d.value ?? '?'}${d.unit !== 'unknown' ? ' ' + d.unit : ''}`)
      .join(' | ');
    const angsStr = r.extraction.angles
      .map((a) => `${a.label}: ${a.value_deg ?? '?'}° (${a.reference_plane})`)
      .join(' | ');
    const symsStr = r.extraction.symbols
      .map((s) => `${s.raw_symbol}${s.inferred_meaning ? '=' + s.inferred_meaning : ''}`)
      .join(' | ');

    const rowValues = [
      r.question_id,
      r.batch_id,
      r.source.filename,
      r.source.is_duplicate ? `yes (${r.source.duplicate_of_question_id || ''})` : 'no',
      r.processing.status,
      r.validation.overall_status,
      r.review.review_status,
      r.processing.provider || '',
      r.processing.model || '',
      r.processing.operating_mode,
      r.extraction.object_type,
      r.extraction.question_number.value || '',
      r.extraction.question_text.value || '',
      dimsStr,
      angsStr,
      symsStr,
      r.extraction.missing_information.join(' | '),
      r.validation.warnings.join(' | '),
      r.validation.field_disagreements.length,
      r.processing.latency_ms ?? '',
      r.processing.error_code || '',
      r.processing.error_message || '',
      r.review.corrected_by_user ? 'yes' : 'no',
    ];

    rows.push(rowValues.map(sanitizeSpreadsheetCell).join(','));
  }

  return rows.join('\r\n');
}

export function triggerTextDownload(filename: string, content: string, mimeType: string): void {
  if (typeof document === 'undefined') return;
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
