/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Layers,
  LayoutDashboard,
  Upload,
  Table2,
  ClipboardCheck,
  BarChart3,
  Power,
  ShieldCheck,
} from 'lucide-react';
import {
  BATCH_OCR_SCHEMA_VERSION,
  DEFAULT_BATCH_SETTINGS,
  type BatchJob,
  type BatchOcrRecord,
  type BatchSettings,
  type GroundTruthAnnotation,
  type ProviderCapabilityMatrix,
} from '../../types/batchOcr.ts';
import {
  computeBatchCounts,
  createEmptyExtractionPayload,
  formatQuestionId,
  revalidateRecord,
} from '../../utils/batchOcr/schemaValidator.ts';
import { preprocessImageNonDestructive } from '../../utils/batchOcr/imagePreprocessing.ts';
import {
  clearAllUserBatchData,
  deleteBatchJobAndData,
  listBatchJobs,
  listBatchRecords,
  listGroundTruth,
  loadBatchImagesMap,
  pruneExpiredBatches,
  saveBatchJob,
  saveGroundTruth,
  saveOriginalImage,
  upsertBatchRecord,
} from '../../utils/batchOcr/storage.ts';
import { BatchOcrJobQueue, type ExtractResponsePayload } from '../../utils/batchOcr/jobQueue.ts';
import { downloadBatchPdfReport } from '../../utils/batchOcr/pdfExporter.ts';
import { BatchDashboardTab } from './BatchDashboardTab.tsx';
import { BatchUploadTab, type StagedBatchImage } from './BatchUploadTab.tsx';
import { BatchResultsTab } from './BatchResultsTab.tsx';
import { BatchReviewTab } from './BatchReviewTab.tsx';
import { BatchEvalSettingsTab } from './BatchEvalSettingsTab.tsx';

type TabId = 'dashboard' | 'upload' | 'results' | 'review' | 'eval';

interface BatchOcrModuleProps {
  ownerUid: string;
  isEnabled: boolean;
  onToggleEnabled: (enabled: boolean) => void;
}

const FALLBACK_PROVIDERS: ProviderCapabilityMatrix[] = [
  {
    id: 'existing_scan_adapter',
    label: 'Single-Question OCR Engine (/api/scan-question)',
    description: 'Uses the exact same single-question OCR pipeline and solver for identical batch accuracy.',
    configured: true,
    status_reason: 'Exact parity with single-question OCR endpoint.',
    default_model: 'legacy-scan-question',
    supported_models: ['legacy-scan-question'],
    capabilities: {
      structuredJson: true,
      multiImageSingleRequest: false,
      confidenceScores: false,
      concurrentInference: true,
      batchApi: false,
      fineTuning: false,
      boundingBoxes: false,
    },
  },
  {
    id: 'ocr_space',
    label: 'OCR.space API (Cloud OCR)',
    description: 'OCR.space Engine 2 text extraction with deterministic engineering-drawing field parsing.',
    configured: true,
    status_reason: 'Uses server-side OCR_SPACE_API_KEY secret.',
    default_model: 'ocr-space-engine-2',
    supported_models: ['ocr-space-engine-2', 'ocr-space-engine-1'],
    capabilities: {
      structuredJson: false,
      multiImageSingleRequest: false,
      confidenceScores: false,
      concurrentInference: true,
      batchApi: false,
      fineTuning: false,
      boundingBoxes: false,
    },
  },
];

export const BatchOcrModule: React.FC<BatchOcrModuleProps> = ({
  ownerUid,
  isEnabled,
  onToggleEnabled,
}) => {
  const [activeTab, setActiveTab] = useState<TabId>('dashboard');
  const [providers, setProviders] = useState<ProviderCapabilityMatrix[]>(FALLBACK_PROVIDERS);
  const settingsStorageKey = `capybara_batch_ocr_settings_v1:${ownerUid}`;
  const [settings, setSettings] = useState<BatchSettings>(() => {
    try {
      const raw = window.localStorage.getItem(settingsStorageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          ...DEFAULT_BATCH_SETTINGS,
          ...parsed,
          preprocessing: { ...DEFAULT_BATCH_SETTINGS.preprocessing, ...(parsed.preprocessing || {}) },
          review_thresholds: {
            ...DEFAULT_BATCH_SETTINGS.review_thresholds,
            ...(parsed.review_thresholds || {}),
          },
        };
      }
    } catch {
      // fallback to defaults
    }
    return { ...DEFAULT_BATCH_SETTINGS };
  });
  const [existingBatchHashes, setExistingBatchHashes] = useState<
    Record<string, { batchId: string; questionId: string }>
  >({});
  const [jobs, setJobs] = useState<BatchJob[]>([]);
  const [activeBatchId, setActiveBatchId] = useState<string | null>(null);
  const [records, setRecords] = useState<BatchOcrRecord[]>([]);
  const [imagesMap, setImagesMap] = useState<Record<string, string>>({});
  const [annotations, setAnnotations] = useState<GroundTruthAnnotation[]>([]);
  const [selectedReviewQId, setSelectedReviewQId] = useState<string | null>(null);
  const [isRunning, setIsRunning] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const queueRef = useRef<BatchOcrJobQueue | null>(null);
  const imagesRef = useRef<Record<string, string>>({});
  imagesRef.current = imagesMap;

  const activeJob = useMemo(
    () => jobs.find((j) => j.batch_id === activeBatchId) || null,
    [jobs, activeBatchId]
  );

  const counts = useMemo(() => computeBatchCounts(records), [records]);

  const showNotice = useCallback((msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice((curr) => (curr === msg ? null : curr)), 4000);
  }, []);

  // Load provider capability matrix from isolated server route
  useEffect(() => {
    if (!isEnabled) return;
    fetch('/api/batch-ocr/providers')
      .then((r) => r.json())
      .then((data) => {
        if (data?.ok && Array.isArray(data.providers) && data.providers.length > 0) {
          setProviders(data.providers);
        }
      })
      .catch(() => {
        // Keep fallback matrix cleanly
      });
  }, [isEnabled]);

  // Load persisted jobs scoped to ownerUid and prune expired ones
  useEffect(() => {
    if (!isEnabled || !ownerUid) return;
    let cancelled = false;
    (async () => {
      try {
        await pruneExpiredBatches(ownerUid, settings.retention_days);
        const loaded = await listBatchJobs(ownerUid);
        if (cancelled) return;
        setJobs(loaded);
        if (loaded.length > 0 && !activeBatchId) {
          setActiveBatchId(loaded[0].batch_id);
        }
        // Build cross-batch SHA-256 duplicate index (metadata only)
        const hashMap: Record<string, { batchId: string; questionId: string }> = {};
        for (const job of loaded) {
          const recs = await listBatchRecords(ownerUid, job.batch_id).catch(() => []);
          for (const rec of recs) {
            if (rec.source.image_hash && !hashMap[rec.source.image_hash]) {
              hashMap[rec.source.image_hash] = {
                batchId: job.batch_id,
                questionId: rec.question_id,
              };
            }
          }
        }
        if (!cancelled) setExistingBatchHashes(hashMap);
      } catch (err: any) {
        if (!cancelled) showNotice(`Local batch storage unavailable: ${err?.message || 'IndexedDB error'}`);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isEnabled, ownerUid]);

  // Cancel any in-flight queue cleanly on unmount to prevent orphaned updates
  useEffect(() => {
    return () => {
      queueRef.current?.cancel();
    };
  }, []);

  // Hydrate records, images, and ground truth when active batch changes
  useEffect(() => {
    if (!isEnabled || !ownerUid || !activeBatchId) {
      setRecords([]);
      setImagesMap({});
      setAnnotations([]);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const [recs, imgs, gts] = await Promise.all([
          listBatchRecords(ownerUid, activeBatchId),
          loadBatchImagesMap(ownerUid, activeBatchId),
          listGroundTruth(ownerUid, activeBatchId),
        ]);
        if (cancelled) return;
        setRecords(recs);
        setImagesMap(imgs);
        setAnnotations(gts);
        if (recs.length > 0 && !selectedReviewQId) {
          setSelectedReviewQId(recs[0].question_id);
        }
      } catch {
        // Ignore transient hydration error
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isEnabled, ownerUid, activeBatchId]);

  const handleUpdateSettings = useCallback(
    (patch: Partial<BatchSettings>) => {
      setSettings((prev) => {
        const next = {
          ...prev,
          ...patch,
        };
        try {
          window.localStorage.setItem(settingsStorageKey, JSON.stringify(next));
        } catch {
          // ignore storage quota errors
        }
        return next;
      });
    },
    [settingsStorageKey]
  );

  const executeExtraction = useCallback(
    async (
      record: BatchOcrRecord,
      runSettings: BatchSettings,
      signal: AbortSignal
    ): Promise<ExtractResponsePayload> => {
      const originalDataUrl = imagesRef.current[record.question_id];
      if (!originalDataUrl) {
        return {
          ok: false,
          provider: runSettings.primary_provider,
          secondary_provider: null,
          model: null,
          latency_ms: 0,
          error_code: 'MISSING_SOURCE_IMAGE',
          error_message: 'Original image not found in local store.',
        };
      }

      let payloadDataUrl = originalDataUrl;
      let mimeType = record.source.mime_type || 'image/png';
      if (runSettings.preprocessing.enabled) {
        const preprocessed = await preprocessImageNonDestructive(
          originalDataUrl,
          runSettings.preprocessing
        );
        payloadDataUrl = preprocessed.dataUrl;
        mimeType = 'image/png';
      }

      const resp = await fetch('/api/batch-ocr/extract', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: payloadDataUrl,
          mimeType,
          filename: record.source.filename,
          questionId: record.question_id,
          provider: runSettings.primary_provider,
          secondaryProvider:
            runSettings.operating_mode === 'accuracy' ? runSettings.secondary_provider : null,
          operatingMode: runSettings.operating_mode,
          model:
            runSettings.primary_provider === 'gemini_interactions'
              ? runSettings.gemini_model
              : undefined,
          timeoutMs: runSettings.timeout_ms,
        }),
        signal,
      });

      const data = await resp.json().catch(() => null);
      if (!data) {
        return {
          ok: false,
          provider: runSettings.primary_provider,
          secondary_provider: null,
          model: null,
          latency_ms: 0,
          error_code: 'BAD_RESPONSE',
          error_message: `Server returned HTTP ${resp.status} without JSON.`,
        };
      }
      return data as ExtractResponsePayload;
    },
    []
  );

  const runQueueForRecords = useCallback(
    async (job: BatchJob, targetRecords: BatchOcrRecord[]) => {
      const queue = new BatchOcrJobQueue();
      queueRef.current = queue;
      setIsRunning(true);
      setIsPaused(false);

      const runningJob: BatchJob = { ...job, status: 'running', updated_at: new Date().toISOString() };
      await saveBatchJob(runningJob);
      setJobs((prev) => [runningJob, ...prev.filter((j) => j.batch_id !== runningJob.batch_id)]);

      await queue.run(targetRecords, job.settings, executeExtraction, {
        onRecordUpdate: async (updated) => {
          setRecords((prev) => {
            const exists = prev.some((r) => r.question_id === updated.question_id);
            const next = exists
              ? prev.map((r) => (r.question_id === updated.question_id ? updated : r))
              : [...prev, updated];
            return next.sort((a, b) => a.question_id.localeCompare(b.question_id));
          });
          await upsertBatchRecord(updated).catch(() => {});
        },
        onJobStateChange: (state) => {
          setIsPaused(state === 'paused');
          const nextJob: BatchJob = {
            ...runningJob,
            status: state,
            updated_at: new Date().toISOString(),
          };
          setJobs((prev) => prev.map((j) => (j.batch_id === nextJob.batch_id ? nextJob : j)));
          saveBatchJob(nextJob).catch(() => {});
          if (state === 'completed') {
            showNotice(
              `Batch finished (${targetRecords.length}/${targetRecords.length} processed) — ready to export ${targetRecords.length} ordered drawing sheet(s) as PDF.`
            );
          }
        },
      });

      setIsRunning(false);
      setIsPaused(false);
    },
    [executeExtraction, showNotice]
  );

  const handleStartBatch = useCallback(
    async (batchName: string, staged: StagedBatchImage[]) => {
      if (staged.length === 0) return;
      const now = new Date().toISOString();
      const batchId = `batch_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

      const localToQId = new Map<string, string>();
      staged.forEach((img, idx) => {
        localToQId.set(img.localId, formatQuestionId(idx + 1));
      });

      const newRecords: BatchOcrRecord[] = staged.map((img, idx) => {
        const qId = formatQuestionId(idx + 1);
        const dupOf = img.duplicateOfLocalId
          ? img.duplicateOfLocalId.startsWith('existing:')
            ? img.duplicateOfLocalId.slice('existing:'.length)
            : localToQId.get(img.duplicateOfLocalId) || null
          : null;
        return {
          schema_version: BATCH_OCR_SCHEMA_VERSION,
          batch_id: batchId,
          owner_uid: ownerUid,
          question_id: qId,
          source: {
            filename: img.filename,
            mime_type: img.mimeType,
            file_size_bytes: img.sizeBytes,
            width_px: img.width,
            height_px: img.height,
            image_hash: img.hash,
            page_number: img.pageNumber ?? null,
            crop_region: img.cropRegion ?? null,
            is_duplicate: Boolean(dupOf),
            duplicate_of_question_id: dupOf,
            duplicate_disposition: dupOf ? img.duplicateDisposition : 'none',
            source_pdf_filename: img.sourcePdfFilename ?? null,
            source_pdf_total_pages: img.sourcePdfTotalPages ?? null,
          },
          preprocessing: {
            operations: [],
            parameters: { ...settings.preprocessing },
            used_preprocessed: settings.preprocessing.enabled,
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
            provider: settings.primary_provider,
            secondary_provider:
              settings.operating_mode === 'accuracy' ? settings.secondary_provider : null,
            model: null,
            operating_mode: settings.operating_mode,
            attempt_count: 0,
            max_attempts: Math.max(1, settings.max_retries + 1),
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
        };
      });

      const newJob: BatchJob = {
        batch_id: batchId,
        owner_uid: ownerUid,
        name: batchName,
        status: 'idle',
        question_ids: newRecords.map((r) => r.question_id),
        settings: structuredClone(settings),
        created_at: now,
        updated_at: now,
      };

      const nextImgMap: Record<string, string> = {};
      await saveBatchJob(newJob);
      for (let i = 0; i < staged.length; i++) {
        const img = staged[i];
        const qId = newRecords[i].question_id;
        nextImgMap[qId] = img.dataUrl;
        await saveOriginalImage(ownerUid, batchId, qId, img.dataUrl, img.mimeType);
        await upsertBatchRecord(newRecords[i]);
      }

      imagesRef.current = nextImgMap;
      setImagesMap(nextImgMap);
      setRecords(newRecords);
      setActiveBatchId(batchId);
      setSelectedReviewQId(newRecords[0].question_id);
      setJobs((prev) => [newJob, ...prev]);
      setActiveTab('dashboard');
      showNotice(`Created ${newRecords.length} traceable records for "${batchName}".`);

      void runQueueForRecords(newJob, newRecords);
    },
    [ownerUid, settings, runQueueForRecords, showNotice]
  );

  const handleRetryIds = useCallback(
    async (questionIds: string[]) => {
      if (!activeJob || isRunning) return;
      const idSet = new Set(questionIds);
      const resetRecords = records.map((r) => {
        if (!idSet.has(r.question_id)) return r;
        return {
          ...r,
          processing: {
            ...r.processing,
            status: 'queued' as const,
            error_code: null,
            error_message: null,
          },
          validation: {
            ...r.validation,
            overall_status: 'queued' as const,
          },
          updated_at: new Date().toISOString(),
        };
      });
      setRecords(resetRecords);
      for (const r of resetRecords) {
        if (idSet.has(r.question_id)) await upsertBatchRecord(r).catch(() => {});
      }
      const subset = resetRecords.filter((r) => idSet.has(r.question_id));
      void runQueueForRecords(activeJob, subset);
    },
    [activeJob, isRunning, records, runQueueForRecords]
  );

  const handleSaveReview = useCallback(
    async (updated: BatchOcrRecord) => {
      const revalidated = revalidateRecord(updated, settings.review_thresholds);
      setRecords((prev) =>
        prev.map((r) => (r.question_id === revalidated.question_id ? revalidated : r))
      );
      await upsertBatchRecord(revalidated).catch(() => {});
      showNotice(`Saved review for ${revalidated.question_id} (${revalidated.review.review_status}).`);
    },
    [settings.review_thresholds, showNotice]
  );

  const handleSaveAnnotation = useCallback(
    async (annotation: GroundTruthAnnotation) => {
      await saveGroundTruth(annotation);
      setAnnotations((prev) => [
        ...prev.filter((a) => a.question_id !== annotation.question_id),
        annotation,
      ]);
      showNotice(`Saved ground-truth annotation for ${annotation.question_id}.`);
    },
    [showNotice]
  );

  const handleDeleteJob = useCallback(
    async (batchId: string) => {
      await deleteBatchJobAndData(ownerUid, batchId);
      setJobs((prev) => {
        const next = prev.filter((j) => j.batch_id !== batchId);
        if (activeBatchId === batchId) {
          setActiveBatchId(next[0]?.batch_id || null);
        }
        return next;
      });
      showNotice('Batch deleted from local storage.');
    },
    [ownerUid, activeBatchId, showNotice]
  );

  const handleClearAllData = useCallback(async () => {
    await clearAllUserBatchData(ownerUid);
    setJobs([]);
    setActiveBatchId(null);
    setRecords([]);
    setImagesMap({});
    setAnnotations([]);
    showNotice('All local Batch OCR data cleared.');
  }, [ownerUid, showNotice]);

  // Default-disabled activation gate (zero impact on existing OCR)
  if (!isEnabled) {
    return (
      <div className="p-6 sm:p-10">
        <div className="max-w-xl mx-auto rounded-3xl border border-[#ECE8F8] dark:border-slate-800 bg-[#F8F7FC] dark:bg-slate-950/60 p-8 text-center space-y-4">
          <div className="w-14 h-14 rounded-2xl bg-[#F1EBFF] dark:bg-purple-950/60 text-[#7138E8] dark:text-purple-300 flex items-center justify-center mx-auto">
            <Layers className="w-7 h-7" />
          </div>
          <h2 className="text-xl font-bold text-[#202033] dark:text-slate-100">
            Multiple-Question OCR Generator
          </h2>
          <p className="text-sm text-[#77758A] dark:text-slate-400 leading-relaxed">
            This additive batch workflow is currently <strong>disabled by default</strong> behind an
            isolated feature flag. Enabling it lets you upload <em>N</em> engineering-drawing images
            and produce exactly <em>N</em> validated, reviewable structured records without changing
            the existing single-image Scanner OCR.
          </p>
          <div className="rounded-xl bg-white dark:bg-slate-900 border border-[#ECE8F8] dark:border-slate-800 p-3 flex items-center justify-center gap-2 text-xs text-emerald-700 dark:text-emerald-300">
            <ShieldCheck className="w-4 h-4 shrink-0" />
            <span>Existing single-image OCR remains untouched and can be used anytime.</span>
          </div>
          <button
            type="button"
            onClick={() => onToggleEnabled(true)}
            className="h-11 px-6 rounded-xl bg-[#7138E8] hover:bg-[#5E28D1] text-white text-sm font-semibold inline-flex items-center gap-2 cursor-pointer shadow-xs"
          >
            <Power className="w-4 h-4" />
            <span>Enable Batch OCR Generator</span>
          </button>
        </div>
      </div>
    );
  }

  const tabs: Array<{ id: TabId; label: string; icon: React.ReactNode }> = [
    { id: 'dashboard', label: 'Dashboard', icon: <LayoutDashboard className="w-4 h-4" /> },
    { id: 'upload', label: 'Upload Batch', icon: <Upload className="w-4 h-4" /> },
    { id: 'results', label: `Results (${records.length})`, icon: <Table2 className="w-4 h-4" /> },
    { id: 'review', label: 'Manual Review', icon: <ClipboardCheck className="w-4 h-4" /> },
    { id: 'eval', label: 'Eval & Settings', icon: <BarChart3 className="w-4 h-4" /> },
  ];

  return (
    <div className="p-4 sm:p-6 space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="text-lg font-bold text-[#202033] dark:text-slate-100">
              Multiple-Question OCR Generator
            </h2>
            <span className="px-2 py-0.5 rounded-md text-[10px] font-mono font-bold bg-[#F1EBFF] dark:bg-purple-950/60 text-[#6035B5] dark:text-purple-300 border border-[#DFD4F8] dark:border-purple-900">
              Schema v{BATCH_OCR_SCHEMA_VERSION}
            </span>
          </div>
          <p className="text-xs text-[#77758A] dark:text-slate-400 mt-0.5">
            Same Single-Question OCR engine, run across every question in a batch → export exact N
            ordered Engineering Drawing Sheets as PDF.
          </p>
        </div>
        {notice && (
          <div className="px-3 py-1.5 rounded-xl bg-[#F1EBFF] dark:bg-purple-950/60 text-[#6035B5] dark:text-purple-300 text-xs font-semibold border border-[#DFD4F8] dark:border-purple-900">
            {notice}
          </div>
        )}
      </div>

      {/* 3-Step Batch Pipeline Bar */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px]">
        <div className="rounded-xl border border-[#DFD4F8] dark:border-purple-900 bg-[#F8F5FF] dark:bg-purple-950/25 px-3 py-2 flex items-center gap-2">
          <span className="w-5 h-5 rounded-md bg-[#7138E8] text-white font-mono font-bold text-[10px] flex items-center justify-center shrink-0">
            1
          </span>
          <span className="text-[#202033] dark:text-slate-200 font-semibold">
            Batch Input ({counts.total > 0 ? `${counts.total} Qs` : 'N images / PDF'})
          </span>
        </div>
        <div className="rounded-xl border border-[#DFD4F8] dark:border-purple-900 bg-[#F8F5FF] dark:bg-purple-950/25 px-3 py-2 flex items-center gap-2">
          <span className="w-5 h-5 rounded-md bg-[#7138E8] text-white font-mono font-bold text-[10px] flex items-center justify-center shrink-0">
            2
          </span>
          <span className="text-[#202033] dark:text-slate-200 font-semibold">
            Single-Question OCR Parity
          </span>
        </div>
        <div className="rounded-xl border border-[#DFD4F8] dark:border-purple-900 bg-[#F8F5FF] dark:bg-purple-950/25 px-3 py-2 flex items-center gap-2">
          <span className="w-5 h-5 rounded-md bg-[#7138E8] text-white font-mono font-bold text-[10px] flex items-center justify-center shrink-0">
            3
          </span>
          <span className="text-[#202033] dark:text-slate-200 font-semibold">
            {counts.total > 0 ? `${counts.total} Ordered Sketch PDF` : 'N Ordered Sketch PDF'}
          </span>
        </div>
      </div>

      {/* Tab Bar */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1 border-b border-[#F0ECF9] dark:border-slate-800">
        {tabs.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`h-9 px-3.5 rounded-xl text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap transition-colors cursor-pointer ${
                active
                  ? 'bg-[#7138E8] text-white shadow-xs'
                  : 'text-[#77758A] dark:text-slate-400 hover:text-[#202033] dark:hover:text-slate-100 hover:bg-[#F5F0FF] dark:hover:bg-slate-800'
              }`}
            >
              {tab.icon}
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Active Tab View */}
      {activeTab === 'dashboard' && (
        <BatchDashboardTab
          jobs={jobs}
          activeJob={activeJob}
          counts={counts}
          isRunning={isRunning}
          isPaused={isPaused}
          onSelectJob={(id) => setActiveBatchId(id)}
          onDeleteJob={(id) => void handleDeleteJob(id)}
          onPause={() => queueRef.current?.pause()}
          onResume={() => queueRef.current?.resume()}
          onCancel={() => queueRef.current?.cancel()}
          onRetryFailed={() =>
            void handleRetryIds(
              records
                .filter((r) => r.validation.overall_status === 'failed')
                .map((r) => r.question_id)
            )
          }
          onResumeQueued={() => {
            if (activeJob) {
              const queued = records.filter((r) => r.processing.status === 'queued');
              void runQueueForRecords(activeJob, queued);
            }
          }}
          onGoToUpload={() => setActiveTab('upload')}
          onExportPdf={() => {
            if (activeJob && records.length > 0) {
              downloadBatchPdfReport(activeJob, records, imagesMap, {
                pdfMode: 'sketch_sheets',
                includeSummaryPage: false,
                includeSourceImages: true,
              });
            }
          }}
          onExportBatchPdf={(batchId) => {
            const targetJob = jobs.find((j) => j.batch_id === batchId);
            if (!targetJob) return;
            if (batchId === activeBatchId && records.length > 0) {
              downloadBatchPdfReport(targetJob, records, imagesMap, {
                pdfMode: 'sketch_sheets',
                includeSummaryPage: false,
                includeSourceImages: true,
              });
              return;
            }
            void (async () => {
              try {
                const [recs, imgs] = await Promise.all([
                  listBatchRecords(ownerUid, batchId),
                  loadBatchImagesMap(ownerUid, batchId),
                ]);
                if (recs.length === 0) {
                  showNotice('This batch has no records to export.');
                  return;
                }
                downloadBatchPdfReport(targetJob, recs, imgs, {
                  pdfMode: 'sketch_sheets',
                  includeSummaryPage: false,
                  includeSourceImages: true,
                });
                showNotice(
                  `Exported ${recs.length} ordered drawing sheet(s) for "${targetJob.name}".`
                );
              } catch {
                showNotice('Could not load batch records for PDF export.');
              }
            })();
          }}
        />
      )}

      {activeTab === 'upload' && (
        <BatchUploadTab
          settings={settings}
          providers={providers}
          isRunning={isRunning}
          existingBatchHashes={existingBatchHashes}
          onUpdateSettings={handleUpdateSettings}
          onStartBatch={(name, imgs) => void handleStartBatch(name, imgs)}
        />
      )}

      {activeTab === 'results' && (
        <BatchResultsTab
          job={activeJob}
          records={records}
          imagesMap={imagesMap}
          isRunning={isRunning}
          onRetrySingle={(qId) => void handleRetryIds([qId])}
          onOpenReview={(qId) => {
            setSelectedReviewQId(qId);
            setActiveTab('review');
          }}
        />
      )}

      {activeTab === 'review' && (
        <BatchReviewTab
          job={activeJob}
          records={records}
          selectedQuestionId={selectedReviewQId}
          imagesMap={imagesMap}
          provider={settings.primary_provider}
          onSelectQuestionId={(qId) => setSelectedReviewQId(qId)}
          onSaveReview={(rec) => void handleSaveReview(rec)}
        />
      )}

      {activeTab === 'eval' && (
        <BatchEvalSettingsTab
          ownerUid={ownerUid}
          batchId={activeBatchId}
          records={records}
          annotations={annotations}
          settings={settings}
          providers={providers}
          onUpdateSettings={handleUpdateSettings}
          onSaveAnnotation={(ann) => void handleSaveAnnotation(ann)}
          onClearAllData={() => void handleClearAllData()}
          onDisableFeature={() => onToggleEnabled(false)}
        />
      )}
    </div>
  );
};
