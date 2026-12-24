/**
 * @limra/api — Base Menu Catalog Loader (Authoritative Legacy Price Fallback)
 */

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
      map.set(Number(item.id), Number(item.price));
    }
  }
  cachedPriceMap = map;
  return map;
}
