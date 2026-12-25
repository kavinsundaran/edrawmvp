/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import {
  Check,
  XCircle,
  Save,
  ZoomIn,
  ZoomOut,
  AlertTriangle,
  Plus,
  Trash2,
  ScanLine,
  ChevronLeft,
  ChevronRight,
  FileDown,
} from 'lucide-react';
import {
  type BatchExtractionPayload,
  type BatchJob,
  type BatchOcrRecord,
  type CanonicalUnit,
  type EngineeringObjectType,
  type UserCorrection,
} from '../../types/batchOcr.ts';
import { preprocessImageNonDestructive } from '../../utils/batchOcr/imagePreprocessing.ts';
import { DEFAULT_PREPROCESSING_CONFIG } from '../../types/batchOcr.ts';
import { downloadSingleQuestionPdf } from '../../utils/batchOcr/pdfExporter.ts';
import { solveBatchRecordForSketch } from '../../utils/batchOcr/engineeringSketchRenderer.ts';

interface BatchReviewTabProps {
  job?: BatchJob | null;
  records: BatchOcrRecord[];
  selectedQuestionId: string | null;
  imagesMap: Record<string, string>;
  provider: string;
  onSelectQuestionId: (questionId: string) => void;
  onSaveReview: (updated: BatchOcrRecord) => void;
}

export const BatchReviewTab: React.FC<BatchReviewTabProps> = ({
  job = null,
  records,
  selectedQuestionId,
  imagesMap,
  provider,
  onSelectQuestionId,
  onSaveReview,
}) => {
  const currentIdx = Math.max(
    0,
    records.findIndex((r) => r.question_id === selectedQuestionId)
  );
  const record = records[currentIdx] || null;

  const [draft, setDraft] = useState<BatchExtractionPayload | null>(null);
  const [note, setNote] = useState('');
  const [zoom, setZoom] = useState(1);
  const [cropRegion, setCropRegion] = useState({ x: 0, y: 0, width: 1, height: 1 });
  const [cropOcrResult, setCropOcrResult] = useState<string | null>(null);
  const [isCropRunning, setIsCropRunning] = useState(false);
  const [showSnapshot, setShowSnapshot] = useState(false);
  const [newMissingItem, setNewMissingItem] = useState('');

  useEffect(() => {
    if (record) {
      setDraft(structuredClone(record.extraction));
      setNote(record.review.reviewer_note || '');
      setCropOcrResult(null);
      setShowSnapshot(false);
      setNewMissingItem('');
      setZoom(1);
    } else {
      setDraft(null);
    }
  }, [record?.question_id, record?.updated_at]);

  if (!record || !draft) {
    return (
      <div className="rounded-2xl border border-dashed border-[#DFD4F8] dark:border-slate-700 p-8 text-center text-xs text-[#77758A] dark:text-slate-400">
        No records available to review yet. Upload and run a batch first.
      </div>
    );
  }

  const originalImage = imagesMap[record.question_id] || '';

  const buildCorrections = (
    original: BatchExtractionPayload,
    edited: BatchExtractionPayload
  ): UserCorrection[] => {
    const out: UserCorrection[] = [];
    const now = new Date().toISOString();
    if (original.question_text.value !== edited.question_text.value) {
      out.push({
        id: `cor_${Date.now()}_qt`,
        field_path: 'extraction.question_text',
        original_value: original.question_text.value,
        new_value: edited.question_text.value,
        corrected_at: now,
      });
    }
    if (original.object_type !== edited.object_type) {
      out.push({
        id: `cor_${Date.now()}_ot`,
        field_path: 'extraction.object_type',
        original_value: original.object_type,
        new_value: edited.object_type,
        corrected_at: now,
      });
    }
    if (JSON.stringify(original.dimensions) !== JSON.stringify(edited.dimensions)) {
      out.push({
        id: `cor_${Date.now()}_dim`,
        field_path: 'extraction.dimensions',
        original_value: original.dimensions,
        new_value: edited.dimensions,
        corrected_at: now,
      });
    }
    if (JSON.stringify(original.angles) !== JSON.stringify(edited.angles)) {
      out.push({
        id: `cor_${Date.now()}_ang`,
        field_path: 'extraction.angles',
        original_value: original.angles,
        new_value: edited.angles,
        corrected_at: now,
      });
    }
    if (JSON.stringify(original.symbols) !== JSON.stringify(edited.symbols)) {
      out.push({
        id: `cor_${Date.now()}_sym`,
        field_path: 'extraction.symbols',
        original_value: original.symbols,
        new_value: edited.symbols,
        corrected_at: now,
      });
    }
    if (original.required_task.value !== edited.required_task.value) {
      out.push({
        id: `cor_${Date.now()}_task`,
        field_path: 'extraction.required_task',
        original_value: original.required_task.value,
        new_value: edited.required_task.value,
        corrected_at: now,
      });
    }
    return out;
  };

  const nextNeedsReviewId =
    records.find(
      (r, idx) => idx > currentIdx && r.validation.overall_status === 'needs_review'
    )?.question_id ||
    records.find(
      (r) => r.question_id !== record.question_id && r.validation.overall_status === 'needs_review'
    )?.question_id ||
    null;

  const commit = (reviewStatus: BatchOcrRecord['review']['review_status']) => {
    const snapshot = record.review.original_model_snapshot || structuredClone(record.extraction);
    const diffs = buildCorrections(record.extraction, draft);
    const hasChanges = diffs.length > 0 || reviewStatus === 'corrected';
    const nextRecord: BatchOcrRecord = {
      ...record,
      extraction: draft,
      review: {
        ...record.review,
        review_status: reviewStatus,
        corrected_by_user: record.review.corrected_by_user || hasChanges,
        original_model_snapshot: snapshot,
        corrections: [...record.review.corrections, ...diffs],
        reviewed_at: new Date().toISOString(),
        reviewer_note: note.trim() || null,
      },
      validation: {
        ...record.validation,
        field_disagreements:
          reviewStatus === 'confirmed'
            ? record.validation.field_disagreements.map((d) => ({ ...d, resolved: true }))
            : record.validation.field_disagreements,
      },
      updated_at: new Date().toISOString(),
    };
    onSaveReview(nextRecord);
  };

  const handleRunCropOcr = async () => {
    if (!originalImage) return;
    setIsCropRunning(true);
    setCropOcrResult(null);
    try {
      const cropped = await preprocessImageNonDestructive(
        originalImage,
        { ...DEFAULT_PREPROCESSING_CONFIG, enabled: true, crop_region: cropRegion },
        cropRegion
      );
      const resp = await fetch('/api/batch-ocr/verify-field', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: cropped.dataUrl,
          mimeType: 'image/png',
          fieldHint: 'Manual zoom crop region',
          provider,
          questionId: record.question_id,
        }),
      });
      const data = await resp.json();
      if (data.ok && data.extraction) {
        setCropOcrResult(
          data.extraction.question_text?.value || '(No readable text detected in crop)'
        );
      } else {
        setCropOcrResult(`Error: ${data.error_message || data.error_code || 'Crop OCR failed'}`);
      }
    } catch (err: any) {
      setCropOcrResult(`Error: ${err?.message || 'Failed to call crop OCR endpoint.'}`);
    } finally {
      setIsCropRunning(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Header Navigation */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#F0ECF9] dark:border-slate-800">
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={currentIdx <= 0}
            onClick={() => onSelectQuestionId(records[currentIdx - 1].question_id)}
            className="h-8 w-8 rounded-lg border border-[#ECE8F8] dark:border-slate-700 flex items-center justify-center disabled:opacity-40 cursor-pointer"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <span className="font-mono text-sm font-bold text-[#6035B5] dark:text-purple-300">
            {record.question_id}
          </span>
          <span className="text-xs text-[#77758A] dark:text-slate-400">
            ({currentIdx + 1} / {records.length}) · {record.source.filename}
          </span>
          <button
            type="button"
            disabled={currentIdx >= records.length - 1}
            onClick={() => onSelectQuestionId(records[currentIdx + 1].question_id)}
            className="h-8 w-8 rounded-lg border border-[#ECE8F8] dark:border-slate-700 flex items-center justify-center disabled:opacity-40 cursor-pointer"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {job && (
            <button
              type="button"
              onClick={() =>
                downloadSingleQuestionPdf(
                  job,
                  { ...record, extraction: draft },
                  originalImage,
                  'sketch_sheets'
                )
              }
              className="h-8 px-3 rounded-lg border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-900 text-[#6035B5] dark:text-purple-300 hover:bg-[#F1EBFF] text-xs font-semibold flex items-center gap-1 cursor-pointer"
              title="Download this question as an A4 Landscape Engineering Drawing Sheet PDF"
            >
              <FileDown className="w-3.5 h-3.5" />
              <span>Export Drawing PDF</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => commit('rejected')}
            className="h-8 px-3 rounded-lg border border-rose-200 dark:border-rose-900 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-xs font-semibold flex items-center gap-1 cursor-pointer"
          >
            <XCircle className="w-3.5 h-3.5" />
            <span>Reject</span>
          </button>
          <button
            type="button"
            onClick={() => commit('corrected')}
            className="h-8 px-3 rounded-lg border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-900 text-[#202033] dark:text-slate-200 text-xs font-semibold flex items-center gap-1 cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            <span>Save Correction</span>
          </button>
          <button
            type="button"
            onClick={() => commit('confirmed')}
            className="h-8 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold flex items-center gap-1 cursor-pointer"
          >
            <Check className="w-3.5 h-3.5" />
            <span>Confirm &amp; Validate</span>
          </button>
          {nextNeedsReviewId && (
            <button
              type="button"
              onClick={() => {
                commit('confirmed');
                onSelectQuestionId(nextNeedsReviewId);
              }}
              className="h-8 px-3 rounded-lg bg-[#7138E8] hover:bg-[#5E28D1] text-white text-xs font-semibold cursor-pointer"
            >
              Confirm &amp; Next Review
            </button>
          )}
        </div>
      </div>

      {/* Live Engineering Sketch Readiness Banner */}
      {(() => {
        const liveSketch = solveBatchRecordForSketch({ ...record, extraction: draft });
        return (
          <div
            className={`rounded-xl border px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2 ${
              liveSketch.ready
                ? 'border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-200'
                : 'border-amber-200 dark:border-amber-900 bg-amber-50/70 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200'
            }`}
          >
            <span>
              <strong>Drawing Sheet Status:</strong>{' '}
              {liveSketch.ready
                ? `${liveSketch.topicLabel} — Ready to render (${liveSketch.statusLabel})`
                : `Unavailable (${liveSketch.statusLabel}): ${liveSketch.reason || 'Complete question parameters to enable sketch.'}`}
            </span>
          </div>
        );
      })()}

      {/* Main Split View */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Left: Original Image + Zoom/Crop */}
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-[#202033] dark:text-slate-200">
              Original Source Image (Immutable)
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.5, z - 0.25))}
                className="p-1.5 rounded-lg border border-[#ECE8F8] dark:border-slate-700 cursor-pointer"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <span className="text-[11px] font-mono w-10 text-center">{Math.round(zoom * 100)}%</span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(3, z + 0.25))}
                className="p-1.5 rounded-lg border border-[#ECE8F8] dark:border-slate-700 cursor-pointer"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="rounded-2xl border border-[#ECE8F8] dark:border-slate-800 bg-[#F8F7FC] dark:bg-slate-950 p-2 overflow-auto max-h-[420px]">
            {originalImage ? (
              <div
                style={{ width: `${zoom * 100}%` }}
                className="relative max-w-none mx-auto"
              >
                <img
                  src={originalImage}
                  alt={record.source.filename}
                  className="w-full h-auto block rounded-xl"
                />
                {(cropRegion.x > 0 ||
                  cropRegion.y > 0 ||
                  cropRegion.width < 1 ||
                  cropRegion.height < 1) && (
                  <div
                    className="pointer-events-none absolute border-2 border-[#7138E8] bg-[#7138E8]/15 rounded"
                    style={{
                      left: `${cropRegion.x * 100}%`,
                      top: `${cropRegion.y * 100}%`,
                      width: `${cropRegion.width * 100}%`,
                      height: `${cropRegion.height * 100}%`,
                    }}
                  />
                )}
              </div>
            ) : (
              <div className="p-10 text-center text-xs text-[#77758A]">
                Image preview unavailable
              </div>
            )}
          </div>

          {/* Targeted Crop Re-OCR */}
          <div className="rounded-2xl border border-[#ECE8F8] dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[#202033] dark:text-slate-200">
                Targeted Re-OCR on Crop Region
              </span>
              <button
                type="button"
                disabled={isCropRunning || !originalImage}
                onClick={() => void handleRunCropOcr()}
                className="h-7 px-2.5 rounded-lg bg-[#7138E8] hover:bg-[#5E28D1] disabled:opacity-50 text-white text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
              >
                <ScanLine className="w-3 h-3" />
                <span>{isCropRunning ? 'Scanning...' : 'Re-run OCR on Crop'}</span>
              </button>
            </div>
            <div className="grid grid-cols-4 gap-2 text-[11px]">
              {(['x', 'y', 'width', 'height'] as const).map((k) => (
                <label key={k} className="space-y-0.5">
                  <span className="uppercase text-[#77758A] font-mono">{k}</span>
                  <input
                    type="number"
                    step="0.05"
                    min="0"
                    max="1"
                    value={cropRegion[k]}
                    onChange={(e) =>
                      setCropRegion((prev) => ({
                        ...prev,
                        [k]: Math.max(0, Math.min(1, Number(e.target.value) || 0)),
                      }))
                    }
                    className="w-full h-7 px-2 rounded border border-[#DFD4F8] dark:border-slate-700 bg-[#F8F7FC] dark:bg-slate-950 font-mono"
                  />
                </label>
              ))}
            </div>
            {cropOcrResult && (
              <div className="rounded-lg bg-[#F5F0FF] dark:bg-purple-950/30 border border-[#DFD4F8] dark:border-purple-900 p-2 text-xs text-[#202033] dark:text-slate-200 whitespace-pre-wrap">
                {cropOcrResult}
              </div>
            )}
          </div>

          {/* Disagreements & Validation Checks */}
          {(record.validation.field_disagreements.length > 0 ||
            record.validation.engineering_checks.some((c) => c.severity !== 'pass')) && (
            <div className="rounded-2xl border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 p-3.5 space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-bold text-amber-800 dark:text-amber-300">
                <AlertTriangle className="w-4 h-4" />
                <span>Flags, Contradictions &amp; Cross-Model Disagreements</span>
              </div>
              {record.validation.engineering_checks
                .filter((c) => c.severity !== 'pass')
                .map((c, i) => (
                  <div
                    key={i}
                    className={`text-[11px] rounded-lg p-2 ${
                      c.severity === 'error'
                        ? 'bg-rose-100/70 dark:bg-rose-950/60 text-rose-800 dark:text-rose-200'
                        : 'bg-white/70 dark:bg-slate-900/60 text-amber-800 dark:text-amber-200'
                    }`}
                  >
                    <span className="font-mono font-bold">[{c.code}]</span> {c.message}
                  </div>
                ))}
              {record.validation.field_disagreements.map((d, i) => (
                <div
                  key={i}
                  className="text-[11px] rounded-lg p-2 bg-purple-100/70 dark:bg-purple-950/60 text-purple-900 dark:text-purple-200"
                >
                  <div className="font-mono font-bold">{d.field_path}</div>
                  <div>
                    {d.primary_provider}: <strong>{d.primary_value}</strong> vs{' '}
                    {d.secondary_provider}: <strong>{d.secondary_value}</strong>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Right: Structured Editor */}
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="space-y-1">
              <span className="text-xs font-semibold text-[#202033] dark:text-slate-200">
                Object Type
              </span>
              <select
                value={draft.object_type}
                onChange={(e) =>
                  setDraft({ ...draft, object_type: e.target.value as EngineeringObjectType })
                }
                className="w-full h-9 px-3 rounded-xl border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
              >
                <option value="LINE">LINE</option>
                <option value="PLANE">PLANE</option>
                <option value="POINT">POINT</option>
                <option value="SOLID">SOLID</option>
                <option value="UNKNOWN">UNKNOWN</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-xs font-semibold text-[#202033] dark:text-slate-200">
                Question Number
              </span>
              <input
                type="text"
                value={draft.question_number.value || ''}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    question_number: {
                      ...draft.question_number,
                      value: e.target.value || null,
                      status: e.target.value ? 'user_confirmed' : 'not_extracted',
                      origin: 'user_confirmed',
                    },
                  })
                }
                className="w-full h-9 px-3 rounded-xl border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono"
              />
            </label>
          </div>

          <label className="block space-y-1">
            <span className="text-xs font-semibold text-[#202033] dark:text-slate-200">
              Question Text
            </span>
            <textarea
              rows={4}
              value={draft.question_text.value || ''}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  question_text: {
                    ...draft.question_text,
                    value: e.target.value || null,
                    status: e.target.value ? 'user_confirmed' : 'missing',
                    origin: 'user_confirmed',
                  },
                })
              }
              className="w-full p-3 rounded-xl border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-900 text-xs leading-relaxed"
            />
          </label>

          {/* Optional Straight-Line Domain Interpretation & OCR Diagnostics (read-only ledger) */}
          {(draft.domain_analysis || draft.ocr_diagnostics) && (
            <div className="rounded-xl border border-[#DFD4F8] dark:border-slate-700 bg-[#F8F7FC] dark:bg-slate-900/70 p-3 space-y-2 text-[11px]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-[#202033] dark:text-slate-200">
                  Domain Interpretation &amp; OCR Diagnostics
                </span>
                <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                  {draft.ocr_diagnostics?.confidence != null && (
                    <span className="px-2 py-0.5 rounded-full bg-white dark:bg-slate-800 border border-[#DFD4F8] dark:border-slate-700 text-[#6035B5] dark:text-purple-300">
                      Conf {draft.ocr_diagnostics.confidence.toFixed(1)}% · {draft.ocr_diagnostics.psm_label || `PSM ${draft.ocr_diagnostics.psm_used}`}
                    </span>
                  )}
                  {draft.domain_analysis && (
                    <span
                      className={`px-2 py-0.5 rounded-full font-bold border ${
                        draft.domain_analysis.status === 'RESOLVED'
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800'
                          : draft.domain_analysis.status === 'INCONSISTENT'
                            ? 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800'
                            : 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800'
                      }`}
                    >
                      {draft.domain_analysis.status}
                    </span>
                  )}
                </div>
              </div>
              {draft.domain_analysis && (
                <>
                  <p className="text-[#56546A] dark:text-slate-300">{draft.domain_analysis.summary}</p>
                  {draft.domain_analysis.normalized_text &&
                    draft.domain_analysis.normalized_text !== draft.domain_analysis.raw_text.trim() && (
                      <div className="rounded-lg bg-white dark:bg-slate-950 border border-[#ECE8F8] dark:border-slate-800 p-2 space-y-0.5">
                        <div className="text-[10px] font-semibold text-[#77758A]">
                          Normalized text (raw OCR preserved separately)
                        </div>
                        <div className="text-[#202033] dark:text-slate-200 leading-relaxed">
                          {draft.domain_analysis.normalized_text}
                        </div>
                      </div>
                    )}
                  {draft.domain_analysis.proposed_corrections.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-[10px] font-semibold text-[#77758A]">
                        Proposed Corrections / Visual Checks ({draft.domain_analysis.proposed_corrections.length})
                      </div>
                      {draft.domain_analysis.proposed_corrections.slice(0, 6).map((c, idx) => (
                        <div
                          key={idx}
                          className="flex flex-wrap items-center gap-1.5 rounded bg-white/80 dark:bg-slate-950/60 px-2 py-1 border border-[#ECE8F8] dark:border-slate-800"
                        >
                          <span className="font-mono text-rose-700 dark:text-rose-300">&ldquo;{c.raw}&rdquo;</span>
                          <span className="text-[#77758A]">→</span>
                          <span className="font-mono text-emerald-700 dark:text-emerald-300">&ldquo;{c.proposed}&rdquo;</span>
                          <span className="text-[10px] text-[#77758A]">({c.status === 'applied_safe' ? 'safe' : 'verify'})</span>
                        </div>
                      ))}
                    </div>
                  )}
                  {draft.domain_analysis.clarification_prompts.length > 0 && (
                    <ul className="list-disc pl-4 space-y-0.5 text-amber-800 dark:text-amber-200">
                      {draft.domain_analysis.clarification_prompts.map((p, idx) => (
                        <li key={idx}>{p}</li>
                      ))}
                    </ul>
                  )}
                </>
              )}
            </div>
          )}

          {/* Dimensions */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[#202033] dark:text-slate-200">
                Dimensions ({draft.dimensions.length})
              </span>
              <button
                type="button"
                onClick={() =>
                  setDraft({
                    ...draft,
                    dimensions: [
                      ...draft.dimensions,
                      {
                        id: `dim_${Date.now()}`,
                        label: 'Dimension',
                        raw_text: null,
                        value: null,
                        unit: 'unknown',
                        evidence_regions: [],
                        status: 'user_confirmed',
                        origin: 'user_confirmed',
                      },
                    ],
                  })
                }
                className="text-[11px] font-semibold text-[#7138E8] flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add</span>
              </button>
            </div>
            <div className="space-y-1.5">
              {draft.dimensions.map((d, i) => (
                <div key={d.id} className="grid grid-cols-12 gap-1.5 items-center">
                  <input
                    type="text"
                    value={d.label}
                    onChange={(e) => {
                      const next = [...draft.dimensions];
                      next[i] = { ...d, label: e.target.value, origin: 'user_confirmed' };
                      setDraft({ ...draft, dimensions: next });
                    }}
                    className="col-span-5 h-8 px-2 rounded-lg border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                  />
                  <input
                    type="number"
                    value={d.value ?? ''}
                    onChange={(e) => {
                      const next = [...draft.dimensions];
                      next[i] = {
                        ...d,
                        value: e.target.value === '' ? null : Number(e.target.value),
                        origin: 'user_confirmed',
                      };
                      setDraft({ ...draft, dimensions: next });
                    }}
                    className="col-span-3 h-8 px-2 rounded-lg border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono"
                  />
                  <select
                    value={d.unit}
                    onChange={(e) => {
                      const next = [...draft.dimensions];
                      next[i] = { ...d, unit: e.target.value as CanonicalUnit };
                      setDraft({ ...draft, dimensions: next });
                    }}
                    className="col-span-3 h-8 px-1.5 rounded-lg border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono"
                  >
                    <option value="unknown">unknown</option>
                    <option value="mm">mm</option>
                    <option value="cm">cm</option>
                    <option value="m">m</option>
                    <option value="in">in</option>
                  </select>
                  <button
                    type="button"
                    onClick={() =>
                      setDraft({
                        ...draft,
                        dimensions: draft.dimensions.filter((_, idx) => idx !== i),
                      })
                    }
                    className="col-span-1 flex justify-center text-[#77758A] hover:text-rose-600 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* Angles */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[#202033] dark:text-slate-200">
                Angles ({draft.angles.length})
              </span>
              <button
                type="button"
                onClick={() =>
                  setDraft({
                    ...draft,
                    angles: [
                      ...draft.angles,
                      {
                        id: `ang_${Date.now()}`,
                        label: 'Inclination',
                        reference_plane: 'HP',
                        angle_type: 'true',
                        raw_text: null,
                        value_deg: null,
                        evidence_regions: [],
                        status: 'user_confirmed',
                        origin: 'user_confirmed',
                      },
                    ],
                  })
                }
                className="text-[11px] font-semibold text-[#7138E8] flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add</span>
              </button>
            </div>
            <div className="space-y-1.5">
              {draft.angles.map((a, i) => (
                <div key={a.id} className="grid grid-cols-12 gap-1.5 items-center">
                  <input
                    type="text"
                    value={a.label}
                    onChange={(e) => {
                      const next = [...draft.angles];
                      next[i] = { ...a, label: e.target.value, origin: 'user_confirmed' };
                      setDraft({ ...draft, angles: next });
                    }}
                    className="col-span-5 h-8 px-2 rounded-lg border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                  />
                  <input
                    type="number"
                    value={a.value_deg ?? ''}
                    onChange={(e) => {
                      const next = [...draft.angles];
                      next[i] = {
                        ...a,
                        value_deg: e.target.value === '' ? null : Number(e.target.value),
                        origin: 'user_confirmed',
                      };
                      setDraft({ ...draft, angles: next });
                    }}
                    className="col-span-3 h-8 px-2 rounded-lg border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono"
                  />
                  <select
                    value={a.reference_plane}
                    onChange={(e) => {
                      const next = [...draft.angles];
                      next[i] = { ...a, reference_plane: e.target.value as any };
                      setDraft({ ...draft, angles: next });
                    }}
                    className="col-span-3 h-8 px-1.5 rounded-lg border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono"
                  >
                    <option value="HP">HP</option>
                    <option value="VP">VP</option>
                    <option value="XY">XY</option>
                    <option value="AIP">AIP</option>
                    <option value="AVP">AVP</option>
                    <option value="UNKNOWN">UNKNOWN</option>
                  </select>
                  <button
                    type="button"
                    onClick={() =>
                      setDraft({ ...draft, angles: draft.angles.filter((_, idx) => idx !== i) })
                    }
                    className="col-span-1 flex justify-center text-[#77758A] hover:text-rose-600 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* Required Task */}
          <label className="block space-y-1">
            <span className="text-xs font-semibold text-[#202033] dark:text-slate-200">
              Required Task
            </span>
            <input
              type="text"
              value={draft.required_task.value || ''}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  required_task: {
                    ...draft.required_task,
                    value: e.target.value || null,
                    status: e.target.value ? 'user_confirmed' : 'not_extracted',
                    origin: 'user_confirmed',
                  },
                })
              }
              placeholder="e.g. Draw its front and top views and find true inclinations"
              className="w-full h-9 px-3 rounded-xl border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
            />
          </label>

          {/* Symbols */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[#202033] dark:text-slate-200">
                Symbols ({draft.symbols.length})
              </span>
              <button
                type="button"
                onClick={() =>
                  setDraft({
                    ...draft,
                    symbols: [
                      ...draft.symbols,
                      {
                        id: `sym_${Date.now()}`,
                        raw_symbol: '',
                        literal_meaning: null,
                        inferred_meaning: null,
                        status: 'user_confirmed',
                        origin: 'user_confirmed',
                        evidence_regions: [],
                      },
                    ],
                  })
                }
                className="text-[11px] font-semibold text-[#7138E8] flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add</span>
              </button>
            </div>
            <div className="space-y-1.5">
              {draft.symbols.map((s, i) => (
                <div key={s.id} className="grid grid-cols-12 gap-1.5 items-center">
                  <input
                    type="text"
                    value={s.raw_symbol}
                    placeholder="Symbol"
                    onChange={(e) => {
                      const next = [...draft.symbols];
                      next[i] = { ...s, raw_symbol: e.target.value, origin: 'user_confirmed' };
                      setDraft({ ...draft, symbols: next });
                    }}
                    className="col-span-3 h-8 px-2 rounded-lg border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono"
                  />
                  <input
                    type="text"
                    value={s.inferred_meaning || ''}
                    placeholder="Meaning (confirm)"
                    onChange={(e) => {
                      const next = [...draft.symbols];
                      next[i] = {
                        ...s,
                        inferred_meaning: e.target.value || null,
                        status: 'user_confirmed',
                        origin: 'user_confirmed',
                      };
                      setDraft({ ...draft, symbols: next });
                    }}
                    className="col-span-8 h-8 px-2 rounded-lg border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      setDraft({ ...draft, symbols: draft.symbols.filter((_, idx) => idx !== i) })
                    }
                    className="col-span-1 flex justify-center text-[#77758A] hover:text-rose-600 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* Missing Information */}
          <div className="space-y-2">
            <span className="text-xs font-semibold text-[#202033] dark:text-slate-200">
              Missing / Unreadable Information ({draft.missing_information.length})
            </span>
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={newMissingItem}
                onChange={(e) => setNewMissingItem(e.target.value)}
                placeholder="Note missing unit, illegible value..."
                className="flex-1 h-8 px-2.5 rounded-lg border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
              />
              <button
                type="button"
                onClick={() => {
                  const trimmed = newMissingItem.trim();
                  if (!trimmed) return;
                  setDraft({
                    ...draft,
                    missing_information: [...draft.missing_information, trimmed],
                  });
                  setNewMissingItem('');
                }}
                className="h-8 px-2.5 rounded-lg border border-[#DFD4F8] dark:border-slate-700 text-xs font-semibold text-[#7138E8] cursor-pointer"
              >
                Add
              </button>
            </div>
            {draft.missing_information.length > 0 && (
              <ul className="space-y-1">
                {draft.missing_information.map((m, i) => (
                  <li
                    key={i}
                    className="flex items-center justify-between gap-2 text-[11px] bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 rounded-lg px-2.5 py-1.5 text-amber-800 dark:text-amber-200"
                  >
                    <span>{m}</span>
                    <button
                      type="button"
                      onClick={() =>
                        setDraft({
                          ...draft,
                          missing_information: draft.missing_information.filter((_, idx) => idx !== i),
                        })
                      }
                      className="text-amber-700 hover:text-rose-600 cursor-pointer shrink-0"
                      title="Mark resolved / remove"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <label className="block space-y-1">
            <span className="text-xs font-semibold text-[#202033] dark:text-slate-200">
              Reviewer Note
            </span>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Optional audit note for corrections..."
              className="w-full h-9 px-3 rounded-xl border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
            />
          </label>

          {record.review.original_model_snapshot && record.review.corrected_by_user && (
            <div className="rounded-xl bg-[#F8F7FC] dark:bg-slate-950 border border-[#ECE8F8] dark:border-slate-800 p-3 space-y-2 text-[11px] text-[#77758A] dark:text-slate-400">
              <div className="flex items-center justify-between gap-2">
                <span>
                  Original model prediction preserved ({record.review.corrections.length} audit
                  edit(s) logged).
                </span>
                <button
                  type="button"
                  onClick={() => setShowSnapshot((s) => !s)}
                  className="font-semibold text-[#7138E8] hover:underline cursor-pointer shrink-0"
                >
                  {showSnapshot ? 'Hide Snapshot' : 'View Original'}
                </button>
              </div>
              {showSnapshot && (
                <pre className="max-h-40 overflow-auto rounded-lg bg-white dark:bg-slate-900 border border-[#ECE8F8] dark:border-slate-800 p-2 font-mono text-[10px] text-[#202033] dark:text-slate-200 whitespace-pre-wrap">
                  {JSON.stringify(record.review.original_model_snapshot, null, 2)}
                </pre>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
