/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import {
  Search,
  Download,
  RotateCcw,
  Eye,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Clock,
  Loader2,
  FileDown,
} from 'lucide-react';
import {
  type BatchJob,
  type BatchOcrRecord,
  type BatchValidationStatus,
} from '../../types/batchOcr.ts';
import {
  buildBatchCsvExport,
  buildBatchJsonExport,
  triggerTextDownload,
} from '../../utils/batchOcr/exporters.ts';
import {
  downloadBatchPdfReport,
  downloadSingleQuestionPdf,
  type BatchPdfMode,
} from '../../utils/batchOcr/pdfExporter.ts';
import {
  solveBatchRecordForSketch,
  type BatchSketchSolution,
} from '../../utils/batchOcr/engineeringSketchRenderer.ts';

interface BatchResultsTabProps {
  job: BatchJob | null;
  records: BatchOcrRecord[];
  imagesMap: Record<string, string>;
  isRunning: boolean;
  onRetrySingle: (questionId: string) => void;
  onOpenReview: (questionId: string) => void;
}

export const BatchResultsTab: React.FC<BatchResultsTabProps> = ({
  job,
  records,
  imagesMap,
  isRunning,
  onRetrySingle,
  onOpenReview,
}) => {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | BatchValidationStatus>('all');
  const [sortBy, setSortBy] = useState<'question_id' | 'status' | 'latency'>('question_id');
  const [pdfMode, setPdfMode] = useState<BatchPdfMode>('sketch_sheets');
  const [includePdfImages, setIncludePdfImages] = useState(true);
  // Default FALSE so N questions export EXACTLY N ordered drawing sketch sheets (1..N)
  const [includeSummaryPage, setIncludeSummaryPage] = useState(false);

  const sketchMap = useMemo(() => {
    const map: Record<string, BatchSketchSolution> = {};
    for (const r of records) {
      map[r.question_id] = solveBatchRecordForSketch(r);
    }
    return map;
  }, [records]);

  const sketchReadyCount = useMemo(
    () => Object.values(sketchMap).filter((s) => s.ready).length,
    [sketchMap]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return records
      .filter((r) => {
        if (statusFilter !== 'all' && r.validation.overall_status !== statusFilter) return false;
        if (!q) return true;
        return (
          r.question_id.toLowerCase().includes(q) ||
          r.source.filename.toLowerCase().includes(q) ||
          (r.extraction.question_text.value || '').toLowerCase().includes(q) ||
          r.extraction.object_type.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        if (sortBy === 'status') {
          return a.validation.overall_status.localeCompare(b.validation.overall_status);
        }
        if (sortBy === 'latency') {
          return (b.processing.latency_ms ?? -1) - (a.processing.latency_ms ?? -1);
        }
        const parseQNum = (id: string) => {
          const m = /^Q(\d+)$/i.exec(id);
          return m ? parseInt(m[1], 10) : Number.MAX_SAFE_INTEGER;
        };
        return parseQNum(a.question_id) - parseQNum(b.question_id);
      });
  }, [records, search, statusFilter, sortBy]);

  const handleExportJson = (partial = false) => {
    if (!job) return;
    const content = buildBatchJsonExport(job, records, { onlyCompletedOrValidated: partial });
    triggerTextDownload(
      `${job.batch_id}${partial ? '_partial' : ''}.json`,
      content,
      'application/json'
    );
  };

  const handleExportCsv = () => {
    if (!job) return;
    const content = buildBatchCsvExport(records);
    triggerTextDownload(`${job.batch_id}.csv`, content, 'text/csv;charset=utf-8');
  };

  const handleExportPdf = () => {
    if (!job || records.length === 0) return;
    downloadBatchPdfReport(job, records, imagesMap, {
      pdfMode,
      includeSummaryPage,
      includeSourceImages: includePdfImages,
    });
  };

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 flex-1">
          <div className="relative flex-1 max-w-sm">
            <Search className="w-4 h-4 text-[#77758A] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search ID, filename, text, or type..."
              className="w-full h-9 pl-9 pr-3 rounded-xl border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-[#202033] dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#7138E8]/30"
            />
          </div>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as any)}
            className="h-9 px-3 rounded-xl border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-[#202033] dark:text-slate-100"
          >
            <option value="all">All Statuses ({records.length})</option>
            <option value="validated">Validated</option>
            <option value="needs_review">Needs Review</option>
            <option value="failed">Failed</option>
            <option value="processing">Processing</option>
            <option value="queued">Queued</option>
          </select>

          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as any)}
            className="h-9 px-3 rounded-xl border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-[#202033] dark:text-slate-100"
          >
            <option value="question_id">Sort: Question ID</option>
            <option value="status">Sort: Status</option>
            <option value="latency">Sort: Latency</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={pdfMode}
            onChange={(e) => setPdfMode(e.target.value as BatchPdfMode)}
            className="h-9 px-2.5 rounded-xl border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-[#202033] dark:text-slate-100"
            title="Choose PDF output layout"
          >
            <option value="sketch_sheets">Drawing Sheets (A4 Landscape)</option>
            <option value="report">Full OCR Report + Sketch (Portrait)</option>
          </select>
          <label className="inline-flex items-center gap-1.5 text-[11px] text-[#77758A] dark:text-slate-400 cursor-pointer">
            <input
              type="checkbox"
              checked={includeSummaryPage}
              onChange={(e) => setIncludeSummaryPage(e.target.checked)}
              className="accent-[#7138E8]"
            />
            <span>Index cover page</span>
          </label>
          <label className="inline-flex items-center gap-1.5 text-[11px] text-[#77758A] dark:text-slate-400 cursor-pointer mr-1">
            <input
              type="checkbox"
              checked={includePdfImages}
              onChange={(e) => setIncludePdfImages(e.target.checked)}
              className="accent-[#7138E8]"
            />
            <span>Source image</span>
          </label>
          <button
            type="button"
            disabled={!job || records.length === 0}
            onClick={handleExportPdf}
            className="h-9 px-3.5 rounded-xl bg-[#7138E8] hover:bg-[#5E28D1] disabled:opacity-40 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            title={`${sketchReadyCount} of ${records.length} question(s) have solved vector CAD sketches`}
          >
            <FileDown className="w-3.5 h-3.5" />
            <span>
              {pdfMode === 'sketch_sheets'
                ? `Export Drawing PDF (${records.length})`
                : `Export Report PDF (${records.length})`}
            </span>
          </button>
          <button
            type="button"
            disabled={!job || records.length === 0}
            onClick={() => handleExportJson(false)}
            className="h-9 px-3 rounded-xl border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-900 text-[#6035B5] dark:text-purple-300 disabled:opacity-40 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>JSON</span>
          </button>
          <button
            type="button"
            disabled={!job || records.length === 0}
            onClick={() => handleExportJson(true)}
            className="h-9 px-3 rounded-xl border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-900 text-[#6035B5] dark:text-purple-300 disabled:opacity-40 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Partial JSON</span>
          </button>
          <button
            type="button"
            disabled={!job || records.length === 0}
            onClick={handleExportCsv}
            className="h-9 px-3 rounded-xl border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-900 text-[#202033] dark:text-slate-200 disabled:opacity-40 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>CSV</span>
          </button>
        </div>
      </div>

      {/* Results List / Table */}
      {filtered.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[#DFD4F8] dark:border-slate-700 p-8 text-center text-xs text-[#77758A] dark:text-slate-400">
          {records.length === 0
            ? 'No records in the active batch yet. Upload images in the Upload tab.'
            : 'No records match your current search/filter.'}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-[#ECE8F8] dark:border-slate-800">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-[#F8F7FC] dark:bg-slate-950/80 border-b border-[#ECE8F8] dark:border-slate-800 text-[#77758A] dark:text-slate-400">
                <th className="py-2.5 px-3 font-semibold">ID</th>
                <th className="py-2.5 px-3 font-semibold">Image</th>
                <th className="py-2.5 px-3 font-semibold">Status</th>
                <th className="py-2.5 px-3 font-semibold">Drawing Sketch</th>
                <th className="py-2.5 px-3 font-semibold">Extracted Preview</th>
                <th className="py-2.5 px-3 font-semibold">Checks</th>
                <th className="py-2.5 px-3 font-semibold">Latency</th>
                <th className="py-2.5 px-3 font-semibold text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F0ECF9] dark:divide-slate-800 bg-white dark:bg-slate-900">
              {filtered.map((rec) => {
                const thumb = imagesMap[rec.question_id];
                const errCount = rec.validation.engineering_checks.filter(
                  (c) => c.severity === 'error'
                ).length;
                const warnCount = rec.validation.engineering_checks.filter(
                  (c) => c.severity === 'warning'
                ).length;
                return (
                  <tr key={rec.question_id} className="hover:bg-[#FAF8FF] dark:hover:bg-slate-800/40">
                    <td className="py-2.5 px-3 font-mono font-bold text-[#6035B5] dark:text-purple-300 whitespace-nowrap">
                      {rec.question_id}
                      {rec.source.is_duplicate && (
                        <div className="text-[10px] text-amber-600 font-normal">
                          dup → {rec.source.duplicate_of_question_id}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="flex items-center gap-2">
                        {thumb && (
                          <img
                            src={thumb}
                            alt={rec.source.filename}
                            className="w-10 h-10 object-cover rounded-lg border border-[#ECE8F8] dark:border-slate-700 shrink-0"
                          />
                        )}
                        <div className="min-w-0">
                          <div className="truncate max-w-[140px] text-[#202033] dark:text-slate-200">
                            {rec.source.filename}
                          </div>
                          {rec.source.page_number && (
                            <div className="text-[10px] font-mono text-[#7138E8] dark:text-purple-300">
                              PDF p.{rec.source.page_number}
                              {rec.source.source_pdf_total_pages
                                ? `/${rec.source.source_pdf_total_pages}`
                                : ''}
                            </div>
                          )}
                        </div>
                      </div>
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <StatusBadge status={rec.validation.overall_status} />
                      {rec.review.corrected_by_user && (
                        <div className="text-[10px] text-sky-600 dark:text-sky-400 mt-0.5">
                          User edited
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      {(() => {
                        const sk = sketchMap[rec.question_id];
                        if (sk?.ready) {
                          return (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 text-[10px] font-mono font-semibold">
                              {sk.kind === 'PLANE' ? 'PLANE 3-Stage' : `${sk.kind} Sketch`}
                            </span>
                          );
                        }
                        return (
                          <span
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 text-[10px] font-mono"
                            title={sk?.reason || 'Needs complete wording to sketch'}
                          >
                            Needs Input
                          </span>
                        );
                      })()}
                      <div className="text-[10px] font-mono text-[#77758A] mt-0.5">
                        {rec.extraction.object_type}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 max-w-[260px]">
                      {rec.processing.error_message ? (
                        <div className="text-rose-600 dark:text-rose-400 line-clamp-2">
                          [{rec.processing.error_code}] {rec.processing.error_message}
                        </div>
                      ) : (
                        <div className="text-[#202033] dark:text-slate-200 line-clamp-2">
                          {rec.extraction.question_text.value || '—'}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap font-mono text-[11px]">
                      {errCount > 0 && (
                        <span className="text-rose-600 dark:text-rose-400 mr-2">{errCount} err</span>
                      )}
                      {warnCount > 0 && (
                        <span className="text-amber-600 dark:text-amber-400 mr-2">
                          {warnCount} warn
                        </span>
                      )}
                      {rec.validation.field_disagreements.length > 0 && (
                        <span className="text-purple-600 dark:text-purple-400">
                          {rec.validation.field_disagreements.length} diff
                        </span>
                      )}
                      {errCount === 0 &&
                        warnCount === 0 &&
                        rec.validation.field_disagreements.length === 0 && (
                          <span className="text-[#77758A]">—</span>
                        )}
                    </td>
                    <td className="py-2.5 px-3 font-mono tabular-nums whitespace-nowrap text-[#77758A] dark:text-slate-400">
                      {rec.processing.latency_ms !== null ? `${rec.processing.latency_ms}ms` : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onOpenReview(rec.question_id)}
                          className="h-8 px-2.5 rounded-lg bg-[#F1EBFF] dark:bg-purple-950/60 text-[#6035B5] dark:text-purple-300 hover:bg-[#E5DAFD] font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>Review</span>
                        </button>
                        {job && (
                          <button
                            type="button"
                            onClick={() =>
                              downloadSingleQuestionPdf(
                                job,
                                rec,
                                imagesMap[rec.question_id],
                                pdfMode
                              )
                            }
                            className="h-8 px-2.5 rounded-lg border border-[#DFD4F8] dark:border-slate-700 text-[#6035B5] dark:text-purple-300 hover:bg-[#F1EBFF] dark:hover:bg-purple-950/40 font-semibold inline-flex items-center gap-1 cursor-pointer"
                            title={`Download ${rec.question_id} ${pdfMode === 'sketch_sheets' ? 'drawing sheet' : 'report'} PDF`}
                          >
                            <FileDown className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={isRunning}
                          onClick={() => onRetrySingle(rec.question_id)}
                          className="h-8 px-2.5 rounded-lg border border-[#ECE8F8] dark:border-slate-700 text-[#202033] dark:text-slate-200 hover:bg-[#F8F7FC] dark:hover:bg-slate-800 disabled:opacity-40 font-semibold inline-flex items-center gap-1 cursor-pointer"
                          title="Retry this single record without affecting others"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

function StatusBadge({ status }: { status: BatchValidationStatus }) {
  const styles: Record<BatchValidationStatus, { cls: string; icon: React.ReactNode; label: string }> = {
    validated: {
      cls: 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-900',
      icon: <CheckCircle2 className="w-3 h-3" />,
      label: 'Validated',
    },
    needs_review: {
      cls: 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-900',
      icon: <AlertTriangle className="w-3 h-3" />,
      label: 'Needs Review',
    },
    failed: {
      cls: 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-900',
      icon: <XCircle className="w-3 h-3" />,
      label: 'Failed',
    },
    processing: {
      cls: 'bg-[#F1EBFF] dark:bg-purple-950/40 text-[#6035B5] dark:text-purple-300 border-[#DFD4F8] dark:border-purple-900',
      icon: <Loader2 className="w-3 h-3 animate-spin" />,
      label: 'Processing',
    },
    queued: {
      cls: 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700',
      icon: <Clock className="w-3 h-3" />,
      label: 'Queued',
    },
  };
  const s = styles[status];
  return (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-semibold ${s.cls}`}>
      {s.icon}
      <span>{s.label}</span>
    </span>
  );
}
