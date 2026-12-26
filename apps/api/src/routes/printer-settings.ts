/**
 * /api/printer-settings — Unified Thermal Receipt, Logo, GSTIN/FSSAI/SAC,
 * UPI/Review QR & TVS RP3200 Plus Calibration Settings Route
 *
 * Persists cleanly across both `public.printer_settings` (with PGRST204
 * column-stripping resilience) and `public.site_cms_config.config.printer_studio`
 * so no receipt field is ever silently stripped.
 */

import type { Context } from "hono";
import {
  DEFAULT_PRINTER_STUDIO_CONFIG,
  normalizeSiteCmsConfig,
  SAC_RESTAURANT_SERVICE,
  type PrinterStudioConfig,
} from "@limra/shared";
import { createRouter } from "../lib/openapi.js";
import { requireRole } from "../lib/auth.js";
import { cacheInvalidate } from "../lib/redis.js";
import { isMissingSchemaError, supabase } from "../lib/supabase.js";
import type { AppEnv } from "../lib/types.js";
import { loadLiveSiteCmsConfig } from "./cms.js";

const STAFF_READ_ROLES = [
  "owner",
  "admin",
  "manager",
  "cashier",
  "waiter",
  "kitchen",
  "delivery",
  "data_user",
] as const;

const ADMIN_WRITE_ROLES = ["owner", "admin", "manager"] as const;

// In-memory fallback if both DB tables are temporarily unavailable in a sandbox
let runtimePrinterSettings: PrinterStudioConfig | null = null;

const PRINTER_TABLE_COLUMNS = [
  "restaurant_name",
  "restaurant_address",
  "restaurant_phone",
  "restaurant_gstin",
  "restaurant_fssai",
  "bill_logo_url",
  "bill_show_logo",
  "bill_show_tax_summary",
  "cgst_rate",
  "sgst_rate",
  "bill_show_upi_qr",
  "bill_upi_id",
  "bill_upi_payee_name",
  "bill_qr_size",
  "bill_show_review_qr",
  "bill_review_url",
  "bill_review_heading",
  "bill_review_subtext",
  "bill_footer_message",
  "bill_header_text",
  "bill_paper_width",
  "kot_paper_width",
  "bill_auto_cut",
  "kot_auto_cut",
  "bill_bottom_feed",
  "kot_bottom_feed",
  "bill_font_size",
  "bill_font_weight",
  "bill_density",
  "kot_font_size",
  "auto_silent_print",
  "bill_printer_name",
  "kot_printer_name",
  "bill_copies",
  "kot_copies",
  "sac_code",
] as const;

function isColumnSchemaError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: unknown; message?: unknown; details?: unknown };
  const code = String(e.code || "").toUpperCase();
  const msg = String(e.message || e.details || "").toLowerCase();
  return (
    code === "PGRST204" ||
    code === "42703" ||
    msg.includes("pgrst204") ||
    msg.includes("schema cache") ||
    msg.includes("could not find the") ||
    msg.includes("column")
  );
}

function normalizePrinterPayload(
  raw: Record<string, unknown>,
  base: PrinterStudioConfig = DEFAULT_PRINTER_STUDIO_CONFIG
): PrinterStudioConfig {
  const cmsNormalized = normalizeSiteCmsConfig({
    printer_studio: {
      ...base,
      ...raw,
    },
  });
  const studio = cmsNormalized.printer_studio ?? { ...DEFAULT_PRINTER_STUDIO_CONFIG };
  const logoUrl = studio.bill_logo_url || studio.restaurant_logo || studio.logo_url || "/images/logo.png";
  const gstin = studio.gstin || studio.restaurant_gstin || "";
  const fssai = studio.fssai_number || studio.restaurant_fssai || "";
  const upiId = studio.upi_id || studio.bill_upi_id || "";
  const upiName = studio.upi_name || studio.bill_upi_payee_name || studio.restaurant_name || "LIMRA RESTAURANT";

  return {
    ...studio,
    logo_url: logoUrl,
    restaurant_logo: logoUrl,
    bill_logo_url: logoUrl,
    gstin,
    restaurant_gstin: gstin,
    fssai_number: fssai,
    restaurant_fssai: fssai,
    sac_code: studio.sac_code || SAC_RESTAURANT_SERVICE,
    upi_id: upiId,
    bill_upi_id: upiId,
    upi_name: upiName,
    bill_upi_payee_name: upiName,
  };
}

function pickDbRowValues(row: Record<string, unknown> | null | undefined): Record<string, unknown> {
  if (!row || typeof row !== "object") return {};
  const clean: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(row)) {
    if (val === undefined || val === null) continue;
    clean[key] = val;
  }
  return clean;
}

export async function loadMergedPrinterSettings(): Promise<PrinterStudioConfig> {
  let dbRow: Record<string, unknown> = {};
  try {
    const { data, error } = await supabase
      .from("printer_settings")
      .select("*")
      .limit(1)
      .maybeSingle();
    if (!error && data && typeof data === "object") {
      dbRow = pickDbRowValues(data as Record<string, unknown>);
    }
  } catch {
    // Non-fatal fallback
  }

  let cmsStudio: Record<string, unknown> = {};
  try {
    const cmsRes = await loadLiveSiteCmsConfig();
    if (cmsRes.config.printer_studio && typeof cmsRes.config.printer_studio === "object") {
      cmsStudio = pickDbRowValues(cmsRes.config.printer_studio as Record<string, unknown>);
    }
  } catch {
    // Non-fatal fallback
  }

  // Merge order: defaults -> DB table -> CMS printer_studio (which stores extended fields without stripping) -> runtime
  // For core columns present and non-empty in DB, preserve DB values when CMS hasn't overridden them.
  const combined: Record<string, unknown> = {
    ...DEFAULT_PRINTER_STUDIO_CONFIG,
    ...dbRow,
    ...cmsStudio,
    ...(runtimePrinterSettings ? pickDbRowValues(runtimePrinterSettings as Record<string, unknown>) : {}),
  };

  // Prefer non-empty DB regulatory/identity values if CMS field is empty
  for (const key of [
    "restaurant_name",
    "restaurant_address",
    "restaurant_phone",
    "restaurant_gstin",
    "restaurant_fssai",
    "bill_logo_url",
    "bill_upi_id",
    "bill_upi_payee_name",
    "bill_review_url",
  ] as const) {
    if (!String(combined[key] || "").trim() && String(dbRow[key] || "").trim()) {
      combined[key] = dbRow[key];
    }
  }

  return normalizePrinterPayload(combined, DEFAULT_PRINTER_STUDIO_CONFIG);
}

const app = createRouter();

app.get("/", async (c) => {
  const { auth, response } = await requireRole(c, [...STAFF_READ_ROLES]);
  if (!auth) return response;

  const settings = await loadMergedPrinterSettings();
  c.header("Cache-Control", "no-store");
  return c.json({ success: true, data: settings }, 200);
});

async function handleSavePrinterSettings(c: Context<AppEnv>) {
  const { auth, response } = await requireRole(c, [...ADMIN_WRITE_ROLES]);
  if (!auth) return response;

  const rawBody = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const patchInput =
    rawBody["settings"] && typeof rawBody["settings"] === "object"
      ? (rawBody["settings"] as Record<string, unknown>)
      : rawBody;

  const current = await loadMergedPrinterSettings();
  const nextSettings = normalizePrinterPayload(patchInput, current);
  const nowIso = new Date().toISOString();

  // 1. Build `public.printer_settings` column payload with PGRST204 retry stripping
  const dbPayload: Record<string, unknown> = {
    updated_at: nowIso,
  };
  const nextRec = nextSettings as Record<string, unknown>;
  for (const col of PRINTER_TABLE_COLUMNS) {
    if (nextRec[col] !== undefined) {
      dbPayload[col] = nextRec[col];
    }
  }

  const strippedColumns: string[] = [];
  let dbSaved = false;

  try {
    const { data: existing } = await supabase
      .from("printer_settings")
      .select("id")
      .limit(1)
      .maybeSingle();

    const existingId = (existing as { id?: string } | null)?.id;

    for (let attempt = 0; attempt < 16; attempt++) {
      const res = existingId
        ? await supabase.from("printer_settings").update(dbPayload).eq("id", existingId)
        : await supabase.from("printer_settings").insert([{ id: "default", ...dbPayload }]);

      if (!res.error) {
        dbSaved = true;
        break;
      }

      if (isMissingSchemaError(res.error) && !isColumnSchemaError(res.error)) {
        break;
      }

      if (!isColumnSchemaError(res.error)) {
        break;
      }

      const errMsg = String(res.error.message || "").toLowerCase();
      let strippedAny = false;
      for (const col of Object.keys(dbPayload)) {
        if (col === "updated_at") continue;
        if (errMsg.includes(col.toLowerCase())) {
          delete dbPayload[col];
          strippedColumns.push(col);
          strippedAny = true;
        }
      }
      if (!strippedAny) break;
    }
  } catch {
    // Continue to CMS JSONB persistence so nothing is lost
  }

  // 2. Mirror full normalized PrinterStudioConfig into `site_cms_config.config.printer_studio`
  let cmsSaved = false;
  try {
    const liveCms = await loadLiveSiteCmsConfig();
    const updatedCms = normalizeSiteCmsConfig(
      {
        printer_studio: nextSettings,
      },
      liveCms.config
    );
    const { error: cmsErr } = await supabase.from("site_cms_config").upsert(
      {
        id: "default",
        config: updatedCms,
        updated_by: auth.user?.email || auth.role || "admin",
        updated_at: nowIso,
      },
      { onConflict: "id" }
    );
    if (!cmsErr) {
      cmsSaved = true;
    }
  } catch {
    // Non-fatal fallback
  }

  runtimePrinterSettings = dbSaved || cmsSaved ? null : nextSettings;
  await cacheInvalidate("cms:");

  c.header("Cache-Control", "no-store");
  return c.json(
    {
      success: true,
      message: "Printer & thermal receipt settings saved.",
      data: nextSettings,
      persisted: dbSaved || cmsSaved,
      dbSaved,
      cmsSaved,
      strippedColumns,
    },
    200
  );
}

app.patch("/", handleSavePrinterSettings);
app.put("/", handleSavePrinterSettings);

export default app;
