import { generateIdempotencyKey } from './offline-db.js';
import { supabase } from './supabase.js';

export class ApiError extends Error {
  status: number;
  code: string | null;
  details: unknown;
  payload: unknown;
  isAuthError: boolean;

  constructor(
    message: string,
    options: {
      status?: number;
      code?: string | null;
      details?: unknown;
      payload?: unknown;
    } = {},
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = options.status ?? 500;
    this.code = options.code ?? null;
    this.details = options.details ?? null;
    this.payload = options.payload ?? null;
    this.isAuthError = this.status === 401 || this.status === 403;
  }
}

export function resolveApiUrl(path: string): string {
  const raw = String(path || '');
  if (!raw.startsWith('/')) return raw;

  const metaEnv =
    typeof import.meta !== 'undefined' && import.meta.env
      ? (import.meta.env as Record<string, string | undefined>)
      : {};
  const globalOverride =
    typeof globalThis !== 'undefined'
      ? (globalThis as unknown as { __LIMRA_API_BASE_URL__?: string }).__LIMRA_API_BASE_URL__
      : undefined;

  const base = String(globalOverride || metaEnv.VITE_API_BASE_URL || '')
    .trim()
    .replace(/\/+$/, '');
  return base ? `${base}${raw}` : raw;
}

export interface ApiRequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  query?: Record<string, string | number | boolean | null | undefined>;
  headers?: Record<string, string>;
  token?: string | null;
  /** Set false for public endpoints that don't require Bearer JWT lookup (still sends if token explicitly passed). */
  auth?: boolean;
  idempotencyKey?: string | null;
  autoIdempotency?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
  emitAuthEvent?: boolean;
}

const DEFAULT_API_TIMEOUT_MS = 15000;

function composeTimeoutSignal(callerSignal?: AbortSignal, timeoutMs = DEFAULT_API_TIMEOUT_MS): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const safeTimeout = Math.max(1000, timeoutMs);
  const hasAbortSignalTimeout = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function';
  const hasAbortSignalAny = typeof AbortSignal !== 'undefined' && typeof (AbortSignal as unknown as { any?: unknown }).any === 'function';

  if (!callerSignal && hasAbortSignalTimeout) {
    return { signal: AbortSignal.timeout(safeTimeout), cleanup: () => {} };
  }

  if (callerSignal && hasAbortSignalTimeout && hasAbortSignalAny) {
    const anyFn = (AbortSignal as unknown as { any: (signals: AbortSignal[]) => AbortSignal }).any;
    return {
      signal: anyFn([callerSignal, AbortSignal.timeout(safeTimeout)]),
      cleanup: () => {},
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`Request timed out after ${safeTimeout}ms`));
  }, safeTimeout);

  const onCallerAbort = () => {
    clearTimeout(timer);
    controller.abort(callerSignal?.reason);
  };

  if (callerSignal) {
    if (callerSignal.aborted) {
      onCallerAbort();
    } else {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', onCallerAbort);
    },
  };
}

function assertNotGenericDbProxy(urlPath: string): void {
  const pathOnly = urlPath.split('?')[0]?.replace(/\/+$/, '') || '';
  const retiredProxyPath = ['', 'api', 'db'].join('/');
  if (pathOnly === retiredProxyPath) {
    throw new ApiError(
      'Generic database proxy endpoint is retired in @limra/web. Use typed domain API routes.',
      { status: 410, code: 'GENERIC_DB_PROXY_RETIRED' },
    );
  }
}

async function resolveSessionJwt(explicitToken?: string | null, attachAuth = true): Promise<string | null> {
  if (explicitToken && explicitToken.trim()) return explicitToken.trim();
  if (!attachAuth) return null;
  try {
    const { data } = await supabase.auth.getSession();
    const token = data?.session?.access_token;
    return token && token.trim() ? token.trim() : null;
  } catch {
    return null;
  }
}

export async function apiRequest<T = unknown>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<T> {
  assertNotGenericDbProxy(path);

  const method = options.method ?? 'GET';
  const params = new URLSearchParams();
  if (options.query) {
    for (const [k, v] of Object.entries(options.query)) {
      if (v !== undefined && v !== null && v !== '') {
        params.set(k, String(v));
      }
    }
  }
  const qs = params.toString();
  const fullUrl = `${resolveApiUrl(path)}${qs ? (path.includes('?') ? `&${qs}` : `?${qs}`) : ''}`;

  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(options.headers || {}),
  };

  const token = await resolveSessionJwt(options.token, options.auth !== false);
  if (token && !headers.Authorization) {
    headers.Authorization = `Bearer ${token}`;
  }

  const idemKey =
    options.idempotencyKey ||
    (options.autoIdempotency && method !== 'GET' ? generateIdempotencyKey('req') : null);
  if (idemKey && !headers['X-Idempotency-Key']) {
    headers['X-Idempotency-Key'] = idemKey;
  }

  let bodyInit: BodyInit | undefined;
  if (options.body !== undefined) {
    if (options.body instanceof FormData || typeof options.body === 'string') {
      bodyInit = options.body;
    } else {
      if (!headers['Content-Type']) {
        headers['Content-Type'] = 'application/json';
      }
      bodyInit = JSON.stringify(options.body);
    }
  }

  const { signal: effectiveSignal, cleanup } = composeTimeoutSignal(
    options.signal,
    options.timeoutMs ?? DEFAULT_API_TIMEOUT_MS,
  );

  let res: Response;
  try {
    res = await fetch(fullUrl, {
      method,
      headers,
      body: bodyInit,
      signal: effectiveSignal,
    });
  } finally {
    cleanup();
  }

  const rawText = await res.text();
  interface ParsedApiEnvelope<U> {
    success?: boolean;
    data?: U;
    error?: { message?: string; code?: string; details?: unknown } | string;
    message?: string;
    code?: string;
  }
  let json: ParsedApiEnvelope<T> | null = null;

  try {
    const parsed: unknown = rawText ? JSON.parse(rawText) : null;
    json = parsed && typeof parsed === 'object' ? (parsed as ParsedApiEnvelope<T>) : null;
  } catch {
    json = null;
  }

  if (!res.ok || json?.success === false) {
    const errObj = typeof json?.error === 'object' && json.error ? json.error : null;
    const errMessage =
      errObj?.message ||
      (typeof json?.error === 'string' ? json.error : null) ||
      json?.message ||
      (rawText && rawText.length < 240 ? rawText : null) ||
      `Request failed (${res.status})`;

    const errCode =
      errObj?.code ||
      json?.code ||
      (res.status === 401 ? 'UNAUTHORIZED' : res.status === 403 ? 'FORBIDDEN' : null);

    const apiErr = new ApiError(String(errMessage), {
      status: res.status,
      code: errCode,
      details: errObj?.details ?? null,
      payload: json,
    });

    if (
      apiErr.isAuthError &&
      options.emitAuthEvent !== false &&
      typeof window !== 'undefined' &&
      typeof window.dispatchEvent === 'function'
    ) {
      try {
        window.dispatchEvent(
          new CustomEvent('limra:staff-auth-error', {
            detail: { status: apiErr.status, code: apiErr.code, message: apiErr.message },
          }),
        );
      } catch {
        // Ignore event dispatch error
      }
    }

    throw apiErr;
  }

  if (json && json.data !== undefined) {
    return json.data;
  }
  return (json as unknown as T) ?? (undefined as unknown as T);
}

export function apiGet<T = unknown>(
  path: string,
  options: Omit<ApiRequestOptions, 'method' | 'body'> = {},
): Promise<T> {
  return apiRequest<T>(path, { ...options, method: 'GET' });
}

export function apiPost<T = unknown>(
  path: string,
  body?: unknown,
  options: Omit<ApiRequestOptions, 'method' | 'body'> = {},
): Promise<T> {
  return apiRequest<T>(path, { ...options, method: 'POST', body });
}

export function apiPatch<T = unknown>(
  path: string,
  body?: unknown,
  options: Omit<ApiRequestOptions, 'method' | 'body'> = {},
): Promise<T> {
  return apiRequest<T>(path, { ...options, method: 'PATCH', body });
}

export function apiPut<T = unknown>(
  path: string,
  body?: unknown,
  options: Omit<ApiRequestOptions, 'method' | 'body'> = {},
): Promise<T> {
  return apiRequest<T>(path, { ...options, method: 'PUT', body });
}

export function apiDelete<T = unknown>(
  path: string,
  options: Omit<ApiRequestOptions, 'method'> = {},
): Promise<T> {
  return apiRequest<T>(path, { ...options, method: 'DELETE' });
}
