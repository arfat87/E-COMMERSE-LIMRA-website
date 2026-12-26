/**
 * @limra/api — Durable Background Job Queue (public.background_jobs + In-Memory Fallback)
 */

import crypto from "node:crypto";
import { checkAndTriggerLowStockAlerts } from "./alert-engine.js";
import { getCircuitBreaker } from "./circuit-breaker.js";
import { logError, logInfo } from "./logger.js";
import { sendEmail } from "./mailer.js";
import { isMissingSchemaError, supabase } from "./supabase.js";

export type BackgroundJobType =
  | "email_alert"
  | "low_stock_digest"
  | "sheets_sync"
  | "webhook_dispatch"
  | (string & {});

export interface BackgroundJobRecord {
  id: string;
  job_type: string;
  payload: Record<string, unknown>;
  status: "pending" | "processing" | "completed" | "failed";
  attempts: number;
  max_attempts: number;
  last_error: string | null;
  run_after: string;
  locked_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

const memoryJobQueue = new Map<string, BackgroundJobRecord>();

export async function enqueueBackgroundJob(opts: {
  jobType: BackgroundJobType;
  payload?: Record<string, unknown>;
  runAfter?: string | Date;
  maxAttempts?: number;
}): Promise<{ id: string; storedIn: "db" | "memory" }> {
  const id = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  const runAfterIso =
    opts.runAfter instanceof Date
      ? opts.runAfter.toISOString()
      : opts.runAfter
        ? new Date(opts.runAfter).toISOString()
        : nowIso;

  const record: BackgroundJobRecord = {
    id,
    job_type: String(opts.jobType || "webhook_dispatch"),
    payload: opts.payload && typeof opts.payload === "object" ? opts.payload : {},
    status: "pending",
    attempts: 0,
    max_attempts: Math.max(1, Math.min(20, opts.maxAttempts ?? 5)),
    last_error: null,
    run_after: runAfterIso,
    locked_at: null,
    completed_at: null,
    created_at: nowIso,
    updated_at: nowIso,
  };

  try {
    const { error } = await supabase.from("background_jobs").insert([record]);
    if (!error) {
      return { id, storedIn: "db" };
    }
    if (!isMissingSchemaError(error)) {
      logWarnSafe("Background job DB insert fallback to memory", error.message);
    }
  } catch {
    // Fallback to memory
  }

  memoryJobQueue.set(id, record);
  return { id, storedIn: "memory" };
}

function logWarnSafe(msg: string, detail?: string): void {
  logInfo(msg, detail ? { meta: { detail } } : {});
}

async function executeJob(job: BackgroundJobRecord): Promise<void> {
  const type = job.job_type;
  const p = job.payload || {};

  if (type === "email_alert") {
    const breaker = getCircuitBreaker("resend-mailer", {
      failureThreshold: 5,
      resetTimeoutMs: 30_000,
    });
    await breaker.execute(async () => {
      const res = await sendEmail({
        to: p["to"],
        subject: String(p["subject"] || "LIMRA Alert"),
        html: String(p["html"] || "<p>LIMRA Operations Alert</p>"),
        text: p["text"] ? String(p["text"]) : undefined,
        eventType: String(p["eventType"] || "background_alert"),
        referenceId: p["referenceId"] ? String(p["referenceId"]) : job.id,
      });
      if (!res.success && !res.skipped) {
        throw new Error(res.error || "Email alert send failed");
      }
    });
    return;
  }

  if (type === "low_stock_digest") {
    const itemKeys = Array.isArray(p["items"]) ? p["items"].map(String) : null;
    await checkAndTriggerLowStockAlerts(itemKeys, {
      force: Boolean(p["force"]),
      triggerSource: String(p["triggerSource"] || "Background Job Queue"),
    });
    return;
  }

  if (type === "sheets_sync") {
    const webhookUrl = String(p["webhookUrl"] || process.env["GOOGLE_SHEETS_WEBHOOK_URL"] || "").trim();
    if (!webhookUrl) return;
    const breaker = getCircuitBreaker("sheets-sync", {
      failureThreshold: 5,
      resetTimeoutMs: 30_000,
    });
    await breaker.execute(async () => {
      const res = await fetch(webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(p["data"] ?? p),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) {
        throw new Error(`Sheets sync HTTP ${res.status}`);
      }
    });
    return;
  }

  if (type === "webhook_dispatch") {
    const targetUrl = String(p["url"] || "").trim();
    if (!targetUrl) return;
    const breaker = getCircuitBreaker("webhook-dispatch", {
      failureThreshold: 5,
      resetTimeoutMs: 30_000,
    });
    await breaker.execute(async () => {
      const res = await fetch(targetUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(p["headers"] && typeof p["headers"] === "object"
            ? (p["headers"] as Record<string, string>)
            : {}),
        },
        body: JSON.stringify(p["body"] ?? p["data"] ?? {}),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) {
        throw new Error(`Webhook dispatch HTTP ${res.status}`);
      }
    });
    return;
  }
}

export async function processPendingBackgroundJobs(opts: {
  limit?: number;
} = {}): Promise<{
  processed: number;
  completed: number;
  failed: number;
  requeued: number;
}> {
  const limit = Math.max(1, Math.min(100, opts.limit ?? 20));
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  let dbJobs: BackgroundJobRecord[] = [];
  let dbAvailable = true;

  try {
    const { data, error } = await supabase
      .from("background_jobs")
      .select("*")
      .eq("status", "pending")
      .lte("run_after", nowIso)
      .order("run_after", { ascending: true })
      .limit(limit);

    if (error) {
      dbAvailable = false;
    } else if (Array.isArray(data)) {
      dbJobs = data as BackgroundJobRecord[];
    }
  } catch {
    dbAvailable = false;
  }

  const memJobs = Array.from(memoryJobQueue.values())
    .filter((j) => j.status === "pending" && new Date(j.run_after).getTime() <= nowMs)
    .sort((a, b) => a.run_after.localeCompare(b.run_after))
    .slice(0, limit);

  const candidates = [...dbJobs, ...memJobs].slice(0, limit);

  let processed = 0;
  let completed = 0;
  let failed = 0;
  let requeued = 0;

  for (const job of candidates) {
    const fromMemory = memoryJobQueue.has(job.id);
    const nextAttempts = (Number(job.attempts) || 0) + 1;
    const stampIso = new Date().toISOString();

    if (fromMemory) {
      memoryJobQueue.set(job.id, {
        ...job,
        status: "processing",
        attempts: nextAttempts,
        locked_at: stampIso,
        updated_at: stampIso,
      });
    } else if (dbAvailable) {
      await supabase
        .from("background_jobs")
        .update({
          status: "processing",
          attempts: nextAttempts,
          locked_at: stampIso,
          updated_at: stampIso,
        })
        .eq("id", job.id);
    }

    processed += 1;
    try {
      await executeJob(job);
      const doneIso = new Date().toISOString();
      completed += 1;

      if (fromMemory) {
        memoryJobQueue.set(job.id, {
          ...job,
          status: "completed",
          attempts: nextAttempts,
          completed_at: doneIso,
          updated_at: doneIso,
        });
      } else if (dbAvailable) {
        await supabase
          .from("background_jobs")
          .update({
            status: "completed",
            completed_at: doneIso,
            updated_at: doneIso,
          })
          .eq("id", job.id);
      }
      logInfo("Background job completed", {
        meta: { jobId: job.id, jobType: job.job_type, attempts: nextAttempts },
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const maxAttempts = Number(job.max_attempts) || 5;
      const exhausted = nextAttempts >= maxAttempts;
      const nextStatus: "failed" | "pending" = exhausted ? "failed" : "pending";
      const backoffSec = Math.min(300, Math.pow(2, nextAttempts) * 5);
      const retryAfterIso = new Date(Date.now() + backoffSec * 1000).toISOString();
      const errIso = new Date().toISOString();

      if (exhausted) failed += 1;
      else requeued += 1;

      if (fromMemory) {
        memoryJobQueue.set(job.id, {
          ...job,
          status: nextStatus,
          attempts: nextAttempts,
          last_error: errMsg.slice(0, 500),
          run_after: exhausted ? job.run_after : retryAfterIso,
          locked_at: null,
          updated_at: errIso,
        });
      } else if (dbAvailable) {
        await supabase
          .from("background_jobs")
          .update({
            status: nextStatus,
            last_error: errMsg.slice(0, 500),
            run_after: exhausted ? job.run_after : retryAfterIso,
            locked_at: null,
            updated_at: errIso,
          })
          .eq("id", job.id);
      }

      logError("Background job execution error", {
        meta: { jobId: job.id, jobType: job.job_type, attempts: nextAttempts, error: errMsg },
      });
    }
  }

  return { processed, completed, failed, requeued };
}

export function clearMemoryBackgroundJobs(): void {
  memoryJobQueue.clear();
}
