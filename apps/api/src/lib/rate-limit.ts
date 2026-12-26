/**
 * @limra/api — In-Memory Sliding Window & Distributed Upstash Redis Rate Limiter
 */

import type { Context } from "hono";
import { isRedisConfigured, redisCommand } from "./redis.js";
import type { AppEnv } from "./types.js";

interface RateRecord {
  count: number;
  resetTime: number;
}

const rateLimitStore = new Map<string, RateRecord>();

setInterval(() => {
  const now = Date.now();
  for (const [key, record] of rateLimitStore.entries()) {
    if (now > record.resetTime) {
      rateLimitStore.delete(key);
    }
  }
}, 300000).unref();

export interface RateLimitOptions {
  windowMs?: number;
  maxRequests?: number;
  keyPrefix?: string;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetInSeconds: number;
}

function resolveClientIp(c: Context<AppEnv>): string {
  const forwarded = c.req.header("x-forwarded-for");
  const realIp = c.req.header("x-real-ip");
  return (
    forwarded?.split(",")[0]?.trim() ||
    realIp?.trim() ||
    "127.0.0.1"
  );
}

export function checkRateLimit(c: Context<AppEnv>, options: RateLimitOptions = {}): RateLimitResult {
  const windowMs = options.windowMs ?? 60000;
  const maxRequests = options.maxRequests ?? 60;
  const prefix = options.keyPrefix ?? "api";
  const clientIp = resolveClientIp(c);

  const key = `${prefix}:${clientIp}`;
  const now = Date.now();
  const existing = rateLimitStore.get(key);

  if (!existing || now > existing.resetTime) {
    rateLimitStore.set(key, {
      count: 1,
      resetTime: now + windowMs,
    });
    return {
      allowed: true,
      remaining: Math.max(0, maxRequests - 1),
      resetInSeconds: Math.ceil(windowMs / 1000),
    };
  }

  existing.count += 1;
  const remaining = Math.max(0, maxRequests - existing.count);
  const resetInSeconds = Math.max(1, Math.ceil((existing.resetTime - now) / 1000));

  if (existing.count > maxRequests) {
    return {
      allowed: false,
      remaining: 0,
      resetInSeconds,
    };
  }

  return {
    allowed: true,
    remaining,
    resetInSeconds,
  };
}

export async function checkRateLimitDistributed(
  c: Context<AppEnv>,
  options: RateLimitOptions = {}
): Promise<RateLimitResult> {
  const windowMs = options.windowMs ?? 60000;
  const maxRequests = options.maxRequests ?? 60;
  const prefix = options.keyPrefix ?? "api";
  const windowSec = Math.max(1, Math.ceil(windowMs / 1000));

  if (isRedisConfigured()) {
    const clientIp = resolveClientIp(c);
    const windowBucket = Math.floor(Date.now() / windowMs);
    const redisKey = `rl:${prefix}:${clientIp}:${windowBucket}`;

    const res = await redisCommand<number>(
      ["INCR", redisKey],
      ["EXPIRE", redisKey, windowSec + 1]
    );
    const count = Number(res?.[0]?.result);
    if (res && Number.isFinite(count) && count >= 1) {
      const remaining = Math.max(0, maxRequests - count);
      const resetInSeconds = Math.max(1, windowSec - Math.floor((Date.now() % windowMs) / 1000));
      return {
        allowed: count <= maxRequests,
        remaining,
        resetInSeconds,
      };
    }
  }

  return checkRateLimit(c, options);
}
