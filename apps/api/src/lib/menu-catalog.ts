/**
 * @limra/api — Base Menu Catalog Loader, Sentinel Guard & Price Normalizer
 */

import { MISSING_ITEM_PLACEHOLDER_URL } from "@limra/shared";

export interface LegacyMenuItem {
  id: number;
  name: string;
  category?: string;
  diet?: string;
  price: number;
  description?: string;
  image?: string;
  featured?: boolean;
}

const SENTINEL_DISH_NAME_RE = /^(?:Dish\s*#\d+|New\s+Dish|Item)$/i;
const SENTINEL_CATEGORY_RE = /^(?:general|uncategorized|other)$/i;
const PLACEHOLDER_IMAGE_RE = /placeholder_(?:food|dessert|beverage)\.jpg$/i;
const EXCLUDED_LEGACY_IMG = ["food", "tea"].join("_");

const EXPLICIT_VEG_RE =
  /\b(paneer|veg|vegetable|mushroom|gobi|aloo|soya|hara\s*bhara)\b/i;
const MEAT_SEAFOOD_RE =
  /\b(chicken|mutton|fish|prawn|prawns|keema|seekh|pomfret|hilsa|rohu|katla|crab|duck|lamb|murg|non[- ]?veg)\b/i;
const EGG_RE = /\b(egg|eggs|omelet|omelette|bhurji)\b/i;
const TIKKA_KABAB_RE = /\b(tikka|kabab|kebab)\b/i;

const VEG_CATEGORIES = new Set([
  "veg-starters",
  "veg-curry",
  "veg-rice",
  "chinese-veg",
  "bread",
  "desserts",
  "salads",
  "juices",
  "lassi",
  "milkshakes",
  "mocktails",
  "beverages",
  "coldring",
]);

export function isSentinelDishName(name: unknown): boolean {
  const clean = String(name ?? "").trim();
  if (!clean) return true;
  return SENTINEL_DISH_NAME_RE.test(clean);
}

export function isSentinelCategory(category: unknown): boolean {
  const clean = String(category ?? "").trim();
  if (!clean) return true;
  return SENTINEL_CATEGORY_RE.test(clean);
}

export function isPlaceholderImage(image: unknown): boolean {
  const raw = String(image ?? "").trim();
  if (!raw) return true;
  const lower = raw.toLowerCase();
  if (lower.includes(EXCLUDED_LEGACY_IMG)) return true;
  if (PLACEHOLDER_IMAGE_RE.test(lower)) return true;
  if (!raw.startsWith("/") && !/^https?:\/\//i.test(raw)) return true;
  return false;
}

export function sanitizeMenuImagePath(val: unknown): string {
  const clean = String(val ?? "").trim();
  if (isPlaceholderImage(clean)) {
    return MISSING_ITEM_PLACEHOLDER_URL;
  }
  return clean.slice(0, 500);
}

export function normalizeMenuPrice(rawPrice: unknown, fallback = 0): number {
  const n = Number(rawPrice);
  if (!Number.isFinite(n) || n < 0) return fallback;
  const rounded = Math.round(n * 100) / 100;
  const nearestInt = Math.round(rounded);
  if (Math.abs(rounded - nearestInt) <= 0.02) {
    return nearestInt;
  }
  return rounded;
}

export function inferLegacyItemDiet(item: Partial<LegacyMenuItem>): "veg" | "non-veg" | "egg" {
  const cat = String(item.category || "").toLowerCase();
  const name = String(item.name || "");

  if (MEAT_SEAFOOD_RE.test(name)) {
    return "non-veg";
  }
  if (EGG_RE.test(name)) {
    return "egg";
  }
  if (TIKKA_KABAB_RE.test(name)) {
    return EXPLICIT_VEG_RE.test(name) ? "veg" : "non-veg";
  }
  if (cat.includes("nonveg") || cat === "tandoor-kabab" || cat === "mandi") {
    return EXPLICIT_VEG_RE.test(name) ? "veg" : "non-veg";
  }
  if (/\bmix\b/i.test(name) && (cat === "noodles" || cat === "nonveg-rice")) {
    return "non-veg";
  }
  if (cat === "thali" && /limra\s+special/i.test(name)) {
    return "non-veg";
  }
  if (VEG_CATEGORIES.has(cat)) return "veg";
  return "veg";
}

export function healMenuRows(
  rows: Array<Record<string, unknown>>,
  baseCatalog: LegacyMenuItem[],
  options: { isOverride?: boolean } = {}
): Array<Record<string, unknown>> {
  const baseById = new Map<number, LegacyMenuItem>();
  for (const item of baseCatalog) {
    if (item && item.id !== undefined) {
      baseById.set(Number(item.id), item);
    }
  }

  return rows.map((row) => {
    if (!row || typeof row !== "object") return row;
    const next: Record<string, unknown> = { ...row };
    const idNum = Number(row["id"]);
    const baseItem = Number.isFinite(idNum) ? baseById.get(idNum) : undefined;

    if (row["price"] !== undefined && row["price"] !== null) {
      next["price"] = normalizeMenuPrice(row["price"], baseItem ? normalizeMenuPrice(baseItem.price) : 0);
    }
    if (row["mrp"] !== undefined && row["mrp"] !== null && Number(row["mrp"]) > 0) {
      next["mrp"] = normalizeMenuPrice(row["mrp"]);
    }

    if (baseItem) {
      if (!options.isOverride || row["name"] !== undefined) {
        if (isSentinelDishName(row["name"])) {
          next["name"] = baseItem.name;
        }
      }
      if (!options.isOverride || row["category"] !== undefined) {
        if (isSentinelCategory(row["category"])) {
          next["category"] = baseItem.category || "biryani";
        }
      }
      if (!options.isOverride || row["image"] !== undefined) {
        if (isPlaceholderImage(row["image"])) {
          next["image"] = sanitizeMenuImagePath(baseItem.image);
        } else {
          next["image"] = sanitizeMenuImagePath(row["image"]);
        }
      }
      const inferredBaseDiet = baseItem.diet || inferLegacyItemDiet(baseItem);
      if (!options.isOverride || row["diet"] !== undefined) {
        if (row["diet"] === "veg" && inferredBaseDiet !== "veg") {
          next["diet"] = inferredBaseDiet;
        } else if (!row["diet"]) {
          next["diet"] = inferredBaseDiet;
        }
      }
    } else if (!options.isOverride) {
      if (isSentinelCategory(row["category"])) {
        next["category"] = "biryani";
      }
      if (isPlaceholderImage(row["image"])) {
        next["image"] = MISSING_ITEM_PLACEHOLDER_URL;
      } else {
        next["image"] = sanitizeMenuImagePath(row["image"]);
      }
      if (!row["diet"]) {
        next["diet"] = inferLegacyItemDiet({
          name: String(next["name"] || ""),
          category: String(next["category"] || ""),
        });
      }
    } else if (row["image"] !== undefined && isPlaceholderImage(row["image"])) {
      next["image"] = MISSING_ITEM_PLACEHOLDER_URL;
    }

    return next;
  });
}

let cachedMenuItems: LegacyMenuItem[] | null = null;
let cachedPriceMap: Map<number, number> | null = null;

export async function getBaseMenuItems(): Promise<LegacyMenuItem[]> {
  if (cachedMenuItems) return cachedMenuItems;
  try {
    const url = new URL("../../../../frontend/src/data/menu.js", import.meta.url).href;
    const mod = (await import(url)) as { menuItems?: LegacyMenuItem[] };
    cachedMenuItems = Array.isArray(mod.menuItems) ? mod.menuItems : [];
  } catch {
    cachedMenuItems = [];
  }
  return cachedMenuItems;
}

export async function getBaseMenuPriceMap(): Promise<Map<number, number>> {
  if (cachedPriceMap) return cachedPriceMap;
  const items = await getBaseMenuItems();
  const map = new Map<number, number>();
  for (const item of items) {
    if (item && item.id !== undefined && item.price !== undefined) {
      map.set(Number(item.id), normalizeMenuPrice(item.price));
    }
  }
  cachedPriceMap = map;
  return map;
}
