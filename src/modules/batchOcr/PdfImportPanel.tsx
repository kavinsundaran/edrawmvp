/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import {
  FileText,
  Scissors,
  Plus,
  Trash2,
  X,
  CheckCircle2,
  Loader2,
  RotateCcw,
} from 'lucide-react';
import {
  type PdfInspectResult,
  type PdfQuestionSegment,
  type PdfSplitMode,
  cropPdfRegionToImage,
} from '../../utils/batchOcr/pdfProcessor.ts';
import { type StagedBatchImage } from './BatchUploadTab.tsx';

interface PdfImportPanelProps {
  pdfResult: PdfInspectResult;
  splitMode: PdfSplitMode;
  renderScale: number;
  isLoading: boolean;
  onChangeSplitMode: (mode: PdfSplitMode) => void;
  onChangeRenderScale: (scale: number) => void;
  onCancel: () => void;
  onCommitSegments: (images: StagedBatchImage[]) => void;
}

export const PdfImportPanel: React.FC<PdfImportPanelProps> = ({
  pdfResult,
  splitMode,
  renderScale,
  isLoading,
  onChangeSplitMode,
  onChangeRenderScale,
  onCancel,
  onCommitSegments,
}) => {
  const [segmentsByPage, setSegmentsByPage] = useState<Record<number, PdfQuestionSegment[]>>(() => {
    const map: Record<number, PdfQuestionSegment[]> = {};
    for (const p of pdfResult.pages) {
      map[p.pageNumber] = p.detectedSegments.map((s) => ({
        ...s,
        region: { ...s.region },
      }));
    }
    return map;
  });
  const [activePageNum, setActivePageNum] = useState<number>(pdfResult.pages[0]?.pageNumber || 1);
  const [isCropping, setIsCropping] = useState(false);

  // Sync segments whenever pdfResult changes (e.g. user toggles splitMode or renderScale)
  React.useEffect(() => {
    const map: Record<number, PdfQuestionSegment[]> = {};
    for (const p of pdfResult.pages) {
      map[p.pageNumber] = p.detectedSegments.map((s) => ({
        ...s,
        region: { ...s.region },
      }));
    }
    setSegmentsByPage(map);
    setActivePageNum((prev) =>
      pdfResult.pages.some((p) => p.pageNumber === prev) ? prev : pdfResult.pages[0]?.pageNumber || 1
    );
  }, [pdfResult]);

  const activePage = pdfResult.pages.find((p) => p.pageNumber === activePageNum) || pdfResult.pages[0];
  const activeSegments = activePage ? segmentsByPage[activePage.pageNumber] || [] : [];

  const totalQuestionCount = useMemo(
    () =>
      Object.values(segmentsByPage).reduce((sum, list) => sum + list.length, 0),
    [segmentsByPage]
  );

  const handleSplitSegment = (pageNum: number, segId: string) => {
    setSegmentsByPage((prev) => {
      const list = prev[pageNum] || [];
      const next: PdfQuestionSegment[] = [];
      for (const s of list) {
        if (s.id !== segId) {
          next.push(s);
          continue;
        }
        const halfH = Number((s.region.height / 2).toFixed(4));
        if (halfH < 0.06) {
          next.push(s);
          continue;
        }
        next.push({
          ...s,
          id: `${s.id}_a_${Date.now()}`,
          label: `${s.label} (A)`,
          region: { ...s.region, height: halfH },
          detectionMethod: 'manual',
        });
        next.push({
          ...s,
          id: `${s.id}_b_${Date.now()}`,
          label: `${s.label} (B)`,
          region: {
            ...s.region,
            y: Number(Math.min(1 - halfH, s.region.y + halfH).toFixed(4)),
            height: halfH,
          },
          detectionMethod: 'manual',
        });
      }
      return { ...prev, [pageNum]: next };
    });
  };

  const handleDeleteSegment = (pageNum: number, segId: string) => {
    setSegmentsByPage((prev) => ({
      ...prev,
      [pageNum]: (prev[pageNum] || []).filter((s) => s.id !== segId),
    }));
  };

  const handleAddSegment = (pageNum: number) => {
    setSegmentsByPage((prev) => {
      const list = prev[pageNum] || [];
      const newSeg: PdfQuestionSegment = {
        id: `p${pageNum}_manual_${Date.now()}`,
        label: `Page ${pageNum} · Custom ${list.length + 1}`,
        pageNumber: pageNum,
        region: { x: 0, y: 0.1, width: 1, height: 0.25 },
        detectionMethod: 'manual',
      };
      return { ...prev, [pageNum]: [...list, newSeg] };
    });
  };

  const handleResetPageToFull = (pageNum: number) => {
    setSegmentsByPage((prev) => ({
      ...prev,
      [pageNum]: [
        {
          id: `p${pageNum}_full_${Date.now()}`,
          label: `Page ${pageNum}`,
          pageNumber: pageNum,
          region: { x: 0, y: 0, width: 1, height: 1 },
          detectionMethod: 'full_page',
        },
      ],
    }));
  };

  const handleUpdateRegion = (
    pageNum: number,
    segId: string,
    field: 'y' | 'height',
    value: number
  ) => {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
    setSegmentsByPage((prev) => ({
      ...prev,
      [pageNum]: (prev[pageNum] || []).map((s) => {
        if (s.id !== segId) return s;
        const nextHeight =
          field === 'y'
            ? Math.max(0.05, Math.min(1 - clamped, s.region.height))
            : Math.max(0.05, Math.min(1 - s.region.y, clamped));
        return {
          ...s,
          region: {
            x: s.region.x,
            y: field === 'y' ? clamped : s.region.y,
            width: s.region.width,
            height: Number(nextHeight.toFixed(3)),
          },
          detectionMethod: 'manual',
        };
      }),
    }));
  };

  const handleConfirm = async () => {
    setIsCropping(true);
    try {
      const baseName = pdfResult.filename.replace(/\.pdf$/i, '');
      const stagedOut: StagedBatchImage[] = [];
      let globalIdx = 0;

      for (const page of pdfResult.pages) {
        const list = segmentsByPage[page.pageNumber] || [];
        for (let i = 0; i < list.length; i++) {
          globalIdx++;
          const seg = list[i];
          const cropped = await cropPdfRegionToImage(page.dataUrl, seg.region);
          const partSuffix = list.length > 1 ? `_part${i + 1}` : '';
          stagedOut.push({
            localId: `pdf_${Date.now()}_${globalIdx}_${Math.random().toString(36).slice(2, 6)}`,
            filename: `${baseName}_p${page.pageNumber}${partSuffix}.png`,
            mimeType: 'image/png',
            sizeBytes: cropped.sizeBytes,
            width: cropped.width,
            height: cropped.height,
            hash: cropped.hash,
            dataUrl: cropped.dataUrl,
            duplicateOfLocalId: null,
            duplicateDisposition: 'keep_separate',
            pageNumber: page.pageNumber,
            cropRegion: seg.region,
            sourcePdfFilename: pdfResult.filename,
            sourcePdfTotalPages: pdfResult.totalPages,
          });
        }
      }

      onCommitSegments(stagedOut);
    } finally {
      setIsCropping(false);
    }
  };

  const BAND_COLORS = [
    'border-violet-600 bg-violet-500/12',
    'border-emerald-600 bg-emerald-500/12',
    'border-sky-600 bg-sky-500/12',
    'border-amber-600 bg-amber-500/12',
    'border-rose-600 bg-rose-500/12',
  ];

  return (
    <div className="rounded-2xl border-2 border-[#7138E8]/50 bg-[#F8F5FF] dark:bg-purple-950/20 p-4 sm:p-5 space-y-4">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-[#DFD4F8] dark:border-purple-900">
        <div className="flex items-start gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-[#7138E8] text-white flex items-center justify-center shrink-0">
            <FileText className="w-4 h-4" />
          </div>
          <div>
            <h4 className="text-sm font-bold text-[#202033] dark:text-slate-100">
              PDF Question Segmentation — {pdfResult.filename}
            </h4>
            <p className="text-xs text-[#77758A] dark:text-slate-400">
              {pdfResult.totalPages} page(s) rendered at {renderScale.toFixed(1)}× crisp scale ·{' '}
              <strong className="text-[#6035B5] dark:text-purple-300">
                {totalQuestionCount} distinct question(s)
              </strong>{' '}
              ready to extract (1:1 PDF output guaranteed).
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onCancel}
          className="h-8 px-2.5 rounded-lg border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-[#77758A] hover:text-rose-600 flex items-center gap-1 cursor-pointer self-start"
        >
          <X className="w-3.5 h-3.5" />
          <span>Cancel PDF</span>
        </button>
      </div>

      {/* Mode & Resolution Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold text-[#202033] dark:text-slate-200">
            Split Mode:
          </span>
          <button
            type="button"
            disabled={isLoading}
            onClick={() => onChangeSplitMode('auto')}
            className={`h-8 px-3 rounded-lg text-xs font-semibold border cursor-pointer ${
              splitMode === 'auto'
                ? 'bg-[#7138E8] text-white border-[#7138E8]'
                : 'bg-white dark:bg-slate-900 border-[#DFD4F8] dark:border-slate-700 text-[#202033] dark:text-slate-200'
            }`}
          >
            Auto-Detect Questions
          </button>
          <button
            type="button"
            disabled={isLoading}
            onClick={() => onChangeSplitMode('per_page')}
            className={`h-8 px-3 rounded-lg text-xs font-semibold border cursor-pointer ${
              splitMode === 'per_page'
                ? 'bg-[#7138E8] text-white border-[#7138E8]'
                : 'bg-white dark:bg-slate-900 border-[#DFD4F8] dark:border-slate-700 text-[#202033] dark:text-slate-200'
            }`}
          >
            1 Question per Page
          </button>
        </div>

        <div className="flex items-center gap-2 text-xs">
          <span className="font-semibold text-[#202033] dark:text-slate-200">
            Render Quality:
          </span>
          <select
            value={renderScale}
            disabled={isLoading}
            onChange={(e) => onChangeRenderScale(Number(e.target.value))}
            className="h-8 px-2.5 rounded-lg border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
          >
            <option value={2.0}>2.0× (High)</option>
            <option value={2.5}>2.5× (Recommended)</option>
            <option value={3.0}>3.0× (Ultra-Crisp)</option>
          </select>
        </div>
      </div>

      {/* Page Tabs */}
      {pdfResult.pages.length > 1 && (
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          {pdfResult.pages.map((p) => {
            const count = (segmentsByPage[p.pageNumber] || []).length;
            const selected = p.pageNumber === activePageNum;
            return (
              <button
                key={p.pageNumber}
                type="button"
                onClick={() => setActivePageNum(p.pageNumber)}
                className={`h-8 px-3 rounded-lg text-xs font-mono font-semibold whitespace-nowrap border cursor-pointer ${
                  selected
                    ? 'bg-[#7138E8] text-white border-[#7138E8]'
                    : 'bg-white dark:bg-slate-900 border-[#DFD4F8] dark:border-slate-700 text-[#202033] dark:text-slate-200'
                }`}
              >
                P{p.pageNumber} ({count})
              </button>
            );
          })}
        </div>
      )}

      {/* Active Page Visual Overlay + Region Editor */}
      {activePage && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="rounded-xl border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-950 p-2 overflow-auto max-h-[460px]">
            <div className="relative w-full">
              <img
                src={activePage.dataUrl}
                alt={`PDF page ${activePage.pageNumber}`}
                className="w-full h-auto block rounded"
              />
              {activeSegments.map((seg, idx) => (
                <div
                  key={seg.id}
                  className={`pointer-events-none absolute border-2 ${BAND_COLORS[idx % BAND_COLORS.length]} rounded`}
                  style={{
                    left: `${seg.region.x * 100}%`,
                    top: `${seg.region.y * 100}%`,
                    width: `${seg.region.width * 100}%`,
                    height: `${seg.region.height * 100}%`,
                  }}
                >
                  <span className="inline-block px-1.5 py-0.5 rounded-br bg-[#202033]/85 text-white text-[10px] font-mono">
                    #{idx + 1} · {seg.detectionMethod}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-3">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <span className="text-xs font-bold text-[#202033] dark:text-slate-200">
                Page {activePage.pageNumber} Questions ({activeSegments.length})
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleAddSegment(activePage.pageNumber)}
                  className="h-7 px-2.5 rounded-lg border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] font-semibold text-[#6035B5] dark:text-purple-300 flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3 h-3" />
                  <span>Add Region</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleResetPageToFull(activePage.pageNumber)}
                  className="h-7 px-2.5 rounded-lg border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] text-[#77758A] flex items-center gap-1 cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Full Page</span>
                </button>
              </div>
            </div>

            <div className="text-[11px] text-[#77758A] dark:text-slate-400">
              {activePage.hasTextLayer
                ? 'Digital text layer detected — anchors analyzed automatically.'
                : 'Scanned page (no selectable text) — whitespace gaps analyzed automatically.'}
            </div>

            <div className="space-y-2 max-h-[300px] overflow-y-auto pr-1">
              {activeSegments.map((seg, idx) => (
                <div
                  key={seg.id}
                  className="rounded-xl border border-[#DFD4F8] dark:border-slate-700 bg-white dark:bg-slate-900 p-2.5 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-mono font-bold text-[#6035B5] dark:text-purple-300">
                      #{idx + 1} · {seg.label}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => handleSplitSegment(activePage.pageNumber, seg.id)}
                        className="h-6 px-2 rounded bg-[#F1EBFF] dark:bg-purple-950/60 text-[#6035B5] dark:text-purple-300 text-[10px] font-semibold flex items-center gap-1 cursor-pointer"
                        title="Split this question band into 2 equal vertical halves"
                      >
                        <Scissors className="w-3 h-3" />
                        <span>Split</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteSegment(activePage.pageNumber, seg.id)}
                        className="h-6 w-6 rounded text-[#77758A] hover:text-rose-600 flex items-center justify-center cursor-pointer"
                        title="Remove region"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-[11px]">
                    <label className="flex items-center gap-1.5">
                      <span className="font-mono text-[#77758A] w-12">Top Y:</span>
                      <input
                        type="number"
                        step="0.02"
                        min="0"
                        max="0.95"
                        value={seg.region.y}
                        onChange={(e) =>
                          handleUpdateRegion(
                            activePage.pageNumber,
                            seg.id,
                            'y',
                            Number(e.target.value)
                          )
                        }
                        className="w-full h-7 px-2 rounded border border-[#DFD4F8] dark:border-slate-700 bg-[#F8F7FC] dark:bg-slate-950 font-mono"
                      />
                    </label>
                    <label className="flex items-center gap-1.5">
                      <span className="font-mono text-[#77758A] w-12">Height:</span>
                      <input
                        type="number"
                        step="0.02"
                        min="0.05"
                        max="1"
                        value={seg.region.height}
                        onChange={(e) =>
                          handleUpdateRegion(
                            activePage.pageNumber,
                            seg.id,
                            'height',
                            Number(e.target.value)
                          )
                        }
                        className="w-full h-7 px-2 rounded border border-[#DFD4F8] dark:border-slate-700 bg-[#F8F7FC] dark:bg-slate-950 font-mono"
                      />
                    </label>
                  </div>
                </div>
              ))}
              {activeSegments.length === 0 && (
                <div className="rounded-xl border border-dashed border-amber-300 p-4 text-center text-xs text-amber-700 dark:text-amber-300">
                  No question regions on Page {activePage.pageNumber}. Click &quot;Add Region&quot; or &quot;Full Page&quot;.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Confirm Action Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-3 border-t border-[#DFD4F8] dark:border-purple-900">
        <div className="flex items-center gap-1.5 text-xs text-emerald-700 dark:text-emerald-300">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>
            Each region is cropped at full {activePage?.width || 0}px-wide lossless PNG quality.
          </span>
        </div>
        <button
          type="button"
          disabled={totalQuestionCount === 0 || isCropping || isLoading}
          onClick={() => void handleConfirm()}
          className="h-10 px-5 rounded-xl bg-[#7138E8] hover:bg-[#5E28D1] disabled:opacity-50 text-white text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer"
        >
          {isCropping ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Cropping {totalQuestionCount} crisp regions...</span>
            </>
          ) : (
            <span>Stage {totalQuestionCount} Question(s) from PDF</span>
          )}
        </button>
      </div>
    </div>
  );
};
