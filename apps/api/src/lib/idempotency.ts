/**
 * @limra/api — Route-Scoped Idempotency Lock (Redis NX EX -> Postgres -> In-Memory Fallback)
 */

import crypto from "node:crypto";
import { isRedisConfigured, redisCommand } from "./redis.js";
import { supabase } from "./supabase.js";

export interface IdempotencyRecord {
  route: string;
  key: string;
  requestHash: string | null;
  status: "locked" | "completed";
  statusCode?: number;
  responseBody?: unknown;
  expiresAtMs: number;
}

export type AcquireIdempotencyResult =
  | { status: "acquired" }
  | { status: "replay"; statusCode: number; responseBody: unknown }
  | { status: "conflict"; code: "IDEMPOTENCY_CONFLICT" | "IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD"; message: string };

const memoryLocks = new Map<string, IdempotencyRecord>();

function compositeKey(route: string, key: string): string {
  return `${route}:${key}`;
}

export function hashIdempotencyPayload(payload: unknown): string {
  try {
    const json = typeof payload === "string" ? payload : JSON.stringify(payload ?? {});
    return crypto.createHash("sha256").update(json).digest("hex");
  } catch {
    return crypto.createHash("sha256").update(String(payload ?? "")).digest("hex");
  }
}

function cleanupExpiredMemory(): void {
  const now = Date.now();
  for (const [k, v] of memoryLocks.entries()) {
    if (now > v.expiresAtMs) memoryLocks.delete(k);
  }
}

export async function acquireIdempotencyLock(opts: {
  key: string;
  route: string;
  requestHash?: string | null;
  ttlSec?: number;
}): Promise<AcquireIdempotencyResult> {
  const route = String(opts.route || "").trim();
  const key = String(opts.key || "").trim();
  const requestHash = opts.requestHash ?? null;
  const ttlSec = Math.max(10, opts.ttlSec ?? 86400);
  const scoped = compositeKey(route, key);
  const nowMs = Date.now();
  const expiresAtMs = nowMs + ttlSec * 1000;
  const expiresAtIso = new Date(expiresAtMs).toISOString();

  cleanupExpiredMemory();

  // 1. Check in-memory map synchronously BEFORE any await (prevents concurrent race in same process)
  const memExisting = memoryLocks.get(scoped);
  if (memExisting && memExisting.expiresAtMs > nowMs) {
    if (memExisting.requestHash && requestHash && memExisting.requestHash !== requestHash) {
      return {
        status: "conflict",
        code: "IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD",
        message: "Idempotency key was already used with a different request payload.",
      };
    }
    if (memExisting.status === "completed") {
      return {
        status: "replay",
        statusCode: memExisting.statusCode ?? 200,
        responseBody: memExisting.responseBody,
      };
    }
    return {
      status: "conflict",
      code: "IDEMPOTENCY_CONFLICT",
      message: "A request with this X-Idempotency-Key is currently in progress.",
    };
  }

  // Synchronously reserve local lock before any async Redis / Supabase I/O
  const localLock: IdempotencyRecord = {
    route,
    key,
    requestHash,
    status: "locked",
    expiresAtMs,
  };
  memoryLocks.set(scoped, localLock);

  let acquired = false;
  try {
    // 2. Redis fast path (when configured)
    if (isRedisConfigured()) {
      const redisKey = `idem:${scoped}`;
      const initialVal = JSON.stringify({
        status: "locked",
        requestHash,
        lockedAt: nowMs,
      });
      const setRes = await redisCommand<string>(["SET", redisKey, initialVal, "NX", "EX", ttlSec]);
      if (setRes && setRes[0]) {
        if (setRes[0].result === "OK") {
          acquired = true;
          return { status: "acquired" };
        }

        const getRes = await redisCommand<string>(["GET", redisKey]);
        const rawExisting = getRes?.[0]?.result;
        if (typeof rawExisting === "string") {
          try {
            const parsed = JSON.parse(rawExisting) as {
              status?: string;
              requestHash?: string | null;
              statusCode?: number;
              responseBody?: unknown;
            };
            if (parsed.requestHash && requestHash && parsed.requestHash !== requestHash) {
              return {
                status: "conflict",
                code: "IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD",
                message: "Idempotency key was already used with a different request payload.",
              };
            }
            if (parsed.status === "completed") {
              memoryLocks.set(scoped, {
                route,
                key,
                requestHash: parsed.requestHash ?? requestHash,
                status: "completed",
                statusCode: parsed.statusCode ?? 200,
                responseBody: parsed.responseBody,
                expiresAtMs,
              });
              return {
                status: "replay",
                statusCode: parsed.statusCode ?? 200,
                responseBody: parsed.responseBody,
              };
            }
            return {
              status: "conflict",
              code: "IDEMPOTENCY_CONFLICT",
              message: "A request with this X-Idempotency-Key is currently in progress.",
            };
          } catch {
            // Fall through
          }
        }
      }
    }

    // 3. Check DB public.idempotency_keys
    try {
      const { data: existingRow, error: selErr } = await supabase
        .from("idempotency_keys")
        .select("*")
        .eq("route", route)
        .eq("key", key)
        .maybeSingle();

      if (!selErr && existingRow) {
        const rec = existingRow as Record<string, unknown>;
        const expMs = rec["expires_at"] ? new Date(String(rec["expires_at"])).getTime() : 0;
        if (expMs > nowMs) {
          const storedHash = rec["request_hash"] ? String(rec["request_hash"]) : null;
          if (storedHash && requestHash && storedHash !== requestHash) {
            return {
              status: "conflict",
              code: "IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD",
              message: "Idempotency key was already used with a different request payload.",
            };
          }
          if (rec["status_code"] !== null && rec["status_code"] !== undefined) {
            const statusCode = Number(rec["status_code"]) || 200;
            const responseBody = rec["response_body"];
            memoryLocks.set(scoped, {
              route,
              key,
              requestHash: storedHash ?? requestHash,
              status: "completed",
              statusCode,
              responseBody,
              expiresAtMs: expMs,
            });
            return {
              status: "replay",
              statusCode,
              responseBody,
            };
          }
          return {
            status: "conflict",
            code: "IDEMPOTENCY_CONFLICT",
            message: "A request with this X-Idempotency-Key is currently in progress.",
          };
        }

        // Expired row: remove before inserting fresh lock
        await supabase.from("idempotency_keys").delete().eq("route", route).eq("key", key);
      }

      if (!selErr) {
        const { error: insErr } = await supabase.from("idempotency_keys").insert({
          route,
          key,
          request_hash: requestHash,
          status_code: null,
          response_body: null,
          locked_at: new Date(nowMs).toISOString(),
          expires_at: expiresAtIso,
        });

        if (insErr && String(insErr.code || "") === "23505") {
          return {
            status: "conflict",
            code: "IDEMPOTENCY_CONFLICT",
            message: "A concurrent request with this X-Idempotency-Key is already in progress.",
          };
        }
      }
    } catch {
      // Graceful fallback to memoryLocks
    }

    acquired = true;
    return { status: "acquired" };
  } finally {
    if (!acquired && memoryLocks.get(scoped) === localLock) {
      memoryLocks.delete(scoped);
    }
  }
}

export async function completeIdempotencyLock(opts: {
  key: string;
  route: string;
  statusCode: number;
  responseBody: unknown;
  requestHash?: string | null;
  ttlSec?: number;
}): Promise<void> {
  const route = String(opts.route || "").trim();
  const key = String(opts.key || "").trim();
  const scoped = compositeKey(route, key);
  const ttlSec = Math.max(10, opts.ttlSec ?? 86400);
  const existing = memoryLocks.get(scoped);
  const requestHash = opts.requestHash ?? existing?.requestHash ?? null;

  memoryLocks.set(scoped, {
    route,
    key,
    requestHash,
    status: "completed",
    statusCode: opts.statusCode,
    responseBody: opts.responseBody,
    expiresAtMs: Date.now() + ttlSec * 1000,
  });

  if (isRedisConfigured()) {
    await redisCommand([
      "SET",
      `idem:${scoped}`,
      JSON.stringify({
        status: "completed",
        requestHash,
        statusCode: opts.statusCode,
        responseBody: opts.responseBody,
      }),
      "EX",
      ttlSec,
    ]);
  }

  try {
    await supabase
      .from("idempotency_keys")
      .update({
        status_code: opts.statusCode,
        response_body: opts.responseBody,
      })
      .eq("route", route)
      .eq("key", key);
  } catch {
    // Non-fatal
  }
}

export async function releaseIdempotencyLock(opts: {
  key: string;
  route: string;
}): Promise<void> {
  const route = String(opts.route || "").trim();
  const key = String(opts.key || "").trim();
  const scoped = compositeKey(route, key);

  memoryLocks.delete(scoped);

  if (isRedisConfigured()) {
    await redisCommand(["DEL", `idem:${scoped}`]);
  }

  try {
    await supabase.from("idempotency_keys").delete().eq("route", route).eq("key", key);
  } catch {
    // Non-fatal
  }
}

export function clearMemoryIdempotencyLocks(): void {
  memoryLocks.clear();
}
