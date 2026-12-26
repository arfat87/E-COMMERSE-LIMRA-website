/**
 * @limra/api — W3C Traceparent Propagation, Rolling Latency Histogram (P50/P95/P99) & OTLP Export
 */

import crypto from "node:crypto";

const MAX_SAMPLES = 500;
const MAX_ROUTE_BUCKETS = 200;
const TRACEPARENT_RE = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/i;

export interface TraceContext {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  traceparent: string;
}

export interface RouteHistogramStats {
  count: number;
  errors: number;
  errorRate: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  avgMs: number;
  maxMs: number;
}

interface HistogramBucket {
  samples: number[];
  count: number;
  errors: number;
}

const globalBucket: HistogramBucket = { samples: [], count: 0, errors: 0 };
const routeBuckets = new Map<string, HistogramBucket>();

export function parseOrCreateTraceparent(headerValue?: string | null): TraceContext {
  const raw = String(headerValue || "").trim();
  const match = raw.match(TRACEPARENT_RE);
  const newSpanId = crypto.randomBytes(8).toString("hex");

  if (match && match[2] && !/^0+$/.test(match[2]) && match[3] && !/^0+$/.test(match[3])) {
    const traceId = match[2].toLowerCase();
    const parentSpanId = match[3].toLowerCase();
    return {
      traceId,
      spanId: newSpanId,
      parentSpanId,
      traceparent: `00-${traceId}-${newSpanId}-01`,
    };
  }

  const traceId = crypto.randomBytes(16).toString("hex");
  return {
    traceId,
    spanId: newSpanId,
    parentSpanId: null,
    traceparent: `00-${traceId}-${newSpanId}-01`,
  };
}

function pushSample(bucket: HistogramBucket, durationMs: number, isError: boolean): void {
  const clean = Math.max(0, Math.round(durationMs * 100) / 100);
  bucket.count += 1;
  if (isError) bucket.errors += 1;
  bucket.samples.push(clean);
  if (bucket.samples.length > MAX_SAMPLES) {
    bucket.samples.shift();
  }
}

function percentile(sorted: number[], pct: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((pct / 100) * sorted.length) - 1)
  );
  return sorted[idx] ?? 0;
}

function computeStats(bucket: HistogramBucket): RouteHistogramStats {
  const len = bucket.samples.length;
  if (len === 0) {
    return {
      count: bucket.count,
      errors: bucket.errors,
      errorRate: 0,
      p50Ms: 0,
      p95Ms: 0,
      p99Ms: 0,
      avgMs: 0,
      maxMs: 0,
    };
  }
  const sorted = [...bucket.samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    count: bucket.count,
    errors: bucket.errors,
    errorRate: bucket.count > 0 ? Math.round((bucket.errors / bucket.count) * 10000) / 10000 : 0,
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    p99Ms: percentile(sorted, 99),
    avgMs: Math.round((sum / len) * 100) / 100,
    maxMs: sorted[sorted.length - 1] ?? 0,
  };
}

export function normalizeTelemetryRoute(path: string): string {
  const clean = String(path || "/").split("?")[0] || "/";
  return clean
    .replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "/:id")
    .replace(/\/\d+/g, "/:num");
}

export function recordRequestTelemetry(opts: {
  method: string;
  path: string;
  status: number;
  durationMs: number;
  trace?: TraceContext;
  startTimeMs?: number;
}): void {
  const isError = opts.status >= 500;
  pushSample(globalBucket, opts.durationMs, isError);

  const methodUpper = opts.method.toUpperCase();
  const candidateKey =
    opts.status === 404
      ? `${methodUpper} /* (404)`
      : `${methodUpper} ${normalizeTelemetryRoute(opts.path)}`;
  const routeKey =
    routeBuckets.has(candidateKey) || routeBuckets.size < MAX_ROUTE_BUCKETS
      ? candidateKey
      : "OTHER";

  let bucket = routeBuckets.get(routeKey);
  if (!bucket) {
    bucket = { samples: [], count: 0, errors: 0 };
    routeBuckets.set(routeKey, bucket);
  }
  pushSample(bucket, opts.durationMs, isError);

  const otlpEndpoint = String(process.env["OTEL_EXPORTER_OTLP_ENDPOINT"] || "").trim();
  if (otlpEndpoint && opts.trace && typeof globalThis.fetch === "function") {
    const startNs = BigInt(Math.round((opts.startTimeMs ?? Date.now() - opts.durationMs) * 1_000_000));
    const endNs = startNs + BigInt(Math.max(0, Math.round(opts.durationMs * 1_000_000)));
    const payload = {
      resourceSpans: [
        {
          resource: {
            attributes: [{ key: "service.name", value: { stringValue: "limra-api" } }],
          },
          scopeSpans: [
            {
              scope: { name: "@limra/api", version: "1.0.0" },
              spans: [
                {
                  traceId: opts.trace.traceId,
                  spanId: opts.trace.spanId,
                  ...(opts.trace.parentSpanId ? { parentSpanId: opts.trace.parentSpanId } : {}),
                  name: routeKey,
                  kind: 2,
                  startTimeUnixNano: startNs.toString(),
                  endTimeUnixNano: endNs.toString(),
                  attributes: [
                    { key: "http.method", value: { stringValue: opts.method.toUpperCase() } },
                    { key: "http.route", value: { stringValue: normalizeTelemetryRoute(opts.path) } },
                    { key: "http.status_code", value: { intValue: opts.status } },
                  ],
                  status: { code: isError ? 2 : 1 },
                },
              ],
            },
          ],
        },
      ],
    };
    globalThis
      .fetch(otlpEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(3000),
      })
      .catch(() => {});
  }
}

export function getTelemetrySnapshot(): {
  global: RouteHistogramStats;
  routes: Record<string, RouteHistogramStats>;
} {
  const routes: Record<string, RouteHistogramStats> = {};
  for (const [k, b] of routeBuckets.entries()) {
    routes[k] = computeStats(b);
  }
  return {
    global: computeStats(globalBucket),
    routes,
  };
}

export function resetTelemetryStats(): void {
  globalBucket.samples = [];
  globalBucket.count = 0;
  globalBucket.errors = 0;
  routeBuckets.clear();
}
