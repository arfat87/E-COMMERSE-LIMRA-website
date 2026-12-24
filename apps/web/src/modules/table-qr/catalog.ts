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
    byId.set(idKey, {
      ...base,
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

/**
 * Dine-In Dynamic Cross-Selling Recommendation Engine (.agents/AGENTS.md protected):
 * Matches table.js rules for dish pairing + cart-level smart upsells.
 */
export function getRecommendedCategoriesForItem(item: CatalogItem): string[] {
  const nameLower = String(item.name || '').toLowerCase();
  const category = String(item.category || '').toLowerCase();

  if (item.is_combo || category === 'combo') {
    return ['beverages', 'lassi', 'milkshakes', 'mocktails', 'desserts'];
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
  if (category === 'biryani' || nameLower.includes('biryani') || nameLower.includes('khuska')) {
    return ['salads', 'nonveg-curry', 'beverages', 'lassi', 'milkshakes', 'mocktails', 'desserts'];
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
    return ['bread', 'veg-rice', 'nonveg-rice', 'beverages'];
  }
  if (category === 'veg-curry' || category === 'chinese-veg') {
    return ['bread', 'veg-rice', 'beverages'];
  }
  return ['desserts', 'momos-chaat', 'mocktails', 'beverages'];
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
