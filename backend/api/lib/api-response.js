import crypto from "crypto";

/**
 * Strict CORS origin allowlist evaluation.
 * Permits explicitly configured ALLOWED_ORIGINS, Vercel production/preview deployments,
 * local loopback dev servers, and Capacitor/Electron shells. Never reflects arbitrary origins.
 */
export function isAllowedCorsOrigin(origin) {
  if (!origin || typeof origin !== "string") return false;
  const clean = origin.trim().replace(/\/+$/, "");
  if (!clean) return false;

  const envList = String(process.env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((o) => o.trim().replace(/\/+$/, ""))
    .filter(Boolean);

  if (envList.includes(clean)) return true;

  const vercelUrl = String(process.env.VERCEL_URL || "").trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  if (vercelUrl && clean === `https://${vercelUrl}`) return true;

  const vercelProdUrl = String(process.env.VERCEL_PROJECT_PRODUCTION_URL || "").trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  if (vercelProdUrl && clean === `https://${vercelProdUrl}`) return true;

  for (const envUrl of [process.env.PUBLIC_APP_URL, process.env.APP_URL, process.env.SITE_URL]) {
    const normalized = String(envUrl || "").trim().replace(/\/+$/, "");
    if (normalized && clean === normalized) return true;
  }

  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(clean)) return true;
  if (/^(capacitor|ionic):\/\/localhost$/i.test(clean)) return true;
  if (/^https:\/\/(www\.)?limraresturent\.in$/i.test(clean)) return true;
  if (/^https:\/\/[a-z0-9-]*limra[a-z0-9-]*\.vercel\.app$/i.test(clean)) return true;

  return false;
}

/**
 * Sets strict allowlisted CORS headers safely without assuming Node http.ServerResponse methods in unit-test mocks.
 */
export function applyCorsHeaders(req, res) {
  if (!res || typeof res.setHeader !== "function") return;
  try {
    const reqOrigin = req?.headers?.origin || req?.headers?.Origin;
    res.setHeader("Vary", "Origin");
    if (reqOrigin && isAllowedCorsOrigin(String(reqOrigin))) {
      res.setHeader("Access-Control-Allow-Origin", String(reqOrigin).trim());
      res.setHeader("Access-Control-Allow-Credentials", "true");
    }
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization, X-Idempotency-Key"
    );
  } catch {}
}

/**
 * Applies CORS headers and short-circuits browser/Capacitor OPTIONS preflight requests with 204.
 * Returns `true` when the request has already been handled.
 */
export function applyCorsAndHandleOptions(req, res) {
  applyCorsHeaders(req, res);
  if (String(req?.method || "").toUpperCase() === "OPTIONS") {
    if (res && typeof res.status === "function") {
      const s = res.status(204);
      if (s && typeof s.end === "function") s.end();
      else if (s && typeof s.json === "function") s.json({});
    } else if (res) {
      res.statusCode = 204;
      if (typeof res.end === "function") res.end();
    }
    return true;
  }
  return false;
}

/**
 * Generates or propagates a correlation request ID for API observability.
 */
export function resolveRequestId(req, res) {
  const existing = req?.headers?.["x-request-id"] || req?.headers?.["X-Request-Id"];
  const requestId = existing ? String(existing).trim().slice(0, 128) : crypto.randomUUID();
  if (res && typeof res.setHeader === "function") {
    try {
      res.setHeader("X-Request-Id", requestId);
    } catch {}
  }
  return requestId;
}

/**
 * Sends a standardized success JSON response envelope:
 * { success: true, data, error: null, meta: { requestId, timestamp, ... } }
 */
export function sendSuccess(req, res, data = null, { status = 200, message = null, meta = {} } = {}) {
  applyCorsHeaders(req, res);
  const requestId = resolveRequestId(req, res);
  const payload = {
    success: true,
    data,
    error: null,
    ...(message ? { message } : {}),
    meta: {
      requestId,
      timestamp: new Date().toISOString(),
      ...meta
    }
  };
  return res.status(status).json(payload);
}

/**
 * Sends a standardized error JSON response envelope:
 * { success: false, data: null, error: { code, message, details? }, message, meta }
 */
export function sendError(req, res, { status = 400, code = "BAD_REQUEST", message = "Request failed", details = null, meta = {} } = {}) {
  applyCorsHeaders(req, res);
  const requestId = resolveRequestId(req, res);
  const cleanMessage = String(message || "Request failed");
  const payload = {
    success: false,
    data: null,
    error: {
      code: String(code || "BAD_REQUEST"),
      message: cleanMessage,
      ...(details !== null && details !== undefined ? { details } : {})
    },
    message: cleanMessage,
    meta: {
      requestId,
      timestamp: new Date().toISOString(),
      ...meta
    }
  };
  return res.status(status).json(payload);
}
