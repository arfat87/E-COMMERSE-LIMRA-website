import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ALL_ROLE_TOGGLE_CATALOGS,
  CASHIER_TOGGLE_CATALOG,
  DEFAULT_CASHIER_GUARDRAILS,
  DEFAULT_ROLE_SECTION_TOGGLES,
  DEFAULT_SITE_CMS_CONFIG,
  formatRupee,
  normalizeSiteCmsConfig,
  STAFF_ROLES,
  type PanelMasterSwitches,
} from '@limra/shared';
import { KeyRound, Lock, Power, RefreshCw, Shield, Truck, UserPlus } from 'lucide-react';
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

  // Multi-panel master switches + 5-role toggle editor
  const [activeRoleTab, setActiveRoleTab] = useState<
    'cashier' | 'delivery' | 'data_user' | 'waiter' | 'kitchen'
  >('cashier');
  const [roleTogglesByName, setRoleTogglesByName] = useState<
    Record<string, Record<string, boolean>>
  >({
    delivery: { ...DEFAULT_ROLE_SECTION_TOGGLES.delivery },
    data_user: { ...DEFAULT_ROLE_SECTION_TOGGLES.data_user },
    waiter: { ...DEFAULT_ROLE_SECTION_TOGGLES.waiter },
    kitchen: { ...DEFAULT_ROLE_SECTION_TOGGLES.kitchen },
  });
  const [panelSwitches, setPanelSwitches] = useState<PanelMasterSwitches>({
    ...DEFAULT_SITE_CMS_CONFIG.panel_switches,
  });
  const [savingSwitches, setSavingSwitches] = useState(false);

  // Fleet default partner
  const [defaultPartnerId, setDefaultPartnerId] = useState('');
  const [pinInputs, setPinInputs] = useState<Record<string, string>>({});

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [rbacRes, delRes, cmsRes] = await Promise.all([
        apiGet<RbacMatrixResponse>('/api/rbac', { query: { scope: 'all' } }),
        apiGet<AdminDeliveryPayload>('/api/delivery').catch(() => null),
        apiGet<{ config?: Record<string, unknown> }>('/api/cms').catch(() => null),
      ]);
      setMatrix(rbacRes);
      if (cmsRes?.config) {
        const normCms = normalizeSiteCmsConfig(cmsRes.config, DEFAULT_SITE_CMS_CONFIG);
        setPanelSwitches(normCms.panel_switches);
      }
      const nextByRole: Record<string, Record<string, boolean>> = {
        delivery: { ...DEFAULT_ROLE_SECTION_TOGGLES.delivery },
        data_user: { ...DEFAULT_ROLE_SECTION_TOGGLES.data_user },
        waiter: { ...DEFAULT_ROLE_SECTION_TOGGLES.waiter },
        kitchen: { ...DEFAULT_ROLE_SECTION_TOGGLES.kitchen },
      };
      for (const rName of ['delivery', 'data_user', 'waiter', 'kitchen'] as const) {
        const row = (rbacRes.roles || []).find((r) => String(r.name || '').toLowerCase() === rName);
        if (row?.section_toggles) {
          for (const [k, v] of Object.entries(row.section_toggles)) {
            nextByRole[rName]![k] = Boolean(v);
          }
        }
      }
      setRoleTogglesByName(nextByRole);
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

  const handleSavePanelSwitches = async () => {
    setSavingSwitches(true);
    try {
      await apiPatch('/api/cms', { config: { panel_switches: panelSwitches } });
      onToast('Master panel ON/OFF switches saved live.', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save panel switches.', 'error');
    } finally {
      setSavingSwitches(false);
    }
  };

  const handleSaveOtherRolePermissions = async (roleName: 'delivery' | 'data_user' | 'waiter' | 'kitchen') => {
    const row = (matrix?.roles || []).find((r) => String(r.name || '').toLowerCase() === roleName);
    if (!row?.id || savingCashierMatrix) return;
    setSavingCashierMatrix(true);
    try {
      await apiPatch('/api/rbac', {
        roleId: row.id,
        sectionToggles: roleTogglesByName[roleName] || {},
      });
      onToast(`Saved ${roleName.toUpperCase()} portal permissions.`, 'success');
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : `Failed to save ${roleName} permissions.`, 'error');
    } finally {
      setSavingCashierMatrix(false);
    }
  };

  const handleChangeStaffRole = async (staff: RbacStaffRow, nextRole: string) => {
    try {
      await apiPatch('/api/rbac', { staffId: staff.id, role: nextRole });
      onToast(`Updated ${staff.name} role to ${nextRole.toUpperCase()}.`, 'success');
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to change role.', 'error');
    }
  };

  const handleResetStaffPassword = async (staff: RbacStaffRow) => {
    if (!window.confirm(`Generate a new temporary password for ${staff.name} (${staff.email})?`)) {
      return;
    }
    try {
      const res = await apiPost<{ temporaryPassword?: string | null }>('/api/rbac', {
        action: 'reset_staff_password',
        staffId: staff.id,
      });
      const pw = res?.temporaryPassword;
      if (pw) {
        setCreatedNotice(`Password reset for ${staff.email} → Temp Password: ${pw}`);
      }
      onToast(`Password reset for ${staff.name}.`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Password reset failed.', 'error');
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
      {/* 0. Master Panel ON/OFF Switches (Control Every Portal from Admin) */}
      <div className="bg-white border border-slate-200/80 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-extrabold text-slate-900 flex items-center gap-2">
              <Power className="w-4 h-4 text-[#0c831f]" />
              Master Panel Switches (Enable / Disable Every LIMRA Portal)
            </h3>
            <p className="text-xs text-slate-500">
              Control live access to Cashier, Delivery, Stock, Table QR, Waiter &amp; Kitchen panels.
            </p>
          </div>
          <button
            type="button"
            disabled={savingSwitches}
            onClick={() => void handleSavePanelSwitches()}
            className="px-4 py-2 rounded-xl bg-[#0c831f] hover:bg-[#096818] text-white text-xs font-extrabold cursor-pointer transition-colors"
          >
            {savingSwitches ? 'Saving…' : 'Save Panel Switches'}
          </button>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs">
          {(
            [
              { key: 'cashier_enabled', label: 'Cashier POS', route: '/cashier' },
              { key: 'delivery_enabled', label: 'Delivery Portal', route: '/delivery' },
              { key: 'stock_enabled', label: 'Stock Manager', route: '/stock-user' },
              { key: 'table_qr_enabled', label: 'Table QR Dine-In', route: '/table' },
              { key: 'waiter_enabled', label: 'Waiter Portal (Ph. 2)', route: '/waiter' },
              { key: 'kitchen_enabled', label: 'Kitchen KDS (Ph. 2)', route: '/kitchen' },
            ] as const
          ).map((item) => {
            const on = Boolean(panelSwitches[item.key]);
            return (
              <label
                key={item.key}
                className={`p-3 rounded-xl border flex flex-col gap-1 cursor-pointer transition-colors ${
                  on ? 'bg-[#f0fdf4] border-emerald-200' : 'bg-slate-50 border-slate-200'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="font-extrabold text-slate-900">{item.label}</span>
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={(e) =>
                      setPanelSwitches((prev) => ({ ...prev, [item.key]: e.target.checked }))
                    }
                    className="accent-[#0c831f]"
                  />
                </div>
                <span className="text-[10px] font-mono text-slate-500">{item.route}</span>
              </label>
            );
          })}
        </div>
      </div>

      {/* 1. Single Canonical Create Staff Form */}
      <form
        onSubmit={handleCreateStaff}
        className="bg-white border border-slate-200/80 rounded-xl p-5 space-y-4"
      >
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-extrabold text-slate-900 flex items-center gap-2">
            <UserPlus className="w-4 h-4 text-[#0c831f]" />
            Create Staff User (Supabase Auth + RBAC Role)
          </h3>
          {loading && <span className="text-xs text-slate-400">Syncing…</span>}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
          <input
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Full Name"
            className="px-3 py-2 rounded-xl border border-slate-300 text-xs focus:outline-none focus:border-[#0c831f]"
          />
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="Staff Login Email"
            className="px-3 py-2 rounded-xl border border-slate-300 text-xs focus:outline-none focus:border-[#0c831f]"
          />
          <input
            type="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="Phone (10 digits)"
            className="px-3 py-2 rounded-xl border border-slate-300 text-xs focus:outline-none focus:border-[#0c831f]"
          />
          <select
            value={role}
            onChange={(e) => setRole(e.target.value)}
            className="px-3 py-2 rounded-xl border border-slate-300 text-xs font-bold bg-white focus:outline-none focus:border-[#0c831f]"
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
            className="px-3 py-2 rounded-xl border border-slate-300 text-xs focus:outline-none focus:border-[#0c831f]"
          />
          <input
            type="text"
            value={shift}
            onChange={(e) => setShift(e.target.value)}
            placeholder="Shift window"
            className="px-3 py-2 rounded-xl border border-slate-300 text-xs focus:outline-none focus:border-[#0c831f]"
          />
          <input
            type="text"
            inputMode="numeric"
            maxLength={4}
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
            placeholder="4-digit POS PIN (optional)"
            className="px-3 py-2 rounded-xl border border-slate-300 text-xs focus:outline-none focus:border-[#0c831f]"
          />
          <button
            type="submit"
            disabled={creating}
            className="px-4 py-2 rounded-xl bg-[#0c831f] hover:bg-[#096818] text-white text-xs font-extrabold cursor-pointer transition-colors"
          >
            {creating ? 'Creating…' : 'Create Staff Account'}
          </button>
        </div>
        {createdNotice && (
          <div className="rounded-xl bg-[#f0fdf4] border border-emerald-200 px-3 py-2 text-xs font-bold text-[#0c831f]">
            {createdNotice}
          </div>
        )}
      </form>

      {/* 2. Multi-Panel Role Permission Matrix (Cashier, Delivery, Stock, Waiter, Kitchen) */}
      <div className="bg-white border border-slate-200/80 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-extrabold text-slate-900 flex items-center gap-2">
              <Shield className="w-4 h-4 text-[#0c831f]" />
              All-Panel Granular RBAC Matrix (Cashier · Delivery · Stock · Waiter · Kitchen)
            </h3>
            <p className="text-xs text-slate-500">
              Select any staff portal tab below to control its exact capabilities live.
            </p>
          </div>
          {activeRoleTab === 'cashier' ? (
            <button
              type="button"
              disabled={savingCashierMatrix || !cashierRoleRow}
              onClick={() => void handleSaveCashierPermissions()}
              className="px-4 py-2 rounded-xl bg-[#0c831f] hover:bg-[#096818] disabled:opacity-40 text-white text-xs font-extrabold cursor-pointer transition-colors"
            >
              {savingCashierMatrix ? 'Saving…' : 'Save 18 Cashier Permissions'}
            </button>
          ) : (
            <button
              type="button"
              disabled={savingCashierMatrix}
              onClick={() => void handleSaveOtherRolePermissions(activeRoleTab)}
              className="px-4 py-2 rounded-xl bg-[#0c831f] hover:bg-[#096818] disabled:opacity-40 text-white text-xs font-extrabold cursor-pointer transition-colors"
            >
              {savingCashierMatrix ? 'Saving…' : `Save ${activeRoleTab.toUpperCase()} Permissions`}
            </button>
          )}
        </div>

        <div className="flex flex-wrap gap-1.5 text-xs">
          {(
            [
              { k: 'cashier', label: 'Cashier POS (18)' },
              { k: 'delivery', label: 'Delivery Partner (4)' },
              { k: 'data_user', label: 'Stock Manager (3)' },
              { k: 'waiter', label: 'Waiter Panel (5)' },
              { k: 'kitchen', label: 'Kitchen KDS (2)' },
            ] as const
          ).map((rt) => (
            <button
              key={rt.k}
              type="button"
              onClick={() => setActiveRoleTab(rt.k)}
              className={`px-3 py-1.5 rounded-lg cursor-pointer transition-colors ${
                activeRoleTab === rt.k
                  ? 'bg-emerald-50/80 text-[#0c831f] font-semibold'
                  : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900 font-medium'
              }`}
            >
              {rt.label}
            </button>
          ))}
        </div>

        {activeRoleTab === 'cashier' ? (
          <>
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
              {CASHIER_TOGGLE_CATALOG.map((item) => {
                const locked = Boolean(item.locked);
                const checked = locked ? true : Boolean(cashierToggles[item.key]);
                return (
                  <label
                    key={item.key}
                    className={`flex items-start gap-2.5 p-3 rounded-xl border text-xs cursor-pointer transition-colors ${
                      checked ? 'bg-[#f0fdf4] border-emerald-200' : 'bg-slate-50 border-slate-200'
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
                      className="mt-0.5 accent-[#0c831f]"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="font-bold text-slate-900 flex items-center gap-1.5">
                        <span>{item.label}</span>
                        {locked && <Lock className="w-3 h-3 text-[#0c831f]" />}
                      </div>
                      {item.hint && <p className="text-[11px] text-slate-500 mt-0.5">{item.hint}</p>}
                    </div>
                  </label>
                );
              })}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-3 border-t border-slate-200">
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Max Manual Discount % (without PIN)
                </label>
                <input
                  type="number"
                  min="0"
                  max="100"
                  value={maxDiscountPct}
                  onChange={(e) => setMaxDiscountPct(Number(e.target.value) || 0)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-bold"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Sales History Days Limit (0 = Unlimited)
                </label>
                <input
                  type="number"
                  min="0"
                  max="365"
                  value={salesDaysLimit}
                  onChange={(e) => setSalesDaysLimit(Number(e.target.value) || 0)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-bold"
                />
              </div>
              <label className="flex items-center gap-2 pt-5 text-xs font-bold text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={requirePinVoid}
                  onChange={(e) => setRequirePinVoid(e.target.checked)}
                  className="accent-[#0c831f]"
                />
                Require 4-digit Manager PIN for Void / Refund
              </label>
            </div>
          </>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
            {(ALL_ROLE_TOGGLE_CATALOGS[activeRoleTab] || []).map((item) => {
              const locked = Boolean(item.locked);
              const currentMap = roleTogglesByName[activeRoleTab] || {};
              const checked = locked ? true : Boolean(currentMap[item.key]);
              return (
                <label
                  key={item.key}
                  className={`flex items-start gap-2.5 p-3 rounded-xl border text-xs cursor-pointer transition-colors ${
                    checked ? 'bg-[#f0fdf4] border-emerald-200' : 'bg-slate-50 border-slate-200'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={locked}
                    onChange={(e) => {
                      if (locked) return;
                      setRoleTogglesByName((prev) => ({
                        ...prev,
                        [activeRoleTab]: {
                          ...(prev[activeRoleTab] || {}),
                          [item.key]: e.target.checked,
                        },
                      }));
                    }}
                    className="mt-0.5 accent-[#0c831f]"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="font-bold text-slate-900 flex items-center gap-1.5">
                      <span>{item.label}</span>
                      {locked && <Lock className="w-3 h-3 text-[#0c831f]" />}
                    </div>
                    {item.hint && <p className="text-[11px] text-slate-500 mt-0.5">{item.hint}</p>}
                  </div>
                </label>
              );
            })}
          </div>
        )}
      </div>

      {/* 3. Staff Directory + PIN Management */}
      <div className="bg-white border border-slate-200/80 rounded-xl overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200">
          <h3 className="text-sm font-extrabold text-slate-900">
            Staff Directory ({matrix?.staff.length ?? 0})
          </h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase">
              <tr>
                <th className="px-4 py-2.5 font-bold">Staff</th>
                <th className="px-4 py-2.5 font-bold">Role</th>
                <th className="px-4 py-2.5 font-bold">Status</th>
                <th className="px-4 py-2.5 font-bold">Set POS/Manager PIN</th>
                <th className="px-4 py-2.5 font-bold text-right">Toggle</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {(matrix?.staff || []).map((st) => (
                <tr key={st.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-2.5">
                    <div className="font-bold text-slate-900">{st.name}</div>
                    <div className="text-[11px] text-slate-500">
                      {st.email} {st.phone ? `· ${st.phone}` : ''}
                    </div>
                  </td>
                  <td className="px-4 py-2.5">
                    <select
                      value={String(st.role || 'cashier').toLowerCase()}
                      onChange={(e) => void handleChangeStaffRole(st, e.target.value)}
                      className="px-2 py-1 rounded-lg border border-slate-300 bg-white text-[11px] font-bold uppercase text-slate-800"
                    >
                      {STAFF_ROLES.map((rOpt) => (
                        <option key={rOpt} value={rOpt}>
                          {rOpt.toUpperCase()}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-4 py-2.5">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                        st.is_active ? 'bg-[#f0fdf4] text-[#0c831f] border border-emerald-200' : 'bg-red-50 text-red-700 border border-red-200'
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
                        className="w-24 px-2 py-1 rounded-lg border border-slate-300 text-xs"
                      />
                      <button
                        type="button"
                        onClick={() => void handleSetStaffPin(st.id)}
                        className="px-2 py-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <KeyRound className="w-3 h-3" />
                        Save PIN
                      </button>
                    </div>
                  </td>
                  <td className="px-4 py-2.5 text-right space-x-1.5 whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => void handleResetStaffPassword(st)}
                      className="px-2.5 py-1 rounded-lg border border-emerald-200 bg-[#f0fdf4] text-[#0c831f] hover:bg-emerald-100/70 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                      title="Generate new temporary password"
                    >
                      <RefreshCw className="w-3 h-3" />
                      Reset PW
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleToggleStaffActive(st)}
                      className="px-3 py-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-bold cursor-pointer"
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
      <div className="bg-white border border-slate-200/80 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-extrabold text-slate-900 flex items-center gap-2">
            <Truck className="w-4 h-4 text-[#0c831f]" />
            Default Delivery Partner &amp; Rider Cash-Only Handover (delivery_payment_mode = &apos;cash&apos;)
          </h3>
          <div className="flex items-center gap-2">
            <select
              value={defaultPartnerId}
              onChange={(e) => setDefaultPartnerId(e.target.value)}
              className="px-3 py-1.5 rounded-xl border border-slate-300 text-xs bg-white"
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
              className="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer"
            >
              Save Default
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {riderLedger.map((r) => (
            <div
              key={r.id}
              className="rounded-xl border border-slate-200 bg-slate-50 p-3 flex items-center justify-between"
            >
              <div>
                <p className="font-bold text-xs text-slate-900">{r.name}</p>
                <p className="text-[11px] text-slate-500">{r.count} unsettled cash drop(s)</p>
              </div>
              <div className="text-right">
                <p className="text-sm font-black tabular-nums text-slate-900">{formatRupee(r.unsettledCash)}</p>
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
                    className="mt-1 px-2.5 py-1 rounded-lg bg-[#0c831f] hover:bg-[#096818] text-white text-[11px] font-bold cursor-pointer"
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
