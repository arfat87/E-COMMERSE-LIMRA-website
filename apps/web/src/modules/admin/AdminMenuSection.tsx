import React, { useCallback, useEffect, useState } from 'react';
import { SAC_RESTAURANT_SERVICE } from '@limra/shared';
import { MapPin, Plus, Tag, Trash2, Upload, Utensils } from 'lucide-react';
import { apiDelete, apiGet, apiPatch, apiPost } from '../../core/api-client.js';
import { supabase } from '../../core/supabase.js';
import type {
  AdminComboRecord,
  AdminCouponRecord,
  AdminDeliveryZone,
  AdminMenuItem,
} from './types.js';

export interface AdminMenuSectionProps {
  menu: AdminMenuItem[];
  onReloadMenu: () => Promise<void>;
  onToast: (message: string, kind?: 'success' | 'error' | 'info') => void;
}

export function AdminMenuSection({
  menu,
  onReloadMenu,
  onToast,
}: AdminMenuSectionProps): React.ReactElement {
  const [subTab, setSubTab] = useState<'dishes' | 'combos' | 'coupons' | 'zones'>('dishes');
  const [search, setSearch] = useState('');

  // Dish Form (MUST use type="text" for image URL so relative paths /media/items/*.jpg & /uploads/* work!)
  const [editingId, setEditingId] = useState<number | null>(null);
  const [dishName, setDishName] = useState('');
  const [dishCategory, setDishCategory] = useState('biryani');
  const [dishDiet, setDishDiet] = useState('veg');
  const [dishPrice, setDishPrice] = useState('');
  const [dishMrp, setDishMrp] = useState('');
  const [dishImage, setDishImage] = useState('/images/placeholder_food.jpg');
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

  const [comboName, setComboName] = useState('');
  const [comboPrice, setComboPrice] = useState('');
  const [comboImage, setComboImage] = useState('/images/food_biryani.png');
  const [comboDesc, setComboDesc] = useState('');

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
      const [cbRes, cpRes, znRes] = await Promise.all([
        supabase.from('combos').select('*').order('id', { ascending: true }),
        supabase.from('coupons').select('*').order('code', { ascending: true }),
        supabase.from('delivery_areas').select('*').order('name', { ascending: true }),
      ]);
      if (Array.isArray(cbRes.data)) setCombos(cbRes.data as AdminComboRecord[]);
      if (Array.isArray(cpRes.data)) setCoupons(cpRes.data as AdminCouponRecord[]);
      if (Array.isArray(znRes.data)) setZones(znRes.data as AdminDeliveryZone[]);
    } catch {
      // Non-fatal in offline mode
    }
  }, []);

  useEffect(() => {
    void loadAuxTables();
  }, [loadAuxTables]);

  const resetDishForm = () => {
    setEditingId(null);
    setDishName('');
    setDishCategory('biryani');
    setDishDiet('veg');
    setDishPrice('');
    setDishMrp('');
    setDishImage('/images/placeholder_food.jpg');
    setDishDesc('');
    setDishAvailable(true);
    setDishFeatured(false);
    setDishGst(true);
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
        image: dishImage.trim() || '/images/placeholder_food.jpg',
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
    if (file.size > 256 * 1024) {
      onToast('Image must be 256 KB or smaller.', 'error');
      return;
    }
    setUploadingImg(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read file'));
        reader.readAsDataURL(file);
      });
      const res = await apiPost<{ url: string }>('/api/upload', {
        image: dataUrl,
        filename: file.name,
      });
      if (res?.url) {
        setDishImage(res.url);
        onToast('Image uploaded and attached.', 'success');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Image upload failed.', 'error');
    } finally {
      setUploadingImg(false);
    }
  };

  const handleToggleAvailable = async (item: AdminMenuItem) => {
    try {
      await apiPatch('/api/menu', { id: item.id, available: !item.available });
      onToast(`${item.name} marked ${!item.available ? 'Available' : 'Out of Stock'}`, 'info');
      await onReloadMenu();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to update availability.', 'error');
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

  const handleAddCombo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!comboName.trim() || !comboPrice) return;
    try {
      const { error } = await supabase.from('combos').insert([
        {
          name: comboName.trim(),
          price: Number(comboPrice),
          image: comboImage.trim() || '/images/food_biryani.png',
          description: comboDesc.trim(),
          available: true,
        },
      ]);
      if (error) throw error;
      setComboName('');
      setComboPrice('');
      setComboDesc('');
      onToast('Combo created.', 'success');
      await loadAuxTables();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save combo.', 'error');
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

  const filteredDishes = menu.filter((m) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return m.name.toLowerCase().includes(q) || m.category.toLowerCase().includes(q);
  });

  return (
    <div className="space-y-4">
      <div className="bg-white border border-[#E7E0D6] rounded-2xl p-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          {[
            { k: 'dishes', label: `Dishes (${menu.length})`, icon: Utensils },
            { k: 'combos', label: `Combos (${combos.length})`, icon: Plus },
            { k: 'coupons', label: `Coupons (${coupons.length})`, icon: Tag },
            { k: 'zones', label: `Delivery Zones (${zones.length})`, icon: MapPin },
          ].map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.k}
                type="button"
                onClick={() => setSubTab(t.k as typeof subTab)}
                className={`px-3.5 py-2 rounded-xl text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer ${
                  subTab === t.k
                    ? 'bg-[#C8860A] text-white'
                    : 'bg-[#FAF8F5] text-stone-700 hover:bg-[#EFEAE2]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>
      </div>

      {subTab === 'dishes' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          <form
            onSubmit={handleSaveDish}
            className="lg:col-span-4 bg-white border border-[#E7E0D6] rounded-2xl p-4 space-y-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-extrabold text-stone-900">
                {editingId ? `Edit Dish #${editingId}` : 'Add / Upsert Dish'}
              </h3>
              {editingId && (
                <button
                  type="button"
                  onClick={resetDishForm}
                  className="text-xs font-bold text-stone-500 hover:text-stone-900 cursor-pointer"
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
              className="w-full px-3 py-2 rounded-xl border border-stone-300 text-xs font-semibold"
            />
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                required
                value={dishCategory}
                onChange={(e) => setDishCategory(e.target.value)}
                placeholder="Category (e.g. biryani)"
                className="px-3 py-2 rounded-xl border border-stone-300 text-xs"
              />
              <select
                value={dishDiet}
                onChange={(e) => setDishDiet(e.target.value)}
                className="px-3 py-2 rounded-xl border border-stone-300 text-xs bg-white"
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
                className="px-3 py-2 rounded-xl border border-stone-300 text-xs font-bold"
              />
              <input
                type="number"
                min="0"
                step="0.01"
                value={dishMrp}
                onChange={(e) => setDishMrp(e.target.value)}
                placeholder="MRP (Optional ₹)"
                className="px-3 py-2 rounded-xl border border-stone-300 text-xs"
              />
            </div>

            {/* MUST be type="text" so relative paths like /media/items/*.jpg or /uploads/* save cleanly */}
            <div className="space-y-1.5">
              <label className="block text-[11px] font-bold text-stone-600">
                Image Path / URL (supports /media/items/*.jpg &amp; /uploads/*)
              </label>
              <input
                type="text"
                name="image"
                value={dishImage}
                onChange={(e) => setDishImage(e.target.value)}
                placeholder="/media/items/biryani.jpg"
                className="w-full px-3 py-2 rounded-xl border border-stone-300 text-xs font-mono"
              />
              <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-stone-300 bg-[#FAF8F5] text-xs font-bold text-stone-700 cursor-pointer">
                <Upload className="w-3.5 h-3.5" />
                {uploadingImg ? 'Uploading…' : 'Upload Photo (≤256 KB)'}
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
              placeholder="Description"
              className="w-full px-3 py-2 rounded-xl border border-stone-300 text-xs"
            />

            <div className="flex flex-wrap gap-4 text-xs font-semibold text-stone-700">
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={dishAvailable}
                  onChange={(e) => setDishAvailable(e.target.checked)}
                />
                Available
              </label>
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={dishFeatured}
                  onChange={(e) => setDishFeatured(e.target.checked)}
                />
                Featured
              </label>
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={dishGst}
                  onChange={(e) => setDishGst(e.target.checked)}
                />
                5% GST
              </label>
            </div>

            <button
              type="submit"
              disabled={savingDish}
              className="w-full py-2.5 rounded-xl bg-[#C8860A] hover:bg-[#A16207] text-white text-xs font-extrabold cursor-pointer"
            >
              {savingDish ? 'Saving…' : editingId ? 'Update Dish' : 'Save Dish'}
            </button>
          </form>

          <div className="lg:col-span-8 bg-white border border-[#E7E0D6] rounded-2xl overflow-hidden">
            <div className="p-3 border-b border-stone-200 flex items-center justify-between gap-3">
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter menu dishes…"
                className="w-full max-w-sm px-3 py-2 rounded-xl border border-stone-300 text-xs"
              />
              <span className="text-xs font-bold text-stone-500">
                {filteredDishes.length} dish(es)
              </span>
            </div>
            <div className="overflow-x-auto max-h-[540px]">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#FAF8F5] border-b border-stone-200 text-stone-600 uppercase sticky top-0">
                  <tr>
                    <th className="px-4 py-2.5 font-bold">Dish</th>
                    <th className="px-4 py-2.5 font-bold">Category</th>
                    <th className="px-4 py-2.5 font-bold text-right">Price</th>
                    <th className="px-4 py-2.5 font-bold">Status</th>
                    <th className="px-4 py-2.5 font-bold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {filteredDishes.map((item) => (
                    <tr key={item.id} className="hover:bg-stone-50/70">
                      <td className="px-4 py-2.5">
                        <div className="font-bold text-stone-900">{item.name}</div>
                        <div className="text-[11px] text-stone-400 font-mono truncate max-w-[220px]">
                          {item.image}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-stone-600">{item.category}</td>
                      <td className="px-4 py-2.5 text-right font-black tabular-nums">
                        ₹{Number(item.price).toFixed(0)}
                      </td>
                      <td className="px-4 py-2.5">
                        <button
                          type="button"
                          onClick={() => void handleToggleAvailable(item)}
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold cursor-pointer ${
                            item.available
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              : 'bg-red-50 text-red-700 border border-red-200'
                          }`}
                        >
                          {item.available ? 'In Stock' : 'Out of Stock'}
                        </button>
                      </td>
                      <td className="px-4 py-2.5 text-right space-x-2">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingId(item.id);
                            setDishName(item.name);
                            setDishCategory(item.category);
                            setDishDiet(item.diet || 'veg');
                            setDishPrice(String(item.price));
                            setDishMrp(item.mrp ? String(item.mrp) : '');
                            setDishImage(item.image || '/images/placeholder_food.jpg');
                            setDishDesc(item.description || '');
                            setDishAvailable(item.available);
                            setDishFeatured(Boolean(item.featured));
                            setDishGst(item.gst_applicable !== false);
                          }}
                          className="text-[#A16207] font-bold hover:underline cursor-pointer"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteDish(item)}
                          aria-label={`Delete ${item.name}`}
                          className="text-red-600 hover:text-red-800 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5 inline" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {subTab === 'combos' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <form
            onSubmit={handleAddCombo}
            className="lg:col-span-4 bg-white border border-[#E7E0D6] rounded-2xl p-4 space-y-3"
          >
            <h3 className="text-sm font-extrabold text-stone-900">Create Combo Deal</h3>
            <input
              type="text"
              required
              value={comboName}
              onChange={(e) => setComboName(e.target.value)}
              placeholder="Combo Title"
              className="w-full px-3 py-2 rounded-xl border border-stone-300 text-xs"
            />
            <input
              type="number"
              required
              min="0"
              value={comboPrice}
              onChange={(e) => setComboPrice(e.target.value)}
              placeholder="Combo Price (₹)"
              className="w-full px-3 py-2 rounded-xl border border-stone-300 text-xs font-bold"
            />
            <input
              type="text"
              value={comboImage}
              onChange={(e) => setComboImage(e.target.value)}
              placeholder="/images/food_biryani.png"
              className="w-full px-3 py-2 rounded-xl border border-stone-300 text-xs font-mono"
            />
            <textarea
              rows={2}
              value={comboDesc}
              onChange={(e) => setComboDesc(e.target.value)}
              placeholder="Included items summary"
              className="w-full px-3 py-2 rounded-xl border border-stone-300 text-xs"
            />
            <button
              type="submit"
              className="w-full py-2.5 rounded-xl bg-[#C8860A] text-white text-xs font-extrabold cursor-pointer"
            >
              Add Combo
            </button>
          </form>
          <div className="lg:col-span-8 bg-white border border-[#E7E0D6] rounded-2xl p-4 space-y-2">
            <h3 className="text-sm font-extrabold text-stone-900">Active Combos</h3>
            {combos.map((c) => (
              <div
                key={c.id}
                className="flex items-center justify-between p-3 rounded-xl border border-stone-200"
              >
                <div>
                  <p className="text-xs font-bold text-stone-900">{c.name}</p>
                  <p className="text-[11px] text-stone-500">{c.description}</p>
                </div>
                <span className="text-sm font-black tabular-nums">₹{c.price}</span>
              </div>
            ))}
            {combos.length === 0 && <p className="text-xs text-stone-500">No combos found.</p>}
          </div>
        </div>
      )}

      {subTab === 'coupons' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <form
            onSubmit={handleAddCoupon}
            className="lg:col-span-4 bg-white border border-[#E7E0D6] rounded-2xl p-4 space-y-3"
          >
            <h3 className="text-sm font-extrabold text-stone-900">Create / Update Coupon</h3>
            <input
              type="text"
              required
              value={couponCode}
              onChange={(e) => setCouponCode(e.target.value.toUpperCase())}
              placeholder="PROMO CODE (e.g. LIMRA10)"
              className="w-full px-3 py-2 rounded-xl border border-stone-300 text-xs font-bold uppercase"
            />
            <div className="grid grid-cols-3 gap-2">
              <input
                type="number"
                min="1"
                max="100"
                value={couponPct}
                onChange={(e) => setCouponPct(e.target.value)}
                placeholder="Disc %"
                className="px-3 py-2 rounded-xl border border-stone-300 text-xs"
              />
              <input
                type="number"
                min="0"
                value={couponMinBill}
                onChange={(e) => setCouponMinBill(e.target.value)}
                placeholder="Min Bill ₹"
                className="px-3 py-2 rounded-xl border border-stone-300 text-xs"
              />
              <input
                type="number"
                min="0"
                value={couponMaxDisc}
                onChange={(e) => setCouponMaxDisc(e.target.value)}
                placeholder="Max ₹"
                className="px-3 py-2 rounded-xl border border-stone-300 text-xs"
              />
            </div>
            <button
              type="submit"
              className="w-full py-2.5 rounded-xl bg-[#C8860A] text-white text-xs font-extrabold cursor-pointer"
            >
              Save Coupon
            </button>
          </form>
          <div className="lg:col-span-8 bg-white border border-[#E7E0D6] rounded-2xl p-4 space-y-2">
            <h3 className="text-sm font-extrabold text-stone-900">Promo Coupons</h3>
            {coupons.map((cp) => (
              <div
                key={cp.id || cp.code}
                className="flex items-center justify-between p-3 rounded-xl border border-stone-200 text-xs"
              >
                <div>
                  <span className="font-black text-stone-900">{cp.code}</span>
                  <span className="ml-2 text-stone-500">
                    {cp.discount_pct}% off · Min ₹{cp.min_bill}
                    {cp.max_discount ? ` · Cap ₹${cp.max_discount}` : ''}
                  </span>
                </div>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                    cp.active ? 'bg-emerald-50 text-emerald-700' : 'bg-stone-100 text-stone-500'
                  }`}
                >
                  {cp.active ? 'Active' : 'Paused'}
                </span>
              </div>
            ))}
            {coupons.length === 0 && <p className="text-xs text-stone-500">No coupons yet.</p>}
          </div>
        </div>
      )}

      {subTab === 'zones' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <form
            onSubmit={handleAddZone}
            className="lg:col-span-4 bg-white border border-[#E7E0D6] rounded-2xl p-4 space-y-3"
          >
            <h3 className="text-sm font-extrabold text-stone-900">Add Delivery Area</h3>
            <input
              type="text"
              required
              value={zoneName}
              onChange={(e) => setZoneName(e.target.value)}
              placeholder="Area / Locality Name"
              className="w-full px-3 py-2 rounded-xl border border-stone-300 text-xs"
            />
            <div className="grid grid-cols-3 gap-2">
              <input
                type="number"
                min="0"
                value={zoneFee}
                onChange={(e) => setZoneFee(e.target.value)}
                placeholder="Fee ₹"
                className="px-3 py-2 rounded-xl border border-stone-300 text-xs"
              />
              <input
                type="number"
                min="0"
                value={zoneMinOrder}
                onChange={(e) => setZoneMinOrder(e.target.value)}
                placeholder="Min ₹"
                className="px-3 py-2 rounded-xl border border-stone-300 text-xs"
              />
              <input
                type="text"
                value={zoneTime}
                onChange={(e) => setZoneTime(e.target.value)}
                placeholder="ETA"
                className="px-3 py-2 rounded-xl border border-stone-300 text-xs"
              />
            </div>
            <button
              type="submit"
              className="w-full py-2.5 rounded-xl bg-[#C8860A] text-white text-xs font-extrabold cursor-pointer"
            >
              Add Delivery Zone
            </button>
          </form>
          <div className="lg:col-span-8 bg-white border border-[#E7E0D6] rounded-2xl p-4 space-y-2">
            <h3 className="text-sm font-extrabold text-stone-900">Delivery Zones</h3>
            {zones.map((z) => (
              <div
                key={z.id}
                className="flex items-center justify-between p-3 rounded-xl border border-stone-200 text-xs"
              >
                <span className="font-bold text-stone-900">{z.name}</span>
                <span className="text-stone-600">
                  Fee ₹{z.delivery_fee} · Min ₹{z.min_order} · {z.estimated_time || '30 mins'}
                </span>
              </div>
            ))}
            {zones.length === 0 && (
              <p className="text-xs text-stone-500">No custom delivery zones configured.</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
