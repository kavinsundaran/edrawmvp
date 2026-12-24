/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import {
  Play,
  Pause,
  Square,
  RotateCcw,
  Trash2,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Clock,
  Loader2,
  Upload,
  FileDown,
} from 'lucide-react';
import { type BatchCounts, type BatchJob } from '../../types/batchOcr.ts';

interface BatchDashboardTabProps {
  jobs: BatchJob[];
  activeJob: BatchJob | null;
  counts: BatchCounts;
  isRunning: boolean;
  isPaused: boolean;
  onSelectJob: (batchId: string) => void;
  onDeleteJob: (batchId: string) => void;
  onPause: () => void;
  onResume: () => void;
  onCancel: () => void;
  onRetryFailed: () => void;
  onResumeQueued: () => void;
  onGoToUpload: () => void;
  onExportPdf?: () => void;
  onExportBatchPdf?: (batchId: string) => void;
}

export const BatchDashboardTab: React.FC<BatchDashboardTabProps> = ({
  jobs,
  activeJob,
  counts,
  isRunning,
  isPaused,
  onSelectJob,
  onDeleteJob,
  onPause,
  onResume,
  onCancel,
  onRetryFailed,
  onResumeQueued,
  onGoToUpload,
  onExportPdf,
  onExportBatchPdf,
}) => {
  const completedCount = counts.validated + counts.needs_review + counts.failed;
  const pct = counts.total > 0 ? Math.round((completedCount / counts.total) * 100) : 0;

  return (
    <div className="space-y-5">
      {/* KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-3">
        <KpiCard label="Total" value={counts.total} tone="neutral" icon={<Clock className="w-4 h-4" />} />
        <KpiCard label="Queued" value={counts.queued} tone="slate" icon={<Clock className="w-4 h-4" />} />
        <KpiCard
          label="Processing"
          value={counts.processing}
          tone="violet"
          icon={<Loader2 className={`w-4 h-4 ${counts.processing > 0 ? 'animate-spin' : ''}`} />}
        />
        <KpiCard
          label="Validated"
          value={counts.validated}
          tone="emerald"
          icon={<CheckCircle2 className="w-4 h-4" />}
        />
        <KpiCard
          label="Needs Review"
          value={counts.needs_review}
          tone="amber"
          icon={<AlertTriangle className="w-4 h-4" />}
        />
        <KpiCard label="Failed" value={counts.failed} tone="rose" icon={<XCircle className="w-4 h-4" />} />
      </div>

      {/* Active Job Progress & Controls */}
      <div className="rounded-2xl border border-[#ECE8F8] dark:border-slate-800 bg-[#F8F7FC] dark:bg-slate-950/60 p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-sm font-bold text-[#202033] dark:text-slate-100">
                {activeJob ? activeJob.name : 'No active batch selected'}
              </h3>
              {activeJob && (
                <span className="px-2 py-0.5 rounded-md text-[11px] font-mono bg-[#F1EBFF] dark:bg-purple-950/60 text-[#6035B5] dark:text-purple-300 border border-[#DFD4F8] dark:border-purple-900">
                  {activeJob.status.toUpperCase()}
                </span>
              )}
              <span
                className={`px-2 py-0.5 rounded-md text-[11px] font-mono border ${
                  counts.invariant_ok
                    ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-900'
                    : 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-900'
                }`}
              >
                {counts.invariant_ok ? '1:1 Count Invariant OK' : 'Count Mismatch'}
              </span>
            </div>
            <p className="text-xs text-[#77758A] dark:text-slate-400 mt-1">
              {counts.total === 0
                ? 'Upload one or more engineering-drawing question images to start a traceable batch.'
                : `${completedCount} of ${counts.total} records finalized (${pct}%). Original images remain immutable.`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isRunning && !isPaused && (
              <button
                type="button"
                onClick={onPause}
                className="h-9 px-3.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Pause className="w-3.5 h-3.5" />
                <span>Pause</span>
              </button>
            )}
            {isRunning && isPaused && (
              <button
                type="button"
                onClick={onResume}
                className="h-9 px-3.5 rounded-xl bg-[#7138E8] hover:bg-[#5E28D1] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                <span>Resume</span>
              </button>
            )}
            {isRunning && (
              <button
                type="button"
                onClick={onCancel}
                className="h-9 px-3.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Square className="w-3.5 h-3.5" />
                <span>Cancel</span>
              </button>
            )}
            {!isRunning && counts.queued > 0 && (
              <button
                type="button"
                onClick={onResumeQueued}
                className="h-9 px-3.5 rounded-xl bg-[#7138E8] hover:bg-[#5E28D1] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                <span>Process {counts.queued} Queued</span>
              </button>
            )}
            {!isRunning && counts.failed > 0 && (
              <button
                type="button"
                onClick={onRetryFailed}
                className="h-9 px-3.5 rounded-xl border border-rose-200 dark:border-rose-900 bg-white dark:bg-slate-900 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Retry Failed ({counts.failed})</span>
              </button>
            )}
            {onExportPdf && counts.total > 0 && (
              <button
                type="button"
                onClick={onExportPdf}
                className="h-9 px-3.5 rounded-xl bg-[#7138E8] hover:bg-[#5E28D1] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <FileDown className="w-3.5 h-3.5" />
                <span>Export Drawing PDF ({counts.total})</span>
              </button>
            )}
            <button
              type="button"
              onClick={onGoToUpload}
              className="h-9 px-3.5 rounded-xl bg-white dark:bg-slate-900 border border-[#DFD4F8] dark:border-slate-700 text-[#6035B5] dark:text-purple-300 hover:bg-[#F1EBFF] dark:hover:bg-slate-800 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Upload Images / PDF</span>
            </button>
          </div>
        </div>

        {/* Progress Bar */}
        <div className="space-y-1.5">
          <div className="h-2.5 w-full rounded-full bg-[#E9E3F6] dark:bg-slate-800 overflow-hidden flex">
            {counts.total > 0 && (
              <>
                <div
                  className="bg-emerald-500 transition-all duration-300"
                  style={{ width: `${(counts.validated / counts.total) * 100}%` }}
                />
                <div
                  className="bg-amber-400 transition-all duration-300"
                  style={{ width: `${(counts.needs_review / counts.total) * 100}%` }}
                />
                <div
                  className="bg-rose-500 transition-all duration-300"
                  style={{ width: `${(counts.failed / counts.total) * 100}%` }}
                />
                <div
                  className="bg-[#7138E8] transition-all duration-300"
                  style={{ width: `${(counts.processing / counts.total) * 100}%` }}
                />
              </>
            )}
          </div>
          <div className="flex items-center justify-between text-[11px] font-mono text-[#77758A] dark:text-slate-400">
            <span>{pct}% complete</span>
            <span>
              {counts.validated} + {counts.needs_review} + {counts.failed} + {counts.processing} +{' '}
              {counts.queued} = {counts.total}
            </span>
          </div>
        </div>
      </div>

      {/* Saved Batches Switcher */}
      <div className="space-y-2.5">
        <h4 className="text-xs font-bold uppercase tracking-wider text-[#77758A] dark:text-slate-400">
          Saved Batches ({jobs.length})
        </h4>
        {jobs.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[#DFD4F8] dark:border-slate-700 p-8 text-center">
            <p className="text-sm text-[#77758A] dark:text-slate-400">
              No saved batches yet. Jobs are persisted privately per user in your browser&apos;s IndexedDB.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {jobs.map((job) => {
              const selected = activeJob?.batch_id === job.batch_id;
              return (
                <div
                  key={job.batch_id}
                  className={`rounded-2xl border p-4 flex items-center justify-between gap-3 transition-colors ${
                    selected
                      ? 'border-[#7138E8] bg-[#F6F2FF] dark:bg-purple-950/30'
                      : 'border-[#ECE8F8] dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-[#C9B7F5]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSelectJob(job.batch_id)}
                    className="flex-1 text-left min-w-0 cursor-pointer"
                  >
                    <div className="text-sm font-semibold text-[#202033] dark:text-slate-100 truncate">
                      {job.name}
                    </div>
                    <div className="text-[11px] font-mono text-[#77758A] dark:text-slate-400 mt-0.5 truncate">
                      {job.question_ids.length} image(s) · {job.settings.primary_provider} ·{' '}
                      {job.settings.operating_mode}
                    </div>
                  </button>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {onExportBatchPdf && job.question_ids.length > 0 && (
                      <button
                        type="button"
                        onClick={() => onExportBatchPdf(job.batch_id)}
                        className="h-8 px-2.5 rounded-xl border border-[#DFD4F8] dark:border-purple-900 bg-white dark:bg-slate-900 text-[#6035B5] dark:text-purple-300 hover:bg-[#F1EBFF] dark:hover:bg-purple-950/60 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                        title={`Export ${job.question_ids.length} ordered engineering drawing sheet(s) for "${job.name}"`}
                      >
                        <FileDown className="w-3.5 h-3.5" />
                        <span>{job.question_ids.length} PDF</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onDeleteJob(job.batch_id)}
                      disabled={isRunning && selected}
                      className="p-2 rounded-xl text-[#77758A] hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 disabled:opacity-40 cursor-pointer"
                      aria-label={`Delete batch ${job.name}`}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

function KpiCard({
  label,
  value,
  tone,
  icon,
}: {
  label: string;
  value: number;
  tone: 'neutral' | 'slate' | 'violet' | 'emerald' | 'amber' | 'rose';
  icon: React.ReactNode;
}) {
  const toneStyles: Record<typeof tone, string> = {
    neutral: 'bg-white dark:bg-slate-900 border-[#ECE8F8] dark:border-slate-800 text-[#202033] dark:text-slate-100',
    slate: 'bg-slate-50 dark:bg-slate-900/80 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200',
    violet: 'bg-[#F5F0FF] dark:bg-purple-950/40 border-[#DFD4F8] dark:border-purple-900 text-[#6035B5] dark:text-purple-300',
    emerald: 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900 text-emerald-700 dark:text-emerald-300',
    amber: 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-900 text-amber-700 dark:text-amber-300',
    rose: 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-900 text-rose-700 dark:text-rose-300',
  };

  return (
    <div className={`rounded-2xl border p-3.5 ${toneStyles[tone]}`}>
      <div className="flex items-center justify-between text-[11px] font-semibold opacity-80">
        <span>{label}</span>
        {icon}
      </div>
      <div className="text-2xl font-bold font-mono tabular-nums mt-1">{value}</div>
    </div>
  );
}
