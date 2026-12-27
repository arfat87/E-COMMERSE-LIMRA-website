import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  MISSING_ITEM_PLACEHOLDER_URL,
  SAC_RESTAURANT_SERVICE,
  type MenuCategoryRecord,
} from '@limra/shared';
import {
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  Edit3,
  Layers,
  LayoutGrid,
  List,
  MapPin,
  Plus,
  Search,
  Tag,
  Trash2,
  Upload,
  Utensils,
} from 'lucide-react';
import { apiDelete, apiGet, apiPatch, apiPost } from '../../core/api-client.js';
import { compressImageForUpload } from '../../core/image-compress.js';
import {
  buildResolvedCategoryDirectory,
  getCategoryDisplayLabel,
  matchesMenuSearch,
  normalizeCategorySlug,
} from '../../core/menu-catalog.js';
import { supabase } from '../../core/supabase.js';
import { AdminImageField, AdminMediaPickerModal } from './AdminMediaPickerModal.js';
import type {
  AdminComboRecord,
  AdminCouponRecord,
  AdminDeliveryZone,
  AdminMenuItem,
  AdminMenuSubTabKey,
} from './types.js';

export interface AdminMenuSectionProps {
  menu: AdminMenuItem[];
  activeTab?: AdminMenuSubTabKey;
  onTabChange?: (tab: AdminMenuSubTabKey) => void;
  onReloadMenu: () => Promise<void>;
  onToast: (message: string, kind?: 'success' | 'error' | 'info') => void;
}

const DIET_CYCLE = ['veg', 'non-veg', 'egg'] as const;

function nextDietValue(current: string): string {
  const norm = String(current || 'veg').toLowerCase();
  const idx = DIET_CYCLE.indexOf(norm as (typeof DIET_CYCLE)[number]);
  return DIET_CYCLE[(idx + 1) % DIET_CYCLE.length]!;
}

export function AdminMenuSection({
  menu,
  activeTab,
  onTabChange,
  onReloadMenu,
  onToast,
}: AdminMenuSectionProps): React.ReactElement {
  const [internalTab, setInternalTab] = useState<AdminMenuSubTabKey>(activeTab || 'dishes');
  const subTab = activeTab ?? internalTab;
  const setSubTab = useCallback(
    (next: AdminMenuSubTabKey) => {
      setInternalTab(next);
      onTabChange?.(next);
    },
    [onTabChange],
  );

  useEffect(() => {
    if (activeTab) setInternalTab(activeTab);
  }, [activeTab]);

  // Visual Photo-First Menu filters & view mode
  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [dietFilter, setDietFilter] = useState<'all' | 'veg' | 'non-veg' | 'egg'>('all');
  const [viewMode, setViewMode] = useState<'table' | 'grid'>('table');
  const [inlinePrices, setInlinePrices] = useState<Record<number, string>>({});
  const [busyRowIds, setBusyRowIds] = useState<Record<number, boolean>>({});
  const [photoTargetDish, setPhotoTargetDish] = useState<AdminMenuItem | null>(null);

  const [categories, setCategories] = useState<MenuCategoryRecord[]>([]);
  const [catSlug, setCatSlug] = useState('');
  const [catLabel, setCatLabel] = useState('');
  const [catEmoji, setCatEmoji] = useState('🍛');
  const [catOrder, setCatOrder] = useState('50');
  const [catSearch, setCatSearch] = useState('');
  const [expandedCatSlugs, setExpandedCatSlugs] = useState<Record<string, boolean>>({});

  // Dish Form (MUST use type="text" for image URL so relative paths /media/items/*.jpg & /uploads/* work!)
  const [editingId, setEditingId] = useState<number | null>(null);
  const [dishName, setDishName] = useState('');
  const [dishCategory, setDishCategory] = useState('biryani');
  const [dishDiet, setDishDiet] = useState('veg');
  const [dishPrice, setDishPrice] = useState('');
  const [dishMrp, setDishMrp] = useState('');
  const [dishImage, setDishImage] = useState<string>(MISSING_ITEM_PLACEHOLDER_URL);
  const [dishDesc, setDishDesc] = useState('');
  const [dishAvailable, setDishAvailable] = useState(true);
  const [dishFeatured, setDishFeatured] = useState(false);
  const [dishGst, setDishGst] = useState(true);
  const [savingDish, setSavingDish] = useState(false);
  const [uploadingImg, setUploadingImg] = useState(false);

  // Combos, Coupons, Delivery Zones
  const [combos, setCombos] = useState<AdminComboRecord[]>([]);
  const [coupons, setCoupons] = useState<AdminCouponRecord[]>([]);
  const [zones, setZones] = useState<AdminDeliveryZone[]>([]);

  const [editingComboId, setEditingComboId] = useState<number | null>(null);
  const [comboName, setComboName] = useState('');
  const [comboPrice, setComboPrice] = useState('');
  const [comboOriginalPrice, setComboOriginalPrice] = useState('');
  const [comboImage, setComboImage] = useState('/images/food_biryani.png');
  const [comboDesc, setComboDesc] = useState('');
  const [comboAvailable, setComboAvailable] = useState(true);
  const [savingCombo, setSavingCombo] = useState(false);

  const [couponCode, setCouponCode] = useState('');
  const [couponPct, setCouponPct] = useState('10');
  const [couponMinBill, setCouponMinBill] = useState('300');
  const [couponMaxDisc, setCouponMaxDisc] = useState('150');

  const [zoneName, setZoneName] = useState('');
  const [zoneFee, setZoneFee] = useState('30');
  const [zoneMinOrder, setZoneMinOrder] = useState('200');
  const [zoneTime, setZoneTime] = useState('30-40 mins');

  const loadAuxTables = useCallback(async () => {
    try {
      const [cbRes, cpRes, znRes, catRes] = await Promise.all([
        supabase.from('combos').select('*').order('id', { ascending: true }),
        supabase.from('coupons').select('*').order('code', { ascending: true }),
        supabase.from('delivery_areas').select('*').order('name', { ascending: true }),
        apiGet<MenuCategoryRecord[]>('/api/cms/categories', {
          query: { includeHidden: 'true' },
        }).catch(() => []),
      ]);
      if (Array.isArray(cbRes.data)) setCombos(cbRes.data as AdminComboRecord[]);
      if (Array.isArray(cpRes.data)) setCoupons(cpRes.data as AdminCouponRecord[]);
      if (Array.isArray(znRes.data)) setZones(znRes.data as AdminDeliveryZone[]);
      if (Array.isArray(catRes)) setCategories(catRes);
    } catch {
      // Non-fatal in offline mode
    }
  }, []);

  useEffect(() => {
    void loadAuxTables();
  }, [loadAuxTables]);

  const resolvedCategories = useMemo(
    () => buildResolvedCategoryDirectory(menu, categories),
    [menu, categories],
  );

  const filteredCategoryDirectory = useMemo(() => {
    const q = catSearch.trim().toLowerCase();
    if (!q) return resolvedCategories;
    return resolvedCategories.filter(
      (cat) =>
        cat.label.toLowerCase().includes(q) ||
        cat.slug.toLowerCase().includes(q) ||
        cat.items.some((item) => matchesMenuSearch(item, q, cat.label)),
    );
  }, [resolvedCategories, catSearch]);

  const filteredDishes = useMemo(() => {
    const q = search.trim();
    const targetSlug =
      selectedCategory === 'all' ? 'all' : normalizeCategorySlug(selectedCategory).toLowerCase();
    return menu.filter((m) => {
      const itemCatSlug = normalizeCategorySlug(m.category).toLowerCase();
      if (targetSlug !== 'all' && itemCatSlug !== targetSlug) return false;
      if (dietFilter !== 'all' && String(m.diet || 'veg').toLowerCase() !== dietFilter) return false;
      if (!q) return true;
      return matchesMenuSearch(m, q, getCategoryDisplayLabel(m.category, categories));
    });
  }, [menu, search, selectedCategory, dietFilter, categories]);

  const missingPhotoCount = useMemo(
    () =>
      menu.filter(
        (m) => !m.image || m.image === MISSING_ITEM_PLACEHOLDER_URL || m.image.includes('missing-item'),
      ).length,
    [menu],
  );

  const resetDishForm = () => {
    setEditingId(null);
    setDishName('');
    setDishCategory('biryani');
    setDishDiet('veg');
    setDishPrice('');
    setDishMrp('');
    setDishImage(MISSING_ITEM_PLACEHOLDER_URL);
    setDishDesc('');
    setDishAvailable(true);
    setDishFeatured(false);
    setDishGst(true);
  };

  const handleEditDish = (item: AdminMenuItem) => {
    setEditingId(item.id);
    setDishName(item.name);
    setDishCategory(item.category);
    setDishDiet(item.diet || 'veg');
    setDishPrice(String(item.price));
    setDishMrp(item.mrp ? String(item.mrp) : '');
    setDishImage(item.image || MISSING_ITEM_PLACEHOLDER_URL);
    setDishDesc(item.description || '');
    setDishAvailable(item.available);
    setDishFeatured(Boolean(item.featured));
    setDishGst(item.gst_applicable !== false);
  };

  const patchDishInline = async (
    item: AdminMenuItem,
    patch: Record<string, unknown>,
    successMsg: string,
  ) => {
    setBusyRowIds((prev) => ({ ...prev, [item.id]: true }));
    try {
      await apiPatch('/api/menu', { id: item.id, ...patch });
      onToast(successMsg, 'success');
      await onReloadMenu();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Inline dish update failed.', 'error');
    } finally {
      setBusyRowIds((prev) => ({ ...prev, [item.id]: false }));
    }
  };

  const handleSaveInlinePrice = async (item: AdminMenuItem) => {
    const raw = inlinePrices[item.id];
    if (raw === undefined) return;
    const nextPrice = Number(raw);
    if (!Number.isFinite(nextPrice) || nextPrice < 0) {
      onToast('Enter a valid non-negative price.', 'error');
      return;
    }
    if (nextPrice === Number(item.price)) {
      setInlinePrices((prev) => {
        const copy = { ...prev };
        delete copy[item.id];
        return copy;
      });
      return;
    }
    await patchDishInline(item, { price: nextPrice }, `Updated "${item.name}" price to ₹${nextPrice}`);
    setInlinePrices((prev) => {
      const copy = { ...prev };
      delete copy[item.id];
      return copy;
    });
  };

  const handleSaveDish = async (e: React.FormEvent) => {
    e.preventDefault();
    const priceNum = Number(dishPrice);
    if (!dishName.trim() || !Number.isFinite(priceNum) || priceNum < 0) {
      onToast('Enter a valid dish name and price.', 'error');
      return;
    }
    setSavingDish(true);
    try {
      const payload = {
        ...(editingId ? { id: editingId } : {}),
        name: dishName.trim(),
        category: dishCategory.trim() || 'General',
        diet: dishDiet,
        price: priceNum,
        mrp: dishMrp ? Number(dishMrp) : null,
        image: dishImage.trim() || MISSING_ITEM_PLACEHOLDER_URL,
        description: dishDesc.trim(),
        available: dishAvailable,
        featured: dishFeatured,
        gst_applicable: dishGst,
        sac_code: SAC_RESTAURANT_SERVICE,
      };
      if (editingId) {
        await apiPatch('/api/menu', payload);
        onToast(`Updated "${dishName}"`, 'success');
      } else {
        await apiPost('/api/menu', payload);
        onToast(`Saved "${dishName}"`, 'success');
      }
      resetDishForm();
      await onReloadMenu();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save dish.', 'error');
    } finally {
      setSavingDish(false);
    }
  };

  const handleUploadImage = async (file: File | undefined) => {
    if (!file) return;
    setUploadingImg(true);
    try {
      const compressed = await compressImageForUpload(file, {
        maxWidth: 1200,
        maxHeight: 900,
        maxBytes: 320 * 1024,
      });
      const res = await apiPost<{ url: string }>('/api/upload', {
        image: compressed.dataUrl,
        filename: compressed.filename,
        folder: 'menu',
      });
      if (res?.url) {
        setDishImage(res.url);
        onToast(`Image auto-compressed (${compressed.sizeKB} KB) & attached.`, 'success');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Image upload failed.', 'error');
    } finally {
      setUploadingImg(false);
    }
  };

  const handleSaveCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanSlug = catSlug.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-');
    if (!cleanSlug || !catLabel.trim()) {
      onToast('Enter category slug and display label.', 'error');
      return;
    }
    try {
      await apiPost('/api/cms/categories', {
        slug: cleanSlug,
        label: catLabel.trim(),
        emoji: catEmoji.trim() || '🍛',
        sort_order: Number(catOrder) || 50,
        visible: true,
      });
      setCatSlug('');
      setCatLabel('');
      onToast(`Category "${catLabel}" saved.`, 'success');
      await loadAuxTables();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save category.', 'error');
    }
  };

  const handleDeleteCategory = async (cat: MenuCategoryRecord) => {
    if (!window.confirm(`Delete category "${cat.label}"?`)) return;
    try {
      await apiDelete('/api/cms/categories', { body: { id: cat.id, slug: cat.slug } });
      onToast(`Deleted category "${cat.label}".`, 'info');
      await loadAuxTables();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Delete failed.', 'error');
    }
  };

  const handleToggleCoupon = async (cp: AdminCouponRecord) => {
    try {
      const { error } = await supabase
        .from('coupons')
        .update({ active: !cp.active })
        .eq('code', cp.code);
      if (error) throw error;
      onToast(`Coupon ${cp.code} ${!cp.active ? 'activated' : 'paused'}.`, 'info');
      await loadAuxTables();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Update failed.', 'error');
    }
  };

  const handleDeleteCoupon = async (cp: AdminCouponRecord) => {
    if (!window.confirm(`Delete coupon ${cp.code}?`)) return;
    try {
      const { error } = await supabase.from('coupons').delete().eq('code', cp.code);
      if (error) throw error;
      onToast(`Deleted coupon ${cp.code}.`, 'info');
      await loadAuxTables();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Delete failed.', 'error');
    }
  };

  const handleDeleteZone = async (zn: AdminDeliveryZone) => {
    if (!window.confirm(`Delete delivery zone "${zn.name}"?`)) return;
    try {
      const { error } = await supabase.from('delivery_areas').delete().eq('id', zn.id);
      if (error) throw error;
      onToast(`Deleted zone "${zn.name}".`, 'info');
      await loadAuxTables();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Delete failed.', 'error');
    }
  };

  const handleDeleteDish = async (item: AdminMenuItem) => {
    if (!window.confirm(`Soft-delete "${item.name}"?`)) return;
    try {
      await apiDelete('/api/menu', { body: { id: item.id } });
      onToast(`Deleted "${item.name}"`, 'info');
      await onReloadMenu();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Delete failed.', 'error');
    }
  };

  const resetComboForm = () => {
    setEditingComboId(null);
    setComboName('');
    setComboPrice('');
    setComboOriginalPrice('');
    setComboImage('/images/food_biryani.png');
    setComboDesc('');
    setComboAvailable(true);
  };

  const handleSaveCombo = async (e: React.FormEvent) => {
    e.preventDefault();
    const priceNum = Number(comboPrice);
    if (!comboName.trim() || !Number.isFinite(priceNum) || priceNum < 0) {
      onToast('Enter a valid combo title and price.', 'error');
      return;
    }
    setSavingCombo(true);
    try {
      const payload = {
        name: comboName.trim(),
        price: priceNum,
        original_price: comboOriginalPrice ? Number(comboOriginalPrice) : null,
        image: comboImage.trim() || MISSING_ITEM_PLACEHOLDER_URL,
        description: comboDesc.trim(),
        available: comboAvailable,
      };
      if (editingComboId !== null) {
        const { error } = await supabase
          .from('combos')
          .update(payload)
          .eq('id', editingComboId);
        if (error) throw error;
        onToast(`Updated combo "${comboName.trim()}".`, 'success');
      } else {
        const { error } = await supabase.from('combos').insert([payload]);
        if (error) throw error;
        onToast('Combo created.', 'success');
      }
      resetComboForm();
      await loadAuxTables();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save combo.', 'error');
    } finally {
      setSavingCombo(false);
    }
  };

  const handleToggleComboAvailable = async (combo: AdminComboRecord) => {
    try {
      const { error } = await supabase
        .from('combos')
        .update({ available: !combo.available })
        .eq('id', combo.id);
      if (error) throw error;
      onToast(
        `Combo "${combo.name}" ${!combo.available ? 'activated' : 'paused'}.`,
        'info',
      );
      await loadAuxTables();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to update combo.', 'error');
    }
  };

  const handleDeleteCombo = async (combo: AdminComboRecord) => {
    if (!window.confirm(`Delete combo "${combo.name}"?`)) return;
    try {
      const { error } = await supabase.from('combos').delete().eq('id', combo.id);
      if (error) throw error;
      if (editingComboId === combo.id) resetComboForm();
      onToast(`Deleted combo "${combo.name}".`, 'info');
      await loadAuxTables();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to delete combo.', 'error');
    }
  };

  const handleAddCoupon = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = couponCode.trim().toUpperCase();
    if (!clean) return;
    try {
      const { error } = await supabase.from('coupons').upsert([
        {
          code: clean,
          discount_pct: Number(couponPct) || 10,
          min_bill: Number(couponMinBill) || 0,
          max_discount: couponMaxDisc ? Number(couponMaxDisc) : null,
          active: true,
        },
      ]);
      if (error) throw error;
      setCouponCode('');
      onToast(`Coupon ${clean} saved.`, 'success');
      await loadAuxTables();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save coupon.', 'error');
    }
  };

  const handleAddZone = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!zoneName.trim()) return;
    try {
      const { error } = await supabase.from('delivery_areas').insert([
        {
          name: zoneName.trim(),
          delivery_fee: Number(zoneFee) || 0,
          min_order: Number(zoneMinOrder) || 0,
          estimated_time: zoneTime.trim() || '30-40 mins',
        },
      ]);
      if (error) throw error;
      setZoneName('');
      onToast('Delivery zone added.', 'success');
      await loadAuxTables();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to add delivery zone.', 'error');
    }
  };

  return (
    <div className="space-y-4">
      {/* Sub-tab Strip */}
      <div className="bg-white border border-slate-200/80 rounded-xl p-2.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1">
          {[
            { k: 'dishes', label: `Dishes & Live Photos (${menu.length})`, icon: Utensils },
            { k: 'categories', label: `Categories (${resolvedCategories.length})`, icon: Layers },
            { k: 'combos', label: `Combos (${combos.length})`, icon: Plus },
            { k: 'coupons', label: `Coupons (${coupons.length})`, icon: Tag },
            { k: 'zones', label: `Delivery Zones (${zones.length})`, icon: MapPin },
          ].map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.k}
                type="button"
                onClick={() => setSubTab(t.k as AdminMenuSubTabKey)}
                className={`px-3 py-1.5 rounded-lg text-xs inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                  subTab === t.k
                    ? 'bg-emerald-50/80 text-[#0c831f] font-semibold'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900 font-medium'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>
        {subTab === 'dishes' && (
          <div className="flex items-center gap-2 text-xs">
            {missingPhotoCount > 0 && (
              <span className="text-[11px] font-medium text-amber-700">
                {missingPhotoCount} missing photo
              </span>
            )}
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50/70 p-0.5">
              <button
                type="button"
                onClick={() => setViewMode('table')}
                className={`px-2.5 py-1 rounded-md font-medium inline-flex items-center gap-1 cursor-pointer ${
                  viewMode === 'table' ? 'bg-white text-[#0c831f] font-semibold' : 'text-slate-600'
                }`}
              >
                <List className="w-3.5 h-3.5" /> List
              </button>
              <button
                type="button"
                onClick={() => setViewMode('grid')}
                className={`px-2.5 py-1 rounded-md font-medium inline-flex items-center gap-1 cursor-pointer ${
                  viewMode === 'grid' ? 'bg-white text-[#0c831f] font-semibold' : 'text-slate-600'
                }`}
              >
                <LayoutGrid className="w-3.5 h-3.5" /> Photo Cards
              </button>
            </div>
          </div>
        )}
      </div>

      {subTab === 'dishes' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
          {/* Left: Add / Edit Dish Form */}
          <form
            onSubmit={handleSaveDish}
            className="xl:col-span-4 bg-white border border-slate-200/80 rounded-xl p-5 space-y-3 xl:sticky xl:top-20"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-extrabold text-slate-900">
                {editingId ? `Edit Dish #${editingId}` : 'Add / Upsert Dish'}
              </h3>
              {editingId && (
                <button
                  type="button"
                  onClick={resetDishForm}
                  className="text-xs font-bold text-slate-500 hover:text-slate-900 cursor-pointer"
                >
                  Cancel Edit
                </button>
              )}
            </div>

            <input
              type="text"
              required
              value={dishName}
              onChange={(e) => setDishName(e.target.value)}
              placeholder="Dish Name"
              className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold focus:outline-none focus:border-[#0c831f]"
            />
            <div className="grid grid-cols-2 gap-2">
              <select
                required
                value={dishCategory}
                onChange={(e) => setDishCategory(e.target.value)}
                className="px-3 py-2 rounded-xl border border-slate-300 text-xs bg-white font-semibold focus:outline-none focus:border-[#0c831f]"
              >
                {resolvedCategories.map((cat) => (
                  <option key={cat.slug} value={cat.slug}>
                    {cat.emoji} {cat.label} ({cat.itemCount})
                  </option>
                ))}
                {dishCategory &&
                  !resolvedCategories.some(
                    (c) => c.slug === normalizeCategorySlug(dishCategory).toLowerCase(),
                  ) && (
                    <option value={dishCategory}>
                      {getCategoryDisplayLabel(dishCategory, categories)}
                    </option>
                  )}
              </select>
              <select
                value={dishDiet}
                onChange={(e) => setDishDiet(e.target.value)}
                className="px-3 py-2 rounded-xl border border-slate-300 text-xs bg-white font-bold focus:outline-none focus:border-[#0c831f]"
              >
                <option value="veg">Veg</option>
                <option value="non-veg">Non-Veg</option>
                <option value="egg">Egg</option>
                <option value="vegan">Vegan</option>
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="number"
                required
                min="0"
                step="0.01"
                value={dishPrice}
                onChange={(e) => setDishPrice(e.target.value)}
                placeholder="Selling Price (₹)"
                className="px-3 py-2 rounded-xl border border-slate-300 text-xs font-bold focus:outline-none focus:border-[#0c831f]"
              />
              <input
                type="number"
                min="0"
                step="0.01"
                value={dishMrp}
                onChange={(e) => setDishMrp(e.target.value)}
                placeholder="MRP (Optional ₹)"
                className="px-3 py-2 rounded-xl border border-slate-300 text-xs focus:outline-none focus:border-[#0c831f]"
              />
            </div>

            {/* MUST be type="text" so relative paths like /media/items/*.jpg or /uploads/* save cleanly */}
            <div className="space-y-1.5">
              <label className="block text-[11px] font-bold text-slate-600">
                Dish Photo Path / URL (supports /media/items/*.jpg &amp; /uploads/*)
              </label>
              <div className="flex items-center gap-2.5">
                <img
                  src={dishImage || MISSING_ITEM_PLACEHOLDER_URL}
                  alt={dishName || 'Dish preview'}
                  onError={(e) => {
                    (e.currentTarget as HTMLImageElement).src = MISSING_ITEM_PLACEHOLDER_URL;
                  }}
                  className="w-14 h-14 rounded-xl object-cover border border-slate-200 bg-slate-100 shrink-0"
                />
                <input
                  type="text"
                  name="image"
                  value={dishImage}
                  onChange={(e) => setDishImage(e.target.value)}
                  placeholder="/media/items/biryani.jpg"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-mono focus:outline-none focus:border-[#0c831f]"
                />
              </div>
              <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-emerald-200 bg-[#f0fdf4] text-xs font-bold text-[#0c831f] hover:bg-emerald-100/70 cursor-pointer transition-colors">
                <Upload className="w-3.5 h-3.5" />
                {uploadingImg ? 'Compressing & Uploading…' : 'Upload Dish Photo (≤320 KB)'}
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => void handleUploadImage(e.target.files?.[0])}
                />
              </label>
            </div>

            <textarea
              rows={2}
              value={dishDesc}
              onChange={(e) => setDishDesc(e.target.value)}
              placeholder="Short appetizing description"
              className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs focus:outline-none focus:border-[#0c831f]"
            />

            <div className="flex flex-wrap gap-4 text-xs font-semibold text-slate-700">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={dishAvailable}
                  onChange={(e) => setDishAvailable(e.target.checked)}
                  className="accent-[#0c831f]"
                />
                Available
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={dishFeatured}
                  onChange={(e) => setDishFeatured(e.target.checked)}
                  className="accent-[#0c831f]"
                />
                Featured
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={dishGst}
                  onChange={(e) => setDishGst(e.target.checked)}
                  className="accent-[#0c831f]"
                />
                5% GST
              </label>
            </div>

            <button
              type="submit"
              disabled={savingDish}
              className="w-full py-2.5 rounded-xl bg-[#0c831f] hover:bg-[#096818] text-white text-xs font-extrabold cursor-pointer transition-colors"
            >
              {savingDish ? 'Saving…' : editingId ? 'Update Dish' : 'Save Dish'}
            </button>
          </form>

          {/* Right: Visual Photo-First Menu Catalog */}
          <div className="xl:col-span-8 bg-white border border-slate-200/80 rounded-xl overflow-hidden">
            <div className="p-3.5 border-b border-slate-200 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="relative flex-1 min-w-[200px]">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search dish name or category…"
                    className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-300 text-xs focus:outline-none focus:border-[#0c831f]"
                  />
                </div>
                <div className="flex items-center gap-1.5 text-xs">
                  {(['all', 'veg', 'non-veg', 'egg'] as const).map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => setDietFilter(d)}
                      className={`px-2.5 py-1.5 rounded-lg font-bold capitalize cursor-pointer transition-colors ${
                        dietFilter === d
                          ? 'bg-[#0c831f] text-white'
                          : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                      }`}
                    >
                      {d}
                    </button>
                  ))}
                  <span className="text-xs font-bold text-slate-500 ml-1">
                    {filteredDishes.length} dish(es)
                  </span>
                </div>
              </div>

              {/* Category Filter Pills (Website & Table QR parity) */}
              <div className="flex flex-wrap items-center gap-1.5 pb-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setSelectedCategory('all')}
                  className={`px-2.5 py-1 rounded-full font-bold shrink-0 cursor-pointer transition-colors ${
                    selectedCategory === 'all'
                      ? 'bg-[#f0fdf4] border border-emerald-200 text-[#0c831f]'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  All Categories ({menu.length})
                </button>
                {resolvedCategories.map((cat) => (
                  <button
                    key={cat.slug}
                    type="button"
                    onClick={() => setSelectedCategory(cat.slug)}
                    className={`px-2.5 py-1 rounded-full font-bold shrink-0 cursor-pointer transition-colors inline-flex items-center gap-1 ${
                      selectedCategory === cat.slug
                        ? 'bg-[#f0fdf4] border border-emerald-200 text-[#0c831f]'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    <span>{cat.emoji}</span>
                    <span>{cat.label}</span>
                    <span className="text-[10px] opacity-75">({cat.itemCount})</span>
                  </button>
                ))}
              </div>
            </div>

            {viewMode === 'table' ? (
              <div className="overflow-x-auto max-h-[640px]">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase sticky top-0 z-10">
                    <tr>
                      <th className="px-4 py-2.5 font-bold">Dish &amp; Live Photo</th>
                      <th className="px-3 py-2.5 font-bold">Diet / GST</th>
                      <th className="px-3 py-2.5 font-bold">Inline Price (₹)</th>
                      <th className="px-3 py-2.5 font-bold">Stock</th>
                      <th className="px-4 py-2.5 font-bold text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredDishes.map((item) => {
                      const isVeg = String(item.diet || 'veg').toLowerCase() === 'veg';
                      const isEgg = String(item.diet || '').toLowerCase() === 'egg';
                      const draftPrice = inlinePrices[item.id];
                      const priceChanged =
                        draftPrice !== undefined && Number(draftPrice) !== Number(item.price);
                      const busy = Boolean(busyRowIds[item.id]);

                      return (
                        <tr key={item.id} className="hover:bg-slate-50/70">
                          <td className="px-4 py-2.5">
                            <div className="flex items-center gap-3">
                              <div className="relative group shrink-0">
                                <img
                                  src={item.image || MISSING_ITEM_PLACEHOLDER_URL}
                                  alt={item.name}
                                  loading="lazy"
                                  onError={(e) => {
                                    (e.currentTarget as HTMLImageElement).src =
                                      MISSING_ITEM_PLACEHOLDER_URL;
                                  }}
                                  className="w-14 h-14 rounded-xl object-cover border border-slate-200 bg-slate-100"
                                />
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => setPhotoTargetDish(item)}
                                  title="1-click Change Photo"
                                  className="absolute inset-0 rounded-xl bg-slate-900/55 text-white opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity cursor-pointer"
                                >
                                  <Camera className="w-4 h-4" />
                                </button>
                              </div>
                              <div className="min-w-0">
                                <div className="font-extrabold text-slate-900 leading-snug">
                                  {item.name}
                                </div>
                                <div className="text-[11px] text-slate-500">
                                  {getCategoryDisplayLabel(item.category, categories)}
                                </div>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => setPhotoTargetDish(item)}
                                  className="mt-1 px-2 py-0.5 rounded-md border border-emerald-200 bg-[#f0fdf4] text-[#0c831f] hover:bg-emerald-100/80 text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <Camera className="w-3 h-3" />
                                  Change Photo
                                </button>
                              </div>
                            </div>
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="flex flex-col items-start gap-1">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  void patchDishInline(
                                    item,
                                    { diet: nextDietValue(item.diet) },
                                    `${item.name} diet changed to ${nextDietValue(item.diet).toUpperCase()}`,
                                  )
                                }
                                title="Click to toggle Veg / Non-Veg / Egg"
                                className={`px-2 py-0.5 rounded-md border text-[10px] font-extrabold uppercase cursor-pointer ${
                                  isVeg
                                    ? 'bg-[#f0fdf4] border-emerald-200 text-[#0c831f]'
                                    : isEgg
                                      ? 'bg-amber-50 border-amber-200 text-amber-800'
                                      : 'bg-red-50 border-red-200 text-red-700'
                                }`}
                              >
                                {item.diet || 'veg'}
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  void patchDishInline(
                                    item,
                                    { gst_applicable: item.gst_applicable === false },
                                    `${item.name} GST ${item.gst_applicable === false ? 'enabled (5%)' : 'exempted (0%)'}`,
                                  )
                                }
                                className={`px-2 py-0.5 rounded-md border text-[10px] font-bold cursor-pointer ${
                                  item.gst_applicable !== false
                                    ? 'bg-slate-100 border-slate-200 text-slate-700'
                                    : 'bg-slate-50 border-dashed border-slate-300 text-slate-400'
                                }`}
                              >
                                {item.gst_applicable !== false ? '5% GST' : '0% GST'}
                              </button>
                            </div>
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="flex items-center gap-1">
                              <input
                                type="number"
                                min="0"
                                step="1"
                                aria-label={`Price for ${item.name}`}
                                value={draftPrice ?? String(item.price)}
                                onChange={(e) =>
                                  setInlinePrices((prev) => ({ ...prev, [item.id]: e.target.value }))
                                }
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    void handleSaveInlinePrice(item);
                                  }
                                }}
                                onBlur={() => {
                                  if (priceChanged) void handleSaveInlinePrice(item);
                                }}
                                className="w-20 px-2 py-1 rounded-lg border border-slate-300 font-black tabular-nums text-slate-900 focus:outline-none focus:border-[#0c831f]"
                              />
                              {priceChanged && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void handleSaveInlinePrice(item)}
                                  className="p-1 rounded-lg bg-[#0c831f] text-white cursor-pointer"
                                  title="Save inline price"
                                >
                                  <Check className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </td>
                          <td className="px-3 py-2.5">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                void patchDishInline(
                                  item,
                                  { available: !item.available },
                                  `${item.name} marked ${!item.available ? 'In Stock' : 'Out of Stock'}`,
                                )
                              }
                              className={`px-2.5 py-1 rounded-full text-[10px] font-extrabold cursor-pointer ${
                                item.available
                                  ? 'bg-[#f0fdf4] text-[#0c831f] border border-emerald-200'
                                  : 'bg-red-50 text-red-700 border border-red-200'
                              }`}
                            >
                              {item.available ? 'Available' : 'Out of Stock'}
                            </button>
                          </td>
                          <td className="px-4 py-2.5 text-right space-x-1.5 whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => handleEditDish(item)}
                              className="px-2.5 py-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-bold inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Edit3 className="w-3 h-3" />
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteDish(item)}
                              aria-label={`Delete ${item.name}`}
                              className="p-1.5 rounded-lg border border-red-200 text-red-600 hover:bg-red-50 cursor-pointer align-middle"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                    {filteredDishes.length === 0 && (
                      <tr>
                        <td colSpan={5} className="px-4 py-10 text-center text-slate-500">
                          No dishes match your search or category filter.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 max-h-[640px] overflow-y-auto">
                {filteredDishes.map((item) => {
                  const isVeg = String(item.diet || 'veg').toLowerCase() === 'veg';
                  const busy = Boolean(busyRowIds[item.id]);
                  return (
                    <div
                      key={item.id}
                      className="rounded-2xl border border-slate-200 bg-white overflow-hidden flex flex-col justify-between"
                    >
                      <div className="relative aspect-[16/10] bg-slate-100 overflow-hidden">
                        <img
                          src={item.image || MISSING_ITEM_PLACEHOLDER_URL}
                          alt={item.name}
                          loading="lazy"
                          onError={(e) => {
                            (e.currentTarget as HTMLImageElement).src = MISSING_ITEM_PLACEHOLDER_URL;
                          }}
                          className="w-full h-full object-cover"
                        />
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setPhotoTargetDish(item)}
                          className="absolute bottom-2 right-2 px-2.5 py-1 rounded-lg bg-white/95 border border-slate-200 text-[#0c831f] text-[10px] font-extrabold inline-flex items-center gap-1 shadow-xs hover:bg-[#f0fdf4] cursor-pointer"
                        >
                          <Camera className="w-3 h-3" /> Change Photo
                        </button>
                        <span
                          className={`absolute top-2 left-2 px-2 py-0.5 rounded-md text-[10px] font-extrabold uppercase ${
                            isVeg ? 'bg-[#0c831f] text-white' : 'bg-red-600 text-white'
                          }`}
                        >
                          {item.diet || 'veg'}
                        </span>
                      </div>
                      <div className="p-3 space-y-2 text-xs">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="font-extrabold text-slate-900 line-clamp-1">{item.name}</p>
                            <p className="text-[11px] text-slate-500">
                              {getCategoryDisplayLabel(item.category, categories)}
                            </p>
                          </div>
                          <span className="font-black text-sm text-[#0c831f] tabular-nums shrink-0">
                            ₹{Number(item.price).toFixed(0)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-1.5 pt-1 border-t border-slate-100">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void patchDishInline(
                                item,
                                { available: !item.available },
                                `${item.name} marked ${!item.available ? 'Available' : 'Out of Stock'}`,
                              )
                            }
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold cursor-pointer ${
                              item.available
                                ? 'bg-[#f0fdf4] text-[#0c831f] border border-emerald-200'
                                : 'bg-red-50 text-red-700 border border-red-200'
                            }`}
                          >
                            {item.available ? 'Available' : 'OOS'}
                          </button>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleEditDish(item)}
                              className="px-2 py-1 rounded-lg border border-slate-300 text-slate-700 font-bold text-[11px] cursor-pointer"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteDish(item)}
                              className="p-1 rounded-lg border border-red-200 text-red-600 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {subTab === 'combos' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <form
            onSubmit={handleSaveCombo}
            className="lg:col-span-4 bg-white border border-slate-200/80 rounded-xl p-5 space-y-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-extrabold text-slate-900">
                {editingComboId !== null ? `Edit Combo #${editingComboId}` : 'Create Combo Deal'}
              </h3>
              {editingComboId !== null && (
                <button
                  type="button"
                  onClick={resetComboForm}
                  className="text-xs font-bold text-slate-500 hover:text-slate-900 cursor-pointer"
                >
                  Cancel Edit
                </button>
              )}
            </div>
            <input
              type="text"
              required
              value={comboName}
              onChange={(e) => setComboName(e.target.value)}
              placeholder="Combo Title"
              className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold focus:outline-none focus:border-[#0c831f]"
            />
            <div className="grid grid-cols-2 gap-2">
              <input
                type="number"
                required
                min="0"
                step="0.01"
                value={comboPrice}
                onChange={(e) => setComboPrice(e.target.value)}
                placeholder="Combo Price (₹)"
                className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-bold"
              />
              <input
                type="number"
                min="0"
                step="0.01"
                value={comboOriginalPrice}
                onChange={(e) => setComboOriginalPrice(e.target.value)}
                placeholder="Original MRP (₹)"
                className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs"
              />
            </div>
            <AdminImageField
              label="Combo Cover Photo"
              value={comboImage}
              folder="menu"
              placeholder="/images/food_biryani.png"
              onChange={setComboImage}
              onToast={onToast}
            />
            <textarea
              rows={2}
              value={comboDesc}
              onChange={(e) => setComboDesc(e.target.value)}
              placeholder="Included items summary"
              className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs"
            />
            <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={comboAvailable}
                onChange={(e) => setComboAvailable(e.target.checked)}
                className="accent-[#0c831f]"
              />
              Combo Available / Active
            </label>
            <button
              type="submit"
              disabled={savingCombo}
              className="w-full py-2.5 rounded-xl bg-[#0c831f] hover:bg-[#096818] disabled:opacity-50 text-white text-xs font-extrabold cursor-pointer transition-colors"
            >
              {savingCombo
                ? 'Saving…'
                : editingComboId !== null
                  ? 'Update Combo'
                  : 'Add Combo'}
            </button>
          </form>
          <div className="lg:col-span-8 bg-white border border-slate-200/80 rounded-xl p-5 space-y-3 space-y-2">
            <h3 className="text-sm font-extrabold text-slate-900">
              Combos Catalog ({combos.length})
            </h3>
            {combos.map((c) => (
              <div
                key={c.id}
                className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-xl border border-slate-200 hover:bg-slate-50/70"
              >
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <img
                    src={c.image || MISSING_ITEM_PLACEHOLDER_URL}
                    alt={c.name}
                    onError={(e) => {
                      (e.currentTarget as HTMLImageElement).src = MISSING_ITEM_PLACEHOLDER_URL;
                    }}
                    className="w-12 h-12 rounded-xl object-cover border border-slate-200 bg-slate-100 shrink-0"
                  />
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-slate-900 truncate">{c.name}</p>
                    <p className="text-[11px] text-slate-500 line-clamp-1">
                      {c.description || c.items_summary || 'Combo deal'}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <div className="text-right mr-1">
                    <span className="text-sm font-black tabular-nums text-slate-900">₹{c.price}</span>
                    {c.original_price != null && c.original_price > c.price && (
                      <span className="ml-1.5 text-[11px] text-slate-400 line-through tabular-nums">
                        ₹{c.original_price}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleToggleComboAvailable(c)}
                    className={`px-2.5 py-1 rounded-full text-[10px] font-bold cursor-pointer ${
                      c.available
                        ? 'bg-[#f0fdf4] text-[#0c831f] border border-emerald-200'
                        : 'bg-red-50 text-red-700 border border-red-200'
                    }`}
                  >
                    {c.available ? 'Active' : 'Paused'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingComboId(c.id);
                      setComboName(c.name);
                      setComboPrice(String(c.price));
                      setComboOriginalPrice(c.original_price ? String(c.original_price) : '');
                      setComboImage(c.image || MISSING_ITEM_PLACEHOLDER_URL);
                      setComboDesc(c.description || '');
                      setComboAvailable(c.available !== false);
                    }}
                    className="px-2.5 py-1 rounded-lg border border-slate-300 text-slate-700 text-[11px] font-bold hover:bg-slate-50 cursor-pointer"
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeleteCombo(c)}
                    aria-label={`Delete combo ${c.name}`}
                    className="p-1.5 rounded-lg border border-red-200 text-red-600 hover:bg-red-50 cursor-pointer"
                    title="Delete combo"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
            {combos.length === 0 && <p className="text-xs text-slate-500">No combos found.</p>}
          </div>
        </div>
      )}

      {subTab === 'coupons' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <form
            onSubmit={handleAddCoupon}
            className="lg:col-span-4 bg-white border border-slate-200/80 rounded-xl p-5 space-y-3"
          >
            <h3 className="text-sm font-extrabold text-slate-900">Create / Update Coupon</h3>
            <input
              type="text"
              required
              value={couponCode}
              onChange={(e) => setCouponCode(e.target.value.toUpperCase())}
              placeholder="PROMO CODE (e.g. LIMRA10)"
              className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-bold uppercase focus:outline-none focus:border-[#0c831f]"
            />
            <div className="grid grid-cols-3 gap-2">
              <input
                type="number"
                min="1"
                max="100"
                value={couponPct}
                onChange={(e) => setCouponPct(e.target.value)}
                placeholder="Disc %"
                className="px-3 py-2 rounded-xl border border-slate-300 text-xs"
              />
              <input
                type="number"
                min="0"
                value={couponMinBill}
                onChange={(e) => setCouponMinBill(e.target.value)}
                placeholder="Min Bill ₹"
                className="px-3 py-2 rounded-xl border border-slate-300 text-xs"
              />
              <input
                type="number"
                min="0"
                value={couponMaxDisc}
                onChange={(e) => setCouponMaxDisc(e.target.value)}
                placeholder="Max ₹"
                className="px-3 py-2 rounded-xl border border-slate-300 text-xs"
              />
            </div>
            <button
              type="submit"
              className="w-full py-2.5 rounded-xl bg-[#0c831f] hover:bg-[#096818] text-white text-xs font-extrabold cursor-pointer transition-colors"
            >
              Save Coupon
            </button>
          </form>
          <div className="lg:col-span-8 bg-white border border-slate-200/80 rounded-xl p-5 space-y-3 space-y-2">
            <h3 className="text-sm font-extrabold text-slate-900">Promo Coupons</h3>
            {coupons.map((cp) => (
              <div
                key={cp.id || cp.code}
                className="flex items-center justify-between p-3 rounded-xl border border-slate-200 text-xs"
              >
                <div>
                  <span className="font-black text-slate-900">{cp.code}</span>
                  <span className="ml-2 text-slate-500">
                    {cp.discount_pct}% off · Min ₹{cp.min_bill}
                    {cp.max_discount ? ` · Cap ₹${cp.max_discount}` : ''}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleToggleCoupon(cp)}
                    className={`px-2.5 py-1 rounded-full text-[10px] font-bold cursor-pointer ${
                      cp.active ? 'bg-[#f0fdf4] text-[#0c831f] border border-emerald-200' : 'bg-slate-100 text-slate-500'
                    }`}
                  >
                    {cp.active ? 'Active' : 'Paused'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeleteCoupon(cp)}
                    className="p-1 rounded-lg border border-red-200 text-red-600 hover:bg-red-50 cursor-pointer"
                    title="Delete coupon"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
            {coupons.length === 0 && <p className="text-xs text-slate-500">No coupons yet.</p>}
          </div>
        </div>
      )}

      {subTab === 'categories' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <form
            onSubmit={handleSaveCategory}
            className="lg:col-span-4 bg-white border border-slate-200 rounded-2xl p-4 space-y-3 text-xs shadow-2xs"
          >
            <h3 className="text-sm font-extrabold text-slate-900">Add / Rename Menu Category</h3>
            <input
              type="text"
              required
              value={catSlug}
              onChange={(e) => setCatSlug(e.target.value)}
              placeholder="Slug (e.g. biryani, chinese, specials)"
              className="w-full px-3 py-2 rounded-xl border border-slate-300 font-mono focus:outline-none focus:border-[#0c831f]"
            />
            <input
              type="text"
              required
              value={catLabel}
              onChange={(e) => setCatLabel(e.target.value)}
              placeholder="Display Label (e.g. Royal Dum Biryani)"
              className="w-full px-3 py-2 rounded-xl border border-slate-300 font-bold focus:outline-none focus:border-[#0c831f]"
            />
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                value={catEmoji}
                onChange={(e) => setCatEmoji(e.target.value)}
                placeholder="Badge / Emoji"
                className="px-3 py-2 rounded-xl border border-slate-300"
              />
              <input
                type="number"
                min="0"
                value={catOrder}
                onChange={(e) => setCatOrder(e.target.value)}
                placeholder="Sort Order"
                className="px-3 py-2 rounded-xl border border-slate-300 font-bold"
              />
            </div>
            <button
              type="submit"
              className="w-full py-2.5 rounded-xl bg-[#0c831f] hover:bg-[#096818] text-white font-extrabold cursor-pointer transition-colors"
            >
              Save Category
            </button>
          </form>
          <div className="lg:col-span-8 bg-white border border-slate-200/80 rounded-xl p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-extrabold text-slate-900">
                  All Menu Categories ({resolvedCategories.length}) · {menu.length} Dishes
                </h3>
                <p className="text-xs text-slate-500">
                  Every Website &amp; Table QR category with all dishes inside. Click any category to inspect or edit items.
                </p>
              </div>
              <div className="flex items-center gap-1.5 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    const allOpen =
                      resolvedCategories.length > 0 &&
                      resolvedCategories.every((c) => expandedCatSlugs[c.slug]);
                    if (allOpen) {
                      setExpandedCatSlugs({});
                    } else {
                      const next: Record<string, boolean> = {};
                      for (const c of resolvedCategories) next[c.slug] = true;
                      setExpandedCatSlugs(next);
                    }
                  }}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 font-semibold cursor-pointer"
                >
                  {resolvedCategories.length > 0 &&
                  resolvedCategories.every((c) => expandedCatSlugs[c.slug])
                    ? 'Collapse All'
                    : 'Expand All'}
                </button>
              </div>
            </div>

            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={catSearch}
                onChange={(e) => setCatSearch(e.target.value)}
                placeholder="Search category or dish name…"
                className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 text-xs focus:outline-none focus:border-[#0c831f]"
              />
            </div>

            <div className="space-y-2.5 max-h-[680px] overflow-y-auto pr-0.5">
              {filteredCategoryDirectory.map((cat) => {
                const isExpanded = Boolean(expandedCatSlugs[cat.slug]) || Boolean(catSearch.trim());
                return (
                  <div
                    key={cat.slug}
                    className="rounded-xl border border-slate-200 overflow-hidden bg-white"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 p-3 bg-slate-50/70">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedCatSlugs((prev) => ({
                            ...prev,
                            [cat.slug]: !prev[cat.slug],
                          }))
                        }
                        className="flex items-center gap-2 text-left cursor-pointer min-w-0 flex-1"
                      >
                        {isExpanded ? (
                          <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />
                        ) : (
                          <ChevronRight className="w-4 h-4 text-slate-500 shrink-0" />
                        )}
                        <span className="text-base shrink-0">{cat.emoji}</span>
                        <span className="font-extrabold text-slate-900 text-xs truncate">
                          {cat.label}
                        </span>
                        <span className="px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-[#0c831f] text-[10px] font-bold shrink-0">
                          {cat.itemCount} {cat.itemCount === 1 ? 'item' : 'items'}
                        </span>
                        <span className="font-mono text-[10px] text-slate-400 hidden sm:inline">
                          ({cat.slug})
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-semibold shrink-0 ${
                            cat.isCustom
                              ? 'bg-indigo-50 text-indigo-700 border border-indigo-200'
                              : 'bg-slate-100 text-slate-500'
                          }`}
                        >
                          {cat.isCustom ? 'Custom' : 'Built-in'}
                        </span>
                      </button>

                      <div className="flex items-center gap-1.5 shrink-0 text-[11px]">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedCategory(cat.slug);
                            setSubTab('dishes');
                          }}
                          className="px-2.5 py-1 rounded-lg bg-[#f0fdf4] border border-emerald-200 text-[#0c831f] hover:bg-emerald-100/80 font-bold cursor-pointer"
                        >
                          View Dishes
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setCatSlug(cat.slug);
                            setCatLabel(cat.label);
                            setCatEmoji(cat.emoji);
                            setCatOrder(String(cat.sort_order));
                          }}
                          title="Edit label / emoji / order"
                          className="p-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        {cat.isCustom && cat.customRecord && (
                          <button
                            type="button"
                            onClick={() =>
                              void handleDeleteCategory(cat.customRecord as MenuCategoryRecord)
                            }
                            title="Delete custom category override"
                            className="p-1.5 rounded-lg border border-red-200 bg-white text-red-600 hover:bg-red-50 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    {isExpanded && (
                      <div className="p-3 border-t border-slate-100 bg-white">
                        {cat.items.length === 0 ? (
                          <p className="text-xs text-slate-400 italic py-1">
                            No dishes assigned to this category yet.
                          </p>
                        ) : (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            {cat.items.map((item) => {
                              const isVeg = String(item.diet || 'veg').toLowerCase() === 'veg';
                              const isEgg = String(item.diet || '').toLowerCase() === 'egg';
                              return (
                                <div
                                  key={item.id}
                                  className="flex items-center justify-between gap-2 p-2 rounded-lg border border-slate-100 hover:border-emerald-200 bg-slate-50/40 text-xs"
                                >
                                  <div className="flex items-center gap-2.5 min-w-0">
                                    <img
                                      src={item.image || MISSING_ITEM_PLACEHOLDER_URL}
                                      alt={item.name}
                                      loading="lazy"
                                      onError={(e) => {
                                        (e.currentTarget as HTMLImageElement).src =
                                          MISSING_ITEM_PLACEHOLDER_URL;
                                      }}
                                      className="w-9 h-9 rounded-lg object-cover border border-slate-200 shrink-0 bg-slate-100"
                                    />
                                    <div className="min-w-0">
                                      <p className="font-bold text-slate-900 truncate">
                                        {item.name}
                                      </p>
                                      <div className="flex items-center gap-1.5 text-[10px]">
                                        <span
                                          className={`font-extrabold uppercase ${
                                            isVeg
                                              ? 'text-[#0c831f]'
                                              : isEgg
                                                ? 'text-amber-700'
                                                : 'text-red-600'
                                          }`}
                                        >
                                          {item.diet || 'veg'}
                                        </span>
                                        <span className="text-slate-300">·</span>
                                        <span className="font-extrabold text-slate-900 tabular-nums">
                                          ₹{Number(item.price).toFixed(0)}
                                        </span>
                                        {!item.available && (
                                          <span className="px-1.5 py-0.2 rounded bg-red-50 text-red-700 font-bold">
                                            OOS
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      handleEditDish(item);
                                      setSelectedCategory(cat.slug);
                                      setSubTab('dishes');
                                    }}
                                    className="px-2 py-1 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[10px] font-bold shrink-0 cursor-pointer"
                                  >
                                    Edit
                                  </button>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              {filteredCategoryDirectory.length === 0 && (
                <p className="text-xs text-slate-400 py-4 text-center">
                  No categories match &ldquo;{catSearch}&rdquo;.
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {subTab === 'zones' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <form
            onSubmit={handleAddZone}
            className="lg:col-span-4 bg-white border border-slate-200/80 rounded-xl p-5 space-y-3"
          >
            <h3 className="text-sm font-extrabold text-slate-900">Add Delivery Area</h3>
            <input
              type="text"
              required
              value={zoneName}
              onChange={(e) => setZoneName(e.target.value)}
              placeholder="Area / Locality Name"
              className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs focus:outline-none focus:border-[#0c831f]"
            />
            <div className="grid grid-cols-3 gap-2">
              <input
                type="number"
                min="0"
                value={zoneFee}
                onChange={(e) => setZoneFee(e.target.value)}
                placeholder="Fee ₹"
                className="px-3 py-2 rounded-xl border border-slate-300 text-xs"
              />
              <input
                type="number"
                min="0"
                value={zoneMinOrder}
                onChange={(e) => setZoneMinOrder(e.target.value)}
                placeholder="Min ₹"
                className="px-3 py-2 rounded-xl border border-slate-300 text-xs"
              />
              <input
                type="text"
                value={zoneTime}
                onChange={(e) => setZoneTime(e.target.value)}
                placeholder="ETA"
                className="px-3 py-2 rounded-xl border border-slate-300 text-xs"
              />
            </div>
            <button
              type="submit"
              className="w-full py-2.5 rounded-xl bg-[#0c831f] hover:bg-[#096818] text-white text-xs font-extrabold cursor-pointer transition-colors"
            >
              Add Delivery Zone
            </button>
          </form>
          <div className="lg:col-span-8 bg-white border border-slate-200/80 rounded-xl p-5 space-y-3 space-y-2">
            <h3 className="text-sm font-extrabold text-slate-900">Delivery Zones</h3>
            {zones.map((z) => (
              <div
                key={z.id}
                className="flex items-center justify-between p-3 rounded-xl border border-slate-200 text-xs"
              >
                <span className="font-bold text-slate-900">{z.name}</span>
                <div className="flex items-center gap-2">
                  <span className="text-slate-600">
                    Fee ₹{z.delivery_fee} · Min ₹{z.min_order} · {z.estimated_time || '30 mins'}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleDeleteZone(z)}
                    className="p-1 rounded-lg border border-red-200 text-red-600 hover:bg-red-50 cursor-pointer"
                    title="Delete zone"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
            {zones.length === 0 && (
              <p className="text-xs text-slate-500">No custom delivery zones configured.</p>
            )}
          </div>
        </div>
      )}

      {/* 1-Click Dish Photo Picker Modal */}
      <AdminMediaPickerModal
        open={Boolean(photoTargetDish)}
        folder="menu"
        onClose={() => setPhotoTargetDish(null)}
        onSelect={(url) => {
          if (!photoTargetDish) return;
          const target = photoTargetDish;
          setPhotoTargetDish(null);
          void patchDishInline(target, { image: url }, `Updated photo for "${target.name}"`);
        }}
        onToast={onToast}
      />
    </div>
  );
}
