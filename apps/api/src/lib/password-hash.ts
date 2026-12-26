/**
 * @limra/api — Argon2id (Node 24 native) + Scrypt Fallback Password/PIN Hashing
 */

import crypto from "node:crypto";
import { promisify } from "node:util";
import { normalizeBackendRole } from "./auth.js";
import type { DynamicSupabaseClient } from "./supabase.js";

const scryptAsync = promisify(crypto.scrypt) as (
  password: string | Buffer,
  salt: string | Buffer,
  keylen: number,
  options?: crypto.ScryptOptions
) => Promise<Buffer>;

type NodeArgon2Fn = (
  algorithm: "argon2id" | "argon2i" | "argon2d",
  parameters: {
    message: string | Buffer;
    nonce: Buffer;
    parallelism: number;
    passes: number;
    memory: number;
    tagLength: number;
  },
  callback: (err: Error | null, derivedKey: Buffer) => void
) => void;

const ARGON2_MEMORY_KIB = 65536;
const ARGON2_PASSES = 3;
const ARGON2_PARALLELISM = 1;
const ARGON2_TAG_LEN = 32;

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 32;

function getNativeArgon2(): NodeArgon2Fn | null {
  const fn = (crypto as unknown as { argon2?: NodeArgon2Fn }).argon2;
  return typeof fn === "function" ? fn : null;
}

function runArgon2(
  secret: string,
  salt: Buffer,
  memory = ARGON2_MEMORY_KIB,
  passes = ARGON2_PASSES,
  parallelism = ARGON2_PARALLELISM,
  tagLength = ARGON2_TAG_LEN
): Promise<Buffer> {
  const argon2Fn = getNativeArgon2();
  if (!argon2Fn) {
    return Promise.reject(new Error("Native crypto.argon2 is unavailable on this Node runtime."));
  }
  return new Promise((resolve, reject) => {
    argon2Fn(
      "argon2id",
      {
        message: Buffer.from(secret, "utf8"),
        nonce: salt,
        parallelism,
        passes,
        memory,
        tagLength,
      },
      (err, derived) => {
        if (err) reject(err);
        else resolve(derived);
      }
    );
  });
}

function toBase64NoPad(buf: Buffer): string {
  return buf.toString("base64").replace(/=+$/g, "");
}

function fromBase64(b64: string): Buffer {
  return Buffer.from(b64, "base64");
}

export async function hashPassword(secret: string): Promise<string> {
  const clean = String(secret ?? "");
  const salt = crypto.randomBytes(16);

  const argon2Fn = getNativeArgon2();
  if (argon2Fn) {
    const derived = await runArgon2(clean, salt);
    return `$argon2id$v=19$m=${ARGON2_MEMORY_KIB},t=${ARGON2_PASSES},p=${ARGON2_PARALLELISM}$${toBase64NoPad(salt)}$${toBase64NoPad(derived)}`;
  }

  const derived = await scryptAsync(clean, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  return `$scrypt$n=${SCRYPT_N},r=${SCRYPT_R},p=${SCRYPT_P}$${toBase64NoPad(salt)}$${toBase64NoPad(derived)}`;
}

export async function verifyPassword(secret: string, storedHash: string): Promise<boolean> {
  const cleanSecret = String(secret ?? "");
  const cleanHash = String(storedHash ?? "").trim();
  if (!cleanSecret || !cleanHash) return false;

  if (cleanHash.startsWith("$argon2id$")) {
    const argon2Fn = getNativeArgon2();
    if (!argon2Fn) return false;

    const parts = cleanHash.split("$");
    // Expected: ["", "argon2id", "v=19", "m=...,t=...,p=...", "<salt>", "<hash>"]
    if (parts.length !== 6) return false;
    const paramsStr = parts[3] || "";
    const saltB64 = parts[4] || "";
    const hashB64 = parts[5] || "";
    if (!saltB64 || !hashB64) return false;

    let memory = ARGON2_MEMORY_KIB;
    let passes = ARGON2_PASSES;
    let parallelism = ARGON2_PARALLELISM;
    for (const kv of paramsStr.split(",")) {
      const [k, v] = kv.split("=");
      const num = Number(v);
      if (!Number.isFinite(num) || num <= 0) continue;
      if (k === "m") memory = num;
      else if (k === "t") passes = num;
      else if (k === "p") parallelism = num;
    }

    const salt = fromBase64(saltB64);
    const expected = fromBase64(hashB64);
    if (salt.length === 0 || expected.length === 0) return false;

    try {
      const derived = await runArgon2(cleanSecret, salt, memory, passes, parallelism, expected.length);
      if (derived.length !== expected.length) return false;
      return crypto.timingSafeEqual(derived, expected);
    } catch {
      return false;
    }
  }

  if (cleanHash.startsWith("$scrypt$")) {
    const parts = cleanHash.split("$");
    // Expected: ["", "scrypt", "n=...,r=...,p=...", "<salt>", "<hash>"]
    if (parts.length !== 5) return false;
    const paramsStr = parts[2] || "";
    const saltB64 = parts[3] || "";
    const hashB64 = parts[4] || "";
    if (!saltB64 || !hashB64) return false;

    let N = SCRYPT_N;
    let r = SCRYPT_R;
    let p = SCRYPT_P;
    for (const kv of paramsStr.split(",")) {
      const [k, v] = kv.split("=");
      const num = Number(v);
      if (!Number.isFinite(num) || num <= 0) continue;
      if (k === "n") N = num;
      else if (k === "r") r = num;
      else if (k === "p") p = num;
    }

    const salt = fromBase64(saltB64);
    const expected = fromBase64(hashB64);
    if (salt.length === 0 || expected.length === 0) return false;

    try {
      const derived = await scryptAsync(cleanSecret, salt, expected.length, { N, r, p });
      if (derived.length !== expected.length) return false;
      return crypto.timingSafeEqual(derived, expected);
    } catch {
      return false;
    }
  }

  return false;
}

export interface StaffPinVerificationResult {
  verified: boolean;
  staff: Record<string, unknown> | null;
  method: "argon2id_v2" | "legacy_rpc" | "none";
}

export async function verifyStaffPinWithArgon2Fallback(
  supabaseClient: DynamicSupabaseClient,
  pin: string
): Promise<StaffPinVerificationResult> {
  const candidatePin = String(pin || "").trim();
  if (candidatePin.length < 4) {
    return { verified: false, staff: null, method: "none" };
  }

  // 1. Check Argon2id/scrypt pin_hash_v2 on active admin_users first
  try {
    const { data: staffRows, error } = await supabaseClient
      .from("admin_users")
      .select("id, name, role, role_id, is_active, pin_hash_v2")
      .limit(200);

    if (!error && Array.isArray(staffRows)) {
      for (const row of staffRows as Array<Record<string, unknown>>) {
        if (row["is_active"] === false) continue;
        const hashV2 = typeof row["pin_hash_v2"] === "string" ? row["pin_hash_v2"].trim() : "";
        if (!hashV2) continue;

        const ok = await verifyPassword(candidatePin, hashV2);
        if (ok) {
          const pinRole = normalizeBackendRole(row["role"] || "");
          if (["owner", "admin", "manager"].includes(pinRole)) {
            return {
              verified: true,
              staff: { id: row["id"], name: row["name"], role: pinRole },
              method: "argon2id_v2",
            };
          }
        }
      }
    }
  } catch {
    // Non-fatal; fall back to legacy RPC
  }

  // 2. Fallback to legacy Supabase verify_staff_pin RPC
  try {
    const { data: pinRes, error: pinErr } = await supabaseClient.rpc("verify_staff_pin", {
      p_pin: candidatePin,
    });
    if (!pinErr && pinRes?.success && pinRes?.staff) {
      const pinRole = normalizeBackendRole(pinRes.staff.role_name || pinRes.staff.role || "");
      const hasOverridePerm =
        ["owner", "admin", "manager"].includes(pinRole) ||
        Boolean(pinRes.pos_permissions?.void_discount) ||
        Boolean(pinRes.backoffice_permissions?.void_discount);
      if (hasOverridePerm) {
        return {
          verified: true,
          staff: pinRes.staff as Record<string, unknown>,
          method: "legacy_rpc",
        };
      }
    }
  } catch {
    // Ignore
  }

  return { verified: false, staff: null, method: "none" };
}
