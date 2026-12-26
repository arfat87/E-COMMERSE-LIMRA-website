/**
 * /api/menu — Canonical `public.menu_items` CRUD + `menu_overrides` sync
 *
 * Supports relative `/media/items/*.jpg` & `/uploads/*` paths,
 * `data_user.menu_edit` & `kitchen.oos_toggle` (availability-only) enforcement.
 */

import { MenuItemUpsertDto, MISSING_ITEM_PLACEHOLDER_URL, SAC_RESTAURANT_SERVICE } from "@limra/shared";
import { createRoute, createRouter, StandardErrorResponses, z } from "../lib/openapi.js";
import { hasRequiredRole, hasSectionAccess, requireAuth } from "../lib/auth.js";
import {
  getBaseMenuItems,
  healMenuRows,
  inferLegacyItemDiet,
  isPlaceholderImage,
  isSentinelCategory,
  isSentinelDishName,
  normalizeMenuPrice,
  sanitizeMenuImagePath,
} from "../lib/menu-catalog.js";
import { cacheGet, cacheInvalidate, cacheSet } from "../lib/redis.js";
import { jsonError } from "../lib/responses.js";
import { isMissingSchemaError, supabase } from "../lib/supabase.js";

function sanitizeImagePath(val: unknown): string {
  return sanitizeMenuImagePath(val);
}

function buildLegacyDescription(opts: {
  description?: string;
  name?: string;
  category?: string;
  diet?: string;
  image?: string;
  gst_applicable?: boolean;
  is_deleted?: boolean;
}): string {
  const rawDescStr = String(opts.description || "");
  const baseDesc = rawDescStr
    .replace(/\[NO_GST\]/g, "")
    .replace(/\[DELETED\]/g, "")
    .replace(/\[NAME:[^\]]*\]/g, "")
    .replace(/\[CAT:[^\]]*\]/g, "")
    .replace(/\[DIET:[^\]]*\]/g, "")
    .replace(/\[IMAGE:[^\]]*\]/g, "")
    .trim();

  const tags: string[] = [];
  if (opts.gst_applicable === false) tags.push("[NO_GST]");
  if (opts.is_deleted === true) tags.push("[DELETED]");
  if (opts.name) tags.push(`[NAME:${opts.name}]`);
  if (opts.category) tags.push(`[CAT:${opts.category}]`);
  if (opts.diet) tags.push(`[DIET:${opts.diet}]`);
  if (opts.image) tags.push(`[IMAGE:${opts.image}]`);

  return (tags.length > 0 ? `${tags.join(" ")} ${baseDesc}`.trim() : baseDesc).slice(0, 4000);
}

const app = createRouter();

const getMenuRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["Menu"],
  summary: "Retrieve public menu items (canonical menu_items with menu_overrides fallback)",
  responses: {
    200: { description: "Menu items list", content: { "application/json": { schema: z.record(z.string(), z.unknown()) } } },
  },
});

app.openapi(getMenuRoute, async (c) => {
  try {
    const cached = await cacheGet<{
      success: boolean;
      source: string;
      count: number;
      data: Array<Record<string, unknown>>;
    }>("menu:public");
    if (cached && Array.isArray(cached.data)) {
      c.header("Cache-Control", "public, s-maxage=60, stale-while-revalidate=300");
      return c.json(cached, 200);
    }
  } catch {
    // Cache read failure is non-fatal
  }

  const { data: menuRows, error: menuErr } = await supabase
    .from("menu_items")
    .select("*")
    .eq("is_deleted", false)
    .order("sort_order", { ascending: true })
    .order("id", { ascending: true });

  const baseCatalog = await getBaseMenuItems();

  if (!menuErr && Array.isArray(menuRows) && menuRows.length > 0) {
    const healed = healMenuRows(menuRows as Array<Record<string, unknown>>, baseCatalog);
    const payload = {
      success: true,
      source: "menu_items",
      count: healed.length,
      data: healed,
    };
    try {
      await cacheSet("menu:public", payload, 60);
    } catch {
      // Non-fatal
    }
    c.header("Cache-Control", "public, s-maxage=60, stale-while-revalidate=300");
    return c.json(payload, 200);
  }

  const { data: overrides, error: ovErr } = await supabase
    .from("menu_overrides")
    .select("*")
    .order("id", { ascending: true });

  if (ovErr && !isMissingSchemaError(ovErr) && menuErr && !isMissingSchemaError(menuErr)) {
    throw ovErr;
  }

  const rawOverrides = Array.isArray(overrides) ? (overrides as Array<Record<string, unknown>>) : [];
  const healedOverrides = healMenuRows(rawOverrides, baseCatalog, { isOverride: true });
  const payload = {
    success: true,
    source: "menu_overrides",
    count: healedOverrides.length,
    data: healedOverrides,
  };
  try {
    await cacheSet("menu:public", payload, 60);
  } catch {
    // Non-fatal
  }
  c.header("Cache-Control", "public, s-maxage=60, stale-while-revalidate=300");
  return c.json(payload, 200);
});

const postMenuRoute = createRoute({
  method: "post",
  path: "/",
  tags: ["Menu"],
  summary: "Create or upsert a dish in public.menu_items (+ menu_overrides sync)",
  responses: {
    ...StandardErrorResponses,
    200: { description: "Menu item saved", content: { "application/json": { schema: z.record(z.string(), z.unknown()) } } },
  },
});

app.openapi(postMenuRoute, async (c) => {
  const { auth, response } = await requireAuth(c);
  if (!auth) return response;

  const canManageMenu =
    hasRequiredRole(auth.role, ["owner", "manager", "admin"]) ||
    (auth.role === "data_user" && hasSectionAccess(auth, "data_user.menu_edit"));

  if (!canManageMenu) {
    return jsonError(c, {
      status: 403,
      code: "FORBIDDEN",
      message: `Forbidden. Role '${auth.role}' is not authorized to modify menu items.`,
    });
  }

  const rawBody = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const parsed = MenuItemUpsertDto.safeParse(rawBody);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return jsonError(c, {
      status: 400,
      code: "VALIDATION_ERROR",
      message: issue?.message || "Invalid menu item payload.",
    });
  }

  const dto = parsed.data;
  const baseCatalog = await getBaseMenuItems();
  const baseItem = dto.id ? baseCatalog.find((m) => Number(m.id) === Number(dto.id)) : undefined;

  const nowIso = new Date().toISOString();
  const cleanImage = sanitizeImagePath(
    !isPlaceholderImage(dto.image)
      ? dto.image
      : !isPlaceholderImage(baseItem?.image)
        ? baseItem?.image
        : MISSING_ITEM_PLACEHOLDER_URL
  );
  const cleanName =
    dto.name && !isSentinelDishName(dto.name)
      ? dto.name
      : baseItem?.name || dto.name || (dto.id ? `Dish #${dto.id}` : "New Dish");
  const cleanCategory =
    dto.category && !isSentinelCategory(dto.category)
      ? dto.category
      : baseItem?.category || "biryani";
  const cleanDiet =
    dto.diet ||
    baseItem?.diet ||
    inferLegacyItemDiet({ name: cleanName, category: cleanCategory });
  const cleanDesc = String(dto.description ?? baseItem?.description ?? "").slice(0, 4000);
  const cleanPrice = normalizeMenuPrice(dto.price);
  const cleanMrp = dto.mrp !== undefined && dto.mrp !== null ? normalizeMenuPrice(dto.mrp) : null;

  const menuItemPayload: Record<string, unknown> = {
    ...(dto.id ? { id: dto.id, legacy_menu_id: dto.id } : {}),
    name: cleanName,
    category: cleanCategory,
    diet: cleanDiet,
    price: cleanPrice,
    mrp: cleanMrp,
    description: cleanDesc,
    image: cleanImage,
    available: dto.available !== false,
    featured: dto.featured === true,
    gst_applicable: dto.gst_applicable !== false,
    sac_code: dto.sac_code || SAC_RESTAURANT_SERVICE,
    is_combo: dto.is_combo === true,
    combo_items: dto.combo_items || [],
    is_deleted: dto.is_deleted === true,
    sort_order: dto.sort_order ?? dto.id ?? 0,
    updated_at: nowIso,
  };

  let savedRow: Record<string, unknown> | null = null;
  try {
    const { data, error } = await supabase.from("menu_items").upsert(menuItemPayload).select();
    if (!error && Array.isArray(data) && data[0]) {
      savedRow = data[0] as Record<string, unknown>;
    } else if (error && !isMissingSchemaError(error)) {
      throw error;
    }
  } catch (err) {
    if (!isMissingSchemaError(err)) throw err;
  }

  const syncId = Number(savedRow?.["id"] || dto.id || 0);
  if (syncId > 0) {
    const overridePayload = {
      id: syncId,
      price: cleanPrice,
      mrp: cleanMrp,
      available: dto.available !== false,
      featured: dto.featured === true,
      description: buildLegacyDescription({
        description: cleanDesc,
        name: dto.name,
        category: dto.category,
        diet: dto.diet,
        image: dto.image ? cleanImage : undefined,
        gst_applicable: dto.gst_applicable,
        is_deleted: dto.is_deleted,
      }),
      updated_at: nowIso,
    };
    const { data: ovData, error: ovErr } = await supabase
      .from("menu_overrides")
      .upsert(overridePayload)
      .select();
    if (ovErr && !isMissingSchemaError(ovErr) && !savedRow) {
      throw ovErr;
    }
    if (!savedRow) {
      savedRow = ((ovData && ovData[0]) || overridePayload) as Record<string, unknown>;
    }
  }

  try {
    await cacheInvalidate("menu:");
  } catch {
    // Non-fatal
  }

  return c.json({ success: true, data: savedRow || menuItemPayload }, 200);
});

const patchMenuRoute = createRoute({
  method: "patch",
  path: "/",
  tags: ["Menu"],
  summary: "Update menu item or toggle kitchen out-of-stock availability",
  responses: {
    ...StandardErrorResponses,
    200: { description: "Menu item updated", content: { "application/json": { schema: z.record(z.string(), z.unknown()) } } },
  },
});

app.openapi(patchMenuRoute, async (c) => {
  const { auth, response } = await requireAuth(c);
  if (!auth) return response;

  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const id = body["id"];
  const available = body["available"];
  const price = body["price"];
  const mrp = body["mrp"];
  const featured = body["featured"];
  const description = body["description"];
  const name = body["name"];
  const category = body["category"];
  const diet = body["diet"];
  const image = body["image"];
  const gst_applicable = body["gst_applicable"];
  const is_deleted = body["is_deleted"];

  const hasMetadataOverrides =
    name !== undefined ||
    category !== undefined ||
    diet !== undefined ||
    image !== undefined ||
    gst_applicable !== undefined ||
    is_deleted !== undefined;

  const isOnlyAvailabilityToggle =
    available !== undefined &&
    price === undefined &&
    mrp === undefined &&
    featured === undefined &&
    description === undefined &&
    !hasMetadataOverrides;

  const canPatchMenu =
    hasRequiredRole(auth.role, ["owner", "manager", "admin"]) ||
    (auth.role === "data_user" && hasSectionAccess(auth, "data_user.menu_edit")) ||
    (isOnlyAvailabilityToggle &&
      auth.role === "kitchen" &&
      hasSectionAccess(auth, "kitchen.oos_toggle"));

  if (!canPatchMenu) {
    return jsonError(c, {
      status: 403,
      code: "FORBIDDEN",
      message: `Forbidden. Role '${auth.role}' is not authorized to update this menu item.`,
    });
  }

  const numericId = Number(id);
  if (!id || !Number.isFinite(numericId)) {
    return jsonError(c, {
      status: 400,
      code: "INVALID_ID",
      message: "Valid numeric item id is required.",
    });
  }

  const nowIso = new Date().toISOString();
  const menuPatch: Record<string, unknown> = { updated_at: nowIso };
  const ovPatch: Record<string, unknown> = { updated_at: nowIso };

  if (available !== undefined) {
    menuPatch["available"] = available === true;
    ovPatch["available"] = available === true;
  }
  if (price !== undefined) {
    const numPrice = normalizeMenuPrice(price, Number.NaN);
    if (Number.isNaN(numPrice) || numPrice < 0) {
      return jsonError(c, {
        status: 400,
        code: "INVALID_PRICE",
        message: "Price must be a valid non-negative number.",
      });
    }
    menuPatch["price"] = numPrice;
    ovPatch["price"] = numPrice;
  }
  if (mrp !== undefined) {
    const val = mrp ? Math.max(0, Number(mrp)) : null;
    menuPatch["mrp"] = val;
    ovPatch["mrp"] = val;
  }
  if (featured !== undefined) {
    menuPatch["featured"] = featured === true;
    ovPatch["featured"] = featured === true;
  }
  if (name !== undefined) menuPatch["name"] = String(name).trim().slice(0, 120);
  if (category !== undefined) menuPatch["category"] = String(category).trim().slice(0, 80);
  if (diet !== undefined) menuPatch["diet"] = String(diet).trim().slice(0, 20);
  if (image !== undefined) menuPatch["image"] = sanitizeImagePath(image);
  if (gst_applicable !== undefined) menuPatch["gst_applicable"] = gst_applicable !== false;
  if (is_deleted !== undefined) menuPatch["is_deleted"] = is_deleted === true;
  if (description !== undefined) menuPatch["description"] = String(description).slice(0, 4000);

  if (description !== undefined || hasMetadataOverrides) {
    ovPatch["description"] = buildLegacyDescription({
      description: description !== undefined ? String(description) : undefined,
      name: name !== undefined ? String(name).trim() : undefined,
      category: category !== undefined ? String(category).trim() : undefined,
      diet: diet !== undefined ? String(diet).trim() : undefined,
      image: image !== undefined ? sanitizeImagePath(image) : undefined,
      gst_applicable: typeof gst_applicable === "boolean" ? gst_applicable : undefined,
      is_deleted: typeof is_deleted === "boolean" ? is_deleted : undefined,
    });
  }

  let updatedRow: Record<string, unknown> | null = null;
  try {
    const { data: miData, error: miErr } = await supabase
      .from("menu_items")
      .update(menuPatch)
      .eq("id", numericId)
      .select();
    if (!miErr && Array.isArray(miData) && miData[0]) {
      updatedRow = miData[0] as Record<string, unknown>;
    }
  } catch {
    // Fallback
  }

  const { data: ovData, error: ovErr } = await supabase
    .from("menu_overrides")
    .update(ovPatch)
    .eq("id", numericId)
    .select();

  if (!updatedRow && !ovErr && (!ovData || ovData.length === 0)) {
    const baseCatalog = await getBaseMenuItems();
    const baseItem = baseCatalog.find((m) => Number(m.id) === numericId);
    const resolvedPrice =
      ovPatch["price"] !== undefined
        ? Number(ovPatch["price"])
        : baseItem
          ? Number(baseItem.price)
          : undefined;
    if (resolvedPrice !== undefined && Number.isFinite(resolvedPrice)) {
      const upsertPayload = {
        id: numericId,
        price: resolvedPrice,
        available: ovPatch["available"] !== undefined ? ovPatch["available"] : true,
        ...(ovPatch["mrp"] !== undefined ? { mrp: ovPatch["mrp"] } : {}),
        ...(ovPatch["featured"] !== undefined ? { featured: ovPatch["featured"] } : {}),
        ...(ovPatch["description"] !== undefined ? { description: ovPatch["description"] } : {}),
        updated_at: nowIso,
      };
      const { data: upData } = await supabase
        .from("menu_overrides")
        .upsert(upsertPayload)
        .select();
      updatedRow = ((upData && upData[0]) || upsertPayload) as Record<string, unknown>;
    }
  } else if (!updatedRow && ovData && ovData[0]) {
    updatedRow = ovData[0] as Record<string, unknown>;
  }

  if (!updatedRow) {
    return jsonError(c, {
      status: 404,
      code: "MENU_ITEM_NOT_FOUND",
      message: "Menu item not found.",
    });
  }

  try {
    await cacheInvalidate("menu:");
  } catch {
    // Non-fatal
  }

  return c.json(
    {
      success: true,
      message: "Menu item updated successfully",
      data: updatedRow,
    },
    200
  );
});

const deleteMenuRoute = createRoute({
  method: "delete",
  path: "/",
  tags: ["Menu"],
  summary: "Soft-delete a menu item",
  responses: {
    ...StandardErrorResponses,
    200: { description: "Menu item soft-deleted", content: { "application/json": { schema: z.record(z.string(), z.unknown()) } } },
  },
});

app.openapi(deleteMenuRoute, async (c) => {
  const { auth, response } = await requireAuth(c);
  if (!auth) return response;

  const canManageMenu =
    hasRequiredRole(auth.role, ["owner", "manager", "admin"]) ||
    (auth.role === "data_user" && hasSectionAccess(auth, "data_user.menu_edit"));

  if (!canManageMenu) {
    return jsonError(c, {
      status: 403,
      code: "FORBIDDEN",
      message: `Forbidden. Role '${auth.role}' is not authorized to delete menu items.`,
    });
  }

  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const numericId = Number(body["id"] ?? c.req.query("id"));
  if (!Number.isFinite(numericId) || numericId <= 0) {
    return jsonError(c, {
      status: 400,
      code: "INVALID_ID",
      message: "Valid numeric item id is required.",
    });
  }

  const nowIso = new Date().toISOString();
  await Promise.allSettled([
    supabase
      .from("menu_items")
      .update({ is_deleted: true, available: false, updated_at: nowIso })
      .eq("id", numericId),
    supabase
      .from("menu_overrides")
      .update({ available: false, description: "[DELETED]", updated_at: nowIso })
      .eq("id", numericId),
  ]);

  try {
    await cacheInvalidate("menu:");
  } catch {
    // Non-fatal
  }

  return c.json({ success: true, message: "Menu item deleted", id: numericId }, 200);
});

export default app;
