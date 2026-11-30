import "./test-env-guard.mjs";
import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { supabase } from "../api/lib/supabase.js";
import rbacHandler from "../api/rbac.js";
import deliveryHandler from "../api/delivery.js";
import {
  resolvePortalKey,
  buildTableStates,
  mapsLink,
  nextDeliveryStep,
  KITCHEN_NEXT,
  TABLE_COUNT
} from "../../frontend/src/lib/portal-helpers.js";
import { TOGGLE_CATALOG } from "../../frontend/src/pos/master-access-control.js";
import { DEFAULT_ROLE_SECTION_TOGGLES } from "../api/lib/auth-middleware.js";

const read = (p) => fs.readFileSync(path.resolve(p), "utf8");

function mockReqRes({ method = "GET", body = {}, query = {}, user = null, role = null, staffId = null } = {}) {
  const req = {
    method,
    headers: {},
    body,
    query,
    ...(user ? { user } : {}),
    ...(role ? { role } : {}),
    ...(staffId ? { staffId } : {}),
    socket: { remoteAddress: "127.0.0.1" }
  };
  const out = { statusCode: 200, body: null };
  const res = {
    status(c) { out.statusCode = c; return this; },
    setHeader() { return this; },
    json(d) { out.body = d; return this; }
  };
  return { req, res, out };
}

const OWNER = { user: { id: "u-owner", email: "owner@limra.com" }, role: "owner", staffId: "s-owner" };

describe("PHASE 4: MASTER ADMIN CONTROLS & DEDICATED ROLE PORTALS", () => {
  let origFrom;
  let origAuth;
  let inserted;
  let deletedAuthUsers;

  beforeEach(() => {
    origFrom = supabase.from;
    origAuth = supabase.auth;
    inserted = [];
    deletedAuthUsers = [];
    supabase.auth = { ...(origAuth || {}), admin: { ...(origAuth?.admin || {}) } };
  });

  afterEach(() => {
    supabase.from = origFrom;
    supabase.auth = origAuth;
  });

  function mockStaffTables({ existingEmail = null, insertError = null } = {}) {
    supabase.auth.admin.createUser = async (p) => ({ data: { user: { id: "auth-new-1", email: p.email } }, error: null });
    supabase.auth.admin.deleteUser = async (id) => { deletedAuthUsers.push(id); return { error: null }; };
    supabase.from = (table) => {
      assert.equal(table, "admin_users");
      return {
        select() {
          return {
            eq: (_c, v) => ({ maybeSingle: async () => ({ data: v === existingEmail ? { id: "dup" } : null, error: null }) }),
            maybeSingle: async () => ({ data: null, error: null })
          };
        },
        insert(row) {
          inserted.push(row);
          return {
            select: () => ({
              maybeSingle: async () => insertError
                ? { data: null, error: insertError }
                : { data: { id: "staff-new-1", ...row }, error: null }
            })
          };
        }
      };
    };
  }

  it("1. POST /api/rbac create_staff: Owner creates a Delivery Partner with login + admin_users row and one-time temp password", async () => {
    mockStaffTables();
    const { req, res, out } = mockReqRes({
      method: "POST",
      ...OWNER,
      body: { action: "create_staff", name: "Ravi Rider", email: "Ravi@Limra.com", phone: "+91 98765-43210", role: "Delivery Partner" }
    });
    await rbacHandler(req, res);
    assert.equal(out.statusCode, 201, JSON.stringify(out.body));
    assert.equal(inserted.length, 1);
    assert.equal(inserted[0].email, "ravi@limra.com");
    assert.equal(inserted[0].role, "delivery");
    assert.equal(inserted[0].phone, "9876543210");
    assert.equal(inserted[0].user_id, "auth-new-1");
    assert.ok(out.body.data.temporaryPassword && out.body.data.temporaryPassword.length >= 12);
  });

  it("2. create_staff is locked to Owner/Admin, blocks privilege escalation, bad roles, duplicates & weak passwords", async () => {
    mockStaffTables({ existingEmail: "dup@limra.com" });
    const base = { action: "create_staff", name: "X", email: "x@limra.com", role: "cashier" };

    const asManager = mockReqRes({ method: "POST", user: { id: "m", email: "m@l.com" }, role: "manager", staffId: "s-m", body: base });
    await rbacHandler(asManager.req, asManager.res);
    assert.equal(asManager.out.statusCode, 403);

    const asCashier = mockReqRes({ method: "POST", user: { id: "c", email: "c@l.com" }, role: "cashier", staffId: "s-c", body: base });
    await rbacHandler(asCashier.req, asCashier.res);
    assert.equal(asCashier.out.statusCode, 403);

    const adminMintsOwner = mockReqRes({ method: "POST", user: { id: "a", email: "a@l.com" }, role: "admin", staffId: "s-a", body: { ...base, role: "owner" } });
    await rbacHandler(adminMintsOwner.req, adminMintsOwner.res);
    assert.equal(adminMintsOwner.out.statusCode, 403);

    const badRole = mockReqRes({ method: "POST", ...OWNER, body: { ...base, role: "superuser" } });
    await rbacHandler(badRole.req, badRole.res);
    assert.equal(badRole.out.statusCode, 400);
    assert.equal(badRole.out.body.error.code, "INVALID_ROLE");

    const dup = mockReqRes({ method: "POST", ...OWNER, body: { ...base, email: "dup@limra.com" } });
    await rbacHandler(dup.req, dup.res);
    assert.equal(dup.out.statusCode, 409);

    const weak = mockReqRes({ method: "POST", ...OWNER, body: { ...base, password: "short" } });
    await rbacHandler(weak.req, weak.res);
    assert.equal(weak.out.statusCode, 400);
    assert.equal(weak.out.body.error.code, "WEAK_PASSWORD");
    assert.equal(inserted.length, 0);
  });

  it("3. create_staff rolls back the auth user if the admin_users insert fails", async () => {
    mockStaffTables({ insertError: { message: "insert blew up" } });
    const { req, res, out } = mockReqRes({
      method: "POST",
      ...OWNER,
      body: { action: "create_staff", name: "Wally Waiter", email: "wally@limra.com", role: "waiter" }
    });
    await rbacHandler(req, res);
    assert.equal(out.statusCode, 500);
    assert.deepEqual(deletedAuthUsers, ["auth-new-1"]);
  });

  it("4. Cashier POS Billing toggle can never be turned OFF via role PATCH", async () => {
    let saved = null;
    supabase.from = () => ({
      update(payload) {
        saved = payload;
        return { eq: () => ({ select: () => ({ maybeSingle: async () => ({ data: { id: "r1", section_toggles: payload.section_toggles }, error: null }) }) }) };
      }
    });
    const { req, res, out } = mockReqRes({
      method: "PATCH",
      ...OWNER,
      body: { roleId: "r1", sectionToggles: { "cashier.pos_billing": false, "cashier.full_sales": true } }
    });
    await rbacHandler(req, res);
    assert.equal(out.statusCode, 200);
    assert.equal(saved.section_toggles["cashier.pos_billing"], true);
    assert.equal(saved.section_toggles["cashier.full_sales"], true);
  });

  it("5. /api/delivery blocks Accept/Reject for riders (auto-assigned, milestones only)", async () => {
    for (const status of ["accept", "accepted", "reject", "rejected"]) {
      const { req, res, out } = mockReqRes({
        method: "POST",
        user: { id: "u-rider", email: "r@l.com" },
        role: "delivery",
        staffId: "s-rider",
        body: { action: "update_status", orderId: "o1", status }
      });
      await deliveryHandler(req, res);
      assert.equal(out.statusCode, 400);
      assert.equal(out.body.error.code, "ACCEPT_REJECT_NOT_SUPPORTED");
    }
  });

  it("6. Portal helpers: URL→role, 19-table floor plan states, Maps deep links, delivery milestones", () => {
    assert.equal(resolvePortalKey("/cashier"), "cashier");
    assert.equal(resolvePortalKey("/waiter/"), "waiter");
    assert.equal(resolvePortalKey("/delivery"), "delivery");
    assert.equal(resolvePortalKey("/kitchen"), "kitchen");
    assert.equal(resolvePortalKey("/stock-user"), "data_user");
    assert.equal(resolvePortalKey("/portal.html", "?role=kitchen"), "kitchen");
    assert.equal(resolvePortalKey("/admin"), null);

    assert.equal(TABLE_COUNT, 19);
    const states = buildTableStates([
      { table_number: 3, status: "preparing", payment_status: "unpaid" },
      { table_number: 3, status: "ready", payment_status: "unpaid" },
      { table_number: 7, status: "delivered", payment_status: "paid" },
      { table_number: 25, status: "pending", payment_status: "unpaid" }
    ]);
    assert.equal(states.length, 19);
    assert.equal(states[2].state, "ready");
    assert.equal(states[2].orders.length, 2);
    assert.equal(states[6].state, "free");
    assert.equal(states.filter((s) => s.state !== "free").length, 1);

    assert.match(mapsLink({ latitude: 12.97, longitude: 77.59 }), /destination=12\.97,77\.59/);
    assert.match(mapsLink({ landmark: "Near City Mall" }), /query=Near%20City%20Mall/);
    assert.equal(mapsLink({}), null);

    assert.equal(nextDeliveryStep({}).status, "picked_up");
    assert.equal(nextDeliveryStep({ delivery_status: "picked_up" }).status, "out_for_delivery");
    assert.equal(nextDeliveryStep({ delivery_status: "out_for_delivery" }).status, "delivered");
    assert.equal(nextDeliveryStep({ delivery_status: "delivered" }), null);
    assert.equal(KITCHEN_NEXT.preparing, "ready");
  });

  it("7. Master Access toggle catalog covers every default toggle key (UI cannot drift from backend)", () => {
    for (const role of ["cashier", "waiter", "delivery", "kitchen", "data_user"]) {
      const uiKeys = new Set(TOGGLE_CATALOG[role].map((t) => t.key));
      for (const key of Object.keys(DEFAULT_ROLE_SECTION_TOGGLES[role])) {
        assert.ok(uiKeys.has(key), `${role}: ${key} missing from Master Access UI`);
      }
    }
    assert.equal(TOGGLE_CATALOG.cashier.find((t) => t.key === "cashier.pos_billing").locked, true);
  });

  it("8. Wiring: portal entry, Vite input, Vercel + Node server routes, admin tab & login role redirect", () => {
    const vite = read("frontend/vite.config.js");
    assert.match(vite, /portal:\s*path\.resolve\(__dirname, 'portal\.html'\)/);

    const vercel = JSON.parse(read("vercel.json"));
    for (const p of ["/cashier", "/waiter", "/delivery", "/kitchen", "/stock-user"]) {
      const rule = vercel.rewrites.find((r) => r.source === p);
      assert.ok(rule, `vercel rewrite for ${p}`);
      assert.equal(rule.destination, "/portal.html");
    }

    const server = read("backend/server.js");
    assert.match(server, /STAFF_PORTAL_PATHS/);
    assert.match(server, /"\/stock-user"/);

    assert.match(read("frontend/portal.html"), /src="\/src\/portal\.js"/);

    const portal = read("frontend/src/portal.js");
    assert.doesNotMatch(portal, /action:\s*['"]accept/i);
    assert.doesNotMatch(portal, /Reject/);
    assert.match(portal, /deliveryAction\('update_status'/);
    assert.match(portal, /deliveryAction\('collect_payment'/);

    const emp = read("frontend/src/pos/rbac-pin-timecards.js");
    assert.match(emp, /renderMasterAccessView/);
    assert.match(emp, /#\/employees\/master-access/);

    const login = read("frontend/src/admin-login.js");
    assert.match(login, /portalPathForRole/);
  });
});
