/**
 * =============================================================================
 * LIMRA RESTAURANT POS — CENTRAL DOMAIN STATE & EVENT BUS (pos/state.js)
 * =============================================================================
 * 
 * Provides:
 * 1. Normalized Orders & OrderItems indexes (O(1) Map lookups by ID/order_id).
 * 2. Shared application state store with accessor getters & setters.
 * 3. Type-safe Event Bus (posEvents) for decoupling domain events.
 * 4. Local cache persistence & sensitive data isolation on logout.
 */

// ── Constants ────────────────────────────────────────────────────────
export const POS_CART_DRAFT_KEY = 'limra_pos_cart_draft';

// ── Event Bus ────────────────────────────────────────────────────────
class PosEventBus {
  constructor() {
    this._listeners = new Map();
  }

  on(event, handler) {
    if (typeof handler !== 'function') return () => {};
    if (!this._listeners.has(event)) {
      this._listeners.set(event, new Set());
    }
    this._listeners.get(event).add(handler);
    return () => this.off(event, handler);
  }

  off(event, handler) {
    const handlers = this._listeners.get(event);
    if (handlers) {
      handlers.delete(handler);
      if (handlers.size === 0) {
        this._listeners.delete(event);
      }
    }
  }

  emit(event, data) {
    const handlers = this._listeners.get(event);
    if (!handlers) return;
    for (const handler of Array.from(handlers)) {
      try {
        handler(data);
      } catch (err) {
        console.error(`[PosEventBus] Error in listener for event "${event}":`, err);
      }
    }
  }

  clear() {
    this._listeners.clear();
  }
}

export const posEvents = new PosEventBus();

// ── Shared Application State ──────────────────────────────────────────
class PosStateStore {
  constructor() {
    this._orders = [];
    this._orderItems = [];
    this._bookings = [];
    this._adminPlaces = [];
    this._diningTables = [];
    this._adminCoupons = [];
    this._adminCombos = [];
    this._currentUser = null;
    this._selectedOrderId = null;
    this._ordersPage = 1;
    this._activeOrderTypeFilter = 'all';
    this._posCart = [];
    this._posOrderType = 'table';
    this._posEditingOrderId = null;
    this._posSelectedPlace = null;
    this._activePanelId = 'dashboard';
    this._activeSubRoute = '';
    this._activeStoreId = (typeof localStorage !== 'undefined' && localStorage.getItem('limra_active_store_id')) || 'all';
    this._stores = [];
    this._posDevices = [];
    this._storeSettings = null;
    this._paymentTypes = [];
    this._taxes = [];
    this._roles = [];
    this._activeShift = null;
    this._loyaltyConfig = { earn_percentage: 1.0, point_value_inr: 1.0, active: true };
    this._activeStaffPermissions = null;
    this._posDraftMeta = {};

    // Normalized Indexes for O(1) lookups
    this._ordersById = new Map();
    this._orderItemsByOrderId = new Map();

    // Hydrate active POS cart draft on startup so browser reload never drops unsaved billing
    this.loadPosCartDraft({ silent: true });
  }

  // ── Orders ──────────────────────────────────────────────────────────
  getOrders() {
    return this._orders;
  }

  setOrders(newOrders) {
    this._orders = Array.isArray(newOrders) ? newOrders : [];
    this._rebuildOrdersIndex();
    posEvents.emit('orders:updated', this._orders);
    return this._orders;
  }

  getOrderById(id) {
    if (!id) return null;
    return this._ordersById.get(String(id)) || null;
  }

  updateOrder(id, patch) {
    const existing = this.getOrderById(id);
    if (!existing) return null;
    Object.assign(existing, patch);
    this._ordersById.set(String(id), existing);
    posEvents.emit('order:updated', { id, order: existing });
    return existing;
  }

  addOrder(order) {
    if (!order || !order.id) return null;
    this._orders.unshift(order);
    this._ordersById.set(String(order.id), order);
    posEvents.emit('order:added', order);
    return order;
  }

  _rebuildOrdersIndex() {
    this._ordersById.clear();
    for (const o of this._orders) {
      if (o && o.id) {
        this._ordersById.set(String(o.id), o);
      }
    }
  }

  // ── Order Items ─────────────────────────────────────────────────────
  getOrderItems() {
    return this._orderItems;
  }

  setOrderItems(newItems) {
    this._orderItems = Array.isArray(newItems) ? newItems : [];
    this._rebuildOrderItemsIndex();
    posEvents.emit('order_items:updated', this._orderItems);
    return this._orderItems;
  }

  getOrderItemsByOrderId(orderId) {
    if (!orderId) return [];
    return this._orderItemsByOrderId.get(String(orderId)) || [];
  }

  addOrderItems(items) {
    if (!Array.isArray(items)) return;
    this._orderItems.push(...items);
    this._rebuildOrderItemsIndex();
    posEvents.emit('order_items:updated', this._orderItems);
  }

  replaceOrderItemsForOrder(orderId, newItems) {
    const strOrderId = String(orderId);
    this._orderItems = this._orderItems.filter(i => String(i.order_id) !== strOrderId);
    if (Array.isArray(newItems) && newItems.length > 0) {
      this._orderItems.push(...newItems);
    }
    this._rebuildOrderItemsIndex();
    posEvents.emit('order_items:updated', this._orderItems);
  }

  _rebuildOrderItemsIndex() {
    this._orderItemsByOrderId.clear();
    for (const item of this._orderItems) {
      if (!item || !item.order_id) continue;
      const key = String(item.order_id);
      if (!this._orderItemsByOrderId.has(key)) {
        this._orderItemsByOrderId.set(key, []);
      }
      this._orderItemsByOrderId.get(key).push(item);
    }
  }

  // ── Dining Tables ───────────────────────────────────────────────────
  getDiningTables() {
    return this._diningTables;
  }

  setDiningTables(tables) {
    this._diningTables = Array.isArray(tables) ? tables : [];
    posEvents.emit('tables:updated', this._diningTables);
    return this._diningTables;
  }

  getDiningTableByNumber(tableNumber) {
    if (!tableNumber) return null;
    const cleanNum = String(tableNumber).trim();
    return this._diningTables.find(t => String(t.number).trim() === cleanNum) || null;
  }

  // ── Workstation Cart & Reload-Safe Draft Persistence ────────────────
  getPosCart() {
    return this._posCart;
  }

  setPosCart(cart) {
    this._posCart = Array.isArray(cart) ? cart : [];
    this.persistPosCartDraft();
    posEvents.emit('cart:updated', this._posCart);
    return this._posCart;
  }

  clearPosCart() {
    this._posCart = [];
    this.clearPosCartDraft();
    posEvents.emit('cart:cleared');
    return this._posCart;
  }

  persistPosCartDraft(extraMeta = null) {
    try {
      if (extraMeta && typeof extraMeta === 'object') {
        this._posDraftMeta = { ...(this._posDraftMeta || {}), ...extraMeta };
      }
      if (typeof localStorage === 'undefined') return;
      const meta = this._posDraftMeta || {};
      const hasMetaContent = Boolean(
        (meta.customerName && String(meta.customerName).trim()) ||
        (meta.customerPhone && String(meta.customerPhone).trim()) ||
        (meta.notes && String(meta.notes).trim())
      );
      if ((!Array.isArray(this._posCart) || this._posCart.length === 0) && !this._posEditingOrderId && !hasMetaContent) {
        localStorage.removeItem(POS_CART_DRAFT_KEY);
        return;
      }
      const draft = {
        version: 1,
        cart: Array.isArray(this._posCart) ? this._posCart : [],
        orderType: this._posOrderType || 'table',
        editingOrderId: this._posEditingOrderId || null,
        selectedPlace: this._posSelectedPlace || null,
        meta,
        updatedAt: new Date().toISOString()
      };
      localStorage.setItem(POS_CART_DRAFT_KEY, JSON.stringify(draft));
    } catch (e) {
      console.warn('[PosState Draft Persist Warn]:', e);
    }
  }

  loadPosCartDraft(options = {}) {
    try {
      if (typeof localStorage === 'undefined') return null;
      const raw = localStorage.getItem(POS_CART_DRAFT_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return null;

      if (Array.isArray(parsed.cart)) {
        this._posCart = parsed.cart;
      }
      if (parsed.orderType) {
        this._posOrderType = parsed.orderType;
      }
      if (parsed.editingOrderId !== undefined) {
        this._posEditingOrderId = parsed.editingOrderId || null;
      }
      if (parsed.selectedPlace !== undefined) {
        this._posSelectedPlace = parsed.selectedPlace || null;
      }
      if (parsed.meta && typeof parsed.meta === 'object') {
        this._posDraftMeta = parsed.meta;
      }
      if (!options?.silent) {
        posEvents.emit('cart:updated', this._posCart);
      }
      return parsed;
    } catch (e) {
      console.warn('[PosState Load Draft Warn]:', e);
      return null;
    }
  }

  clearPosCartDraft() {
    this._posDraftMeta = {};
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(POS_CART_DRAFT_KEY);
      }
    } catch (e) {}
  }

  // ── Session Context & UI State ──────────────────────────────────────
  getCurrentUser() {
    return this._currentUser;
  }

  setCurrentUser(user) {
    this._currentUser = user;
    posEvents.emit('user:changed', user);
  }

  getSelectedOrderId() {
    return this._selectedOrderId;
  }

  setSelectedOrderId(orderId) {
    this._selectedOrderId = orderId;
    posEvents.emit('order:selected', orderId);
  }

  getPosOrderType() {
    return this._posOrderType;
  }

  setPosOrderType(orderType) {
    this._posOrderType = orderType;
    this.persistPosCartDraft();
    posEvents.emit('ordertype:changed', orderType);
  }

  getPosEditingOrderId() {
    return this._posEditingOrderId;
  }

  setPosEditingOrderId(orderId) {
    this._posEditingOrderId = orderId;
    this.persistPosCartDraft();
  }

  getPosSelectedPlace() {
    return this._posSelectedPlace;
  }

  setPosSelectedPlace(place) {
    this._posSelectedPlace = place;
    this.persistPosCartDraft();
  }

  getBookings() {
    return this._bookings;
  }

  setBookings(bookings) {
    this._bookings = Array.isArray(bookings) ? bookings : [];
    posEvents.emit('bookings:updated', this._bookings);
  }

  getAdminPlaces() {
    return this._adminPlaces;
  }

  setAdminPlaces(places) {
    this._adminPlaces = Array.isArray(places) ? places : [];
    posEvents.emit('places:updated', this._adminPlaces);
  }

  getAdminCoupons() {
    return this._adminCoupons;
  }

  setAdminCoupons(coupons) {
    this._adminCoupons = Array.isArray(coupons) ? coupons : [];
    posEvents.emit('coupons:updated', this._adminCoupons);
  }

  getAdminCombos() {
    return this._adminCombos;
  }

  setAdminCombos(combos) {
    this._adminCombos = Array.isArray(combos) ? combos : [];
    posEvents.emit('combos:updated', this._adminCombos);
  }

  getActivePanelId() {
    return this._activePanelId;
  }

  setActivePanelId(panelId) {
    this._activePanelId = panelId;
    posEvents.emit('panel:switched', panelId);
  }

  // ── Enterprise Multi-Store, Settings, RBAC & Shift Context ──────────
  getActiveStoreId() {
    return this._activeStoreId || 'all';
  }

  setActiveStoreId(storeId) {
    const next = storeId || 'all';
    const changed = this._activeStoreId !== next;
    this._activeStoreId = next;
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('limra_active_store_id', next);
      }
    } catch (e) {}
    if (changed) {
      posEvents.emit('store:changed', next);
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        try {
          window.dispatchEvent(new CustomEvent('limra:store-changed', { detail: { storeId: next } }));
        } catch (e) {}
      }
    }
    return next;
  }

  getStores() { return this._stores; }
  setStores(stores) {
    this._stores = Array.isArray(stores) ? stores : [];
    posEvents.emit('stores:updated', this._stores);
    return this._stores;
  }

  getPosDevices() { return this._posDevices; }
  setPosDevices(devices) {
    this._posDevices = Array.isArray(devices) ? devices : [];
    posEvents.emit('devices:updated', this._posDevices);
    return this._posDevices;
  }

  getStoreSettings() { return this._storeSettings; }
  setStoreSettings(settings) {
    this._storeSettings = settings || null;
    posEvents.emit('settings:updated', this._storeSettings);
    return this._storeSettings;
  }

  getPaymentTypes() { return this._paymentTypes; }
  setPaymentTypes(types) {
    this._paymentTypes = Array.isArray(types) ? types : [];
    posEvents.emit('payment_types:updated', this._paymentTypes);
    return this._paymentTypes;
  }

  getTaxes() { return this._taxes; }
  setTaxes(taxes) {
    this._taxes = Array.isArray(taxes) ? taxes : [];
    posEvents.emit('taxes:updated', this._taxes);
    return this._taxes;
  }

  getRoles() { return this._roles; }
  setRoles(roles) {
    this._roles = Array.isArray(roles) ? roles : [];
    posEvents.emit('roles:updated', this._roles);
    return this._roles;
  }

  getActiveShift() { return this._activeShift; }
  setActiveShift(shift) {
    this._activeShift = shift || null;
    posEvents.emit('shift:changed', this._activeShift);
    return this._activeShift;
  }

  getLoyaltyConfig() { return this._loyaltyConfig; }
  setLoyaltyConfig(cfg) {
    this._loyaltyConfig = cfg || { earn_percentage: 1.0, point_value_inr: 1.0, active: true };
    posEvents.emit('loyalty:updated', this._loyaltyConfig);
    return this._loyaltyConfig;
  }

  getActiveStaffPermissions() { return this._activeStaffPermissions; }
  setActiveStaffPermissions(perms) {
    this._activeStaffPermissions = perms || null;
    posEvents.emit('permissions:updated', this._activeStaffPermissions);
    return this._activeStaffPermissions;
  }

  // ── Cache Persistence ───────────────────────────────────────────────
  persistOrdersCache() {
    try {
      if (typeof localStorage === 'undefined') return;
      if (Array.isArray(this._orders)) {
        localStorage.setItem('limra_cached_orders', JSON.stringify(this._orders.slice(0, 150)));
      }
      if (Array.isArray(this._orderItems)) {
        localStorage.setItem('limra_cached_order_items', JSON.stringify(this._orderItems.slice(0, 500)));
      }
    } catch (e) {
      console.warn('[PosState Cache Warn]:', e);
    }
  }

  loadCachedOrders() {
    try {
      if (typeof localStorage === 'undefined') return { orders: [], orderItems: [] };
      const rawOrders = localStorage.getItem('limra_cached_orders');
      const rawItems = localStorage.getItem('limra_cached_order_items');
      const cachedOrders = rawOrders ? JSON.parse(rawOrders) : [];
      const cachedItems = rawItems ? JSON.parse(rawItems) : [];
      if (Array.isArray(cachedOrders) && cachedOrders.length > 0) {
        this.setOrders(cachedOrders);
      }
      if (Array.isArray(cachedItems) && cachedItems.length > 0) {
        this.setOrderItems(cachedItems);
      }
      return {
        orders: Array.isArray(cachedOrders) ? cachedOrders : [],
        orderItems: Array.isArray(cachedItems) ? cachedItems : []
      };
    } catch (e) {
      console.warn('[PosState LoadCache Warn]:', e);
      return { orders: [], orderItems: [] };
    }
  }

  clearSensitiveUserData() {
    try {
      if (typeof localStorage === 'undefined') return;
      const keys = [
        'limra-customer-details',
        'limra_cached_orders',
        'limra_cached_order_items',
        'limra-cart',
        'limra_user_profile',
        'limra_dev_admin',
        POS_CART_DRAFT_KEY,
        'limra_cached_staff_identity'
      ];
      keys.forEach(k => {
        try { localStorage.removeItem(k); } catch (e) {}
      });
      this._orders = [];
      this._orderItems = [];
      this._posCart = [];
      this._posDraftMeta = {};
      this._ordersById.clear();
      this._orderItemsByOrderId.clear();
      posEvents.emit('state:cleared');
    } catch (e) {
      console.warn('[PosState ClearCache Warn]:', e);
    }
  }
}

export const posState = new PosStateStore();
