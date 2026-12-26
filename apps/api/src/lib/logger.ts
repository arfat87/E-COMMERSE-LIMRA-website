/**
 * @limra/api — Structured JSON Logger with Recursive Secret Redaction & Ring Buffer
 */

export type LogLevel = "info" | "warn" | "error";

export interface StructuredLogEntry {
  timestamp: string;
  level: LogLevel;
  requestId?: string | null;
  traceId?: string | null;
  method?: string | null;
  path?: string | null;
  status?: number | null;
  durationMs?: number | null;
  role?: string | null;
  message: string;
  meta?: Record<string, unknown>;
}

const SENSITIVE_KEY_RE =
  /(?:token|password|secret|authorization|cookie|api[-_]?key|key[-_]?secret|service[-_]?role|supabase[-_]?key|pin[-_]?hash|private[-_]?key)/i;

const MAX_RECENT_LOGS = 200;
const recentLogs: StructuredLogEntry[] = [];

export function redactStringValue(val: string): string {
  let out = val;
  // Redact JWTs (eyJh...)
  out = out.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}(?:\.[A-Za-z0-9_-]*)?/g, "[REDACTED_JWT]");
  // Redact Razorpay live keys
  out = out.replace(/\brzp_live_[A-Za-z0-9]{6,}/gi, "[REDACTED_RZP_KEY]");
  // Redact Bearer tokens in strings
  out = out.replace(/Bearer\s+[A-Za-z0-9._~+/-]{8,}=*/gi, "Bearer [REDACTED]");
  return out;
}

export function redactSecrets<T>(value: T, depth = 0): T {
  if (depth > 8) return "[MAX_DEPTH]" as unknown as T;
  if (value === null || value === undefined) return value;

  if (typeof value === "string") {
    return redactStringValue(value) as unknown as T;
  }

  if (typeof value !== "object") {
    return value;
  }

  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactStringValue(value.message),
    } as unknown as T;
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactSecrets(item, depth + 1)) as unknown as T;
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_RE.test(k)) {
      out[k] = "[REDACTED]";
    } else {
      out[k] = redactSecrets(v, depth + 1);
    }
  }
  return out as T;
}

function recordLog(
  level: LogLevel,
  message: string,
  fields: Omit<StructuredLogEntry, "timestamp" | "level" | "message"> = {}
): StructuredLogEntry {
  const safeMeta = fields.meta ? redactSecrets(fields.meta) : undefined;
  const entry: StructuredLogEntry = {
    timestamp: new Date().toISOString(),
    level,
    ...(fields.requestId !== undefined ? { requestId: fields.requestId } : {}),
    ...(fields.traceId !== undefined ? { traceId: fields.traceId } : {}),
    ...(fields.method !== undefined ? { method: fields.method } : {}),
    ...(fields.path !== undefined ? { path: fields.path } : {}),
    ...(fields.status !== undefined ? { status: fields.status } : {}),
    ...(fields.durationMs !== undefined ? { durationMs: fields.durationMs } : {}),
    ...(fields.role !== undefined ? { role: fields.role } : {}),
    message: redactStringValue(String(message || "")),
    ...(safeMeta && Object.keys(safeMeta).length > 0 ? { meta: safeMeta } : {}),
  };

  recentLogs.unshift(entry);
  if (recentLogs.length > MAX_RECENT_LOGS) {
    recentLogs.length = MAX_RECENT_LOGS;
  }

  if (process.env["NODE_ENV"] !== "test" || process.env["LIMRA_VERBOSE_LOGS"] === "true") {
    const serialized = JSON.stringify(entry);
    if (level === "error") console.error(serialized);
    else if (level === "warn") console.warn(serialized);
    else console.log(serialized);
  }

  return entry;
}

export function logInfo(
  message: string,
  fields: Omit<StructuredLogEntry, "timestamp" | "level" | "message"> = {}
): StructuredLogEntry {
  return recordLog("info", message, fields);
}

export function logWarn(
  message: string,
  fields: Omit<StructuredLogEntry, "timestamp" | "level" | "message"> = {}
): StructuredLogEntry {
  return recordLog("warn", message, fields);
}

export function logError(
  message: string,
  fields: Omit<StructuredLogEntry, "timestamp" | "level" | "message"> = {}
): StructuredLogEntry {
  return recordLog("error", message, fields);
}

export function getRecentLogs(limit = 100): StructuredLogEntry[] {
  const cleanLimit = Math.max(1, Math.min(MAX_RECENT_LOGS, Math.floor(limit)));
  return recentLogs.slice(0, cleanLimit);
}

export function clearRecentLogs(): void {
  recentLogs.length = 0;
}
