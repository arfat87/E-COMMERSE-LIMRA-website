import Dexie, { type Table } from 'dexie';
import { supabase } from './supabase.js';

export type OutboxQueueName =
  | 'admin_mutations'
  | 'customer_orders'
  | 'table_rounds'
  | 'stock_mutations';

export type OutboxStatus = 'pending' | 'syncing' | 'synced' | 'failed' | 'conflict';
export type OutboxErrorType = 'NETWORK' | 'SERVER_ERROR' | 'CONFLICT' | 'VALIDATION';

export interface OutboxMutationRecord {
  id: string;
  idempotencyKey: string;
  queueName: OutboxQueueName;
  type: string;
  endpoint: string;
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  payload: unknown;
  status: OutboxStatus;
  attempts: number;
  maxAttempts: number;
  nextRetryAt: number | null;
  error: string | null;
  errorType: OutboxErrorType | null;
  createdAt: string;
  updatedAt: string;
}

export interface PosCartDraftRecord {
  id: string;
  orderType: string;
  tableNumber: number | null;
  customerName: string;
  customerPhone: string;
  deliveryFee: number;
  discountPct: number;
  notes: string;
  paymentMode: string | null;
  items: Array<Record<string, unknown>>;
  meta?: Record<string, unknown>;
  updatedAt: string;
}

export interface ReferenceCacheRecord<T = unknown> {
  key: string;
  data: T;
  expiresAt: number;
  updatedAt: string;
}

export interface PrintQueueRecord {
  id: string;
  orderId: string;
  orderNumber: string;
  type: 'BILL' | 'KOT' | 'KOT_AND_BILL';
  paperWidth: number;
  status: 'pending' | 'printing' | 'spooled' | 'hardware_confirmed' | 'printed' | 'failed' | 'cancelled';
  attempts: number;
  maxRetries: number;
  isReprint: boolean;
  roundNumber: number;
  hardwareConfirmed: boolean;
  error: string | null;
  payload: unknown;
  createdAt: string;
  updatedAt: string;
}

export class LimraPosDatabase extends Dexie {
  outboxMutations!: Table<OutboxMutationRecord, string>;
  posCartDrafts!: Table<PosCartDraftRecord, string>;
  referenceCache!: Table<ReferenceCacheRecord, string>;
  printQueue!: Table<PrintQueueRecord, string>;

  constructor(name = 'LimraPosDatabase') {
    super(name);
    this.version(1).stores({
      outboxMutations: 'id, idempotencyKey, queueName, type, status, createdAt, nextRetryAt',
      posCartDrafts: 'id, updatedAt',
      referenceCache: 'key, expiresAt, updatedAt',
      printQueue: 'id, orderId, type, status, createdAt',
    });
  }
}

const hasIndexedDb = typeof indexedDB !== 'undefined';

export const db: LimraPosDatabase | null = hasIndexedDb ? new LimraPosDatabase() : null;

const memoryFallback = {
  outbox: new Map<string, OutboxMutationRecord>(),
  drafts: new Map<string, PosCartDraftRecord>(),
  refCache: new Map<string, ReferenceCacheRecord>(),
  printQueue: new Map<string, PrintQueueRecord>(),
};

export const DEFAULT_POS_DRAFT_ID = 'active_pos_draft';
export const SENSITIVE_LOCALSTORAGE_KEYS = [
  'limra_pos_cart_draft',
  'limra_cached_staff_identity',
  'limra_cached_orders',
  'limra_intended_portal_redirect',
  'limra_print_queue',
] as const;

export function generateIdempotencyKey(prefix = 'idemp'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function generateOpId(prefix = 'op'): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

function classifyOutboxError(err: unknown): OutboxErrorType {
  const e = err as { status?: number; code?: string; message?: string } | null;
  const status = Number(e?.status || 0);
  const msg = String(e?.message || err || '').toLowerCase();
  if (status === 409 || msg.includes('already settled') || msg.includes('conflict')) {
    return 'CONFLICT';
  }
  if ((status >= 400 && status < 500) || msg.includes('forbidden') || msg.includes('validation')) {
    return 'VALIDATION';
  }
  if (status >= 500) {
    return 'SERVER_ERROR';
  }
  return 'NETWORK';
}

/**
 * Resets any orphaned `syncing` outbox mutations (interrupted mid-flight by reload/crash)
 * back to `pending` on boot so no mutation is ever stranded.
 */
export async function recoverInflightOutbox(): Promise<number> {
  const now = new Date().toISOString();
  let recovered = 0;

  if (db) {
    const inflight = await db.outboxMutations.where('status').equals('syncing').toArray();
    for (const row of inflight) {
      await db.outboxMutations.update(row.id, {
        status: 'pending',
        updatedAt: now,
      });
      recovered++;
    }
    return recovered;
  }

  for (const [id, row] of memoryFallback.outbox.entries()) {
    if (row.status === 'syncing') {
      memoryFallback.outbox.set(id, { ...row, status: 'pending', updatedAt: now });
      recovered++;
    }
  }
  return recovered;
}

export interface EnqueueMutationInput {
  id?: string;
  idempotencyKey?: string;
  queueName?: OutboxQueueName;
  type: string;
  endpoint: string;
  method?: 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  payload: unknown;
  maxAttempts?: number;
}

export async function enqueueMutation(input: EnqueueMutationInput): Promise<OutboxMutationRecord> {
  const now = new Date().toISOString();
  const record: OutboxMutationRecord = {
    id: input.id || generateOpId('mut'),
    idempotencyKey: input.idempotencyKey || generateIdempotencyKey('idemp'),
    queueName: input.queueName || 'admin_mutations',
    type: input.type,
    endpoint: input.endpoint,
    method: input.method || 'POST',
    payload: input.payload,
    status: 'pending',
    attempts: 0,
    maxAttempts: input.maxAttempts ?? 5,
    nextRetryAt: null,
    error: null,
    errorType: null,
    createdAt: now,
    updatedAt: now,
  };

  if (db) {
    await db.outboxMutations.put(record);
  } else {
    memoryFallback.outbox.set(record.id, record);
  }
  return record;
}

export async function listOutboxMutations(
  statuses?: OutboxStatus[],
): Promise<OutboxMutationRecord[]> {
  const all = db
    ? await db.outboxMutations.orderBy('createdAt').toArray()
    : Array.from(memoryFallback.outbox.values()).sort((a, b) =>
        a.createdAt.localeCompare(b.createdAt),
      );
  if (!statuses || statuses.length === 0) return all;
  const set = new Set(statuses);
  return all.filter((r) => set.has(r.status));
}

export type OutboxExecutor = (job: OutboxMutationRecord) => Promise<unknown>;

async function defaultOutboxExecutor(job: OutboxMutationRecord): Promise<unknown> {
  const base =
    (typeof import.meta !== 'undefined' && import.meta.env?.VITE_API_BASE_URL) || '';
  const cleanBase = String(base).trim().replace(/\/+$/, '');
  const url = job.endpoint.startsWith('/') ? `${cleanBase}${job.endpoint}` : job.endpoint;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Idempotency-Key': job.idempotencyKey,
  };

  try {
    const sessionRes = await supabase?.auth?.getSession?.();
    const token = sessionRes?.data?.session?.access_token;
    if (token && token.trim()) {
      headers['Authorization'] = `Bearer ${token.trim()}`;
    }
  } catch {
    // Gracefully skip if Supabase client/session is unavailable (e.g. unit-test environments)
  }

  const res = await fetch(url, {
    method: job.method,
    headers,
    body: job.payload !== undefined ? JSON.stringify(job.payload) : undefined,
  });

  const text = await res.text();
  interface OutboxResponseBody {
    success?: boolean;
    error?: { message?: string } | string;
  }
  let json: OutboxResponseBody | null = null;
  try {
    const parsed: unknown = text ? JSON.parse(text) : null;
    json = parsed && typeof parsed === 'object' ? (parsed as OutboxResponseBody) : null;
  } catch {
    json = null;
  }

  if (!res.ok || json?.success === false) {
    const errMsg =
      (typeof json?.error === 'object' ? json?.error?.message : json?.error) ||
      `HTTP ${res.status}`;
    const err = new Error(String(errMsg)) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return json;
}

export interface FlushOutboxResult {
  synced: number;
  failed: number;
  skipped: number;
}

let activeFlushPromise: Promise<FlushOutboxResult> | null = null;

export async function flushOutbox(executor?: OutboxExecutor): Promise<FlushOutboxResult> {
  if (activeFlushPromise) return activeFlushPromise;

  activeFlushPromise = (async () => {
    const exec = executor || defaultOutboxExecutor;
    const nowMs = Date.now();
    const candidates = await listOutboxMutations(['pending']);
    let synced = 0;
    let failed = 0;
    let skipped = 0;

    for (const job of candidates) {
      if (job.nextRetryAt && job.nextRetryAt > nowMs) {
        skipped++;
        continue;
      }

      const syncingStamp = new Date().toISOString();
      if (db) {
        await db.outboxMutations.update(job.id, { status: 'syncing', updatedAt: syncingStamp });
      } else {
        memoryFallback.outbox.set(job.id, { ...job, status: 'syncing', updatedAt: syncingStamp });
      }

      try {
        await exec(job);
        const doneStamp = new Date().toISOString();
        if (db) {
          await db.outboxMutations.update(job.id, {
            status: 'synced',
            error: null,
            errorType: null,
            updatedAt: doneStamp,
          });
        } else {
          memoryFallback.outbox.set(job.id, {
            ...job,
            status: 'synced',
            error: null,
            errorType: null,
            updatedAt: doneStamp,
          });
        }
        synced++;
      } catch (err) {
        const attempts = job.attempts + 1;
        const errorType = classifyOutboxError(err);
        const errMsg = err instanceof Error ? err.message : String(err || 'Sync failed');
        const isTerminal =
          errorType === 'CONFLICT' || errorType === 'VALIDATION' || attempts >= job.maxAttempts;
        const nextStatus: OutboxStatus =
          errorType === 'CONFLICT' ? 'conflict' : isTerminal ? 'failed' : 'pending';
        const backoffMs = Math.min(60_000, 1000 * 2 ** attempts);
        const nextRetryAt = nextStatus === 'pending' ? Date.now() + backoffMs : null;
        const failStamp = new Date().toISOString();

        const patch: Partial<OutboxMutationRecord> = {
          status: nextStatus,
          attempts,
          nextRetryAt,
          error: errMsg,
          errorType,
          updatedAt: failStamp,
        };
        if (db) {
          await db.outboxMutations.update(job.id, patch);
        } else {
          memoryFallback.outbox.set(job.id, { ...job, ...patch });
        }
        failed++;
      }
    }

    return { synced, failed, skipped };
  })();

  try {
    return await activeFlushPromise;
  } finally {
    activeFlushPromise = null;
  }
}

export async function saveCartDraft(
  draft: Omit<PosCartDraftRecord, 'id' | 'updatedAt'> & { id?: string; updatedAt?: string },
): Promise<PosCartDraftRecord> {
  const record: PosCartDraftRecord = {
    ...draft,
    id: draft.id || DEFAULT_POS_DRAFT_ID,
    updatedAt: draft.updatedAt || new Date().toISOString(),
  };

  if (db) {
    await db.posCartDrafts.put(record);
  } else {
    memoryFallback.drafts.set(record.id, record);
  }

  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('limra_pos_cart_draft', JSON.stringify(record));
    }
  } catch {
    // Ignore storage quota errors
  }

  return record;
}

export async function loadCartDraft(id = DEFAULT_POS_DRAFT_ID): Promise<PosCartDraftRecord | null> {
  if (db) {
    const rec = await db.posCartDrafts.get(id);
    if (rec) return rec;
  } else {
    const rec = memoryFallback.drafts.get(id);
    if (rec) return rec;
  }

  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem('limra_pos_cart_draft');
      if (raw) {
        const parsed = JSON.parse(raw) as PosCartDraftRecord;
        if (parsed && typeof parsed === 'object') return parsed;
      }
    }
  } catch {
    // Ignore malformed JSON
  }
  return null;
}

export async function clearCartDraft(id = DEFAULT_POS_DRAFT_ID): Promise<void> {
  if (db) {
    await db.posCartDrafts.delete(id);
  } else {
    memoryFallback.drafts.delete(id);
  }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem('limra_pos_cart_draft');
    }
  } catch {
    // Ignore
  }
}

export async function setReferenceCache<T>(
  key: string,
  data: T,
  ttlMs = 5 * 60 * 1000,
): Promise<ReferenceCacheRecord<T>> {
  const rec: ReferenceCacheRecord<T> = {
    key,
    data,
    expiresAt: Date.now() + ttlMs,
    updatedAt: new Date().toISOString(),
  };
  if (db) {
    await db.referenceCache.put(rec);
  } else {
    memoryFallback.refCache.set(key, rec);
  }
  return rec;
}

export async function getReferenceCache<T = unknown>(
  key: string,
  { allowStale = false }: { allowStale?: boolean } = {},
): Promise<T | null> {
  const rec = db
    ? ((await db.referenceCache.get(key)) as ReferenceCacheRecord<T> | undefined)
    : (memoryFallback.refCache.get(key) as ReferenceCacheRecord<T> | undefined);

  if (!rec) return null;
  if (!allowStale && rec.expiresAt < Date.now()) {
    return null;
  }
  return rec.data;
}

export async function enqueuePrintJob(
  job: Omit<PrintQueueRecord, 'id' | 'createdAt' | 'updatedAt' | 'attempts' | 'status' | 'hardwareConfirmed' | 'error'> & {
    id?: string;
  },
): Promise<PrintQueueRecord> {
  const now = new Date().toISOString();
  const record: PrintQueueRecord = {
    ...job,
    id: job.id || `print-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    status: 'pending',
    attempts: 0,
    hardwareConfirmed: false,
    error: null,
    createdAt: now,
    updatedAt: now,
  };
  if (db) {
    await db.printQueue.put(record);
  } else {
    memoryFallback.printQueue.set(record.id, record);
  }
  return record;
}

export async function updatePrintJob(
  id: string,
  patch: Partial<PrintQueueRecord>,
): Promise<void> {
  const updatedAt = new Date().toISOString();
  if (db) {
    await db.printQueue.update(id, { ...patch, updatedAt });
  } else {
    const existing = memoryFallback.printQueue.get(id);
    if (existing) {
      memoryFallback.printQueue.set(id, { ...existing, ...patch, updatedAt });
    }
  }
}

export async function listPrintJobs(): Promise<PrintQueueRecord[]> {
  if (db) {
    return await db.printQueue.orderBy('createdAt').reverse().toArray();
  }
  return Array.from(memoryFallback.printQueue.values()).sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt),
  );
}

/**
 * Purges sensitive cached staff identity, active POS cart drafts, and local queues on logout.
 */
export async function clearSensitiveData(): Promise<void> {
  if (db) {
    await Promise.all([
      db.posCartDrafts.clear(),
      db.outboxMutations.clear(),
      db.printQueue.clear(),
      db.referenceCache.clear(),
    ]);
  }
  memoryFallback.outbox.clear();
  memoryFallback.drafts.clear();
  memoryFallback.refCache.clear();
  memoryFallback.printQueue.clear();

  try {
    if (typeof localStorage !== 'undefined') {
      for (const k of SENSITIVE_LOCALSTORAGE_KEYS) {
        localStorage.removeItem(k);
      }
    }
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem('limra_intended_portal_redirect');
    }
  } catch {
    // Ignore storage access errors
  }
}
