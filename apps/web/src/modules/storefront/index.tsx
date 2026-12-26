import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDownRight,
  ArrowUpRight,
  Banknote,
  ChevronRight,
  Clock,
  CreditCard,
  Flame,
  MapPin,
  MessageCircle,
  Minus,
  Phone,
  Plus,
  QrCode,
  Search,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Star,
  Store,
  Tag,
  Truck,
  User,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import {
  calculateOrderBilling,
  CGST_RATE_PCT,
  computeDistanceDeliveryFee,
  computeHaversineKm,
  DEFAULT_DELIVERY_PRICING,
  DEFAULT_SITE_SECTION_BLOCKS,
  DEFAULT_WEBSITE_MEDIA,
  DEFAULT_WEBSITE_SECTION_ORDER,
  EGRA_ORIGIN,
  evaluateDistanceMinimumOrder,
  formatBillAmount,
  formatRupee,
  normalizeDeliveryPricingConfig,
  normalizeWebsiteMedia,
  parseValidGpsPair,
  SAC_RESTAURANT_SERVICE,
  SGST_RATE_PCT,
  type WebsiteSectionKey,
} from '@limra/shared';
import { apiGet, apiPost } from '../../core/api-client.js';
import { onAuthStateChange, signOut } from '../../core/auth.js';
import type { ModuleRouteProps, OrderRecord } from '../../core/module-types.js';
import { useSiteConfig } from '../../core/site-config.js';
import {
  EmptyStateCard,
  SectionHeader,
  StatusPill,
  StorefrontTrustBento,
} from '../../core/ui-primitives.js';
import { useDebouncedValue } from '../../core/use-debounced-value.js';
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
  CATEGORY_LABELS,
  getCategoriesPresent,
  getCategoryPlaceholder,
  matchesMenuSearch,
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
const MENU_PAGE_SIZE = 24;
const LEGACY_AMBER_HEX = new Set(['#c8860a', '#a16207', '#9a5b06', '#d97706']);

function resolvePrimaryEmerald(raw?: string | null): string {
  const clean = String(raw ?? '').trim().toLowerCase();
  if (!clean || LEGACY_AMBER_HEX.has(clean)) return '#0c831f';
  return clean;
}

function resolveCravingAccent(raw?: string | null): string {
  const clean = String(raw ?? '').trim().toLowerCase();
  if (!clean || LEGACY_AMBER_HEX.has(clean)) return '#ea580c';
  return clean;
}

function sanitizeHeroImageSrc(url?: string | null): string {
  const clean = String(url ?? '').trim();
  if (
    !clean ||
    clean === '/images/hero_bg.png' ||
    clean === 'images/hero_bg.png' ||
    /canva/i.test(clean) ||
    /missing-item-placeholder/i.test(clean) ||
    /placeholder_food/i.test(clean)
  ) {
    return '/images/hero_restaurant_feast.jpg';
  }
  return clean;
}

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

function scrollToSection(id: string): void {
  if (typeof document === 'undefined') return;
  const el = document.getElementById(id);
  if (el) {
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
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
  const { config: cms, posts: blogPosts, categories: customCategories, loaded: cmsLoaded } = useSiteConfig();
  const blocks = useMemo(
    () => ({ ...DEFAULT_SITE_SECTION_BLOCKS, ...(cms.section_blocks || {}) }),
    [cms.section_blocks],
  );
  const brandPrimary = useMemo(() => resolvePrimaryEmerald(cms.primary_color), [cms.primary_color]);
  const cravingAccent = useMemo(() => resolveCravingAccent(cms.accent_color), [cms.accent_color]);

  const [activePostId, setActivePostId] = useState<string | null>(null);
  const [menuItems, setMenuItems] = useState<CatalogItem[]>(() => mergeMenuCatalog([]));
  const [menuHydrating, setMenuHydrating] = useState(true);
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [vegOnly, setVegOnly] = useState(false);
  const [under199Only, setUnder199Only] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const debouncedSearchQuery = useDebouncedValue(searchQuery, 250);
  const [visibleCount, setVisibleCount] = useState(MENU_PAGE_SIZE);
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
                  emoji: '',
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
          setMenuHydrating(false);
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
      .catch(() => {})
      .finally(() => {
        setMenuHydrating(false);
      });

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

  const categoriesPresent = useMemo(() => getCategoriesPresent(menuItems), [menuItems]);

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

  const featuredIdSet = useMemo(
    () => new Set(featuredItems.map((f) => String(f.id))),
    [featuredItems],
  );

  const comboItems = useMemo(
    () => menuItems.filter((m) => (m.is_combo || m.category === 'combo') && m.available !== false),
    [menuItems],
  );

  const sectionOrder = useMemo<WebsiteSectionKey[]>(() => {
    const raw =
      Array.isArray(cms.website_section_order) && cms.website_section_order.length > 0
        ? cms.website_section_order
        : [...DEFAULT_WEBSITE_SECTION_ORDER];
    const seen = new Set<WebsiteSectionKey>();
    const out: WebsiteSectionKey[] = [];
    for (const key of raw) {
      if ((DEFAULT_WEBSITE_SECTION_ORDER as readonly string[]).includes(key) && !seen.has(key)) {
        seen.add(key);
        out.push(key);
      }
    }
    for (const key of DEFAULT_WEBSITE_SECTION_ORDER) {
      if (!seen.has(key)) {
        seen.add(key);
        out.push(key);
      }
    }
    return out;
  }, [cms.website_section_order]);

  const categoryOverrideMap = useMemo(() => {
    const map = new Map<string, { label: string; emoji: string }>();
    for (const c of customCategories || []) {
      map.set(c.slug.toLowerCase(), { label: c.label, emoji: c.emoji });
    }
    return map;
  }, [customCategories]);

  useEffect(() => {
    setVisibleCount(MENU_PAGE_SIZE);
  }, [selectedCategory, vegOnly, under199Only, debouncedSearchQuery]);

  const filteredMenu = useMemo(() => {
    return menuItems.filter((item) => {
      if (selectedCategory === 'featured' && !item.featured && !featuredIdSet.has(String(item.id))) {
        return false;
      }
      if (
        selectedCategory !== 'all' &&
        selectedCategory !== 'featured' &&
        item.category !== selectedCategory
      ) {
        return false;
      }
      if (vegOnly && item.diet !== 'veg' && item.diet !== 'vegan') return false;
      if (under199Only && item.price > 199) return false;
      const catLabel =
        categoryOverrideMap.get(item.category.toLowerCase())?.label ||
        CATEGORY_LABELS[item.category] ||
        item.category;
      if (debouncedSearchQuery.trim() && !matchesMenuSearch(item, debouncedSearchQuery, catLabel)) {
        return false;
      }
      return true;
    });
  }, [
    menuItems,
    selectedCategory,
    featuredIdSet,
    vegOnly,
    under199Only,
    debouncedSearchQuery,
    categoryOverrideMap,
  ]);

  const visibleMenu = useMemo(
    () => filteredMenu.slice(0, visibleCount),
    [filteredMenu, visibleCount],
  );
  const remainingMenuCount = Math.max(0, filteredMenu.length - visibleMenu.length);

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
          theme: { color: brandPrimary },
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
      setGuestTrackErr('Enter a valid Order Number / Order ID and 10-digit mobile number.');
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

  const effectiveStoreOnline = storeOnline && cms.online_ordering_enabled !== false;
  const visibleGallery = useMemo(
    () => (cms.gallery_images || []).filter((g) => g.visible !== false),
    [cms.gallery_images],
  );
  const activePost = useMemo(
    () => blogPosts.find((p) => p.id === activePostId) || null,
    [blogPosts, activePostId],
  );
  const showMenuSkeletons = menuHydrating && !cmsLoaded;

  const heroPrimaryLabel =
    !cms.hero_primary_cta_label || /(gps|pin)/i.test(cms.hero_primary_cta_label)
      ? 'Order Online'
      : cms.hero_primary_cta_label;

  const heroSecondaryLabel = cms.hero_secondary_cta_label || "Explore Chef's Specials";

  const handlePrimaryHeroAction = () => {
    scrollToSection('storefront-menu');
  };

  const handleSecondaryHeroAction = () => {
    const label = String(cms.hero_secondary_cta_label || '').toLowerCase();
    if (/(dine|table|qr)/i.test(label) && cms.sections_visibility.dine_in_cta && cms.panel_switches.table_qr_enabled) {
      navigate('/table');
      return;
    }
    setSelectedCategory('featured');
    scrollToSection('chefs-picks');
  };

  const renderWebsiteSection = (secKey: WebsiteSectionKey): React.ReactNode => {
    switch (secKey) {
      case 'hero':
        if (!cms.sections_visibility.hero) return null;
        return (
          <section className="relative rounded-3xl overflow-hidden bg-[#0b1120] border border-slate-200/80 shadow-md min-h-[460px] lg:min-h-[540px] flex flex-col justify-between">
            <img
              src={sanitizeHeroImageSrc(cms.hero_bg_url || mapsConfig.websiteMedia.hero_bg_url)}
              alt={`${cms.brand_name} — Royal Dum Biryani & Charcoal Tandoor`}
              fetchPriority="high"
              decoding="async"
              onError={(e) => {
                const img = e.currentTarget as HTMLImageElement;
                const step = img.dataset['fallbackStep'] || '0';
                if (step === '0' && !img.src.includes('hero_restaurant_feast.jpg')) {
                  img.dataset['fallbackStep'] = '1';
                  img.src = '/images/hero_restaurant_feast.jpg';
                  return;
                }
                if (step !== '2' && !img.src.includes('hero_bg.png')) {
                  img.dataset['fallbackStep'] = '2';
                  img.src = '/images/hero_bg.png';
                  return;
                }
                if (step !== '3') {
                  img.dataset['fallbackStep'] = '3';
                  img.src = '/images/restaurant_exterior.png';
                }
              }}
              className="absolute inset-0 w-full h-full object-cover object-[72%_center] lg:object-right"
            />
            <div
              aria-hidden="true"
              className="hidden sm:block absolute inset-0 bg-gradient-to-r from-[#0b1120]/90 via-[#0b1120]/55 to-transparent"
            />
            <div
              aria-hidden="true"
              className="sm:hidden absolute inset-0 bg-gradient-to-t from-[#0b1120]/95 via-[#0b1120]/70 to-[#0b1120]/25"
            />

            {/* Structured Left Editorial Content */}
            <div className="relative z-10 p-6 sm:p-10 lg:p-12 max-w-xl flex-1 flex flex-col justify-center space-y-5">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] font-semibold uppercase tracking-[0.16em] text-emerald-300">
                <span className="inline-flex items-center gap-2">
                  <span
                    className={`w-2 h-2 rounded-full ${
                      effectiveStoreOnline ? 'bg-emerald-400 animate-pulse' : 'bg-red-400'
                    }`}
                  />
                  <span>{cms.brand_name} RESTAURANT &middot; EGRA</span>
                </span>
                {blocks.hero_trust_badge && (
                  <>
                    <span className="text-white/30" aria-hidden="true">
                      &middot;
                    </span>
                    <span className="inline-flex items-center gap-1 text-slate-200/90 normal-case tracking-normal font-medium text-xs">
                      <Star className="w-3.5 h-3.5 text-amber-400 fill-amber-400 shrink-0" />
                      <span>{blocks.hero_trust_badge}</span>
                    </span>
                  </>
                )}
              </div>

              <div className="space-y-3">
                <h1 className="font-display text-3xl sm:text-5xl lg:text-[52px] font-bold text-white tracking-tight leading-[1.06]">
                  {cms.hero_headline ||
                    mapsConfig.websiteMedia.hero_headline ||
                    'Royal Dum Biryani & Charcoal Tandoor, Crafted Fresh'}
                </h1>
                <p className="text-sm sm:text-base text-slate-200/90 leading-relaxed max-w-md">
                  {cms.hero_tagline ||
                    mapsConfig.websiteMedia.hero_tagline ||
                    'Slow-cooked copper-handi biryanis, smoky charcoal kebabs, Mughlai curries & wok specials from our Egra kitchen.'}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={handlePrimaryHeroAction}
                  className="px-6 py-3.5 rounded-xl bg-[#0c831f] hover:bg-[#096a18] text-white text-sm font-semibold inline-flex items-center gap-2 cursor-pointer shadow-sm transition-colors"
                  style={brandPrimary !== '#0c831f' ? { backgroundColor: brandPrimary } : undefined}
                >
                  <UtensilsCrossed className="w-4 h-4" />
                  <span>{heroPrimaryLabel}</span>
                  <ArrowDownRight className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  onClick={handleSecondaryHeroAction}
                  className="px-6 py-3.5 rounded-xl bg-white/10 hover:bg-white/20 backdrop-blur-md border border-white/25 text-white text-sm font-semibold inline-flex items-center gap-2 cursor-pointer transition-colors"
                >
                  <Flame className="w-4 h-4 text-emerald-300" />
                  <span>{heroSecondaryLabel}</span>
                </button>
              </div>
            </div>

            {/* Integrated Bottom Restaurant Hospitality Strip */}
            <div className="relative z-10 border-t border-white/15 bg-[#0b1120]/65 backdrop-blur-md px-6 sm:px-10 py-3.5">
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-6">
                <div className="min-w-0">
                  <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-emerald-300/90">
                    Signature Cuisine
                  </p>
                  <p className="text-xs sm:text-[13px] font-semibold text-white mt-0.5 truncate">
                    Dum Biryani &middot; Tandoor &middot; Curries
                  </p>
                </div>
                <div className="min-w-0">
                  <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-emerald-300/90">
                    Opening Hours
                  </p>
                  <p className="text-xs sm:text-[13px] font-semibold text-white mt-0.5 truncate">
                    {cms.opening_hours_text || '11:00 AM – 11:00 PM Daily'}
                  </p>
                </div>
                <div className="min-w-0">
                  <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-emerald-300/90">
                    Kitchen Catalog
                  </p>
                  <p className="text-xs sm:text-[13px] font-semibold text-white mt-0.5 truncate tabular-nums">
                    {menuItems.length}+ Fresh Veg &amp; Non-Veg Dishes
                  </p>
                </div>
                <div className="min-w-0">
                  <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-emerald-300/90">
                    Dining &amp; Delivery
                  </p>
                  <p className="text-xs sm:text-[13px] font-semibold text-white mt-0.5 truncate">
                    19 Tables &middot; Direct Egra Delivery
                  </p>
                </div>
              </div>
            </div>
          </section>
        );

      case 'trust_strip':
        if (cms.sections_visibility.trust_strip === false) return null;
        return (
          <StorefrontTrustBento
            dishCount={menuItems.length}
            maxKm={mapsConfig.deliveryPricing.max_delivery_distance_km}
            onOpenLocation={() => setLocationModalOpen(true)}
            onOpenTableQr={() => navigate('/table')}
            showTableQr={cms.sections_visibility.dine_in_cta && cms.panel_switches.table_qr_enabled}
            trustTexts={blocks}
          />
        );

      case 'promo_banner':
        if (!cms.sections_visibility.promo_banner || (!cms.promo_banner_title && !cms.promo_banner_url)) {
          return null;
        }
        return (
          <section className="rounded-3xl bg-white border border-[#e2e8f0] overflow-hidden grid grid-cols-1 md:grid-cols-12 items-center shadow-2xs">
            <div className="md:col-span-5 h-44 md:h-full bg-slate-100">
              <img
                src={cms.promo_banner_url || '/images/food_biryani.png'}
                alt={cms.promo_banner_title || 'Featured Offer'}
                loading="lazy"
                decoding="async"
                className="w-full h-full object-cover"
              />
            </div>
            <div className="md:col-span-7 p-5 sm:p-6 space-y-1.5">
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-orange-50 border border-orange-200 text-[#ea580c] text-[10px] font-extrabold uppercase tracking-wider">
                <Sparkles className="w-3 h-3" />
                <span>Featured Offer</span>
              </span>
              {cms.promo_banner_title && (
                <h2 className="font-display text-lg sm:text-xl font-extrabold text-[#0f172a]">
                  {cms.promo_banner_title}
                </h2>
              )}
              {cms.promo_banner_subtitle && (
                <p className="text-xs sm:text-sm text-[#64748b]">{cms.promo_banner_subtitle}</p>
              )}
            </div>
          </section>
        );

      case 'chefs_picks':
        if (cms.sections_visibility.chefs_picks === false || featuredItems.length === 0) return null;
        return (
          <section id="chefs-picks" className="space-y-4 scroll-mt-20">
            <SectionHeader
              kicker={blocks.chefs_picks_kicker}
              title={blocks.chefs_picks_title}
              subtitle={blocks.chefs_picks_subtitle}
              accentColor={cravingAccent}
              action={
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-orange-50 border border-orange-200 text-[11px] font-extrabold text-[#ea580c] tabular-nums">
                  <Flame className="w-3.5 h-3.5" />
                  <span>{featuredItems.length} Top Picks</span>
                </span>
              }
            />
            <div className="flex gap-3.5 overflow-x-auto pb-2 limra-no-scrollbar">
              {featuredItems.map((item) => {
                const qty = qtyOf(item.id);
                const isVeg = item.diet === 'veg' || item.diet === 'vegan';
                return (
                  <div
                    key={`pick-${item.id}`}
                    className="group shrink-0 w-48 sm:w-56 rounded-2xl bg-white border border-[#e2e8f0] hover:border-[#0c831f]/50 hover:shadow-[0_10px_24px_rgba(12,131,31,0.10)] transition-all overflow-hidden flex flex-col"
                  >
                    <div className="aspect-[4/3] bg-slate-100 relative overflow-hidden">
                      <img
                        src={item.image}
                        alt={item.name}
                        width={400}
                        height={300}
                        loading="lazy"
                        decoding="async"
                        onError={(e) => {
                          (e.currentTarget as HTMLImageElement).src = getCategoryPlaceholder(item.category);
                        }}
                        className="w-full h-full object-cover group-hover:scale-[1.05] transition-transform duration-300"
                      />
                      <span
                        className={`absolute top-2.5 left-2.5 w-4 h-4 rounded-[4px] border bg-white/95 flex items-center justify-center shadow-2xs ${
                          isVeg ? 'border-[#0c831f]' : 'border-[#dc2626]'
                        }`}
                      >
                        <span
                          className={`w-2 h-2 rounded-full ${
                            isVeg ? 'bg-[#0c831f]' : 'bg-[#dc2626]'
                          }`}
                        />
                      </span>
                      <span className="absolute top-2.5 right-2.5 inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full bg-[#ea580c] text-white text-[9px] font-extrabold uppercase tracking-wider shadow-xs">
                        <Star className="w-2.5 h-2.5 fill-current" />
                        <span>Bestseller</span>
                      </span>
                    </div>
                    <div className="p-3 flex-1 flex flex-col justify-between gap-2.5">
                      <p className="text-xs sm:text-sm font-bold text-[#0f172a] line-clamp-2 leading-snug">
                        {item.name}
                      </p>
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-baseline gap-1">
                          <span className="text-sm font-extrabold text-[#0f172a] tabular-nums">
                            ₹{item.price}
                          </span>
                          {item.mrp && item.mrp > item.price && (
                            <span className="text-[10px] text-[#64748b] line-through tabular-nums">
                              ₹{item.mrp}
                            </span>
                          )}
                        </div>
                        {qty > 0 ? (
                          <div className="inline-flex items-center rounded-xl bg-[#0c831f] text-white text-xs font-extrabold shadow-xs">
                            <button
                              type="button"
                              onClick={() => decrementCart(item.id)}
                              className="px-2 py-1.5 hover:bg-[#096a18] rounded-l-xl cursor-pointer transition-colors"
                              aria-label={`Remove ${item.name}`}
                            >
                              <Minus className="w-3 h-3" />
                            </button>
                            <span className="px-1.5 tabular-nums">{qty}</span>
                            <button
                              type="button"
                              onClick={() => addToCart(item)}
                              className="px-2 py-1.5 hover:bg-[#096a18] rounded-r-xl cursor-pointer transition-colors"
                              aria-label={`Add ${item.name}`}
                            >
                              <Plus className="w-3 h-3" />
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => addToCart(item)}
                            className="px-3 py-1.5 rounded-xl bg-[#0c831f] hover:bg-[#096a18] text-white text-[11px] font-extrabold cursor-pointer shadow-2xs transition-colors"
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
        );

      case 'combos':
        if (!cms.sections_visibility.combos || comboItems.length === 0) return null;
        return (
          <section id="storefront-combos" className="space-y-4 scroll-mt-20">
            <SectionHeader
              kicker="Value Meal Deals"
              title="Feast Combos & Meal Boxes"
              subtitle="Curated multi-dish pairings freshly packed for family dining & group orders."
              accentColor={cravingAccent}
              action={
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-orange-50 border border-orange-200 text-[11px] font-extrabold text-[#ea580c] tabular-nums">
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>{comboItems.length} Combos</span>
                </span>
              }
            />
            <div className="flex gap-3.5 overflow-x-auto pb-2 limra-no-scrollbar">
              {comboItems.map((item) => {
                const qty = qtyOf(item.id);
                const isVeg = item.diet === 'veg' || item.diet === 'vegan';
                return (
                  <div
                    key={`combo-${item.id}`}
                    className="group shrink-0 w-56 sm:w-64 rounded-2xl bg-white border border-[#e2e8f0] hover:border-[#0c831f]/50 hover:shadow-[0_10px_24px_rgba(12,131,31,0.10)] transition-all overflow-hidden flex flex-col"
                  >
                    <div className="aspect-[4/3] bg-slate-100 relative overflow-hidden">
                      <img
                        src={item.image}
                        alt={item.name}
                        width={400}
                        height={300}
                        loading="lazy"
                        decoding="async"
                        onError={(e) => {
                          (e.currentTarget as HTMLImageElement).src = getCategoryPlaceholder(item.category);
                        }}
                        className="w-full h-full object-cover group-hover:scale-[1.05] transition-transform duration-300"
                      />
                      <span
                        className={`absolute top-2.5 left-2.5 w-4 h-4 rounded-[4px] border bg-white/95 flex items-center justify-center shadow-2xs ${
                          isVeg ? 'border-[#0c831f]' : 'border-[#dc2626]'
                        }`}
                      >
                        <span
                          className={`w-2 h-2 rounded-full ${
                            isVeg ? 'bg-[#0c831f]' : 'bg-[#dc2626]'
                          }`}
                        />
                      </span>
                      <span className="absolute top-2.5 right-2.5 inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full bg-[#0c831f] text-white text-[9px] font-extrabold uppercase tracking-wider shadow-xs">
                        <span>Combo</span>
                      </span>
                    </div>
                    <div className="p-3 flex-1 flex flex-col justify-between gap-2.5">
                      <div>
                        <p className="text-xs sm:text-sm font-bold text-[#0f172a] line-clamp-2 leading-snug">
                          {item.name}
                        </p>
                        {item.description && (
                          <p className="text-[11px] text-[#64748b] line-clamp-2 mt-0.5">{item.description}</p>
                        )}
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-baseline gap-1">
                          <span className="text-sm font-extrabold text-[#0f172a] tabular-nums">
                            ₹{item.price}
                          </span>
                          {item.mrp && item.mrp > item.price && (
                            <span className="text-[10px] text-[#64748b] line-through tabular-nums">
                              ₹{item.mrp}
                            </span>
                          )}
                        </div>
                        {qty > 0 ? (
                          <div className="inline-flex items-center rounded-xl bg-[#0c831f] text-white text-xs font-extrabold shadow-xs">
                            <button
                              type="button"
                              onClick={() => decrementCart(item.id)}
                              className="px-2 py-1.5 hover:bg-[#096a18] rounded-l-xl cursor-pointer transition-colors"
                              aria-label={`Remove ${item.name}`}
                            >
                              <Minus className="w-3 h-3" />
                            </button>
                            <span className="px-1.5 tabular-nums">{qty}</span>
                            <button
                              type="button"
                              onClick={() => addToCart(item)}
                              className="px-2 py-1.5 hover:bg-[#096a18] rounded-r-xl cursor-pointer transition-colors"
                              aria-label={`Add ${item.name}`}
                            >
                              <Plus className="w-3 h-3" />
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => addToCart(item)}
                            className="px-3 py-1.5 rounded-xl bg-[#0c831f] hover:bg-[#096a18] text-white text-[11px] font-extrabold cursor-pointer shadow-2xs transition-colors"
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
        );

      case 'full_menu':
        if (cms.sections_visibility.full_menu === false) return null;
        return (
          <section id="storefront-menu" className="space-y-4 scroll-mt-20">
            {/* Mobile Search Bar */}
            <div className="md:hidden relative">
              <Search className="w-4 h-4 text-[#64748b] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={cms.search_placeholder || 'Search biryani, tandoori, momos, shakes…'}
                className="w-full pl-10 pr-9 py-2.5 rounded-2xl border border-[#e2e8f0] bg-white text-xs font-medium text-[#0f172a] shadow-2xs"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear mobile search"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-full text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <SectionHeader
              kicker={blocks.menu_kicker}
              title={`${blocks.menu_title} (${filteredMenu.length})`}
              subtitle={blocks.menu_subtitle}
              accentColor={brandPrimary}
              action={
                <label className="inline-flex items-center gap-2 px-3.5 py-2 rounded-full bg-white border border-[#e2e8f0] hover:border-[#0c831f] text-xs font-bold cursor-pointer shadow-2xs transition-colors">
                  <input
                    type="checkbox"
                    checked={vegOnly}
                    onChange={(e) => setVegOnly(e.target.checked)}
                    className="accent-[#0c831f] w-3.5 h-3.5"
                  />
                  <span className="w-2.5 h-2.5 rounded-[3px] border border-[#0c831f] flex items-center justify-center">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#0c831f]" />
                  </span>
                  <span className="text-[#0c831f]">{blocks.veg_only_label}</span>
                </label>
              }
            />

            {/* Mood Craving & Category Filter Strip */}
            <div className="flex gap-2 overflow-x-auto pb-2 limra-no-scrollbar">
              <button
                type="button"
                onClick={() => {
                  setSelectedCategory('all');
                  setUnder199Only(false);
                }}
                className={`px-4 py-2 rounded-full text-xs font-bold whitespace-nowrap border inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                  selectedCategory === 'all' && !under199Only
                    ? 'bg-[#0c831f] text-white border-[#0c831f] shadow-xs'
                    : 'bg-white text-slate-700 border-[#e2e8f0] hover:border-[#0c831f]/50 hover:bg-[#f0fdf4]/60'
                }`}
              >
                <UtensilsCrossed className="w-3.5 h-3.5" />
                <span>All Dishes</span>
              </button>

              <button
                type="button"
                onClick={() => setSelectedCategory(selectedCategory === 'featured' ? 'all' : 'featured')}
                className={`px-3.5 py-2 rounded-full text-xs font-bold whitespace-nowrap border inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                  selectedCategory === 'featured'
                    ? 'bg-[#ea580c] text-white border-[#ea580c] shadow-xs'
                    : 'bg-orange-50/80 text-[#ea580c] border-orange-200 hover:bg-orange-100'
                }`}
              >
                <Flame className="w-3.5 h-3.5" />
                <span>Bestsellers</span>
              </button>

              <button
                type="button"
                onClick={() => setUnder199Only((v) => !v)}
                className={`px-3.5 py-2 rounded-full text-xs font-bold whitespace-nowrap border inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                  under199Only
                    ? 'bg-[#ea580c] text-white border-[#ea580c] shadow-xs'
                    : 'bg-white text-[#ea580c] border-orange-200 hover:bg-orange-50'
                }`}
              >
                <Tag className="w-3.5 h-3.5" />
                <span>Under ₹199</span>
              </button>

              <button
                type="button"
                onClick={() => setVegOnly((v) => !v)}
                className={`px-3.5 py-2 rounded-full text-xs font-bold whitespace-nowrap border inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                  vegOnly
                    ? 'bg-[#0c831f] text-white border-[#0c831f] shadow-xs'
                    : 'bg-[#f0fdf4] text-[#0c831f] border-[#bbf7d0] hover:bg-[#dcfce7]'
                }`}
              >
                <span
                  className={`w-2 h-2 rounded-full ${vegOnly ? 'bg-white' : 'bg-[#0c831f]'}`}
                />
                <span>{blocks.veg_only_label}</span>
              </button>

              {categoriesPresent.map((cat) => {
                const label =
                  categoryOverrideMap.get(cat.toLowerCase())?.label ||
                  CATEGORY_LABELS[cat] ||
                  cat;
                const active = selectedCategory === cat;
                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setSelectedCategory(cat)}
                    className={`px-3.5 py-2 rounded-full text-xs font-bold whitespace-nowrap border cursor-pointer transition-colors ${
                      active
                        ? 'bg-[#0c831f] text-white border-[#0c831f] shadow-xs'
                        : 'bg-white text-slate-700 border-[#e2e8f0] hover:border-[#0c831f]/50 hover:bg-[#f0fdf4]/60'
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>

            {showMenuSkeletons ? (
              <div
                data-testid="menu-skeleton-grid"
                aria-busy="true"
                className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-4"
              >
                {Array.from({ length: 8 }, (_, idx) => (
                  <div
                    key={`menu-skel-${idx}`}
                    className="rounded-2xl bg-white border border-[#e2e8f0] overflow-hidden p-3 space-y-2.5"
                  >
                    <div className="aspect-[4/3] rounded-xl limra-shimmer" />
                    <div className="h-4 w-3/4 rounded limra-shimmer" />
                    <div className="h-3 w-1/2 rounded limra-shimmer" />
                    <div className="flex items-center justify-between pt-1">
                      <div className="h-4 w-12 rounded limra-shimmer" />
                      <div className="h-7 w-16 rounded-xl limra-shimmer" />
                    </div>
                  </div>
                ))}
              </div>
            ) : filteredMenu.length === 0 ? (
              <EmptyStateCard
                icon={UtensilsCrossed}
                title="No dishes match your current filter"
                description="Try switching back to All Dishes, clearing the Pure Veg / Under ₹199 filters, or searching another dish."
                actionLabel="Reset All Filters"
                onAction={() => {
                  setSelectedCategory('all');
                  setVegOnly(false);
                  setUnder199Only(false);
                  setSearchQuery('');
                }}
              />
            ) : (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3.5 sm:gap-4">
                  {visibleMenu.map((item) => {
                    const qty = qtyOf(item.id);
                    const isVeg = item.diet === 'veg' || item.diet === 'vegan';
                    const soldOut = item.available === false;
                    return (
                      <div
                        key={item.id}
                        className={`group rounded-2xl bg-white border border-[#e2e8f0] hover:border-[#0c831f]/50 hover:shadow-[0_10px_26px_rgba(12,131,31,0.10)] transition-all overflow-hidden flex flex-col justify-between ${
                          soldOut ? 'opacity-60' : ''
                        }`}
                      >
                        <div>
                          <div className="aspect-[4/3] bg-slate-100 relative overflow-hidden">
                            <img
                              src={item.image}
                              alt={item.name}
                              width={400}
                              height={300}
                              loading="lazy"
                              decoding="async"
                              onError={(e) => {
                                (e.currentTarget as HTMLImageElement).src = getCategoryPlaceholder(item.category);
                              }}
                              className="w-full h-full object-cover group-hover:scale-[1.05] transition-transform duration-300"
                            />
                            <span className="absolute top-2.5 left-2.5 px-2.5 py-0.5 rounded-full bg-white/95 backdrop-blur-xs text-[10px] font-extrabold text-slate-800 border border-[#e2e8f0] shadow-2xs max-w-[78%] truncate">
                              {categoryOverrideMap.get(item.category.toLowerCase())?.label ||
                                CATEGORY_LABELS[item.category] ||
                                item.category}
                            </span>
                            {item.featured && (
                              <span className="absolute bottom-2 right-2 inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full bg-[#ea580c] text-white text-[9px] font-extrabold uppercase shadow-xs">
                                <Flame className="w-2.5 h-2.5" />
                                <span>Popular</span>
                              </span>
                            )}
                          </div>

                          <div className="p-3 space-y-1">
                            <div className="flex items-start gap-1.5">
                              <span
                                className={`mt-1 w-3.5 h-3.5 rounded-[3px] border shrink-0 flex items-center justify-center ${
                                  isVeg ? 'border-[#0c831f]' : 'border-[#dc2626]'
                                }`}
                              >
                                <span
                                  className={`w-1.5 h-1.5 rounded-full ${
                                    isVeg ? 'bg-[#0c831f]' : 'bg-[#dc2626]'
                                  }`}
                                />
                              </span>
                              <h3 className="text-xs sm:text-sm font-bold text-[#0f172a] leading-snug line-clamp-2">
                                {item.name}
                              </h3>
                            </div>
                            {item.description && (
                              <p className="text-[11px] text-[#64748b] line-clamp-2">{item.description}</p>
                            )}
                          </div>
                        </div>

                        <div className="px-3 pb-3 pt-1 flex items-center justify-between gap-2">
                          <div className="flex items-baseline gap-1.5 min-w-0">
                            <span className="text-sm font-extrabold text-[#0f172a] tabular-nums">
                              ₹{item.price}
                            </span>
                            {item.mrp && item.mrp > item.price && (
                              <span className="text-[11px] text-[#64748b] line-through tabular-nums">
                                ₹{item.mrp}
                              </span>
                            )}
                          </div>
                          {soldOut ? (
                            <span className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-500 text-[11px] font-bold">
                              Sold Out
                            </span>
                          ) : qty > 0 ? (
                            <div className="inline-flex items-center rounded-xl bg-[#0c831f] text-white text-xs font-extrabold shadow-xs">
                              <button
                                type="button"
                                onClick={() => decrementCart(item.id)}
                                className="p-1.5 hover:bg-[#096a18] rounded-l-xl cursor-pointer transition-colors"
                                aria-label={`Decrease ${item.name}`}
                              >
                                <Minus className="w-3.5 h-3.5" />
                              </button>
                              <span className="px-1.5 tabular-nums">{qty}</span>
                              <button
                                type="button"
                                onClick={() => addToCart(item)}
                                className="p-1.5 hover:bg-[#096a18] rounded-r-xl cursor-pointer transition-colors"
                                aria-label={`Increase ${item.name}`}
                              >
                                <Plus className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => addToCart(item)}
                              className="px-3 py-1.5 rounded-xl bg-[#0c831f] hover:bg-[#096a18] text-white text-xs font-extrabold cursor-pointer shadow-2xs transition-colors"
                            >
                              + ADD
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
                {remainingMenuCount > 0 && (
                  <div className="flex justify-center pt-2">
                    <button
                      type="button"
                      onClick={() => setVisibleCount((prev) => prev + MENU_PAGE_SIZE)}
                      className="px-5 py-2.5 rounded-2xl bg-white hover:bg-[#f0fdf4] border border-[#e2e8f0] hover:border-[#bbf7d0] text-xs font-extrabold text-[#0c831f] shadow-2xs cursor-pointer transition-colors"
                    >
                      Load More Dishes ({remainingMenuCount} remaining)
                    </button>
                  </div>
                )}
              </>
            )}
          </section>
        );

      case 'about_letter':
        if (!cms.sections_visibility.about_letter || !cms.about_body_letter) return null;
        return (
          <section className="rounded-3xl bg-white border border-[#e2e8f0] shadow-xs overflow-hidden grid grid-cols-1 lg:grid-cols-12">
            <div className="lg:col-span-5 bg-slate-100 min-h-[240px] overflow-hidden">
              <img
                src={cms.about_photo_url || cms.exterior_photo_url || '/images/restaurant_exterior.png'}
                alt={cms.about_title}
                loading="lazy"
                decoding="async"
                onError={(e) => {
                  (e.currentTarget as HTMLImageElement).src = '/images/restaurant_exterior.png';
                }}
                className="w-full h-full object-cover"
              />
            </div>
            <div className="lg:col-span-7 p-6 sm:p-9 flex flex-col justify-center space-y-3 bg-gradient-to-br from-white to-[#f0fdf4]/45">
              <span className="text-[11px] font-extrabold uppercase tracking-[0.14em] text-[#0c831f]">
                {cms.about_subtitle || 'Our Story'}
              </span>
              <h2 className="font-display text-2xl sm:text-3xl font-extrabold text-[#0f172a] tracking-tight">
                {cms.about_title}
              </h2>
              <div className="text-xs sm:text-sm text-[#475569] leading-relaxed whitespace-pre-line">
                {cms.about_body_letter}
              </div>
            </div>
          </section>
        );

      case 'blog_posts':
        if (!cms.sections_visibility.blog_posts || blogPosts.length === 0) return null;
        return (
          <section className="space-y-4">
            <SectionHeader
              kicker={blocks.blog_kicker}
              title={blocks.blog_title}
              accentColor={brandPrimary}
              action={
                <span className="px-3 py-1 rounded-full bg-[#f0fdf4] border border-[#bbf7d0] text-[11px] font-extrabold text-[#0c831f]">
                  {blogPosts.length} Published
                </span>
              }
            />
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {blogPosts.slice(0, 6).map((post) => (
                <article
                  key={post.id}
                  className="group limra-bento-card overflow-hidden flex flex-col"
                >
                  <div className="h-44 bg-slate-100 overflow-hidden">
                    <img
                      src={post.cover_image_url || '/images/food_biryani.png'}
                      alt={post.title}
                      loading="lazy"
                      decoding="async"
                      onError={(e) => {
                        (e.currentTarget as HTMLImageElement).src = '/images/food_biryani.png';
                      }}
                      className="w-full h-full object-cover group-hover:scale-[1.04] transition-transform duration-300"
                    />
                  </div>
                  <div className="p-4 flex-1 flex flex-col justify-between gap-2.5">
                    <div className="space-y-1.5">
                      <span className="inline-block px-2.5 py-0.5 rounded-full bg-[#f0fdf4] border border-[#bbf7d0] text-[#0c831f] text-[10px] font-extrabold uppercase tracking-wider">
                        {post.category}
                      </span>
                      <h3 className="font-display text-base font-extrabold text-[#0f172a] line-clamp-2 leading-snug">
                        {post.title}
                      </h3>
                      <p className="text-xs text-[#64748b] line-clamp-3 leading-relaxed">
                        {post.excerpt || post.content}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActivePostId(post.id)}
                      className="self-start inline-flex items-center gap-1 text-xs font-extrabold text-[#0c831f] hover:underline cursor-pointer"
                    >
                      <span>Read Full Story</span>
                      <ArrowUpRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </article>
              ))}
            </div>
          </section>
        );

      case 'gallery':
        if (!cms.sections_visibility.gallery || visibleGallery.length === 0) return null;
        return (
          <section className="space-y-4">
            <SectionHeader
              kicker={blocks.gallery_kicker}
              title={blocks.gallery_title}
              accentColor={brandPrimary}
            />
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3.5">
              {visibleGallery.map((img) => (
                <figure
                  key={img.id}
                  className="group limra-bento-card overflow-hidden"
                >
                  <div className="aspect-[4/3] bg-slate-100 overflow-hidden">
                    <img
                      src={img.url}
                      alt={img.caption || cms.brand_name}
                      loading="lazy"
                      className="w-full h-full object-cover group-hover:scale-[1.04] transition-transform duration-300"
                    />
                  </div>
                  {img.caption && (
                    <figcaption className="px-3 py-2 text-[11px] font-semibold text-[#64748b] truncate">
                      {img.caption}
                    </figcaption>
                  )}
                </figure>
              ))}
            </div>
          </section>
        );

      case 'order_tracker':
        if (!cms.sections_visibility.order_tracker) return null;
        return (
          <section className="rounded-3xl bg-white border border-[#e2e8f0] p-5 sm:p-6 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4 bg-gradient-to-r from-white via-white to-[#f0fdf4]/70">
            <div className="space-y-1">
              <p className="text-[10px] font-extrabold uppercase tracking-[0.14em] text-[#0c831f]">
                {blocks.tracker_kicker}
              </p>
              <h3 className="font-display text-lg font-extrabold text-[#0f172a]">
                {blocks.tracker_title}
              </h3>
              <p className="text-xs text-[#64748b]">
                {blocks.tracker_subtitle}
              </p>
            </div>
            <div className="space-y-1.5">
              <form onSubmit={handleGuestTrackLookup} className="flex flex-wrap gap-2 items-center">
                <input
                  type="text"
                  value={guestTrackId}
                  onChange={(e) => setGuestTrackId(e.target.value)}
                  placeholder="Order Number / Order ID"
                  className="px-3.5 py-2.5 rounded-xl border border-[#e2e8f0] bg-white text-xs text-[#0f172a] w-full sm:w-48 focus:outline-none focus:border-[#0c831f]"
                />
                <input
                  type="tel"
                  maxLength={10}
                  value={guestTrackPhone}
                  onChange={(e) => setGuestTrackPhone(e.target.value.replace(/\D/g, '').slice(0, 10))}
                  placeholder="10-digit phone"
                  className="px-3.5 py-2.5 rounded-xl border border-[#e2e8f0] bg-white text-xs text-[#0f172a] w-full sm:w-36 focus:outline-none focus:border-[#0c831f]"
                />
                <button
                  type="submit"
                  className="w-full sm:w-auto px-4 py-2.5 rounded-xl bg-[#0c831f] hover:bg-[#096a18] text-white text-xs font-extrabold cursor-pointer transition-colors"
                >
                  {blocks.tracker_cta_label}
                </button>
              </form>
              {guestTrackErr && <p className="text-xs text-red-600 font-semibold">{guestTrackErr}</p>}
            </div>
          </section>
        );

      default:
        return null;
    }
  };

  if (cms.maintenance_mode) {
    return (
      <div className="min-h-screen bg-[#f8fafc] flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-3xl bg-white border border-[#e2e8f0] shadow-xl p-8 text-center space-y-4">
          <img
            src={cms.logo_url || '/images/logo.png'}
            alt={cms.brand_name}
            className="w-16 h-16 rounded-full mx-auto object-cover border-2 border-[#0c831f]"
          />
          <h1 className="font-display text-2xl font-extrabold text-[#0f172a]">{cms.brand_name}</h1>
          <p className="text-sm text-[#64748b] leading-relaxed">{cms.maintenance_message}</p>
          {cms.phone && (
            <a
              href={`tel:${cms.phone}`}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#0c831f] hover:bg-[#096a18] text-white text-xs font-extrabold no-underline transition-colors"
            >
              <Phone className="w-3.5 h-3.5" />
              <span>Call {cms.phone}</span>
            </a>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#f8fafc] text-[#0f172a] flex flex-col overflow-x-clip">
      {/* Toast Notification */}
      {toastMsg && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[60] px-4 py-2.5 rounded-full bg-[#0f172a] text-white text-xs font-bold shadow-xl border border-white/10 max-w-[92vw] truncate">
          {toastMsg}
        </div>
      )}

      {/* Top Announcement / Festival Offer Ticker */}
      {cms.announcement_enabled && cms.sections_visibility.announcement && cms.announcement_text && (
        <div
          className="text-white text-xs font-bold text-center py-2 px-4"
          style={{ backgroundColor: brandPrimary }}
        >
          {cms.announcement_link ? (
            <button
              type="button"
              onClick={() => navigate(cms.announcement_link)}
              className="underline cursor-pointer"
            >
              {cms.announcement_text}
            </button>
          ) : (
            <span>{cms.announcement_text}</span>
          )}
        </div>
      )}

      {/* Store Paused Banner */}
      {!effectiveStoreOnline && (
        <div className="bg-[#dc2626] text-white text-xs font-bold text-center py-2 px-4">
          Online ordering is currently paused by {cms.brand_name} Kitchen. You can still browse the full menu.
        </div>
      )}

      {/* Clean /table-Style Sticky Glass Header */}
      <header className="sticky top-0 z-40 limra-glass-nav shadow-2xs">
        <div className="max-w-7xl mx-auto px-3 sm:px-6 py-2.5 flex items-center justify-between gap-2 sm:gap-3">
          {/* Brand Logo + Live StatusPill + Egra GPS Pin Pill */}
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src={cms.logo_url || mapsConfig.websiteMedia.profile_photo_url || '/images/logo.png'}
              alt={cms.brand_name}
              className="w-10 h-10 rounded-full object-cover border-2 border-[#0c831f] shrink-0 shadow-xs bg-white"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-display font-extrabold text-base sm:text-lg tracking-tight text-[#0f172a] truncate">
                  {cms.brand_name}
                </span>
                <span className="hidden sm:inline-flex shrink-0">
                  <StatusPill
                    label={effectiveStoreOnline ? cms.header_badge_text || 'Open · Egra' : 'Paused'}
                    tone={effectiveStoreOnline ? 'success' : 'danger'}
                    pulse={effectiveStoreOnline}
                  />
                </span>
              </div>
              <button
                type="button"
                onClick={() => setLocationModalOpen(true)}
                className="mt-0.5 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#f0fdf4] hover:bg-[#dcfce7] border border-[#bbf7d0] text-[11px] font-bold text-[#0c831f] max-w-[170px] sm:max-w-[260px] cursor-pointer transition-colors"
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

          {/* Desktop Debounced Search Bar */}
          <div className="hidden md:flex flex-1 max-w-md relative">
            <Search className="w-4 h-4 text-[#64748b] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={cms.search_placeholder || 'Search biryani, tandoori, momos, shakes…'}
              className="w-full pl-10 pr-8 py-2.5 rounded-full border border-[#e2e8f0] bg-[#f8fafc] focus:bg-white focus:border-[#0c831f] text-xs font-medium text-[#0f172a] transition-colors"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-full text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Right Action Controls */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {cms.sections_visibility.dine_in_cta && cms.panel_switches.table_qr_enabled && (
              <button
                type="button"
                onClick={() => navigate('/table')}
                className="hidden sm:inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-[#e2e8f0] bg-white hover:bg-[#f0fdf4] hover:border-[#bbf7d0] text-xs font-bold text-[#0f172a] cursor-pointer transition-colors"
              >
                <QrCode className="w-3.5 h-3.5 text-[#0c831f]" />
                <span>Table QR</span>
              </button>
            )}

            {trackedOrder && (
              <button
                type="button"
                onClick={() => setTrackerOpen(true)}
                className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-2 rounded-xl bg-[#f0fdf4] border border-[#bbf7d0] text-[#0c831f] text-xs font-extrabold cursor-pointer transition-colors hover:bg-[#dcfce7]"
              >
                <Clock className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Track #{trackedOrder.order_number}</span>
                <span className="sm:hidden">Track</span>
              </button>
            )}

            {cms.sections_visibility.whatsapp_fab && cms.whatsapp_number && (
              <a
                href={`https://wa.me/${cms.whatsapp_number}?text=${encodeURIComponent(`Hello ${cms.brand_name}, I have a query about my order.`)}`}
                target="_blank"
                rel="noreferrer"
                aria-label="Chat on WhatsApp"
                className="hidden lg:inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-[#bbf7d0] bg-[#f0fdf4] hover:bg-[#dcfce7] text-[#0c831f] text-xs font-extrabold no-underline transition-colors"
              >
                <MessageCircle className="w-3.5 h-3.5 shrink-0" />
                <span>WhatsApp</span>
              </a>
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
              aria-label={authUserPresent ? 'Open account' : 'Sign in'}
              className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-2 rounded-xl border border-[#e2e8f0] bg-white hover:bg-[#f8fafc] text-xs font-bold text-[#0f172a] cursor-pointer transition-colors"
            >
              <User className="w-3.5 h-3.5 text-[#0c831f]" />
              <span className="hidden sm:inline">
                {authUserPresent ? profile?.name?.split(' ')[0] || 'Account' : 'Sign In'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setCartOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 sm:px-3.5 py-2 rounded-xl bg-[#0c831f] hover:bg-[#096a18] text-white text-xs font-extrabold shadow-xs cursor-pointer transition-colors"
              style={brandPrimary !== '#0c831f' ? { backgroundColor: brandPrimary } : undefined}
            >
              <ShoppingBag className="w-3.5 h-3.5" />
              <span className="tabular-nums">{cartItemCount}</span>
              {cartItemCount > 0 && (
                <span className="hidden sm:inline tabular-nums">· {formatBillAmount(billing.grandTotal)}</span>
              )}
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-3 sm:px-6 py-4 sm:py-6 space-y-8 pb-28 limra-page-enter">
        {sectionOrder.map((secKey) => {
          const sectionNode = renderWebsiteSection(secKey);
          if (!sectionNode) return null;
          return <React.Fragment key={secKey}>{sectionNode}</React.Fragment>;
        })}
      </main>

      {/* Blog / Letter Reader Modal */}
      {activePost && (
        <div
          className="fixed inset-0 z-[70] bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setActivePostId(null);
          }}
        >
          <div className="max-w-2xl w-full max-h-[85vh] overflow-y-auto rounded-3xl bg-white border border-[#e2e8f0] shadow-2xl">
            {activePost.cover_image_url && (
              <div className="h-56 bg-slate-100 overflow-hidden">
                <img
                  src={activePost.cover_image_url}
                  alt={activePost.title}
                  className="w-full h-full object-cover"
                />
              </div>
            )}
            <div className="p-6 space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <span className="text-[10px] font-extrabold uppercase tracking-wider text-[#0c831f]">
                    {activePost.category} · By {activePost.author_name}
                  </span>
                  <h2 className="font-display text-2xl font-extrabold text-[#0f172a] mt-1">
                    {activePost.title}
                  </h2>
                  {activePost.subtitle && (
                    <p className="text-xs text-[#64748b] mt-0.5">{activePost.subtitle}</p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setActivePostId(null)}
                  aria-label="Close article"
                  className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-500 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="text-sm text-slate-700 leading-relaxed whitespace-pre-line pt-2 border-t border-[#e2e8f0]">
                {activePost.content}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Multi-Column Slate-Emerald Footer (CMS Controlled) */}
      <footer className="limra-spotlight-dark text-slate-300 text-xs py-10 px-4 mt-auto border-t border-white/10">
        <div className="max-w-7xl mx-auto grid grid-cols-1 md:grid-cols-12 gap-8">
          <div className="md:col-span-6 space-y-2.5">
            <div className="flex items-center gap-2.5">
              <img
                src={cms.logo_url || '/images/logo.png'}
                alt={cms.brand_name}
                className="w-9 h-9 rounded-full object-cover border-2 border-[#0c831f] bg-white"
              />
              <div>
                <p className="font-display font-extrabold text-base text-white">{cms.brand_name}</p>
                <p className="text-[11px] text-emerald-400 font-semibold">{cms.opening_hours_text}</p>
              </div>
            </div>
            <p className="text-slate-400 leading-relaxed max-w-md">
              {cms.address} &middot; GST SAC {SAC_RESTAURANT_SERVICE}
            </p>
            {cms.footer_tagline && <p className="text-slate-300/90">{cms.footer_tagline}</p>}
          </div>

          <div className="md:col-span-3 space-y-2">
            <p className="text-[10px] font-extrabold uppercase tracking-[0.14em] text-emerald-400">
              Contact &amp; Directions
            </p>
            <div className="flex flex-col gap-2">
              {cms.phone && (
                <a
                  href={`tel:${cms.phone}`}
                  className="inline-flex items-center gap-1.5 text-slate-200 hover:text-emerald-300 no-underline transition-colors"
                >
                  <Phone className="w-3.5 h-3.5 text-emerald-400" />
                  <span>{cms.phone}</span>
                </a>
              )}
              {cms.google_maps_url && (
                <a
                  href={cms.google_maps_url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 text-slate-200 hover:text-emerald-300 no-underline transition-colors"
                >
                  <MapPin className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Open Google Maps</span>
                  <ArrowUpRight className="w-3 h-3" />
                </a>
              )}
              <div className="flex flex-wrap gap-3 pt-1">
                {cms.instagram_url && (
                  <a
                    href={cms.instagram_url}
                    target="_blank"
                    rel="noreferrer"
                    className="text-slate-300 hover:text-white underline"
                  >
                    Instagram
                  </a>
                )}
                {cms.facebook_url && (
                  <a
                    href={cms.facebook_url}
                    target="_blank"
                    rel="noreferrer"
                    className="text-slate-300 hover:text-white underline"
                  >
                    Facebook
                  </a>
                )}
              </div>
            </div>
          </div>

          <div className="md:col-span-3 space-y-2">
            <p className="text-[10px] font-extrabold uppercase tracking-[0.14em] text-emerald-400">
              Quick Links
            </p>
            <div className="flex flex-col items-start gap-2">
              <button
                type="button"
                onClick={() => navigate('/privacy')}
                className="text-slate-300 hover:text-white transition-colors cursor-pointer"
              >
                Privacy Policy &amp; Terms
              </button>
              {cms.sections_visibility.dine_in_cta && cms.panel_switches.table_qr_enabled && (
                <button
                  type="button"
                  onClick={() => navigate('/table')}
                  className="text-slate-300 hover:text-white transition-colors cursor-pointer"
                >
                  Table QR Dining
                </button>
              )}
              <button
                type="button"
                onClick={() => navigate('/admin-login')}
                className="text-slate-300 hover:text-white transition-colors cursor-pointer"
              >
                Staff &amp; Admin Portal
              </button>
            </div>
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
              className="pointer-events-auto w-full max-w-md px-4 py-2.5 rounded-2xl bg-[#0f172a] text-white shadow-xl flex items-center justify-between text-xs font-bold cursor-pointer border border-emerald-400/40"
            >
              <span className="flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                Order #{trackedOrder.order_number} &middot; {String(activeStage || 'pending').replace(/_/g, ' ').toUpperCase()}
              </span>
              <span className="text-emerald-300 flex items-center gap-0.5">
                Live Tracker <ChevronRight className="w-3.5 h-3.5" />
              </span>
            </button>
          )}
          {cartItemCount > 0 && !cartOpen && (
            <button
              type="button"
              onClick={() => setCartOpen(true)}
              className="pointer-events-auto w-full max-w-md px-4 py-3 rounded-2xl bg-[#0c831f] hover:bg-[#096a18] text-white shadow-2xl flex items-center justify-between cursor-pointer transition-colors"
            >
              <div className="text-left">
                <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-100">
                  {cartItemCount} {cartItemCount === 1 ? 'Item' : 'Items'} in Cart
                </p>
                <p className="text-sm font-extrabold tabular-nums">
                  {formatBillAmount(billing.grandTotal)}
                </p>
              </div>
              <span className="px-3.5 py-1.5 rounded-xl bg-white text-[#0c831f] text-xs font-extrabold flex items-center gap-1">
                View Cart <ChevronRight className="w-4 h-4" />
              </span>
            </button>
          )}
        </div>
      )}

      {/* Cart & Checkout Drawer */}
      {cartOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex justify-end"
          onClick={(e) => {
            if (e.target === e.currentTarget) setCartOpen(false);
          }}
        >
          <div className="w-full max-w-md bg-white h-full flex flex-col shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[#e2e8f0] bg-[#f8fafc] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShoppingBag className="w-5 h-5 text-[#0c831f]" />
                <h2 className="text-base font-extrabold text-[#0f172a]">Your Cart &amp; Checkout</h2>
              </div>
              <button
                type="button"
                onClick={() => setCartOpen(false)}
                aria-label="Close cart"
                className="w-8 h-8 rounded-full hover:bg-slate-200/70 flex items-center justify-center text-slate-500 cursor-pointer transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              {cart.length === 0 ? (
                <div className="py-16 text-center space-y-3 text-[#64748b]">
                  <div className="w-12 h-12 rounded-2xl bg-[#f0fdf4] border border-[#bbf7d0] text-[#0c831f] mx-auto flex items-center justify-center">
                    <ShoppingBag className="w-5 h-5" />
                  </div>
                  <p className="text-sm font-bold text-[#0f172a]">Your cart is empty</p>
                  <p className="text-xs">Add biryani, kebabs or drinks from the menu to get started.</p>
                </div>
              ) : (
                <>
                  {/* Mode Switch (CMS Controlled) */}
                  <div className="grid grid-cols-2 gap-1.5 p-1 rounded-2xl bg-[#f8fafc] border border-[#e2e8f0]">
                    <button
                      type="button"
                      disabled={!cms.delivery_enabled}
                      onClick={() => setOrderMode('delivery')}
                      className={`py-2 rounded-xl text-xs font-extrabold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed transition-colors ${
                        orderMode === 'delivery'
                          ? 'bg-[#0c831f] text-white shadow-2xs'
                          : 'text-[#64748b] hover:text-[#0f172a]'
                      }`}
                    >
                      <Truck className="w-3.5 h-3.5" />
                      <span>{cms.delivery_enabled ? 'Delivery' : 'Delivery Off'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={!cms.pickup_enabled}
                      onClick={() => setOrderMode('pickup')}
                      className={`py-2 rounded-xl text-xs font-extrabold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed transition-colors ${
                        orderMode === 'pickup'
                          ? 'bg-[#0c831f] text-white shadow-2xs'
                          : 'text-[#64748b] hover:text-[#0f172a]'
                      }`}
                    >
                      <Store className="w-3.5 h-3.5" />
                      <span>{cms.pickup_enabled ? 'Self-Pickup' : 'Pickup Off'}</span>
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
                        className="p-2.5 rounded-2xl border border-[#e2e8f0] bg-[#f8fafc] flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-bold text-[#0f172a] truncate">{item.name}</p>
                          <p className="text-[11px] text-[#64748b] tabular-nums">
                            ₹{item.price} × {qty} = <strong className="text-[#0f172a]">₹{(item.price * qty).toFixed(2)}</strong>
                          </p>
                        </div>
                        <div className="inline-flex items-center rounded-xl bg-white border border-[#e2e8f0] text-xs font-extrabold text-[#0c831f]">
                          <button
                            type="button"
                            onClick={() => decrementCart(item.id)}
                            className="px-2.5 py-1.5 hover:bg-[#f0fdf4] rounded-l-xl cursor-pointer"
                            aria-label={`Remove one ${item.name}`}
                          >
                            <Minus className="w-3 h-3" />
                          </button>
                          <span className="px-1.5 tabular-nums text-[#0f172a]">{qty}</span>
                          <button
                            type="button"
                            onClick={() => addToCart(item)}
                            className="px-2.5 py-1.5 hover:bg-[#f0fdf4] rounded-r-xl cursor-pointer"
                            aria-label={`Add one ${item.name}`}
                          >
                            <Plus className="w-3 h-3" />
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
                        className="px-3 py-2.5 rounded-xl border border-[#e2e8f0] text-xs font-medium text-[#0f172a]"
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
                        className="px-3 py-2.5 rounded-xl border border-[#e2e8f0] text-xs font-medium text-[#0f172a]"
                      />
                    </div>

                    {orderMode === 'delivery' && (
                      <div className="p-3 rounded-2xl border border-[#e2e8f0] bg-[#f8fafc] space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-extrabold text-slate-700 uppercase">
                            4-Part Delivery Address
                          </span>
                          <button
                            type="button"
                            onClick={() => setLocationModalOpen(true)}
                            className="text-[11px] font-bold text-[#0c831f] underline cursor-pointer"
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
                          className="w-full px-3 py-2 rounded-xl border border-[#e2e8f0] bg-white text-xs text-[#0f172a]"
                        />
                        <div className="grid grid-cols-2 gap-2">
                          <input
                            type="text"
                            value={location.landmark}
                            onChange={(e) =>
                              setLocation((p) => ({ ...p, landmark: e.target.value }))
                            }
                            placeholder="2. Landmark"
                            className="px-3 py-2 rounded-xl border border-[#e2e8f0] bg-white text-xs text-[#0f172a]"
                          />
                          <input
                            type="text"
                            value={location.delivery_notes}
                            onChange={(e) =>
                              setLocation((p) => ({ ...p, delivery_notes: e.target.value }))
                            }
                            placeholder="3. Delivery notes"
                            className="px-3 py-2 rounded-xl border border-[#e2e8f0] bg-white text-xs text-[#0f172a]"
                          />
                        </div>
                        <p className="text-[10px] text-[#64748b] font-mono">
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
                      className="w-full px-3 py-2 rounded-xl border border-[#e2e8f0] text-xs uppercase text-[#0f172a]"
                    />

                    {/* Payment Method (CMS Controlled) */}
                    <div className="grid grid-cols-2 gap-2">
                      {(() => {
                        const codOverCap =
                          cms.cod_max_amount > 0 && billing.grandTotal > cms.cod_max_amount;
                        const codDisabled = !cms.cod_enabled || codOverCap;
                        return (
                          <button
                            type="button"
                            disabled={codDisabled}
                            onClick={() => setPaymentMethod('cod')}
                            className={`p-2.5 rounded-xl border text-left text-xs cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed transition-colors ${
                              paymentMethod === 'cod' && !codDisabled
                                ? 'bg-[#f0fdf4] border-[#0c831f] font-extrabold text-[#0f172a]'
                                : 'bg-white border-[#e2e8f0] text-[#64748b]'
                            }`}
                          >
                            <div className="flex items-center gap-1.5">
                              <Banknote className="w-3.5 h-3.5 text-[#0c831f] shrink-0" />
                              <span>{orderMode === 'pickup' ? 'Pay at Counter' : 'Cash on Delivery'}</span>
                            </div>
                            <div className="text-[10px] font-normal text-[#64748b] mt-0.5">
                              {!cms.cod_enabled
                                ? 'Disabled by Admin'
                                : codOverCap
                                  ? `Max COD ₹${cms.cod_max_amount}`
                                  : 'Cash or Doorstep UPI'}
                            </div>
                          </button>
                        );
                      })()}
                      <button
                        type="button"
                        disabled={!cms.razorpay_enabled}
                        onClick={() => setPaymentMethod('razorpay')}
                        className={`p-2.5 rounded-xl border text-left text-xs cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed transition-colors ${
                          paymentMethod === 'razorpay' && cms.razorpay_enabled
                            ? 'bg-[#f0fdf4] border-[#0c831f] font-extrabold text-[#0f172a]'
                            : 'bg-white border-[#e2e8f0] text-[#64748b]'
                        }`}
                      >
                        <div className="flex items-center gap-1.5">
                          <CreditCard className="w-3.5 h-3.5 text-[#0c831f] shrink-0" />
                          <span>Online (Razorpay)</span>
                        </div>
                        <div className="text-[10px] font-normal text-[#64748b] mt-0.5">
                          {cms.razorpay_enabled ? 'UPI / Cards / NetBanking' : 'Disabled by Admin'}
                        </div>
                      </button>
                    </div>

                    {/* Billing Summary */}
                    <div className="p-3.5 rounded-2xl bg-[#f8fafc] border border-[#e2e8f0] space-y-1.5 text-xs">
                      <div className="flex justify-between text-[#64748b]">
                        <span>Food Subtotal</span>
                        <span className="tabular-nums">{formatRupee(billing.subtotal)}</span>
                      </div>
                      <div className="flex justify-between text-[#64748b]">
                        <span>CGST ({CGST_RATE_PCT}% · SAC {SAC_RESTAURANT_SERVICE})</span>
                        <span className="tabular-nums">{formatRupee(billing.cgstAmt)}</span>
                      </div>
                      <div className="flex justify-between text-[#64748b]">
                        <span>SGST ({SGST_RATE_PCT}% · SAC {SAC_RESTAURANT_SERVICE})</span>
                        <span className="tabular-nums">{formatRupee(billing.sgstAmt)}</span>
                      </div>
                      {orderMode === 'delivery' && (
                        <div className="flex justify-between text-[#64748b]">
                          <span>
                            Delivery ({deliveryBreakdown.distanceKm?.toFixed(1) ?? '0.0'} km)
                            {deliveryBreakdown.lateNightFee > 0 ? ' + Late Night' : ''}
                          </span>
                          <span className="tabular-nums">{formatRupee(deliveryBreakdown.totalDeliveryFee)}</span>
                        </div>
                      )}
                      {billing.roundOff !== 0 && (
                        <div className="flex justify-between text-[#64748b]">
                          <span>Round Off</span>
                          <span className="tabular-nums">{formatRupee(billing.roundOff)}</span>
                        </div>
                      )}
                      <div className="flex justify-between text-sm font-extrabold text-[#0f172a] pt-1.5 border-t border-[#e2e8f0]">
                        <span>Grand Total</span>
                        <span className="text-[#0c831f] tabular-nums">{formatBillAmount(billing.grandTotal)}</span>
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
              <div className="p-4 border-t border-[#e2e8f0] bg-white">
                <button
                  type="submit"
                  form="storefront-checkout-form"
                  disabled={
                    submittingOrder ||
                    !storeOnline ||
                    (orderMode === 'delivery' && (!deliveryBreakdown.withinRange || !minOrderCheck.allowed))
                  }
                  className="w-full py-3.5 rounded-2xl bg-[#0c831f] hover:bg-[#096a18] text-white text-sm font-extrabold shadow-md cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 transition-colors"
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
