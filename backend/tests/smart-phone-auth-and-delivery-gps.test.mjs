import "./test-env-guard.mjs";
import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

import authHandler, { clearInMemoryOtpStore } from "../api/auth.js";
import deliveryHandler, {
  clearStoredRiderLocations,
  getStoredRiderLocation
} from "../api/delivery.js";
import { supabase } from "../api/lib/supabase.js";

function createMockReqRes({
  method = "POST",
  url = "/",
  headers = {},
  body = {},
  query = {},
  user = null,
  role = null,
  staffId = null,
  ip = "203.0.113.200"
} = {}) {
  const resData = { statusCode: 200, headers: {}, body: null };
  const req = {
    method,
    url,
    headers: { "x-forwarded-for": ip, ...headers },
    body,
    query,
    socket: { remoteAddress: ip },
    ...(user ? { user } : {}),
    ...(role ? { role } : {}),
    ...(staffId ? { staffId } : {})
  };
  const res = {
    setHeader(k, v) {
      resData.headers[String(k).toLowerCase()] = v;
    },
    getHeader(k) {
      return resData.headers[String(k).toLowerCase()];
    },
    status(code) {
      resData.statusCode = code;
      return this;
    },
    json(data) {
      resData.body = data;
      return this;
    },
    send(data) {
      resData.body = data;
      return this;
    },
    end() {
      return this;
    }
  };
  return { req, res, resData };
}

describe("Smart Phone Auth (OTP + Password) & Delivery Accept + Live Rider GPS", () => {
  let origFrom;
  let origAuth;
  let origRpc;

  beforeEach(() => {
    origFrom = supabase.from;
    origAuth = supabase.auth;
    origRpc = supabase.rpc;
    supabase.auth = {
      ...(origAuth || {}),
      admin: { ...(origAuth?.admin || {}) }
    };
    clearInMemoryOtpStore();
    clearStoredRiderLocations();
  });

  afterEach(() => {
    supabase.from = origFrom;
    supabase.auth = origAuth;
    supabase.rpc = origRpc;
    clearInMemoryOtpStore();
    clearStoredRiderLocations();
  });

  it("1. /api/auth send-otp falls back to in-memory OTP store when phone_verifications DB errors & returns fallbackMode", async () => {
    supabase.from = (tbl) => {
      if (tbl === "phone_verifications") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: null, error: { code: "42501", message: "RLS denied" } })
            })
          }),
          upsert: async () => ({ error: { code: "42501", message: "RLS denied" } }),
          update: () => ({ eq: async () => ({ error: null }) }),
          delete: () => ({ eq: async () => ({ error: null }) })
        };
      }
      if (tbl === "customer_profiles") {
        let insertCalls = 0;
        return {
          select: () => ({
            eq: async () => ({ data: [], error: null })
          }),
          insert: (row) => {
            insertCalls++;
            // Simulate unmigrated DB rejecting auth_user_id on first try, succeeding once stripped!
            if ("auth_user_id" in row) {
              return {
                select: () => ({
                  maybeSingle: async () => ({
                    data: null,
                    error: { code: "PGRST204", message: "Could not find the 'auth_user_id' column of 'customer_profiles'" }
                  })
                })
              };
            }
            return {
              select: () => ({
                maybeSingle: async () => ({ data: row, error: null })
              })
            };
          }
        };
      }
      return {};
    };

    let capturedUpdatePayload = null;
    supabase.auth.admin.listUsers = async () => ({
      data: { users: [{ id: "u-9001", email: "9876501234@limraresturent.in", user_metadata: { name: "Arjun" } }] },
      error: null
    });
    supabase.auth.admin.updateUserById = async (_id, payload) => {
      capturedUpdatePayload = payload;
      return { data: { user: { id: "u-9001" } }, error: null };
    };
    supabase.auth.admin.generateLink = async () => ({
      data: { properties: { hashed_token: "ml_hash_9876501234" } },
      error: null
    });

    // Send OTP via SMS without gateway keys -> must return 200 with fallbackMode: true and NEVER leak plaintext otp by default
    const prevNodeEnv = process.env.NODE_ENV;
    const prevEchoFlag = process.env.ALLOW_DEV_OTP_ECHO;
    delete process.env.ALLOW_DEV_OTP_ECHO;
    const sendCallNoEcho = createMockReqRes({
      ip: "203.0.113.201",
      body: { action: "send-otp", phone: "9876501234", channel: "sms" }
    });
    await authHandler(sendCallNoEcho.req, sendCallNoEcho.res);
    assert.equal(sendCallNoEcho.resData.statusCode, 200);
    assert.equal(sendCallNoEcho.resData.body.success, true);
    assert.equal(sendCallNoEcho.resData.body.fallbackMode, true);
    assert.equal(sendCallNoEcho.resData.body.otp, undefined, "Must never leak plaintext OTP without ALLOW_DEV_OTP_ECHO");

    // In explicit development echo mode, verify-otp still works via in-memory fallback store
    clearInMemoryOtpStore();
    let devOtp = null;
    try {
      process.env.NODE_ENV = "development";
      process.env.ALLOW_DEV_OTP_ECHO = "true";
      const sendCall = createMockReqRes({
        ip: "203.0.113.201",
        body: { action: "send-otp", phone: "9876501234", channel: "sms" }
      });
      await authHandler(sendCall.req, sendCall.res);
      assert.equal(sendCall.resData.statusCode, 200);
      assert.equal(sendCall.resData.body.fallbackMode, true);
      assert.match(String(sendCall.resData.body.otp || ""), /^\d{6}$/);
      devOtp = sendCall.resData.body.otp;
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevEchoFlag === undefined) delete process.env.ALLOW_DEV_OTP_ECHO;
      else process.env.ALLOW_DEV_OTP_ECHO = prevEchoFlag;
    }

    // Verify OTP using in-memory fallback record -> must stamp email_confirm: true + return magicLinkTokenHash
    const verifyCall = createMockReqRes({
      ip: "203.0.113.201",
      body: {
        action: "verify-otp",
        phone: "9876501234",
        otp: devOtp,
        channel: "sms"
      }
    });
    await authHandler(verifyCall.req, verifyCall.res);
    assert.equal(verifyCall.resData.statusCode, 200);
    assert.equal(verifyCall.resData.body.success, true);
    assert.equal(capturedUpdatePayload.email_confirm, true, "updateUserById must always enforce email_confirm: true");
    assert.equal(verifyCall.resData.body.magicLinkTokenHash, "ml_hash_9876501234");
    assert.ok(verifyCall.resData.body.credentials?.token);
  });

  it("2. /api/auth phone-password-register and phone-password-login support Smart Mobile + Password flow", async () => {
    const authUsers = [];
    const profiles = [];

    supabase.from = (tbl) => {
      if (tbl === "customer_profiles") {
        return {
          select: () => ({
            eq: (_col, val) => Promise.resolve({ data: profiles.filter((p) => p.phone === val), error: null })
          }),
          insert: (row) => {
            profiles.push({ ...row });
            return {
              select: () => ({ maybeSingle: async () => ({ data: row, error: null }) })
            };
          },
          update: (patch) => ({
            eq: (_col, id) => {
              const target = profiles.find((p) => p.id === id);
              if (target) Object.assign(target, patch);
              return {
                select: () => ({ maybeSingle: async () => ({ data: target || patch, error: null }) })
              };
            }
          })
        };
      }
      return {};
    };

    supabase.auth.admin.listUsers = async () => ({ data: { users: authUsers }, error: null });
    supabase.auth.admin.createUser = async (payload) => {
      const user = {
        id: `usr-${authUsers.length + 1}`,
        email: payload.email,
        password: payload.password,
        email_confirm: payload.email_confirm,
        user_metadata: payload.user_metadata
      };
      authUsers.push(user);
      return { data: { user }, error: null };
    };
    supabase.auth.admin.generateLink = async ({ email }) => ({
      data: { properties: { hashed_token: `hash_${email}` } },
      error: null
    });
    supabase.auth.signInWithPassword = async ({ email, password }) => {
      const found = authUsers.find((u) => u.email === email && u.password === password);
      if (!found) return { data: { user: null }, error: { message: "Invalid login credentials" } };
      return { data: { user: found }, error: null };
    };

    // Short password rejected
    const badPwd = createMockReqRes({
      ip: "203.0.113.202",
      body: { action: "phone-password-register", phone: "9123456780", password: "123", name: "Neha" }
    });
    await authHandler(badPwd.req, badPwd.res);
    assert.equal(badPwd.resData.statusCode, 400);

    // Register with valid 10-digit phone + password
    const regCall = createMockReqRes({
      ip: "203.0.113.202",
      body: { action: "phone-password-register", phone: "9123456780", password: "secretPassword1", name: "Neha Roy" }
    });
    await authHandler(regCall.req, regCall.res);
    assert.equal(regCall.resData.statusCode, 200);
    assert.equal(regCall.resData.body.success, true);
    assert.equal(regCall.resData.body.profile.name, "Neha Roy");
    assert.equal(regCall.resData.body.credentials.email, "9123456780@limraresturent.in");
    assert.equal(regCall.resData.body.magicLinkTokenHash, "hash_9123456780@limraresturent.in");

    // Duplicate registration returns 409 ACCOUNT_EXISTS
    const dupReg = createMockReqRes({
      ip: "203.0.113.202",
      body: { action: "phone-password-register", phone: "9123456780", password: "secretPassword1" }
    });
    await authHandler(dupReg.req, dupReg.res);
    assert.equal(dupReg.resData.statusCode, 409);
    assert.equal(dupReg.resData.body.code, "ACCOUNT_EXISTS");

    // Wrong password returns 401
    const wrongLogin = createMockReqRes({
      ip: "203.0.113.202",
      body: { action: "phone-password-login", phone: "9123456780", password: "wrongPassword" }
    });
    await authHandler(wrongLogin.req, wrongLogin.res);
    assert.equal(wrongLogin.resData.statusCode, 401);
    assert.equal(wrongLogin.resData.body.code, "INVALID_CREDENTIALS");

    // Correct password succeeds with credentials + magicLinkTokenHash
    const okLogin = createMockReqRes({
      ip: "203.0.113.202",
      body: { action: "phone-password-login", phone: "9123456780", password: "secretPassword1" }
    });
    await authHandler(okLogin.req, okLogin.res);
    assert.equal(okLogin.resData.statusCode, 200);
    assert.equal(okLogin.resData.body.success, true);
    assert.equal(okLogin.resData.body.profile.name, "Neha Roy");
  });

  it("3. /api/delivery enables accept_order (schema-safe), shows unassigned orders to riders, and tracks live Rider GPS", async () => {
    const orders = [
      {
        id: "ord-unassigned",
        order_number: 5001,
        order_type: "delivery",
        status: "pending",
        customer_name: "Kiran",
        customer_phone: "9876543210",
        total_amount: 420,
        latitude: 21.899,
        longitude: 87.537,
        assigned_delivery_partner_id: null,
        delivery_status: null,
        created_at: new Date().toISOString()
      },
      {
        id: "ord-mine",
        order_number: 5002,
        order_type: "delivery",
        status: "confirmed",
        customer_name: "Meera",
        customer_phone: "9876543211",
        total_amount: 310,
        assigned_delivery_partner_id: "rider-A",
        delivery_status: "picked_up",
        created_at: new Date().toISOString()
      },
      {
        id: "ord-other-rider",
        order_number: 5003,
        order_type: "delivery",
        status: "confirmed",
        customer_name: "Other",
        customer_phone: "9876543212",
        total_amount: 200,
        assigned_delivery_partner_id: "rider-B",
        delivery_status: "accepted",
        created_at: new Date().toISOString()
      }
    ];

    supabase.from = (tbl) => {
      if (tbl === "orders") {
        return {
          select: () => ({
            eq: (_col, val) => ({
              order: () => ({
                limit: async () => ({ data: orders.filter((o) => o.order_type === val), error: null })
              }),
              maybeSingle: async () => ({ data: orders.find((o) => o.id === val) || null, error: null })
            })
          }),
          update: (patch) => ({
            eq: (_col, id) => {
              // Simulate unmigrated accepted_at column on first update attempt
              if ("accepted_at" in patch) {
                return {
                  select: () => ({
                    maybeSingle: async () => ({
                      data: null,
                      error: { code: "PGRST204", message: "Could not find the 'accepted_at' column of 'orders'" }
                    })
                  })
                };
              }
              const target = orders.find((o) => o.id === id);
              if (target) Object.assign(target, patch);
              return {
                select: () => ({
                  maybeSingle: async () => ({ data: target || null, error: null })
                })
              };
            }
          })
        };
      }
      if (tbl === "store_settings") {
        return {
          select: () => ({
            limit: async () => ({ data: null, error: { code: "PGRST205", message: "Table store_settings not found" } })
          })
        };
      }
      if (tbl === "printer_settings") {
        return {
          select: () => ({
            limit: async () => ({ data: [{ id: "default" }], error: null })
          })
        };
      }
      if (tbl === "admin_users") {
        return {
          select: () => ({
            ilike: () => ({
              order: async () => ({ data: [{ id: "rider-A", name: "Rider A", role: "delivery" }], error: null })
            })
          })
        };
      }
      return {};
    };

    // 1. Rider A updates live GPS coordinates
    const gpsCall = createMockReqRes({
      method: "POST",
      user: { id: "u-rider-A" },
      role: "delivery",
      staffId: "rider-A",
      body: { action: "update_rider_location", latitude: 21.895123, longitude: 87.531456, accuracy: 12, orderId: "ord-mine" }
    });
    await deliveryHandler(gpsCall.req, gpsCall.res);
    assert.equal(gpsCall.resData.statusCode, 200);
    assert.equal(gpsCall.resData.body.data.riderLocation.latitude, 21.895123);
    assert.equal(getStoredRiderLocation("rider-A").longitude, 87.531456);

    // Invalid coordinates rejected with 400
    const badGps = createMockReqRes({
      method: "POST",
      user: { id: "u-rider-A" },
      role: "delivery",
      staffId: "rider-A",
      body: { action: "update_rider_location", latitude: 999, longitude: 87.5 }
    });
    await deliveryHandler(badGps.req, badGps.res);
    assert.equal(badGps.resData.statusCode, 400);
    assert.equal(badGps.resData.body.error.code, "INVALID_COORDINATES");

    // 2. GET /api/delivery for Rider A returns BOTH assigned ('ord-mine') AND unassigned ('ord-unassigned'), NOT Rider B's order, PLUS riderLocation!
    const getRider = createMockReqRes({
      method: "GET",
      user: { id: "u-rider-A" },
      role: "delivery",
      staffId: "rider-A"
    });
    await deliveryHandler(getRider.req, getRider.res);
    assert.equal(getRider.resData.statusCode, 200);
    const visibleIds = getRider.resData.body.data.orders.map((o) => o.id);
    assert.ok(visibleIds.includes("ord-unassigned"), "Rider must see unassigned delivery orders to Accept");
    assert.ok(visibleIds.includes("ord-mine"), "Rider must see own assigned orders");
    assert.ok(!visibleIds.includes("ord-other-rider"), "Rider must NOT see orders assigned to another rider");
    assert.equal(getRider.resData.body.data.riderLocation.latitude, 21.895123);
    assert.equal(getRider.resData.body.data.summary.pendingAcceptCount, 1);

    // 3. Rider A accepts unassigned order (even when accepted_at column is unmigrated -> schema-safe retry succeeds!)
    const acceptCall = createMockReqRes({
      method: "POST",
      user: { id: "u-rider-A" },
      role: "delivery",
      staffId: "rider-A",
      body: { action: "accept_order", orderId: "ord-unassigned" }
    });
    await deliveryHandler(acceptCall.req, acceptCall.res);
    assert.equal(acceptCall.resData.statusCode, 200);
    assert.equal(acceptCall.resData.body.success, true);
    assert.equal(acceptCall.resData.body.data.order.status, "confirmed");
    assert.equal(acceptCall.resData.body.data.order.delivery_status, "accepted");
    assert.equal(acceptCall.resData.body.data.order.assigned_delivery_partner_id, "rider-A");

    // 4. Rider A cannot steal Rider B's already-accepted order -> 409 ALREADY_ASSIGNED
    const stealCall = createMockReqRes({
      method: "POST",
      user: { id: "u-rider-A" },
      role: "delivery",
      staffId: "rider-A",
      body: { action: "accept_order", orderId: "ord-other-rider" }
    });
    await deliveryHandler(stealCall.req, stealCall.res);
    assert.equal(stealCall.resData.statusCode, 409);
    assert.equal(stealCall.resData.body.error.code, "ALREADY_ASSIGNED");

    // 5. Admin GET /api/delivery degrades gracefully when store_settings returns PGRST205 and includes riderLocations
    const adminGet = createMockReqRes({
      method: "GET",
      user: { id: "u-admin" },
      role: "admin"
    });
    await deliveryHandler(adminGet.req, adminGet.res);
    assert.equal(adminGet.resData.statusCode, 200);
    assert.equal(adminGet.resData.body.data.riderLocations["rider-A"].latitude, 21.895123);
  });
});
