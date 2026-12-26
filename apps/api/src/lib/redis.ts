/**
 * @limra/api — Upstash Redis REST Pipeline Client + 500-Entry In-Memory LRU+TTL Fallback
 */

import { getCircuitBreaker } from "./circuit-breaker.js";

const MAX_MEMORY_ENTRIES = 500;
const REDIS_TIMEOUT_MS = 1500;

interface MemoryEntry {
  value: string;
  expiresAt: number | null;
}

const memoryCache = new Map<string, MemoryEntry>();
let cacheHits = 0;
let cacheMisses = 0;

function getRedisCredentials(): { url: string; token: string } | null {
  const url = String(process.env["UPSTASH_REDIS_REST_URL"] || "").trim().replace(/\/+$/, "");
  const token = String(process.env["UPSTASH_REDIS_REST_TOKEN"] || "").trim();
  if (!url || !token) return null;
  return { url, token };
}

export function isRedisConfigured(): boolean {
  return getRedisCredentials() !== null;
}

function lruGet(key: string): string | null {
  const entry = memoryCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt !== null && Date.now() > entry.expiresAt) {
    memoryCache.delete(key);
    return null;
  }
  // Refresh LRU recency
  memoryCache.delete(key);
  memoryCache.set(key, entry);
  return entry.value;
}

function lruSet(key: string, value: string, ttlSec?: number): void {
  if (memoryCache.has(key)) {
    memoryCache.delete(key);
  }
  while (memoryCache.size >= MAX_MEMORY_ENTRIES) {
    const oldestKey = memoryCache.keys().next().value;
    if (oldestKey !== undefined) {
      memoryCache.delete(oldestKey);
    } else {
      break;
    }
  }
  const expiresAt = ttlSec && ttlSec > 0 ? Date.now() + ttlSec * 1000 : null;
  memoryCache.set(key, { value, expiresAt });
}

export async function redisCommand<T = unknown>(
  ...commands: Array<Array<string | number>>
): Promise<Array<{ result: T | null; error?: string }> | null> {
  const creds = getRedisCredentials();
  if (!creds || commands.length === 0) return null;

  const breaker = getCircuitBreaker("upstash-redis", {
    failureThreshold: 5,
    resetTimeoutMs: 30_000,
  });

  if (breaker.getState() === "OPEN") {
    return null;
  }

  try {
    return await breaker.execute(async () => {
      const res = await fetch(`${creds.url}/pipeline`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${creds.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(commands),
        signal: AbortSignal.timeout(REDIS_TIMEOUT_MS),
      });
      if (!res.ok) {
        throw new Error(`Upstash Redis HTTP ${res.status}`);
      }
      const data = (await res.json()) as Array<{ result: T | null; error?: string }>;
      return Array.isArray(data) ? data : null;
    });
  } catch {
    return null;
  }
}

export async function cacheGet<T>(key: string): Promise<T | null> {
  if (!key) return null;

  if (isRedisConfigured()) {
    const res = await redisCommand<string>(["GET", key]);
    if (res && res[0] && !res[0].error) {
      const raw = res[0].result;
      if (raw !== null && raw !== undefined) {
        try {
          const parsed = typeof raw === "string" ? (JSON.parse(raw) as T) : (raw as T);
          cacheHits += 1;
          return parsed;
        } catch {
          // Corrupt entry
        }
      } else {
        cacheMisses += 1;
        return null;
      }
    }
  }

  const memVal = lruGet(key);
  if (memVal !== null) {
    try {
      const parsed = JSON.parse(memVal) as T;
      cacheHits += 1;
      return parsed;
    } catch {
      memoryCache.delete(key);
    }
  }

  cacheMisses += 1;
  return null;
}

export async function cacheSet<T>(key: string, val: T, ttlSec = 60): Promise<void> {
  if (!key) return;
  const serialized = JSON.stringify(val);
  lruSet(key, serialized, ttlSec);

  if (isRedisConfigured()) {
    const cmd: Array<string | number> =
      ttlSec > 0 ? ["SET", key, serialized, "EX", Math.max(1, Math.floor(ttlSec))] : ["SET", key, serialized];
    await redisCommand(cmd);
  }
}

export async function cacheDel(key: string): Promise<void> {
  if (!key) return;
  memoryCache.delete(key);
  if (isRedisConfigured()) {
    await redisCommand(["DEL", key]);
  }
}

export async function cacheInvalidate(prefix: string): Promise<void> {
  if (!prefix) return;
  for (const k of Array.from(memoryCache.keys())) {
    if (k.startsWith(prefix)) {
      memoryCache.delete(k);
    }
  }

  if (isRedisConfigured()) {
    const scanRes = await redisCommand<[string, string[]]>(["SCAN", 0, "MATCH", `${prefix}*`, "COUNT", 100]);
    const keys = scanRes?.[0]?.result?.[1];
    if (Array.isArray(keys) && keys.length > 0) {
      await redisCommand(["DEL", ...keys]);
    }
  }
}

export function getRedisStats(): {
  mode: "upstash" | "memory_lru";
  hits: number;
  misses: number;
  hitRate: number;
  size: number;
} {
  const breaker = getCircuitBreaker("upstash-redis", {
    failureThreshold: 5,
    resetTimeoutMs: 30_000,
  });
  const mode = isRedisConfigured() && breaker.getState() !== "OPEN" ? "upstash" : "memory_lru";
  const total = cacheHits + cacheMisses;
  const hitRate = total > 0 ? Math.round((cacheHits / total) * 10000) / 10000 : 0;
  return {
    mode,
    hits: cacheHits,
    misses: cacheMisses,
    hitRate,
    size: memoryCache.size,
  };
}
