/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

const FEATURE_FLAG_STORAGE_KEY = 'capybara_batch_ocr_enabled';

/**
 * Isolated feature flag for the Multiple-Question OCR Generator.
 * Default is FALSE (disabled until explicitly opted in or enabled via VITE_ENABLE_BATCH_OCR=true).
 * Original single-image OCR never reads this flag.
 */
export function isBatchOcrEnabled(): boolean {
  try {
    const stored = typeof window !== 'undefined' ? window.localStorage.getItem(FEATURE_FLAG_STORAGE_KEY) : null;
    if (stored === 'true') return true;
    if (stored === 'false') return false;
  } catch {
    // ignore storage restriction
  }
  try {
    return import.meta.env?.VITE_ENABLE_BATCH_OCR === 'true';
  } catch {
    return false;
  }
}

export function setBatchOcrEnabled(enabled: boolean): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(FEATURE_FLAG_STORAGE_KEY, enabled ? 'true' : 'false');
    }
  } catch {
    // ignore storage restriction
  }
}

export function getBatchOcrFlagKey(): string {
  return FEATURE_FLAG_STORAGE_KEY;
}
