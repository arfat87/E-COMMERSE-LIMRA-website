/**
 * @limra/api — Lightweight Circuit Breaker (CLOSED -> OPEN -> HALF_OPEN)
 */

export type CircuitState = "CLOSED" | "OPEN" | "HALF_OPEN";

export interface CircuitBreakerOptions {
  failureThreshold?: number;
  resetTimeoutMs?: number;
}

export interface CircuitBreakerSnapshot {
  name: string;
  state: CircuitState;
  failures: number;
  failureThreshold: number;
  resetTimeoutMs: number;
  openedAt: string | null;
  lastError: string | null;
}

export class CircuitOpenError extends Error {
  readonly code = "CIRCUIT_OPEN";
  readonly circuitName: string;

  constructor(name: string) {
    super(`Circuit breaker '${name}' is OPEN`);
    this.name = "CircuitOpenError";
    this.circuitName = name;
  }
}

export class CircuitBreaker {
  readonly name: string;
  readonly failureThreshold: number;
  readonly resetTimeoutMs: number;
  private state: CircuitState = "CLOSED";
  private failures = 0;
  private openedAtMs: number | null = null;
  private lastError: string | null = null;

  constructor(name: string, opts: CircuitBreakerOptions = {}) {
    this.name = name;
    this.failureThreshold = Math.max(1, opts.failureThreshold ?? 5);
    this.resetTimeoutMs = Math.max(100, opts.resetTimeoutMs ?? 30_000);
  }

  getState(): CircuitState {
    if (
      this.state === "OPEN" &&
      this.openedAtMs !== null &&
      Date.now() - this.openedAtMs >= this.resetTimeoutMs
    ) {
      this.state = "HALF_OPEN";
    }
    return this.state;
  }

  getSnapshot(): CircuitBreakerSnapshot {
    return {
      name: this.name,
      state: this.getState(),
      failures: this.failures,
      failureThreshold: this.failureThreshold,
      resetTimeoutMs: this.resetTimeoutMs,
      openedAt: this.openedAtMs ? new Date(this.openedAtMs).toISOString() : null,
      lastError: this.lastError,
    };
  }

  recordSuccess(): void {
    this.failures = 0;
    this.state = "CLOSED";
    this.openedAtMs = null;
    this.lastError = null;
  }

  recordFailure(err?: unknown): void {
    this.failures += 1;
    this.lastError = err instanceof Error ? err.message : err ? String(err) : "Operation failed";
    if (this.state === "HALF_OPEN" || this.failures >= this.failureThreshold) {
      this.state = "OPEN";
      this.openedAtMs = Date.now();
    }
  }

  reset(): void {
    this.recordSuccess();
  }

  async execute<T>(fn: () => Promise<T>, fallback?: () => Promise<T> | T): Promise<T> {
    const current = this.getState();
    if (current === "OPEN") {
      if (fallback) {
        return await fallback();
      }
      throw new CircuitOpenError(this.name);
    }

    try {
      const result = await fn();
      this.recordSuccess();
      return result;
    } catch (err) {
      this.recordFailure(err);
      if (fallback) {
        return await fallback();
      }
      throw err;
    }
  }
}

const registry = new Map<string, CircuitBreaker>();

export function getCircuitBreaker(
  name: string,
  opts: CircuitBreakerOptions = {}
): CircuitBreaker {
  let breaker = registry.get(name);
  if (!breaker) {
    breaker = new CircuitBreaker(name, opts);
    registry.set(name, breaker);
  }
  return breaker;
}

export function getAllCircuitBreakerStates(): Record<string, CircuitBreakerSnapshot> {
  const out: Record<string, CircuitBreakerSnapshot> = {};
  for (const [name, breaker] of registry.entries()) {
    out[name] = breaker.getSnapshot();
  }
  return out;
}
