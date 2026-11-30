/**
 * =============================================================================
 * LIMRA ENTERPRISE POS — RBAC MATRIX, POS PIN LOCK & TIMECARDS
 * =============================================================================
 * Covers:
 * - #/employees/list (Employee CRUD, role & store assignment, PIN setup via RPC)
 * - #/employees/access-rights (Roles table + + ADD ROLE dual-scope RBAC matrix)
 * - #/employees/timecards (Clock-In/Out logs, worked hours, store filter)
 * - POS PIN Lock & Switch Cashier / Manager Override Modal (verify_staff_pin RPC)
 */

import { insforge } from '../lib/insforge.js';
import { posState } from './state.js';
import { escapeHtml } from './pos-utils.js';
import { showAdminToast } from './audio-alerts.js';
import { createPagination } from './pagination.js';
import { renderMasterAccessView } from './master-access-control.js';
import {
  POS_PERMISSIONS_DEF,
  BACKOFFICE_PERMISSIONS_DEF,
  getDefaultPermissionsForRole,
  loadRolesFromDB,
  loadStaffMembersFromDB,
  toggleStaffStatusInDB,
  deleteStaffMemberFromDB,
  normalizeStaffRole,
  applyStaffRoleUIRestrictions,
  canPermission
} from './settings-staff.js';

const empPager = createPagination({ pageSize: 10 });
const tcPager = createPagination({ pageSize: 10 });
let cachedRoles = [];
let cachedTimecards = [];
let activeTimecardRow = null;

function notify(msg, type = 'info') {
  if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
    window.showToast(msg, type);
  } else {
    showAdminToast(msg, type);
  }
}

export async function renderEnterpriseEmployeesPanel(subRoute = 'list') {
  if (typeof document === 'undefined') return;
  const host = document.getElementById('panel-enterprise-employees');
  if (!host) return;

  host.innerHTML = `<div class="ent-card"><div class="ent-card-body">Loading Employees & Access Rights...</div></div>`;

  const [staff, roles] = await Promise.all([
    loadStaffMembersFromDB(true),
    loadRolesFromDB()
  ]);
  cachedRoles = roles || [];

  const tabs = `
    <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;margin-bottom:16px;">
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="adm-btn ${subRoute === 'list' ? 'adm-btn-primary' : 'adm-btn-outline'} adm-btn-sm" onclick="window.navigateEnterpriseRoute && window.navigateEnterpriseRoute('#/employees/list')">Employee List (${staff.length})</button>
        <button class="adm-btn ${subRoute === 'access-rights' ? 'adm-btn-primary' : 'adm-btn-outline'} adm-btn-sm" onclick="window.navigateEnterpriseRoute && window.navigateEnterpriseRoute('#/employees/access-rights')">Access Rights (${cachedRoles.length})</button>
        <button class="adm-btn ${subRoute === 'timecards' ? 'adm-btn-primary' : 'adm-btn-outline'} adm-btn-sm" onclick="window.navigateEnterpriseRoute && window.navigateEnterpriseRoute('#/employees/timecards')">Timecards & Clock</button>
        <button class="adm-btn ${subRoute === 'master-access' ? 'adm-btn-primary' : 'adm-btn-outline'} adm-btn-sm" onclick="window.navigateEnterpriseRoute && window.navigateEnterpriseRoute('#/employees/master-access')">Master Access</button>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="adm-btn adm-btn-outline adm-btn-sm" id="ent-open-pin-switch-btn">PIN Switch / Lock</button>
        ${subRoute === 'list' ? `<button class="adm-btn adm-btn-primary adm-btn-sm" id="ent-add-employee-btn">+ Add Employee</button>` : ''}
        ${subRoute === 'access-rights' ? `<button class="adm-btn adm-btn-primary adm-btn-sm" id="ent-add-role-btn">+ ADD ROLE</button>` : ''}
        ${subRoute === 'timecards' ? `<button class="adm-btn adm-btn-primary adm-btn-sm" id="ent-clock-toggle-btn">Clock In / Out</button>` : ''}
      </div>
    </div>
  `;

  if (subRoute === 'master-access') {
    await renderMasterAccessView(host, tabs);
  } else if (subRoute === 'access-rights') {
    await renderAccessRightsView(host, tabs);
  } else if (subRoute === 'timecards') {
    await renderTimecardsView(host, tabs, staff);
  } else {
    renderEmployeeListView(host, tabs, staff);
  }

  document.getElementById('ent-open-pin-switch-btn')?.addEventListener('click', () => {
    openPinLockModal({ mode: 'switch' });
  });
}

// ── 1. EMPLOYEE LIST ──────────────────────────────────────────────────
function renderEmployeeListView(host, tabs, staff) {
  const stores = posState.getStores() || [];
  let search = '';

  const draw = () => {
    const filtered = (staff || []).filter(s =>
      !search ||
      `${s.name || ''} ${s.email || ''} ${s.phone || ''} ${s.role || ''}`.toLowerCase().includes(search.toLowerCase())
    );
    empPager.setTotal(filtered.length);
    const slice = empPager.slice(filtered);

    host.innerHTML = `
      ${tabs}
      <div class="ent-card">
        <div class="ent-card-header">
          <h3 class="ent-card-title">Staff Directory & POS PIN Credentials</h3>
          <input type="search" id="ent-emp-search" class="adm-input" placeholder="Search name, phone, email, role..." value="${escapeHtml(search)}" style="max-width:260px;" />
        </div>
        <div class="ent-card-body" style="padding:0;overflow-x:auto;">
          <table class="adm-table" style="width:100%;">
            <thead>
              <tr>
                <th>Employee</th>
                <th>Role</th>
                <th>Store Access</th>
                <th>Phone & Email</th>
                <th>POS PIN</th>
                <th>Status</th>
                <th style="text-align:right;">Actions</th>
              </tr>
            </thead>
            <tbody>
              ${slice.length === 0 ? `<tr><td colspan="7" style="text-align:center;padding:24px;color:var(--adm-muted);">No matching employees.</td></tr>` : slice.map(s => {
                const roleObj = cachedRoles.find(r => r.id === s.role_id || String(r.name).toLowerCase() === normalizeStaffRole(s.role));
                const storeObj = stores.find(st => st.id === s.store_id);
                const hasPin = Boolean(s.pin_hash || s.has_pin);
                const onDuty = s.status === 'on_duty' || s.is_active !== false;
                return `
                  <tr>
                    <td>
                      <div style="font-weight:700;">${escapeHtml(s.name || 'Unnamed')}</div>
                      <div style="font-size:0.75rem;color:var(--adm-muted);">${escapeHtml(s.shift || 'Standard Shift')}</div>
                    </td>
                    <td><span class="adm-badge adm-badge-info">${escapeHtml(roleObj?.name || s.role || 'Cashier')}</span></td>
                    <td style="font-size:0.82rem;">${escapeHtml(storeObj?.name || 'All Assigned Stores')}</td>
                    <td style="font-size:0.82rem;">
                      <div>${escapeHtml(s.phone || '—')}</div>
                      <div style="color:var(--adm-muted);">${escapeHtml(s.email || '—')}</div>
                    </td>
                    <td>
                      <span class="adm-badge ${hasPin ? 'adm-badge-success' : 'adm-badge-secondary'}">${hasPin ? 'PIN Set' : 'Not Set'}</span>
                    </td>
                    <td>
                      <button class="adm-btn adm-btn-outline adm-btn-sm ent-emp-toggle-status" data-id="${escapeHtml(s.id)}" data-next="${onDuty ? 'off_duty' : 'on_duty'}">
                        ${onDuty ? 'Active' : 'Inactive'}
                      </button>
                    </td>
                    <td style="text-align:right;white-space:nowrap;">
                      <button class="adm-btn adm-btn-outline adm-btn-sm ent-emp-pin-btn" data-id="${escapeHtml(s.id)}" data-name="${escapeHtml(s.name || '')}">Set PIN</button>
                      <button class="adm-btn adm-btn-outline adm-btn-sm ent-emp-edit-btn" data-id="${escapeHtml(s.id)}">Edit</button>
                      <button class="adm-btn adm-btn-danger adm-btn-sm ent-emp-del-btn" data-id="${escapeHtml(s.id)}">Delete</button>
                    </td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
        <div id="ent-emp-pager" style="padding:12px 16px;"></div>
      </div>
    `;

    empPager.renderControls(document.getElementById('ent-emp-pager'), () => draw());

    document.getElementById('ent-emp-search')?.addEventListener('input', (e) => {
      search = e.target.value;
      empPager.setPage(1);
      draw();
    });
    document.getElementById('ent-add-employee-btn')?.addEventListener('click', () => openEmployeeEditorModal(null, () => renderEnterpriseEmployeesPanel('list')));
    host.querySelectorAll('.ent-emp-edit-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const target = staff.find(x => String(x.id) === String(btn.dataset.id));
        openEmployeeEditorModal(target, () => renderEnterpriseEmployeesPanel('list'));
      });
    });
    host.querySelectorAll('.ent-emp-pin-btn').forEach(btn => {
      btn.addEventListener('click', () => openSetPinModal(btn.dataset.id, btn.dataset.name, () => renderEnterpriseEmployeesPanel('list')));
    });
    host.querySelectorAll('.ent-emp-toggle-status').forEach(btn => {
      btn.addEventListener('click', async () => {
        await toggleStaffStatusInDB(btn.dataset.id, btn.dataset.next);
        await renderEnterpriseEmployeesPanel('list');
      });
    });
    host.querySelectorAll('.ent-emp-del-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (!confirm('Remove this employee from staff directory?')) return;
        await deleteStaffMemberFromDB(btn.dataset.id);
        await renderEnterpriseEmployeesPanel('list');
      });
    });
  };

  draw();
}

function openEmployeeEditorModal(emp, onSaved) {
  const modal = document.getElementById('ent-generic-modal');
  const titleEl = document.getElementById('ent-generic-modal-title');
  const bodyEl = document.getElementById('ent-generic-modal-body');
  if (!modal || !bodyEl) return;

  const isEdit = Boolean(emp);
  const stores = posState.getStores() || [];
  titleEl.textContent = isEdit ? `Edit Employee: ${emp.name}` : 'Add Employee';

  bodyEl.innerHTML = `
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
      <div>
        <label class="adm-label">Full Name *</label>
        <input id="emp-f-name" class="adm-input" value="${escapeHtml(emp?.name || '')}" placeholder="e.g. Imran Ansari" />
      </div>
      <div>
        <label class="adm-label">Role *</label>
        <select id="emp-f-role" class="adm-input">
          ${cachedRoles.length > 0
            ? cachedRoles.map(r => `<option value="${escapeHtml(r.id)}" data-rname="${escapeHtml(r.name)}" ${emp?.role_id === r.id || String(emp?.role || '').toLowerCase() === r.name.toLowerCase() ? 'selected' : ''}>${escapeHtml(r.name)}</option>`).join('')
            : ['Owner', 'Administrator', 'Manager', 'Cashier', 'Waiter', 'Delivery Partner'].map(r => `<option value="${r}" ${String(emp?.role || '').toLowerCase() === r.toLowerCase() ? 'selected' : ''}>${r}</option>`).join('')
          }
        </select>
      </div>
      <div>
        <label class="adm-label">Email *</label>
        <input id="emp-f-email" type="email" class="adm-input" value="${escapeHtml(emp?.email || '')}" placeholder="staff@limrarestaurant.com" />
      </div>
      <div>
        <label class="adm-label">Phone</label>
        <input id="emp-f-phone" class="adm-input" value="${escapeHtml(emp?.phone || '')}" placeholder="+91 98..." />
      </div>
      <div>
        <label class="adm-label">Primary Store</label>
        <select id="emp-f-store" class="adm-input">
          <option value="">All Stores</option>
          ${stores.map(st => `<option value="${escapeHtml(st.id)}" ${emp?.store_id === st.id ? 'selected' : ''}>${escapeHtml(st.name)}</option>`).join('')}
        </select>
      </div>
      <div>
        <label class="adm-label">${isEdit ? 'New 4–6 Digit POS PIN (Optional)' : 'POS PIN (4–6 digits, Optional)'}</label>
        <input id="emp-f-pin" type="password" inputmode="numeric" maxlength="6" class="adm-input" placeholder="e.g. 1234" />
      </div>
      <div style="grid-column:span 2;">
        <label class="adm-label">Shift / Notes</label>
        <input id="emp-f-notes" class="adm-input" value="${escapeHtml(emp?.notes || '')}" placeholder="e.g. Evening billing counter" />
      </div>
    </div>
    <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:18px;">
      <button class="adm-btn adm-btn-outline" id="emp-f-cancel">Cancel</button>
      <button class="adm-btn adm-btn-primary" id="emp-f-save">${isEdit ? 'Save Changes' : 'Create Employee'}</button>
    </div>
  `;

  modal.style.display = 'flex';
  document.getElementById('emp-f-cancel').onclick = () => { modal.style.display = 'none'; };
  document.getElementById('ent-generic-modal-close').onclick = () => { modal.style.display = 'none'; };
  document.getElementById('emp-f-save').onclick = async () => {
    const name = document.getElementById('emp-f-name').value.trim();
    const email = document.getElementById('emp-f-email').value.trim().toLowerCase();
    const phone = document.getElementById('emp-f-phone').value.trim();
    const roleSel = document.getElementById('emp-f-role');
    const roleVal = roleSel.value;
    const roleOpt = roleSel.options[roleSel.selectedIndex];
    const roleName = roleOpt?.dataset?.rname || roleVal;
    const storeId = document.getElementById('emp-f-store').value || null;
    const pin = document.getElementById('emp-f-pin').value.trim();
    const notes = document.getElementById('emp-f-notes').value.trim();

    if (!name || !email) return notify('Name and email are required.', 'warning');
    if (pin && !/^\d{4,6}$/.test(pin)) return notify('POS PIN must be 4 to 6 numeric digits.', 'warning');

    try {
      const payload = {
        name,
        email,
        phone: phone || null,
        role: normalizeStaffRole(roleName),
        role_id: cachedRoles.some(r => r.id === roleVal) ? roleVal : null,
        store_id: storeId,
        notes: notes || null,
        is_active: true,
        updated_at: new Date().toISOString()
      };
      let staffId = emp?.id;
      if (isEdit && staffId && !String(staffId).startsWith('st-')) {
        const { error } = await insforge.from('admin_users').update(payload).eq('id', staffId);
        if (error) throw error;
      } else {
        const { data, error } = await insforge.from('admin_users').insert(payload).select('id').single();
        if (error) throw error;
        staffId = data?.id;
      }

      if (pin && staffId) {
        const { error: pinErr } = await insforge.rpc('set_staff_pin', { p_staff_id: staffId, p_pin: pin });
        if (pinErr) throw pinErr;
      }

      modal.style.display = 'none';
      notify('Employee saved.', 'success');
      if (onSaved) onSaved();
    } catch (err) {
      notify(err?.message || 'Failed to save employee.', 'error');
    }
  };
}

function openSetPinModal(staffId, staffName, onDone) {
  const modal = document.getElementById('ent-generic-modal');
  const titleEl = document.getElementById('ent-generic-modal-title');
  const bodyEl = document.getElementById('ent-generic-modal-body');
  if (!modal || !bodyEl) return;

  titleEl.textContent = `Set POS PIN — ${staffName || 'Employee'}`;
  bodyEl.innerHTML = `
    <p style="font-size:0.85rem;color:var(--adm-muted);margin-bottom:12px;">Enter a 4 to 6 digit numeric PIN for quick terminal switching & manager overrides.</p>
    <input id="ent-set-pin-input" type="password" inputmode="numeric" maxlength="6" class="adm-input" placeholder="••••" style="font-size:1.3rem;letter-spacing:0.3em;text-align:center;" />
    <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:16px;">
      <button class="adm-btn adm-btn-outline" id="ent-set-pin-cancel">Cancel</button>
      <button class="adm-btn adm-btn-primary" id="ent-set-pin-save">Save PIN</button>
    </div>
  `;
  modal.style.display = 'flex';
  document.getElementById('ent-set-pin-cancel').onclick = () => { modal.style.display = 'none'; };
  document.getElementById('ent-generic-modal-close').onclick = () => { modal.style.display = 'none'; };
  document.getElementById('ent-set-pin-save').onclick = async () => {
    const pin = document.getElementById('ent-set-pin-input').value.trim();
    if (!/^\d{4,6}$/.test(pin)) return notify('PIN must be 4–6 digits.', 'warning');
    try {
      const { error } = await insforge.rpc('set_staff_pin', { p_staff_id: staffId, p_pin: pin });
      if (error) throw error;
      modal.style.display = 'none';
      notify('POS PIN updated.', 'success');
      if (onDone) onDone();
    } catch (err) {
      notify(err?.message || 'Failed to update PIN.', 'error');
    }
  };
}

// ── 2. ACCESS RIGHTS (DUAL-SCOPE RBAC MATRIX) ─────────────────────────
async function renderAccessRightsView(host, tabs) {
  host.innerHTML = `
    ${tabs}
    <div class="ent-card">
      <div class="ent-card-header">
        <div>
          <h3 class="ent-card-title">Roles & Granular Access Rights</h3>
          <p style="font-size:0.8rem;color:var(--adm-muted);margin:2px 0 0;">Configure separate permissions for POS App (PIN login) and Back-Office (Email/Password login).</p>
        </div>
      </div>
      <div class="ent-card-body" style="padding:0;overflow-x:auto;">
        <table class="adm-table" style="width:100%;">
          <thead>
            <tr>
              <th>Role</th>
              <th>Type</th>
              <th>POS Permissions</th>
              <th>Back-Office Permissions</th>
              <th style="text-align:right;">Actions</th>
            </tr>
          </thead>
          <tbody>
            ${cachedRoles.map(r => {
              const posCount = Object.values(r.pos_permissions || {}).filter(Boolean).length;
              const boCount = Object.values(r.backoffice_permissions || {}).filter(Boolean).length;
              return `
                <tr>
                  <td style="font-weight:700;">${escapeHtml(r.name)}</td>
                  <td><span class="adm-badge ${r.is_system ? 'adm-badge-secondary' : 'adm-badge-info'}">${r.is_system ? 'System' : 'Custom'}</span></td>
                  <td>${posCount} / ${POS_PERMISSIONS_DEF.length} enabled</td>
                  <td>${boCount} / ${BACKOFFICE_PERMISSIONS_DEF.length} enabled</td>
                  <td style="text-align:right;">
                    <button class="adm-btn adm-btn-outline adm-btn-sm ent-edit-role-btn" data-id="${escapeHtml(r.id)}">Edit Matrix</button>
                    ${!r.is_system ? `<button class="adm-btn adm-btn-danger adm-btn-sm ent-del-role-btn" data-id="${escapeHtml(r.id)}">Delete</button>` : ''}
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  document.getElementById('ent-add-role-btn')?.addEventListener('click', () => openRoleMatrixModal(null));
  host.querySelectorAll('.ent-edit-role-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const role = cachedRoles.find(r => r.id === btn.dataset.id);
      openRoleMatrixModal(role);
    });
  });
  host.querySelectorAll('.ent-del-role-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (!confirm('Delete this custom role?')) return;
      const { error } = await insforge.from('roles').delete().eq('id', btn.dataset.id);
      if (error) return notify(error.message, 'error');
      notify('Role deleted.', 'success');
      await renderEnterpriseEmployeesPanel('access-rights');
    });
  });
}

function openRoleMatrixModal(roleObj) {
  const modal = document.getElementById('ent-generic-modal');
  const titleEl = document.getElementById('ent-generic-modal-title');
  const bodyEl = document.getElementById('ent-generic-modal-body');
  if (!modal || !bodyEl) return;

  const isEdit = Boolean(roleObj);
  const defaults = getDefaultPermissionsForRole(roleObj?.name || 'cashier');
  const posPerms = { ...defaults.pos, ...(roleObj?.pos_permissions || {}) };
  const boPerms = { ...defaults.backoffice, ...(roleObj?.backoffice_permissions || {}) };

  titleEl.textContent = isEdit ? `Edit Role Matrix: ${roleObj.name}` : 'Create Custom Role (+ ADD ROLE)';
  bodyEl.innerHTML = `
    <div style="margin-bottom:14px;">
      <label class="adm-label">Role Name *</label>
      <input id="role-f-name" class="adm-input" value="${escapeHtml(roleObj?.name || '')}" ${roleObj?.is_system ? 'readonly' : ''} placeholder="e.g. Shift Supervisor" />
    </div>
    <div class="ent-rbac-grid">
      <div class="ent-card" style="margin:0;">
        <div class="ent-card-header"><h4 class="ent-card-title" style="font-size:0.9rem;">POS App Permissions (PIN Login)</h4></div>
        <div class="ent-card-body" style="max-height:320px;overflow-y:auto;">
          ${POS_PERMISSIONS_DEF.map(p => `
            <label class="ent-toggle-row" style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;padding:8px 0;border-bottom:1px solid var(--adm-border);cursor:pointer;">
              <div>
                <div style="font-size:0.84rem;font-weight:600;">${escapeHtml(p.label)}</div>
                <div style="font-size:0.74rem;color:var(--adm-muted);">${escapeHtml(p.hint)}</div>
              </div>
              <input type="checkbox" class="role-pos-chk" data-key="${p.key}" ${posPerms[p.key] ? 'checked' : ''} />
            </label>
          `).join('')}
        </div>
      </div>
      <div class="ent-card" style="margin:0;">
        <div class="ent-card-header"><h4 class="ent-card-title" style="font-size:0.9rem;">Back-Office Permissions (Email Login)</h4></div>
        <div class="ent-card-body" style="max-height:320px;overflow-y:auto;">
          ${BACKOFFICE_PERMISSIONS_DEF.map(p => `
            <label class="ent-toggle-row" style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;padding:8px 0;border-bottom:1px solid var(--adm-border);cursor:pointer;">
              <div>
                <div style="font-size:0.84rem;font-weight:600;">${escapeHtml(p.label)}</div>
                <div style="font-size:0.74rem;color:var(--adm-muted);">${escapeHtml(p.hint)}</div>
              </div>
              <input type="checkbox" class="role-bo-chk" data-key="${p.key}" ${boPerms[p.key] ? 'checked' : ''} />
            </label>
          `).join('')}
        </div>
      </div>
    </div>
    <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:16px;">
      <button class="adm-btn adm-btn-outline" id="role-f-cancel">Cancel</button>
      <button class="adm-btn adm-btn-primary" id="role-f-save">Save Role Permissions</button>
    </div>
  `;

  modal.style.display = 'flex';
  document.getElementById('role-f-cancel').onclick = () => { modal.style.display = 'none'; };
  document.getElementById('ent-generic-modal-close').onclick = () => { modal.style.display = 'none'; };
  document.getElementById('role-f-save').onclick = async () => {
    const name = document.getElementById('role-f-name').value.trim();
    if (!name) return notify('Role name is required.', 'warning');
    const nextPos = {};
    bodyEl.querySelectorAll('.role-pos-chk').forEach(chk => { nextPos[chk.dataset.key] = chk.checked; });
    const nextBo = {};
    bodyEl.querySelectorAll('.role-bo-chk').forEach(chk => { nextBo[chk.dataset.key] = chk.checked; });

    try {
      if (isEdit) {
        const { error } = await insforge.from('roles').update({
          name,
          pos_permissions: nextPos,
          backoffice_permissions: nextBo
        }).eq('id', roleObj.id);
        if (error) throw error;
      } else {
        const { error } = await insforge.from('roles').insert({
          name,
          is_system: false,
          pos_permissions: nextPos,
          backoffice_permissions: nextBo
        });
        if (error) throw error;
      }
      modal.style.display = 'none';
      notify('Role permissions saved.', 'success');
      await renderEnterpriseEmployeesPanel('access-rights');
    } catch (err) {
      notify(err?.message || 'Failed to save role.', 'error');
    }
  };
}

// ── 3. TIMECARDS & CLOCK IN/OUT ───────────────────────────────────────
const isUuidTc = (v) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v || ''));

async function renderTimecardsView(host, tabs, staff) {
  try {
    let q = insforge.from('timecards').select('*').order('clock_in', { ascending: false }).limit(200);
    const activeStore = posState.getActiveStoreId();
    if (activeStore && activeStore !== 'all' && isUuidTc(activeStore)) q = q.eq('store_id', activeStore);
    const { data, error } = await q;
    if (error) throw error;
    cachedTimecards = Array.isArray(data) ? data : [];
  } catch (err) {
    cachedTimecards = [];
  }

  const staffMap = new Map((staff || []).map(s => [String(s.id), s.name]));
  const draw = () => {
    tcPager.setTotal(cachedTimecards.length);
    const slice = tcPager.slice(cachedTimecards);
    host.innerHTML = `
      ${tabs}
      <div class="ent-card">
        <div class="ent-card-header">
          <h3 class="ent-card-title">Staff Timecards</h3>
          <span style="font-size:0.82rem;color:var(--adm-muted);">${cachedTimecards.length} recorded shifts</span>
        </div>
        <div class="ent-card-body" style="padding:0;overflow-x:auto;">
          <table class="adm-table" style="width:100%;">
            <thead>
              <tr>
                <th>Employee</th>
                <th>Clock In</th>
                <th>Clock Out</th>
                <th>Total Hours</th>
                <th>Notes</th>
                <th style="text-align:right;">Action</th>
              </tr>
            </thead>
            <tbody>
              ${slice.length === 0 ? `<tr><td colspan="6" style="text-align:center;padding:24px;color:var(--adm-muted);">No timecards logged yet. Click "Clock In / Out" above.</td></tr>` : slice.map(tc => `
                <tr>
                  <td style="font-weight:700;">${escapeHtml(staffMap.get(String(tc.staff_id)) || 'Staff Member')}</td>
                  <td>${tc.clock_in ? new Date(tc.clock_in).toLocaleString() : '—'}</td>
                  <td>${tc.clock_out ? new Date(tc.clock_out).toLocaleString() : '<span class="adm-badge adm-badge-success">Clocked In</span>'}</td>
                  <td style="font-weight:700;">${tc.total_minutes != null ? `${(Number(tc.total_minutes) / 60).toFixed(2)} hrs (${tc.total_minutes}m)` : 'Active'}</td>
                  <td style="font-size:0.82rem;color:var(--adm-muted);">${escapeHtml(tc.notes || '—')}</td>
                  <td style="text-align:right;">
                    ${!tc.clock_out ? `<button class="adm-btn adm-btn-danger adm-btn-sm ent-tc-out-btn" data-id="${escapeHtml(tc.id)}" data-in="${escapeHtml(tc.clock_in)}">Clock Out</button>` : '—'}
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
        <div id="ent-tc-pager" style="padding:12px 16px;"></div>
      </div>
    `;
    tcPager.renderControls(document.getElementById('ent-tc-pager'), () => draw());

    document.getElementById('ent-clock-toggle-btn')?.addEventListener('click', () => handleHeaderTimeclockClick(() => renderEnterpriseEmployeesPanel('timecards')));
    host.querySelectorAll('.ent-tc-out-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        await clockOutTimecard(btn.dataset.id, btn.dataset.in);
        await renderEnterpriseEmployeesPanel('timecards');
      });
    });
  };
  draw();
}

async function clockOutTimecard(id, clockIn) {
  const now = new Date();
  const totalMinutes = Math.max(1, Math.round((now - new Date(clockIn)) / 60000));
  const { error } = await insforge.from('timecards').update({
    clock_out: now.toISOString(),
    total_minutes: totalMinutes
  }).eq('id', id);
  if (error) return notify(error.message, 'error');
  activeTimecardRow = null;
  updateTimeclockBadge();
  notify(`Clocked out (${(totalMinutes / 60).toFixed(2)} hrs / ${totalMinutes} mins logged).`, 'success');
}

export async function hydrateTimeclockState() {
  try {
    const storeSettings = posState.getStoreSettings?.();
    if (typeof document !== 'undefined') {
      const btn = document.getElementById('header-timeclock-btn');
      if (btn && storeSettings) {
        btn.classList.toggle('adm-hidden', !storeSettings.time_clock_enabled);
      }
    }
    const user = posState.getCurrentUser();
    const staffList = await loadStaffMembersFromDB();
    const matched = staffList.find(s => String(s.email || '').toLowerCase() === String(user?.email || '').toLowerCase()) || staffList[0];
    if (!matched || String(matched.id).startsWith('st-') || !isUuidTc(matched.id)) {
      activeTimecardRow = null;
      updateTimeclockBadge();
      return null;
    }
    const { data: openRows } = await insforge
      .from('timecards')
      .select('*')
      .eq('staff_id', matched.id)
      .is('clock_out', null)
      .order('clock_in', { ascending: false })
      .limit(1);
    activeTimecardRow = Array.isArray(openRows) && openRows[0] ? openRows[0] : null;
    updateTimeclockBadge();
    return activeTimecardRow;
  } catch (err) {
    return null;
  }
}

export async function handleHeaderTimeclockClick(onUpdated = null) {
  const user = posState.getCurrentUser();
  const staffList = await loadStaffMembersFromDB();
  const matched = staffList.find(s => String(s.email || '').toLowerCase() === String(user?.email || '').toLowerCase()) || staffList[0];
  if (!matched || String(matched.id).startsWith('st-') || !isUuidTc(matched.id)) {
    return notify('Please select or create a DB employee with a valid ID before clocking in.', 'warning');
  }

  try {
    const { data: openRows } = await insforge
      .from('timecards')
      .select('*')
      .eq('staff_id', matched.id)
      .is('clock_out', null)
      .order('clock_in', { ascending: false })
      .limit(1);

    if (openRows && openRows.length > 0) {
      await clockOutTimecard(openRows[0].id, openRows[0].clock_in);
    } else {
      const activeSid = posState.getActiveStoreId();
      const storeId = (activeSid && activeSid !== 'all' && isUuidTc(activeSid)) ? activeSid : (isUuidTc(matched.store_id) ? matched.store_id : null);
      const { data: inserted, error } = await insforge.from('timecards').insert({
        store_id: storeId,
        staff_id: matched.id,
        clock_in: new Date().toISOString()
      }).select().single();
      if (error) throw error;
      activeTimecardRow = inserted;
      updateTimeclockBadge();
      notify(`${matched.name} clocked in.`, 'success');
    }
    if (onUpdated) onUpdated();
  } catch (err) {
    notify(err?.message || 'Timeclock operation failed.', 'error');
  }
}

export function updateTimeclockBadge() {
  if (typeof document === 'undefined') return;
  const lbl = document.getElementById('header-timeclock-label');
  const btn = document.getElementById('header-timeclock-btn');
  if (lbl) lbl.textContent = activeTimecardRow ? 'Clocked In' : 'Clock In';
  if (btn) btn.style.borderColor = activeTimecardRow ? '#10b981' : '';
}

// ── 4. POS PIN LOCK / SWITCH CASHIER / MANAGER OVERRIDE MODAL ─────────
export function openPinLockModal({ mode = 'switch', requiredPermission = null, onVerified = null, onSuccess = null } = {}) {
  const verifiedCb = onVerified || onSuccess;
  if (typeof document === 'undefined') return;
  const modal = document.getElementById('ent-pin-lock-modal');
  const titleEl = document.getElementById('ent-pin-modal-title');
  const subtitleEl = document.getElementById('ent-pin-modal-subtitle');
  const dotsEl = document.getElementById('ent-pin-dots');
  const keypadEl = document.getElementById('ent-pin-keypad');
  const errEl = document.getElementById('ent-pin-error');
  const closeBtn = document.getElementById('ent-pin-close-btn');
  if (!modal || !dotsEl || !keypadEl) return;

  let pin = '';
  titleEl.textContent = mode === 'override' ? 'Manager PIN Override Required' : 'Switch Cashier / POS PIN Lock';
  subtitleEl.textContent = mode === 'override'
    ? `Enter Manager/Owner PIN to authorize: ${requiredPermission || 'restricted action'}`
    : 'Enter your 4–6 digit employee POS PIN';
  errEl.style.display = 'none';
  errEl.textContent = '';

  const renderDots = () => {
    dotsEl.innerHTML = Array.from({ length: 6 }, (_, i) => `
      <span style="width:14px;height:14px;border-radius:50%;display:inline-block;border:2px solid #94a3b8;background:${i < pin.length ? '#f59e0b' : 'transparent'};"></span>
    `).join('');
  };

  const submitPin = async () => {
    if (pin.length < 4) {
      errEl.textContent = 'Enter at least 4 digits.';
      errEl.style.display = 'block';
      return;
    }
    try {
      const activeSid = posState.getActiveStoreId();
      const { data, error } = await insforge.rpc('verify_staff_pin', {
        p_pin: pin,
        p_store_id: (activeSid && activeSid !== 'all' && isUuidTc(activeSid)) ? activeSid : null
      });
      if (error) throw error;
      if (!data?.success || !data?.staff) {
        errEl.textContent = data?.error || 'Invalid PIN or inactive staff.';
        errEl.style.display = 'block';
        pin = '';
        renderDots();
        return;
      }

      const staffUser = data.staff;
      const perms = {
        pos: data.pos_permissions || {},
        backoffice: data.backoffice_permissions || {}
      };

      if (mode === 'override' && requiredPermission) {
        const fakeUser = { ...staffUser, role: staffUser.role_name || staffUser.role };
        const has = Boolean(perms.pos?.[requiredPermission] || perms.backoffice?.[requiredPermission] || normalizeStaffRole(fakeUser.role) === 'owner');
        if (!has) {
          errEl.textContent = `${staffUser.name} does not have permission: ${requiredPermission}`;
          errEl.style.display = 'block';
          pin = '';
          renderDots();
          return;
        }
        modal.style.display = 'none';
        notify(`Authorized by ${staffUser.name}`, 'success');
        if (verifiedCb) verifiedCb(staffUser, perms);
        return;
      }

      // Switch active POS operator
      posState.setCurrentUser({
        id: staffUser.user_id || staffUser.id,
        staff_id: staffUser.id,
        name: staffUser.name,
        email: staffUser.email,
        role: staffUser.role_name || staffUser.role,
        role_id: staffUser.role_id,
        store_id: staffUser.store_id
      });
      posState.setActiveStaffPermissions(perms);
      if (typeof window !== 'undefined') {
        window.currentAdminUser = posState.getCurrentUser();
      }
      const pinLbl = document.getElementById('header-pin-label');
      if (pinLbl) pinLbl.textContent = staffUser.name;
      applyStaffRoleUIRestrictions(posState.getCurrentUser());
      hydrateTimeclockState();
      modal.style.display = 'none';
      notify(`Switched POS operator to ${staffUser.name} (${staffUser.role_name || staffUser.role})`, 'success');
      if (onVerified) onVerified(staffUser, perms);
    } catch (err) {
      errEl.textContent = err?.message || 'PIN verification failed.';
      errEl.style.display = 'block';
    }
  };

  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'Clear', '0', 'Enter'];
  keypadEl.innerHTML = keys.map(k => `
    <button type="button" class="adm-btn ${k === 'Enter' ? 'adm-btn-primary' : 'adm-btn-outline'} ent-pin-key" data-key="${k}" style="height:48px;font-size:1.05rem;font-weight:700;">${k}</button>
  `).join('');

  keypadEl.querySelectorAll('.ent-pin-key').forEach(btn => {
    btn.addEventListener('click', () => {
      const k = btn.dataset.key;
      errEl.style.display = 'none';
      if (k === 'Clear') {
        pin = '';
        renderDots();
      } else if (k === 'Enter') {
        submitPin();
      } else if (pin.length < 6) {
        pin += k;
        renderDots();
      }
    });
  });

  if (closeBtn) closeBtn.onclick = () => { modal.style.display = 'none'; };
  renderDots();
  modal.style.display = 'flex';
}

export { canPermission };
