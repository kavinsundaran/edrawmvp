/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import {
  BarChart3,
  Settings,
  ShieldAlert,
  Trash2,
  Power,
  Save,
} from 'lucide-react';
import {
  type BatchOcrRecord,
  type BatchProviderId,
  type BatchSettings,
  type EngineeringObjectType,
  type GroundTruthAnnotation,
  type ProviderCapabilityMatrix,
} from '../../types/batchOcr.ts';
import { evaluateBatchMetrics } from '../../utils/batchOcr/evaluation.ts';

interface BatchEvalSettingsTabProps {
  ownerUid: string;
  batchId: string | null;
  records: BatchOcrRecord[];
  annotations: GroundTruthAnnotation[];
  settings: BatchSettings;
  providers: ProviderCapabilityMatrix[];
  onUpdateSettings: (patch: Partial<BatchSettings>) => void;
  onSaveAnnotation: (annotation: GroundTruthAnnotation) => void;
  onClearAllData: () => void;
  onDisableFeature: () => void;
}

export const BatchEvalSettingsTab: React.FC<BatchEvalSettingsTabProps> = ({
  ownerUid,
  batchId,
  records,
  annotations,
  settings,
  providers,
  onUpdateSettings,
  onSaveAnnotation,
  onClearAllData,
  onDisableFeature,
}) => {
  const metrics = useMemo(
    () => evaluateBatchMetrics(records, annotations),
    [records, annotations]
  );

  const [selectedGtQId, setSelectedGtQId] = useState<string>(records[0]?.question_id || '');
  const [gtText, setGtText] = useState('');
  const [gtType, setGtType] = useState<EngineeringObjectType>('LINE');
  const [gtDimsStr, setGtDimsStr] = useState('');
  const [gtAnglesStr, setGtAnglesStr] = useState('');
  const [gtSymbolsStr, setGtSymbolsStr] = useState('');
  const [gtAmbiguous, setGtAmbiguous] = useState(false);
  const [gtQuality, setGtQuality] =
    useState<GroundTruthAnnotation['image_quality']>('clean');

  React.useEffect(() => {
    if (!selectedGtQId && records.length > 0) {
      setSelectedGtQId(records[0].question_id);
      return;
    }
    const existing = annotations.find((a) => a.question_id === selectedGtQId);
    if (existing) {
      setGtText(existing.expected_question_text);
      setGtType(existing.expected_object_type);
      setGtDimsStr(
        existing.expected_dimensions
          .map((d) => `${d.value}${d.unit !== 'unknown' ? d.unit : ''}`)
          .join(', ')
      );
      setGtAnglesStr(existing.expected_angles.map((a) => String(a.value_deg)).join(', '));
      setGtSymbolsStr(existing.expected_symbols.join(', '));
      setGtAmbiguous(existing.expected_has_ambiguity);
      setGtQuality(existing.image_quality);
    }
  }, [selectedGtQId, annotations, records]);

  const handleCopyFromExtraction = () => {
    const rec = records.find((r) => r.question_id === selectedGtQId);
    if (!rec) return;
    setGtText(rec.extraction.question_text.value || '');
    setGtType(rec.extraction.object_type);
    setGtDimsStr(
      rec.extraction.dimensions
        .filter((d) => d.value !== null)
        .map((d) => `${d.value}${d.unit !== 'unknown' ? d.unit : ''}`)
        .join(', ')
    );
    setGtAnglesStr(
      rec.extraction.angles
        .filter((a) => a.value_deg !== null)
        .map((a) => String(a.value_deg))
        .join(', ')
    );
    setGtSymbolsStr(rec.extraction.symbols.map((s) => s.raw_symbol).join(', '));
    setGtAmbiguous(rec.extraction.missing_information.length > 0);
  };

  const handleSaveGt = () => {
    if (!batchId || !selectedGtQId) return;
    const expected_dimensions = gtDimsStr
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((token, i) => {
        const m = token.match(/^(-?\d+(?:\.\d+)?)\s*(mm|cm|m|in)?$/i);
        return m
          ? {
              label: `D${i + 1}`,
              value: Number(m[1]),
              unit: ((m[2] || 'unknown').toLowerCase() as any),
            }
          : null;
      })
      .filter((x): x is { label: string; value: number; unit: any } => Boolean(x));

    const expected_angles = gtAnglesStr
      .split(',')
      .map((s) => Number(s.trim().replace('°', '')))
      .filter((n) => Number.isFinite(n))
      .map((n, i) => ({ label: `A${i + 1}`, value_deg: n }));

    const expected_symbols = gtSymbolsStr
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    onSaveAnnotation({
      id: `gt_${batchId}_${selectedGtQId}`,
      owner_uid: ownerUid,
      batch_id: batchId,
      question_id: selectedGtQId,
      expected_question_text: gtText.trim(),
      expected_object_type: gtType,
      expected_dimensions,
      expected_angles,
      expected_symbols,
      expected_has_ambiguity: gtAmbiguous,
      image_quality: gtQuality,
      annotated_at: new Date().toISOString(),
    });
  };

  const fmtPct = (v: number | null) => (v === null ? 'N/A' : `${(v * 100).toFixed(1)}%`);
  const fmtMs = (v: number | null) => (v === null ? 'N/A' : `${Math.round(v)} ms`);

  return (
    <div className="space-y-6">
      {/* Evaluation Dashboard */}
      <section className="rounded-2xl border border-[#ECE8F8] dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
        <div className="flex items-center gap-2">
          <BarChart3 className="w-4 h-4 text-[#7138E8]" />
          <h3 className="text-sm font-bold text-[#202033] dark:text-slate-100">
            Ground-Truth Evaluation Metrics
          </h3>
          <span className="ml-auto text-[11px] font-mono text-[#77758A] dark:text-slate-400">
            {metrics.annotated_count} / {records.length} annotated
          </span>
        </div>

        {metrics.notes.map((n, i) => (
          <div
            key={i}
            className="rounded-xl bg-[#F8F7FC] dark:bg-slate-950 border border-[#ECE8F8] dark:border-slate-800 p-3 text-xs text-[#77758A] dark:text-slate-400"
          >
            {n}
          </div>
        ))}

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          <MetricTile label="CER (Lower=Better)" value={fmtPct(metrics.char_error_rate)} />
          <MetricTile label="Numeric Exact" value={fmtPct(metrics.numeric_exact_match_rate)} />
          <MetricTile label="Dimension Acc." value={fmtPct(metrics.dimension_accuracy)} />
          <MetricTile label="Angle Acc." value={fmtPct(metrics.angle_accuracy)} />
          <MetricTile label="Symbol Acc." value={fmtPct(metrics.symbol_accuracy)} />
          <MetricTile label="Complete Q Acc." value={fmtPct(metrics.complete_question_accuracy)} />
          <MetricTile label="False Acceptance" value={fmtPct(metrics.false_acceptance_rate)} />
          <MetricTile label="Ambiguity Recall" value={fmtPct(metrics.ambiguity_detection_recall)} />
          <MetricTile label="Manual Review Rate" value={fmtPct(metrics.manual_review_rate)} />
          <MetricTile
            label="Latency p50 / p95"
            value={`${fmtMs(metrics.latency_median_ms)} / ${fmtMs(metrics.latency_p95_ms)}`}
          />
        </div>

        {/* Provider & Image-Quality Breakdown Tables */}
        {(metrics.breakdown_by_provider.length > 0 || metrics.breakdown_by_quality.length > 0) && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-3 border-t border-[#F0ECF9] dark:border-slate-800">
            {metrics.breakdown_by_provider.length > 0 && (
              <div className="overflow-x-auto">
                <div className="text-[11px] font-bold uppercase tracking-wider text-[#77758A] dark:text-slate-400 mb-2">
                  Breakdown by Provider
                </div>
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[#ECE8F8] dark:border-slate-800 text-[#77758A] dark:text-slate-400">
                      <th className="py-1.5 pr-2 font-semibold">Provider</th>
                      <th className="py-1.5 px-2 font-semibold">N</th>
                      <th className="py-1.5 px-2 font-semibold">CER</th>
                      <th className="py-1.5 px-2 font-semibold">Num Match</th>
                      <th className="py-1.5 px-2 font-semibold">Review %</th>
                      <th className="py-1.5 pl-2 font-semibold">Avg Latency</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F0ECF9] dark:divide-slate-800 font-mono text-[11px]">
                    {metrics.breakdown_by_provider.map((row) => (
                      <tr key={row.provider}>
                        <td className="py-1.5 pr-2">{row.provider}</td>
                        <td className="py-1.5 px-2">{row.count}</td>
                        <td className="py-1.5 px-2">{fmtPct(row.cer)}</td>
                        <td className="py-1.5 px-2">{fmtPct(row.numeric_exact_match)}</td>
                        <td className="py-1.5 px-2">{fmtPct(row.review_rate)}</td>
                        <td className="py-1.5 pl-2">{fmtMs(row.mean_latency_ms)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {metrics.breakdown_by_quality.length > 0 && (
              <div className="overflow-x-auto">
                <div className="text-[11px] font-bold uppercase tracking-wider text-[#77758A] dark:text-slate-400 mb-2">
                  Breakdown by Image Quality
                </div>
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[#ECE8F8] dark:border-slate-800 text-[#77758A] dark:text-slate-400">
                      <th className="py-1.5 pr-2 font-semibold">Quality</th>
                      <th className="py-1.5 px-2 font-semibold">N</th>
                      <th className="py-1.5 px-2 font-semibold">CER</th>
                      <th className="py-1.5 pl-2 font-semibold">Num Match</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F0ECF9] dark:divide-slate-800 font-mono text-[11px]">
                    {metrics.breakdown_by_quality.map((row) => (
                      <tr key={row.quality}>
                        <td className="py-1.5 pr-2 capitalize">{row.quality}</td>
                        <td className="py-1.5 px-2">{row.count}</td>
                        <td className="py-1.5 px-2">{fmtPct(row.cer)}</td>
                        <td className="py-1.5 pl-2">{fmtPct(row.numeric_exact_match)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* Add Ground-Truth Annotation */}
        {records.length > 0 && batchId && (
          <div className="pt-4 border-t border-[#F0ECF9] dark:border-slate-800 space-y-3">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="text-xs font-bold text-[#202033] dark:text-slate-200">
                Record Ground-Truth Annotation
              </div>
              <button
                type="button"
                onClick={handleCopyFromExtraction}
                className="text-[11px] font-semibold text-[#7138E8] hover:underline cursor-pointer"
              >
                Copy Current Extraction as Draft
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <select
                value={selectedGtQId}
                onChange={(e) => setSelectedGtQId(e.target.value)}
                className="h-9 px-3 rounded-xl border border-[#DFD4F8] dark:border-slate-700 bg-[#F8F7FC] dark:bg-slate-950 text-xs font-mono"
              >
                {records.map((r) => (
                  <option key={r.question_id} value={r.question_id}>
                    {r.question_id} — {r.source.filename}
                  </option>
                ))}
              </select>
              <select
                value={gtType}
                onChange={(e) => setGtType(e.target.value as EngineeringObjectType)}
                className="h-9 px-3 rounded-xl border border-[#DFD4F8] dark:border-slate-700 bg-[#F8F7FC] dark:bg-slate-950 text-xs"
              >
                <option value="LINE">Expected: LINE</option>
                <option value="PLANE">Expected: PLANE</option>
                <option value="POINT">Expected: POINT</option>
                <option value="SOLID">Expected: SOLID</option>
                <option value="UNKNOWN">Expected: UNKNOWN</option>
              </select>
              <select
                value={gtQuality}
                onChange={(e) => setGtQuality(e.target.value as any)}
                className="h-9 px-3 rounded-xl border border-[#DFD4F8] dark:border-slate-700 bg-[#F8F7FC] dark:bg-slate-950 text-xs"
              >
                <option value="clean">Quality: Clean</option>
                <option value="rotated">Quality: Rotated</option>
                <option value="blurred">Quality: Blurred</option>
                <option value="low_res">Quality: Low-Res</option>
                <option value="handwritten">Quality: Handwritten</option>
              </select>
            </div>
            <textarea
              rows={2}
              value={gtText}
              onChange={(e) => setGtText(e.target.value)}
              placeholder="Expected verbatim question text..."
              className="w-full p-2.5 rounded-xl border border-[#DFD4F8] dark:border-slate-700 bg-[#F8F7FC] dark:bg-slate-950 text-xs"
            />
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                type="text"
                value={gtDimsStr}
                onChange={(e) => setGtDimsStr(e.target.value)}
                placeholder="Dims e.g. 75mm, 50mm"
                className="h-9 px-3 rounded-xl border border-[#DFD4F8] dark:border-slate-700 bg-[#F8F7FC] dark:bg-slate-950 text-xs"
              />
              <input
                type="text"
                value={gtAnglesStr}
                onChange={(e) => setGtAnglesStr(e.target.value)}
                placeholder="Angles e.g. 30, 45"
                className="h-9 px-3 rounded-xl border border-[#DFD4F8] dark:border-slate-700 bg-[#F8F7FC] dark:bg-slate-950 text-xs"
              />
              <input
                type="text"
                value={gtSymbolsStr}
                onChange={(e) => setGtSymbolsStr(e.target.value)}
                placeholder="Symbols e.g. θ, φ, Ø"
                className="h-9 px-3 rounded-xl border border-[#DFD4F8] dark:border-slate-700 bg-[#F8F7FC] dark:bg-slate-950 text-xs"
              />
            </div>
            <div className="flex items-center justify-between flex-wrap gap-2">
              <label className="flex items-center gap-2 text-xs text-[#202033] dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={gtAmbiguous}
                  onChange={(e) => setGtAmbiguous(e.target.checked)}
                  className="accent-[#7138E8]"
                />
                <span>Expected to contain missing/ambiguous info</span>
              </label>
              <button
                type="button"
                onClick={handleSaveGt}
                className="h-8 px-3.5 rounded-xl bg-[#7138E8] hover:bg-[#5E28D1] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" />
                <span>Save Annotation</span>
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Isolated Configuration */}
      <section className="rounded-2xl border border-[#ECE8F8] dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
        <div className="flex items-center gap-2">
          <Settings className="w-4 h-4 text-[#7138E8]" />
          <h3 className="text-sm font-bold text-[#202033] dark:text-slate-100">
            Batch Pipeline Settings (Isolated)
          </h3>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
          <label className="space-y-1">
            <span className="font-semibold text-[#202033] dark:text-slate-200">
              Secondary Verification Provider (Accuracy Mode)
            </span>
            <select
              value={settings.secondary_provider || ''}
              onChange={(e) =>
                onUpdateSettings({
                  secondary_provider: (e.target.value || null) as BatchProviderId | null,
                })
              }
              className="w-full h-9 px-3 rounded-xl border border-[#DFD4F8] dark:border-slate-700 bg-[#F8F7FC] dark:bg-slate-950"
            >
              <option value="">None</option>
              {providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label} {p.configured ? '' : '(Unavailable)'}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1">
            <span className="font-semibold text-[#202033] dark:text-slate-200">
              Concurrency (1–5)
            </span>
            <input
              type="number"
              min={1}
              max={5}
              value={settings.concurrency}
              onChange={(e) =>
                onUpdateSettings({
                  concurrency: Math.max(1, Math.min(5, Number(e.target.value) || 1)),
                })
              }
              className="w-full h-9 px-3 rounded-xl border border-[#DFD4F8] dark:border-slate-700 bg-[#F8F7FC] dark:bg-slate-950 font-mono"
            />
          </label>

          <label className="space-y-1">
            <span className="font-semibold text-[#202033] dark:text-slate-200">
              Max Retries (0–5)
            </span>
            <input
              type="number"
              min={0}
              max={5}
              value={settings.max_retries}
              onChange={(e) =>
                onUpdateSettings({
                  max_retries: Math.max(0, Math.min(5, Number(e.target.value) || 0)),
                })
              }
              className="w-full h-9 px-3 rounded-xl border border-[#DFD4F8] dark:border-slate-700 bg-[#F8F7FC] dark:bg-slate-950 font-mono"
            />
          </label>

          <label className="space-y-1">
            <span className="font-semibold text-[#202033] dark:text-slate-200">
              Timeout per Question (ms)
            </span>
            <input
              type="number"
              min={5000}
              max={90000}
              step={1000}
              value={settings.timeout_ms}
              onChange={(e) =>
                onUpdateSettings({
                  timeout_ms: Math.max(5000, Math.min(90000, Number(e.target.value) || 30000)),
                })
              }
              className="w-full h-9 px-3 rounded-xl border border-[#DFD4F8] dark:border-slate-700 bg-[#F8F7FC] dark:bg-slate-950 font-mono"
            />
          </label>

          <label className="space-y-1">
            <span className="font-semibold text-[#202033] dark:text-slate-200">
              Rate-Limit Interval (ms)
            </span>
            <input
              type="number"
              min={0}
              max={10000}
              step={50}
              value={settings.min_interval_ms}
              onChange={(e) =>
                onUpdateSettings({
                  min_interval_ms: Math.max(0, Math.min(10000, Number(e.target.value) || 0)),
                })
              }
              className="w-full h-9 px-3 rounded-xl border border-[#DFD4F8] dark:border-slate-700 bg-[#F8F7FC] dark:bg-slate-950 font-mono"
            />
          </label>

          <label className="space-y-1">
            <span className="font-semibold text-[#202033] dark:text-slate-200">
              Retention Days (Auto-Prune)
            </span>
            <input
              type="number"
              min={1}
              max={365}
              value={settings.retention_days}
              onChange={(e) =>
                onUpdateSettings({
                  retention_days: Math.max(1, Math.min(365, Number(e.target.value) || 30)),
                })
              }
              className="w-full h-9 px-3 rounded-xl border border-[#DFD4F8] dark:border-slate-700 bg-[#F8F7FC] dark:bg-slate-950 font-mono"
            />
          </label>
        </div>

        {/* Review Routing Thresholds */}
        <div className="pt-3 border-t border-[#F0ECF9] dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 text-xs">
          {(
            [
              ['require_review_on_missing_dimensions', 'Review on missing dimensions'],
              ['require_review_on_missing_units', 'Review on missing units'],
              ['require_review_on_any_warning', 'Review on any engineering warning'],
              ['require_review_on_inferred_symbols', 'Review on inferred symbols'],
              ['require_review_on_disagreement', 'Review on cross-model disagreement'],
            ] as const
          ).map(([key, label]) => (
            <label key={key} className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.review_thresholds[key]}
                onChange={(e) =>
                  onUpdateSettings({
                    review_thresholds: {
                      ...settings.review_thresholds,
                      [key]: e.target.checked,
                    },
                  })
                }
                className="accent-[#7138E8]"
              />
              <span>{label}</span>
            </label>
          ))}
        </div>
      </section>

      {/* Rollback & Data Controls */}
      <section className="rounded-2xl border border-rose-200 dark:border-rose-900 bg-rose-50/60 dark:bg-rose-950/20 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs font-bold text-rose-700 dark:text-rose-300">
            <ShieldAlert className="w-4 h-4" />
            <span>Feature Flag Rollback &amp; Local Data Deletion</span>
          </div>
          <p className="text-xs text-rose-700/80 dark:text-rose-300/80">
            Disabling this feature or clearing batch data never modifies the original single-image
            Scanner OCR.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onClearAllData}
            className="h-9 px-3.5 rounded-xl border border-rose-300 dark:border-rose-800 bg-white dark:bg-slate-900 text-rose-600 dark:text-rose-400 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Delete My Batches</span>
          </button>
          <button
            type="button"
            onClick={onDisableFeature}
            className="h-9 px-3.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <Power className="w-3.5 h-3.5" />
            <span>Disable Feature</span>
          </button>
        </div>
      </section>
    </div>
  );
};

function MetricTile({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-[#F8F7FC] dark:bg-slate-950 border border-[#ECE8F8] dark:border-slate-800 p-3">
      <div className="text-[10px] font-semibold text-[#77758A] dark:text-slate-400">{label}</div>
      <div className="text-base font-bold font-mono tabular-nums text-[#202033] dark:text-slate-100 mt-0.5">
        {value}
      </div>
    </div>
  );
}
