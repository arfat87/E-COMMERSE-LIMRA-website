/**
 * =============================================================================
 * LIMRA ENTERPRISE POS — CATALOG, VARIANTS, MODIFIERS, RECIPES & DISCOUNTS
 * =============================================================================
 * Covers Loyverse Items Module:
 *  - #/items/list       : Paginated Item List, CSV Import/Export, Variants, BOM, POS Color/Shape
 *  - #/items/categories : Category CRUD with Color Swatches & Emojis
 *  - #/items/modifiers  : Modifier Groups, Option Pricing, Item Assignment
 *  - #/items/discounts  : Percentage & Fixed Amount Discounts, Restricted Access, Scope
 *  - POS Variant/Modifier/Weight Picker Modal for workstation checkout
 */

import { supabase, syncLegacyMenuToDatabase } from '../lib/supabase.js';
import { posState, posEvents } from './state.js';
import { escapeHtml, fmtMoney } from './pos-utils.js';
import { showAdminToast } from './audio-alerts.js';
import { PaginationController } from './pagination.js';

const COLOR_SWATCHES = [
  '#10b981', '#0f766e', '#3b82f6', '#6366f1',
  '#f59e0b', '#ef4444', '#ec4899', '#64748b'
];

const catalogState = {
  loaded: false,
  categories: [],
  items: [],
  variants: [],
  modifierGroups: [],
  modifierOptions: [],
  itemModifierLinks: [],
  recipes: [],
  discounts: [],
  stockItems: [],
  search: '',
  categoryFilter: 'all',
  selectedItemIds: new Set(),
  pagination: new PaginationController({ initialPageSize: 25 })
};

const $ = (id) => (typeof document !== 'undefined' ? document.getElementById(id) : null);

export function getEnterpriseCatalogState() {
  return catalogState;
}

export async function loadEnterpriseCatalog(force = false) {
  if (catalogState.loaded && !force) return catalogState;
  try {
    // Auto-seed if items table is empty
    await syncLegacyMenuToDatabase().catch(() => null);

    const [
      catRes, itemRes, varRes, mgRes, moRes, imlRes, recRes, discRes, stkRes
    ] = await Promise.all([
      supabase.from('categories').select('*').order('sort_order', { ascending: true }),
      supabase.from('items').select('*').order('name', { ascending: true }),
      supabase.from('item_variants').select('*').order('sort_order', { ascending: true }),
      supabase.from('modifier_groups').select('*').order('name', { ascending: true }),
      supabase.from('modifier_options').select('*').order('sort_order', { ascending: true }),
      supabase.from('item_modifier_groups').select('*'),
      supabase.from('item_recipes').select('*'),
      supabase.from('discounts').select('*').order('created_at', { ascending: false }),
      supabase.from('stock_items').select('id, sku, name, unit, cost_price, qty').order('name', { ascending: true })
    ]);

    if (!catRes.error) catalogState.categories = catRes.data || [];
    if (!itemRes.error) catalogState.items = itemRes.data || [];
    if (!varRes.error) catalogState.variants = varRes.data || [];
    if (!mgRes.error) catalogState.modifierGroups = mgRes.data || [];
    if (!moRes.error) catalogState.modifierOptions = moRes.data || [];
    if (!imlRes.error) catalogState.itemModifierLinks = imlRes.data || [];
    if (!recRes.error) catalogState.recipes = recRes.data || [];
    if (!discRes.error) catalogState.discounts = discRes.data || [];
    if (!stkRes.error) catalogState.stockItems = stkRes.data || [];

    if (!itemRes.error && typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem('limra_cached_enterprise_catalog', JSON.stringify({
          categories: catalogState.categories,
          items: catalogState.items,
          variants: catalogState.variants,
          modifierGroups: catalogState.modifierGroups,
          modifierOptions: catalogState.modifierOptions,
          itemModifierLinks: catalogState.itemModifierLinks,
          discounts: catalogState.discounts,
          cachedAt: Date.now()
        }));
      } catch (e) {}
    } else if (itemRes.error && catalogState.items.length === 0 && typeof localStorage !== 'undefined') {
      try {
        const cached = JSON.parse(localStorage.getItem('limra_cached_enterprise_catalog') || 'null');
        if (cached && typeof cached === 'object') {
          if (Array.isArray(cached.categories)) catalogState.categories = cached.categories;
          if (Array.isArray(cached.items)) catalogState.items = cached.items;
          if (Array.isArray(cached.variants)) catalogState.variants = cached.variants;
          if (Array.isArray(cached.modifierGroups)) catalogState.modifierGroups = cached.modifierGroups;
          if (Array.isArray(cached.modifierOptions)) catalogState.modifierOptions = cached.modifierOptions;
          if (Array.isArray(cached.itemModifierLinks)) catalogState.itemModifierLinks = cached.itemModifierLinks;
          if (Array.isArray(cached.discounts)) catalogState.discounts = cached.discounts;
        }
      } catch (e) {}
    }

    catalogState.loaded = true;
    posEvents.emit('enterprise_catalog:loaded', catalogState);
  } catch (err) {
    console.warn('[EnterpriseCatalog] Load notice:', err?.message || err);
    if (catalogState.items.length === 0 && typeof localStorage !== 'undefined') {
      try {
        const cached = JSON.parse(localStorage.getItem('limra_cached_enterprise_catalog') || 'null');
        if (cached && typeof cached === 'object') {
          if (Array.isArray(cached.categories)) catalogState.categories = cached.categories;
          if (Array.isArray(cached.items)) catalogState.items = cached.items;
          if (Array.isArray(cached.variants)) catalogState.variants = cached.variants;
          if (Array.isArray(cached.modifierGroups)) catalogState.modifierGroups = cached.modifierGroups;
          if (Array.isArray(cached.modifierOptions)) catalogState.modifierOptions = cached.modifierOptions;
          if (Array.isArray(cached.itemModifierLinks)) catalogState.itemModifierLinks = cached.itemModifierLinks;
          if (Array.isArray(cached.discounts)) catalogState.discounts = cached.discounts;
          catalogState.loaded = true;
          posEvents.emit('enterprise_catalog:loaded', catalogState);
        }
      } catch (e) {}
    }
  }
  return catalogState;
}

export function getItemVariants(itemId) {
  return catalogState.variants.filter(v => String(v.item_id) === String(itemId));
}

export function getItemModifierGroups(itemId) {
  const linkedGroupIds = new Set(
    catalogState.itemModifierLinks
      .filter(l => String(l.item_id) === String(itemId))
      .map(l => String(l.group_id))
  );
  return catalogState.modifierGroups
    .filter(g => linkedGroupIds.has(String(g.id)))
    .map(g => ({
      ...g,
      options: catalogState.modifierOptions.filter(o => String(o.group_id) === String(g.id))
    }));
}

export function findEnterpriseItemMatch(foodOrId) {
  if (!foodOrId) return null;
  const isObj = typeof foodOrId === 'object';
  const idStr = isObj ? String(foodOrId.id || foodOrId.item_uuid || '') : String(foodOrId);
  const skuStr = isObj ? String(foodOrId.sku || '').trim().toLowerCase() : '';
  const barcodeStr = isObj ? String(foodOrId.barcode || '').trim().toLowerCase() : '';
  const nameStr = isObj ? String(foodOrId.name || '').trim().toLowerCase() : '';
  const rawCode = !isObj ? String(foodOrId).trim().toLowerCase() : '';

  const byItem = catalogState.items.find(it =>
    (idStr && (String(it.id) === idStr || (it.legacy_menu_id && String(it.legacy_menu_id) === idStr))) ||
    (skuStr && it.sku && String(it.sku).trim().toLowerCase() === skuStr) ||
    (barcodeStr && it.barcode && String(it.barcode).trim().toLowerCase() === barcodeStr) ||
    (rawCode && ((it.sku && String(it.sku).trim().toLowerCase() === rawCode) || (it.barcode && String(it.barcode).trim().toLowerCase() === rawCode))) ||
    (nameStr && String(it.name || '').trim().toLowerCase() === nameStr)
  );
  if (byItem) return byItem;

  // Check variant SKU / barcode fallback
  const lookupCodes = [skuStr, barcodeStr, rawCode].filter(Boolean);
  if (lookupCodes.length > 0) {
    const varMatch = catalogState.variants.find(v =>
      (v.sku && lookupCodes.includes(String(v.sku).trim().toLowerCase())) ||
      (v.barcode && lookupCodes.includes(String(v.barcode).trim().toLowerCase()))
    );
    if (varMatch) {
      return catalogState.items.find(it => String(it.id) === String(varMatch.item_id)) || null;
    }
  }
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// MAIN ROUTER FOR #panel-enterprise-items
// ─────────────────────────────────────────────────────────────────────────────
export async function renderEnterpriseItemsPanel(subRoute = 'list') {
  const container = $('panel-enterprise-items');
  if (!container) return;

  await loadEnterpriseCatalog(false);

  const tabs = [
    { key: 'list', label: '📦 Item List', route: '#/items/list' },
    { key: 'categories', label: '🏷️ Categories', route: '#/items/categories' },
    { key: 'modifiers', label: '🎛️ Modifiers', route: '#/items/modifiers' },
    { key: 'discounts', label: '💸 Discounts', route: '#/items/discounts' }
  ];

  const headerHtml = `
    <div class="adm-page-head">
      <div>
        <h1 class="adm-page-title">Enterprise Items &amp; Catalog</h1>
        <p class="adm-page-sub">Manage items, variants, priced modifiers, recipe BOMs, categories, and discounts</p>
      </div>
      <div style="display:flex;gap:0.5rem;flex-wrap:wrap;">
        <button type="button" class="adm-btn adm-btn-outline adm-btn-sm" id="ent-sync-legacy-btn">🔄 Sync Legacy Menu</button>
        <button type="button" class="adm-btn adm-btn-outline adm-btn-sm" onclick="window.switchPanel && window.switchPanel('foods')">🍲 View Storefront Cards</button>
      </div>
    </div>
    <div class="adm-workspace-subnav" style="margin-bottom:1rem;">
      ${tabs.map(t => `
        <button type="button" class="adm-workspace-subnav-btn ${subRoute === t.key ? 'active' : ''}" data-ent-route="${t.route}">
          ${t.label}
        </button>
      `).join('')}
    </div>
    <div id="ent-items-body"></div>
  `;

  container.innerHTML = headerHtml;

  container.querySelectorAll('[data-ent-route]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (typeof window.navigateEnterpriseRoute === 'function') {
        window.navigateEnterpriseRoute(btn.dataset.entRoute);
      }
    });
  });

  $('ent-sync-legacy-btn')?.addEventListener('click', async () => {
    const res = await syncLegacyMenuToDatabase({ force: true });
    if (res?.success) {
      await loadEnterpriseCatalog(true);
      showAdminToast(`Synced ${res.itemsCount || 0} items & ${res.categoriesCount || 0} categories to DB ✅`, 'success');
      renderEnterpriseItemsPanel(subRoute);
    } else {
      showAdminToast('Sync notice: ' + (res?.error || res?.reason || 'Check DB migration'), 'warning');
    }
  });

  const body = $('ent-items-body');
  if (!body) return;

  if (subRoute === 'categories') return renderCategoriesView(body);
  if (subRoute === 'modifiers') return renderModifiersView(body);
  if (subRoute === 'discounts') return renderDiscountsView(body);
  return renderItemListView(body);
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. ITEM LIST VIEW (Search, Filter, Bulk Actions, CSV Import/Export, Pagination)
// ─────────────────────────────────────────────────────────────────────────────
function renderItemListView(body) {
  const catMap = new Map(catalogState.categories.map(c => [String(c.id), c]));
  const q = catalogState.search.toLowerCase().trim();

  const filtered = catalogState.items.filter(it => {
    if (catalogState.categoryFilter !== 'all' && String(it.category_id || '') !== catalogState.categoryFilter) {
      return false;
    }
    if (q) {
      const catName = catMap.get(String(it.category_id))?.name || '';
      return (
        (it.name || '').toLowerCase().includes(q) ||
        (it.sku || '').toLowerCase().includes(q) ||
        (it.barcode || '').toLowerCase().includes(q) ||
        catName.toLowerCase().includes(q)
      );
    }
    return true;
  });

  const pgMeta = catalogState.pagination.paginate(filtered);
  const canViewCost = typeof window.canPermission !== 'function' || window.canPermission('backoffice', 'view_item_cost');
  const canManageItems = typeof window.canPermission !== 'function' || window.canPermission('backoffice', 'manage_items');

  body.innerHTML = `
    <div class="ent-card" style="padding:0;overflow:hidden;">
      <div class="ent-toolbar" style="padding:1rem;border-bottom:1px solid #e2e8f0;margin-bottom:0;">
        <div style="display:flex;gap:0.5rem;align-items:center;flex-wrap:wrap;">
          ${canManageItems ? `<button type="button" class="adm-btn adm-btn-primary adm-btn-sm" id="ent-add-item-btn">+ Add Item</button>` : ''}
          ${canManageItems ? `<button type="button" class="adm-btn adm-btn-outline adm-btn-sm" id="ent-import-items-btn">📥 Import CSV</button>` : ''}
          <button type="button" class="adm-btn adm-btn-outline adm-btn-sm" id="ent-export-items-btn">📤 Export CSV</button>
          <input type="file" id="ent-import-items-file" accept=".csv" style="display:none;" />
          ${catalogState.selectedItemIds.size > 0 && canManageItems ? `
            <button type="button" class="adm-btn adm-btn-danger adm-btn-sm" id="ent-bulk-delete-items-btn">🗑️ Delete Selected (${catalogState.selectedItemIds.size})</button>
          ` : ''}
        </div>
        <div style="display:flex;gap:0.5rem;align-items:center;flex-wrap:wrap;">
          <select id="ent-items-cat-filter" class="adm-select" style="min-width:170px;font-size:0.82rem;">
            <option value="all">All Categories (${catalogState.categories.length})</option>
            ${catalogState.categories.map(c => `
              <option value="${c.id}" ${catalogState.categoryFilter === String(c.id) ? 'selected' : ''}>${escapeHtml(c.emoji || '')} ${escapeHtml(c.name)}</option>
            `).join('')}
          </select>
          <input type="search" id="ent-items-search" class="adm-input" placeholder="Search name, SKU, barcode..." value="${escapeHtml(catalogState.search)}" style="min-width:220px;font-size:0.82rem;" />
        </div>
      </div>

      <div class="adm-table-wrap">
        <table class="adm-table" style="width:100%;">
          <thead>
            <tr>
              <th style="width:36px;"><input type="checkbox" id="ent-items-select-all" /></th>
              <th>Item Name</th>
              <th>Category</th>
              <th>SKU / Barcode</th>
              <th style="text-align:right;">Price</th>
              ${canViewCost ? `<th style="text-align:right;">Cost / Margin</th>` : ''}
              <th>Sold By</th>
              <th>POS Tile</th>
              <th>Stock / BOM</th>
              <th style="text-align:center;">For Sale</th>
              <th style="text-align:right;">Actions</th>
            </tr>
          </thead>
          <tbody>
            ${pgMeta.rows.length === 0 ? `
              <tr><td colspan="${canViewCost ? 11 : 10}" style="text-align:center;padding:2.5rem;color:#64748b;">
                No items found. Click <strong>+ Add Item</strong> or <strong>🔄 Sync Legacy Menu</strong> to import existing menu items.
              </td></tr>
            ` : pgMeta.rows.map(it => {
              const cat = catMap.get(String(it.category_id));
              const vars = getItemVariants(it.id);
              const mods = getItemModifierGroups(it.id);
              const recs = catalogState.recipes.filter(r => String(r.item_id) === String(it.id));
              const price = Number(it.price || 0);
              const cost = Number(it.cost || 0);
              const marginPct = price > 0 && cost > 0 ? (((price - cost) / price) * 100).toFixed(1) : null;
              const checked = catalogState.selectedItemIds.has(String(it.id));
              return `
                <tr>
                  <td><input type="checkbox" class="ent-item-row-chk" data-id="${it.id}" ${checked ? 'checked' : ''} /></td>
                  <td>
                    <div style="font-weight:700;color:#0f172a;">${escapeHtml(it.name)}</div>
                    <div style="font-size:0.74rem;color:#64748b;display:flex;gap:0.35rem;flex-wrap:wrap;">
                      ${vars.length > 0 ? `<span style="background:#eef2ff;color:#4f46e5;padding:1px 6px;border-radius:4px;font-weight:700;">${vars.length} variants</span>` : ''}
                      ${mods.length > 0 ? `<span style="background:#fef3c7;color:#b45309;padding:1px 6px;border-radius:4px;font-weight:700;">${mods.length} mod groups</span>` : ''}
                      ${it.is_composite ? `<span style="background:#ecfeff;color:#0891b2;padding:1px 6px;border-radius:4px;font-weight:700;">Composite</span>` : ''}
                    </div>
                  </td>
                  <td>
                    ${cat ? `<span style="display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:999px;font-size:0.75rem;font-weight:700;background:${escapeHtml(cat.color_hex || '#10b981')}18;color:${escapeHtml(cat.color_hex || '#10b981')};">${escapeHtml(cat.emoji || '')} ${escapeHtml(cat.name)}</span>` : '<span style="color:#94a3b8;">Uncategorized</span>'}
                  </td>
                  <td style="font-family:monospace;font-size:0.76rem;color:#475569;">
                    <div>${escapeHtml(it.sku || '—')}</div>
                    ${it.barcode ? `<div style="color:#94a3b8;">${escapeHtml(it.barcode)}</div>` : ''}
                  </td>
                  <td style="text-align:right;font-weight:800;color:#059669;">
                    ${vars.length > 0 ? `${vars.length} prices` : fmtMoney(price)}
                  </td>
                  ${canViewCost ? `
                    <td style="text-align:right;font-size:0.8rem;">
                      <div>${fmtMoney(cost)}</div>
                      ${marginPct !== null ? `<div style="font-size:0.72rem;color:#059669;font-weight:700;">${marginPct}% margin</div>` : ''}
                    </td>
                  ` : ''}
                  <td style="font-size:0.78rem;text-transform:capitalize;">${escapeHtml(it.sold_by || 'each')}</td>
                  <td>
                    ${it.pos_representation === 'color_shape'
                      ? `<span style="display:inline-flex;align-items:center;gap:4px;font-size:0.75rem;"><span style="width:14px;height:14px;border-radius:${it.shape === 'circle' ? '50%' : '3px'};background:${escapeHtml(it.color_hex || '#3b82f6')};display:inline-block;"></span> ${escapeHtml(it.shape || 'square')}</span>`
                      : `<span style="font-size:0.75rem;color:#64748b;">🖼️ Image</span>`}
                  </td>
                  <td style="font-size:0.76rem;color:#475569;">
                    ${it.track_stock ? `✅ Tracked (${recs.length} BOM)` : '—'}
                  </td>
                  <td style="text-align:center;">
                    <label class="switch" style="margin:0;">
                      <input type="checkbox" class="ent-item-avail-toggle" data-id="${it.id}" ${it.available_for_sale !== false ? 'checked' : ''} ${!canManageItems ? 'disabled' : ''} />
                      <span class="slider round"></span>
                    </label>
                  </td>
                  <td style="text-align:right;white-space:nowrap;">
                    ${canManageItems ? `<button type="button" class="adm-btn adm-btn-outline adm-btn-sm ent-edit-item-btn" data-id="${it.id}">✏️ Edit</button>` : ''}
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
      <div id="ent-items-pagination"></div>
    </div>
  `;

  catalogState.pagination.renderControls('ent-items-pagination', pgMeta, () => renderItemListView(body));

  $('ent-items-search')?.addEventListener('input', (e) => {
    catalogState.search = e.target.value;
    catalogState.pagination.page = 1;
    renderItemListView(body);
  });

  $('ent-items-cat-filter')?.addEventListener('change', (e) => {
    catalogState.categoryFilter = e.target.value;
    catalogState.pagination.page = 1;
    renderItemListView(body);
  });

  $('ent-items-select-all')?.addEventListener('change', (e) => {
    pgMeta.rows.forEach(r => {
      if (e.target.checked) catalogState.selectedItemIds.add(String(r.id));
      else catalogState.selectedItemIds.delete(String(r.id));
    });
    renderItemListView(body);
  });

  body.querySelectorAll('.ent-item-row-chk').forEach(chk => {
    chk.addEventListener('change', () => {
      if (chk.checked) catalogState.selectedItemIds.add(chk.dataset.id);
      else catalogState.selectedItemIds.delete(chk.dataset.id);
      renderItemListView(body);
    });
  });

  body.querySelectorAll('.ent-item-avail-toggle').forEach(tog => {
    tog.addEventListener('change', async () => {
      const id = tog.dataset.id;
      const { error } = await supabase.from('items').update({ available_for_sale: tog.checked, updated_at: new Date().toISOString() }).eq('id', id);
      if (error) {
        showAdminToast('Failed updating availability: ' + error.message, 'error');
        tog.checked = !tog.checked;
      } else {
        const it = catalogState.items.find(x => String(x.id) === String(id));
        if (it) it.available_for_sale = tog.checked;
        showAdminToast('Item availability updated', 'success');
      }
    });
  });

  $('ent-add-item-btn')?.addEventListener('click', () => openEnterpriseItemModal(null, () => renderItemListView(body)));
  body.querySelectorAll('.ent-edit-item-btn').forEach(btn => {
    btn.addEventListener('click', () => openEnterpriseItemModal(btn.dataset.id, () => renderItemListView(body)));
  });

  $('ent-bulk-delete-items-btn')?.addEventListener('click', async () => {
    const ids = Array.from(catalogState.selectedItemIds);
    if (!ids.length || !confirm(`Delete ${ids.length} selected item(s)?`)) return;
    const { error } = await supabase.from('items').delete().in('id', ids);
    if (error) {
      showAdminToast('Bulk delete failed: ' + error.message, 'error');
      return;
    }
    catalogState.selectedItemIds.clear();
    await loadEnterpriseCatalog(true);
    showAdminToast('Selected items deleted', 'success');
    renderItemListView(body);
  });

  $('ent-export-items-btn')?.addEventListener('click', () => exportEnterpriseItemsCSV(filtered, catMap));

  $('ent-import-items-btn')?.addEventListener('click', () => $('ent-import-items-file')?.click());
  $('ent-import-items-file')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await importEnterpriseItemsCSV(file);
    e.target.value = '';
    await loadEnterpriseCatalog(true);
    renderItemListView(body);
  });
}

function exportEnterpriseItemsCSV(items, catMap) {
  const headers = ['SKU', 'Name', 'Category', 'Description', 'Sold By', 'Price', 'Cost', 'Barcode', 'Track Stock', 'Composite', 'Available'];
  const rows = items.map(it => [
    `"${(it.sku || '').replace(/"/g, '""')}"`,
    `"${(it.name || '').replace(/"/g, '""')}"`,
    `"${(catMap.get(String(it.category_id))?.name || '').replace(/"/g, '""')}"`,
    `"${(it.description || '').replace(/"/g, '""')}"`,
    it.sold_by || 'each',
    Number(it.price || 0).toFixed(2),
    Number(it.cost || 0).toFixed(2),
    `"${(it.barcode || '').replace(/"/g, '""')}"`,
    it.track_stock ? 'Y' : 'N',
    it.is_composite ? 'Y' : 'N',
    it.available_for_sale !== false ? 'Y' : 'N'
  ]);
  const csv = [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `LIMRA_Items_Export_${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showAdminToast('Items CSV exported!', 'success');
}

async function importEnterpriseItemsCSV(file) {
  const text = await file.text();
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  if (lines.length < 2) {
    showAdminToast('CSV file has no data rows.', 'error');
    return;
  }
  const parseCsvRow = (line) => {
    const out = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') inQuotes = !inQuotes;
      else if (ch === ',' && !inQuotes) { out.push(cur.trim()); cur = ''; }
      else cur += ch;
    }
    out.push(cur.trim());
    return out;
  };

  const headers = parseCsvRow(lines[0]).map(h => h.toLowerCase());
  const catByName = new Map(catalogState.categories.map(c => [c.name.toLowerCase(), c.id]));
  const payloads = [];

  for (let i = 1; i < lines.length; i++) {
    const cols = parseCsvRow(lines[i]);
    const get = (k) => {
      const idx = headers.findIndex(h => h.includes(k));
      return idx >= 0 ? cols[idx] : '';
    };
    const name = get('name');
    if (!name) continue;
    const catName = get('category').toLowerCase();
    const sku = get('sku') || `IMP-${Date.now()}-${i}`;
    payloads.push({
      sku,
      name,
      category_id: catByName.get(catName) || null,
      description: get('description') || '',
      sold_by: get('sold') === 'weight' ? 'weight' : 'each',
      price: Math.max(0, parseFloat(get('price')) || 0),
      cost: Math.max(0, parseFloat(get('cost')) || 0),
      barcode: get('barcode') || null,
      track_stock: /^y|true|1$/i.test(get('track')),
      is_composite: /^y|true|1$/i.test(get('composite')),
      available_for_sale: !/^n|false|0$/i.test(get('available') || 'Y')
    });
  }

  if (payloads.length === 0) {
    showAdminToast('No valid item rows found in CSV.', 'warning');
    return;
  }

  const { error } = await supabase.from('items').upsert(payloads, { onConflict: 'sku' });
  if (error) {
    showAdminToast('CSV import error: ' + error.message, 'error');
  } else {
    showAdminToast(`Imported ${payloads.length} items successfully!`, 'success');
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// CREATE / EDIT ITEM MODAL (Variants, Recipes BOM, Color/Shape vs Image)
// ─────────────────────────────────────────────────────────────────────────────
export function openEnterpriseItemModal(itemId = null, onSaved = null) {
  const modal = $('ent-generic-modal');
  const titleEl = $('ent-generic-modal-title');
  const bodyEl = $('ent-generic-modal-body');
  if (!modal || !titleEl || !bodyEl) return;

  const existing = itemId ? catalogState.items.find(i => String(i.id) === String(itemId)) : null;
  let localVariants = existing ? getItemVariants(existing.id).map(v => ({ ...v })) : [];
  let localRecipes = existing ? catalogState.recipes.filter(r => String(r.item_id) === String(existing.id)).map(r => ({ ...r })) : [];
  const linkedModGroupIds = new Set(
    existing ? catalogState.itemModifierLinks.filter(l => String(l.item_id) === String(existing.id)).map(l => String(l.group_id)) : []
  );

  let selectedColor = existing?.color_hex || '#3b82f6';
  let selectedShape = existing?.shape || 'square';
  let selectedRep = existing?.pos_representation || 'image';
  const allTaxes = (posState.getTaxes && posState.getTaxes()) || [];
  const existingTaxIds = new Set(
    existing && Array.isArray(existing.tax_ids)
      ? existing.tax_ids.map(String)
      : allTaxes.filter(t => t.apply_to_all !== false).map(t => String(t.id))
  );

  const calcBomCost = () => localRecipes.reduce((sum, r) => {
    const stk = catalogState.stockItems.find(s => String(s.id) === String(r.stock_item_id));
    return sum + (Number(r.qty_required || 0) * Number(stk?.cost_price || 0));
  }, 0);

  titleEl.textContent = existing ? `✏️ Edit Item: ${existing.name}` : '➕ Create Item';
  bodyEl.innerHTML = `
    <form id="ent-im-form" style="display:flex;flex-direction:column;gap:0.9rem;">
      <div style="display:grid;grid-template-columns:1.5fr 1fr;gap:0.75rem;">
        <div>
          <label class="adm-label">Item Name *</label>
          <input type="text" id="ent-im-name" class="adm-input" required value="${escapeHtml(existing?.name || '')}" placeholder="e.g. Chicken Dum Biryani" />
        </div>
        <div>
          <label class="adm-label">Category</label>
          <select id="ent-im-cat" class="adm-select">
            <option value="">— No Category —</option>
            ${catalogState.categories.map(c => `<option value="${c.id}" ${String(existing?.category_id || '') === String(c.id) ? 'selected' : ''}>${escapeHtml(c.emoji || '')} ${escapeHtml(c.name)}</option>`).join('')}
          </select>
        </div>
      </div>

      <div>
        <label class="adm-label">Description</label>
        <textarea id="ent-im-desc" class="adm-input" rows="2" placeholder="Optional dish description...">${escapeHtml(existing?.description || '')}</textarea>
      </div>

      <div style="display:flex;gap:1.25rem;flex-wrap:wrap;align-items:center;background:#fff;padding:0.7rem 0.9rem;border-radius:10px;border:1px solid #e2e8f0;">
        <label style="display:flex;align-items:center;gap:0.45rem;font-size:0.82rem;font-weight:700;cursor:pointer;">
          <input type="checkbox" id="ent-im-avail" ${!existing || existing.available_for_sale !== false ? 'checked' : ''} />
          Available for sale
        </label>
        <div style="display:flex;align-items:center;gap:0.75rem;font-size:0.82rem;">
          <strong style="color:#475569;">Sold by:</strong>
          <label style="cursor:pointer;"><input type="radio" name="ent-im-soldby" value="each" ${(!existing || existing.sold_by !== 'weight') ? 'checked' : ''} /> Each</label>
          <label style="cursor:pointer;"><input type="radio" name="ent-im-soldby" value="weight" ${existing?.sold_by === 'weight' ? 'checked' : ''} /> Weight / Volume</label>
        </div>
      </div>

      <div style="display:grid;grid-template-columns:repeat(4, 1fr);gap:0.65rem;">
        <div>
          <label class="adm-label">Price (₹) *</label>
          <input type="number" step="0.01" min="0" id="ent-im-price" class="adm-input" required value="${existing ? Number(existing.price || 0) : ''}" />
        </div>
        <div>
          <label class="adm-label">Cost (₹) <span id="ent-im-margin-badge" style="color:#059669;font-size:0.72rem;"></span></label>
          <input type="number" step="0.01" min="0" id="ent-im-cost" class="adm-input" value="${existing ? Number(existing.cost || 0) : 0}" />
        </div>
        <div>
          <label class="adm-label">SKU</label>
          <input type="text" id="ent-im-sku" class="adm-input" value="${escapeHtml(existing?.sku || '')}" placeholder="e.g. BIR-001" />
        </div>
        <div>
          <label class="adm-label">Barcode</label>
          <input type="text" id="ent-im-barcode" class="adm-input" value="${escapeHtml(existing?.barcode || '')}" placeholder="EAN / UPC" />
        </div>
      </div>

      <!-- Variants Section -->
      <div class="ent-card" style="padding:0.85rem;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.5rem;">
          <strong style="font-size:0.85rem;">Variants (Sizes / Portions)</strong>
          <button type="button" class="adm-btn adm-btn-outline adm-btn-sm" id="ent-im-add-var">+ Add Variant</button>
        </div>
        <div id="ent-im-vars-list" style="display:flex;flex-direction:column;gap:0.45rem;"></div>
      </div>

      <!-- Modifiers Assignment -->
      <div class="ent-card" style="padding:0.85rem;">
        <strong style="font-size:0.85rem;display:block;margin-bottom:0.45rem;">Modifiers Applied to This Item</strong>
        <div style="display:flex;gap:0.65rem;flex-wrap:wrap;">
          ${catalogState.modifierGroups.length === 0
            ? '<span style="font-size:0.78rem;color:#64748b;">No modifier groups yet. Create them in Items → Modifiers.</span>'
            : catalogState.modifierGroups.map(g => `
              <label style="display:inline-flex;align-items:center;gap:0.35rem;background:#f8fafc;border:1px solid #cbd5e1;padding:0.3rem 0.6rem;border-radius:8px;font-size:0.78rem;font-weight:600;cursor:pointer;">
                <input type="checkbox" class="ent-im-mod-chk" value="${g.id}" ${linkedModGroupIds.has(String(g.id)) ? 'checked' : ''} />
                ${escapeHtml(g.name)}
              </label>
            `).join('')}
        </div>
      </div>

      <!-- Inventory & Composite Recipe BOM -->
      <div class="ent-card" style="padding:0.85rem;">
        <div style="display:flex;gap:1.25rem;flex-wrap:wrap;align-items:center;margin-bottom:0.6rem;">
          <label style="display:flex;align-items:center;gap:0.4rem;font-size:0.82rem;font-weight:700;cursor:pointer;">
            <input type="checkbox" id="ent-im-composite" ${existing?.is_composite ? 'checked' : ''} />
            Composite Item (Recipe BOM)
          </label>
          <label style="display:flex;align-items:center;gap:0.4rem;font-size:0.82rem;font-weight:700;cursor:pointer;">
            <input type="checkbox" id="ent-im-track-stock" ${existing?.track_stock ? 'checked' : ''} />
            Track Stock
          </label>
          <span id="ent-im-bom-cost" style="margin-left:auto;font-size:0.78rem;font-weight:700;color:#0f766e;">Ingredient Cost: ₹0.00</span>
        </div>
        <div id="ent-im-bom-wrap" style="display:${existing?.is_composite || existing?.track_stock ? 'block' : 'none'};">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.45rem;">
            <span style="font-size:0.76rem;color:#64748b;">Linked Ingredients (auto-deducted on sale)</span>
            <button type="button" class="adm-btn adm-btn-outline adm-btn-sm" id="ent-im-add-bom">+ Add Ingredient</button>
          </div>
          <div id="ent-im-bom-list" style="display:flex;flex-direction:column;gap:0.4rem;"></div>
        </div>
      </div>

      ${allTaxes.length > 0 ? `
        <div class="ent-card" style="padding:0.85rem;">
          <strong style="font-size:0.85rem;display:block;margin-bottom:0.45rem;">Applicable Taxes</strong>
          <div style="display:flex;gap:0.65rem;flex-wrap:wrap;">
            ${allTaxes.map(tx => `
              <label style="display:inline-flex;align-items:center;gap:0.35rem;background:#f8fafc;border:1px solid #cbd5e1;padding:0.3rem 0.6rem;border-radius:8px;font-size:0.78rem;font-weight:600;cursor:pointer;">
                <input type="checkbox" class="ent-im-tax-chk" value="${escapeHtml(tx.id)}" ${existingTaxIds.has(String(tx.id)) ? 'checked' : ''} />
                ${escapeHtml(tx.name)} (${Number(tx.rate)}%, ${tx.tax_type === 'included' ? 'Incl.' : 'Added'})
              </label>
            `).join('')}
          </div>
        </div>
      ` : ''}

      <!-- POS Representation -->
      <div class="ent-card" style="padding:0.85rem;">
        <strong style="font-size:0.85rem;display:block;margin-bottom:0.5rem;">Representation on POS</strong>
        <div style="display:flex;gap:1rem;margin-bottom:0.65rem;font-size:0.82rem;">
          <label style="cursor:pointer;"><input type="radio" name="ent-im-rep" value="color_shape" ${selectedRep === 'color_shape' ? 'checked' : ''} /> Color and shape</label>
          <label style="cursor:pointer;"><input type="radio" name="ent-im-rep" value="image" ${selectedRep !== 'color_shape' ? 'checked' : ''} /> Image</label>
        </div>
        <div id="ent-im-rep-color-wrap" style="display:${selectedRep === 'color_shape' ? 'flex' : 'none'};gap:1rem;flex-wrap:wrap;align-items:center;">
          <div class="ent-swatch-row" id="ent-im-swatches">
            ${COLOR_SWATCHES.map(c => `<button type="button" class="ent-swatch-btn ${selectedColor === c ? 'selected' : ''}" data-color="${c}" style="background:${c};"></button>`).join('')}
          </div>
          <select id="ent-im-shape" class="adm-select" style="width:auto;font-size:0.8rem;">
            <option value="square" ${selectedShape === 'square' ? 'selected' : ''}>■ Square</option>
            <option value="circle" ${selectedShape === 'circle' ? 'selected' : ''}>● Circle</option>
            <option value="pentagon" ${selectedShape === 'pentagon' ? 'selected' : ''}>⬟ Pentagon</option>
            <option value="octagon" ${selectedShape === 'octagon' ? 'selected' : ''}>⯃ Octagon</option>
          </select>
        </div>
        <div id="ent-im-rep-img-wrap" style="display:${selectedRep !== 'color_shape' ? 'block' : 'none'};">
          <input type="text" id="ent-im-img-url" class="adm-input" value="${escapeHtml(existing?.image_url || '')}" placeholder="Image URL (e.g. /media/items/1.jpg or https://...)" />
        </div>
      </div>

      <div style="display:flex;justify-content:flex-end;gap:0.5rem;margin-top:0.25rem;">
        <button type="button" id="ent-im-cancel" class="adm-btn adm-btn-outline">Cancel</button>
        <button type="submit" id="ent-im-save" class="adm-btn adm-btn-primary">💾 Save Item</button>
      </div>
    </form>
  `;

  const closeModal = () => { modal.style.display = 'none'; };
  if ($('ent-generic-modal-close')) $('ent-generic-modal-close').onclick = closeModal;
  $('ent-im-cancel')?.addEventListener('click', closeModal);

  const updateMarginBadge = () => {
    const p = parseFloat($('ent-im-price')?.value) || 0;
    const c = parseFloat($('ent-im-cost')?.value) || 0;
    const badge = $('ent-im-margin-badge');
    if (badge) {
      badge.textContent = p > 0 && c > 0 ? `(${(((p - c) / p) * 100).toFixed(1)}% margin)` : '';
    }
  };
  $('ent-im-price')?.addEventListener('input', updateMarginBadge);
  $('ent-im-cost')?.addEventListener('input', updateMarginBadge);
  updateMarginBadge();

  const renderVariantsRows = () => {
    const list = $('ent-im-vars-list');
    if (!list) return;
    if (localVariants.length === 0) {
      list.innerHTML = '<span style="font-size:0.78rem;color:#64748b;">No variants added (uses base price above).</span>';
      return;
    }
    list.innerHTML = localVariants.map((v, idx) => `
      <div style="display:grid;grid-template-columns:1.3fr 0.8fr 0.8fr 0.9fr auto;gap:0.4rem;align-items:center;">
        <input type="text" class="adm-input ent-var-name" data-idx="${idx}" value="${escapeHtml(v.option_name || '')}" placeholder="Option (e.g. Full)" style="font-size:0.8rem;" />
        <input type="number" step="0.01" class="adm-input ent-var-price" data-idx="${idx}" value="${Number(v.price || 0)}" placeholder="Price" style="font-size:0.8rem;" />
        <input type="number" step="0.01" class="adm-input ent-var-cost" data-idx="${idx}" value="${Number(v.cost || 0)}" placeholder="Cost" style="font-size:0.8rem;" />
        <input type="text" class="adm-input ent-var-sku" data-idx="${idx}" value="${escapeHtml(v.sku || '')}" placeholder="SKU" style="font-size:0.8rem;" />
        <button type="button" class="adm-btn adm-btn-outline adm-btn-sm ent-var-del" data-idx="${idx}" style="color:#ef4444;">✕</button>
      </div>
    `).join('');

    list.querySelectorAll('.ent-var-name').forEach(inp => inp.addEventListener('input', () => { localVariants[inp.dataset.idx].option_name = inp.value; }));
    list.querySelectorAll('.ent-var-price').forEach(inp => inp.addEventListener('input', () => { localVariants[inp.dataset.idx].price = parseFloat(inp.value) || 0; }));
    list.querySelectorAll('.ent-var-cost').forEach(inp => inp.addEventListener('input', () => { localVariants[inp.dataset.idx].cost = parseFloat(inp.value) || 0; }));
    list.querySelectorAll('.ent-var-sku').forEach(inp => inp.addEventListener('input', () => { localVariants[inp.dataset.idx].sku = inp.value; }));
    list.querySelectorAll('.ent-var-del').forEach(btn => btn.addEventListener('click', () => {
      localVariants.splice(Number(btn.dataset.idx), 1);
      renderVariantsRows();
    }));
  };
  renderVariantsRows();
  $('ent-im-add-var')?.addEventListener('click', () => {
    localVariants.push({ option_name: '', price: parseFloat($('ent-im-price')?.value) || 0, cost: 0, sku: '' });
    renderVariantsRows();
  });

  const renderBomRows = () => {
    const list = $('ent-im-bom-list');
    const costEl = $('ent-im-bom-cost');
    if (costEl) costEl.textContent = `Ingredient Cost: ${fmtMoney(calcBomCost())}`;
    if (!list) return;
    if (localRecipes.length === 0) {
      list.innerHTML = '<span style="font-size:0.78rem;color:#64748b;">No ingredients linked yet.</span>';
      return;
    }
    list.innerHTML = localRecipes.map((r, idx) => `
      <div style="display:grid;grid-template-columns:1.6fr 0.7fr 0.6fr auto;gap:0.4rem;align-items:center;">
        <select class="adm-select ent-bom-stk" data-idx="${idx}" style="font-size:0.8rem;">
          ${catalogState.stockItems.map(s => `<option value="${escapeHtml(s.id)}" ${String(r.stock_item_id) === String(s.id) ? 'selected' : ''}>${escapeHtml(s.name)} (${escapeHtml(s.unit)})</option>`).join('')}
        </select>
        <input type="number" step="0.0001" min="0.0001" class="adm-input ent-bom-qty" data-idx="${idx}" value="${Number(r.qty_required || 1)}" style="font-size:0.8rem;" />
        <input type="text" class="adm-input ent-bom-unit" data-idx="${idx}" value="${escapeHtml(r.unit || 'kg')}" style="font-size:0.8rem;" />
        <button type="button" class="adm-btn adm-btn-outline adm-btn-sm ent-bom-del" data-idx="${idx}" style="color:#ef4444;">✕</button>
      </div>
    `).join('');

    list.querySelectorAll('.ent-bom-stk').forEach(sel => sel.addEventListener('change', () => {
      const stk = catalogState.stockItems.find(s => String(s.id) === sel.value);
      localRecipes[sel.dataset.idx].stock_item_id = sel.value;
      if (stk) localRecipes[sel.dataset.idx].unit = stk.unit || 'pcs';
      renderBomRows();
    }));
    list.querySelectorAll('.ent-bom-qty').forEach(inp => inp.addEventListener('input', () => {
      localRecipes[inp.dataset.idx].qty_required = parseFloat(inp.value) || 0;
      if ($('ent-im-bom-cost')) $('ent-im-bom-cost').textContent = `Ingredient Cost: ${fmtMoney(calcBomCost())}`;
    }));
    list.querySelectorAll('.ent-bom-unit').forEach(inp => inp.addEventListener('input', () => {
      localRecipes[inp.dataset.idx].unit = inp.value;
    }));
    list.querySelectorAll('.ent-bom-del').forEach(btn => btn.addEventListener('click', () => {
      localRecipes.splice(Number(btn.dataset.idx), 1);
      renderBomRows();
    }));
  };
  renderBomRows();

  const syncBomVisibility = () => {
    const show = $('ent-im-composite')?.checked || $('ent-im-track-stock')?.checked;
    if ($('ent-im-bom-wrap')) $('ent-im-bom-wrap').style.display = show ? 'block' : 'none';
  };
  $('ent-im-composite')?.addEventListener('change', syncBomVisibility);
  $('ent-im-track-stock')?.addEventListener('change', syncBomVisibility);

  $('ent-im-add-bom')?.addEventListener('click', () => {
    const firstStk = catalogState.stockItems[0];
    if (!firstStk) {
      showAdminToast('Add raw ingredients in Inventory first.', 'warning');
      return;
    }
    localRecipes.push({ stock_item_id: firstStk.id, qty_required: 0.1, unit: firstStk.unit || 'kg' });
    renderBomRows();
  });

  bodyEl.querySelectorAll('input[name="ent-im-rep"]').forEach(r => r.addEventListener('change', () => {
    selectedRep = r.value;
    if ($('ent-im-rep-color-wrap')) $('ent-im-rep-color-wrap').style.display = selectedRep === 'color_shape' ? 'flex' : 'none';
    if ($('ent-im-rep-img-wrap')) $('ent-im-rep-img-wrap').style.display = selectedRep !== 'color_shape' ? 'block' : 'none';
  }));

  bodyEl.querySelectorAll('#ent-im-swatches .ent-swatch-btn').forEach(btn => btn.addEventListener('click', () => {
    selectedColor = btn.dataset.color;
    bodyEl.querySelectorAll('#ent-im-swatches .ent-swatch-btn').forEach(b => b.classList.toggle('selected', b === btn));
  }));

  $('ent-im-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const rawImgUrl = ($('ent-im-img-url')?.value || '').trim();
    if (
      rawImgUrl &&
      !/^(\/(media|images|uploads)\/|https?:\/\/|data:image\/)/i.test(rawImgUrl)
    ) {
      notify('Image URL must be empty, a relative /media/ or /images/ path, https://..., or data:image/...', 'error');
      return;
    }
    const saveBtn = $('ent-im-save');
    if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = 'Saving...'; }

    try {
      const payload = {
        name: $('ent-im-name').value.trim(),
        category_id: $('ent-im-cat').value || null,
        description: $('ent-im-desc').value.trim(),
        available_for_sale: $('ent-im-avail').checked,
        sold_by: bodyEl.querySelector('input[name="ent-im-soldby"]:checked')?.value || 'each',
        price: parseFloat($('ent-im-price').value) || 0,
        cost: parseFloat($('ent-im-cost').value) || 0,
        sku: $('ent-im-sku').value.trim() || null,
        barcode: $('ent-im-barcode').value.trim() || null,
        is_composite: $('ent-im-composite').checked,
        track_stock: $('ent-im-track-stock').checked,
        pos_representation: selectedRep,
        color_hex: selectedColor,
        shape: $('ent-im-shape')?.value || 'square',
        image_url: $('ent-im-img-url')?.value.trim() || null,
        tax_ids: allTaxes.length > 0
          ? Array.from(bodyEl.querySelectorAll('.ent-im-tax-chk:checked')).map(c => c.value)
          : (existing?.tax_ids || []),
        updated_at: new Date().toISOString()
      };

      let savedItemId = existing?.id;
      if (existing) {
        const { error } = await supabase.from('items').update(payload).eq('id', existing.id);
        if (error) throw error;
      } else {
        const { data, error } = await supabase.from('items').insert([payload]).select().single();
        if (error) throw error;
        savedItemId = data.id;
      }

      // Sync variants
      await supabase.from('item_variants').delete().eq('item_id', savedItemId);
      const validVars = localVariants.filter(v => (v.option_name || '').trim()).map((v, idx) => ({
        item_id: savedItemId,
        option_name: v.option_name.trim(),
        price: Number(v.price || 0),
        cost: Number(v.cost || 0),
        sku: v.sku || null,
        sort_order: idx
      }));
      if (validVars.length > 0) {
        const { error: vErr } = await supabase.from('item_variants').insert(validVars);
        if (vErr) throw vErr;
      }

      // Sync modifier group links
      await supabase.from('item_modifier_groups').delete().eq('item_id', savedItemId);
      const checkedModIds = Array.from(bodyEl.querySelectorAll('.ent-im-mod-chk:checked')).map(c => ({
        item_id: savedItemId,
        group_id: c.value
      }));
      if (checkedModIds.length > 0) {
        const { error: mErr } = await supabase.from('item_modifier_groups').insert(checkedModIds);
        if (mErr) throw mErr;
      }

      // Sync recipe BOM
      await supabase.from('item_recipes').delete().eq('item_id', savedItemId);
      const validBom = localRecipes.filter(r => r.stock_item_id && Number(r.qty_required) > 0).map(r => ({
        item_id: savedItemId,
        stock_item_id: r.stock_item_id,
        qty_required: Number(r.qty_required),
        unit: r.unit || 'pcs'
      }));
      if (validBom.length > 0) {
        const { error: rErr } = await supabase.from('item_recipes').insert(validBom);
        if (rErr) throw rErr;
      }

      await loadEnterpriseCatalog(true);
      showAdminToast(`Item "${payload.name}" saved!`, 'success');
      closeModal();
      if (typeof onSaved === 'function') onSaved();
    } catch (err) {
      showAdminToast('Failed saving item: ' + err.message, 'error');
    } finally {
      if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = '💾 Save Item'; }
    }
  });

  modal.style.display = 'flex';
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. CATEGORIES VIEW (+ ADD CATEGORY with Color Swatch)
// ─────────────────────────────────────────────────────────────────────────────
function renderCategoriesView(body) {
  const counts = new Map();
  catalogState.items.forEach(it => {
    if (it.category_id) counts.set(String(it.category_id), (counts.get(String(it.category_id)) || 0) + 1);
  });

  body.innerHTML = `
    <div class="ent-card">
      <div class="ent-toolbar">
        <div>
          <h3 style="margin:0;font-size:1rem;font-weight:800;">Categories (${catalogState.categories.length})</h3>
          <p style="margin:2px 0 0;font-size:0.78rem;color:#64748b;">Create and color-tag menu categories</p>
        </div>
        <button type="button" class="adm-btn adm-btn-primary adm-btn-sm" id="ent-add-cat-btn">+ Add Category</button>
      </div>
      <div class="adm-table-wrap">
        <table class="adm-table" style="width:100%;">
          <thead>
            <tr>
              <th>Color &amp; Name</th>
              <th>Slug</th>
              <th>Items</th>
              <th style="text-align:right;">Actions</th>
            </tr>
          </thead>
          <tbody>
            ${catalogState.categories.length === 0 ? `
              <tr><td colspan="4" style="text-align:center;padding:2rem;color:#64748b;">No categories in database yet.</td></tr>
            ` : catalogState.categories.map(c => `
              <tr>
                <td>
                  <div style="display:flex;align-items:center;gap:0.6rem;">
                    <span style="width:22px;height:22px;border-radius:6px;background:${escapeHtml(c.color_hex || '#10b981')};display:inline-flex;align-items:center;justify-content:center;color:#fff;font-size:0.75rem;">${escapeHtml(c.emoji || '')}</span>
                    <strong>${escapeHtml(c.name)}</strong>
                  </div>
                </td>
                <td style="font-family:monospace;font-size:0.78rem;color:#64748b;">${escapeHtml(c.slug)}</td>
                <td>${counts.get(String(c.id)) || 0} items</td>
                <td style="text-align:right;">
                  <button type="button" class="adm-btn adm-btn-outline adm-btn-sm ent-edit-cat-btn" data-id="${c.id}">✏️ Edit</button>
                  <button type="button" class="adm-btn adm-btn-outline adm-btn-sm ent-del-cat-btn" data-id="${c.id}" style="color:#ef4444;">🗑️</button>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  $('ent-add-cat-btn')?.addEventListener('click', () => openCategoryModal(null, () => renderCategoriesView(body)));
  body.querySelectorAll('.ent-edit-cat-btn').forEach(btn => btn.addEventListener('click', () => openCategoryModal(btn.dataset.id, () => renderCategoriesView(body))));
  body.querySelectorAll('.ent-del-cat-btn').forEach(btn => btn.addEventListener('click', async () => {
    if (!confirm('Delete this category? Items will remain uncategorized.')) return;
    const { error } = await supabase.from('categories').delete().eq('id', btn.dataset.id);
    if (error) return showAdminToast('Delete failed: ' + error.message, 'error');
    await loadEnterpriseCatalog(true);
    renderCategoriesView(body);
  }));
}

function openCategoryModal(catId = null, onSaved = null) {
  const modal = $('ent-generic-modal');
  const titleEl = $('ent-generic-modal-title');
  const bodyEl = $('ent-generic-modal-body');
  if (!modal || !titleEl || !bodyEl) return;

  const existing = catId ? catalogState.categories.find(c => String(c.id) === String(catId)) : null;
  let chosenColor = existing?.color_hex || COLOR_SWATCHES[0];

  titleEl.textContent = existing ? '✏️ Edit Category' : '➕ Add Category';
  bodyEl.innerHTML = `
    <form id="ent-catm-form" style="display:flex;flex-direction:column;gap:0.9rem;">
      <div style="display:grid;grid-template-columns:80px 1fr;gap:0.75rem;">
        <div>
          <label class="adm-label">Emoji</label>
          <input type="text" id="ent-catm-emoji" class="adm-input" value="${escapeHtml(existing?.emoji || '🍽️')}" style="text-align:center;" />
        </div>
        <div>
          <label class="adm-label">Category Name *</label>
          <input type="text" id="ent-catm-name" class="adm-input" required value="${escapeHtml(existing?.name || '')}" placeholder="e.g. Signature Biryani" />
        </div>
      </div>
      <div>
        <label class="adm-label">Category Color</label>
        <div class="ent-swatch-row" id="ent-catm-swatches" style="margin-top:0.35rem;">
          ${COLOR_SWATCHES.map(c => `<button type="button" class="ent-swatch-btn ${chosenColor === c ? 'selected' : ''}" data-color="${c}" style="background:${c};"></button>`).join('')}
          <input type="color" id="ent-catm-color-hex" value="${escapeHtml(chosenColor)}" style="width:32px;height:28px;border:none;cursor:pointer;" />
        </div>
      </div>
      <div style="display:flex;justify-content:flex-end;gap:0.5rem;">
        <button type="button" id="ent-catm-cancel" class="adm-btn adm-btn-outline">Cancel</button>
        <button type="submit" class="adm-btn adm-btn-primary">Save Category</button>
      </div>
    </form>
  `;

  const closeModal = () => { modal.style.display = 'none'; };
  if ($('ent-generic-modal-close')) $('ent-generic-modal-close').onclick = closeModal;
  $('ent-catm-cancel')?.addEventListener('click', closeModal);

  bodyEl.querySelectorAll('#ent-catm-swatches .ent-swatch-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      chosenColor = btn.dataset.color;
      if ($('ent-catm-color-hex')) $('ent-catm-color-hex').value = chosenColor;
      bodyEl.querySelectorAll('#ent-catm-swatches .ent-swatch-btn').forEach(b => b.classList.toggle('selected', b === btn));
    });
  });
  $('ent-catm-color-hex')?.addEventListener('input', (e) => { chosenColor = e.target.value; });

  $('ent-catm-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('ent-catm-emoji') ? $('ent-catm-name').value.trim() : '';
    const emoji = $('ent-catm-emoji')?.value.trim() || '🍽️';
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `cat-${Date.now()}`;
    const payload = { name, slug, emoji, color_hex: chosenColor, active: true };

    const res = existing
      ? await supabase.from('categories').update(payload).eq('id', existing.id)
      : await supabase.from('categories').insert([payload]);
    if (res.error) return showAdminToast('Category save failed: ' + res.error.message, 'error');
    await loadEnterpriseCatalog(true);
    showAdminToast('Category saved!', 'success');
    closeModal();
    if (typeof onSaved === 'function') onSaved();
  });

  modal.style.display = 'flex';
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. MODIFIERS VIEW (+ ADD MODIFIER)
// ─────────────────────────────────────────────────────────────────────────────
function renderModifiersView(body) {
  body.innerHTML = `
    <div class="ent-card">
      <div class="ent-toolbar">
        <div>
          <h3 style="margin:0;font-size:1rem;font-weight:800;">Modifiers (${catalogState.modifierGroups.length})</h3>
          <p style="margin:2px 0 0;font-size:0.78rem;color:#64748b;">Create add-on option groups (e.g. Spice Level, Extra Toppings) with individual pricing</p>
        </div>
        <button type="button" class="adm-btn adm-btn-primary adm-btn-sm" id="ent-add-mod-btn">+ Add Modifier</button>
      </div>
      <div class="adm-table-wrap">
        <table class="adm-table" style="width:100%;">
          <thead>
            <tr>
              <th>Modifier Group</th>
              <th>Options &amp; Pricing</th>
              <th>Selection Rules</th>
              <th>Assigned Items</th>
              <th style="text-align:right;">Actions</th>
            </tr>
          </thead>
          <tbody>
            ${catalogState.modifierGroups.length === 0 ? `
              <tr><td colspan="5" style="text-align:center;padding:2rem;color:#64748b;">No modifier groups yet. Click <strong>+ Add Modifier</strong>.</td></tr>
            ` : catalogState.modifierGroups.map(g => {
              const opts = catalogState.modifierOptions.filter(o => String(o.group_id) === String(g.id));
              const linkedCount = catalogState.itemModifierLinks.filter(l => String(l.group_id) === String(g.id)).length;
              return `
                <tr>
                  <td><strong>${escapeHtml(g.name)}</strong></td>
                  <td>
                    <div style="display:flex;gap:0.35rem;flex-wrap:wrap;">
                      ${opts.map(o => `<span style="background:#f1f5f9;border:1px solid #cbd5e1;border-radius:6px;padding:2px 7px;font-size:0.75rem;">${escapeHtml(o.name)} (${Number(o.price) > 0 ? '+' + fmtMoney(o.price) : 'Free'})</span>`).join('')}
                    </div>
                  </td>
                  <td style="font-size:0.78rem;color:#475569;">${g.required ? 'Required' : 'Optional'} · Max ${g.max_select}</td>
                  <td style="font-size:0.8rem;">${linkedCount} items</td>
                  <td style="text-align:right;">
                    <button type="button" class="adm-btn adm-btn-outline adm-btn-sm ent-edit-mod-btn" data-id="${g.id}">✏️ Edit</button>
                    <button type="button" class="adm-btn adm-btn-outline adm-btn-sm ent-del-mod-btn" data-id="${g.id}" style="color:#ef4444;">🗑️</button>
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  $('ent-add-mod-btn')?.addEventListener('click', () => openModifierModal(null, () => renderModifiersView(body)));
  body.querySelectorAll('.ent-edit-mod-btn').forEach(btn => btn.addEventListener('click', () => openModifierModal(btn.dataset.id, () => renderModifiersView(body))));
  body.querySelectorAll('.ent-del-mod-btn').forEach(btn => btn.addEventListener('click', async () => {
    if (!confirm('Delete this modifier group?')) return;
    const { error } = await supabase.from('modifier_groups').delete().eq('id', btn.dataset.id);
    if (error) return showAdminToast('Delete failed: ' + error.message, 'error');
    await loadEnterpriseCatalog(true);
    renderModifiersView(body);
  }));
}

function openModifierModal(groupId = null, onSaved = null) {
  const modal = $('ent-generic-modal');
  const titleEl = $('ent-generic-modal-title');
  const bodyEl = $('ent-generic-modal-body');
  if (!modal || !titleEl || !bodyEl) return;

  const existing = groupId ? catalogState.modifierGroups.find(g => String(g.id) === String(groupId)) : null;
  let localOpts = existing
    ? catalogState.modifierOptions.filter(o => String(o.group_id) === String(existing.id)).map(o => ({ ...o }))
    : [{ name: '', price: 0 }];
  const assignedIds = new Set(
    existing ? catalogState.itemModifierLinks.filter(l => String(l.group_id) === String(existing.id)).map(l => String(l.item_id)) : []
  );

  titleEl.textContent = existing ? `✏️ Edit Modifier Group: ${existing.name}` : '➕ Add Modifier Group';
  bodyEl.innerHTML = `
    <form id="ent-modm-form" style="display:flex;flex-direction:column;gap:0.85rem;">
      <div>
        <label class="adm-label">Modifier Name *</label>
        <input type="text" id="ent-modm-name" class="adm-input" required value="${escapeHtml(existing?.name || '')}" placeholder="e.g. Spice Level or Extra Toppings" />
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:0.65rem;align-items:end;">
        <div>
          <label class="adm-label">Min Select</label>
          <input type="number" min="0" id="ent-modm-min" class="adm-input" value="${existing?.min_select ?? 0}" />
        </div>
        <div>
          <label class="adm-label">Max Select</label>
          <input type="number" min="1" id="ent-modm-max" class="adm-input" value="${existing?.max_select ?? 3}" />
        </div>
        <label style="display:flex;align-items:center;gap:0.4rem;font-size:0.82rem;font-weight:700;padding-bottom:0.45rem;cursor:pointer;">
          <input type="checkbox" id="ent-modm-req" ${existing?.required ? 'checked' : ''} /> Required
        </label>
      </div>

      <div class="ent-card" style="padding:0.85rem;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.5rem;">
          <strong style="font-size:0.84rem;">Options &amp; Additional Price (₹)</strong>
          <button type="button" class="adm-btn adm-btn-outline adm-btn-sm" id="ent-modm-add-opt">+ Add Option</button>
        </div>
        <div id="ent-modm-opts-list" style="display:flex;flex-direction:column;gap:0.45rem;"></div>
      </div>

      <div class="ent-card" style="padding:0.85rem;">
        <strong style="font-size:0.84rem;display:block;margin-bottom:0.45rem;">Apply to Items (${assignedIds.size} selected)</strong>
        <div style="max-height:150px;overflow-y:auto;display:grid;grid-template-columns:repeat(auto-fill, minmax(180px, 1fr));gap:0.35rem;">
          ${catalogState.items.map(it => `
            <label style="font-size:0.78rem;display:flex;align-items:center;gap:0.35rem;cursor:pointer;">
              <input type="checkbox" class="ent-modm-item-chk" value="${it.id}" ${assignedIds.has(String(it.id)) ? 'checked' : ''} />
              ${escapeHtml(it.name)}
            </label>
          `).join('')}
        </div>
      </div>

      <div style="display:flex;justify-content:flex-end;gap:0.5rem;">
        <button type="button" id="ent-modm-cancel" class="adm-btn adm-btn-outline">Cancel</button>
        <button type="submit" class="adm-btn adm-btn-primary">💾 Save Modifier</button>
      </div>
    </form>
  `;

  const closeModal = () => { modal.style.display = 'none'; };
  if ($('ent-generic-modal-close')) $('ent-generic-modal-close').onclick = closeModal;
  $('ent-modm-cancel')?.addEventListener('click', closeModal);

  const renderOpts = () => {
    const list = $('ent-modm-opts-list');
    if (!list) return;
    list.innerHTML = localOpts.map((o, idx) => `
      <div style="display:grid;grid-template-columns:1.6fr 0.8fr auto;gap:0.4rem;align-items:center;">
        <input type="text" class="adm-input ent-modm-opt-name" data-idx="${idx}" value="${escapeHtml(o.name || '')}" placeholder="Option name (e.g. Extra Cheese)" style="font-size:0.82rem;" />
        <input type="number" step="0.01" class="adm-input ent-modm-opt-price" data-idx="${idx}" value="${Number(o.price || 0)}" placeholder="Price ₹" style="font-size:0.82rem;" />
        <button type="button" class="adm-btn adm-btn-outline adm-btn-sm ent-modm-opt-del" data-idx="${idx}" style="color:#ef4444;">✕</button>
      </div>
    `).join('');
    list.querySelectorAll('.ent-modm-opt-name').forEach(inp => inp.addEventListener('input', () => { localOpts[inp.dataset.idx].name = inp.value; }));
    list.querySelectorAll('.ent-modm-opt-price').forEach(inp => inp.addEventListener('input', () => { localOpts[inp.dataset.idx].price = parseFloat(inp.value) || 0; }));
    list.querySelectorAll('.ent-modm-opt-del').forEach(btn => btn.addEventListener('click', () => {
      localOpts.splice(Number(btn.dataset.idx), 1);
      renderOpts();
    }));
  };
  renderOpts();
  $('ent-modm-add-opt')?.addEventListener('click', () => { localOpts.push({ name: '', price: 0 }); renderOpts(); });

  $('ent-modm-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const payload = {
        name: $('ent-modm-name').value.trim(),
        min_select: parseInt($('ent-modm-min').value, 10) || 0,
        max_select: Math.max(1, parseInt($('ent-modm-max').value, 10) || 1),
        required: $('ent-modm-req').checked
      };
      let savedId = existing?.id;
      if (existing) {
        const { error } = await supabase.from('modifier_groups').update(payload).eq('id', existing.id);
        if (error) throw error;
      } else {
        const { data, error } = await supabase.from('modifier_groups').insert([payload]).select().single();
        if (error) throw error;
        savedId = data.id;
      }

      await supabase.from('modifier_options').delete().eq('group_id', savedId);
      const validOpts = localOpts.filter(o => (o.name || '').trim()).map((o, i) => ({
        group_id: savedId,
        name: o.name.trim(),
        price: Number(o.price || 0),
        sort_order: i
      }));
      if (validOpts.length > 0) {
        const { error } = await supabase.from('modifier_options').insert(validOpts);
        if (error) throw error;
      }

      await supabase.from('item_modifier_groups').delete().eq('group_id', savedId);
      const itemLinks = Array.from(bodyEl.querySelectorAll('.ent-modm-item-chk:checked')).map(c => ({
        item_id: c.value,
        group_id: savedId
      }));
      if (itemLinks.length > 0) {
        const { error } = await supabase.from('item_modifier_groups').insert(itemLinks);
        if (error) throw error;
      }

      await loadEnterpriseCatalog(true);
      showAdminToast('Modifier group saved!', 'success');
      closeModal();
      if (typeof onSaved === 'function') onSaved();
    } catch (err) {
      showAdminToast('Failed saving modifier: ' + err.message, 'error');
    }
  });

  modal.style.display = 'flex';
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. DISCOUNTS VIEW (Percentage % or Fixed ₹, Restricted Access, Scope)
// ─────────────────────────────────────────────────────────────────────────────
function renderDiscountsView(body) {
  body.innerHTML = `
    <div class="ent-card">
      <div class="ent-toolbar">
        <div>
          <h3 style="margin:0;font-size:1rem;font-weight:800;">Discounts (${catalogState.discounts.length})</h3>
          <p style="margin:2px 0 0;font-size:0.78rem;color:#64748b;">Configurable percentage (%) or fixed-amount (₹) POS discounts with restricted access control</p>
        </div>
        <div style="display:flex;gap:0.5rem;">
          <button type="button" class="adm-btn adm-btn-outline adm-btn-sm" onclick="window.switchPanel && window.switchPanel('coupons')">🎟️ Promo Coupons</button>
          <button type="button" class="adm-btn adm-btn-primary adm-btn-sm" id="ent-add-disc-btn">+ Add Discount</button>
        </div>
      </div>
      <div class="adm-table-wrap">
        <table class="adm-table" style="width:100%;">
          <thead>
            <tr>
              <th>Discount Name</th>
              <th>Value</th>
              <th>Scope</th>
              <th>Restricted Access</th>
              <th>Status</th>
              <th style="text-align:right;">Actions</th>
            </tr>
          </thead>
          <tbody>
            ${catalogState.discounts.length === 0 ? `
              <tr><td colspan="6" style="text-align:center;padding:2rem;color:#64748b;">No reusable POS discounts created yet.</td></tr>
            ` : catalogState.discounts.map(d => `
              <tr>
                <td><strong>${escapeHtml(d.name)}</strong></td>
                <td style="font-weight:800;color:#059669;">${d.discount_type === 'percentage' ? `${Number(d.value)}%` : fmtMoney(d.value)}</td>
                <td style="text-transform:capitalize;">${escapeHtml(d.scope || 'order')}</td>
                <td>${d.restricted_access ? '🔒 Manager PIN / Restricted' : '🌐 All Cashiers'}</td>
                <td>${d.active !== false ? '<span class="adm-badge adm-badge-success">Active</span>' : '<span class="adm-badge">Inactive</span>'}</td>
                <td style="text-align:right;">
                  <button type="button" class="adm-btn adm-btn-outline adm-btn-sm ent-edit-disc-btn" data-id="${d.id}">✏️ Edit</button>
                  <button type="button" class="adm-btn adm-btn-outline adm-btn-sm ent-del-disc-btn" data-id="${d.id}" style="color:#ef4444;">🗑️</button>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  $('ent-add-disc-btn')?.addEventListener('click', () => openDiscountModal(null, () => renderDiscountsView(body)));
  body.querySelectorAll('.ent-edit-disc-btn').forEach(btn => btn.addEventListener('click', () => openDiscountModal(btn.dataset.id, () => renderDiscountsView(body))));
  body.querySelectorAll('.ent-del-disc-btn').forEach(btn => btn.addEventListener('click', async () => {
    if (!confirm('Delete this discount?')) return;
    const { error } = await supabase.from('discounts').delete().eq('id', btn.dataset.id);
    if (error) return showAdminToast('Delete failed: ' + error.message, 'error');
    await loadEnterpriseCatalog(true);
    renderDiscountsView(body);
  }));
}

function openDiscountModal(discId = null, onSaved = null) {
  const modal = $('ent-generic-modal');
  const titleEl = $('ent-generic-modal-title');
  const bodyEl = $('ent-generic-modal-body');
  if (!modal || !titleEl || !bodyEl) return;
  const existing = discId ? catalogState.discounts.find(d => String(d.id) === String(discId)) : null;

  titleEl.textContent = existing ? `✏️ Edit Discount: ${existing.name}` : '➕ Create Discount';
  bodyEl.innerHTML = `
    <form id="ent-discm-form" style="display:flex;flex-direction:column;gap:0.85rem;">
      <div>
        <label class="adm-label">Discount Name *</label>
        <input type="text" id="ent-discm-name" class="adm-input" required value="${escapeHtml(existing?.name || '')}" placeholder="e.g. Staff Discount 15% or Flat ₹100 Off" />
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:0.65rem;">
        <div>
          <label class="adm-label">Type</label>
          <select id="ent-discm-type" class="adm-select">
            <option value="percentage" ${(!existing || existing.discount_type === 'percentage') ? 'selected' : ''}>Percentage (%)</option>
            <option value="fixed" ${existing?.discount_type === 'fixed' ? 'selected' : ''}>Fixed Amount (₹)</option>
          </select>
        </div>
        <div>
          <label class="adm-label">Value *</label>
          <input type="number" step="0.01" min="0" id="ent-discm-val" class="adm-input" required value="${existing ? Number(existing.value || 0) : ''}" />
        </div>
        <div>
          <label class="adm-label">Scope</label>
          <select id="ent-discm-scope" class="adm-select">
            <option value="order" ${(!existing || existing.scope === 'order') ? 'selected' : ''}>Whole Order</option>
            <option value="item" ${existing?.scope === 'item' ? 'selected' : ''}>Specific Items</option>
            <option value="category" ${existing?.scope === 'category' ? 'selected' : ''}>Category</option>
          </select>
        </div>
      </div>
      <div style="display:flex;gap:1.25rem;align-items:center;">
        <label style="display:flex;align-items:center;gap:0.4rem;font-size:0.82rem;font-weight:700;cursor:pointer;">
          <input type="checkbox" id="ent-discm-restricted" ${existing?.restricted_access ? 'checked' : ''} /> Restricted access (Requires Manager/Owner permission)
        </label>
        <label style="display:flex;align-items:center;gap:0.4rem;font-size:0.82rem;font-weight:700;cursor:pointer;">
          <input type="checkbox" id="ent-discm-active" ${!existing || existing.active !== false ? 'checked' : ''} /> Active
        </label>
      </div>
      <div style="display:flex;justify-content:flex-end;gap:0.5rem;">
        <button type="button" id="ent-discm-cancel" class="adm-btn adm-btn-outline">Cancel</button>
        <button type="submit" class="adm-btn adm-btn-primary">💾 Save Discount</button>
      </div>
    </form>
  `;

  const closeModal = () => { modal.style.display = 'none'; };
  if ($('ent-generic-modal-close')) $('ent-generic-modal-close').onclick = closeModal;
  $('ent-discm-cancel')?.addEventListener('click', closeModal);

  $('ent-discm-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = {
      name: $('ent-discm-name').value.trim(),
      discount_type: $('ent-discm-type').value,
      value: parseFloat($('ent-discm-val').value) || 0,
      scope: $('ent-discm-scope').value,
      restricted_access: $('ent-discm-restricted').checked,
      active: $('ent-discm-active').checked
    };
    const res = existing
      ? await supabase.from('discounts').update(payload).eq('id', existing.id)
      : await supabase.from('discounts').insert([payload]);
    if (res.error) return showAdminToast('Save failed: ' + res.error.message, 'error');
    await loadEnterpriseCatalog(true);
    showAdminToast('Discount saved!', 'success');
    closeModal();
    if (typeof onSaved === 'function') onSaved();
  });

  modal.style.display = 'flex';
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. POS VARIANT, WEIGHT & MODIFIER PICKER MODAL
// ─────────────────────────────────────────────────────────────────────────────
export function openPosVariantModifierModal(item, onConfirm) {
  const entItem = findEnterpriseItemMatch(item) || item;
  const variants = entItem?.id ? getItemVariants(entItem.id) : [];
  const modGroups = entItem?.id ? getItemModifierGroups(entItem.id) : [];
  const isWeight = entItem?.sold_by === 'weight';

  if (variants.length === 0 && modGroups.length === 0 && !isWeight) {
    return false; // Caller can add directly without modal
  }

  const modal = $('ent-pos-variant-modifier-modal');
  const body = $('ent-vm-body');
  if (!modal || !body) return false;

  if ($('ent-vm-title')) $('ent-vm-title').textContent = entItem.name || item.name;
  if ($('ent-vm-sub')) $('ent-vm-sub').textContent = isWeight ? 'Enter weight / volume and select options' : 'Choose variant & add-ons';

  let selectedVariant = variants[0] || null;
  let qtyVal = isWeight ? 0.5 : 1;
  const selectedMods = new Map(); // groupId -> array of option objects

  const calcTotal = () => {
    const basePrice = selectedVariant ? Number(selectedVariant.price || 0) : Number(entItem.price ?? item.price ?? 0);
    let modDelta = 0;
    selectedMods.forEach(opts => opts.forEach(o => { modDelta += Number(o.price || 0); }));
    return { basePrice, modDelta, unitTotal: basePrice + modDelta, lineTotal: (basePrice + modDelta) * qtyVal };
  };

  const renderBody = () => {
    const totals = calcTotal();
    body.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:0.9rem;">
        ${variants.length > 0 ? `
          <div>
            <strong style="font-size:0.84rem;display:block;margin-bottom:0.4rem;">Select Variant</strong>
            <div style="display:flex;gap:0.45rem;flex-wrap:wrap;">
              ${variants.map(v => `
                <button type="button" class="adm-btn adm-btn-sm ${selectedVariant && String(selectedVariant.id) === String(v.id) ? 'adm-btn-primary' : 'adm-btn-outline'} ent-vm-var-btn" data-var-id="${v.id}">
                  ${escapeHtml(v.option_name)} · ${fmtMoney(v.price)}
                </button>
              `).join('')}
            </div>
          </div>
        ` : ''}

        ${isWeight ? `
          <div>
            <label class="adm-label">Weight / Volume Quantity</label>
            <input type="number" step="0.001" min="0.001" id="ent-vm-weight-qty" class="adm-input" value="${qtyVal}" />
          </div>
        ` : ''}

        ${modGroups.map(g => `
          <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:0.75rem;">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.4rem;">
              <strong style="font-size:0.84rem;">${escapeHtml(g.name)} ${g.required ? '<span style="color:#ef4444;">*</span>' : ''}</strong>
              <span style="font-size:0.74rem;color:#64748b;">Max ${g.max_select}</span>
            </div>
            <div style="display:flex;gap:0.4rem;flex-wrap:wrap;">
              ${(g.options || []).map(o => {
                const arr = selectedMods.get(String(g.id)) || [];
                const isSel = arr.some(x => String(x.id) === String(o.id));
                return `
                  <button type="button" class="adm-btn adm-btn-sm ${isSel ? 'adm-btn-primary' : 'adm-btn-outline'} ent-vm-mod-btn" data-group-id="${g.id}" data-opt-id="${o.id}">
                    ${escapeHtml(o.name)} ${Number(o.price) > 0 ? `(+${fmtMoney(o.price)})` : ''}
                  </button>
                `;
              }).join('')}
            </div>
          </div>
        `).join('')}

        <div style="display:flex;justify-content:space-between;align-items:center;padding-top:0.6rem;border-top:1px solid #e2e8f0;">
          <div>
            <div style="font-size:0.75rem;color:#64748b;">Unit Price (incl. modifiers)</div>
            <strong style="font-size:1.15rem;color:#059669;">${fmtMoney(totals.lineTotal)}</strong>
          </div>
          <button type="button" id="ent-vm-confirm-btn" class="adm-btn adm-btn-primary" style="font-weight:800;">Add to Order</button>
        </div>
      </div>
    `;

    body.querySelectorAll('.ent-vm-var-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        selectedVariant = variants.find(v => String(v.id) === btn.dataset.varId) || null;
        renderBody();
      });
    });

    $('ent-vm-weight-qty')?.addEventListener('input', (e) => {
      qtyVal = Math.max(0.001, parseFloat(e.target.value) || 0.001);
      const t = calcTotal();
      const strongEl = body.querySelector('strong[style*="1.15rem"]');
      if (strongEl) strongEl.textContent = fmtMoney(t.lineTotal);
    });

    body.querySelectorAll('.ent-vm-mod-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const g = modGroups.find(x => String(x.id) === btn.dataset.groupId);
        const o = g?.options?.find(x => String(x.id) === btn.dataset.optId);
        if (!g || !o) return;
        const curr = selectedMods.get(String(g.id)) || [];
        const existsIdx = curr.findIndex(x => String(x.id) === String(o.id));
        if (existsIdx >= 0) {
          curr.splice(existsIdx, 1);
        } else {
          if (g.max_select === 1) {
            curr.length = 0;
            curr.push(o);
          } else if (curr.length < g.max_select) {
            curr.push(o);
          } else {
            showAdminToast(`Max ${g.max_select} option(s) allowed for ${g.name}`, 'info');
            return;
          }
        }
        selectedMods.set(String(g.id), curr);
        renderBody();
      });
    });

    $('ent-vm-confirm-btn')?.addEventListener('click', () => {
      for (const g of modGroups) {
        const count = (selectedMods.get(String(g.id)) || []).length;
        if ((g.required || g.min_select > 0) && count < Math.max(1, g.min_select || 0)) {
          showAdminToast(`Please select at least ${Math.max(1, g.min_select || 1)} option for ${g.name}`, 'error');
          return;
        }
      }
      const flatMods = [];
      selectedMods.forEach((opts, gId) => {
        const g = modGroups.find(x => String(x.id) === gId);
        opts.forEach(o => flatMods.push({
          group_id: gId,
          group_name: g?.name || '',
          groupName: g?.name || '',
          option_id: o.id,
          optionId: o.id,
          name: o.name,
          optionName: o.name,
          price: Number(o.price || 0),
          price_delta: Number(o.price || 0)
        }));
      });
      const finalTotals = calcTotal();
      const variantSuffix = selectedVariant ? ` (${selectedVariant.option_name})` : '';
      const modSuffix = flatMods.length > 0 ? ` [${flatMods.map(m => m.name).join(', ')}]` : '';

      modal.style.display = 'none';
      if (typeof onConfirm === 'function') {
        onConfirm({
          ...item,
          item_uuid: entItem?.id || null,
          variant_id: selectedVariant?.id || null,
          variant_name: selectedVariant?.option_name || null,
          modifier_selections: flatMods,
          name: `${entItem.name || item.name}${variantSuffix}`,
          price: finalTotals.unitTotal,
          qty: qtyVal,
          notes: modSuffix ? modSuffix.trim() : (item.notes || '')
        });
      }
    });
  };

  $('ent-vm-close-btn')?.addEventListener('click', () => { modal.style.display = 'none'; });
  renderBody();
  modal.style.display = 'flex';
  return true;
}
