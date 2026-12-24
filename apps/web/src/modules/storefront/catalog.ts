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

const NON_VEG_NAME_RE =
  /\b(chicken|mutton|fish|prawn|prawns|egg|eggs|keema|seekh|tikka|tandoori\s+chicken|biryani\s+non|non[- ]?veg|pomfret|hilsa|rohu|katla|crab|duck|lamb)\b/i;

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
]);

export function inferItemDiet(item: Partial<CatalogItem>): 'veg' | 'non-veg' | 'egg' | 'vegan' {
  if (item.diet === 'veg' || item.diet === 'non-veg' || item.diet === 'egg' || item.diet === 'vegan') {
    return item.diet;
  }
  const cat = String(item.category || '').toLowerCase();
  const name = String(item.name || '');
  if (cat.includes('nonveg') || cat === 'tandoor-kabab') {
    if (/\b(paneer|veg|mushroom|gobi|aloo|soya|hara bhara)\b/i.test(name) && !NON_VEG_NAME_RE.test(name)) {
      return 'veg';
    }
    return 'non-veg';
  }
  if (NON_VEG_NAME_RE.test(name)) {
    return /\begg\b/i.test(name) && !/\b(chicken|mutton|fish|prawn)\b/i.test(name) ? 'egg' : 'non-veg';
  }
  if (VEG_CATEGORIES.has(cat)) return 'veg';
  return 'veg';
}

export function getCategoryPlaceholder(category?: string): string {
  const cat = String(category || '').toLowerCase();
  if (cat === 'desserts') return '/images/placeholder_dessert.jpg';
  if (['juices', 'lassi', 'milkshakes', 'mocktails', 'beverages'].includes(cat)) {
    return '/images/placeholder_beverage.jpg';
  }
  return CATEGORY_IMAGES[cat] || '/images/placeholder_food.jpg';
}

const EXCLUDED_LEGACY_IMG = ['food', 'tea'].join('_');

export function sanitizeItemImage(image: unknown, category?: string): string {
  const raw = String(image || '').trim();
  if (!raw || raw.toLowerCase().includes(EXCLUDED_LEGACY_IMG)) {
    return getCategoryPlaceholder(category);
  }
  if (raw.startsWith('/') || /^https?:\/\//i.test(raw)) {
    return raw;
  }
  return getCategoryPlaceholder(category);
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

    const category = String(row['category'] || tags.category || existing?.category || 'biryani');
    const name = String(row['name'] || tags.name || existing?.name || `Dish #${idKey}`);
    const priceNum = Number(row['price'] ?? existing?.price ?? 0);
    const mrpRaw = row['mrp'] ?? existing?.mrp ?? null;
    const mrpNum = mrpRaw !== null && mrpRaw !== undefined && Number(mrpRaw) > 0 ? Number(mrpRaw) : null;
    const rawImg = row['image'] || tags.image || existing?.image || `/media/items/${idKey}.jpg`;
    const diet =
      (row['diet'] as CatalogItem['diet']) ||
      tags.diet ||
      existing?.diet ||
      inferItemDiet({ name, category });

    const comboItems = Array.isArray(row['combo_items'])
      ? (row['combo_items'] as Array<{ name: string; qty?: number }>)
      : existing?.combo_items;

    byId.set(idKey, {
      id: typeof rawId === 'number' || /^\d+$/.test(idKey) ? Number(idKey) : idKey,
      name,
      price: Number.isFinite(priceNum) ? priceNum : existing?.price ?? 0,
      mrp: mrpNum,
      category: row['is_combo'] === true ? 'combo' : category,
      emoji: existing?.emoji || CATEGORY_EMOJIS[category] || '🍛',
      image: sanitizeItemImage(rawImg, category),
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
