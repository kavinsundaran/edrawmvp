/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  type BatchExtractionPayload,
  type BatchOcrRecord,
  type BatchSettings,
  type EngineeringCheck,
  type FieldDisagreement,
} from '../../types/batchOcr.ts';
import { revalidateRecord } from './schemaValidator.ts';

export interface ExtractResponsePayload {
  ok: boolean;
  provider: BatchOcrRecord['processing']['provider'];
  secondary_provider: BatchOcrRecord['processing']['secondary_provider'];
  secondary_triggered?: boolean;
  secondary_reasons?: string[];
  model: string | null;
  latency_ms: number;
  extraction?: BatchExtractionPayload;
  engineering_checks?: EngineeringCheck[];
  field_disagreements?: FieldDisagreement[];
  warnings?: string[];
  error_code?: string;
  error_message?: string;
}

export type ExtractExecutor = (
  record: BatchOcrRecord,
  settings: BatchSettings,
  signal: AbortSignal
) => Promise<ExtractResponsePayload>;

export interface QueueCallbacks {
  onRecordUpdate: (record: BatchOcrRecord) => void | Promise<void>;
  onJobStateChange?: (state: 'running' | 'paused' | 'cancelled' | 'completed') => void;
}

const RETRYABLE_ERROR_CODES = new Set([
  'TIMEOUT',
  'RATE_LIMIT',
  'NETWORK_ERROR',
  'PROVIDER_ERROR',
  'INTERNAL_ERROR',
  'TESSERACT_ERROR',
]);

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (ms <= 0 || signal?.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true }
    );
  });
}

/**
 * Isolated concurrent job queue with:
 * - bounded concurrency (1–5)
 * - rate-limit interval pacing
 * - per-question AbortController timeout
 * - bounded exponential backoff retries on retryable failures
 * - pause / resume / cancel / single-record retry
 * - guaranteed invariant preservation (never silently drops or duplicates a record)
 */
export class BatchOcrJobQueue {
  private paused = false;
  private cancelled = false;
  private activeControllers = new Map<string, AbortController>();
  private lastDispatchAt = 0;

  pause() {
    this.paused = true;
  }

  resume() {
    this.paused = false;
  }

  cancel() {
    this.cancelled = true;
    this.paused = false;
    for (const ctrl of this.activeControllers.values()) {
      ctrl.abort();
    }
    this.activeControllers.clear();
  }

  isPaused(): boolean {
    return this.paused;
  }

  isCancelled(): boolean {
    return this.cancelled;
  }

  async run(
    initialRecords: BatchOcrRecord[],
    settings: BatchSettings,
    executor: ExtractExecutor,
    callbacks: QueueCallbacks
  ): Promise<BatchOcrRecord[]> {
    this.paused = false;
    this.cancelled = false;
    callbacks.onJobStateChange?.('running');

    // Clone map so updates stay isolated and keyed strictly by question_id
    const recordsMap = new Map<string, BatchOcrRecord>();
    const pendingIds: string[] = [];

    for (const r of initialRecords) {
      recordsMap.set(r.question_id, { ...r });
      if (r.processing.status === 'queued' || r.processing.status === 'processing') {
        pendingIds.push(r.question_id);
      }
    }

    const concurrency = Math.max(1, Math.min(5, Math.floor(settings.concurrency || 2)));
    let cursor = 0;

    const getNextId = (): string | null => {
      if (cursor >= pendingIds.length) return null;
      return pendingIds[cursor++];
    };

    const workerLoop = async () => {
      while (!this.cancelled) {
        while (this.paused && !this.cancelled) {
          callbacks.onJobStateChange?.('paused');
          await sleep(180);
        }
        if (this.cancelled) break;

        const qId = getNextId();
        if (!qId) break;

        // Global dispatch pacing for rate limits
        const minInterval = Math.max(0, settings.min_interval_ms || 0);
        const now = Date.now();
        const waitMs = this.lastDispatchAt + minInterval - now;
        if (waitMs > 0) {
          await sleep(waitMs);
        }
        this.lastDispatchAt = Date.now();
        if (this.cancelled) break;

        const current = recordsMap.get(qId);
        if (!current) continue;

        const updated = await this.processSingleWithRetry(current, settings, executor, callbacks);
        recordsMap.set(qId, updated);
      }
    };

    const workers = Array.from({ length: Math.min(concurrency, Math.max(1, pendingIds.length)) }, () =>
      workerLoop()
    );
    await Promise.all(workers);

    if (this.cancelled) {
      // Mark any still-queued or processing items as cancelled cleanly
      for (const qId of pendingIds) {
        const rec = recordsMap.get(qId);
        if (rec && (rec.processing.status === 'queued' || rec.processing.status === 'processing')) {
          const cancelledRec: BatchOcrRecord = {
            ...rec,
            processing: {
              ...rec.processing,
              status: 'cancelled',
              error_code: 'CANCELLED',
              error_message: 'Cancelled by user before completion.',
              completed_at: new Date().toISOString(),
            },
            validation: {
              ...rec.validation,
              overall_status: 'failed',
            },
            updated_at: new Date().toISOString(),
          };
          recordsMap.set(qId, cancelledRec);
          await callbacks.onRecordUpdate(cancelledRec);
        }
      }
      callbacks.onJobStateChange?.('cancelled');
    } else {
      callbacks.onJobStateChange?.('completed');
    }

    return initialRecords.map((r) => recordsMap.get(r.question_id) || r);
  }

  private async processSingleWithRetry(
    record: BatchOcrRecord,
    settings: BatchSettings,
    executor: ExtractExecutor,
    callbacks: QueueCallbacks
  ): Promise<BatchOcrRecord> {
    const maxAttempts = Math.max(1, (settings.max_retries ?? 2) + 1);
    let working = { ...record };

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (this.cancelled) break;

      const startedAt = new Date().toISOString();
      working = {
        ...working,
        processing: {
          ...working.processing,
          status: 'processing',
          attempt_count: attempt,
          max_attempts: maxAttempts,
          provider: settings.primary_provider,
          secondary_provider:
            settings.operating_mode === 'accuracy' ? settings.secondary_provider : null,
          operating_mode: settings.operating_mode,
          started_at: startedAt,
          error_code: null,
          error_message: null,
        },
        validation: {
          ...working.validation,
          overall_status: 'processing',
        },
        updated_at: startedAt,
      };
      await callbacks.onRecordUpdate(working);

      const ctrl = new AbortController();
      this.activeControllers.set(working.question_id, ctrl);
      const timeoutTimer = setTimeout(() => ctrl.abort(), Math.max(3000, settings.timeout_ms || 30000));

      let res: ExtractResponsePayload;
      try {
        res = await executor(working, settings, ctrl.signal);
      } catch (err: any) {
        const aborted = ctrl.signal.aborted;
        res = {
          ok: false,
          provider: settings.primary_provider,
          secondary_provider: null,
          model: null,
          latency_ms: 0,
          error_code: this.cancelled ? 'CANCELLED' : aborted ? 'TIMEOUT' : 'NETWORK_ERROR',
          error_message: this.cancelled
            ? 'Cancelled by user.'
            : aborted
            ? `Request timed out after ${settings.timeout_ms}ms.`
            : err?.message || 'Network error calling batch OCR API.',
        };
      } finally {
        clearTimeout(timeoutTimer);
        this.activeControllers.delete(working.question_id);
      }

      if (this.cancelled || res.error_code === 'CANCELLED') {
        const cancelledRec: BatchOcrRecord = {
          ...working,
          processing: {
            ...working.processing,
            status: 'cancelled',
            error_code: 'CANCELLED',
            error_message: 'Cancelled by user.',
            completed_at: new Date().toISOString(),
          },
          validation: { ...working.validation, overall_status: 'failed' },
          updated_at: new Date().toISOString(),
        };
        await callbacks.onRecordUpdate(cancelledRec);
        return cancelledRec;
      }

      if (res.ok && res.extraction) {
        const completedAt = new Date().toISOString();
        const rawCompleted: BatchOcrRecord = {
          ...working,
          extraction: res.extraction,
          validation: {
            ...working.validation,
            field_disagreements: res.field_disagreements || [],
          },
          processing: {
            ...working.processing,
            status: 'completed',
            provider: res.provider,
            secondary_provider: res.secondary_provider,
            model: res.model,
            latency_ms: res.latency_ms,
            error_code: null,
            error_message: null,
            completed_at: completedAt,
          },
          review: {
            ...working.review,
            original_model_snapshot: structuredClone(res.extraction),
          },
          updated_at: completedAt,
        };
        const validated = revalidateRecord(rawCompleted, settings.review_thresholds);
        await callbacks.onRecordUpdate(validated);
        return validated;
      }

      const retryable = Boolean(res.error_code && RETRYABLE_ERROR_CODES.has(res.error_code));
      const hasMoreAttempts = attempt < maxAttempts;

      if (retryable && hasMoreAttempts && !this.cancelled) {
        const backoffMs = Math.round((settings.base_backoff_ms || 800) * Math.pow(2, attempt - 1));
        await sleep(backoffMs);
        continue;
      }

      const failedAt = new Date().toISOString();
      const failedRec: BatchOcrRecord = {
        ...working,
        processing: {
          ...working.processing,
          status: 'failed',
          provider: res.provider,
          model: res.model,
          latency_ms: res.latency_ms,
          error_code: res.error_code || 'EXTRACTION_FAILED',
          error_message: res.error_message || 'Extraction failed.',
          completed_at: failedAt,
        },
        validation: {
          ...working.validation,
          overall_status: 'failed',
        },
        review: {
          ...working.review,
          required: true,
        },
        updated_at: failedAt,
      };
      await callbacks.onRecordUpdate(failedRec);
      return failedRec;
    }

    return working;
  }
}
