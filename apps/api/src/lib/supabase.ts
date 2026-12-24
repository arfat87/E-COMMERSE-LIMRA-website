/**
 * @limra/api — Supabase Client + Isolated Test Sandbox Support
 *
 * Uses separate SUPABASE_TEST_URL / DEV_SUPABASE_URL in test mode when configured,
 * or delegates to `backend/api/lib/test-guard.js` `createTestDatabaseSandbox()`
 * so tests NEVER touch live production (`ynrtlcasbndkrqeotgzt.supabase.co`).
 */

import dotenv from "dotenv";
dotenv.config();

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const PRODUCTION_SUPABASE_REF = "ynrtlcasbndkrqeotgzt";

export function isProductionDatabaseUrl(url: string | undefined | null): boolean {
  if (!url || typeof url !== "string") return false;
  const clean = url.toLowerCase().trim();
  return clean.includes(PRODUCTION_SUPABASE_REF) || clean.includes("limra-prod");
}

export function isTestEnvironment(): boolean {
  return process.env["NODE_ENV"] === "test" || process.env["LIMRA_TEST_ENV"] === "true";
}

const devSupabaseUrl = process.env["SUPABASE_TEST_URL"] || process.env["DEV_SUPABASE_URL"];
const devSupabaseAnonKey = process.env["SUPABASE_TEST_ANON_KEY"] || process.env["DEV_SUPABASE_ANON_KEY"];
const devSupabaseServiceKey =
  process.env["SUPABASE_TEST_SERVICE_ROLE_KEY"] || process.env["DEV_SUPABASE_SERVICE_ROLE_KEY"];

export const IS_TEST_MODE = isTestEnvironment();
export const USING_SEPARATE_DEV_DB = Boolean(
  IS_TEST_MODE && devSupabaseUrl && !isProductionDatabaseUrl(devSupabaseUrl)
);

let activeSupabaseUrl = process.env["SUPABASE_URL"] || process.env["VITE_SUPABASE_URL"] || "";
let activeAnonKey = process.env["SUPABASE_ANON_KEY"] || process.env["VITE_SUPABASE_ANON_KEY"] || "";
let activeServiceKey =
  process.env["SUPABASE_SERVICE_ROLE_KEY"] || process.env["SUPABASE_ADMIN_KEY"] || "";

if (IS_TEST_MODE && devSupabaseUrl && !isProductionDatabaseUrl(devSupabaseUrl)) {
  activeSupabaseUrl = devSupabaseUrl;
  activeAnonKey = devSupabaseAnonKey || activeAnonKey;
  activeServiceKey = devSupabaseServiceKey || activeServiceKey;
}

export const SUPABASE_URL = activeSupabaseUrl;
export const SUPABASE_ANON_KEY = activeAnonKey;
export const SUPABASE_SERVICE_KEY = activeServiceKey;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type DynamicSupabaseClient = SupabaseClient<any, any, any> | Record<string, any>;

let activeClient: DynamicSupabaseClient | null = null;
let sandboxActive = false;

function shouldUseSandbox(): boolean {
  return isTestEnvironment() && (!devSupabaseUrl || isProductionDatabaseUrl(activeSupabaseUrl));
}

if (!shouldUseSandbox()) {
  const targetUrl = SUPABASE_URL || "https://localhost.invalid";
  const targetKey = SUPABASE_SERVICE_KEY || SUPABASE_ANON_KEY || "unconfigured-supabase-key";
  activeClient = createClient(targetUrl, targetKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

/**
 * Ensures the Supabase client (or test sandbox in NODE_ENV=test) is initialized.
 * Uses dynamic URL import to `backend/api/lib/test-guard.js` so `tsc -b` stays strictly inside `rootDir`.
 */
export async function ensureSupabaseReady(): Promise<DynamicSupabaseClient> {
  if (activeClient) return activeClient;
  if (shouldUseSandbox()) {
    const testGuardUrl = new URL("../../../../backend/api/lib/test-guard.js", import.meta.url).href;
    const mod = (await import(testGuardUrl)) as {
      createTestDatabaseSandbox: (initialData?: Record<string, unknown[]>) => DynamicSupabaseClient;
    };
    activeClient = mod.createTestDatabaseSandbox();
    sandboxActive = true;
    return activeClient;
  }
  const targetUrl = SUPABASE_URL || "https://localhost.invalid";
  const targetKey = SUPABASE_SERVICE_KEY || SUPABASE_ANON_KEY || "unconfigured-supabase-key";
  activeClient = createClient(targetUrl, targetKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
  return activeClient;
}

export function isSandboxActive(): boolean {
  return sandboxActive;
}

/**
 * Allows tests to override or inject a sandbox / mock Supabase client cleanly.
 */
export function setSupabaseClientForTesting(client: DynamicSupabaseClient, isSandbox = true): void {
  activeClient = client;
  sandboxActive = isSandbox;
}

// Proxy forwarding to `activeClient` so route modules can import `supabase` directly
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const supabase: any = new Proxy(
  {},
  {
    get(_target, prop) {
      if (!activeClient) {
        if (!shouldUseSandbox()) {
          const targetUrl = SUPABASE_URL || "https://localhost.invalid";
          const targetKey = SUPABASE_SERVICE_KEY || SUPABASE_ANON_KEY || "unconfigured-supabase-key";
          activeClient = createClient(targetUrl, targetKey, {
            auth: { persistSession: false, autoRefreshToken: false },
          });
        } else {
          throw new Error(
            "Test Supabase sandbox not yet initialized. Await ensureSupabaseReady() before querying."
          );
        }
      }
      const val = (activeClient as Record<string | symbol, unknown>)[prop];
      if (typeof val === "function") {
        return val.bind(activeClient);
      }
      return val;
    },
  }
);

export function isMissingSchemaError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: unknown; message?: unknown };
  const code = String(e.code || "").toUpperCase();
  const msg = String(e.message || "");
  return (
    code === "42703" ||
    code === "42P01" ||
    code === "PGRST204" ||
    code === "PGRST205" ||
    /column .* does not exist|Could not find the .* in the schema cache|relation .* does not exist|schema cache/i.test(
      msg
    )
  );
}

export interface PingResult {
  status: string;
  database?: string;
  url: string;
  latencyMs: number;
  serverTime: string;
  message?: string;
}

export async function pingDatabase(): Promise<PingResult> {
  const start = Date.now();
  await ensureSupabaseReady();

  if (!SUPABASE_URL || SUPABASE_URL.includes("your-project.supabase.co") || SUPABASE_URL.includes("localhost.invalid")) {
    if (!sandboxActive) {
      return {
        status: "pending_credentials",
        message: "Please configure your live Supabase credentials in .env",
        url: SUPABASE_URL,
        latencyMs: 0,
        serverTime: new Date().toISOString(),
      };
    }
  }

  try {
    const timeoutPromise = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("Database ping timeout (3s)")), 3000)
    );
    const pingPromise = supabase.from("printer_settings").select("id").limit(1);
    const { error } = (await Promise.race([pingPromise, timeoutPromise])) as {
      error?: { code?: string; message?: string } | null;
    };
    const latencyMs = Date.now() - start;

    if (error && error.code !== "PGRST116") {
      return {
        status: "notice",
        message: error.message || "Notice",
        url: SUPABASE_URL,
        latencyMs,
        serverTime: new Date().toISOString(),
      };
    }
    return {
      status: "connected",
      database: "Supabase PostgreSQL",
      url: SUPABASE_URL,
      latencyMs,
      serverTime: new Date().toISOString(),
    };
  } catch (err) {
    return {
      status: "notice",
      url: SUPABASE_URL,
      latencyMs: Date.now() - start,
      serverTime: new Date().toISOString(),
      message: err instanceof Error ? err.message : "Database ping failed",
    };
  }
}
