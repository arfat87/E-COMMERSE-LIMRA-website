/**
 * @limra/api — Strict CORS Allowlist & Standardized JSON Envelope Helpers
 */

import crypto from "node:crypto";
import type { Context, TypedResponse } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { AppEnv } from "./types.js";

export type ApiJsonResponse<S extends ContentfulStatusCode = ContentfulStatusCode> =
  S extends ContentfulStatusCode ? Response & TypedResponse<any, S, "json"> : never;

/**
 * Strict CORS origin allowlist evaluation.
 * Permits explicitly configured ALLOWED_ORIGINS, Vercel production/preview deployments,
 * local loopback dev servers, and Capacitor/Electron shells. Never reflects arbitrary origins.
 */
export function isAllowedCorsOrigin(origin: string | undefined | null): boolean {
  if (!origin || typeof origin !== "string") return false;
  const clean = origin.trim().replace(/\/+$/, "");
  if (!clean) return false;

  const envList = String(process.env["ALLOWED_ORIGINS"] || "")
    .split(",")
    .map((o) => o.trim().replace(/\/+$/, ""))
    .filter(Boolean);

  if (envList.includes(clean)) return true;

  const vercelUrl = String(process.env["VERCEL_URL"] || "")
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "");
  if (vercelUrl && clean === `https://${vercelUrl}`) return true;

  const vercelProdUrl = String(process.env["VERCEL_PROJECT_PRODUCTION_URL"] || "")
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "");
  if (vercelProdUrl && clean === `https://${vercelProdUrl}`) return true;

  for (const envUrl of [
    process.env["PUBLIC_APP_URL"],
    process.env["APP_URL"],
    process.env["SITE_URL"],
  ]) {
    const normalized = String(envUrl || "")
      .trim()
      .replace(/\/+$/, "");
    if (normalized && clean === normalized) return true;
  }

  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(clean)) return true;
  if (/^(capacitor|ionic):\/\/localhost$/i.test(clean)) return true;
  if (/^https:\/\/(www\.)?limraresturent\.in$/i.test(clean)) return true;
  if (/^https:\/\/[a-z0-9-]*limra[a-z0-9-]*\.vercel\.app$/i.test(clean)) return true;

  return false;
}

export function applyCorsHeaders(c: Context<AppEnv>): void {
  const reqOrigin = c.req.header("origin");
  c.header("Vary", "Origin");
  if (reqOrigin && isAllowedCorsOrigin(reqOrigin)) {
    c.header("Access-Control-Allow-Origin", reqOrigin.trim());
    c.header("Access-Control-Allow-Credentials", "true");
  }
  c.header("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
  c.header(
    "Access-Control-Allow-Headers",
    "X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization, X-Idempotency-Key"
  );
}

export function applySecurityHeaders(c: Context<AppEnv>): void {
  c.header("X-Content-Type-Options", "nosniff");
  c.header("X-Frame-Options", "DENY");
  c.header("Referrer-Policy", "strict-origin-when-cross-origin");
}

export interface SecureCookieOptions {
  maxAgeSec?: number;
  path?: string;
  sameSite?: "Lax" | "Strict" | "None";
  domain?: string;
}

export function setSecureCookie(
  c: Context<AppEnv>,
  name: string,
  value: string,
  opts: SecureCookieOptions = {}
): void {
  const host = String(c.req.header("host") || "").toLowerCase();
  const proto = String(c.req.header("x-forwarded-proto") || "").toLowerCase();
  const reqUrl = String(c.req.url || "").toLowerCase();
  const isLocalLoopbackHttp =
    (host.startsWith("127.0.0.1") || host.startsWith("localhost") || reqUrl.startsWith("http://127.0.0.1")) &&
    proto !== "https";

  const parts = [
    `${encodeURIComponent(name)}=${encodeURIComponent(value)}`,
    `Path=${opts.path || "/"}`,
    `SameSite=${opts.sameSite || "Lax"}`,
    "HttpOnly",
  ];
  if (!isLocalLoopbackHttp) {
    parts.push("Secure");
  }
  if (typeof opts.maxAgeSec === "number" && Number.isFinite(opts.maxAgeSec)) {
    parts.push(`Max-Age=${Math.max(0, Math.floor(opts.maxAgeSec))}`);
  }
  if (opts.domain) {
    parts.push(`Domain=${opts.domain}`);
  }

  c.header("Set-Cookie", parts.join("; "), { append: true });
}

export function resolveRequestId(c: Context<AppEnv>): string {
  const existing = c.get("requestId") || c.req.header("x-request-id");
  const requestId = existing ? String(existing).trim().slice(0, 128) : crypto.randomUUID();
  c.set("requestId", requestId);
  c.header("X-Request-Id", requestId);
  return requestId;
}

export interface SuccessOptions<S extends ContentfulStatusCode = 200> {
  status?: S;
  message?: string | null;
  meta?: Record<string, unknown>;
}

export function jsonSuccess<T, S extends ContentfulStatusCode = 200>(
  c: Context<AppEnv>,
  data: T,
  { status = 200 as S, message = null, meta = {} }: SuccessOptions<S> = {}
): ApiJsonResponse<S> {
  applyCorsHeaders(c);
  const requestId = resolveRequestId(c);
  const payload: Record<string, unknown> = {
    success: true as const,
    data,
    error: null,
    ...(message ? { message } : {}),
    meta: {
      requestId,
      timestamp: new Date().toISOString(),
      ...meta,
    },
  };
  return c.json(payload, status) as unknown as ApiJsonResponse<S>;
}

export interface ErrorOptions<S extends ContentfulStatusCode = 400> {
  status?: S;
  code?: string;
  message?: string;
  details?: unknown;
  meta?: Record<string, unknown>;
}

export function jsonError<S extends ContentfulStatusCode = 400>(
  c: Context<AppEnv>,
  {
    status = 400 as S,
    code = "BAD_REQUEST",
    message = "Request failed",
    details = null,
    meta = {},
  }: ErrorOptions<S> = {}
): ApiJsonResponse<S> {
  applyCorsHeaders(c);
  const requestId = resolveRequestId(c);
  const cleanMessage = String(message || "Request failed");
  const cleanCode = String(code || "BAD_REQUEST");
  const payload: Record<string, unknown> = {
    success: false as const,
    data: null,
    code: cleanCode,
    error: {
      code: cleanCode,
      message: cleanMessage,
      ...(details !== null && details !== undefined ? { details } : {}),
    },
    message: cleanMessage,
    meta: {
      requestId,
      timestamp: new Date().toISOString(),
      ...meta,
    },
  };
  return c.json(payload, status) as unknown as ApiJsonResponse<S>;
}
