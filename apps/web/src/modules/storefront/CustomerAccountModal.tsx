import React, { useEffect, useState } from 'react';
import { Bell, LogOut, MapPin, Plus, ShoppingBag, Star, Trash2, User, X } from 'lucide-react';
import { formatRupee } from '@limra/shared';
import { apiGet, apiPut } from '../../core/api-client.js';
import type { OrderRecord } from '../../core/module-types.js';
import type {
  ActiveDeliveryLocation,
  CustomerPrivacyPrefs,
  CustomerProfileRecord,
  SavedAddressRecord,
} from './types.js';

export type AccountTab = 'profile' | 'addresses' | 'orders' | 'notifications';

interface CustomerAccountModalProps {
  open: boolean;
  initialTab?: AccountTab;
  profile: CustomerProfileRecord | null;
  onClose: () => void;
  onProfileUpdated: (profile: CustomerProfileRecord) => void;
  onUseAddress: (loc: ActiveDeliveryLocation) => void;
  onTrackOrder: (order: OrderRecord) => void;
  onSignOut: () => void;
}

const DEFAULT_PREFS: CustomerPrivacyPrefs = {
  save_addresses: true,
  order_updates: true,
  promo_offers: false,
  share_live_location: true,
};

export const CustomerAccountModal: React.FC<CustomerAccountModalProps> = ({
  open,
  initialTab = 'profile',
  profile,
  onClose,
  onProfileUpdated,
  onUseAddress,
  onTrackOrder,
  onSignOut,
}) => {
  const [tab, setTab] = useState<AccountTab>(initialTab);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [prefs, setPrefs] = useState<CustomerPrivacyPrefs>(DEFAULT_PREFS);
  const [addresses, setAddresses] = useState<SavedAddressRecord[]>([]);
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const [newLabel, setNewLabel] = useState<'Home' | 'Work' | 'Other'>('Home');
  const [newLine, setNewLine] = useState('');
  const [newLandmark, setNewLandmark] = useState('');
  const [newArea, setNewArea] = useState('');
  const [newNotes, setNewNotes] = useState('');

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setMsg(null);
    setErr(null);
    setName(String(profile?.name || ''));
    setEmail(String(profile?.email || ''));
    setPhone(String(profile?.phone || ''));
    setPrefs({ ...DEFAULT_PREFS, ...(profile?.privacy_prefs || {}) });
    setAddresses(Array.isArray(profile?.addresses) ? profile.addresses : []);

    setOrdersLoading(true);
    apiGet<OrderRecord[]>('/api/orders', { query: { limit: 25 } })
      .then((res) => {
        setOrders(Array.isArray(res) ? res : []);
      })
      .catch(() => {
        setOrders([]);
      })
      .finally(() => setOrdersLoading(false));
  }, [open, initialTab, profile]);

  if (!open) return null;

  const persistProfile = async (patch: Record<string, unknown>, successText: string) => {
    setSaving(true);
    setMsg(null);
    setErr(null);
    try {
      const res = await apiPut<{ profile?: CustomerProfileRecord }>('/api/customer-profile', patch);
      const updated = res?.profile || {
        ...profile,
        name: name.trim() || null,
        email: email.trim() || null,
        phone: phone.replace(/\D/g, '').slice(-10) || null,
        addresses,
        privacy_prefs: prefs,
      };
      onProfileUpdated(updated);
      setMsg(successText);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Unable to save profile changes.');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanPhone = phone.replace(/\D/g, '').slice(-10);
    await persistProfile(
      {
        name: name.trim() || null,
        email: email.trim() ? email.trim().toLowerCase() : null,
        phone: cleanPhone.length === 10 ? cleanPhone : null,
        privacy_prefs: prefs,
      },
      'Profile updated successfully.',
    );
  };

  const handleAddAddress = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newLine.trim()) return;
    const nextAddr: SavedAddressRecord = {
      id: `addr_${Date.now()}`,
      label: newLabel,
      address_line: newLine.trim(),
      address: newLine.trim(),
      landmark: newLandmark.trim(),
      delivery_area: newArea.trim() || 'Egra',
      delivery_notes: newNotes.trim(),
      latitude: null,
      longitude: null,
      location_verified: false,
      is_default: addresses.length === 0,
    };
    const nextList = [...addresses, nextAddr];
    setAddresses(nextList);
    setNewLine('');
    setNewLandmark('');
    setNewArea('');
    setNewNotes('');
    await persistProfile(
      {
        addresses: nextList,
        default_address_id: nextList.find((a) => a.is_default)?.id ?? nextAddr.id,
      },
      'Address saved to your address book.',
    );
  };

  const handleSetDefault = async (addrId: string) => {
    const nextList = addresses.map((a) => ({ ...a, is_default: a.id === addrId }));
    setAddresses(nextList);
    await persistProfile(
      { addresses: nextList, default_address_id: addrId },
      'Default delivery address updated.',
    );
  };

  const handleDeleteAddress = async (addrId: string) => {
    const nextList = addresses.filter((a) => a.id !== addrId);
    if (nextList.length > 0 && !nextList.some((a) => a.is_default)) {
      nextList[0] = { ...nextList[0]!, is_default: true };
    }
    setAddresses(nextList);
    await persistProfile(
      {
        addresses: nextList,
        default_address_id: nextList.find((a) => a.is_default)?.id ?? null,
      },
      'Address removed.',
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl bg-white rounded-3xl border border-[#e2e8f0] shadow-2xl overflow-hidden max-h-[90vh] flex flex-col">
        <div className="px-5 py-4 border-b border-[#e2e8f0] bg-[#f8fafc] flex items-center justify-between">
          <div>
            <h3 className="text-base font-extrabold text-[#0f172a]">
              {profile?.name ? `Hello, ${profile.name}` : 'My LIMRA Account'}
            </h3>
            <p className="text-[11px] text-[#64748b]">
              {profile?.phone ? `+91 ${profile.phone}` : profile?.email || 'Manage profile, addresses & orders'}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                onSignOut();
                onClose();
              }}
              className="px-3 py-1.5 rounded-xl border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 text-xs font-bold flex items-center gap-1 cursor-pointer transition-colors"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close account modal"
              className="w-8 h-8 rounded-full hover:bg-slate-200/70 flex items-center justify-center text-slate-500 cursor-pointer transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="px-5 pt-3 border-b border-[#e2e8f0] flex gap-1.5 overflow-x-auto bg-white">
          {(
            [
              { id: 'profile', label: 'Profile', Icon: User },
              { id: 'addresses', label: 'Saved Addresses', Icon: MapPin },
              { id: 'orders', label: 'My Orders', Icon: ShoppingBag },
              { id: 'notifications', label: 'Notifications', Icon: Bell },
            ] as const
          ).map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                setTab(id);
                setMsg(null);
                setErr(null);
              }}
              className={`px-3.5 py-2.5 text-xs font-bold border-b-2 flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
                tab === id
                  ? 'border-[#0c831f] text-[#0c831f]'
                  : 'border-transparent text-[#64748b] hover:text-[#0f172a]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{label}</span>
            </button>
          ))}
        </div>

        <div className="p-5 overflow-y-auto flex-1 space-y-4">
          {msg && (
            <div className="p-2.5 rounded-xl bg-[#f0fdf4] border border-[#bbf7d0] text-xs text-emerald-800 font-semibold">
              {msg}
            </div>
          )}
          {err && (
            <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 font-semibold">
              {err}
            </div>
          )}

          {tab === 'profile' && (
            <form onSubmit={handleSaveProfile} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-[#64748b] uppercase mb-1">
                    Full Name
                  </label>
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Your name"
                    className="w-full px-3.5 py-2.5 rounded-xl border border-[#e2e8f0] text-sm text-[#0f172a]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-[#64748b] uppercase mb-1">
                    Mobile Number
                  </label>
                  <input
                    type="tel"
                    maxLength={10}
                    value={phone}
                    onChange={(e) => setPhone(e.target.value.replace(/\D/g, '').slice(0, 10))}
                    placeholder="10-digit mobile"
                    className="w-full px-3.5 py-2.5 rounded-xl border border-[#e2e8f0] text-sm text-[#0f172a]"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-bold text-[#64748b] uppercase mb-1">
                    Email Address
                  </label>
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    className="w-full px-3.5 py-2.5 rounded-xl border border-[#e2e8f0] text-sm text-[#0f172a]"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2.5 rounded-xl bg-[#0c831f] hover:bg-[#096a18] text-white text-xs font-extrabold cursor-pointer disabled:opacity-60 transition-colors"
              >
                {saving ? 'Saving…' : 'Save Profile'}
              </button>
            </form>
          )}

          {tab === 'addresses' && (
            <div className="space-y-4">
              {addresses.length === 0 ? (
                <div className="p-4 rounded-2xl bg-[#f8fafc] border border-[#e2e8f0] text-xs text-[#64748b] text-center">
                  No saved addresses yet. Add your Home or Work address below for 1-tap checkout.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {addresses.map((addr) => (
                    <div
                      key={addr.id}
                      className="p-3.5 rounded-2xl border border-[#e2e8f0] bg-[#f8fafc] flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-extrabold text-[#0f172a]">{addr.label}</span>
                          {addr.is_default && (
                            <span className="px-2 py-0.5 rounded-full bg-[#f0fdf4] border border-[#bbf7d0] text-[#0c831f] text-[10px] font-bold">
                              Default
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-700 mt-0.5">{addr.address_line}</p>
                        {addr.landmark && (
                          <p className="text-[11px] text-[#64748b]">Landmark: {addr.landmark}</p>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            onUseAddress({
                              label: addr.label,
                              areaName: addr.delivery_area || addr.label,
                              delivery_address: addr.address_line,
                              landmark: addr.landmark || '',
                              delivery_notes: addr.delivery_notes || '',
                              latitude: addr.latitude ?? null,
                              longitude: addr.longitude ?? null,
                              distanceKm: null,
                              locationVerified: Boolean(addr.location_verified),
                            });
                            onClose();
                          }}
                          className="px-3 py-1.5 rounded-xl bg-[#0c831f] hover:bg-[#096a18] text-white text-[11px] font-bold cursor-pointer transition-colors"
                        >
                          Deliver Here
                        </button>
                        {!addr.is_default && (
                          <button
                            type="button"
                            onClick={() => handleSetDefault(addr.id)}
                            title="Set default"
                            className="p-1.5 rounded-xl border border-[#e2e8f0] bg-white text-slate-600 hover:text-[#0c831f] cursor-pointer transition-colors"
                          >
                            <Star className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleDeleteAddress(addr.id)}
                          title="Delete address"
                          className="p-1.5 rounded-xl border border-red-200 bg-white text-red-600 hover:bg-red-50 cursor-pointer transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <form onSubmit={handleAddAddress} className="p-4 rounded-2xl border border-[#e2e8f0] space-y-3">
                <p className="text-xs font-extrabold text-[#0f172a] flex items-center gap-1.5">
                  <Plus className="w-3.5 h-3.5 text-[#0c831f]" />
                  <span>Add New Address</span>
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <select
                    value={newLabel}
                    onChange={(e) => setNewLabel(e.target.value as 'Home' | 'Work' | 'Other')}
                    className="px-3 py-2 rounded-xl border border-[#e2e8f0] text-xs font-bold text-[#0f172a]"
                  >
                    <option value="Home">Home</option>
                    <option value="Work">Work</option>
                    <option value="Other">Other</option>
                  </select>
                  <input
                    type="text"
                    value={newArea}
                    onChange={(e) => setNewArea(e.target.value)}
                    placeholder="Area (e.g. Egra)"
                    className="sm:col-span-2 px-3 py-2 rounded-xl border border-[#e2e8f0] text-xs text-[#0f172a]"
                  />
                </div>
                <input
                  type="text"
                  required
                  value={newLine}
                  onChange={(e) => setNewLine(e.target.value)}
                  placeholder="House No, Street, Locality"
                  className="w-full px-3 py-2 rounded-xl border border-[#e2e8f0] text-xs text-[#0f172a]"
                />
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={newLandmark}
                    onChange={(e) => setNewLandmark(e.target.value)}
                    placeholder="Landmark (optional)"
                    className="px-3 py-2 rounded-xl border border-[#e2e8f0] text-xs text-[#0f172a]"
                  />
                  <input
                    type="text"
                    value={newNotes}
                    onChange={(e) => setNewNotes(e.target.value)}
                    placeholder="Delivery instructions"
                    className="px-3 py-2 rounded-xl border border-[#e2e8f0] text-xs text-[#0f172a]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 rounded-xl bg-[#0f172a] hover:bg-slate-800 text-white text-xs font-bold cursor-pointer disabled:opacity-60 transition-colors"
                >
                  Save Address
                </button>
              </form>
            </div>
          )}

          {tab === 'orders' && (
            <div className="space-y-2.5">
              {ordersLoading ? (
                <p className="text-xs text-[#64748b] text-center py-6">Loading your orders…</p>
              ) : orders.length === 0 ? (
                <p className="text-xs text-[#64748b] text-center py-6">
                  No orders found for this account yet.
                </p>
              ) : (
                orders.map((ord) => (
                  <div
                    key={ord.id}
                    className="p-3.5 rounded-2xl border border-[#e2e8f0] bg-[#f8fafc] flex flex-wrap items-center justify-between gap-3"
                  >
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-extrabold text-[#0f172a]">
                          Order #{ord.order_number || ord.id.slice(0, 6)}
                        </span>
                        <span className="px-2 py-0.5 rounded-full bg-[#f0fdf4] border border-[#bbf7d0] text-[#0c831f] text-[10px] font-bold uppercase">
                          {ord.delivery_status || ord.status || 'pending'}
                        </span>
                        {ord.invoice_number && (
                          <span className="text-[10px] font-mono text-[#64748b]">
                            {ord.invoice_number}
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-[#64748b]">
                        {ord.created_at ? new Date(ord.created_at).toLocaleString('en-IN') : ''} &middot;{' '}
                        {formatRupee(ord.total_amount ?? 0)}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        onTrackOrder(ord);
                        onClose();
                      }}
                      className="px-3.5 py-1.5 rounded-xl bg-[#0c831f] hover:bg-[#096a18] text-white text-xs font-bold cursor-pointer transition-colors"
                    >
                      Track Live
                    </button>
                  </div>
                ))
              )}
            </div>
          )}

          {tab === 'notifications' && (
            <div className="space-y-4">
              <div className="p-4 rounded-2xl border border-[#e2e8f0] bg-[#f8fafc] space-y-3">
                <p className="text-xs font-extrabold text-[#0f172a]">Communication &amp; Privacy Preferences</p>
                {(
                  [
                    { key: 'order_updates', label: 'Live Order & Delivery Status Updates' },
                    { key: 'save_addresses', label: 'Remember Delivery Addresses for Faster Checkout' },
                    { key: 'share_live_location', label: 'Use GPS Distance Pin for ₹10/km Pricing' },
                    { key: 'promo_offers', label: 'Festival Deals & Combo Offers' },
                  ] as const
                ).map(({ key, label }) => (
                  <label key={key} className="flex items-center justify-between gap-3 text-xs text-slate-700">
                    <span>{label}</span>
                    <input
                      type="checkbox"
                      checked={prefs[key]}
                      onChange={(e) => setPrefs((p) => ({ ...p, [key]: e.target.checked }))}
                      className="w-4 h-4 accent-[#0c831f]"
                    />
                  </label>
                ))}
                <button
                  type="button"
                  disabled={saving}
                  onClick={() =>
                    persistProfile({ privacy_prefs: prefs }, 'Notification preferences updated.')
                  }
                  className="px-4 py-2 rounded-xl bg-[#0c831f] hover:bg-[#096a18] text-white text-xs font-bold cursor-pointer transition-colors"
                >
                  Save Preferences
                </button>
              </div>

              <div className="space-y-2">
                <p className="text-xs font-extrabold text-[#0f172a]">Recent Order Alerts</p>
                {orders.slice(0, 5).map((ord) => (
                  <div
                    key={`notif-${ord.id}`}
                    className="p-3 rounded-xl border border-[#e2e8f0] bg-white text-xs flex items-center justify-between"
                  >
                    <div>
                      <span className="font-bold text-[#0f172a]">
                        Order #{ord.order_number || ord.id.slice(0, 6)}
                      </span>{' '}
                      <span className="text-[#64748b]">
                        is currently <strong className="text-[#0f172a]">{ord.delivery_status || ord.status || 'pending'}</strong>
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        onTrackOrder(ord);
                        onClose();
                      }}
                      className="text-[#0c831f] font-bold underline cursor-pointer"
                    >
                      View
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
