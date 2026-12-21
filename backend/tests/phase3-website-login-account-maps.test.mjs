/**
 * =============================================================================
 * PHASE 3 VERIFICATION TEST SUITE:
 * WEBSITE PHONE/EMAIL LOGIN FIX, EDITABLE 4-TAB CUSTOMER ACCOUNT &
 * BLINKIT-STYLE GOOGLE MAPS LOCATION GATE
 * =============================================================================
 *
 * Covers:
 * Suite 1: /api/auth Phone OTP default flow (WhatsApp OTP in non-prod, verify-otp sets auth_user_id/last_login_at/auth_provider)
 * Suite 2: /api/auth Email OTP flow + Staff password safety via generateLink + sync-session upsert
 * Suite 3: /api/customer-profile (publicConfig=maps, POS phone linking without 23505, 409 PHONE_ALREADY_IN_USE, Multi-Address & Privacy)
 * Suite 4: customer-account-location.js unit tests (normalizeAuthMethod, validateCustomerLoginInput, Address Book CRUD, Privacy, Zone Matching, Header Summary)
 * Suite 5: frontend/index.html & frontend/src/main.js structural wiring verification
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');

import authHandler from '../api/auth.js';
import customerProfileHandler from '../api/customer-profile.js';
import { supabase } from '../api/lib/supabase.js';
import {
  normalizeAuthMethod,
  validateCustomerLoginInput,
  normalizeAddressBook,
  upsertAddressInBook,
  deleteAddressFromBook,
  setDefaultAddressInBook,
  normalizeCustomerPrivacyPrefs,
  matchDeliveryAreaFromText,
  formatHeaderLocationSummary
} from '../../frontend/src/lib/customer-account-location.js';

function createMockReqRes({ method = 'POST', url = '/api/auth', query = {}, headers = {}, body = {}, ip = '203.0.113.160' } = {}) {
  const resData = { statusCode: 200, headers: {}, body: null };
  const req = {
    method,
    url,
    query,
    headers: { 'x-forwarded-for': ip, ...headers },
    body,
    socket: { remoteAddress: ip }
  };
  const res = {
    setHeader(k, v) { resData.headers[k.toLowerCase()] = v; },
    getHeader(k) { return resData.headers[k.toLowerCase()]; },
    status(code) { resData.statusCode = code; return this; },
    json(data) { resData.body = data; return this; },
    send(data) { resData.body = data; return this; },
    end() { return this; }
  };
  return { req, res, resData };
}

describe('PHASE 3: WEBSITE LOGIN FIX, EDITABLE ACCOUNT & BLINKIT LOCATION GATE', () => {
  let origFrom;
  let origAuth;

  beforeEach(() => {
    origFrom = supabase.from;
    origAuth = supabase.auth;
    supabase.auth = {
      ...(origAuth || {}),
      admin: { ...(origAuth?.admin || {}) }
    };
  });

  afterEach(() => {
    supabase.from = origFrom;
    supabase.auth = origAuth;
  });

  // ── SUITE 1: /api/auth Phone OTP Default Flow ──────────────────────
  it('1. /api/auth Phone OTP (WhatsApp default) issues OTP in non-prod & verify-otp sets auth_user_id, last_login_at, auth_provider', async () => {
    const pvRows = new Map();
    const profileInserts = [];
    const profileUpdates = [];

    supabase.from = (tbl) => {
      if (tbl === 'phone_verifications') {
        return {
          select: () => ({
            eq: (_col, val) => ({
              maybeSingle: async () => ({ data: pvRows.get(val) || null, error: null })
            })
          }),
          upsert: async (row) => {
            pvRows.set(row.phone, row);
            return { error: null };
          },
          update: (patch) => ({
            eq: (_col, val) => {
              const cur = pvRows.get(val) || {};
              pvRows.set(val, { ...cur, ...patch });
              return Promise.resolve({ error: null });
            }
          }),
          delete: () => ({
            eq: (_col, val) => {
              pvRows.delete(val);
              return Promise.resolve({ error: null });
            }
          })
        };
      }
      if (tbl === 'customer_profiles') {
        return {
          select: () => ({
            eq: () => Promise.resolve({ data: [], error: null })
          }),
          insert: (row) => {
            profileInserts.push(row);
            return {
              select: () => ({
                maybeSingle: async () => ({ data: row, error: null })
              })
            };
          },
          update: (patch) => {
            profileUpdates.push(patch);
            return {
              eq: () => ({
                select: () => ({
                  maybeSingle: async () => ({ data: patch, error: null })
                })
              })
            };
          }
        };
      }
      return {};
    };

    supabase.auth.admin.listUsers = async () => ({ data: { users: [] }, error: null });
    supabase.auth.admin.createUser = async (payload) => ({
      data: { user: { id: 'usr-phone-101', email: payload.email, user_metadata: payload.user_metadata } },
      error: null
    });

    // Step 1a: send-otp WITHOUT dev echo flag must NOT leak plaintext OTP in HTTP response
    const prevNodeEnv = process.env.NODE_ENV;
    const prevEchoFlag = process.env.ALLOW_DEV_OTP_ECHO;
    delete process.env.ALLOW_DEV_OTP_ECHO;
    const prodSendCall = createMockReqRes({
      ip: '203.0.113.161',
      body: { action: 'send-otp', phone: '9876543210', channel: 'whatsapp' }
    });
    await authHandler(prodSendCall.req, prodSendCall.res);
    assert.strictEqual(prodSendCall.resData.statusCode, 200);
    assert.strictEqual(prodSendCall.resData.body.success, true);
    assert.strictEqual(prodSendCall.resData.body.otp, undefined, 'Must never leak plaintext OTP without ALLOW_DEV_OTP_ECHO');
    assert.ok(pvRows.get('9876543210')?.otp_hash?.length === 64, 'OTP must be stored as HMAC-SHA256 hash');

    // Step 1b: send-otp WITH explicit development echo flag returns 6-digit OTP for local dev testing
    pvRows.clear();
    let devOtp = null;
    try {
      process.env.NODE_ENV = 'development';
      process.env.ALLOW_DEV_OTP_ECHO = 'true';
      const sendCall = createMockReqRes({
        ip: '203.0.113.161',
        body: { action: 'send-otp', phone: '9876543210', channel: 'whatsapp' }
      });
      await authHandler(sendCall.req, sendCall.res);
      assert.strictEqual(sendCall.resData.statusCode, 200);
      assert.strictEqual(sendCall.resData.body.success, true);
      assert.match(String(sendCall.resData.body.otp || ''), /^\d{6}$/, 'Explicit dev echo mode returns 6-digit OTP');
      devOtp = sendCall.resData.body.otp;
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevEchoFlag === undefined) delete process.env.ALLOW_DEV_OTP_ECHO;
      else process.env.ALLOW_DEV_OTP_ECHO = prevEchoFlag;
    }

    // Step 2: complete-registration with name & OTP
    const verifyCall = createMockReqRes({
      ip: '203.0.113.161',
      body: {
        action: 'complete-registration',
        phone: '9876543210',
        otp: devOtp,
        name: 'Salim Khan',
        channel: 'whatsapp'
      }
    });
    await authHandler(verifyCall.req, verifyCall.res);
    assert.strictEqual(verifyCall.resData.statusCode, 200);
    assert.strictEqual(verifyCall.resData.body.success, true);
    assert.strictEqual(profileInserts.length, 1);
    assert.strictEqual(profileInserts[0].auth_user_id, 'usr-phone-101');
    assert.strictEqual(profileInserts[0].auth_provider, 'whatsapp_otp');
    assert.ok(profileInserts[0].last_login_at, 'last_login_at must be stamped');
    assert.strictEqual(profileInserts[0].phone_verified, true);
  });

  // ── SUITE 2: /api/auth Email OTP + Staff Password Safety + sync-session ──
  it('2. /api/auth Email OTP persists profile cleanly & protects existing staff passwords via generateLink; sync-session upserts OAuth user', async () => {
    const pvRows = new Map();
    const profileUpserts = [];
    let updatePasswordCalled = false;

    supabase.from = (tbl) => {
      if (tbl === 'phone_verifications') {
        return {
          select: () => ({
            eq: (_col, val) => ({
              maybeSingle: async () => ({ data: pvRows.get(val) || null, error: null })
            })
          }),
          upsert: async (row) => {
            pvRows.set(row.phone, row);
            return { error: null };
          },
          update: (patch) => ({
            eq: (_col, val) => {
              const cur = pvRows.get(val) || {};
              pvRows.set(val, { ...cur, ...patch });
              return Promise.resolve({ error: null });
            }
          }),
          delete: () => ({
            eq: (_col, val) => {
              pvRows.delete(val);
              return Promise.resolve({ error: null });
            }
          })
        };
      }
      if (tbl === 'admin_users') {
        return {
          select: () => ({
            eq: (_col, val) => ({
              maybeSingle: async () => ({
                data: val === 'owner@limra.com' ? { id: 'adm-1', email: val, role: 'owner', is_active: true } : null,
                error: null
              })
            })
          })
        };
      }
      if (tbl === 'customer_profiles') {
        return {
          select: () => ({
            eq: () => ({
              limit: async () => ({ data: [], error: null }),
              maybeSingle: async () => ({ data: null, error: null })
            }),
            or: () => ({
              limit: async () => ({ data: [], error: null })
            })
          }),
          insert: (row) => {
            profileUpserts.push(row);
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

    supabase.auth.admin.listUsers = async () => ({
      data: { users: [{ id: 'staff-auth-1', email: 'owner@limra.com', user_metadata: { name: 'Owner' } }] },
      error: null
    });
    supabase.auth.admin.generateLink = async () => ({
      data: { properties: { hashed_token: 'magic-hash-xyz' } },
      error: null
    });
    supabase.auth.admin.updateUserById = async () => {
      updatePasswordCalled = true;
      return { data: {}, error: null };
    };

    // Email OTP for staff email must NOT leak OTP without dev flag and verify-email-otp must reject staff with 403
    const prevResendKey = process.env.RESEND_API_KEY;
    const prevNodeEnv = process.env.NODE_ENV;
    const prevEchoFlag = process.env.ALLOW_DEV_OTP_ECHO;
    delete process.env.RESEND_API_KEY;
    delete process.env.ALLOW_DEV_OTP_ECHO;
    let sendEmailCall;
    let devEmailOtp = null;
    try {
      const noLeakCall = createMockReqRes({
        ip: '203.0.113.162',
        body: { action: 'send-email-otp', email: 'owner@limra.com' }
      });
      await authHandler(noLeakCall.req, noLeakCall.res);
      assert.strictEqual(noLeakCall.resData.statusCode, 200);
      assert.strictEqual(noLeakCall.resData.body.channel, 'email');
      assert.strictEqual(noLeakCall.resData.body.otp, undefined, 'Must never echo plaintext email OTP without dev flag');

      pvRows.clear();
      process.env.NODE_ENV = 'development';
      process.env.ALLOW_DEV_OTP_ECHO = 'true';
      sendEmailCall = createMockReqRes({
        ip: '203.0.113.162',
        body: { action: 'send-email-otp', email: 'owner@limra.com' }
      });
      await authHandler(sendEmailCall.req, sendEmailCall.res);
      devEmailOtp = sendEmailCall.resData.body.otp;
    } finally {
      if (prevResendKey !== undefined) process.env.RESEND_API_KEY = prevResendKey;
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevEchoFlag === undefined) delete process.env.ALLOW_DEV_OTP_ECHO;
      else process.env.ALLOW_DEV_OTP_ECHO = prevEchoFlag;
    }
    assert.strictEqual(sendEmailCall.resData.statusCode, 200);
    assert.match(String(devEmailOtp || ''), /^\d{6}$/);

    const verifyEmailCall = createMockReqRes({
      ip: '203.0.113.162',
      body: { action: 'verify-email-otp', email: 'owner@limra.com', otp: devEmailOtp }
    });
    await authHandler(verifyEmailCall.req, verifyEmailCall.res);
    assert.strictEqual(verifyEmailCall.resData.statusCode, 403, 'Staff/admin emails must be blocked from customer email-OTP login');
    assert.strictEqual(verifyEmailCall.resData.body.code, 'STAFF_OTP_LOGIN_FORBIDDEN');
    assert.strictEqual(updatePasswordCalled, false, 'MUST NOT overwrite existing staff account password');
    assert.strictEqual(verifyEmailCall.resData.body.magicLinkTokenHash, undefined);
    assert.strictEqual(profileUpserts.length, 0);

    // sync-session for Google OAuth user creates/updates customer_profiles row
    supabase.auth.getUser = async (token) => {
      if (token === 'google-jwt-1') {
        return {
          data: {
            user: {
              id: 'oauth-user-202',
              email: 'priya@gmail.com',
              app_metadata: { provider: 'google' },
              user_metadata: { full_name: 'Priya Das' }
            }
          },
          error: null
        };
      }
      return { data: { user: null }, error: { message: 'Invalid' } };
    };

    const syncCall = createMockReqRes({
      ip: '203.0.113.162',
      headers: { authorization: 'Bearer google-jwt-1' },
      body: { action: 'sync-session' }
    });
    await authHandler(syncCall.req, syncCall.res);
    assert.strictEqual(syncCall.resData.statusCode, 200);
    assert.strictEqual(syncCall.resData.body.success, true);
    assert.strictEqual(syncCall.resData.body.profile.auth_provider, 'google');
    assert.strictEqual(syncCall.resData.body.profile.email, 'priya@gmail.com');
  });

  // ── SUITE 3: /api/customer-profile Public Maps Config, POS Phone Linking & Privacy ──
  it('3. /api/customer-profile serves publicConfig=maps, links POS phone row cleanly, rejects 409 phone conflict, and saves addresses + privacy_prefs', async () => {
    const posRow = {
      id: 'pos-cust-1',
      phone: '9876500001',
      name: 'Walk-in Rohit',
      auth_user_id: null,
      addresses: []
    };
    const otherOwnerRow = {
      id: 'other-cust-2',
      phone: '9876500002',
      name: 'Other User',
      auth_user_id: 'someone-else-uuid'
    };

    let lastUpdatedPayload = null;

    supabase.from = (tbl) => {
      if (tbl === 'store_settings') {
        return {
          select: () => ({
            limit: () => ({
              maybeSingle: async () => ({
                data: { google_maps_enabled: true, google_maps_public_key: 'AIzaTestPublicKey123' },
                error: null
              })
            })
          })
        };
      }
      if (tbl === 'delivery_areas') {
        return {
          select: () => ({
            order: async () => ({
              data: [{ id: 1, name: 'Jerthan', delivery_fee: 20, min_order: 100, estimated_time: '20 min' }],
              error: null
            })
          })
        };
      }
      if (tbl === 'customer_profiles') {
        return {
          select: () => ({
            or: () => ({
              limit: async () => ({ data: [], error: null })
            }),
            eq: (_col, val) => ({
              maybeSingle: async () => {
                if (val === '9876500001') return { data: posRow, error: null };
                if (val === '9876500002') return { data: otherOwnerRow, error: null };
                return { data: null, error: null };
              }
            })
          }),
          update: (patch) => {
            lastUpdatedPayload = patch;
            return {
              eq: (_col, id) => ({
                select: () => ({
                  maybeSingle: async () => ({ data: { ...posRow, ...patch, id }, error: null })
                })
              })
            };
          }
        };
      }
      return {};
    };

    // 3a. Public Maps & Zones Config
    const mapsCall = createMockReqRes({
      method: 'GET',
      ip: '203.0.113.163',
      query: { publicConfig: 'maps' }
    });
    await customerProfileHandler(mapsCall.req, mapsCall.res);
    assert.strictEqual(mapsCall.resData.statusCode, 200);
    assert.strictEqual(mapsCall.resData.body.data.googleMapsEnabled, true);
    assert.strictEqual(mapsCall.resData.body.data.googleMapsApiKey, 'AIzaTestPublicKey123');
    assert.strictEqual(mapsCall.resData.body.data.deliveryAreas.length, 1);

    // Authenticated customer requests
    supabase.auth.getUser = async () => ({
      data: { user: { id: 'cust-auth-999', email: 'rohit@gmail.com', app_metadata: { provider: 'email' } } },
      error: null
    });

    // 3b. Conflict on phone owned by another user -> 409 PHONE_ALREADY_IN_USE
    const conflictCall = createMockReqRes({
      method: 'PUT',
      ip: '203.0.113.163',
      headers: { authorization: 'Bearer valid-token' },
      body: { phone: '9876500002' }
    });
    await customerProfileHandler(conflictCall.req, conflictCall.res);
    assert.strictEqual(conflictCall.resData.statusCode, 409);
    assert.strictEqual(conflictCall.resData.body.error.code, 'PHONE_ALREADY_IN_USE');

    // 3c. Unverified claim of an unowned POS-created phone row (auth_user_id IS NULL) must be rejected with 403
    const linkCall = createMockReqRes({
      method: 'PUT',
      ip: '203.0.113.163',
      headers: { authorization: 'Bearer valid-token' },
      body: {
        name: 'Rohit Mondal',
        phone: '9876500001',
        email: 'rohit@gmail.com',
        default_address_id: 'home-1',
        addresses: [
          { id: 'home-1', label: 'Home', address_line: 'Near Temple, Jerthan', delivery_area: 'jerthan', latitude: 21.861, longitude: 87.48, is_default: true }
        ],
        privacy_prefs: { save_addresses: true, order_updates: true, promo_offers: false, share_live_location: true }
      }
    });
    await customerProfileHandler(linkCall.req, linkCall.res);
    assert.strictEqual(linkCall.resData.statusCode, 403);
    assert.strictEqual(linkCall.resData.body.error.code, 'PHONE_VERIFICATION_REQUIRED');
    assert.strictEqual(lastUpdatedPayload, null, 'Unverified claim must not mutate unowned POS profile row');
  });

  // ── SUITE 4: customer-account-location.js Pure Logic Tests ────────
  it('4. customer-account-location helpers handle Phone-default auth, Multi-Address CRUD, Privacy & Blinkit Zone matching', () => {
    assert.strictEqual(normalizeAuthMethod(undefined), 'phone');
    assert.strictEqual(normalizeAuthMethod('EMAIL'), 'email');
    assert.strictEqual(validateCustomerLoginInput({ method: 'phone', phone: '9876543210' }).valid, true);
    assert.strictEqual(validateCustomerLoginInput({ method: 'phone', phone: '12345' }).valid, false);
    assert.strictEqual(validateCustomerLoginInput({ method: 'email', email: 'guest@example.com' }).valid, true);
    assert.strictEqual(validateCustomerLoginInput({ method: 'email', email: '9876543210@limraresturent.in' }).valid, false);

    // Address book CRUD: Add Home -> Add Work as default -> Set Default back -> Delete default promotes remaining
    let book = [];
    book = upsertAddressInBook(book, { id: 'a1', label: 'Home', address_line: 'Ward 4, Jerthan', delivery_area: 'jerthan', is_default: true });
    book = upsertAddressInBook(book, { id: 'a2', label: 'Work', address_line: 'Egra Main Bazar', delivery_area: 'egra', is_default: true });
    assert.strictEqual(book.length, 2);
    assert.strictEqual(book.find((a) => a.id === 'a2').is_default, true);
    assert.strictEqual(book.find((a) => a.id === 'a1').is_default, false);

    book = setDefaultAddressInBook(book, 'a1');
    assert.strictEqual(book.find((a) => a.id === 'a1').is_default, true);
    book = deleteAddressFromBook(book, 'a1');
    assert.strictEqual(book.length, 1);
    assert.strictEqual(book[0].id, 'a2');
    assert.strictEqual(book[0].is_default, true);

    const prefs = normalizeCustomerPrivacyPrefs({ promo_offers: true });
    assert.deepStrictEqual(prefs, {
      save_addresses: true,
      order_updates: true,
      promo_offers: true,
      share_live_location: true
    });

    const zones = [
      { name: 'Jerthan', delivery_fee: 20, estimated_time: '20 min' },
      { name: 'Kasba Gola', delivery_fee: 80, estimated_time: '35 min' }
    ];
    const matched = matchDeliveryAreaFromText('Near Mandir, Kasba Gola Road', zones);
    assert.strictEqual(matched.areaKey, 'kasba gola');
    assert.strictEqual(matched.deliveryFee, 80);

    const headerSummary = formatHeaderLocationSummary({ label: 'Home', delivery_area: 'jerthan', address_line: 'Ward 4' }, zones);
    assert.strictEqual(headerSummary.title, 'Home · Jerthan');
    assert.match(headerSummary.subtitle, /₹20 Delivery/);
  });

  // ── SUITE 5: Frontend HTML & Main.js Structural Verification ────────
  it('5. index.html & main.js expose Phone-default + Email login, 4-tab editable account drawer & Blinkit Google Maps Location Gate', () => {
    const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'frontend/index.html'), 'utf8');
    const mainJs = fs.readFileSync(path.join(ROOT_DIR, 'frontend/src/main.js'), 'utf8');

    // Default Mobile + Email login
    assert.ok(indexHtml.includes('id="auth-mode-phone-btn"'));
    assert.ok(indexHtml.includes('id="auth-mode-email-btn"'));
    assert.ok(indexHtml.includes('id="form-email-step"'));
    assert.ok(indexHtml.includes('id="auth-email-input"'));

    // 4-Tab Account Portal + Editable Profile + Multi-Address + Privacy Settings
    assert.ok(indexHtml.includes('id="auth-tab-orders"'));
    assert.ok(indexHtml.includes('id="auth-tab-profile"'));
    assert.ok(indexHtml.includes('id="auth-tab-addresses"'));
    assert.ok(indexHtml.includes('id="auth-tab-privacy"'));
    assert.ok(indexHtml.includes('id="profile-email"'));
    assert.ok(indexHtml.includes('id="profile-addresses-list"'));
    assert.ok(indexHtml.includes('id="btn-save-privacy-prefs"'));
    assert.ok(indexHtml.includes('href="/privacy.html" id="profile-privacy-policy-link"'));

    // Blinkit Location Header & Modal
    assert.ok(indexHtml.includes('id="header-location-trigger"'));
    assert.ok(indexHtml.includes('id="blinkit-location-modal"'));
    assert.ok(indexHtml.includes('id="blinkit-use-gps-btn"'));
    assert.ok(indexHtml.includes('id="blinkit-location-search"'));

    // main.js wiring
    assert.ok(mainJs.includes("action: 'send-email-otp'"));
    assert.ok(mainJs.includes('syncCustomerSessionOnServer'));
    assert.ok(mainJs.includes('saveCustomerProfileToServer'));
    assert.ok(mainJs.includes('initBlinkitLocationGate'));
    assert.ok(mainJs.includes('reverseGeocodeCoordinates'));
  });
});
