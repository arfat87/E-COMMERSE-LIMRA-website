/**
 * /api/cms — LIMRA Super Admin Website CMS, Blog/Letters, Dynamic Categories,
 * Media Library & Multi-Panel Feature Switches (Mounted inside sole api/index.ts)
 */

import { randomUUID } from "node:crypto";
import type { Context } from "hono";
import {
  BlogPostUpsertDto,
  DEFAULT_SITE_CMS_CONFIG,
  MenuCategoryUpsertDto,
  MISSING_ITEM_PLACEHOLDER_URL,
  normalizeSiteCmsConfig,
  type BlogPostRecord,
  type MediaLibraryAsset,
  type MenuCategoryRecord,
  type PaginationMeta,
  type SiteCmsConfig,
} from "@limra/shared";
import { createRoute, createRouter, StandardErrorResponses, z } from "../lib/openapi.js";
import { authenticateRequest, hasRequiredRole, requireRole } from "../lib/auth.js";
import { saveAlertSettings } from "../lib/alert-engine.js";
import { getDeliveryPricingAndMedia, saveDeliveryPricingAndMedia } from "../lib/delivery-pricing.js";
import { cacheGet, cacheInvalidate, cacheSet } from "../lib/redis.js";
import { jsonError } from "../lib/responses.js";
import { isMissingSchemaError, supabase } from "../lib/supabase.js";
import type { AppEnv } from "../lib/types.js";

// Runtime fallback stores when migration 20261225010000 is not yet applied
let runtimeCmsConfig: SiteCmsConfig | null = null;
const runtimeBlogPosts = new Map<string, BlogPostRecord>();
const runtimeCategories = new Map<string, MenuCategoryRecord>();
const runtimeMediaLibrary = new Map<string, MediaLibraryAsset>();

const BUILTIN_MEDIA_PRESETS: MediaLibraryAsset[] = [
  { id: "preset-logo", url: "/images/logo.png", filename: "logo.png", folder: "logo", size_kb: 82, created_at: "2026-01-01T00:00:00Z" },
  { id: "preset-hero", url: "/images/hero_bg.png", filename: "hero_bg.png", folder: "hero", size_kb: 180, created_at: "2026-01-01T00:00:00Z" },
  { id: "preset-ext", url: "/images/restaurant_exterior.png", filename: "restaurant_exterior.png", folder: "gallery", size_kb: 165, created_at: "2026-01-01T00:00:00Z" },
  { id: "preset-about", url: "/images/about.jpg", filename: "about.jpg", folder: "gallery", size_kb: 120, created_at: "2026-01-01T00:00:00Z" },
  { id: "preset-missing-placeholder", url: MISSING_ITEM_PLACEHOLDER_URL, filename: "missing-item-placeholder.webp", folder: "menu", size_kb: 95, created_at: "2026-01-01T00:00:00Z" },
  { id: "preset-food", url: "/images/placeholder_food.jpg", filename: "placeholder_food.jpg", folder: "menu", size_kb: 126, created_at: "2026-01-01T00:00:00Z" },
  { id: "preset-bev", url: "/images/placeholder_beverage.jpg", filename: "placeholder_beverage.jpg", folder: "menu", size_kb: 109, created_at: "2026-01-01T00:00:00Z" },
  { id: "preset-des", url: "/images/placeholder_dessert.jpg", filename: "placeholder_dessert.jpg", folder: "menu", size_kb: 134, created_at: "2026-01-01T00:00:00Z" },
];

export function registerRuntimeMediaAsset(asset: MediaLibraryAsset): void {
  runtimeMediaLibrary.set(asset.id, asset);
}

function slugify(text: string): string {
  const base = String(text || "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return base || `post-${Date.now()}`;
}

export async function loadLiveSiteCmsConfig(): Promise<{
  config: SiteCmsConfig;
  schemaPending: boolean;
}> {
  let schemaPending = false;
  let dbRaw: Record<string, unknown> | null = null;

  try {
    const { data, error } = await supabase
      .from("site_cms_config")
      .select("config, updated_at")
      .eq("id", "default")
      .maybeSingle();

    if (error) {
      if (isMissingSchemaError(error)) {
        schemaPending = true;
      }
    } else if (data && typeof (data as Record<string, unknown>)["config"] === "object") {
      dbRaw = (data as Record<string, unknown>)["config"] as Record<string, unknown>;
    }
  } catch (err) {
    if (isMissingSchemaError(err)) schemaPending = true;
  }

  // Merge legacy website_media as baseline fallback if site_cms_config has no media set yet
  let mergedBase: SiteCmsConfig = { ...DEFAULT_SITE_CMS_CONFIG };
  try {
    const pm = await getDeliveryPricingAndMedia(supabase);
    if (pm?.websiteMedia) {
      mergedBase = normalizeSiteCmsConfig(
        {
          logo_url: pm.websiteMedia.profile_photo_url || DEFAULT_SITE_CMS_CONFIG.logo_url,
          hero_bg_url: pm.websiteMedia.hero_bg_url || DEFAULT_SITE_CMS_CONFIG.hero_bg_url,
          about_photo_url: pm.websiteMedia.about_photo_url || DEFAULT_SITE_CMS_CONFIG.about_photo_url,
          exterior_photo_url:
            pm.websiteMedia.exterior_photo_url || DEFAULT_SITE_CMS_CONFIG.exterior_photo_url,
          promo_banner_url: pm.websiteMedia.promo_banner_url || DEFAULT_SITE_CMS_CONFIG.promo_banner_url,
          ...(pm.websiteMedia.hero_headline ? { hero_headline: pm.websiteMedia.hero_headline } : {}),
          ...(pm.websiteMedia.hero_tagline ? { hero_tagline: pm.websiteMedia.hero_tagline } : {}),
        },
        DEFAULT_SITE_CMS_CONFIG
      );
    }
  } catch {
    // Non-fatal
  }

  if (dbRaw && Object.keys(dbRaw).length > 0) {
    return {
      config: normalizeSiteCmsConfig(dbRaw, mergedBase),
      schemaPending: false,
    };
  }

  if (runtimeCmsConfig) {
    return {
      config: normalizeSiteCmsConfig(runtimeCmsConfig, mergedBase),
      schemaPending,
    };
  }

  return { config: mergedBase, schemaPending };
}

async function loadBlogPosts(includeDrafts: boolean): Promise<{
  posts: BlogPostRecord[];
  schemaPending: boolean;
}> {
  try {
    let query = supabase
      .from("blog_posts")
      .select("*")
      .order("is_pinned", { ascending: false })
      .order("published_at", { ascending: false })
      .limit(50);

    if (!includeDrafts) {
      query = query.eq("published", true);
    }
    const { data, error } = await query;
    if (!error && Array.isArray(data)) {
      return { posts: data as BlogPostRecord[], schemaPending: false };
    }
    if (error && !isMissingSchemaError(error)) {
      throw error;
    }
  } catch (err) {
    if (!isMissingSchemaError(err)) throw err;
  }

  const list = Array.from(runtimeBlogPosts.values())
    .filter((p) => includeDrafts || p.published)
    .sort((a, b) => Number(b.is_pinned) - Number(a.is_pinned) || b.published_at.localeCompare(a.published_at));
  return { posts: list, schemaPending: true };
}

async function loadMenuCategories(includeHidden: boolean): Promise<{
  categories: MenuCategoryRecord[];
  schemaPending: boolean;
}> {
  try {
    let query = supabase
      .from("menu_categories")
      .select("*")
      .order("sort_order", { ascending: true })
      .order("label", { ascending: true });
    if (!includeHidden) {
      query = query.eq("visible", true);
    }
    const { data, error } = await query;
    if (!error && Array.isArray(data)) {
      return { categories: data as MenuCategoryRecord[], schemaPending: false };
    }
    if (error && !isMissingSchemaError(error)) {
      throw error;
    }
  } catch (err) {
    if (!isMissingSchemaError(err)) throw err;
  }

  const list = Array.from(runtimeCategories.values())
    .filter((cat) => includeHidden || cat.visible)
    .sort((a, b) => a.sort_order - b.sort_order || a.label.localeCompare(b.label));
  return { categories: list, schemaPending: true };
}

const app = createRouter();

// ---------------------------------------------------------------------------
// 1. Master Site CMS Config (GET / PATCH / PUT /api/cms)
// ---------------------------------------------------------------------------

const getCmsRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["CMS"],
  summary: "Fetch public website CMS config, published blog/letters, categories & panel switches",
  responses: {
    200: {
      description: "Live CMS payload",
      content: { "application/json": { schema: z.record(z.string(), z.unknown()) } },
    },
  },
});

app.openapi(getCmsRoute, async (c) => {
  const wantDrafts = String(c.req.query("includeDrafts") || "").toLowerCase() === "true";
  let includeDrafts = false;
  if (wantDrafts) {
    const auth = await authenticateRequest(c);
    if (auth && hasRequiredRole(auth.role, ["owner", "admin", "manager"])) {
      includeDrafts = true;
    }
  }

  if (!includeDrafts) {
    const cached = await cacheGet<Record<string, unknown>>("cms:public");
    if (cached) {
      c.header("Cache-Control", "public, s-maxage=60, stale-while-revalidate=300");
      return c.json({ success: true, data: cached, cached: true }, 200);
    }
  }

  const [cmsRes, postsRes, catsRes] = await Promise.all([
    loadLiveSiteCmsConfig(),
    loadBlogPosts(includeDrafts),
    loadMenuCategories(includeDrafts),
  ]);

  const dataPayload = {
    config: cmsRes.config,
    posts: postsRes.posts,
    categories: catsRes.categories,
    schemaPending: cmsRes.schemaPending || postsRes.schemaPending || catsRes.schemaPending,
  };

  if (includeDrafts) {
    c.header("Cache-Control", "no-store");
  } else {
    c.header("Cache-Control", "public, s-maxage=60, stale-while-revalidate=300");
    await cacheSet("cms:public", dataPayload, 60);
  }

  return c.json({ success: true, data: dataPayload }, 200);
});

async function handleSaveCmsConfig(c: Context<AppEnv>) {
  const { auth, response } = await requireRole(c, ["owner", "admin", "manager"]);
  if (!auth) return response;

  const rawBody = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const patchInput =
    rawBody["config"] && typeof rawBody["config"] === "object"
      ? (rawBody["config"] as Record<string, unknown>)
      : rawBody;

  const current = await loadLiveSiteCmsConfig();
  const nextConfig = normalizeSiteCmsConfig(patchInput, current.config);
  const nowIso = new Date().toISOString();

  let persisted = false;
  let schemaPending = false;

  try {
    const { error } = await supabase.from("site_cms_config").upsert(
      {
        id: "default",
        config: nextConfig,
        updated_by: auth.user?.email || auth.role || "admin",
        updated_at: nowIso,
      },
      { onConflict: "id" }
    );
    if (!error) {
      persisted = true;
      runtimeCmsConfig = null;
    } else if (isMissingSchemaError(error)) {
      schemaPending = true;
      runtimeCmsConfig = nextConfig;
    } else {
      throw error;
    }
  } catch (err) {
    if (isMissingSchemaError(err)) {
      schemaPending = true;
      runtimeCmsConfig = nextConfig;
    } else {
      throw err;
    }
  }

  // Keep legacy website_media and store online status synchronized
  await Promise.allSettled([
    saveDeliveryPricingAndMedia(
      {
        website_media: {
          profile_photo_url: nextConfig.logo_url,
          hero_bg_url: nextConfig.hero_bg_url,
          about_photo_url: nextConfig.about_photo_url,
          exterior_photo_url: nextConfig.exterior_photo_url,
          promo_banner_url: nextConfig.promo_banner_url,
          hero_headline: nextConfig.hero_headline,
          hero_tagline: nextConfig.hero_tagline,
        },
      },
      supabase
    ),
    saveAlertSettings(
      {
        store_accepting_online_orders: nextConfig.online_ordering_enabled,
      },
      supabase
    ),
  ]);

  await cacheInvalidate("cms:");

  return c.json(
    {
      success: true,
      message: schemaPending
        ? "CMS config applied in runtime memory. Apply migration 20261225010000 for permanent DB persistence."
        : "Website CMS & panel controls saved.",
      data: {
        config: nextConfig,
        persisted,
        schemaPending,
      },
    },
    200
  );
}

app.patch("/", handleSaveCmsConfig);
app.put("/", handleSaveCmsConfig);

// ---------------------------------------------------------------------------
// 2. Blog Posts, Chef Letters & Festival Offers (/api/cms/posts)
// ---------------------------------------------------------------------------

app.get("/posts", async (c) => {
  const wantDrafts = String(c.req.query("includeDrafts") || "").toLowerCase() === "true";
  let includeDrafts = false;
  if (wantDrafts) {
    const auth = await authenticateRequest(c);
    if (auth && hasRequiredRole(auth.role, ["owner", "admin", "manager"])) {
      includeDrafts = true;
    }
  }
  const res = await loadBlogPosts(includeDrafts);
  return c.json({ success: true, data: res.posts, schemaPending: res.schemaPending }, 200);
});

async function handleUpsertPost(c: Context<AppEnv>) {
  const { auth, response } = await requireRole(c, ["owner", "admin", "manager"]);
  if (!auth) return response;

  const rawBody = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const parsed = BlogPostUpsertDto.safeParse(rawBody);
  if (!parsed.success) {
    return jsonError(c, {
      status: 400,
      code: "VALIDATION_ERROR",
      message: parsed.error.issues[0]?.message || "Invalid blog post payload.",
    });
  }

  const dto = parsed.data;
  const nowIso = new Date().toISOString();
  const id = dto.id || randomUUID();
  const slug = dto.slug ? slugify(dto.slug) : `${slugify(dto.title)}-${id.slice(0, 6)}`;
  const record: BlogPostRecord = {
    id,
    slug,
    title: dto.title.trim(),
    subtitle: dto.subtitle.trim(),
    excerpt: dto.excerpt.trim() || dto.content.trim().slice(0, 180),
    content: dto.content.trim(),
    cover_image_url: dto.cover_image_url.trim() || "/images/placeholder_food.jpg",
    author_name: dto.author_name.trim() || "LIMRA Kitchen",
    category: dto.category,
    is_pinned: dto.is_pinned,
    published: dto.published,
    published_at: nowIso,
    updated_at: nowIso,
  };

  try {
    const { data, error } = await supabase
      .from("blog_posts")
      .upsert(record, { onConflict: "id" })
      .select()
      .maybeSingle();
    if (!error && data) {
      await cacheInvalidate("cms:");
      return c.json({ success: true, data }, 200);
    }
    if (error && !isMissingSchemaError(error)) throw error;
  } catch (err) {
    if (!isMissingSchemaError(err)) throw err;
  }

  runtimeBlogPosts.set(record.id, record);
  await cacheInvalidate("cms:");
  return c.json({ success: true, data: record, schemaPending: true }, 200);
}

app.post("/posts", handleUpsertPost);
app.patch("/posts", handleUpsertPost);

app.delete("/posts", async (c) => {
  const { auth, response } = await requireRole(c, ["owner", "admin", "manager"]);
  if (!auth) return response;

  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const id = String(body["id"] || c.req.query("id") || "").trim();
  if (!id) {
    return jsonError(c, { status: 400, code: "ID_REQUIRED", message: "Post id is required." });
  }

  try {
    const { error } = await supabase.from("blog_posts").delete().eq("id", id);
    if (!error) {
      runtimeBlogPosts.delete(id);
      await cacheInvalidate("cms:");
      return c.json({ success: true, deletedId: id }, 200);
    }
    if (!isMissingSchemaError(error)) throw error;
  } catch (err) {
    if (!isMissingSchemaError(err)) throw err;
  }

  runtimeBlogPosts.delete(id);
  await cacheInvalidate("cms:");
  return c.json({ success: true, deletedId: id, schemaPending: true }, 200);
});

// ---------------------------------------------------------------------------
// 3. Dynamic Menu Categories (/api/cms/categories)
// ---------------------------------------------------------------------------

app.get("/categories", async (c) => {
  const includeHidden = String(c.req.query("includeHidden") || "").toLowerCase() === "true";
  const res = await loadMenuCategories(includeHidden);
  return c.json({ success: true, data: res.categories, schemaPending: res.schemaPending }, 200);
});

async function handleUpsertCategory(c: Context<AppEnv>) {
  const { auth, response } = await requireRole(c, ["owner", "admin", "manager"]);
  if (!auth) return response;

  const rawBody = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const parsed = MenuCategoryUpsertDto.safeParse(rawBody);
  if (!parsed.success) {
    return jsonError(c, {
      status: 400,
      code: "VALIDATION_ERROR",
      message: parsed.error.issues[0]?.message || "Invalid category payload.",
    });
  }

  const dto = parsed.data;
  const nowIso = new Date().toISOString();
  const slug = dto.slug.trim().toLowerCase();
  const payload = {
    ...(dto.id ? { id: dto.id } : {}),
    slug,
    label: dto.label.trim(),
    emoji: dto.emoji.trim() || "🍛",
    sort_order: dto.sort_order,
    visible: dto.visible,
    banner_image_url: dto.banner_image_url.trim(),
    updated_at: nowIso,
  };

  try {
    const { data, error } = await supabase
      .from("menu_categories")
      .upsert(payload, { onConflict: "slug" })
      .select()
      .maybeSingle();
    if (!error && data) {
      await cacheInvalidate("cms:");
      return c.json({ success: true, data }, 200);
    }
    if (error && !isMissingSchemaError(error)) throw error;
  } catch (err) {
    if (!isMissingSchemaError(err)) throw err;
  }

  const fallback: MenuCategoryRecord = {
    id: dto.id || randomUUID(),
    slug,
    label: payload.label,
    emoji: payload.emoji,
    sort_order: payload.sort_order,
    visible: payload.visible,
    banner_image_url: payload.banner_image_url,
  };
  runtimeCategories.set(slug, fallback);
  await cacheInvalidate("cms:");
  return c.json({ success: true, data: fallback, schemaPending: true }, 200);
}

app.post("/categories", handleUpsertCategory);
app.patch("/categories", handleUpsertCategory);

app.delete("/categories", async (c) => {
  const { auth, response } = await requireRole(c, ["owner", "admin", "manager"]);
  if (!auth) return response;

  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const slug = String(body["slug"] || c.req.query("slug") || "").trim().toLowerCase();
  const id = String(body["id"] || c.req.query("id") || "").trim();
  if (!slug && !id) {
    return jsonError(c, {
      status: 400,
      code: "ID_REQUIRED",
      message: "Category slug or id is required.",
    });
  }

  try {
    const query = id
      ? supabase.from("menu_categories").delete().eq("id", id)
      : supabase.from("menu_categories").delete().eq("slug", slug);
    const { error } = await query;
    if (!error) {
      if (slug) runtimeCategories.delete(slug);
      await cacheInvalidate("cms:");
      return c.json({ success: true, deleted: id || slug }, 200);
    }
    if (!isMissingSchemaError(error)) throw error;
  } catch (err) {
    if (!isMissingSchemaError(err)) throw err;
  }

  if (slug) runtimeCategories.delete(slug);
  await cacheInvalidate("cms:");
  return c.json({ success: true, deleted: id || slug, schemaPending: true }, 200);
});

// ---------------------------------------------------------------------------
// 4. Central Media Library (/api/cms/media)
// ---------------------------------------------------------------------------

app.get("/media", async (c) => {
  const { auth, response } = await requireRole(c, ["owner", "admin", "manager", "data_user"]);
  if (!auth) return response;

  const folder = String(c.req.query("folder") || "").trim().toLowerCase();
  const pageParam = c.req.query("page");
  const limitParam = c.req.query("limit");

  let dbAssets: MediaLibraryAsset[] = [];

  try {
    let query = supabase
      .from("media_library")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(200);
    if (folder && folder !== "all") {
      query = query.eq("folder", folder);
    }
    const { data, error } = await query;
    if (!error && Array.isArray(data)) {
      dbAssets = data as MediaLibraryAsset[];
    }
  } catch {
    // Non-fatal fallback
  }

  const runtimeList = Array.from(runtimeMediaLibrary.values()).filter(
    (m) => !folder || folder === "all" || m.folder === folder
  );
  const presets = BUILTIN_MEDIA_PRESETS.filter(
    (m) => !folder || folder === "all" || m.folder === folder
  );

  const seenUrls = new Set<string>();
  const combined: MediaLibraryAsset[] = [];
  for (const item of [...dbAssets, ...runtimeList, ...presets]) {
    if (!item.url || seenUrls.has(item.url)) continue;
    seenUrls.add(item.url);
    combined.push(item);
  }

  const total = combined.length;
  const page = Math.max(1, parseInt(pageParam || "1", 10) || 1);
  const limit = Math.min(200, Math.max(1, parseInt(limitParam || "100", 10) || 100));
  const offset = (page - 1) * limit;
  const paged = pageParam || limitParam ? combined.slice(offset, offset + limit) : combined;
  const pagination: PaginationMeta = {
    page,
    limit,
    offset,
    total,
    hasMore: offset + paged.length < total,
  };

  return c.json({ success: true, data: paged, pagination }, 200);
});

app.delete("/media", async (c) => {
  const { auth, response } = await requireRole(c, ["owner", "admin", "manager"]);
  if (!auth) return response;

  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const id = String(body["id"] || c.req.query("id") || "").trim();
  if (!id || id.startsWith("preset-")) {
    return jsonError(c, {
      status: 400,
      code: "INVALID_MEDIA_ID",
      message: "Provide a valid uploaded media asset ID.",
    });
  }

  try {
    await supabase.from("media_library").delete().eq("id", id);
  } catch {
    // Ignore
  }
  runtimeMediaLibrary.delete(id);
  await cacheInvalidate("cms:");
  return c.json({ success: true, deletedId: id }, 200);
});

export default app;
