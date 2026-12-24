/**
 * @limra/api — DB-Backed Delivery Pricing & Website Media Config Loader/Saver
 * Uses @limra/shared normalizers and Egra Haversine pricing invariants.
 */

import {
  DEFAULT_DELIVERY_PRICING,
  DEFAULT_WEBSITE_MEDIA,
  normalizeDeliveryPricingConfig,
  normalizeWebsiteMedia,
  type DeliveryPricingConfig,
  type WebsiteMediaConfig,
} from "@limra/shared";
import { isMissingSchemaError, supabase, type DynamicSupabaseClient } from "./supabase.js";

let runtimeDeliveryPricing: DeliveryPricingConfig | null = null;
let runtimeWebsiteMedia: WebsiteMediaConfig | null = null;

export async function getDeliveryPricingAndMedia(
  dbClient: DynamicSupabaseClient = supabase
): Promise<{
  deliveryPricing: DeliveryPricingConfig;
  websiteMedia: WebsiteMediaConfig;
  schemaReady: boolean;
}> {
  let dbPricing: Record<string, unknown> | null = null;
  let dbMedia: Record<string, unknown> | null = null;
  let schemaReady = false;

  for (const table of ["store_settings", "printer_settings"]) {
    try {
      const { data, error } = await dbClient.from(table).select("*").limit(1);
      if (!error && Array.isArray(data) && data.length > 0 && data[0]) {
        const row = data[0] as Record<string, unknown>;
        if (row["delivery_pricing"] && typeof row["delivery_pricing"] === "object") {
          dbPricing = dbPricing || { ...(row["delivery_pricing"] as Record<string, unknown>) };
          schemaReady = true;
        }
        if (row["min_order_above_5km"] !== undefined && row["min_order_above_5km"] !== null) {
          dbPricing = dbPricing || {};
          if (dbPricing["min_order_above_5km"] === undefined) {
            dbPricing["min_order_above_5km"] = row["min_order_above_5km"];
          }
        }
        if (row["min_order_above_10km"] !== undefined && row["min_order_above_10km"] !== null) {
          dbPricing = dbPricing || {};
          if (dbPricing["min_order_above_10km"] === undefined) {
            dbPricing["min_order_above_10km"] = row["min_order_above_10km"];
          }
        }
        if (row["website_media"] && typeof row["website_media"] === "object") {
          dbMedia = dbMedia || (row["website_media"] as Record<string, unknown>);
          schemaReady = true;
        }
      }
    } catch {
      // Ignore
    }
    if (dbPricing && dbMedia) break;
  }

  const effectivePricing =
    !schemaReady && runtimeDeliveryPricing ? runtimeDeliveryPricing : dbPricing || {};
  const effectiveMedia =
    !schemaReady && runtimeWebsiteMedia ? runtimeWebsiteMedia : dbMedia || {};

  return {
    deliveryPricing: normalizeDeliveryPricingConfig(effectivePricing, DEFAULT_DELIVERY_PRICING),
    websiteMedia: normalizeWebsiteMedia(effectiveMedia, DEFAULT_WEBSITE_MEDIA),
    schemaReady,
  };
}

export async function saveDeliveryPricingAndMedia(
  opts: { delivery_pricing?: unknown; website_media?: unknown } = {},
  dbClient: DynamicSupabaseClient = supabase
) {
  const current = await getDeliveryPricingAndMedia(dbClient);
  const nextPricing =
    opts.delivery_pricing !== undefined
      ? normalizeDeliveryPricingConfig(
          opts.delivery_pricing as Record<string, unknown>,
          current.deliveryPricing
        )
      : current.deliveryPricing;
  const nextMedia =
    opts.website_media !== undefined
      ? normalizeWebsiteMedia(opts.website_media as Record<string, unknown>, current.websiteMedia)
      : current.websiteMedia;

  const nowIso = new Date().toISOString();
  const dbPatch: Record<string, unknown> = {
    ...(opts.delivery_pricing !== undefined ? { delivery_pricing: nextPricing } : {}),
    ...(opts.website_media !== undefined ? { website_media: nextMedia } : {}),
    updated_at: nowIso,
  };

  let persisted = false;
  let schemaPending = false;

  if (opts.delivery_pricing !== undefined || opts.website_media !== undefined) {
    try {
      const { data: ssRows, error: selErr } = await dbClient
        .from("store_settings")
        .select("store_id")
        .limit(1);
      if (selErr) {
        if (isMissingSchemaError(selErr)) schemaPending = true;
      } else if (Array.isArray(ssRows) && ssRows.length > 0 && ssRows[0]?.store_id) {
        const { error } = await dbClient
          .from("store_settings")
          .update(dbPatch)
          .eq("store_id", ssRows[0].store_id);
        if (!error) persisted = true;
        else if (isMissingSchemaError(error)) schemaPending = true;
      } else {
        const { error } = await dbClient.from("store_settings").insert([dbPatch]);
        if (!error) persisted = true;
        else if (isMissingSchemaError(error)) schemaPending = true;
      }
    } catch (err) {
      if (isMissingSchemaError(err)) schemaPending = true;
    }

    try {
      const { data: psRows, error: psSelErr } = await dbClient
        .from("printer_settings")
        .select("id")
        .limit(1);
      if (!psSelErr && Array.isArray(psRows) && psRows.length > 0 && psRows[0]?.id) {
        const { error } = await dbClient
          .from("printer_settings")
          .update(dbPatch)
          .eq("id", psRows[0].id);
        if (!error) persisted = true;
        else if (isMissingSchemaError(error)) schemaPending = true;
      }
    } catch (err) {
      if (isMissingSchemaError(err)) schemaPending = true;
    }

    if (!persisted) {
      runtimeDeliveryPricing = nextPricing;
      runtimeWebsiteMedia = nextMedia;
    } else {
      runtimeDeliveryPricing = null;
      runtimeWebsiteMedia = null;
    }
  }

  return {
    deliveryPricing: nextPricing,
    websiteMedia: nextMedia,
    persisted,
    schemaPending: !persisted && schemaPending,
  };
}
