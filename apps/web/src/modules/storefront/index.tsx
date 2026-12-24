import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ChevronRight,
  Clock,
  CreditCard,
  LocateFixed,
  MapPin,
  Minus,
  Plus,
  QrCode,
  Search,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Store,
  Truck,
  User,
  X,
} from 'lucide-react';
import {
  calculateOrderBilling,
  CGST_RATE_PCT,
  computeDistanceDeliveryFee,
  computeHaversineKm,
  DEFAULT_DELIVERY_PRICING,
  DEFAULT_WEBSITE_MEDIA,
  EGRA_ORIGIN,
  evaluateDistanceMinimumOrder,
  formatBillAmount,
  formatRupee,
  normalizeDeliveryPricingConfig,
  normalizeWebsiteMedia,
  parseValidGpsPair,
  SAC_RESTAURANT_SERVICE,
  SGST_RATE_PCT,
} from '@limra/shared';
import { apiGet, apiPost } from '../../core/api-client.js';
import { onAuthStateChange, signOut } from '../../core/auth.js';
import type { ModuleRouteProps, OrderRecord } from '../../core/module-types.js';
import {
  enqueueMutation,
  flushOutbox,
  generateIdempotencyKey,
  getReferenceCache,
  loadCartDraft,
  recoverInflightOutbox,
  saveCartDraft,
  setReferenceCache,
} from '../../core/offline-db.js';
import { supabase } from '../../core/supabase.js';
import {
  BASE_MENU_ITEMS,
  CATEGORY_EMOJIS,
  CATEGORY_LABELS,
  CATEGORY_TAB_ORDER,
  getCategoryPlaceholder,
  mergeMenuCatalog,
  type CatalogItem,
} from './catalog.js';
import { CustomerAccountModal, type AccountTab } from './CustomerAccountModal.js';
import { CustomerAuthModal } from './CustomerAuthModal.js';
import { DistanceTierBanner, LocationPickerModal } from './LocationPickerModal.js';
import { OrderTrackerModal, resolveSixStage } from './OrderTrackerModal.js';
import { PrivacyPolicyView } from './PrivacyPolicyView.js';
import type {
  ActiveDeliveryLocation,
  CartLineItem,
  CustomerProfileRecord,
  PublicMapsConfig,
  TrackedOrderInfo,
} from './types.js';

interface RazorpayCheckoutOptions {
  key: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  order_id: string;
  prefill?: { name?: string; contact?: string; email?: string };
  theme?: { color?: string };
  handler: (resp: {
    razorpay_order_id: string;
    razorpay_payment_id: string;
    razorpay_signature: string;
  }) => void | Promise<void>;
  modal?: { ondismiss?: () => void };
}

interface RazorpayInstance {
  open: () => void;
  on: (event: string, cb: (resp: { error?: { description?: string } }) => void) => void;
}

declare global {
  interface Window {
    Razorpay?: new (options: RazorpayCheckoutOptions) => RazorpayInstance;
  }
}

const LOCATION_STORAGE_KEY = 'limra_active_delivery_location';
const ACTIVE_ORDER_STORAGE_KEY = 'limra_active_live_order_v2';
const STOREFRONT_CART_DRAFT_ID = 'storefront_cart_draft';

const DEFAULT_LOCATION: ActiveDeliveryLocation = {
  label: 'Egra Town / Nimtala',
  areaName: 'Egra Town / Nimtala (Near Restaurant)',
  delivery_address: '',
  landmark: '',
  delivery_notes: '',
  latitude: EGRA_ORIGIN.lat,
  longitude: EGRA_ORIGIN.lng,
  distanceKm: 0.5,
  locationVerified: false,
};

function loadSavedLocation(): ActiveDeliveryLocation {
  try {
    if (typeof localStorage === 'undefined') return DEFAULT_LOCATION;
    const raw = localStorage.getItem(LOCATION_STORAGE_KEY);
    if (!raw) return DEFAULT_LOCATION;
    const parsed = JSON.parse(raw) as Partial<ActiveDeliveryLocation>;
    return { ...DEFAULT_LOCATION, ...parsed };
  } catch {
    return DEFAULT_LOCATION;
  }
}

function loadSavedActiveOrder(): TrackedOrderInfo | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(ACTIVE_ORDER_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as TrackedOrderInfo;
    return parsed?.id ? parsed : null;
  } catch {
    return null;
  }
}

export default function StorefrontModule(props: ModuleRouteProps): React.ReactElement {
  if (props.routePath === '/privacy' || props.routePath === '/privacy.html') {
    return <PrivacyPolicyView onBack={() => props.navigate('/')} />;
  }
  return <StorefrontHomeView {...props} />;
}

function StorefrontHomeView({
  navigate,
}: ModuleRouteProps): React.ReactElement {

  const [menuItems, setMenuItems] = useState<CatalogItem[]>(() => mergeMenuCatalog([]));
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [vegOnly, setVegOnly] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [storeOnline, setStoreOnline] = useState(true);

  const [mapsConfig, setMapsConfig] = useState<PublicMapsConfig>({
    googleMapsEnabled: false,
    googleMapsApiKey: '',
    upiId: '',
    merchantName: 'LIMRA Restaurant',
    razorpayEnabled: false,
    restaurantCoords: EGRA_ORIGIN,
    deliveryAreas: [],
    deliveryPricing: DEFAULT_DELIVERY_PRICING,
    websiteMedia: DEFAULT_WEBSITE_MEDIA,
  });

  const [location, setLocation] = useState<ActiveDeliveryLocation>(loadSavedLocation);
  const [locationModalOpen, setLocationModalOpen] = useState(false);

  const [cart, setCart] = useState<CartLineItem[]>([]);
  const [cartHydrated, setCartHydrated] = useState(false);
  const [cartOpen, setCartOpen] = useState(false);
  const [orderMode, setOrderMode] = useState<'delivery' | 'pickup'>('delivery');
  const [paymentMethod, setPaymentMethod] = useState<'razorpay' | 'cod'>('cod');

  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [couponCode, setCouponCode] = useState('');
  const [submittingOrder, setSubmittingOrder] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const [authUserPresent, setAuthUserPresent] = useState(false);
  const [profile, setProfile] = useState<CustomerProfileRecord | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [accountModalOpen, setAccountModalOpen] = useState(false);
  const [accountInitialTab, setAccountInitialTab] = useState<AccountTab>('profile');

  const [trackedOrder, setTrackedOrder] = useState<TrackedOrderInfo | null>(loadSavedActiveOrder);
  const [trackerOpen, setTrackerOpen] = useState(false);
  const [guestTrackId, setGuestTrackId] = useState('');
  const [guestTrackPhone, setGuestTrackPhone] = useState('');
  const [guestTrackErr, setGuestTrackErr] = useState<string | null>(null);

  const showToast = useCallback((text: string) => {
    setToastMsg(text);
    setTimeout(() => {
      setToastMsg((prev) => (prev === text ? null : prev));
    }, 3500);
  }, []);

  // Boot offline outbox & hydrate cart draft
  useEffect(() => {
    recoverInflightOutbox()
      .then(() => flushOutbox().catch(() => {}))
      .catch(() => {});

    const onOnline = () => {
      flushOutbox()
        .then((res) => {
          if (res.synced > 0) showToast(`Synced ${res.synced} queued order(s)`);
        })
        .catch(() => {});
    };
    window.addEventListener('online', onOnline);

    loadCartDraft(STOREFRONT_CART_DRAFT_ID)
      .then((draft) => {
        if (draft && Array.isArray(draft.items) && draft.items.length > 0) {
          const restored: CartLineItem[] = [];
          for (const entry of draft.items) {
            const rawId = entry['id'];
            const qty = Math.max(1, Number(entry['qty'] || 1));
            const found = BASE_MENU_ITEMS.find((m) => String(m.id) === String(rawId));
            if (found) {
              restored.push({ item: found, qty });
            } else if (entry['name'] && entry['price'] !== undefined) {
              restored.push({
                item: {
                  id: String(rawId),
                  name: String(entry['name']),
                  price: Number(entry['price']),
                  category: String(entry['category'] || 'biryani'),
                  emoji: '🍛',
                  image: getCategoryPlaceholder(String(entry['category'] || 'biryani')),
                },
                qty,
              });
            }
          }
          if (restored.length > 0) setCart(restored);
        }
      })
      .catch(() => {})
      .finally(() => setCartHydrated(true));

    return () => window.removeEventListener('online', onOnline);
  }, [showToast]);

  // Persist cart draft on changes
  useEffect(() => {
    if (!cartHydrated) return;
    saveCartDraft({
      id: STOREFRONT_CART_DRAFT_ID,
      orderType: orderMode,
      tableNumber: null,
      customerName,
      customerPhone,
      deliveryFee: 0,
      discountPct: 0,
      notes: location.delivery_notes,
      paymentMode: paymentMethod,
      items: cart.map((c) => ({
        id: c.item.id,
        name: c.item.name,
        price: c.item.price,
        qty: c.qty,
        category: c.item.category,
      })),
    }).catch(() => {});
  }, [cart, cartHydrated, orderMode, customerName, customerPhone, location.delivery_notes, paymentMethod]);

  // Persist location
  useEffect(() => {
    try {
      localStorage.setItem(LOCATION_STORAGE_KEY, JSON.stringify(location));
    } catch {
      // Ignore
    }
  }, [location]);

  // Persist active tracked order
  useEffect(() => {
    try {
      if (trackedOrder) {
        localStorage.setItem(ACTIVE_ORDER_STORAGE_KEY, JSON.stringify(trackedOrder));
      } else {
        localStorage.removeItem(ACTIVE_ORDER_STORAGE_KEY);
      }
    } catch {
      // Ignore
    }
  }, [trackedOrder]);

  // Load menu + public maps config + store online status
  useEffect(() => {
    getReferenceCache<Array<Record<string, unknown>>>('storefront_menu', { allowStale: true })
      .then((cached) => {
        if (Array.isArray(cached) && cached.length > 0) {
          setMenuItems(mergeMenuCatalog(cached));
        }
      })
      .catch(() => {});

    apiGet<Array<Record<string, unknown>>>('/api/menu', { auth: false })
      .then((rows) => {
        if (Array.isArray(rows)) {
          setMenuItems(mergeMenuCatalog(rows));
          setReferenceCache('storefront_menu', rows, 5 * 60 * 1000).catch(() => {});
        }
      })
      .catch(() => {});

    apiGet<Record<string, unknown>>('/api/customer-profile', {
      auth: false,
      query: { publicConfig: 'maps' },
    })
      .then((cfg) => {
        if (!cfg) return;
        setMapsConfig({
          googleMapsEnabled: Boolean(cfg['googleMapsEnabled']),
          googleMapsApiKey: String(cfg['googleMapsApiKey'] || ''),
          upiId: String(cfg['upiId'] || ''),
          merchantName: String(cfg['merchantName'] || 'LIMRA Restaurant'),
          razorpayEnabled: Boolean(cfg['razorpayEnabled']),
          restaurantCoords:
            (cfg['restaurantCoords'] as { lat: number; lng: number }) || EGRA_ORIGIN,
          deliveryAreas: Array.isArray(cfg['deliveryAreas'])
            ? (cfg['deliveryAreas'] as PublicMapsConfig['deliveryAreas'])
            : [],
          deliveryPricing: normalizeDeliveryPricingConfig(
            (cfg['deliveryPricing'] as Record<string, unknown>) || {},
          ),
          websiteMedia: normalizeWebsiteMedia(
            (cfg['websiteMedia'] as Record<string, unknown>) || {},
          ),
        });
      })
      .catch(() => {});

    apiGet<{ store_accepting_online_orders?: boolean }>('/api/alerts', {
      auth: false,
      query: { publicStatus: 'store' },
    })
      .then((res) => {
        if (typeof res?.store_accepting_online_orders === 'boolean') {
          setStoreOnline(res.store_accepting_online_orders);
        }
      })
      .catch(() => {});
  }, []);

  // Hydrate authenticated customer profile
  const loadCustomerProfile = useCallback(async () => {
    try {
      const { data } = await supabase.auth.getSession();
      if (!data?.session) {
        setAuthUserPresent(false);
        setProfile(null);
        return;
      }
      setAuthUserPresent(true);
      const res = await apiGet<{ profile?: CustomerProfileRecord | null }>('/api/customer-profile');
      const p = res?.profile || null;
      if (p) {
        setProfile(p);
        if (p.name && !customerName) setCustomerName(p.name);
        if (p.phone && !customerPhone) setCustomerPhone(p.phone);
        if (p.email && !customerEmail) setCustomerEmail(p.email);
      }
    } catch {
      // Customer might not have a profile row yet
    }
  }, [customerName, customerPhone, customerEmail]);

  useEffect(() => {
    loadCustomerProfile();
    return onAuthStateChange((_evt, session) => {
      if (session) {
        setAuthUserPresent(true);
        loadCustomerProfile();
      } else {
        setAuthUserPresent(false);
        setProfile(null);
      }
    });
  }, [loadCustomerProfile]);

  const categoriesPresent = useMemo(() => {
    const present = new Set(menuItems.map((m) => m.category));
    return CATEGORY_TAB_ORDER.filter((c) => present.has(c));
  }, [menuItems]);

  const featuredItems = useMemo(() => {
    const explicitFeatured = menuItems.filter((m) => m.featured && m.available !== false);
    if (explicitFeatured.length >= 6) return explicitFeatured.slice(0, 8);
    const popularNames = [
      'Chicken Dum Biryani',
      'Mutton Dum Biryani',
      'Chicken Tikka',
      'Paneer Butter Masala',
      'Butter Naan',
      'Chicken Tandoori',
      'Chicken Lollipop',
      'Veg Fried Rice',
    ];
    const picked = [...explicitFeatured];
    for (const item of menuItems) {
      if (picked.length >= 8) break;
      if (
        item.available !== false &&
        !picked.some((p) => String(p.id) === String(item.id)) &&
        popularNames.some((n) => item.name.toLowerCase().includes(n.toLowerCase()))
      ) {
        picked.push(item);
      }
    }
    return picked.length > 0 ? picked : menuItems.slice(0, 8);
  }, [menuItems]);

  const filteredMenu = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return menuItems.filter((item) => {
      if (selectedCategory === 'featured' && !item.featured) return false;
      if (selectedCategory !== 'all' && selectedCategory !== 'featured' && item.category !== selectedCategory) {
        return false;
      }
      if (vegOnly && item.diet !== 'veg' && item.diet !== 'vegan') return false;
      if (q && !item.name.toLowerCase().includes(q) && !String(item.description || '').toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [menuItems, selectedCategory, vegOnly, searchQuery]);

  const cartItemCount = useMemo(() => cart.reduce((s, c) => s + c.qty, 0), [cart]);
  const foodSubtotal = useMemo(
    () => Math.round(cart.reduce((s, c) => s + c.item.price * c.qty, 0) * 100) / 100,
    [cart],
  );

  const effectiveDistanceKm = useMemo(() => {
    const gps = parseValidGpsPair(location.latitude, location.longitude);
    if (gps) {
      return computeHaversineKm(
        gps.latitude,
        gps.longitude,
        mapsConfig.deliveryPricing.origin_lat,
        mapsConfig.deliveryPricing.origin_lng,
      );
    }
    return location.distanceKm;
  }, [
    location.latitude,
    location.longitude,
    location.distanceKm,
    mapsConfig.deliveryPricing.origin_lat,
    mapsConfig.deliveryPricing.origin_lng,
  ]);

  const deliveryBreakdown = useMemo(
    () =>
      orderMode === 'delivery'
        ? computeDistanceDeliveryFee({
            latitude: location.latitude,
            longitude: location.longitude,
            distanceKm: effectiveDistanceKm,
            subtotal: foodSubtotal,
            config: mapsConfig.deliveryPricing,
          })
        : {
            distanceKm: 0,
            baseFee: 0,
            distanceFee: 0,
            isLateNight: false,
            lateNightFee: 0,
            totalDeliveryFee: 0,
            freeDeliveryApplied: true,
            withinRange: true,
            maxDistanceKm: mapsConfig.deliveryPricing.max_delivery_distance_km,
            perKmRate: mapsConfig.deliveryPricing.per_km_rate,
            breakdownLabel: 'Self-Pickup (No Delivery Fee)',
          },
    [orderMode, location.latitude, location.longitude, effectiveDistanceKm, foodSubtotal, mapsConfig.deliveryPricing],
  );

  const minOrderCheck = useMemo(
    () =>
      orderMode === 'delivery'
        ? evaluateDistanceMinimumOrder({
            distanceKm: deliveryBreakdown.distanceKm,
            foodSubtotal,
            config: mapsConfig.deliveryPricing,
          })
        : {
            allowed: true,
            requiredMin: 0,
            foodSubtotal,
            shortfall: 0,
            distanceKm: 0,
            tierLabel: 'Self-Pickup',
            tierKey: 'standard' as const,
            thresholdKm: 0,
            message: '',
          },
    [orderMode, deliveryBreakdown.distanceKm, foodSubtotal, mapsConfig.deliveryPricing],
  );

  const billing = useMemo(
    () =>
      calculateOrderBilling({
        items: cart.map((c) => ({
          name: c.item.name,
          price: c.item.price,
          qty: c.qty,
          gst_applicable: c.item.gst_applicable !== false,
        })),
        deliveryFee: deliveryBreakdown.totalDeliveryFee,
        cgstRate: CGST_RATE_PCT,
        sgstRate: SGST_RATE_PCT,
      }),
    [cart, deliveryBreakdown.totalDeliveryFee],
  );

  const addToCart = (item: CatalogItem) => {
    if (item.available === false) return;
    setCart((prev) => {
      const idx = prev.findIndex((c) => String(c.item.id) === String(item.id));
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = { ...copy[idx]!, qty: copy[idx]!.qty + 1 };
        return copy;
      }
      return [...prev, { item, qty: 1 }];
    });
  };

  const decrementCart = (itemId: string | number) => {
    setCart((prev) => {
      const idx = prev.findIndex((c) => String(c.item.id) === String(itemId));
      if (idx === -1) return prev;
      const cur = prev[idx]!;
      if (cur.qty <= 1) return prev.filter((_, i) => i !== idx);
      const copy = [...prev];
      copy[idx] = { ...cur, qty: cur.qty - 1 };
      return copy;
    });
  };

  const qtyOf = (itemId: string | number) =>
    cart.find((c) => String(c.item.id) === String(itemId))?.qty ?? 0;

  const handleCheckoutSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setCheckoutError(null);

    if (!storeOnline) {
      setCheckoutError('Online ordering is temporarily paused. Please try again shortly.');
      return;
    }
    if (cart.length === 0) {
      setCheckoutError('Your cart is empty.');
      return;
    }
    const cleanName = customerName.trim();
    const cleanPhone = customerPhone.replace(/\D/g, '').slice(-10);
    if (!cleanName) {
      setCheckoutError('Please enter your name.');
      return;
    }
    if (!/^[6-9]\d{9}$/.test(cleanPhone)) {
      setCheckoutError('Please enter a valid 10-digit Indian mobile number.');
      return;
    }
    if (orderMode === 'delivery') {
      if (!location.delivery_address.trim()) {
        setCheckoutError('Please enter your street / locality delivery address.');
        return;
      }
      if (!deliveryBreakdown.withinRange) {
        setCheckoutError(
          `Your location (${deliveryBreakdown.distanceKm?.toFixed(1)} km) exceeds our ${deliveryBreakdown.maxDistanceKm} km delivery radius. Switch to Self-Pickup.`,
        );
        return;
      }
      if (!minOrderCheck.allowed) {
        setCheckoutError(minOrderCheck.message);
        return;
      }
    }

    setSubmittingOrder(true);
    const idempotencyKey = generateIdempotencyKey('web_ord');
    const orderPayload = {
      customer_name: cleanName,
      customer_phone: cleanPhone,
      order_type: orderMode,
      items: cart.map((c) => ({
        menu_item_id: typeof c.item.id === 'number' ? c.item.id : undefined,
        id: c.item.id,
        name: c.item.name,
        quantity: c.qty,
        unit_price: c.item.price,
        gst_applicable: c.item.gst_applicable !== false,
      })),
      delivery_address: orderMode === 'delivery' ? location.delivery_address.trim() : null,
      landmark: orderMode === 'delivery' ? location.landmark.trim() || null : null,
      delivery_notes: orderMode === 'delivery' ? location.delivery_notes.trim() || null : null,
      latitude: orderMode === 'delivery' ? location.latitude : null,
      longitude: orderMode === 'delivery' ? location.longitude : null,
      distance_km: orderMode === 'delivery' ? deliveryBreakdown.distanceKm : 0,
      delivery_fee: orderMode === 'delivery' ? deliveryBreakdown.totalDeliveryFee : 0,
      location_verified: orderMode === 'delivery' ? location.locationVerified : false,
      coupon_code: couponCode.trim().toUpperCase() || null,
      payment_method: paymentMethod === 'razorpay' ? 'razorpay' : 'cod',
      payment_status: 'unpaid',
      notes: [
        '[SOURCE: website]',
        orderMode === 'delivery' ? '[DELIVERY]' : '[SELF PICKUP]',
        customerEmail.trim() ? `[EMAIL: ${customerEmail.trim()}]` : '',
        location.areaName ? `Selected Area: ${location.areaName}` : '',
      ]
        .filter(Boolean)
        .join(' '),
      idempotency_key: idempotencyKey,
    };

    try {
      if (paymentMethod === 'razorpay') {
        if (billing.grandTotal < 1) {
          throw new Error('Minimum online payment amount is ₹1.00.');
        }

        const createdOrder = await apiPost<OrderRecord>('/api/orders', orderPayload, {
          idempotencyKey,
        });
        if (!createdOrder?.id) {
          throw new Error('Could not initialize order before online checkout.');
        }

        const rzpOrder = await apiPost<{
          order_id?: string;
          amount?: number;
          currency?: string;
          key_id?: string;
          is_simulated?: boolean;
        }>('/api/create-order', {
          order_id: createdOrder.id,
          items: orderPayload.items,
          customerPhone: cleanPhone,
          amount: Math.round(billing.grandTotal * 100),
          currency: 'INR',
          orderType: orderMode,
          latitude: orderPayload.latitude,
          longitude: orderPayload.longitude,
          distanceKm: orderPayload.distance_km,
          deliveryFee: orderPayload.delivery_fee,
          couponCode: orderPayload.coupon_code,
        });

        // Strict fail-closed: NEVER run a client-side fake payment simulator
        if (!rzpOrder?.order_id || rzpOrder.is_simulated || !rzpOrder.key_id) {
          throw new Error(
            'Live Razorpay payment gateway is unavailable. Please retry or choose Cash on Delivery (COD).',
          );
        }
        if (typeof window === 'undefined' || typeof window.Razorpay !== 'function') {
          throw new Error(
            'Razorpay Checkout SDK is not loaded. Please check your connection or choose Cash on Delivery (COD).',
          );
        }

        const rzp = new window.Razorpay({
          key: rzpOrder.key_id,
          amount: Number(rzpOrder.amount ?? Math.round(billing.grandTotal * 100)),
          currency: rzpOrder.currency || 'INR',
          name: mapsConfig.merchantName || 'LIMRA Restaurant',
          description: `Order #${createdOrder.order_number || ''}`,
          order_id: rzpOrder.order_id,
          prefill: {
            name: cleanName,
            contact: cleanPhone,
            email: customerEmail.trim() || undefined,
          },
          theme: { color: '#c8860a' },
          handler: async (resp) => {
            try {
              await apiPost('/api/verify-payment', {
                order_id: createdOrder.id,
                razorpay_order_id: resp.razorpay_order_id,
                razorpay_payment_id: resp.razorpay_payment_id,
                razorpay_signature: resp.razorpay_signature,
              });
              const paidOrder: TrackedOrderInfo = {
                ...createdOrder,
                customer_phone: cleanPhone,
                payment_status: 'paid',
                payment_method: 'razorpay',
              };
              setTrackedOrder(paidOrder);
              setTrackerOpen(true);
              setCart([]);
              setCartOpen(false);
              showToast(`Payment verified! Order #${createdOrder.order_number} confirmed.`);
            } catch (verErr) {
              setCheckoutError(
                verErr instanceof Error
                  ? verErr.message
                  : 'Payment signature verification failed. Please contact support.',
              );
            } finally {
              setSubmittingOrder(false);
            }
          },
          modal: {
            ondismiss: () => {
              setSubmittingOrder(false);
              setCheckoutError('Payment window closed. You can retry or switch to Cash on Delivery.');
            },
          },
        });

        rzp.on('payment.failed', (failEvt) => {
          setSubmittingOrder(false);
          setCheckoutError(
            failEvt?.error?.description || 'Payment failed at gateway. Try again or use COD.',
          );
        });
        rzp.open();
        return;
      }

      // Cash on Delivery / Pay at Counter
      const created = await apiPost<OrderRecord>('/api/orders', orderPayload, {
        idempotencyKey,
      });
      const tracked: TrackedOrderInfo = {
        ...created,
        customer_phone: cleanPhone,
      };
      setTrackedOrder(tracked);
      setTrackerOpen(true);
      setCart([]);
      setCartOpen(false);
      showToast(`Order #${created.order_number || ''} placed!`);
    } catch (err) {
      const isNetworkDown =
        typeof navigator !== 'undefined' &&
        !navigator.onLine &&
        paymentMethod === 'cod';
      if (isNetworkDown) {
        await enqueueMutation({
          queueName: 'customer_orders',
          type: 'CREATE_ORDER',
          endpoint: '/api/orders',
          method: 'POST',
          payload: orderPayload,
          idempotencyKey,
        });
        setCart([]);
        setCartOpen(false);
        showToast('Offline: Order queued in IndexedDB and will submit automatically when online.');
      } else {
        setCheckoutError(err instanceof Error ? err.message : 'Unable to place order.');
      }
    } finally {
      if (paymentMethod !== 'razorpay') {
        setSubmittingOrder(false);
      }
    }
  };

  const handleGuestTrackLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    setGuestTrackErr(null);
    const id = guestTrackId.trim();
    const ph = guestTrackPhone.replace(/\D/g, '').slice(-10);
    if (!id || !/^\d{10}$/.test(ph)) {
      setGuestTrackErr('Enter a valid Order UUID and 10-digit mobile number.');
      return;
    }
    try {
      const data = await apiGet<Record<string, unknown>>('/api/orders', {
        auth: false,
        query: { trackId: id, phone: ph },
      });
      if (!data?.['id']) {
        setGuestTrackErr('Order not found.');
        return;
      }
      setTrackedOrder({
        ...(data as unknown as TrackedOrderInfo),
        customer_phone: ph,
      });
      setTrackerOpen(true);
    } catch (err) {
      setGuestTrackErr(err instanceof Error ? err.message : 'Order not found.');
    }
  };

  const activeStage = trackedOrder
    ? resolveSixStage(trackedOrder.status, trackedOrder.delivery_status)
    : null;

  return (
    <div className="min-h-screen bg-[#faf8f5] text-stone-900 flex flex-col">
      {/* Toast Notification */}
      {toastMsg && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[60] px-4 py-2.5 rounded-full bg-stone-900 text-white text-xs font-bold shadow-xl">
          {toastMsg}
        </div>
      )}

      {/* Store Paused Banner */}
      {!storeOnline && (
        <div className="bg-red-600 text-white text-xs font-bold text-center py-2 px-4">
          Online ordering is currently paused by LIMRA Kitchen. You can still browse the full menu.
        </div>
      )}

      {/* Sticky Header */}
      <header className="sticky top-0 z-40 bg-white/95 backdrop-blur-md border-b border-[#e7e0d6] shadow-2xs">
        <div className="max-w-7xl mx-auto px-3 sm:px-6 py-2.5 flex items-center justify-between gap-2.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src={mapsConfig.websiteMedia.profile_photo_url || '/images/logo.png'}
              alt="LIMRA Restaurant"
              className="w-9 h-9 sm:w-10 sm:h-10 rounded-full object-cover border border-amber-300 shrink-0"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="font-display font-extrabold text-sm sm:text-base tracking-tight text-stone-900">
                  LIMRA
                </span>
                <span className="hidden sm:inline-block px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-[10px] font-bold">
                  {storeOnline ? 'Open · Egra' : 'Paused'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setLocationModalOpen(true)}
                className="flex items-center gap-1 text-[11px] font-bold text-[#a16207] hover:underline truncate max-w-[170px] sm:max-w-[260px] cursor-pointer"
              >
                <MapPin className="w-3 h-3 shrink-0" />
                <span className="truncate">
                  {location.areaName || location.label}
                  {deliveryBreakdown.distanceKm !== null
                    ? ` · ${deliveryBreakdown.distanceKm.toFixed(1)} km`
                    : ''}
                </span>
              </button>
            </div>
          </div>

          <div className="hidden md:flex flex-1 max-w-md relative">
            <Search className="w-4 h-4 text-stone-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search biryani, tandoori, momos, shakes…"
              className="w-full pl-10 pr-4 py-2 rounded-2xl border border-[#e7e0d6] bg-[#faf8f5] text-xs font-medium text-stone-900"
            />
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              type="button"
              onClick={() => navigate('/table')}
              className="hidden sm:inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-[#e7e0d6] bg-[#faf8f5] hover:bg-stone-100 text-xs font-bold text-stone-800 cursor-pointer"
            >
              <QrCode className="w-3.5 h-3.5 text-[#c8860a]" />
              <span>Dine-In QR</span>
            </button>

            {trackedOrder && (
              <button
                type="button"
                onClick={() => setTrackerOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-extrabold cursor-pointer"
              >
                <Clock className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Track #{trackedOrder.order_number}</span>
                <span className="sm:hidden">Track</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                if (authUserPresent) {
                  setAccountInitialTab('profile');
                  setAccountModalOpen(true);
                } else {
                  setAuthModalOpen(true);
                }
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-[#e7e0d6] bg-white hover:bg-stone-50 text-xs font-bold text-stone-800 cursor-pointer"
            >
              <User className="w-3.5 h-3.5 text-[#c8860a]" />
              <span className="hidden sm:inline">
                {authUserPresent ? profile?.name?.split(' ')[0] || 'Account' : 'Sign In'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setCartOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#c8860a] hover:bg-[#a16207] text-white text-xs font-extrabold shadow-xs cursor-pointer"
            >
              <ShoppingBag className="w-3.5 h-3.5" />
              <span>{cartItemCount}</span>
              {cartItemCount > 0 && (
                <span className="hidden sm:inline">· {formatBillAmount(billing.grandTotal)}</span>
              )}
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-3 sm:px-6 py-4 sm:py-6 space-y-5 pb-24">
        {/* Blinkit Distance Tier Banner (Always Visible & Accessible) */}
        <DistanceTierBanner
          location={location}
          foodSubtotal={foodSubtotal}
          pricingConfig={mapsConfig.deliveryPricing}
          orderMode={orderMode}
          onOpenLocationPicker={() => setLocationModalOpen(true)}
          onSwitchToPickup={() => setOrderMode('pickup')}
        />

        {/* Hero Section */}
        <section className="relative rounded-3xl overflow-hidden border border-[#e7e0d6] bg-stone-900 text-white shadow-md">
          <img
            src={mapsConfig.websiteMedia.hero_bg_url || '/images/hero_bg.png'}
            alt="LIMRA Restaurant Egra"
            onError={(e) => {
              (e.currentTarget as HTMLImageElement).src = '/images/placeholder_food.jpg';
            }}
            className="absolute inset-0 w-full h-full object-cover opacity-45"
          />
          <div className="relative p-5 sm:p-8 flex flex-col md:flex-row md:items-end justify-between gap-4 bg-gradient-to-t from-stone-950/90 via-stone-950/55 to-transparent">
            <div className="space-y-2 max-w-xl">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-500/20 border border-amber-400/40 text-amber-200 text-[11px] font-bold">
                <Sparkles className="w-3.5 h-3.5" />
                Egra, Purba Medinipur &middot; SAC {SAC_RESTAURANT_SERVICE} GST Compliant
              </span>
              <h1 className="font-display text-2xl sm:text-4xl font-extrabold leading-tight">
                {mapsConfig.websiteMedia.hero_headline ||
                  'Authentic Dum Biryani, Kebabs & Multi-Cuisine Delivered Hot'}
              </h1>
              <p className="text-xs sm:text-sm text-stone-200">
                {mapsConfig.websiteMedia.hero_tagline ||
                  'Freshly cooked to order at LIMRA Kitchen, Egra. Live GPS delivery up to 15 km or instant table QR dining.'}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setLocationModalOpen(true)}
                className="px-4 py-2.5 rounded-xl bg-[#c8860a] hover:bg-[#a16207] text-white text-xs font-extrabold flex items-center gap-1.5 cursor-pointer"
              >
                <LocateFixed className="w-4 h-4" />
                <span>Pin Delivery GPS</span>
              </button>
              <button
                type="button"
                onClick={() => navigate('/table')}
                className="px-4 py-2.5 rounded-xl bg-white/15 hover:bg-white/25 backdrop-blur-xs border border-white/25 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
              >
                <QrCode className="w-4 h-4" />
                <span>Dine-In Menu</span>
              </button>
            </div>
          </div>
        </section>

        {/* Mobile Search */}
        <div className="md:hidden relative">
          <Search className="w-4 h-4 text-stone-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search biryani, tandoori, momos, shakes…"
            className="w-full pl-10 pr-4 py-2.5 rounded-2xl border border-[#e7e0d6] bg-white text-xs font-medium text-stone-900"
          />
        </div>

        {/* Chef's Bestsellers Strip */}
        <section className="space-y-2.5">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-lg font-extrabold text-stone-900">
              Chef&apos;s Picks &amp; Popular Cravings
            </h2>
            <span className="text-[11px] font-bold text-[#a16207]">202+ Fresh Dishes</span>
          </div>
          <div className="flex gap-3 overflow-x-auto pb-2">
            {featuredItems.map((item) => {
              const qty = qtyOf(item.id);
              return (
                <div
                  key={`pick-${item.id}`}
                  className="shrink-0 w-44 rounded-2xl bg-white border border-[#e7e0d6] overflow-hidden shadow-2xs flex flex-col"
                >
                  <div className="h-24 bg-stone-100 relative">
                    <img
                      src={item.image}
                      alt={item.name}
                      loading="lazy"
                      onError={(e) => {
                        (e.currentTarget as HTMLImageElement).src = getCategoryPlaceholder(item.category);
                      }}
                      className="w-full h-full object-cover"
                    />
                    <span
                      className={`absolute top-2 left-2 w-3.5 h-3.5 rounded-[3px] border bg-white flex items-center justify-center ${
                        item.diet === 'veg' || item.diet === 'vegan'
                          ? 'border-emerald-700'
                          : 'border-red-600'
                      }`}
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          item.diet === 'veg' || item.diet === 'vegan'
                            ? 'bg-emerald-700'
                            : 'bg-red-600'
                        }`}
                      />
                    </span>
                  </div>
                  <div className="p-2.5 flex-1 flex flex-col justify-between gap-2">
                    <p className="text-xs font-bold text-stone-900 line-clamp-2 leading-snug">
                      {item.name}
                    </p>
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-xs font-extrabold text-stone-900">₹{item.price}</span>
                      {qty > 0 ? (
                        <div className="inline-flex items-center rounded-lg bg-[#c8860a] text-white text-xs font-bold">
                          <button
                            type="button"
                            onClick={() => decrementCart(item.id)}
                            className="px-2 py-1 cursor-pointer"
                            aria-label={`Remove ${item.name}`}
                          >
                            -
                          </button>
                          <span className="px-1">{qty}</span>
                          <button
                            type="button"
                            onClick={() => addToCart(item)}
                            className="px-2 py-1 cursor-pointer"
                            aria-label={`Add ${item.name}`}
                          >
                            +
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => addToCart(item)}
                          className="px-2.5 py-1 rounded-lg bg-[#fef8ee] border border-amber-300 text-[#a16207] text-[11px] font-extrabold cursor-pointer"
                        >
                          + ADD
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* Category Tabs & Veg Filter */}
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-lg sm:text-xl font-extrabold text-stone-900">
              Full Menu ({filteredMenu.length})
            </h2>
            <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-white border border-[#e7e0d6] text-xs font-bold cursor-pointer">
              <input
                type="checkbox"
                checked={vegOnly}
                onChange={(e) => setVegOnly(e.target.checked)}
                className="accent-emerald-700"
              />
              <span className="text-emerald-800">Veg Only</span>
            </label>
          </div>

          <div className="flex gap-2 overflow-x-auto pb-2">
            <button
              type="button"
              onClick={() => setSelectedCategory('all')}
              className={`px-3.5 py-1.5 rounded-full text-xs font-bold whitespace-nowrap border cursor-pointer ${
                selectedCategory === 'all'
                  ? 'bg-[#c8860a] text-white border-[#c8860a]'
                  : 'bg-white text-stone-700 border-[#e7e0d6]'
              }`}
            >
              🍽️ All Dishes
            </button>
            {categoriesPresent.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setSelectedCategory(cat)}
                className={`px-3.5 py-1.5 rounded-full text-xs font-bold whitespace-nowrap border cursor-pointer ${
                  selectedCategory === cat
                    ? 'bg-[#c8860a] text-white border-[#c8860a]'
                    : 'bg-white text-stone-700 border-[#e7e0d6]'
                }`}
              >
                {CATEGORY_EMOJIS[cat] || '🍛'} {CATEGORY_LABELS[cat] || cat}
              </button>
            ))}
          </div>

          {filteredMenu.length === 0 ? (
            <div className="p-10 rounded-3xl bg-white border border-[#e7e0d6] text-center space-y-2">
              <p className="text-3xl">🍲</p>
              <p className="text-sm font-bold text-stone-700">No dishes match your filter.</p>
              <button
                type="button"
                onClick={() => {
                  setSelectedCategory('all');
                  setVegOnly(false);
                  setSearchQuery('');
                }}
                className="px-4 py-2 rounded-xl bg-[#fef8ee] border border-amber-300 text-xs font-bold text-[#a16207] cursor-pointer"
              >
                Reset Filters
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-4">
              {filteredMenu.map((item) => {
                const qty = qtyOf(item.id);
                const isVeg = item.diet === 'veg' || item.diet === 'vegan';
                const soldOut = item.available === false;
                return (
                  <div
                    key={item.id}
                    className={`rounded-2xl bg-white border border-[#e7e0d6] overflow-hidden flex flex-col justify-between shadow-2xs transition-shadow hover:shadow-md ${
                      soldOut ? 'opacity-60' : ''
                    }`}
                  >
                    <div>
                      <div className="aspect-[4/3] bg-stone-100 relative overflow-hidden">
                        <img
                          src={item.image}
                          alt={item.name}
                          loading="lazy"
                          onError={(e) => {
                            (e.currentTarget as HTMLImageElement).src = getCategoryPlaceholder(item.category);
                          }}
                          className="w-full h-full object-cover"
                        />
                        <span className="absolute top-2 left-2 px-2 py-0.5 rounded-md bg-white/90 text-[10px] font-bold text-stone-700 border border-stone-200 max-w-[78%] truncate">
                          {CATEGORY_LABELS[item.category] || item.category}
                        </span>
                      </div>

                      <div className="p-3 space-y-1">
                        <div className="flex items-start gap-1.5">
                          <span
                            className={`mt-1 w-3.5 h-3.5 rounded-[3px] border shrink-0 flex items-center justify-center ${
                              isVeg ? 'border-emerald-700' : 'border-red-600'
                            }`}
                          >
                            <span
                              className={`w-1.5 h-1.5 rounded-full ${
                                isVeg ? 'bg-emerald-700' : 'bg-red-600'
                              }`}
                            />
                          </span>
                          <h3 className="text-xs sm:text-sm font-bold text-stone-900 leading-snug line-clamp-2">
                            {item.name}
                          </h3>
                        </div>
                        {item.description && (
                          <p className="text-[11px] text-stone-500 line-clamp-2">{item.description}</p>
                        )}
                      </div>
                    </div>

                    <div className="px-3 pb-3 pt-1 flex items-center justify-between gap-2">
                      <div>
                        <span className="text-sm font-extrabold text-stone-900 tabular-nums">
                          ₹{item.price}
                        </span>
                        {item.mrp && item.mrp > item.price && (
                          <span className="ml-1.5 text-[11px] text-stone-400 line-through">
                            ₹{item.mrp}
                          </span>
                        )}
                      </div>
                      {soldOut ? (
                        <span className="px-2.5 py-1 rounded-lg bg-stone-100 text-stone-400 text-[11px] font-bold">
                          Sold Out
                        </span>
                      ) : qty > 0 ? (
                        <div className="inline-flex items-center rounded-xl bg-[#c8860a] text-white text-xs font-extrabold">
                          <button
                            type="button"
                            onClick={() => decrementCart(item.id)}
                            className="p-1.5 cursor-pointer"
                            aria-label={`Decrease ${item.name}`}
                          >
                            <Minus className="w-3.5 h-3.5" />
                          </button>
                          <span className="px-1.5 tabular-nums">{qty}</span>
                          <button
                            type="button"
                            onClick={() => addToCart(item)}
                            className="p-1.5 cursor-pointer"
                            aria-label={`Increase ${item.name}`}
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => addToCart(item)}
                          className="px-3 py-1.5 rounded-xl bg-[#fef8ee] hover:bg-amber-100 border border-amber-300 text-[#a16207] text-xs font-extrabold cursor-pointer"
                        >
                          + ADD
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Guest Order Tracking Lookup */}
        <section className="rounded-3xl bg-white border border-[#e7e0d6] p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h3 className="text-sm font-extrabold text-stone-900">Track an Existing Order</h3>
            <p className="text-xs text-stone-500">
              Enter your Order ID and 10-digit mobile number for live 6-stage tracking.
            </p>
          </div>
          <form onSubmit={handleGuestTrackLookup} className="flex flex-wrap gap-2 items-center">
            <input
              type="text"
              value={guestTrackId}
              onChange={(e) => setGuestTrackId(e.target.value)}
              placeholder="Order UUID"
              className="px-3 py-2 rounded-xl border border-[#e7e0d6] text-xs w-44"
            />
            <input
              type="tel"
              maxLength={10}
              value={guestTrackPhone}
              onChange={(e) => setGuestTrackPhone(e.target.value.replace(/\D/g, '').slice(0, 10))}
              placeholder="10-digit phone"
              className="px-3 py-2 rounded-xl border border-[#e7e0d6] text-xs w-36"
            />
            <button
              type="submit"
              className="px-4 py-2 rounded-xl bg-stone-900 text-white text-xs font-bold cursor-pointer"
            >
              Track Order
            </button>
          </form>
          {guestTrackErr && <p className="text-xs text-red-600 font-semibold">{guestTrackErr}</p>}
        </section>
      </main>

      {/* Footer */}
      <footer className="bg-stone-900 text-stone-300 text-xs py-8 px-4 mt-auto">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-4">
          <div>
            <p className="font-bold text-white">LIMRA RESTAURANT — Egra, Purba Medinipur</p>
            <p className="text-stone-400">
              Nimtala, Alangiri, Egra Solpatta Road, WB 721420 &middot; SAC {SAC_RESTAURANT_SERVICE}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <button
              type="button"
              onClick={() => navigate('/privacy')}
              className="hover:text-white underline cursor-pointer"
            >
              Privacy Policy
            </button>
            <button
              type="button"
              onClick={() => navigate('/table')}
              className="hover:text-white underline cursor-pointer"
            >
              Table QR Dining
            </button>
            <button
              type="button"
              onClick={() => navigate('/admin-login')}
              className="hover:text-white underline cursor-pointer"
            >
              Staff Portal
            </button>
          </div>
        </div>
      </footer>

      {/* Floating Bottom Cart Bar / Active Order Pill */}
      {(cartItemCount > 0 || (trackedOrder && !trackerOpen)) && (
        <div className="fixed bottom-4 inset-x-0 z-40 px-4 flex flex-col items-center gap-2 pointer-events-none">
          {trackedOrder && !trackerOpen && (
            <button
              type="button"
              onClick={() => setTrackerOpen(true)}
              className="pointer-events-auto w-full max-w-md px-4 py-2.5 rounded-2xl bg-stone-900 text-white shadow-xl flex items-center justify-between text-xs font-bold cursor-pointer border border-amber-400/40"
            >
              <span className="flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                Order #{trackedOrder.order_number} &middot; {String(activeStage || 'pending').replace(/_/g, ' ').toUpperCase()}
              </span>
              <span className="text-amber-300 flex items-center gap-0.5">
                Live Tracker <ChevronRight className="w-3.5 h-3.5" />
              </span>
            </button>
          )}
          {cartItemCount > 0 && !cartOpen && (
            <button
              type="button"
              onClick={() => setCartOpen(true)}
              className="pointer-events-auto w-full max-w-md px-4 py-3 rounded-2xl bg-[#c8860a] hover:bg-[#a16207] text-white shadow-2xl flex items-center justify-between cursor-pointer"
            >
              <div className="text-left">
                <p className="text-[11px] font-bold uppercase tracking-wider text-amber-100">
                  {cartItemCount} {cartItemCount === 1 ? 'Item' : 'Items'} in Cart
                </p>
                <p className="text-sm font-extrabold tabular-nums">
                  {formatBillAmount(billing.grandTotal)}
                </p>
              </div>
              <span className="px-3.5 py-1.5 rounded-xl bg-white text-[#a16207] text-xs font-extrabold flex items-center gap-1">
                View Cart <ChevronRight className="w-4 h-4" />
              </span>
            </button>
          )}
        </div>
      )}

      {/* Cart & Checkout Drawer */}
      {cartOpen && (
        <div
          className="fixed inset-0 z-50 bg-stone-950/60 backdrop-blur-xs flex justify-end"
          onClick={(e) => {
            if (e.target === e.currentTarget) setCartOpen(false);
          }}
        >
          <div className="w-full max-w-md bg-white h-full flex flex-col shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[#e7e0d6] bg-[#faf8f5] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShoppingBag className="w-5 h-5 text-[#c8860a]" />
                <h2 className="text-base font-extrabold text-stone-900">Your Cart &amp; Checkout</h2>
              </div>
              <button
                type="button"
                onClick={() => setCartOpen(false)}
                aria-label="Close cart"
                className="w-8 h-8 rounded-full hover:bg-stone-200/70 flex items-center justify-center text-stone-500 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              {cart.length === 0 ? (
                <div className="py-16 text-center space-y-2 text-stone-500">
                  <p className="text-4xl">🛒</p>
                  <p className="text-sm font-bold text-stone-800">Your cart is empty</p>
                  <p className="text-xs">Add biryani, kebabs or drinks from the menu to get started.</p>
                </div>
              ) : (
                <>
                  {/* Mode Switch */}
                  <div className="grid grid-cols-2 gap-1.5 p-1 rounded-2xl bg-[#f6f2ec] border border-[#e7e0d6]">
                    <button
                      type="button"
                      onClick={() => setOrderMode('delivery')}
                      className={`py-2 rounded-xl text-xs font-extrabold flex items-center justify-center gap-1.5 cursor-pointer ${
                        orderMode === 'delivery'
                          ? 'bg-white text-[#a16207] shadow-2xs'
                          : 'text-stone-600'
                      }`}
                    >
                      <Truck className="w-3.5 h-3.5" />
                      <span>Delivery</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setOrderMode('pickup')}
                      className={`py-2 rounded-xl text-xs font-extrabold flex items-center justify-center gap-1.5 cursor-pointer ${
                        orderMode === 'pickup'
                          ? 'bg-white text-[#a16207] shadow-2xs'
                          : 'text-stone-600'
                      }`}
                    >
                      <Store className="w-3.5 h-3.5" />
                      <span>Self-Pickup</span>
                    </button>
                  </div>

                  {/* Distance Tier Banner inside Cart */}
                  <DistanceTierBanner
                    compact
                    location={location}
                    foodSubtotal={foodSubtotal}
                    pricingConfig={mapsConfig.deliveryPricing}
                    orderMode={orderMode}
                    onOpenLocationPicker={() => setLocationModalOpen(true)}
                    onSwitchToPickup={() => setOrderMode('pickup')}
                  />

                  {/* Cart Items */}
                  <div className="space-y-2">
                    {cart.map(({ item, qty }) => (
                      <div
                        key={`cart-${item.id}`}
                        className="p-2.5 rounded-2xl border border-[#e7e0d6] bg-[#faf8f5] flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-bold text-stone-900 truncate">{item.name}</p>
                          <p className="text-[11px] text-stone-600">
                            ₹{item.price} × {qty} = <strong>₹{(item.price * qty).toFixed(2)}</strong>
                          </p>
                        </div>
                        <div className="inline-flex items-center rounded-xl bg-white border border-[#e7e0d6] text-xs font-extrabold">
                          <button
                            type="button"
                            onClick={() => decrementCart(item.id)}
                            className="px-2.5 py-1.5 cursor-pointer"
                          >
                            −
                          </button>
                          <span className="px-1.5 tabular-nums">{qty}</span>
                          <button
                            type="button"
                            onClick={() => addToCart(item)}
                            className="px-2.5 py-1.5 cursor-pointer"
                          >
                            +
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Checkout Form */}
                  <form id="storefront-checkout-form" onSubmit={handleCheckoutSubmit} className="space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <input
                        type="text"
                        required
                        value={customerName}
                        onChange={(e) => setCustomerName(e.target.value)}
                        placeholder="Full Name *"
                        className="px-3 py-2.5 rounded-xl border border-[#e7e0d6] text-xs font-medium"
                      />
                      <input
                        type="tel"
                        required
                        maxLength={10}
                        value={customerPhone}
                        onChange={(e) =>
                          setCustomerPhone(e.target.value.replace(/\D/g, '').slice(0, 10))
                        }
                        placeholder="10-digit Mobile *"
                        className="px-3 py-2.5 rounded-xl border border-[#e7e0d6] text-xs font-medium"
                      />
                    </div>

                    {orderMode === 'delivery' && (
                      <div className="p-3 rounded-2xl border border-[#e7e0d6] bg-[#faf8f5] space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-extrabold text-stone-700 uppercase">
                            4-Part Delivery Address
                          </span>
                          <button
                            type="button"
                            onClick={() => setLocationModalOpen(true)}
                            className="text-[11px] font-bold text-[#a16207] underline cursor-pointer"
                          >
                            Pick GPS / Saved
                          </button>
                        </div>
                        <input
                          type="text"
                          required
                          value={location.delivery_address}
                          onChange={(e) =>
                            setLocation((p) => ({ ...p, delivery_address: e.target.value }))
                          }
                          placeholder="1. House / Street / Area *"
                          className="w-full px-3 py-2 rounded-xl border border-[#e7e0d6] bg-white text-xs"
                        />
                        <div className="grid grid-cols-2 gap-2">
                          <input
                            type="text"
                            value={location.landmark}
                            onChange={(e) =>
                              setLocation((p) => ({ ...p, landmark: e.target.value }))
                            }
                            placeholder="2. Landmark"
                            className="px-3 py-2 rounded-xl border border-[#e7e0d6] bg-white text-xs"
                          />
                          <input
                            type="text"
                            value={location.delivery_notes}
                            onChange={(e) =>
                              setLocation((p) => ({ ...p, delivery_notes: e.target.value }))
                            }
                            placeholder="3. Delivery notes"
                            className="px-3 py-2 rounded-xl border border-[#e7e0d6] bg-white text-xs"
                          />
                        </div>
                        <p className="text-[10px] text-stone-500 font-mono">
                          4. GPS:{' '}
                          {location.latitude !== null && location.longitude !== null
                            ? `${location.latitude.toFixed(5)}, ${location.longitude.toFixed(5)}`
                            : 'Not pinned'}
                        </p>
                      </div>
                    )}

                    <input
                      type="text"
                      value={couponCode}
                      onChange={(e) => setCouponCode(e.target.value.toUpperCase())}
                      placeholder="Promo / Coupon code (optional)"
                      className="w-full px-3 py-2 rounded-xl border border-[#e7e0d6] text-xs uppercase"
                    />

                    {/* Payment Method */}
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setPaymentMethod('cod')}
                        className={`p-2.5 rounded-xl border text-left text-xs cursor-pointer ${
                          paymentMethod === 'cod'
                            ? 'bg-[#fef8ee] border-[#c8860a] font-extrabold text-stone-900'
                            : 'bg-white border-[#e7e0d6] text-stone-600'
                        }`}
                      >
                        <div>💵 {orderMode === 'pickup' ? 'Pay at Counter' : 'Cash on Delivery'}</div>
                        <div className="text-[10px] font-normal text-stone-500">Cash or Doorstep UPI</div>
                      </button>
                      <button
                        type="button"
                        onClick={() => setPaymentMethod('razorpay')}
                        className={`p-2.5 rounded-xl border text-left text-xs cursor-pointer ${
                          paymentMethod === 'razorpay'
                            ? 'bg-[#fef8ee] border-[#c8860a] font-extrabold text-stone-900'
                            : 'bg-white border-[#e7e0d6] text-stone-600'
                        }`}
                      >
                        <div className="flex items-center gap-1">
                          <CreditCard className="w-3.5 h-3.5 text-[#c8860a]" />
                          <span>Online (Razorpay)</span>
                        </div>
                        <div className="text-[10px] font-normal text-stone-500">UPI / Cards / NetBanking</div>
                      </button>
                    </div>

                    {/* Billing Summary */}
                    <div className="p-3.5 rounded-2xl bg-[#faf8f5] border border-[#e7e0d6] space-y-1.5 text-xs">
                      <div className="flex justify-between text-stone-600">
                        <span>Food Subtotal</span>
                        <span>{formatRupee(billing.subtotal)}</span>
                      </div>
                      <div className="flex justify-between text-stone-600">
                        <span>CGST ({CGST_RATE_PCT}% · SAC {SAC_RESTAURANT_SERVICE})</span>
                        <span>{formatRupee(billing.cgstAmt)}</span>
                      </div>
                      <div className="flex justify-between text-stone-600">
                        <span>SGST ({SGST_RATE_PCT}% · SAC {SAC_RESTAURANT_SERVICE})</span>
                        <span>{formatRupee(billing.sgstAmt)}</span>
                      </div>
                      {orderMode === 'delivery' && (
                        <div className="flex justify-between text-stone-600">
                          <span>
                            Delivery ({deliveryBreakdown.distanceKm?.toFixed(1) ?? '0.0'} km)
                            {deliveryBreakdown.lateNightFee > 0 ? ' + Late Night' : ''}
                          </span>
                          <span>{formatRupee(deliveryBreakdown.totalDeliveryFee)}</span>
                        </div>
                      )}
                      {billing.roundOff !== 0 && (
                        <div className="flex justify-between text-stone-500">
                          <span>Round Off</span>
                          <span>{formatRupee(billing.roundOff)}</span>
                        </div>
                      )}
                      <div className="flex justify-between text-sm font-extrabold text-stone-900 pt-1.5 border-t border-[#e7e0d6]">
                        <span>Grand Total</span>
                        <span className="text-[#a16207]">{formatBillAmount(billing.grandTotal)}</span>
                      </div>
                    </div>

                    {checkoutError && (
                      <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 font-semibold">
                        {checkoutError}
                      </div>
                    )}
                  </form>
                </>
              )}
            </div>

            {cart.length > 0 && (
              <div className="p-4 border-t border-[#e7e0d6] bg-white">
                <button
                  type="submit"
                  form="storefront-checkout-form"
                  disabled={
                    submittingOrder ||
                    !storeOnline ||
                    (orderMode === 'delivery' && (!deliveryBreakdown.withinRange || !minOrderCheck.allowed))
                  }
                  className="w-full py-3.5 rounded-2xl bg-[#c8860a] hover:bg-[#a16207] text-white text-sm font-extrabold shadow-md cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                >
                  <ShieldCheck className="w-4 h-4" />
                  <span>
                    {submittingOrder
                      ? 'Processing Order…'
                      : paymentMethod === 'razorpay'
                        ? `Pay ${formatBillAmount(billing.grandTotal)} via Razorpay`
                        : `Place Order (${formatBillAmount(billing.grandTotal)})`}
                  </span>
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Modals */}
      <LocationPickerModal
        open={locationModalOpen}
        onClose={() => setLocationModalOpen(false)}
        location={location}
        pricingConfig={mapsConfig.deliveryPricing}
        deliveryAreas={mapsConfig.deliveryAreas}
        savedAddresses={profile?.addresses || []}
        foodSubtotal={foodSubtotal}
        onApplyLocation={(next) => {
          setLocation(next);
          showToast(`Delivery location set: ${next.label}`);
        }}
      />

      <CustomerAuthModal
        open={authModalOpen}
        onClose={() => setAuthModalOpen(false)}
        onAuthenticated={(prof) => {
          setAuthUserPresent(true);
          if (prof) {
            setProfile(prof);
            if (prof.name) setCustomerName(prof.name);
            if (prof.phone) setCustomerPhone(prof.phone);
            if (prof.email) setCustomerEmail(prof.email);
          }
          showToast('Signed in to LIMRA!');
        }}
        onNavigateStaffLogin={() => {
          setAuthModalOpen(false);
          navigate('/admin-login');
        }}
      />

      <CustomerAccountModal
        open={accountModalOpen}
        initialTab={accountInitialTab}
        profile={profile}
        onClose={() => setAccountModalOpen(false)}
        onProfileUpdated={(next) => setProfile(next)}
        onUseAddress={(loc) => {
          setLocation(loc);
          showToast(`Delivering to ${loc.label}`);
        }}
        onTrackOrder={(ord) => {
          setTrackedOrder(ord);
          setTrackerOpen(true);
        }}
        onSignOut={() => {
          signOut().catch(() => {});
          setAuthUserPresent(false);
          setProfile(null);
          showToast('Signed out');
        }}
      />

      <OrderTrackerModal
        open={trackerOpen}
        order={trackedOrder}
        onClose={() => setTrackerOpen(false)}
        onOrderUpdated={(next) => setTrackedOrder(next)}
      />
    </div>
  );
}
