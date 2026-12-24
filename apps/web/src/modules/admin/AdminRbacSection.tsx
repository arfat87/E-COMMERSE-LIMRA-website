import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CASHIER_TOGGLE_CATALOG,
  DEFAULT_CASHIER_GUARDRAILS,
  DEFAULT_ROLE_SECTION_TOGGLES,
  formatRupee,
  STAFF_ROLES,
} from '@limra/shared';
import { KeyRound, Lock, Shield, Truck, UserPlus } from 'lucide-react';
import { apiGet, apiPatch, apiPost } from '../../core/api-client.js';
import type {
  AdminDeliveryPayload,
  RbacMatrixResponse,
  RbacRoleRow,
  RbacStaffRow,
} from './types.js';

export interface AdminRbacSectionProps {
  actorRole: string;
  onToast: (message: string, kind?: 'success' | 'error' | 'info') => void;
}

export function AdminRbacSection({
  actorRole,
  onToast,
}: AdminRbacSectionProps): React.ReactElement {
  const [matrix, setMatrix] = useState<RbacMatrixResponse | null>(null);
  const [delivery, setDelivery] = useState<AdminDeliveryPayload | null>(null);
  const [loading, setLoading] = useState(true);

  // Create Staff form
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState<string>('cashier');
  const [password, setPassword] = useState('');
  const [shift, setShift] = useState('10:00 AM - 10:00 PM');
  const [pin, setPin] = useState('');
  const [creating, setCreating] = useState(false);
  const [createdNotice, setCreatedNotice] = useState<string | null>(null);

  // Cashier 18-toggle + guardrails editor state
  const [cashierToggles, setCashierToggles] = useState<Record<string, boolean>>({
    ...DEFAULT_ROLE_SECTION_TOGGLES.cashier,
    'cashier.pos_billing': true,
  });
  const [maxDiscountPct, setMaxDiscountPct] = useState<number>(
    DEFAULT_CASHIER_GUARDRAILS.max_discount_pct,
  );
  const [requirePinVoid, setRequirePinVoid] = useState<boolean>(
    DEFAULT_CASHIER_GUARDRAILS.require_pin_for_void_refund,
  );
  const [salesDaysLimit, setSalesDaysLimit] = useState<number>(
    DEFAULT_CASHIER_GUARDRAILS.sales_days_limit,
  );
  const [savingCashierMatrix, setSavingCashierMatrix] = useState(false);

  // Fleet default partner
  const [defaultPartnerId, setDefaultPartnerId] = useState('');
  const [pinInputs, setPinInputs] = useState<Record<string, string>>({});

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [rbacRes, delRes] = await Promise.all([
        apiGet<RbacMatrixResponse>('/api/rbac', { query: { scope: 'all' } }),
        apiGet<AdminDeliveryPayload>('/api/delivery').catch(() => null),
      ]);
      setMatrix(rbacRes);
      const cashierRole = (rbacRes.roles || []).find(
        (r) => String(r.name || '').toLowerCase() === 'cashier',
      );
      if (cashierRole) {
        const merged: Record<string, boolean> = { ...DEFAULT_ROLE_SECTION_TOGGLES.cashier };
        for (const [k, v] of Object.entries(cashierRole.section_toggles || {})) {
          merged[k] = Boolean(v);
        }
        merged['cashier.pos_billing'] = true;
        setCashierToggles(merged);

        const posPerms = cashierRole.pos_permissions || {};
        setMaxDiscountPct(
          Number(posPerms['max_discount_pct'] ?? DEFAULT_CASHIER_GUARDRAILS.max_discount_pct),
        );
        setRequirePinVoid(
          posPerms['require_pin_for_void_refund'] !== undefined
            ? Boolean(posPerms['require_pin_for_void_refund'])
            : DEFAULT_CASHIER_GUARDRAILS.require_pin_for_void_refund,
        );
        setSalesDaysLimit(
          Number(posPerms['sales_days_limit'] ?? DEFAULT_CASHIER_GUARDRAILS.sales_days_limit),
        );
      }
      if (delRes) {
        setDelivery(delRes);
        setDefaultPartnerId(delRes.defaultDeliveryPartnerId || '');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to load Master Access matrix.', 'error');
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const cashierRoleRow: RbacRoleRow | undefined = useMemo(
    () => (matrix?.roles || []).find((r) => String(r.name || '').toLowerCase() === 'cashier'),
    [matrix],
  );

  const assignableRoles = useMemo(
    () =>
      STAFF_ROLES.filter((r) => {
        if (actorRole === 'owner') return true;
        return r !== 'owner' && r !== 'admin';
      }),
    [actorRole],
  );

  const handleCreateStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !email.trim() || creating) return;
    setCreating(true);
    setCreatedNotice(null);
    try {
      const res = await apiPost<{ staff?: RbacStaffRow; temporaryPassword?: string | null }>(
        '/api/rbac',
        {
          action: 'create_staff',
          name: name.trim(),
          email: email.trim().toLowerCase(),
          phone: phone.replace(/\D/g, '').slice(-10),
          role,
          ...(password.trim().length >= 8 ? { password: password.trim() } : {}),
          shift: shift.trim(),
        },
      );
      if (pin.trim().length >= 4 && res?.staff?.id) {
        await apiPost('/api/rbac', {
          action: 'set_staff_pin',
          staffId: res.staff.id,
          pin: pin.trim(),
        }).catch(() => {});
      }
      const pwMsg = res?.temporaryPassword
        ? `Temp password: ${res.temporaryPassword}`
        : 'Password configured as entered.';
      setCreatedNotice(`Created ${name} (${role}). ${pwMsg}`);
      onToast(`Created staff account for ${name}`, 'success');
      setName('');
      setEmail('');
      setPhone('');
      setPassword('');
      setPin('');
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to create staff user.', 'error');
    } finally {
      setCreating(false);
    }
  };

  const handleSaveCashierPermissions = async () => {
    if (!cashierRoleRow?.id || savingCashierMatrix) return;
    setSavingCashierMatrix(true);
    try {
      await apiPatch('/api/rbac', {
        roleId: cashierRoleRow.id,
        sectionToggles: {
          ...cashierToggles,
          'cashier.pos_billing': true, // Locked ON
        },
        cashierGuardrails: {
          max_discount_pct: maxDiscountPct,
          require_pin_for_void_refund: requirePinVoid,
          sales_days_limit: salesDaysLimit,
        },
      });
      onToast('Saved 18 Cashier RBAC toggles & guardrails.', 'success');
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save Cashier RBAC.', 'error');
    } finally {
      setSavingCashierMatrix(false);
    }
  };

  const handleToggleStaffActive = async (staff: RbacStaffRow) => {
    try {
      await apiPatch('/api/rbac', {
        staffId: staff.id,
        isActive: !staff.is_active,
      });
      onToast(`${staff.name} ${!staff.is_active ? 'activated' : 'disabled'}`, 'info');
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to update staff status.', 'error');
    }
  };

  const handleSetStaffPin = async (staffId: string) => {
    const val = (pinInputs[staffId] || '').trim();
    if (!/^\d{4,8}$/.test(val)) {
      onToast('Enter a 4–8 digit numeric PIN.', 'error');
      return;
    }
    try {
      await apiPost('/api/rbac', { action: 'set_staff_pin', staffId, pin: val });
      onToast('Manager/POS PIN updated.', 'success');
      setPinInputs((p) => ({ ...p, [staffId]: '' }));
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to update PIN.', 'error');
    }
  };

  // Rider Cash Handover Ledger (strictly filters delivery_payment_mode === 'cash')
  const riderLedger = useMemo(() => {
    const map = new Map<
      string,
      { id: string; name: string; phone: string; unsettledCash: number; count: number }
    >();
    for (const r of delivery?.riders || []) {
      map.set(r.id, {
        id: r.id,
        name: r.name || r.email || 'Rider',
        phone: r.phone || '',
        unsettledCash: 0,
        count: 0,
      });
    }
    for (const o of delivery?.orders || []) {
      if (!o.assigned_delivery_partner_id) continue;
      if (
        String(o.status || '').toLowerCase() === 'delivered' &&
        String(o.delivery_payment_mode || '').toLowerCase() === 'cash' &&
        !(o as unknown as Record<string, unknown>)['delivery_settled_at']
      ) {
        const cur = map.get(o.assigned_delivery_partner_id) || {
          id: o.assigned_delivery_partner_id,
          name: 'Rider',
          phone: '',
          unsettledCash: 0,
          count: 0,
        };
        cur.unsettledCash += Number(
          (o as unknown as Record<string, unknown>)['delivery_collected_amount'] ??
            o.total_amount ??
            0,
        );
        cur.count += 1;
        map.set(o.assigned_delivery_partner_id, cur);
      }
    }
    return Array.from(map.values());
  }, [delivery]);

  return (
    <div className="space-y-5">
      {/* 1. Single Canonical Create Staff Form */}
      <form
        onSubmit={handleCreateStaff}
        className="bg-white border border-[#E7E0D6] rounded-2xl p-4 space-y-3"
      >
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-extrabold text-stone-900 flex items-center gap-2">
            <UserPlus className="w-4 h-4 text-[#C8860A]" />
            Create Staff User (Supabase Auth + RBAC Role)
          </h3>
          {loading && <span className="text-xs text-stone-400">Syncing…</span>}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
          <input
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Full Name"
            className="px-3 py-2 rounded-xl border border-stone-300 text-xs"
          />
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="Staff Login Email"
            className="px-3 py-2 rounded-xl border border-stone-300 text-xs"
          />
          <input
            type="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="Phone (10 digits)"
            className="px-3 py-2 rounded-xl border border-stone-300 text-xs"
          />
          <select
            value={role}
            onChange={(e) => setRole(e.target.value)}
            className="px-3 py-2 rounded-xl border border-stone-300 text-xs font-bold bg-white"
          >
            {assignableRoles.map((r) => (
              <option key={r} value={r}>
                {r.toUpperCase()}
              </option>
            ))}
          </select>
          <input
            type="text"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Password (blank = auto-generate)"
            className="px-3 py-2 rounded-xl border border-stone-300 text-xs"
          />
          <input
            type="text"
            value={shift}
            onChange={(e) => setShift(e.target.value)}
            placeholder="Shift window"
            className="px-3 py-2 rounded-xl border border-stone-300 text-xs"
          />
          <input
            type="text"
            inputMode="numeric"
            maxLength={4}
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
            placeholder="4-digit POS PIN (optional)"
            className="px-3 py-2 rounded-xl border border-stone-300 text-xs"
          />
          <button
            type="submit"
            disabled={creating}
            className="px-4 py-2 rounded-xl bg-[#C8860A] hover:bg-[#A16207] text-white text-xs font-extrabold cursor-pointer"
          >
            {creating ? 'Creating…' : 'Create Staff Account'}
          </button>
        </div>
        {createdNotice && (
          <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-3 py-2 text-xs font-bold text-emerald-900">
            {createdNotice}
          </div>
        )}
      </form>

      {/* 2. All 18 Cashier RBAC Toggles + Guardrails */}
      <div className="bg-white border border-[#E7E0D6] rounded-2xl p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-extrabold text-stone-900 flex items-center gap-2">
              <Shield className="w-4 h-4 text-[#C8860A]" />
              Cashier Granular RBAC Matrix (18 Toggles &amp; Guardrails)
            </h3>
            <p className="text-xs text-stone-500">
              Live changes sync to active Cashier POS tabs within 15 seconds.{' '}
              <code>cashier.pos_billing</code> is permanently locked ON.
            </p>
          </div>
          <button
            type="button"
            disabled={savingCashierMatrix || !cashierRoleRow}
            onClick={() => void handleSaveCashierPermissions()}
            className="px-4 py-2 rounded-xl bg-stone-900 hover:bg-stone-800 disabled:opacity-40 text-white text-xs font-extrabold cursor-pointer"
          >
            {savingCashierMatrix ? 'Saving…' : 'Save 18 Cashier Permissions'}
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
          {CASHIER_TOGGLE_CATALOG.map((item) => {
            const locked = Boolean(item.locked);
            const checked = locked ? true : Boolean(cashierToggles[item.key]);
            return (
              <label
                key={item.key}
                className={`flex items-start gap-2.5 p-3 rounded-xl border text-xs cursor-pointer ${
                  checked
                    ? 'bg-[#FEF8EE] border-[#FDE68A]'
                    : 'bg-stone-50 border-stone-200'
                }`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={locked}
                  onChange={(e) => {
                    if (locked) return;
                    setCashierToggles((prev) => ({ ...prev, [item.key]: e.target.checked }));
                  }}
                  className="mt-0.5"
                />
                <div className="min-w-0 flex-1">
                  <div className="font-bold text-stone-900 flex items-center gap-1.5">
                    <span>{item.label}</span>
                    {locked && <Lock className="w-3 h-3 text-[#A16207]" />}
                  </div>
                  {item.hint && <p className="text-[11px] text-stone-500 mt-0.5">{item.hint}</p>}
                </div>
              </label>
            );
          })}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-3 border-t border-stone-200">
          <div>
            <label className="block text-[11px] font-bold text-stone-700 mb-1">
              Max Manual Discount % (without PIN)
            </label>
            <input
              type="number"
              min="0"
              max="100"
              value={maxDiscountPct}
              onChange={(e) => setMaxDiscountPct(Number(e.target.value) || 0)}
              className="w-full px-3 py-2 rounded-xl border border-stone-300 text-xs font-bold"
            />
          </div>
          <div>
            <label className="block text-[11px] font-bold text-stone-700 mb-1">
              Sales History Days Limit (0 = Unlimited)
            </label>
            <input
              type="number"
              min="0"
              max="365"
              value={salesDaysLimit}
              onChange={(e) => setSalesDaysLimit(Number(e.target.value) || 0)}
              className="w-full px-3 py-2 rounded-xl border border-stone-300 text-xs font-bold"
            />
          </div>
          <label className="flex items-center gap-2 pt-5 text-xs font-bold text-stone-800 cursor-pointer">
            <input
              type="checkbox"
              checked={requirePinVoid}
              onChange={(e) => setRequirePinVoid(e.target.checked)}
            />
            Require 4-digit Manager PIN for Void / Refund
          </label>
        </div>
      </div>

      {/* 3. Staff Directory + PIN Management */}
      <div className="bg-white border border-[#E7E0D6] rounded-2xl overflow-hidden">
        <div className="px-4 py-3 border-b border-stone-200">
          <h3 className="text-sm font-extrabold text-stone-900">
            Staff Directory ({matrix?.staff.length ?? 0})
          </h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#FAF8F5] border-b border-stone-200 text-stone-600 uppercase">
              <tr>
                <th className="px-4 py-2.5 font-bold">Staff</th>
                <th className="px-4 py-2.5 font-bold">Role</th>
                <th className="px-4 py-2.5 font-bold">Status</th>
                <th className="px-4 py-2.5 font-bold">Set POS/Manager PIN</th>
                <th className="px-4 py-2.5 font-bold text-right">Toggle</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {(matrix?.staff || []).map((st) => (
                <tr key={st.id}>
                  <td className="px-4 py-2.5">
                    <div className="font-bold text-stone-900">{st.name}</div>
                    <div className="text-[11px] text-stone-500">
                      {st.email} {st.phone ? `· ${st.phone}` : ''}
                    </div>
                  </td>
                  <td className="px-4 py-2.5 font-bold uppercase text-stone-700">{st.role}</td>
                  <td className="px-4 py-2.5">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                        st.is_active ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'
                      }`}
                    >
                      {st.is_active ? 'Active' : 'Disabled'}
                    </span>
                  </td>
                  <td className="px-4 py-2.5">
                    <div className="inline-flex items-center gap-1.5">
                      <input
                        type="password"
                        inputMode="numeric"
                        maxLength={8}
                        value={pinInputs[st.id] || ''}
                        onChange={(e) =>
                          setPinInputs((p) => ({
                            ...p,
                            [st.id]: e.target.value.replace(/\D/g, ''),
                          }))
                        }
                        placeholder="4-digit PIN"
                        className="w-24 px-2 py-1 rounded-lg border border-stone-300 text-xs"
                      />
                      <button
                        type="button"
                        onClick={() => void handleSetStaffPin(st.id)}
                        className="px-2 py-1 rounded-lg border border-stone-300 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <KeyRound className="w-3 h-3" />
                        Save PIN
                      </button>
                    </div>
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() => void handleToggleStaffActive(st)}
                      className="px-3 py-1 rounded-lg border border-stone-300 text-[11px] font-bold cursor-pointer"
                    >
                      {st.is_active ? 'Disable' : 'Activate'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* 4. Fleet & Rider COD Cash Handover */}
      <div className="bg-white border border-[#E7E0D6] rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-extrabold text-stone-900 flex items-center gap-2">
            <Truck className="w-4 h-4 text-[#C8860A]" />
            Default Delivery Partner &amp; Rider Cash-Only Handover (delivery_payment_mode = &apos;cash&apos;)
          </h3>
          <div className="flex items-center gap-2">
            <select
              value={defaultPartnerId}
              onChange={(e) => setDefaultPartnerId(e.target.value)}
              className="px-3 py-1.5 rounded-xl border border-stone-300 text-xs bg-white"
            >
              <option value="">— Manual Assignment —</option>
              {(delivery?.riders || []).map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name || r.email}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() =>
                void apiPost('/api/delivery', {
                  action: 'set_default_partner',
                  partnerId: defaultPartnerId || null,
                })
                  .then(() => onToast('Default delivery partner saved.', 'success'))
                  .catch((err) =>
                    onToast(err instanceof Error ? err.message : 'Failed to save partner.', 'error'),
                  )
              }
              className="px-3 py-1.5 rounded-xl bg-stone-900 text-white text-xs font-bold cursor-pointer"
            >
              Save Default
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {riderLedger.map((r) => (
            <div
              key={r.id}
              className="rounded-xl border border-stone-200 bg-[#FAF8F5] p-3 flex items-center justify-between"
            >
              <div>
                <p className="font-bold text-xs text-stone-900">{r.name}</p>
                <p className="text-[11px] text-stone-500">{r.count} unsettled cash drop(s)</p>
              </div>
              <div className="text-right">
                <p className="text-sm font-black tabular-nums">{formatRupee(r.unsettledCash)}</p>
                {r.unsettledCash > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      void apiPost('/api/delivery', { action: 'settle_handover', riderId: r.id })
                        .then(() => {
                          onToast(`Settled ${r.name} cash handover.`, 'success');
                          return loadAll();
                        })
                        .catch((err) =>
                          onToast(err instanceof Error ? err.message : 'Handover failed.', 'error'),
                        )
                    }
                    className="mt-1 px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-[11px] font-bold cursor-pointer"
                  >
                    Settle Cash
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
