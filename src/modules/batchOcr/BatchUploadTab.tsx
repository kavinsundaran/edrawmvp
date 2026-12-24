/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useRef, useState, useEffect } from 'react';
import {
  Upload,
  AlertTriangle,
  X,
  RotateCw,
  Sliders,
  Play,
  Eye,
  FileWarning,
  CheckCircle2,
  FileText,
} from 'lucide-react';
import {
  type BatchProviderId,
  type BatchSettings,
  type CropRegion,
  type PreprocessingConfig,
  type ProviderCapabilityMatrix,
} from '../../types/batchOcr.ts';
import {
  preprocessImageNonDestructive,
  validateAndInspectImage,
} from '../../utils/batchOcr/imagePreprocessing.ts';
import {
  extractPdfDocument,
  type PdfInspectResult,
  type PdfSplitMode,
} from '../../utils/batchOcr/pdfProcessor.ts';
import { PdfImportPanel } from './PdfImportPanel.tsx';

export interface StagedBatchImage {
  localId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  width: number;
  height: number;
  hash: string;
  dataUrl: string;
  duplicateOfLocalId: string | null;
  duplicateDisposition: 'keep_separate' | 'marked_duplicate';
  pageNumber?: number | null;
  cropRegion?: CropRegion | null;
  sourcePdfFilename?: string | null;
  sourcePdfTotalPages?: number | null;
}

interface RejectedUpload {
  filename: string;
  reason: string;
}

interface BatchUploadTabProps {
  settings: BatchSettings;
  providers: ProviderCapabilityMatrix[];
  isRunning: boolean;
  existingBatchHashes?: Record<string, { batchId: string; questionId: string }>;
  onUpdateSettings: (patch: Partial<BatchSettings>) => void;
  onStartBatch: (batchName: string, images: StagedBatchImage[]) => void;
}

export const BatchUploadTab: React.FC<BatchUploadTabProps> = ({
  settings,
  providers,
  isRunning,
  existingBatchHashes = {},
  onUpdateSettings,
  onStartBatch,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [batchName, setBatchName] = useState(
    () => `Batch ${new Date().toLocaleDateString()} ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
  );
  const [staged, setStaged] = useState<StagedBatchImage[]>([]);
  const [rejected, setRejected] = useState<RejectedUpload[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [isInspecting, setIsInspecting] = useState(false);
  const [previewTargetId, setPreviewTargetId] = useState<string | null>(null);
  const [processedPreviewUrl, setProcessedPreviewUrl] = useState<string | null>(null);
  const [previewOps, setPreviewOps] = useState<string[]>([]);
  const [activePdfFile, setActivePdfFile] = useState<File | null>(null);
  const [pdfResult, setPdfResult] = useState<PdfInspectResult | null>(null);
  const [pdfSplitMode, setPdfSplitMode] = useState<PdfSplitMode>('auto');
  const [pdfRenderScale, setPdfRenderScale] = useState<number>(2.5);
  const [pdfProgressText, setPdfProgressText] = useState<string | null>(null);

  const loadPdfFile = async (file: File, mode: PdfSplitMode, scale: number) => {
    setIsInspecting(true);
    setPdfProgressText(`Reading PDF "${file.name}"...`);
    const result = await extractPdfDocument(file, {
      splitMode: mode,
      renderScale: scale,
      onProgress: (p, total) => setPdfProgressText(`Rendering PDF page ${p} of ${total} at ${scale.toFixed(1)}×...`),
    });
    setPdfProgressText(null);
    setIsInspecting(false);

    if (!result.valid) {
      setRejected((prev) => [{ filename: file.name, reason: result.error || 'Invalid PDF.' }, ...prev].slice(0, 20));
      setActivePdfFile(null);
      setPdfResult(null);
      return;
    }

    setActivePdfFile(file);
    setPdfResult(result);
    if (file.name) {
      setBatchName(file.name.replace(/\.pdf$/i, ''));
    }
  };

  const handleFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);

    // Handle single PDF input directly into the high-DPI Segmentation Studio
    const pdfFiles = files.filter(
      (f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name)
    );
    if (pdfFiles.length > 0) {
      if (pdfFiles.length > 1 || files.length > 1) {
        setRejected((prev) => [
          {
            filename: 'Selection',
            reason: 'Upload either multiple images OR one PDF file at a time.',
          },
          ...prev,
        ].slice(0, 20));
      }
      await loadPdfFile(pdfFiles[0], pdfSplitMode, pdfRenderScale);
      return;
    }

    setIsInspecting(true);
    const newStaged: StagedBatchImage[] = [];
    const newRejected: RejectedUpload[] = [];
    const existingHashes = new Map<string, string>();
    for (const s of staged) {
      if (!existingHashes.has(s.hash)) existingHashes.set(s.hash, s.localId);
    }

    const remainingSlots = Math.max(0, settings.max_batch_size - staged.length);

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (newStaged.length >= remainingSlots) {
        newRejected.push({
          filename: file.name,
          reason: `Batch limit reached (${settings.max_batch_size} images max).`,
        });
        continue;
      }

      const inspected = await validateAndInspectImage(file, settings.max_file_size_mb);
      if (!inspected.valid || !inspected.dataUrl || !inspected.hash) {
        newRejected.push({
          filename: file.name,
          reason: inspected.error || 'Invalid image.',
        });
        continue;
      }

      const localId = `tmp_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`;
      const dupMatch = existingHashes.get(inspected.hash) || null;
      const crossDup = existingBatchHashes[inspected.hash] || null;
      if (!dupMatch) existingHashes.set(inspected.hash, localId);

      newStaged.push({
        localId,
        filename: file.name,
        mimeType: file.type || 'image/png',
        sizeBytes: file.size,
        width: inspected.width || 0,
        height: inspected.height || 0,
        hash: inspected.hash,
        dataUrl: inspected.dataUrl,
        duplicateOfLocalId: dupMatch || (crossDup ? `existing:${crossDup.batchId}:${crossDup.questionId}` : null),
        duplicateDisposition: dupMatch || crossDup ? 'marked_duplicate' : 'keep_separate',
      });
    }

    setStaged((prev) => {
      const merged = [...prev, ...newStaged];
      if (!previewTargetId && merged.length > 0) setPreviewTargetId(merged[0].localId);
      return merged;
    });
    if (newRejected.length > 0) {
      setRejected((prev) => [...newRejected, ...prev].slice(0, 20));
    }
    setIsInspecting(false);
  };

  // Update non-destructive preprocessing preview
  const previewItem = staged.find((s) => s.localId === previewTargetId) || staged[0] || null;
  useEffect(() => {
    let cancelled = false;
    if (!previewItem || !settings.preprocessing.enabled) {
      setProcessedPreviewUrl(null);
      setPreviewOps([]);
      return;
    }
    preprocessImageNonDestructive(previewItem.dataUrl, settings.preprocessing)
      .then((res) => {
        if (!cancelled) {
          setProcessedPreviewUrl(res.dataUrl);
          setPreviewOps(res.operations);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setProcessedPreviewUrl(null);
          setPreviewOps([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [previewItem, settings.preprocessing]);

  const updatePreproc = (patch: Partial<PreprocessingConfig>) => {
    onUpdateSettings({
      preprocessing: {
        ...settings.preprocessing,
        ...patch,
      },
    });
  };

  const selectedProviderCap = providers.find((p) => p.id === settings.primary_provider);
  const canStart = staged.length > 0 && !isRunning && !isInspecting && (selectedProviderCap?.configured ?? true);

  return (
    <div className="space-y-5">
      {/* Batch Name & Provider Selection */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-[#202033] dark:text-slate-200">
            Batch Name
          </label>
          <input
            type="text"
            value={batchName}
            onChange={(e) => setBatchName(e.target.value)}
            maxLength={100}
            className="w-full h-10 px-3 rounded-xl border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-[#202033] dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#7138E8]/30"
          />
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-[#202033] dark:text-slate-200">
            Primary Extraction Provider
          </label>
          <select
            value={settings.primary_provider}
            onChange={(e) => onUpdateSettings({ primary_provider: e.target.value as BatchProviderId })}
            className="w-full h-10 px-3 rounded-xl border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-[#202033] dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#7138E8]/30"
          >
            {providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label} {p.configured ? '' : '(Unavailable)'}
              </option>
            ))}
          </select>
          {selectedProviderCap && !selectedProviderCap.configured && (
            <p className="text-[11px] text-amber-600 dark:text-amber-400">
              {selectedProviderCap.status_reason}
            </p>
          )}
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-[#202033] dark:text-slate-200">
            Operating Mode
          </label>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => onUpdateSettings({ operating_mode: 'standard' })}
              className={`h-10 rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${
                settings.operating_mode === 'standard'
                  ? 'bg-[#7138E8] text-white border-[#7138E8]'
                  : 'bg-white dark:bg-slate-900 text-[#202033] dark:text-slate-200 border-[#DFD4F8] dark:border-slate-700'
              }`}
            >
              Standard Mode
            </button>
            <button
              type="button"
              onClick={() => onUpdateSettings({ operating_mode: 'accuracy' })}
              className={`h-10 rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${
                settings.operating_mode === 'accuracy'
                  ? 'bg-[#7138E8] text-white border-[#7138E8]'
                  : 'bg-white dark:bg-slate-900 text-[#202033] dark:text-slate-200 border-[#DFD4F8] dark:border-slate-700'
              }`}
            >
              Accuracy Mode
            </button>
          </div>
          <p className="text-[11px] text-[#77758A] dark:text-slate-400">
            {settings.operating_mode === 'accuracy'
              ? 'Triggers selective secondary verification only when ambiguities/conflicts occur.'
              : 'Single-pass extraction with full schema and engineering checks.'}
          </p>
        </div>
      </div>

      {/* Dropzone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          void handleFiles(e.dataTransfer.files);
        }}
        className={`rounded-2xl border-2 border-dashed p-8 text-center transition-colors ${
          isDragging
            ? 'border-[#7138E8] bg-[#F2EDFF] dark:bg-purple-950/30'
            : 'border-[#D9CDF6] dark:border-slate-700 bg-[#F8F7FC] dark:bg-slate-950/60'
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="image/png,image/jpeg,image/webp,image/bmp,image/tiff,application/pdf,.pdf"
          className="hidden"
          onChange={(e) => {
            void handleFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <div className="w-12 h-12 rounded-2xl bg-[#F1EBFF] dark:bg-purple-950/60 text-[#7138E8] dark:text-purple-300 flex items-center justify-center mx-auto">
          <Upload className="w-5 h-5" />
        </div>
        <h3 className="text-sm font-bold text-[#202033] dark:text-slate-100 mt-3">
          Drop multiple question images OR a single PDF containing N questions
        </h3>
        <p className="text-xs text-[#77758A] dark:text-slate-400 mt-1">
          Generates exactly N distinct outputs (downloadable as high-resolution PDF, JSON, or CSV).
          PNG, JPG, WEBP, BMP, TIFF (up to {settings.max_file_size_mb} MB each) or PDF (up to 50 pages / 50 MB).
        </p>
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={isInspecting}
            className="h-10 px-5 rounded-xl bg-[#7138E8] hover:bg-[#5E28D1] disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-2 cursor-pointer"
          >
            <FileText className="w-3.5 h-3.5" />
            <span>
              {pdfProgressText || (isInspecting ? 'Inspecting files...' : 'Select Images or PDF')}
            </span>
          </button>
        </div>
      </div>

      {/* High-DPI PDF Segmentation Studio */}
      {pdfResult && activePdfFile && (
        <PdfImportPanel
          pdfResult={pdfResult}
          splitMode={pdfSplitMode}
          renderScale={pdfRenderScale}
          isLoading={isInspecting}
          onChangeSplitMode={(mode) => {
            setPdfSplitMode(mode);
            void loadPdfFile(activePdfFile, mode, pdfRenderScale);
          }}
          onChangeRenderScale={(scale) => {
            setPdfRenderScale(scale);
            void loadPdfFile(activePdfFile, pdfSplitMode, scale);
          }}
          onCancel={() => {
            setActivePdfFile(null);
            setPdfResult(null);
          }}
          onCommitSegments={(pdfImages) => {
            // Check duplicate hashes across existing staged + saved batches
            const seen = new Map<string, string>();
            for (const s of staged) if (!seen.has(s.hash)) seen.set(s.hash, s.localId);
            const enriched = pdfImages.map((img) => {
              const dup = seen.get(img.hash) || null;
              const cross = existingBatchHashes[img.hash] || null;
              if (!dup) seen.set(img.hash, img.localId);
              return {
                ...img,
                duplicateOfLocalId: dup || (cross ? `existing:${cross.batchId}:${cross.questionId}` : null),
                duplicateDisposition: (dup || cross ? 'marked_duplicate' : 'keep_separate') as
                  | 'keep_separate'
                  | 'marked_duplicate',
              };
            });
            setStaged((prev) => {
              const merged = [...prev, ...enriched].slice(0, settings.max_batch_size);
              if (!previewTargetId && merged.length > 0) setPreviewTargetId(merged[0].localId);
              return merged;
            });
            setActivePdfFile(null);
            setPdfResult(null);
          }}
        />
      )}

      {/* Rejected Upload Warnings */}
      {rejected.length > 0 && (
        <div className="rounded-2xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 p-4 space-y-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs font-bold text-rose-700 dark:text-rose-300">
              <FileWarning className="w-4 h-4" />
              <span>{rejected.length} file(s) rejected before processing</span>
            </div>
            <button
              type="button"
              onClick={() => setRejected([])}
              className="text-[11px] text-rose-600 dark:text-rose-400 underline cursor-pointer"
            >
              Dismiss
            </button>
          </div>
          <ul className="space-y-1 text-xs text-rose-700 dark:text-rose-300">
            {rejected.map((r, i) => (
              <li key={i}>
                <span className="font-semibold">{r.filename}:</span> {r.reason}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Optional Non-Destructive Preprocessing Controls */}
      <div className="rounded-2xl border border-[#ECE8F8] dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <Sliders className="w-4 h-4 text-[#7138E8]" />
            <span className="text-xs font-bold text-[#202033] dark:text-slate-100">
              Non-Destructive Preprocessing (Optional)
            </span>
          </div>
          <label className="flex items-center gap-2 text-xs font-semibold text-[#202033] dark:text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={settings.preprocessing.enabled}
              onChange={(e) => updatePreproc({ enabled: e.target.checked })}
              className="rounded accent-[#7138E8]"
            />
            <span>Apply preprocessing copy before OCR</span>
          </label>
        </div>

        {settings.preprocessing.enabled && (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 pt-2 border-t border-[#F0ECF9] dark:border-slate-800">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] font-semibold text-[#77758A] dark:text-slate-400">
                <span>Rotation / Deskew</span>
                <span className="font-mono text-[#202033] dark:text-slate-200">
                  {settings.preprocessing.rotation_deg}°
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    updatePreproc({ rotation_deg: (Math.round(settings.preprocessing.rotation_deg / 90) * 90 + 90) % 360 })
                  }
                  className="h-8 px-2.5 rounded-lg border border-[#DFD4F8] dark:border-slate-700 text-xs flex items-center gap-1 cursor-pointer shrink-0"
                >
                  <RotateCw className="w-3.5 h-3.5" />
                  <span>+90°</span>
                </button>
                <input
                  type="range"
                  min={-15}
                  max={15}
                  step={0.5}
                  value={settings.preprocessing.rotation_deg <= 15 && settings.preprocessing.rotation_deg >= -15 ? settings.preprocessing.rotation_deg : 0}
                  onChange={(e) => updatePreproc({ rotation_deg: Number(e.target.value) })}
                  className="flex-1 accent-[#7138E8]"
                  aria-label="Fine deskew angle"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="flex items-center gap-2 text-xs text-[#202033] dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={settings.preprocessing.contrast_enhance}
                  onChange={(e) => updatePreproc({ contrast_enhance: e.target.checked })}
                  className="accent-[#7138E8]"
                />
                <span>Contrast ({settings.preprocessing.contrast_factor.toFixed(2)}×)</span>
              </label>
              {settings.preprocessing.contrast_enhance && (
                <input
                  type="range"
                  min={1.0}
                  max={2.2}
                  step={0.05}
                  value={settings.preprocessing.contrast_factor}
                  onChange={(e) => updatePreproc({ contrast_factor: Number(e.target.value) })}
                  className="w-full accent-[#7138E8]"
                  aria-label="Contrast factor"
                />
              )}
            </div>

            <div className="space-y-1.5">
              <label className="flex items-center gap-2 text-xs text-[#202033] dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={settings.preprocessing.noise_reduction}
                  onChange={(e) => updatePreproc({ noise_reduction: e.target.checked })}
                  className="accent-[#7138E8]"
                />
                <span>3×3 Noise reduction</span>
              </label>
            </div>

            <div className="space-y-1.5">
              <label className="flex items-center gap-2 text-xs text-[#202033] dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={settings.preprocessing.adaptive_threshold}
                  onChange={(e) => updatePreproc({ adaptive_threshold: e.target.checked })}
                  className="accent-[#7138E8]"
                />
                <span>Adaptive threshold (bias {settings.preprocessing.threshold_bias})</span>
              </label>
              {settings.preprocessing.adaptive_threshold && (
                <input
                  type="range"
                  min={0}
                  max={30}
                  step={1}
                  value={settings.preprocessing.threshold_bias}
                  onChange={(e) => updatePreproc({ threshold_bias: Number(e.target.value) })}
                  className="w-full accent-[#7138E8]"
                  aria-label="Adaptive threshold bias"
                />
              )}
            </div>
          </div>
        )}

        {settings.preprocessing.enabled && previewItem && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-[#F0ECF9] dark:border-slate-800">
            <div>
              <div className="text-[11px] font-semibold text-[#77758A] dark:text-slate-400 mb-1">
                Original (Immutable): {previewItem.filename}
              </div>
              <img
                src={previewItem.dataUrl}
                alt={`Original ${previewItem.filename}`}
                className="w-full max-h-48 object-contain rounded-xl border border-[#ECE8F8] dark:border-slate-800 bg-white"
              />
            </div>
            <div>
              <div className="text-[11px] font-semibold text-[#77758A] dark:text-slate-400 mb-1">
                Preprocessed Preview ({previewOps.length ? previewOps.join(', ') : 'no-op'})
              </div>
              <img
                src={processedPreviewUrl || previewItem.dataUrl}
                alt={`Preprocessed ${previewItem.filename}`}
                className="w-full max-h-48 object-contain rounded-xl border border-[#ECE8F8] dark:border-slate-800 bg-white"
              />
            </div>
          </div>
        )}
      </div>

      {/* Staged Queue Grid */}
      {staged.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <h4 className="text-xs font-bold uppercase tracking-wider text-[#77758A] dark:text-slate-400">
              Staged Images ({staged.length}) — Will generate {staged.length} records
            </h4>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setStaged([]);
                  setPreviewTargetId(null);
                }}
                className="h-9 px-3 rounded-xl border border-[#ECE8F8] dark:border-slate-700 text-xs font-semibold text-[#77758A] hover:text-rose-600 cursor-pointer"
              >
                Clear All
              </button>
              <button
                type="button"
                disabled={!canStart}
                onClick={() => {
                  onStartBatch(batchName.trim() || 'Untitled Batch', staged);
                  setStaged([]);
                  setPreviewTargetId(null);
                }}
                className="h-9 px-4 rounded-xl bg-[#7138E8] hover:bg-[#5E28D1] disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                <span>Start Batch OCR ({staged.length})</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {staged.map((img, idx) => (
              <div
                key={img.localId}
                className={`rounded-2xl border p-3 bg-white dark:bg-slate-900 space-y-2 ${
                  img.duplicateOfLocalId
                    ? 'border-amber-300 dark:border-amber-700'
                    : 'border-[#ECE8F8] dark:border-slate-800'
                }`}
              >
                <div className="relative h-32 rounded-xl overflow-hidden bg-[#F8F7FC] dark:bg-slate-950 border border-[#F0ECF9] dark:border-slate-800">
                  <img
                    src={img.dataUrl}
                    alt={img.filename}
                    className="w-full h-full object-contain"
                  />
                  <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-[#202033]/80 text-white text-[10px] font-mono">
                    Q{String(idx + 1).padStart(4, '0')}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setStaged((prev) => prev.filter((item) => item.localId !== img.localId))
                    }
                    className="absolute top-1.5 right-1.5 w-6 h-6 rounded-full bg-white/90 text-[#202033] hover:text-rose-600 flex items-center justify-center cursor-pointer"
                    aria-label={`Remove ${img.filename}`}
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-[#202033] dark:text-slate-100 truncate">
                      {img.filename}
                    </div>
                    <div className="text-[11px] font-mono text-[#77758A] dark:text-slate-400">
                      {img.width}×{img.height}px · {(img.sizeBytes / 1024).toFixed(1)} KB
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPreviewTargetId(img.localId)}
                    className="p-1.5 rounded-lg text-[#77758A] hover:text-[#7138E8] hover:bg-[#F2EDFF] cursor-pointer"
                    title="Preview preprocessing on this image"
                  >
                    <Eye className="w-3.5 h-3.5" />
                  </button>
                </div>

                {img.duplicateOfLocalId ? (
                  <div className="rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 p-2 space-y-1.5">
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      <span>Exact duplicate hash detected</span>
                    </div>
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setStaged((prev) =>
                            prev.map((x) =>
                              x.localId === img.localId
                                ? { ...x, duplicateDisposition: 'keep_separate' }
                                : x
                            )
                          )
                        }
                        className={`flex-1 py-1 rounded text-[10px] font-semibold cursor-pointer ${
                          img.duplicateDisposition === 'keep_separate'
                            ? 'bg-amber-600 text-white'
                            : 'bg-white dark:bg-slate-900 text-amber-700'
                        }`}
                      >
                        Keep separate
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setStaged((prev) =>
                            prev.map((x) =>
                              x.localId === img.localId
                                ? { ...x, duplicateDisposition: 'marked_duplicate' }
                                : x
                            )
                          )
                        }
                        className={`flex-1 py-1 rounded text-[10px] font-semibold cursor-pointer ${
                          img.duplicateDisposition === 'marked_duplicate'
                            ? 'bg-amber-600 text-white'
                            : 'bg-white dark:bg-slate-900 text-amber-700'
                        }`}
                      >
                        Mark duplicate
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-400">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>Unique · Ready</span>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
