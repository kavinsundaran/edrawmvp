/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  type BatchJob,
  type BatchOcrRecord,
  type GroundTruthAnnotation,
} from '../../types/batchOcr.ts';

const DB_NAME = 'capybara_batch_ocr_v1';
const DB_VERSION = 1;

const STORE_BATCHES = 'batches';
const STORE_RECORDS = 'records';
const STORE_IMAGES = 'images';
const STORE_GROUND_TRUTH = 'ground_truth';

interface StoredImageEntry {
  key: string; // `${owner_uid}:${batch_id}:${question_id}`
  owner_uid: string;
  batch_id: string;
  question_id: string;
  original_data_url: string;
  mime_type: string;
  updated_at: string;
}

interface StoredRecordEntry extends BatchOcrRecord {
  key: string;
}

interface StoredGroundTruthEntry extends GroundTruthAnnotation {
  key: string;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB is not available in this environment.'));
  }
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_BATCHES)) {
        const bs = db.createObjectStore(STORE_BATCHES, { keyPath: 'batch_id' });
        bs.createIndex('owner_uid', 'owner_uid', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_RECORDS)) {
        const rs = db.createObjectStore(STORE_RECORDS, { keyPath: 'key' });
        rs.createIndex('owner_batch', ['owner_uid', 'batch_id'], { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_IMAGES)) {
        const is = db.createObjectStore(STORE_IMAGES, { keyPath: 'key' });
        is.createIndex('owner_batch', ['owner_uid', 'batch_id'], { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_GROUND_TRUTH)) {
        const gs = db.createObjectStore(STORE_GROUND_TRUTH, { keyPath: 'key' });
        gs.createIndex('owner_batch', ['owner_uid', 'batch_id'], { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB.'));
  });
  return dbPromise;
}

export function makeCompositeKey(ownerUid: string, batchId: string, questionId: string): string {
  return `${ownerUid}:${batchId}:${questionId}`;
}

export async function saveBatchJob(job: BatchJob): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_BATCHES, 'readwrite');
    tx.objectStore(STORE_BATCHES).put(job);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function listBatchJobs(ownerUid: string): Promise<BatchJob[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_BATCHES, 'readonly');
    const idx = tx.objectStore(STORE_BATCHES).index('owner_uid');
    const req = idx.getAll(ownerUid);
    req.onsuccess = () => {
      const items = (req.result as BatchJob[]).sort((a, b) =>
        b.updated_at.localeCompare(a.updated_at)
      );
      resolve(items);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function upsertBatchRecord(record: BatchOcrRecord): Promise<void> {
  const db = await openDb();
  const entry: StoredRecordEntry = {
    ...record,
    key: makeCompositeKey(record.owner_uid, record.batch_id, record.question_id),
  };
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_RECORDS, 'readwrite');
    tx.objectStore(STORE_RECORDS).put(entry);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function listBatchRecords(ownerUid: string, batchId: string): Promise<BatchOcrRecord[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_RECORDS, 'readonly');
    const idx = tx.objectStore(STORE_RECORDS).index('owner_batch');
    const req = idx.getAll([ownerUid, batchId]);
    req.onsuccess = () => {
      const items = (req.result as StoredRecordEntry[])
        .map(({ key: _k, ...rest }) => rest as BatchOcrRecord)
        .sort((a, b) => a.question_id.localeCompare(b.question_id));
      resolve(items);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function saveOriginalImage(
  ownerUid: string,
  batchId: string,
  questionId: string,
  dataUrl: string,
  mimeType: string
): Promise<void> {
  const db = await openDb();
  const entry: StoredImageEntry = {
    key: makeCompositeKey(ownerUid, batchId, questionId),
    owner_uid: ownerUid,
    batch_id: batchId,
    question_id: questionId,
    original_data_url: dataUrl,
    mime_type: mimeType,
    updated_at: new Date().toISOString(),
  };
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_IMAGES, 'readwrite');
    tx.objectStore(STORE_IMAGES).put(entry);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadBatchImagesMap(
  ownerUid: string,
  batchId: string
): Promise<Record<string, string>> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_IMAGES, 'readonly');
    const idx = tx.objectStore(STORE_IMAGES).index('owner_batch');
    const req = idx.getAll([ownerUid, batchId]);
    req.onsuccess = () => {
      const map: Record<string, string> = {};
      for (const item of req.result as StoredImageEntry[]) {
        map[item.question_id] = item.original_data_url;
      }
      resolve(map);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function saveGroundTruth(annotation: GroundTruthAnnotation): Promise<void> {
  const db = await openDb();
  const entry: StoredGroundTruthEntry = {
    ...annotation,
    key: makeCompositeKey(annotation.owner_uid, annotation.batch_id, annotation.question_id),
  };
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_GROUND_TRUTH, 'readwrite');
    tx.objectStore(STORE_GROUND_TRUTH).put(entry);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function listGroundTruth(
  ownerUid: string,
  batchId: string
): Promise<GroundTruthAnnotation[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_GROUND_TRUTH, 'readonly');
    const idx = tx.objectStore(STORE_GROUND_TRUTH).index('owner_batch');
    const req = idx.getAll([ownerUid, batchId]);
    req.onsuccess = () => {
      const items = (req.result as StoredGroundTruthEntry[]).map(
        ({ key: _k, ...rest }) => rest as GroundTruthAnnotation
      );
      resolve(items);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function deleteBatchJobAndData(ownerUid: string, batchId: string): Promise<void> {
  const db = await openDb();
  const records = await listBatchRecords(ownerUid, batchId);
  const images = await loadBatchImagesMap(ownerUid, batchId);
  const gts = await listGroundTruth(ownerUid, batchId);

  return new Promise((resolve, reject) => {
    const tx = db.transaction(
      [STORE_BATCHES, STORE_RECORDS, STORE_IMAGES, STORE_GROUND_TRUTH],
      'readwrite'
    );
    tx.objectStore(STORE_BATCHES).delete(batchId);
    for (const r of records) {
      tx.objectStore(STORE_RECORDS).delete(makeCompositeKey(ownerUid, batchId, r.question_id));
    }
    for (const qId of Object.keys(images)) {
      tx.objectStore(STORE_IMAGES).delete(makeCompositeKey(ownerUid, batchId, qId));
    }
    for (const g of gts) {
      tx.objectStore(STORE_GROUND_TRUTH).delete(makeCompositeKey(ownerUid, batchId, g.question_id));
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function pruneExpiredBatches(ownerUid: string, retentionDays: number): Promise<number> {
  if (!retentionDays || retentionDays <= 0) return 0;
  const jobs = await listBatchJobs(ownerUid);
  const cutoffMs = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
  let pruned = 0;
  for (const job of jobs) {
    const updatedMs = Date.parse(job.updated_at);
    if (Number.isFinite(updatedMs) && updatedMs < cutoffMs) {
      await deleteBatchJobAndData(ownerUid, job.batch_id);
      pruned++;
    }
  }
  return pruned;
}

export async function clearAllUserBatchData(ownerUid: string): Promise<void> {
  const jobs = await listBatchJobs(ownerUid);
  for (const job of jobs) {
    await deleteBatchJobAndData(ownerUid, job.batch_id);
  }
}
