import { MISSING_ITEM_PLACEHOLDER_URL } from '@limra/shared';
import {
  BASE_MENU_ITEMS,
  CATEGORY_EMOJIS,
  CATEGORY_IMAGES,
  CATEGORY_LABELS,
  CATEGORY_TAB_ORDER,
  type CatalogItem,
} from './menu-data.js';

export {
  BASE_MENU_ITEMS,
  CATEGORY_EMOJIS,
  CATEGORY_IMAGES,
  CATEGORY_LABELS,
  CATEGORY_TAB_ORDER,
  type CatalogItem,
};

const EXPLICIT_VEG_RE =
  /\b(paneer|veg|vegetable|mushroom|gobi|aloo|soya|hara\s*bhara)\b/i;
const MEAT_SEAFOOD_RE =
  /\b(chicken|mutton|fish|prawn|prawns|keema|seekh|pomfret|hilsa|rohu|katla|crab|duck|lamb|murg|non[- ]?veg)\b/i;
const EGG_RE = /\b(egg|eggs|omelet|omelette|bhurji)\b/i;
const TIKKA_KABAB_RE = /\b(tikka|kabab|kebab)\b/i;

const VEG_CATEGORIES = new Set([
  'veg-starters',
  'veg-curry',
  'veg-rice',
  'chinese-veg',
  'bread',
  'desserts',
  'salads',
  'juices',
  'lassi',
  'milkshakes',
  'mocktails',
  'beverages',
  'coldring',
]);

const SENTINEL_DISH_NAME_RE = /^(?:Dish\s*#\d+|New\s+Dish|Item)$/i;
const SENTINEL_CATEGORY_RE = /^(?:general|uncategorized|other)$/i;
const PLACEHOLDER_IMAGE_RE = /placeholder_(?:food|dessert|beverage)\.jpg$/i;
const EXCLUDED_LEGACY_IMG = ['food', 'tea'].join('_');

const CATEGORY_ALIAS_MAP: Record<string, string> = {
  coldrink: 'coldring',
  coldrinks: 'coldring',
  coldring: 'coldring',
  coldrings: 'coldring',
  'cold-drink': 'coldring',
  'cold-drinks': 'coldring',
  'cold drink': 'coldring',
  'cold drinks': 'coldring',
  cold_drink: 'coldring',
  cold_drinks: 'coldring',
  mandi: 'mandi',
};

export function isSentinelDishName(name: unknown): boolean {
  const clean = String(name ?? '').trim();
  if (!clean) return true;
  return SENTINEL_DISH_NAME_RE.test(clean);
}

export function isSentinelCategory(category: unknown): boolean {
  const clean = String(category ?? '').trim();
  if (!clean) return true;
  return SENTINEL_CATEGORY_RE.test(clean);
}

export function isPlaceholderImage(image: unknown): boolean {
  const raw = String(image ?? '').trim();
  if (!raw) return true;
  const lower = raw.toLowerCase();
  if (lower.includes(EXCLUDED_LEGACY_IMG)) return true;
  if (PLACEHOLDER_IMAGE_RE.test(lower)) return true;
  if (!raw.startsWith('/') && !/^https?:\/\//i.test(raw)) return true;
  return false;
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

export function normalizeCategorySlug(rawCategory: unknown): string {
  const trimmed = String(rawCategory ?? '').trim();
  if (!trimmed) return '';
  const lower = trimmed.toLowerCase();
  if (CATEGORY_ALIAS_MAP[lower]) {
    return CATEGORY_ALIAS_MAP[lower]!;
  }
  if (Object.prototype.hasOwnProperty.call(CATEGORY_LABELS, lower)) {
    return lower;
  }
  return trimmed;
}

export function normalizeSearchToken(query: unknown): string {
  let s = String(query ?? '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
  if (!s) return '';
  s = s
    .replace(/\b(?:biriyani|briyani)\b/g, 'biryani')
    .replace(/\b(?:kababs?|kebabs?)\b/g, 'kebab')
    .replace(/\b(?:coldrings?|coldrinks?|cold[-_ ]?drinks?)\b/g, 'cold drink')
    .replace(/\bthums\b/g, 'thumbs');
  return s;
}

export function matchesMenuSearch(
  item: CatalogItem,
  rawQuery: string,
  categoryLabel?: string,
): boolean {
  const q = normalizeSearchToken(rawQuery);
  if (!q) return true;
  const haystack = normalizeSearchToken(
    [
      item.name,
      item.description || '',
      item.category,
      categoryLabel || CATEGORY_LABELS[item.category] || '',
    ].join(' '),
  );
  return haystack.includes(q);
}

export function getCategoriesPresent(items: ReadonlyArray<CatalogItem>): string[] {
  const present = new Set<string>();
  const extra: string[] = [];
  for (const item of items) {
    const cat = String(item.category || '').trim();
    if (!cat) continue;
    if (!present.has(cat)) {
      present.add(cat);
      if (!CATEGORY_TAB_ORDER.includes(cat)) {
        extra.push(cat);
      }
    }
  }
  return [...CATEGORY_TAB_ORDER.filter((c) => present.has(c)), ...extra];
}

export function inferItemDiet(item: Partial<CatalogItem>): 'veg' | 'non-veg' | 'egg' | 'vegan' {
  if (item.diet === 'veg' || item.diet === 'non-veg' || item.diet === 'egg' || item.diet === 'vegan') {
    return item.diet;
  }
  const cat = String(item.category || '').toLowerCase();
  const name = String(item.name || '');

  if (MEAT_SEAFOOD_RE.test(name)) {
    return 'non-veg';
  }
  if (EGG_RE.test(name)) {
    return 'egg';
  }
  if (TIKKA_KABAB_RE.test(name)) {
    return EXPLICIT_VEG_RE.test(name) ? 'veg' : 'non-veg';
  }
  if (cat.includes('nonveg') || cat === 'tandoor-kabab' || cat === 'mandi') {
    if (EXPLICIT_VEG_RE.test(name)) {
      return 'veg';
    }
    return 'non-veg';
  }
  if (/\bmix\b/i.test(name) && (cat === 'noodles' || cat === 'nonveg-rice')) {
    return 'non-veg';
  }
  if (cat === 'thali' && /limra\s+special/i.test(name)) {
    return 'non-veg';
  }
  if (VEG_CATEGORIES.has(cat)) return 'veg';
  return 'veg';
}

export function getCategoryPlaceholder(_category?: string): string {
  return MISSING_ITEM_PLACEHOLDER_URL;
}

export function sanitizeItemImage(image: unknown, _category?: string): string {
  const raw = String(image ?? '').trim();
  if (isPlaceholderImage(raw)) {
    return MISSING_ITEM_PLACEHOLDER_URL;
  }
  return raw;
}

function parseLegacyTags(desc: string): {
  cleanDesc: string;
  isDeleted: boolean;
  noGst: boolean;
  name?: string;
  category?: string;
  diet?: 'veg' | 'non-veg' | 'egg' | 'vegan';
  image?: string;
} {
  let text = String(desc || '');
  const isDeleted = text.includes('[DELETED]');
  const noGst = text.includes('[NO_GST]');
  const nameMatch = text.match(/\[NAME:([^\]]+)\]/);
  const catMatch = text.match(/\[CAT:([^\]]+)\]/);
  const dietMatch = text.match(/\[DIET:([^\]]+)\]/);
  const imgMatch = text.match(/\[IMAGE:([^\]]+)\]/);

  text = text
    .replace(/\[DELETED\]/g, '')
    .replace(/\[NO_GST\]/g, '')
    .replace(/\[NAME:[^\]]*\]/g, '')
    .replace(/\[CAT:[^\]]*\]/g, '')
    .replace(/\[DIET:[^\]]*\]/g, '')
    .replace(/\[IMAGE:[^\]]*\]/g, '')
    .trim();

  const rawDiet = dietMatch?.[1]?.trim().toLowerCase();
  const diet =
    rawDiet === 'veg' || rawDiet === 'non-veg' || rawDiet === 'egg' || rawDiet === 'vegan'
      ? rawDiet
      : undefined;

  return {
    cleanDesc: text,
    isDeleted,
    noGst,
    name: nameMatch?.[1]?.trim(),
    category: catMatch?.[1]?.trim(),
    diet,
    image: imgMatch?.[1]?.trim(),
  };
}

export function mergeMenuCatalog(apiRows: Array<Record<string, unknown>> = []): CatalogItem[] {
  const byId = new Map<string, CatalogItem>();

  for (const base of BASE_MENU_ITEMS) {
    const idKey = String(base.id);
    byId.set(idKey, {
      ...base,
      price: normalizeMenuPrice(base.price, 0),
      diet: inferItemDiet(base),
      available: base.available !== false,
      featured: base.featured === true,
      gst_applicable: base.gst_applicable !== false,
      image: sanitizeItemImage(base.image, base.category),
    });
  }

  for (const row of apiRows) {
    if (!row || typeof row !== 'object') continue;
    const rawId = row['id'];
    if (rawId === undefined || rawId === null) continue;
    const idKey = String(rawId);
    const existing = byId.get(idKey);
    const tags = parseLegacyTags(String(row['description'] || ''));

    if (row['is_deleted'] === true || tags.isDeleted) {
      byId.delete(idKey);
      continue;
    }

    const rawCat = String(row['category'] ?? tags.category ?? '').trim();
    const category = existing
      ? !isSentinelCategory(rawCat)
        ? normalizeCategorySlug(rawCat)
        : existing.category
      : !isSentinelCategory(rawCat)
        ? normalizeCategorySlug(rawCat)
        : 'biryani';

    const rawName = String(row['name'] ?? tags.name ?? '').trim();
    const name = existing
      ? !isSentinelDishName(rawName)
        ? rawName
        : existing.name
      : rawName || `Dish #${idKey}`;

    const price = normalizeMenuPrice(row['price'] ?? existing?.price ?? 0, existing?.price ?? 0);
    const mrpRaw = row['mrp'] ?? existing?.mrp ?? null;
    const mrpNum =
      mrpRaw !== null && mrpRaw !== undefined && Number(mrpRaw) > 0
        ? normalizeMenuPrice(mrpRaw, 0)
        : null;

    const rowImg = row['image'] ?? tags.image;
    const chosenImg = existing
      ? !isPlaceholderImage(rowImg)
        ? rowImg
        : existing.image
      : !isPlaceholderImage(rowImg)
        ? rowImg
        : MISSING_ITEM_PLACEHOLDER_URL;

    const rawRowDiet = row['diet'] as CatalogItem['diet'] | undefined;
    const inferredFromName = inferItemDiet({ name, category });
    let diet: CatalogItem['diet'];
    if (existing) {
      if (
        rawRowDiet === 'veg' &&
        (existing.diet === 'non-veg' || existing.diet === 'egg') &&
        inferredFromName !== 'veg'
      ) {
        diet = existing.diet;
      } else {
        diet = rawRowDiet || tags.diet || existing.diet || inferredFromName;
      }
    } else {
      diet = rawRowDiet || tags.diet || inferredFromName;
    }

    const comboItems = Array.isArray(row['combo_items'])
      ? (row['combo_items'] as Array<{ name: string; qty?: number }>)
      : existing?.combo_items;

    const finalCategory = row['is_combo'] === true ? 'combo' : category;

    byId.set(idKey, {
      id: typeof rawId === 'number' || /^\d+$/.test(idKey) ? Number(idKey) : idKey,
      name,
      price,
      mrp: mrpNum,
      category: finalCategory,
      emoji: existing?.emoji || CATEGORY_EMOJIS[finalCategory] || '🍛',
      image: sanitizeItemImage(chosenImg, finalCategory),
      description: tags.cleanDesc || existing?.description || '',
      diet,
      available: row['available'] !== undefined ? row['available'] !== false : existing?.available !== false,
      featured: row['featured'] !== undefined ? row['featured'] === true : existing?.featured === true,
      gst_applicable:
        row['gst_applicable'] !== undefined ? row['gst_applicable'] !== false : !tags.noGst,
      sac_code: String(row['sac_code'] || existing?.sac_code || '996331'),
      is_combo: row['is_combo'] === true || existing?.is_combo === true,
      combo_items: comboItems,
    });
  }

  return Array.from(byId.values());
}

/**
 * Dine-In Dynamic Cross-Selling Recommendation Engine (.agents/AGENTS.md protected):
 * Matches table.js rules for dish pairing + cart-level smart upsells.
 */
export function getRecommendedCategoriesForItem(item: CatalogItem): string[] {
  const nameLower = String(item.name || '').toLowerCase();
  const category = String(item.category || '').toLowerCase();

  if (item.is_combo || category === 'combo') {
    return ['beverages', 'coldring', 'lassi', 'milkshakes', 'mocktails', 'desserts'];
  }
  if (
    category === 'bread' ||
    nameLower.includes('naan') ||
    nameLower.includes('roti') ||
    nameLower.includes('kulcha') ||
    nameLower.includes('paratha')
  ) {
    return ['veg-curry', 'nonveg-curry'];
  }
  if (
    category === 'biryani' ||
    category === 'mandi' ||
    nameLower.includes('biryani') ||
    nameLower.includes('mandi') ||
    nameLower.includes('khuska')
  ) {
    return ['salads', 'nonveg-curry', 'beverages', 'coldring', 'lassi', 'milkshakes', 'mocktails', 'desserts'];
  }
  if (category === 'soup' || category === 'veg-starters') {
    return ['veg-curry', 'biryani', 'noodles', 'chinese-veg', 'mocktails'];
  }
  if (
    category === 'nonveg-curry' ||
    category === 'nonveg-starters' ||
    category === 'tandoor-kabab' ||
    category === 'chinese-nonveg' ||
    /\b(chicken|mutton|fish|prawns|tikka|kabab|kebab)\b/i.test(nameLower)
  ) {
    return ['bread', 'veg-rice', 'nonveg-rice', 'beverages', 'coldring'];
  }
  if (category === 'veg-curry' || category === 'chinese-veg') {
    return ['bread', 'veg-rice', 'beverages', 'coldring'];
  }
  return ['desserts', 'momos-chaat', 'mocktails', 'beverages', 'coldring'];
}

export function getTableRecommendations(
  item: CatalogItem,
  catalog: readonly CatalogItem[],
  excludeIds: ReadonlySet<string> = new Set(),
  limit = 4,
): CatalogItem[] {
  const targetCats = getRecommendedCategoriesForItem(item);
  const targetSet = new Set(targetCats);
  const itemIdStr = String(item.id);

  const candidates = catalog.filter(
    (m) =>
      String(m.id) !== itemIdStr &&
      !excludeIds.has(String(m.id)) &&
      m.available !== false &&
      targetSet.has(m.category),
  );

  // Deterministic priority sort by category order in targetCats + price variety
  const catRank = new Map(targetCats.map((c, idx) => [c, idx]));
  const sorted = [...candidates].sort((a, b) => {
    const ra = catRank.get(a.category) ?? 99;
    const rb = catRank.get(b.category) ?? 99;
    if (ra !== rb) return ra - rb;
    return Number(a.id) - Number(b.id);
  });

  // Pick diverse categories first
  const picked: CatalogItem[] = [];
  const usedCats = new Set<string>();
  for (const c of sorted) {
    if (picked.length >= limit) break;
    if (!usedCats.has(c.category)) {
      picked.push(c);
      usedCats.add(c.category);
    }
  }
  for (const c of sorted) {
    if (picked.length >= limit) break;
    if (!picked.some((p) => String(p.id) === String(c.id))) {
      picked.push(c);
    }
  }
  return picked;
}

export function getCartCrossSellRecommendations(
  cartItems: ReadonlyArray<{ item: CatalogItem; quantity: number }>,
  catalog: readonly CatalogItem[],
  limit = 4,
): CatalogItem[] {
  if (cartItems.length === 0) return [];
  const inCart = new Set(cartItems.map((c) => String(c.item.id)));
  const desiredCategories = new Set<string>();

  for (const entry of cartItems) {
    for (const cat of getRecommendedCategoriesForItem(entry.item)) {
      desiredCategories.add(cat);
    }
  }

  const cartCategories = new Set(cartItems.map((c) => c.item.category));
  const candidates = catalog.filter(
    (m) =>
      !inCart.has(String(m.id)) &&
      m.available !== false &&
      desiredCategories.has(m.category),
  );

  // Prefer categories not yet in cart (e.g. drinks, desserts, breads, raita/salads)
  const prioritized = [...candidates].sort((a, b) => {
    const aNew = cartCategories.has(a.category) ? 1 : 0;
    const bNew = cartCategories.has(b.category) ? 1 : 0;
    if (aNew !== bNew) return aNew - bNew;
    return a.price - b.price;
  });

  const picked: CatalogItem[] = [];
  const seenCats = new Set<string>();
  for (const item of prioritized) {
    if (picked.length >= limit) break;
    if (!seenCats.has(item.category)) {
      picked.push(item);
      seenCats.add(item.category);
    }
  }
  for (const item of prioritized) {
    if (picked.length >= limit) break;
    if (!picked.some((p) => String(p.id) === String(item.id))) {
      picked.push(item);
    }
  }
  return picked;
}
