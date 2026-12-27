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

export interface CustomCategoryMeta {
  id?: string;
  slug: string;
  label: string;
  emoji?: string;
  sort_order?: number;
  visible?: boolean;
  banner_image_url?: string;
}

export interface ResolvedCategoryEntry<T extends { category?: string | null }> {
  slug: string;
  label: string;
  emoji: string;
  sort_order: number;
  visible: boolean;
  isCustom: boolean;
  customRecord?: CustomCategoryMeta;
  items: T[];
  itemCount: number;
}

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

export function formatCategorySlugFallback(slug: string): string {
  return String(slug || '')
    .trim()
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function getCategoryDisplayLabel(
  slug: string,
  customCategories?: ReadonlyArray<CustomCategoryMeta>,
): string {
  const normalized = normalizeCategorySlug(slug) || String(slug || '').trim();
  const lower = normalized.toLowerCase();
  if (customCategories?.length) {
    const custom = customCategories.find(
      (c) => normalizeCategorySlug(c.slug).toLowerCase() === lower || c.slug.toLowerCase() === lower,
    );
    if (custom?.label?.trim()) return custom.label.trim();
  }
  if (CATEGORY_LABELS[lower]) return CATEGORY_LABELS[lower]!;
  if (CATEGORY_LABELS[normalized]) return CATEGORY_LABELS[normalized]!;
  return formatCategorySlugFallback(normalized || 'General');
}

export function getCategoryEmoji(
  slug: string,
  customCategories?: ReadonlyArray<CustomCategoryMeta>,
): string {
  const normalized = normalizeCategorySlug(slug) || String(slug || '').trim();
  const lower = normalized.toLowerCase();
  if (customCategories?.length) {
    const custom = customCategories.find(
      (c) => normalizeCategorySlug(c.slug).toLowerCase() === lower || c.slug.toLowerCase() === lower,
    );
    if (custom?.emoji?.trim()) return custom.emoji.trim();
  }
  return CATEGORY_EMOJIS[lower] || CATEGORY_EMOJIS[normalized] || '🍛';
}

export function buildResolvedCategoryDirectory<T extends { category?: string | null }>(
  items: ReadonlyArray<T>,
  customCategories: ReadonlyArray<CustomCategoryMeta> = [],
): Array<ResolvedCategoryEntry<T>> {
  const customBySlug = new Map<string, CustomCategoryMeta>();
  for (const c of customCategories) {
    const slug = normalizeCategorySlug(c.slug).toLowerCase();
    if (!slug) continue;
    customBySlug.set(slug, c);
  }

  const itemsBySlug = new Map<string, T[]>();
  const slugOrder = new Set<string>();

  for (const builtInSlug of CATEGORY_TAB_ORDER) {
    slugOrder.add(builtInSlug);
  }
  for (const customSlug of customBySlug.keys()) {
    slugOrder.add(customSlug);
  }
  for (const item of items) {
    const slug = normalizeCategorySlug(item.category).toLowerCase();
    if (!slug) continue;
    slugOrder.add(slug);
    const bucket = itemsBySlug.get(slug) || [];
    bucket.push(item);
    itemsBySlug.set(slug, bucket);
  }

  const resolved: Array<ResolvedCategoryEntry<T>> = [];
  for (const slug of slugOrder) {
    const catItems = itemsBySlug.get(slug) || [];
    const custom = customBySlug.get(slug);
    const builtInIndex = CATEGORY_TAB_ORDER.indexOf(slug);
    // Skip empty built-in placeholder categories ONLY if neither custom-defined nor containing items
    if (catItems.length === 0 && !custom && builtInIndex === -1) {
      continue;
    }
    const defaultOrder = builtInIndex >= 0 ? (builtInIndex + 1) * 10 : 500;
    resolved.push({
      slug,
      label: custom?.label?.trim() || CATEGORY_LABELS[slug] || formatCategorySlugFallback(slug),
      emoji: custom?.emoji?.trim() || CATEGORY_EMOJIS[slug] || '🍛',
      sort_order: typeof custom?.sort_order === 'number' ? custom.sort_order : defaultOrder,
      visible: custom?.visible !== false,
      isCustom: Boolean(custom),
      customRecord: custom,
      items: catItems,
      itemCount: catItems.length,
    });
  }

  resolved.sort((a, b) => {
    if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
    return a.label.localeCompare(b.label);
  });

  return resolved;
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
  item: Pick<CatalogItem, 'name' | 'description' | 'category'>,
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

export function getCategoriesPresent(items: ReadonlyArray<Pick<CatalogItem, 'category'>>): string[] {
  const present = new Set<string>();
  const extra: string[] = [];
  for (const item of items) {
    const cat = normalizeCategorySlug(item.category);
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
    const diet = inferItemDiet(base);
    byId.set(idKey, {
      ...base,
      price: normalizeMenuPrice(base.price, 0),
      diet,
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
