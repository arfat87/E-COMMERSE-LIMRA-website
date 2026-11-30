/**
 * =============================================================================
 * PHASE 2 VERIFICATION TEST SUITE:
 * OFFLINE BILLING RELOAD PERSISTENCE & FULL SERVICE WORKER BUNDLE PRECACHING
 * =============================================================================
 *
 * Verifies:
 * 1. Active POS cart draft persistence (posState & offlineSync) + logout purge
 * 2. IndexedDB queue hydration + orphaned 'syncing' -> 'pending' reload recovery
 * 3. Unlimited-age reconstruction (>2h, 24h+) of offline orders & items without duplication + financial safety
 * 4. Reference cache stale-if-offline fallback after TTL expiry vs fresh fetch when online
 * 5. Admin offline reload invariants (staff identity cache, UUID skip, draft wiring, no 2h cutoff)
 * 6. Service Worker sw-assets.json bundle precaching, query-agnostic fallback & strict API bypass
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');

const mockStore = new Map();
globalThis.localStorage = {
  getItem: (k) => (mockStore.has(k) ? mockStore.get(k) : null),
  setItem: (k, v) => mockStore.set(k, String(v)),
  removeItem: (k) => mockStore.delete(k),
  clear: () => mockStore.clear(),
  get length() { return mockStore.size; },
  key: (i) => Array.from(mockStore.keys())[i] || null
};

let mockOnline = true;
if (!globalThis.navigator) {
  globalThis.navigator = {};
}
Object.defineProperty(globalThis.navigator, 'onLine', {
  get: () => mockOnline,
  set: (v) => { mockOnline = v; },
  configurable: true
});

if (!globalThis.document) {
  globalThis.document = {
    getElementById: () => null
  };
}

if (!globalThis.window) {
  globalThis.window = {
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => {}
  };
}

const { offlineSync, QUEUE_KEYS, POS_MUTATION_TYPES, POS_DRAFT_KEY } = await import('../../frontend/src/lib/offline-sync.js');
const { posState, POS_CART_DRAFT_KEY } = await import('../../frontend/src/pos/state.js');
const {
  getOrFetchRef,
  getCachedRef,
  getStaleCachedRef,
  invalidateAllRefCaches,
  setRefCache
} = await import('../../frontend/src/lib/reference-cache.js');

describe('PHASE 2: OFFLINE BILLING RELOAD FIX & SERVICE WORKER BUNDLE PRECACHING', () => {
  beforeEach(() => {
    mockStore.clear();
    invalidateAllRefCaches();
    mockOnline = true;
    offlineSync.isOnlineState = true;
    offlineSync.isSyncing = false;
    posState._posCart = [];
    posState._posOrderType = 'table';
    posState._posEditingOrderId = null;
    posState._posSelectedPlace = null;
    posState._posDraftMeta = {};
  });

  afterEach(() => {
    mockOnline = true;
    offlineSync.isOnlineState = true;
    offlineSync.isSyncing = false;
  });

  it('1. Active POS cart & form draft persists across reloads and clears on logout or reset', async () => {
    const sampleCart = [
      { id: 101, name: 'Chicken Biryani', price: 220, qty: 2, notes: 'Extra masala' },
      { id: 102, name: 'Butter Naan', price: 40, qty: 3, notes: '' }
    ];

    posState.setPosOrderType('delivery');
    posState.setPosSelectedPlace({ name: 'Ballygunge', charge: 30 });
    posState.setPosCart(sampleCart);

    offlineSync.savePosCartDraft({
      cart: sampleCart,
      orderType: 'delivery',
      selectedPlace: { name: 'Ballygunge', charge: 30 },
      customerName: 'Aarav Sen',
      customerPhone: '9876543210',
      deliveryFee: '30',
      discountPct: '10',
      notes: 'Ring bell',
      paymentMode: 'upi'
    });

    assert.ok(mockStore.has(POS_DRAFT_KEY), 'POS cart draft key must exist in localStorage');
    assert.strictEqual(POS_CART_DRAFT_KEY, POS_DRAFT_KEY);

    // Simulate reload: wipe RAM in posState and reload from localStorage / IDB
    posState._posCart = [];
    posState._posOrderType = 'table';
    posState._posSelectedPlace = null;

    const restoredFromOfflineSync = await offlineSync.restorePosCartDraftFromIDB();
    assert.ok(restoredFromOfflineSync, 'restorePosCartDraftFromIDB must return saved draft');
    assert.strictEqual(restoredFromOfflineSync.cart.length, 2);
    assert.strictEqual(restoredFromOfflineSync.orderType, 'delivery');
    assert.strictEqual(restoredFromOfflineSync.customerName, 'Aarav Sen');

    const restoredState = posState.loadPosCartDraft({ silent: true });
    assert.ok(restoredState);
    assert.strictEqual(posState.getPosCart().length, 2);
    assert.strictEqual(posState.getPosOrderType(), 'delivery');

    // Logout purge must clear sensitive draft & staff identity cache
    mockStore.set('limra_cached_staff_identity', JSON.stringify({ email: 'cashier@limra.com', is_active: true }));
    offlineSync.clearSensitiveUserData();
    assert.strictEqual(mockStore.has(POS_DRAFT_KEY), false, 'Logout must purge POS cart draft');
    assert.strictEqual(mockStore.has('limra_cached_staff_identity'), false, 'Logout must purge cached staff identity');
  });

  it('2. hydrateFromIndexedDB resets orphaned syncing jobs back to pending after mid-flight reload', async () => {
    const staleSyncingQueue = [
      {
        id: 'adm_orphan_1',
        idempotencyKey: 'idemp-orphan-1',
        type: POS_MUTATION_TYPES.ORDER_CREATE,
        status: 'syncing',
        attempts: 1,
        createdAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
        payload: { order: { id: 'offline-orphan-1', customer_name: 'Walk-in', total_amount: 180 }, items: [] }
      }
    ];
    mockStore.set(QUEUE_KEYS.ADMIN_MUTATIONS, JSON.stringify(staleSyncingQueue));

    const result = await offlineSync.hydrateFromIndexedDB();
    assert.strictEqual(result.resetOrphansCount, 1, 'Orphaned syncing job must be reset to pending on boot');

    const queueAfter = offlineSync.loadQueue(QUEUE_KEYS.ADMIN_MUTATIONS);
    assert.strictEqual(queueAfter[0].status, 'pending');
    assert.strictEqual(offlineSync.getPendingCounts().adminMutations, 1);
  });

  it('3. reconstructPendingOrdersFromQueue preserves >2h old offline bills/holds without duplicating items & preserves UNPAID safety', () => {
    const eightHoursAgo = new Date(Date.now() - 8 * 60 * 60 * 1000).toISOString();
    const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

    const offlineOrder1 = {
      id: 'offline-old-8h',
      order_number: 51,
      customer_name: 'Table 4 Guest',
      order_type: 'table',
      table_number: 4,
      total_amount: 440,
      status: 'hold',
      payment_status: 'unpaid',
      ticket_status: 'HOLD',
      created_at: eightHoursAgo
    };

    const offlineOrder2 = {
      id: 'offline-old-24h',
      order_number: 52,
      customer_name: 'Delivery Guest',
      order_type: 'delivery',
      total_amount: 320,
      status: 'confirmed',
      payment_status: 'unpaid',
      ticket_status: 'BILLED',
      created_at: twentyFourHoursAgo
    };

    offlineSync.enqueuePosOrderCreate({
      orderData: offlineOrder1,
      items: [
        { order_id: 'offline-old-8h', item_name: 'Mutton Biryani', quantity: 2, unit_price: 220, line_total: 440 }
      ],
      idempotencyKey: 'idemp-old-8h'
    });

    offlineSync.enqueuePosOrderCreate({
      orderData: offlineOrder2,
      items: [
        { order_id: 'offline-old-24h', item_name: 'Chicken Roll', quantity: 2, unit_price: 160, line_total: 320 }
      ],
      idempotencyKey: 'idemp-old-24h'
    });

    // Cashier also clicked settle offline on order2 (must stay unpaid until cloud confirms!)
    offlineSync.enqueuePosSettlement({
      orderId: 'offline-old-24h',
      paymentMethod: 'cash',
      idempotencyKey: 'idemp-settle-24h'
    });

    // Simulate first reload reconstruction
    const pass1 = offlineSync.reconstructPendingOrdersFromQueue([], []);
    assert.strictEqual(pass1.orders.length, 2, 'Must restore 8h and 24h old offline orders with zero 2h cutoff');
    assert.strictEqual(pass1.orderItems.length, 2, 'Must restore both orders items');

    const restored24h = pass1.orders.find((o) => o.id === 'offline-old-24h');
    assert.ok(restored24h, '24h offline order must exist');
    assert.strictEqual(restored24h.payment_status, 'unpaid', 'Offline settlement must keep payment_status unpaid');
    assert.strictEqual(restored24h._settlementPendingSync, true, 'Must flag _settlementPendingSync');
    assert.strictEqual(restored24h.ticket_status, 'BILLED');

    // Simulate second consecutive F5 reload on top of cached state: zero item duplication
    const pass2 = offlineSync.reconstructPendingOrdersFromQueue(pass1.orders, pass1.orderItems);
    assert.strictEqual(pass2.orders.length, 2);
    assert.strictEqual(pass2.orderItems.length, 2, 'Repeated reload reconstruction must NOT duplicate orderItems');
  });

  it('4. reference-cache keeps expired L2 entry for stale-if-offline fallback while refreshing normally when online', async () => {
    const expiredKey = 'combos';
    const cachedCombos = [{ id: 1, name: 'Family Biryani Combo', price: 499 }];
    // Seed an already-expired L2 cache entry (-10 seconds)
    setRefCache(expiredKey, cachedCombos, -10_000);

    // Normal TTL check still returns null (online mode fetches fresh)
    assert.strictEqual(getCachedRef(expiredKey), null, 'getCachedRef must respect TTL expiration');
    // Stale fallback still retains the entry
    const stale = getStaleCachedRef(expiredKey);
    assert.deepStrictEqual(stale, cachedCombos, 'getStaleCachedRef must recover expired L2 entry for offline reload');

    // Offline reload scenario: fetcher rejects due to no internet -> getOrFetchRef returns cached data instead of throwing
    mockOnline = false;
    const offlineRes = await getOrFetchRef(expiredKey, async () => {
      throw new TypeError('Failed to fetch');
    });
    assert.deepStrictEqual(offlineRes, cachedCombos, 'getOrFetchRef must return stale L2 cache when offline fetch fails');

    // Online reconnect scenario: fetcher succeeds -> fresh data returned
    mockOnline = true;
    const freshCombos = [{ id: 1, name: 'Updated Combo', price: 549 }];
    const onlineRes = await getOrFetchRef(expiredKey, async () => freshCombos);
    assert.deepStrictEqual(onlineRes, freshCombos, 'Online fetch must still refresh expired reference data');
  });

  it('5. admin.js, enterprise-catalog.js, and enterprise-settings.js enforce Phase 2 offline reload invariants', () => {
    const adminJs = fs.readFileSync(path.join(ROOT_DIR, 'frontend/src/admin.js'), 'utf8');
    const entCatalogJs = fs.readFileSync(path.join(ROOT_DIR, 'frontend/src/pos/enterprise-catalog.js'), 'utf8');
    const entSettingsJs = fs.readFileSync(path.join(ROOT_DIR, 'frontend/src/pos/enterprise-settings.js'), 'utf8');

    // 2h drop cutoff completely removed
    assert.strictEqual(adminJs.includes('maxPendingAge'), false, 'admin.js must NOT drop offline orders after 2 hours');
    assert.ok(adminJs.includes('reconstructPendingOrdersFromQueue'), 'admin.js must reconstruct offline orders/items on reload');
    assert.ok(adminJs.includes('hydrateFromIndexedDB'), 'admin.js must hydrate IndexedDB queues on boot');
    assert.ok(adminJs.includes('limra_cached_staff_identity'), 'admin.js must cache staff identity for offline auth continuity');
    assert.ok(adminJs.includes("id.startsWith('offline-') || id.startsWith('temp-')"), 'ensureOrderItemsLoaded must skip local non-UUID order IDs');
    assert.ok(adminJs.includes('persistActivePosWorkstationDraft') && adminJs.includes('restoreActivePosWorkstationDraft'), 'admin.js must autosave & restore active POS billing draft');
    assert.match(adminJs, /localStorage\.setItem\('limra_cached_orders'/);
    assert.match(adminJs, /localStorage\.getItem\('limra_cached_orders'\)/);

    // Enterprise catalog & store settings cached for offline reload
    assert.ok(entCatalogJs.includes('limra_cached_enterprise_catalog'), 'enterprise-catalog.js must persist/restore cached catalog');
    assert.ok(entSettingsJs.includes('limra_cached_enterprise_context'), 'enterprise-settings.js must persist/restore cached store context');
  });

  it('6. Service Worker (sw.js) & dist/sw-assets.json precache all Vite JS/CSS bundles, /admin-login.html, and enforce query fallback + API bypass', () => {
    const swPath = path.join(ROOT_DIR, 'frontend/public/sw.js');
    const distSwPath = path.join(ROOT_DIR, 'dist/sw.js');
    const distManifestPath = path.join(ROOT_DIR, 'dist/sw-assets.json');
    const adminLoginHtml = fs.readFileSync(path.join(ROOT_DIR, 'frontend/admin-login.html'), 'utf8');

    assert.ok(fs.existsSync(swPath), 'frontend/public/sw.js must exist');
    assert.ok(fs.existsSync(distSwPath), 'dist/sw.js must exist');
    assert.ok(fs.existsSync(distManifestPath), 'dist/sw-assets.json must be generated by vite build');

    const swSource = fs.readFileSync(swPath, 'utf8');
    const manifest = JSON.parse(fs.readFileSync(distManifestPath, 'utf8'));

    assert.ok(Array.isArray(manifest.assets) && manifest.assets.length > 5, 'sw-assets.json must list built shells and bundles');
    assert.ok(manifest.assets.includes('/admin-login.html'), 'sw-assets.json must include /admin-login.html');
    assert.ok(manifest.assets.some((a) => a.startsWith('/assets/') && a.endsWith('.js')), 'sw-assets.json must include hashed Vite JS chunks');
    assert.ok(manifest.assets.some((a) => a.startsWith('/assets/') && a.endsWith('.css')), 'sw-assets.json must include hashed Vite CSS bundles');

    assert.ok(swSource.includes('/sw-assets.json'), 'sw.js must precache /sw-assets.json bundle manifest');
    assert.ok(swSource.includes('/admin-login.html'), 'sw.js must precache /admin-login.html');
    assert.ok(swSource.includes('ignoreSearch: true'), 'sw.js must support query-agnostic URL fallback (e.g., ?t=1)');
    assert.ok(swSource.includes('CACHE_URLS'), 'sw.js must support CACHE_URLS warm-cache message');
    assert.ok(swSource.includes("url.pathname.startsWith('/api/')"), 'sw.js must bypass /api/ calls');
    assert.ok(swSource.includes("url.hostname.includes('supabase.co')"), 'sw.js must bypass Supabase calls');
    assert.ok(swSource.includes("url.hostname.includes('razorpay.com')"), 'sw.js must bypass Razorpay calls');
    assert.ok(adminLoginHtml.includes("serviceWorker.register('/sw.js')"), 'admin-login.html must register /sw.js');
  });
});
