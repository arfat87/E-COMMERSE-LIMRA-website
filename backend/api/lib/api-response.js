import crypto from "crypto";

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
