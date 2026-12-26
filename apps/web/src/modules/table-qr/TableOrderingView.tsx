import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bell,
  BookOpen,
  CheckCircle2,
  ChefHat,
  Clock,
  Globe,
  Minus,
  Plus,
  Receipt,
  Search,
  ShoppingBag,
  Sparkles,
  Star,
  Utensils,
  X,
} from 'lucide-react';
import {
  calculateOrderBilling,
  CGST_RATE_PCT,
  formatBillAmount,
  formatRupee,
  SAC_RESTAURANT_SERVICE,
  SGST_RATE_PCT,
  TABLE_COUNT,
} from '@limra/shared';
import { apiGet, apiPost } from '../../core/api-client.js';
import { generateIdempotencyKey } from '../../core/offline-db.js';
import { subscribeOrderRealtime } from '../../core/supabase.js';
import { useDebouncedValue } from '../../core/use-debounced-value.js';
import {
  BASE_MENU_ITEMS,
  CATEGORY_EMOJIS,
  CATEGORY_LABELS,
  getCartCrossSellRecommendations,
  getCategoriesPresent,
  getCategoryPlaceholder,
  getTableRecommendations,
  matchesMenuSearch,
  mergeMenuCatalog,
  type CatalogItem,
} from './catalog.js';

interface TableOrderingViewProps {
  navigate: (to: string) => void;
}

interface TableCartLine {
  item: CatalogItem;
  quantity: number;
}

interface ActiveTableSessionOrder {
  orderId: string;
  orderNumber: number | string;
  roundNumber: number;
  status: string;
  totalAmount: number;
  itemsSummary: string[];
  customerPhone: string;
}

const GOOGLE_REVIEW_URL = 'https://g.page/r/CcrqEfWap5zfEBE/review';

function parseTableQuery(): {
  hasTableParam: boolean;
  tableNumber: number | null;
  invalidParam: boolean;
  zone: 'indoor' | 'outdoor' | null;
  browseRequested: boolean;
} {
  if (typeof window === 'undefined') {
    return {
      hasTableParam: false,
      tableNumber: null,
      invalidParam: false,
      zone: null,
      browseRequested: true,
    };
  }
  const params = new URLSearchParams(window.location.search);
  const rawTable = params.get('table') ?? params.get('t');
  const rawZone = (params.get('zone') || '').toLowerCase();
  const browseRequested = params.get('mode') === 'browse';

  if (rawTable === null) {
    return {
      hasTableParam: false,
      tableNumber: null,
      invalidParam: false,
      zone: null,
      browseRequested: true,
    };
  }

  if (!/^\d+$/.test(rawTable.trim())) {
    return {
      hasTableParam: true,
      tableNumber: null,
      invalidParam: true,
      zone: null,
      browseRequested: true,
    };
  }

  const num = parseInt(rawTable.trim(), 10);
  if (num < 1 || num > TABLE_COUNT) {
    return {
      hasTableParam: true,
      tableNumber: null,
      invalidParam: true,
      zone: null,
      browseRequested: true,
    };
  }

  const zone: 'indoor' | 'outdoor' =
    rawZone === 'outdoor' ? 'outdoor' : rawZone === 'indoor' ? 'indoor' : num <= 9 ? 'indoor' : 'outdoor';

  return {
    hasTableParam: true,
    tableNumber: num,
    invalidParam: false,
    zone,
    browseRequested,
  };
}

function resolveTableStage(rawStatus?: string | null): 'pending' | 'confirmed' | 'preparing' | 'ready' | 'delivered' | 'cancelled' {
  const st = String(rawStatus || 'pending').toLowerCase().replace(/\s+/g, '_').trim();
  if (st === 'cancelled' || st === 'rejected') return 'cancelled';
  if (st === 'delivered' || st === 'completed') return 'delivered';
  if (st === 'ready') return 'ready';
  if (st === 'preparing' || st === 'cooking') return 'preparing';
  if (st === 'confirmed' || st === 'accepted') return 'confirmed';
  return 'pending';
}

export const TableOrderingView: React.FC<TableOrderingViewProps> = ({ navigate }) => {
  const parsedQuery = useMemo(parseTableQuery, [
    typeof window !== 'undefined' ? window.location.search : '',
  ]);

  const [currentTable, setCurrentTable] = useState<number | null>(parsedQuery.tableNumber);
  const [tableZone, setTableZone] = useState<'indoor' | 'outdoor'>(parsedQuery.zone || 'indoor');
  const [browseOnly, setBrowseOnly] = useState<boolean>(
    !parsedQuery.tableNumber || parsedQuery.browseRequested,
  );
  const [lang, setLang] = useState<'en' | 'bn'>('en');

  useEffect(() => {
    setCurrentTable(parsedQuery.tableNumber);
    if (parsedQuery.zone) setTableZone(parsedQuery.zone);
    setBrowseOnly(!parsedQuery.tableNumber || parsedQuery.browseRequested);
  }, [parsedQuery.tableNumber, parsedQuery.zone, parsedQuery.browseRequested]);

  const [menuItems, setMenuItems] = useState<CatalogItem[]>(() => mergeMenuCatalog([]));
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [vegOnly, setVegOnly] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const debouncedSearchQuery = useDebouncedValue(searchQuery, 250);

  const [cart, setCart] = useState<TableCartLine[]>(() => {
    try {
      const raw = localStorage.getItem('limra-table-cart');
      if (!raw) return [];
      const parsed = JSON.parse(raw) as Array<{ item?: CatalogItem; quantity?: number }>;
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter((x) => x?.item?.id)
        .map((x) => {
          const base = BASE_MENU_ITEMS.find((m) => String(m.id) === String(x.item!.id));
          return {
            item: base || x.item!,
            quantity: Math.max(1, Number(x.quantity || 1)),
          };
        });
    } catch {
      return [];
    }
  });

  const [drawerItem, setDrawerItem] = useState<CatalogItem | null>(null);
  const [mobileTrayOpen, setMobileTrayOpen] = useState(false);
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [tablePickerOpen, setTablePickerOpen] = useState(false);

  const [dinerName, setDinerName] = useState('');
  const [dinerPhone, setDinerPhone] = useState('');
  const [cookingNotes, setCookingNotes] = useState('');
  const [couponCode, setCouponCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitErr, setSubmitErr] = useState<string | null>(null);

  const [activeOrder, setActiveOrder] = useState<ActiveTableSessionOrder | null>(null);
  const [showSuccessView, setShowSuccessView] = useState(false);
  const [serviceCooldowns, setServiceCooldowns] = useState<Record<string, number>>({});
  const [toast, setToast] = useState<{ text: string; tone: 'success' | 'info' | 'error' } | null>(null);

  const notify = useCallback((text: string, tone: 'success' | 'info' | 'error' = 'info') => {
    setToast({ text, tone });
    setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 3500);
  }, []);

  // Load live menu from /api/menu
  useEffect(() => {
    apiGet<Array<Record<string, unknown>>>('/api/menu', { auth: false })
      .then((rows) => {
        if (Array.isArray(rows)) setMenuItems(mergeMenuCatalog(rows));
      })
      .catch(() => {});
  }, []);

  // Persist dine-in cart
  useEffect(() => {
    try {
      localStorage.setItem('limra-table-cart', JSON.stringify(cart));
    } catch {
      // Ignore
    }
  }, [cart]);

  // Restore active table session order from sessionStorage
  useEffect(() => {
    if (!currentTable) {
      setActiveOrder(null);
      return;
    }
    try {
      const raw = sessionStorage.getItem(`limra_table_active_order_${currentTable}`);
      if (raw) {
        const parsed = JSON.parse(raw) as ActiveTableSessionOrder;
        if (parsed?.orderId) {
          setActiveOrder({
            ...parsed,
            customerPhone: parsed.customerPhone || '9999999999',
          });
        }
      } else {
        setActiveOrder(null);
      }
    } catch {
      setActiveOrder(null);
    }
  }, [currentTable]);

  // Subscribe to realtime order status updates for active table order
  useEffect(() => {
    if (!activeOrder?.orderId) return;
    const unsub = subscribeOrderRealtime(activeOrder.orderId, {
      onOrderUpdated: (payload) => {
        setActiveOrder((prev) => {
          if (!prev) return prev;
          const next = { ...prev, status: payload.status ?? prev.status };
          if (currentTable) {
            try {
              sessionStorage.setItem(`limra_table_active_order_${currentTable}`, JSON.stringify(next));
            } catch {
              // Ignore
            }
          }
          return next;
        });
      },
      pollFallback: async () => {
        try {
          const tracked = await apiGet<Record<string, unknown>>('/api/orders', {
            auth: false,
            query: {
              trackId: activeOrder.orderId,
              phone: activeOrder.customerPhone || '9999999999',
            },
          });
          if (tracked?.['status']) {
            setActiveOrder((prev) =>
              prev ? { ...prev, status: String(tracked['status']) } : prev,
            );
          }
        } catch {
          // Ignore polling errors
        }
      },
      pollIntervalMs: 10000,
    });
    return () => unsub();
  }, [activeOrder?.orderId, activeOrder?.customerPhone, currentTable]);

  const categoriesPresent = useMemo(() => getCategoriesPresent(menuItems), [menuItems]);

  const filteredMenu = useMemo(() => {
    return menuItems.filter((item) => {
      if (selectedCategory === 'featured' && !item.featured) return false;
      if (selectedCategory !== 'all' && selectedCategory !== 'featured' && item.category !== selectedCategory) {
        return false;
      }
      if (vegOnly && item.diet !== 'veg' && item.diet !== 'vegan') return false;
      if (debouncedSearchQuery.trim() && !matchesMenuSearch(item, debouncedSearchQuery)) {
        return false;
      }
      return true;
    });
  }, [menuItems, selectedCategory, vegOnly, debouncedSearchQuery]);

  const totalQty = useMemo(() => cart.reduce((s, c) => s + c.quantity, 0), [cart]);

  const billing = useMemo(
    () =>
      calculateOrderBilling({
        items: cart.map((c) => ({
          name: c.item.name,
          price: c.item.price,
          qty: c.quantity,
          gst_applicable: c.item.gst_applicable !== false,
        })),
        deliveryFee: 0,
        cgstRate: CGST_RATE_PCT,
        sgstRate: SGST_RATE_PCT,
      }),
    [cart],
  );

  // Dynamic Cross-Selling Recommendations (.agents/AGENTS.md protected)
  const drawerRecommendations = useMemo(() => {
    if (!drawerItem) return [];
    const inCartIds = new Set(cart.map((c) => String(c.item.id)));
    return getTableRecommendations(drawerItem, menuItems, inCartIds, 4);
  }, [drawerItem, menuItems, cart]);

  const cartUpsellRecommendations = useMemo(
    () => getCartCrossSellRecommendations(cart, menuItems, 4),
    [cart, menuItems],
  );

  const addToCart = (item: CatalogItem) => {
    if (item.available === false) return;
    setCart((prev) => {
      const idx = prev.findIndex((c) => String(c.item.id) === String(item.id));
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = { ...copy[idx]!, quantity: copy[idx]!.quantity + 1 };
        return copy;
      }
      return [...prev, { item, quantity: 1 }];
    });
  };

  const decrementCart = (itemId: string | number) => {
    setCart((prev) => {
      const idx = prev.findIndex((c) => String(c.item.id) === String(itemId));
      if (idx === -1) return prev;
      const cur = prev[idx]!;
      if (cur.quantity <= 1) return prev.filter((_, i) => i !== idx);
      const copy = [...prev];
      copy[idx] = { ...cur, quantity: cur.quantity - 1 };
      return copy;
    });
  };

  const qtyOf = (itemId: string | number) =>
    cart.find((c) => String(c.item.id) === String(itemId))?.quantity ?? 0;

  const selectTable = (tableNum: number) => {
    const zone: 'indoor' | 'outdoor' = tableNum <= 9 ? 'indoor' : 'outdoor';
    setCurrentTable(tableNum);
    setTableZone(zone);
    setBrowseOnly(false);
    setTablePickerOpen(false);
    navigate(`/table?table=${tableNum}&zone=${zone}`);
  };

  const handleServiceRequest = async (serviceType: 'waiter' | 'bill') => {
    if (!currentTable) {
      setTablePickerOpen(true);
      notify(
        lang === 'bn'
          ? 'প্রথমে আপনার টেবিল নম্বর (১–১৯) নির্বাচন করুন।'
          : 'Please select your table number (1–19) first.',
        'info',
      );
      return;
    }
    const now = Date.now();
    const last = serviceCooldowns[serviceType] || 0;
    if (now - last < 30_000) {
      const secs = Math.ceil((30_000 - (now - last)) / 1000);
      notify(`Please wait ${secs}s before requesting again. Staff is already notified.`, 'info');
      return;
    }

    try {
      await apiPost(
        '/api/tables',
        {
          action: 'request_service',
          table_number: currentTable,
          service_type: serviceType,
          notes: `Table ${currentTable} (${tableZone}) guest request`,
        },
        { auth: false },
      );
      setServiceCooldowns((prev) => ({ ...prev, [serviceType]: Date.now() }));
      notify(
        serviceType === 'waiter'
          ? `🔔 Waiter called to Table ${currentTable}!`
          : `🧾 Bill requested for Table ${currentTable}! Cashier will bring your bill.`,
        'success',
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to send table service request.', 'error');
    }
  };

  const handlePlaceRoundOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentTable) {
      setTablePickerOpen(true);
      return;
    }
    if (cart.length === 0) return;

    setSubmitting(true);
    setSubmitErr(null);
    const nextExpectedRound = activeOrder ? activeOrder.roundNumber + 1 : 1;
    const idempotencyKey = generateIdempotencyKey(`table_${currentTable}_r${nextExpectedRound}`);

    const cleanNotes = [
      '[SOURCE: table_qr]',
      `[ROUND: ${nextExpectedRound}]`,
      `[TABLE: ${currentTable}]`,
      `[CGST: ${CGST_RATE_PCT}%]`,
      `[SGST: ${SGST_RATE_PCT}%]`,
      cookingNotes.trim(),
    ]
      .filter(Boolean)
      .join(' ');

    const submittedPhone = dinerPhone.replace(/\D/g, '').slice(-10) || '9999999999';

    try {
      const created = await apiPost<Record<string, unknown>>(
        '/api/orders',
        {
          order_type: 'table',
          table_number: currentTable,
          table_zone: tableZone,
          customer_name: dinerName.trim() || `Table ${currentTable} Guest`,
          customer_phone: submittedPhone,
          items: cart.map((c) => ({
            menu_item_id: typeof c.item.id === 'number' ? c.item.id : undefined,
            id: c.item.id,
            name: c.item.name,
            quantity: c.quantity,
            unit_price: c.item.price,
            gst_applicable: c.item.gst_applicable !== false,
          })),
          coupon_code: couponCode.trim().toUpperCase() || null,
          payment_method: 'cash',
          payment_status: 'unpaid',
          notes: cleanNotes,
          idempotency_key: idempotencyKey,
        },
        { auth: false, idempotencyKey },
      );

      const roundNum = Number(created?.['round_number'] || nextExpectedRound);
      const sessionOrder: ActiveTableSessionOrder = {
        orderId: String(created?.['id'] || ''),
        orderNumber: (created?.['order_number'] as number | string) || '01',
        roundNumber: roundNum,
        status: String(created?.['status'] || 'pending'),
        totalAmount: Number(created?.['total_amount'] ?? billing.grandTotal),
        itemsSummary: cart.map((c) => `${c.quantity}× ${c.item.name}`),
        customerPhone: submittedPhone,
      };

      setActiveOrder(sessionOrder);
      try {
        sessionStorage.setItem(
          `limra_table_active_order_${currentTable}`,
          JSON.stringify(sessionOrder),
        );
      } catch {
        // Ignore
      }

      setCart([]);
      setCookingNotes('');
      setCouponCode('');
      setCheckoutOpen(false);
      setMobileTrayOpen(false);
      setShowSuccessView(true);
      notify(`Round ${roundNum} sent to kitchen for Table ${currentTable}!`, 'success');
    } catch (err) {
      setSubmitErr(err instanceof Error ? err.message : 'Failed to send order to kitchen.');
    } finally {
      setSubmitting(false);
    }
  };

  if (parsedQuery.invalidParam) {
    return (
      <div className="min-h-screen bg-[#f8fafc] flex items-center justify-center p-4">
        <div className="w-full max-w-md rounded-3xl bg-white border border-slate-200 p-7 text-center space-y-5 shadow-xl">
          <div className="text-4xl">⚠️</div>
          <div className="space-y-1.5">
            <h1 className="text-xl font-extrabold text-red-600">Invalid Table Number</h1>
            <p className="text-xs text-slate-500">
              Please scan a valid QR code on your dining table (Tables 1–{TABLE_COUNT}), or pick your
              table below.
            </p>
          </div>
          <div className="grid grid-cols-5 gap-1.5">
            {Array.from({ length: TABLE_COUNT }, (_, i) => i + 1).map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => selectTable(n)}
                className="py-2 rounded-xl border border-slate-200 hover:border-[#0c831f] hover:bg-emerald-50 text-xs font-extrabold text-slate-800 cursor-pointer"
              >
                T{n}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => navigate('/table')}
            className="w-full py-3 rounded-xl bg-[#0c831f] text-white text-xs font-extrabold cursor-pointer"
          >
            Browse Menu Only
          </button>
        </div>
      </div>
    );
  }

  const stage = resolveTableStage(activeOrder?.status);
  const stageSteps: Array<{ key: 'pending' | 'confirmed' | 'preparing' | 'ready'; label: string }> = [
    { key: 'pending', label: 'Pending' },
    { key: 'confirmed', label: 'Accepted' },
    { key: 'preparing', label: 'Preparing' },
    { key: 'ready', label: 'Ready' },
  ];
  const stageIndex = stage === 'delivered' ? 4 : stageSteps.findIndex((s) => s.key === stage);

  return (
    <div className="min-h-screen bg-[#f8fafc] text-slate-900 flex flex-col">
      {toast && (
        <div
          className={`fixed top-4 left-1/2 -translate-x-1/2 z-[70] px-4 py-2.5 rounded-full text-xs font-extrabold text-white shadow-xl ${
            toast.tone === 'success'
              ? 'bg-[#0c831f]'
              : toast.tone === 'error'
                ? 'bg-red-600'
                : 'bg-slate-900'
          }`}
        >
          {toast.text}
        </div>
      )}

      {/* Header */}
      <header className="sticky top-0 z-40 bg-white/95 backdrop-blur-md border-b border-slate-200 px-3 sm:px-6 py-2.5 flex items-center justify-between gap-2 shadow-2xs">
        <div className="flex items-center gap-2.5 min-w-0">
          <img
            src="/images/logo.png"
            alt="LIMRA Logo"
            className="w-9 h-9 rounded-full border border-slate-200 object-cover shrink-0"
          />
          <div className="min-w-0">
            <h1 className="text-sm sm:text-base font-extrabold text-slate-900 truncate">
              <span className="text-[#0c831f]">LIMRA</span> DINE-IN
            </h1>
            {currentTable && !browseOnly ? (
              <button
                type="button"
                onClick={() => setTablePickerOpen(true)}
                className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-800 text-[10px] sm:text-xs font-bold cursor-pointer"
              >
                <span className="w-2 h-2 rounded-full bg-[#0c831f] animate-pulse" />
                <span>
                  Table {currentTable} ({tableZone === 'indoor' ? '🪑 Indoor' : '🌿 Outdoor'})
                </span>
                {activeOrder && (
                  <span className="px-1.5 py-0.2 rounded bg-emerald-700 text-white text-[9px]">
                    Round {activeOrder.roundNumber}
                  </span>
                )}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setTablePickerOpen(true)}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-800 text-[10px] sm:text-xs font-bold cursor-pointer"
              >
                <BookOpen className="w-3 h-3" />
                <span>Browse Menu Only · Tap to Pick Table</span>
              </button>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {currentTable && !browseOnly && (
            <>
              <button
                type="button"
                onClick={() => handleServiceRequest('waiter')}
                className="px-2.5 py-1.5 rounded-full bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 text-emerald-800 text-xs font-bold flex items-center gap-1 cursor-pointer"
              >
                <Bell className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">{lang === 'bn' ? 'বেয়ারা' : 'Call Waiter'}</span>
              </button>
              <button
                type="button"
                onClick={() => handleServiceRequest('bill')}
                className="px-2.5 py-1.5 rounded-full bg-blue-50 hover:bg-blue-100 border border-blue-300 text-blue-800 text-xs font-bold flex items-center gap-1 cursor-pointer"
              >
                <Receipt className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">{lang === 'bn' ? 'বিল' : 'Bill'}</span>
              </button>
            </>
          )}

          <button
            type="button"
            onClick={() => setLang((l) => (l === 'en' ? 'bn' : 'en'))}
            className="px-2.5 py-1.5 rounded-full bg-slate-100 border border-slate-300 text-slate-800 text-xs font-bold flex items-center gap-1 cursor-pointer"
          >
            <Globe className="w-3.5 h-3.5" />
            <span>{lang === 'en' ? 'বাংলা' : 'EN'}</span>
          </button>
        </div>
      </header>

      {/* Success / Live Round View */}
      {showSuccessView && activeOrder ? (
        <main className="flex-1 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-3xl bg-white border border-slate-200 p-7 text-center space-y-5 shadow-xl">
            <div className="w-16 h-16 rounded-full bg-emerald-50 border-2 border-emerald-200 flex items-center justify-center mx-auto text-[#0c831f]">
              <CheckCircle2 className="w-9 h-9" />
            </div>
            <div>
              <span className="inline-block px-3 py-1 rounded-full bg-emerald-100 text-emerald-800 text-[11px] font-extrabold mb-2">
                ROUND {activeOrder.roundNumber} SENT TO KITCHEN
              </span>
              <h2 className="text-xl font-extrabold text-slate-900">
                Order #{activeOrder.orderNumber} Confirmed!
              </h2>
              <p className="text-xs text-slate-500 mt-1">
                Table {currentTable} ({tableZone}) &middot; {formatBillAmount(activeOrder.totalAmount)}
              </p>
            </div>

            <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 text-left space-y-3">
              <div className="flex items-center justify-between text-xs font-extrabold">
                <span className="text-slate-700 flex items-center gap-1.5">
                  <ChefHat className="w-4 h-4 text-[#0c831f]" />
                  Live Kitchen Status
                </span>
                <span className="px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 uppercase text-[10px]">
                  {stage}
                </span>
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {stageSteps.map((s, idx) => (
                  <div key={s.key} className="space-y-1">
                    <div
                      className={`h-1.5 rounded-full ${
                        stage === 'cancelled'
                          ? 'bg-red-300'
                          : idx <= stageIndex
                            ? 'bg-[#0c831f]'
                            : 'bg-slate-200'
                      }`}
                    />
                    <span className="block text-[10px] font-bold text-center text-slate-700">
                      {s.label}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => handleServiceRequest('waiter')}
                className="py-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-bold cursor-pointer"
              >
                🔔 Call Waiter
              </button>
              <button
                type="button"
                onClick={() => handleServiceRequest('bill')}
                className="py-2.5 rounded-xl bg-blue-50 border border-blue-200 text-blue-800 text-xs font-bold cursor-pointer"
              >
                🧾 Request Bill
              </button>
            </div>

            <a
              href={GOOGLE_REVIEW_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="w-full py-2.5 rounded-xl bg-amber-400 hover:bg-amber-500 text-slate-950 text-xs font-extrabold flex items-center justify-center gap-1.5 no-underline"
            >
              <Star className="w-4 h-4 fill-current" />
              <span>Enjoying LIMRA? Leave a Google Review</span>
            </a>

            <button
              type="button"
              onClick={() => setShowSuccessView(false)}
              className="w-full py-3 rounded-xl bg-[#0c831f] hover:bg-[#096a18] text-white text-xs font-extrabold cursor-pointer"
            >
              + Order More Items (Round {activeOrder.roundNumber + 1})
            </button>
          </div>
        </main>
      ) : (
        <main className="flex-1 max-w-7xl w-full mx-auto px-3 sm:px-6 py-4 sm:py-6 flex flex-col md:flex-row gap-6 pb-24">
          {/* Left Column: Mode Banner, Search, Categories, Menu Grid */}
          <div className="flex-1 min-w-0 space-y-4">
            {/* Dual Mode Switcher & Prompt when no table selected */}
            {!currentTable ? (
              <div
                data-testid="table-browse-banner"
                className="p-4 rounded-2xl bg-amber-50 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div>
                  <p className="text-xs font-extrabold text-amber-950">
                    📖 Browse-Only Menu Mode — No Login Required
                  </p>
                  <p className="text-[11px] text-amber-800 mt-0.5">
                    Scan your table QR code or pick your table (1–{TABLE_COUNT}) to place a dine-in
                    order directly to the kitchen.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setTablePickerOpen(true)}
                  className="px-4 py-2 rounded-xl bg-[#0c831f] text-white text-xs font-extrabold shrink-0 cursor-pointer"
                >
                  Select Table (1–{TABLE_COUNT})
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex p-1 rounded-2xl bg-slate-100 border border-slate-200">
                  <button
                    type="button"
                    onClick={() => setBrowseOnly(false)}
                    className={`px-3.5 py-1.5 rounded-xl text-xs font-extrabold cursor-pointer ${
                      !browseOnly ? 'bg-[#0c831f] text-white shadow-2xs' : 'text-slate-700'
                    }`}
                  >
                    🍽️ Order at Table {currentTable}
                  </button>
                  <button
                    type="button"
                    onClick={() => setBrowseOnly(true)}
                    className={`px-3.5 py-1.5 rounded-xl text-xs font-bold cursor-pointer ${
                      browseOnly ? 'bg-[#0c831f] text-white shadow-2xs' : 'text-slate-700'
                    }`}
                  >
                    📖 Browse Menu Only
                  </button>
                </div>

                {activeOrder && (
                  <button
                    type="button"
                    onClick={() => setShowSuccessView(true)}
                    className="px-3 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-extrabold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Clock className="w-3.5 h-3.5" />
                    <span>
                      Order #{activeOrder.orderNumber} (Round {activeOrder.roundNumber}) ·{' '}
                      {stage.toUpperCase()}
                    </span>
                  </button>
                )}
              </div>
            )}

            {/* Search & Veg Filter */}
            <div className="flex flex-col sm:flex-row gap-2">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search biryani, tandoori, momos, drinks…"
                  className="w-full pl-10 pr-4 py-2.5 rounded-2xl border border-slate-200 bg-white text-sm"
                />
              </div>
              <label className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-2xl bg-white border border-slate-200 text-xs font-bold cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  checked={vegOnly}
                  onChange={(e) => setVegOnly(e.target.checked)}
                  className="accent-[#0c831f]"
                />
                <span className="text-emerald-800">Veg Only</span>
              </label>
            </div>

            {/* Category Chips */}
            <div className="flex gap-2 overflow-x-auto pb-2">
              <button
                type="button"
                onClick={() => setSelectedCategory('all')}
                className={`px-3.5 py-1.5 rounded-full text-xs font-bold whitespace-nowrap border cursor-pointer ${
                  selectedCategory === 'all'
                    ? 'bg-[#0c831f] text-white border-[#0c831f]'
                    : 'bg-white text-slate-700 border-slate-200'
                }`}
              >
                🍽️ All Items ({menuItems.length})
              </button>
              {categoriesPresent.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setSelectedCategory(cat)}
                  className={`px-3.5 py-1.5 rounded-full text-xs font-bold whitespace-nowrap border cursor-pointer ${
                    selectedCategory === cat
                      ? 'bg-[#0c831f] text-white border-[#0c831f]'
                      : 'bg-white text-slate-700 border-slate-200'
                  }`}
                >
                  {CATEGORY_EMOJIS[cat] || '🍛'} {CATEGORY_LABELS[cat] || cat}
                </button>
              ))}
            </div>

            {/* Menu Cards */}
            <div className="grid grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4">
              {filteredMenu.map((item) => {
                const qty = qtyOf(item.id);
                const isVeg = item.diet === 'veg' || item.diet === 'vegan';
                const soldOut = item.available === false;
                return (
                  <div
                    key={item.id}
                    onClick={() => setDrawerItem(item)}
                    className={`rounded-2xl bg-white border border-slate-200 p-2.5 sm:p-3 flex flex-col justify-between shadow-2xs hover:shadow-md hover:border-[#0c831f]/40 transition-all cursor-pointer ${
                      soldOut ? 'opacity-60' : ''
                    }`}
                  >
                    <div>
                      <div className="aspect-[4/3] rounded-xl overflow-hidden bg-slate-100 relative mb-2">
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
                          className="w-full h-full object-cover"
                        />
                        <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded-md bg-white/95 text-[10px] font-bold text-slate-800 border border-slate-300 max-w-[80%] truncate">
                          {CATEGORY_LABELS[item.category] || item.category}
                        </span>
                      </div>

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
                        <h3 className="text-xs sm:text-sm font-bold text-slate-800 line-clamp-2 leading-snug">
                          {item.name}
                        </h3>
                      </div>

                      <p className="text-xs sm:text-sm font-extrabold text-[#0c831f] mt-1.5 tabular-nums">
                        ₹{item.price}
                      </p>
                    </div>

                    <div
                      className="pt-2 mt-auto"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {browseOnly ? (
                        <button
                          type="button"
                          onClick={() => setDrawerItem(item)}
                          className="w-full py-1.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-700 text-[11px] font-bold cursor-pointer"
                        >
                          View Pairings &amp; Details
                        </button>
                      ) : soldOut ? (
                        <span className="block text-center py-1.5 rounded-xl bg-slate-100 text-slate-400 text-xs font-bold">
                          Sold Out
                        </span>
                      ) : qty > 0 ? (
                        <div className="flex items-center justify-between rounded-xl bg-[#0c831f] text-white text-xs font-extrabold px-2 py-1">
                          <button
                            type="button"
                            onClick={() => decrementCart(item.id)}
                            className="p-1 cursor-pointer"
                          >
                            <Minus className="w-3.5 h-3.5" />
                          </button>
                          <span>{qty}</span>
                          <button
                            type="button"
                            onClick={() => addToCart(item)}
                            className="p-1 cursor-pointer"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => addToCart(item)}
                          className="w-full py-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 text-[#0c831f] text-xs font-extrabold cursor-pointer"
                        >
                          + ADD
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Right Column: Desktop Order Tray + Dynamic Cross-Selling Upsells */}
          {!browseOnly && (
            <aside className="hidden md:block w-[360px] lg:w-[390px] shrink-0">
              <div className="sticky top-20 rounded-3xl bg-white border border-slate-200 p-5 shadow-xs space-y-4 max-h-[calc(100vh-100px)] flex flex-col">
                <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                  <span className="text-base font-extrabold text-slate-900 flex items-center gap-2">
                    <ShoppingBag className="w-4 h-4 text-[#0c831f]" />
                    Table {currentTable} Tray
                  </span>
                  <span className="px-2.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs font-bold">
                    {totalQty} {totalQty === 1 ? 'item' : 'items'}
                  </span>
                </div>

                <div className="flex-1 overflow-y-auto space-y-2.5 pr-1">
                  {cart.length === 0 ? (
                    <div className="py-10 text-center text-slate-600 space-y-1.5">
                      <p className="text-3xl">🍽️</p>
                      <p className="text-xs font-bold text-slate-700">Your table tray is empty</p>
                      <p className="text-[11px] text-slate-600">
                        Add dishes to send a round to the kitchen.
                      </p>
                    </div>
                  ) : (
                    <>
                      {cart.map((c) => (
                        <div
                          key={`tray-${c.item.id}`}
                          className="p-2.5 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-bold text-slate-800 truncate">{c.item.name}</p>
                            <p className="text-[11px] text-[#0c831f] font-extrabold">
                              ₹{c.item.price} × {c.quantity}
                            </p>
                          </div>
                          <div className="inline-flex items-center rounded-lg bg-white border border-slate-200 text-xs font-bold">
                            <button
                              type="button"
                              onClick={() => decrementCart(c.item.id)}
                              className="px-2 py-1 cursor-pointer"
                            >
                              −
                            </button>
                            <span className="px-1.5">{c.quantity}</span>
                            <button
                              type="button"
                              onClick={() => addToCart(c.item)}
                              className="px-2 py-1 cursor-pointer"
                            >
                              +
                            </button>
                          </div>
                        </div>
                      ))}

                      {/* Cart Cross-Selling Recommendations Strip (.agents/AGENTS.md) */}
                      {cartUpsellRecommendations.length > 0 && (
                        <div
                          data-testid="table-cart-cross-sell"
                          className="pt-2 space-y-2 border-t border-slate-100"
                        >
                          <p className="text-[11px] font-extrabold uppercase tracking-wider text-[#0c831f] flex items-center gap-1">
                            <Sparkles className="w-3.5 h-3.5" />
                            Pairs Well With Your Order
                          </p>
                          <div className="space-y-1.5">
                            {cartUpsellRecommendations.map((rec) => (
                              <div
                                key={`upsell-${rec.id}`}
                                className="p-2 rounded-xl border border-emerald-200/70 bg-emerald-50/40 flex items-center justify-between gap-2"
                              >
                                <div className="min-w-0 flex-1">
                                  <p className="text-[11px] font-bold text-slate-800 truncate">
                                    {rec.name}
                                  </p>
                                  <p className="text-[10px] font-extrabold text-[#0c831f]">
                                    ₹{rec.price}
                                  </p>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => addToCart(rec)}
                                  className="px-2.5 py-1 rounded-lg bg-[#0c831f] text-white text-[11px] font-extrabold cursor-pointer shrink-0"
                                >
                                  + Add
                                </button>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </div>

                <div className="pt-3 border-t border-slate-100 space-y-2.5">
                  <div className="flex justify-between text-xs text-slate-600">
                    <span>Subtotal + 5% GST (SAC {SAC_RESTAURANT_SERVICE})</span>
                    <span className="font-extrabold text-slate-900">
                      {formatBillAmount(billing.grandTotal)}
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={cart.length === 0}
                    onClick={() => setCheckoutOpen(true)}
                    className="w-full py-3 rounded-xl bg-[#0c831f] hover:bg-[#096a18] text-white text-xs font-extrabold disabled:opacity-40 cursor-pointer flex items-center justify-center gap-1.5"
                  >
                    <Utensils className="w-4 h-4" />
                    <span>
                      {activeOrder
                        ? `Place Round ${activeOrder.roundNumber + 1} (${formatBillAmount(billing.grandTotal)})`
                        : `Place Table Order (${formatBillAmount(billing.grandTotal)})`}
                    </span>
                  </button>
                </div>
              </div>
            </aside>
          )}
        </main>
      )}

      {/* Mobile Sticky Bottom Table Tray Bar */}
      {!browseOnly && !showSuccessView && (
        <div className="fixed bottom-4 inset-x-0 z-40 px-4 md:hidden">
          <button
            type="button"
            onClick={() => setMobileTrayOpen(true)}
            className={`w-full max-w-md mx-auto px-4 py-3 rounded-2xl shadow-2xl flex items-center justify-between cursor-pointer ${
              totalQty > 0
                ? 'bg-[#0c831f] text-white'
                : 'bg-slate-900 text-white border border-slate-700'
            }`}
          >
            {totalQty > 0 ? (
              <>
                <div className="text-left">
                  <p className="text-[10px] font-bold uppercase text-emerald-100">
                    {totalQty} {totalQty === 1 ? 'Item' : 'Items'} · Table {currentTable}
                  </p>
                  <p className="text-sm font-extrabold">{formatBillAmount(billing.grandTotal)}</p>
                </div>
                <span className="px-3.5 py-1.5 rounded-xl bg-white text-[#0c831f] text-xs font-extrabold">
                  View Table Tray →
                </span>
              </>
            ) : (
              <>
                <span className="text-xs font-bold text-slate-100">
                  Table {currentTable} · Empty Tray (Tap Menu)
                </span>
                <span className="px-3 py-1 rounded-xl bg-emerald-600 text-white text-xs font-extrabold">
                  View Table Tray
                </span>
              </>
            )}
          </button>
        </div>
      )}

      {/* Mobile Tray Drawer */}
      {mobileTrayOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-end justify-center md:hidden"
          onClick={(e) => {
            if (e.target === e.currentTarget) setMobileTrayOpen(false);
          }}
        >
          <div className="w-full max-w-lg bg-white rounded-t-3xl p-5 space-y-4 max-h-[85vh] flex flex-col">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-base font-extrabold text-slate-900">
                Table {currentTable} Order Tray
              </h3>
              <button
                type="button"
                onClick={() => setMobileTrayOpen(false)}
                className="w-8 h-8 rounded-full hover:bg-slate-100 flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto space-y-2.5">
              {cart.length === 0 ? (
                <div className="py-10 text-center space-y-1.5 text-slate-600">
                  <p className="text-3xl">🍽️</p>
                  <p className="text-xs font-bold text-slate-800">Table {currentTable} · Empty Tray</p>
                  <p className="text-[11px] text-slate-600">
                    Tap any dish on the menu to add items for your table.
                  </p>
                </div>
              ) : (
                cart.map((c) => (
                  <div
                    key={`mob-${c.item.id}`}
                    className="p-2.5 rounded-xl border border-slate-200 flex items-center justify-between"
                  >
                    <div>
                      <p className="text-xs font-bold text-slate-800">{c.item.name}</p>
                      <p className="text-[11px] font-extrabold text-[#0c831f]">
                        ₹{c.item.price} × {c.quantity}
                      </p>
                    </div>
                    <div className="inline-flex items-center rounded-lg border border-slate-200 text-xs font-bold">
                      <button
                        type="button"
                        onClick={() => decrementCart(c.item.id)}
                        className="px-2.5 py-1 cursor-pointer"
                      >
                        −
                      </button>
                      <span className="px-1.5">{c.quantity}</span>
                      <button
                        type="button"
                        onClick={() => addToCart(c.item)}
                        className="px-2.5 py-1 cursor-pointer"
                      >
                        +
                      </button>
                    </div>
                  </div>
                ))
              )}

              {cartUpsellRecommendations.length > 0 && (
                <div className="pt-2 border-t border-slate-100 space-y-2">
                  <p className="text-[11px] font-extrabold uppercase text-[#0c831f]">
                    ✨ Pairs Well With Your Order
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    {cartUpsellRecommendations.map((rec) => (
                      <div
                        key={`mob-rec-${rec.id}`}
                        className="p-2 rounded-xl border border-emerald-200 bg-emerald-50/40 flex items-center justify-between gap-1.5"
                      >
                        <div className="min-w-0">
                          <p className="text-[11px] font-bold text-slate-800 truncate">{rec.name}</p>
                          <p className="text-[10px] font-extrabold text-[#0c831f]">₹{rec.price}</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => addToCart(rec)}
                          className="px-2 py-1 rounded-lg bg-[#0c831f] text-white text-[11px] font-bold cursor-pointer"
                        >
                          +
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {cart.length > 0 ? (
              <button
                type="button"
                onClick={() => {
                  setMobileTrayOpen(false);
                  setCheckoutOpen(true);
                }}
                className="w-full py-3.5 rounded-xl bg-[#0c831f] text-white text-sm font-extrabold cursor-pointer"
              >
                Confirm Order ({formatBillAmount(billing.grandTotal)})
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setMobileTrayOpen(false)}
                className="w-full py-3 rounded-xl bg-slate-900 text-white text-xs font-extrabold cursor-pointer"
              >
                Browse Menu &amp; Add Items
              </button>
            )}
          </div>
        </div>
      )}

      {/* Dish Detail Drawer + Dynamic Cross-Selling Recommendations (.agents/AGENTS.md) */}
      {drawerItem && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-end sm:items-stretch sm:justify-end"
          onClick={(e) => {
            if (e.target === e.currentTarget) setDrawerItem(null);
          }}
        >
          <div className="w-full sm:w-[460px] bg-white rounded-t-3xl sm:rounded-l-3xl sm:rounded-tr-none max-h-[92vh] sm:max-h-screen flex flex-col overflow-hidden shadow-2xl">
            <div className="relative h-52 bg-slate-100 shrink-0">
              <img
                src={drawerItem.image}
                alt={drawerItem.name}
                onError={(e) => {
                  (e.currentTarget as HTMLImageElement).src = getCategoryPlaceholder(drawerItem.category);
                }}
                className="w-full h-full object-cover"
              />
              <button
                type="button"
                onClick={() => setDrawerItem(null)}
                aria-label="Close item details"
                className="absolute top-3 right-3 w-9 h-9 rounded-full bg-white/90 border border-slate-200 flex items-center justify-center text-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-lg font-extrabold text-slate-900">{drawerItem.name}</h3>
                  <span className="inline-block mt-1 px-2.5 py-0.5 rounded-full bg-slate-100 text-[10px] font-bold uppercase text-emerald-800">
                    {CATEGORY_LABELS[drawerItem.category] || drawerItem.category}
                  </span>
                </div>
                <span className="text-xl font-black text-[#0c831f]">₹{drawerItem.price}</span>
              </div>

              <p className="text-xs text-slate-500 leading-relaxed">
                {drawerItem.description ||
                  `Fresh and authentic ${drawerItem.name} prepared to order at LIMRA Restaurant Egra.`}
              </p>

              {!browseOnly && (
                <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-600">Quantity in Tray</span>
                  {qtyOf(drawerItem.id) > 0 ? (
                    <div className="inline-flex items-center rounded-xl bg-[#0c831f] text-white text-xs font-extrabold px-2 py-1">
                      <button
                        type="button"
                        onClick={() => decrementCart(drawerItem.id)}
                        className="p-1 cursor-pointer"
                      >
                        <Minus className="w-3.5 h-3.5" />
                      </button>
                      <span className="px-2">{qtyOf(drawerItem.id)}</span>
                      <button
                        type="button"
                        onClick={() => addToCart(drawerItem)}
                        className="p-1 cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => addToCart(drawerItem)}
                      className="px-4 py-2 rounded-xl bg-[#0c831f] text-white text-xs font-extrabold cursor-pointer"
                    >
                      + ADD TO TRAY
                    </button>
                  )}
                </div>
              )}

              {/* Dynamic Cross-Selling Pairings Strip */}
              {drawerRecommendations.length > 0 && (
                <div data-testid="table-drawer-recommendations" className="space-y-2.5 pt-1">
                  <h4 className="text-[11px] font-extrabold uppercase tracking-wider text-slate-700">
                    Perfect Matches / Pairs Well With
                  </h4>
                  <div className="space-y-2">
                    {drawerRecommendations.map((rec) => (
                      <div
                        key={`drawer-rec-${rec.id}`}
                        onClick={() => setDrawerItem(rec)}
                        className="flex items-center gap-3 p-2.5 rounded-2xl border border-slate-200 hover:border-emerald-400 cursor-pointer"
                      >
                        <img
                          src={rec.image}
                          alt={rec.name}
                          onError={(e) => {
                            (e.currentTarget as HTMLImageElement).src = getCategoryPlaceholder(rec.category);
                          }}
                          className="w-12 h-12 rounded-xl object-cover shrink-0 bg-slate-100"
                        />
                        <div className="flex-1 min-w-0">
                          <p className="text-xs font-bold text-slate-800 truncate">{rec.name}</p>
                          <p className="text-[11px] font-extrabold text-[#0c831f]">₹{rec.price}</p>
                        </div>
                        {!browseOnly && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              addToCart(rec);
                              notify(`Added ${rec.name} to Table ${currentTable} tray`, 'success');
                            }}
                            className="w-8 h-8 rounded-full bg-[#0c831f] text-white font-extrabold text-sm flex items-center justify-center shrink-0 cursor-pointer"
                          >
                            +
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Table Checkout Modal */}
      {checkoutOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setCheckoutOpen(false);
          }}
        >
          <div className="w-full max-w-md bg-white rounded-3xl border border-slate-200 p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-base font-extrabold text-slate-900">
                Confirm Table {currentTable} Order
                {activeOrder ? ` (Round ${activeOrder.roundNumber + 1})` : ' (Round 1)'}
              </h3>
              <button
                type="button"
                onClick={() => setCheckoutOpen(false)}
                className="w-8 h-8 rounded-full hover:bg-slate-100 flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handlePlaceRoundOrder} className="space-y-3">
              <input
                type="text"
                value={dinerName}
                onChange={(e) => setDinerName(e.target.value)}
                placeholder="Your Name (optional)"
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm"
              />
              <input
                type="tel"
                maxLength={10}
                value={dinerPhone}
                onChange={(e) => setDinerPhone(e.target.value.replace(/\D/g, '').slice(0, 10))}
                placeholder="Mobile Number (optional)"
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm"
              />
              <textarea
                rows={2}
                value={cookingNotes}
                onChange={(e) => setCookingNotes(e.target.value)}
                placeholder="Cooking instructions (e.g. less spicy, extra raita)…"
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm resize-none"
              />
              <input
                type="text"
                value={couponCode}
                onChange={(e) => setCouponCode(e.target.value.toUpperCase())}
                placeholder="Promo coupon code (optional)"
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm uppercase"
              />

              <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 space-y-1.5 text-xs">
                <div className="flex justify-between text-slate-600">
                  <span>Item Subtotal</span>
                  <span>{formatRupee(billing.subtotal)}</span>
                </div>
                <div className="flex justify-between text-slate-600">
                  <span>CGST ({CGST_RATE_PCT}% · SAC {SAC_RESTAURANT_SERVICE})</span>
                  <span>{formatRupee(billing.cgstAmt)}</span>
                </div>
                <div className="flex justify-between text-slate-600">
                  <span>SGST ({SGST_RATE_PCT}% · SAC {SAC_RESTAURANT_SERVICE})</span>
                  <span>{formatRupee(billing.sgstAmt)}</span>
                </div>
                <div className="flex justify-between text-sm font-extrabold text-slate-900 pt-1.5 border-t border-slate-200">
                  <span>Total Payable (Pay After Dining)</span>
                  <span className="text-[#0c831f]">{formatBillAmount(billing.grandTotal)}</span>
                </div>
              </div>

              {submitErr && (
                <p className="text-xs font-semibold text-red-600">{submitErr}</p>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full py-3.5 rounded-xl bg-[#0c831f] hover:bg-[#096a18] text-white text-sm font-extrabold cursor-pointer disabled:opacity-60"
              >
                {submitting ? 'Sending to Kitchen…' : 'Confirm & Send to Kitchen'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Table Picker Modal (Tables 1-19) */}
      {tablePickerOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setTablePickerOpen(false);
          }}
        >
          <div className="w-full max-w-md bg-white rounded-3xl border border-slate-200 p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-extrabold text-slate-900">Select Your Dining Table</h3>
                <p className="text-xs text-slate-500">
                  Tables 1–9 Indoor · Tables 10–{TABLE_COUNT} Outdoor
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTablePickerOpen(false)}
                className="w-8 h-8 rounded-full hover:bg-slate-100 flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-4 sm:grid-cols-5 gap-2">
              {Array.from({ length: TABLE_COUNT }, (_, i) => i + 1).map((n) => {
                const isIndoor = n <= 9;
                const active = currentTable === n;
                return (
                  <button
                    key={n}
                    type="button"
                    onClick={() => selectTable(n)}
                    className={`py-2.5 rounded-xl border text-xs font-extrabold cursor-pointer transition-all ${
                      active
                        ? 'bg-[#0c831f] text-white border-[#0c831f]'
                        : isIndoor
                          ? 'bg-emerald-50/40 border-emerald-200 text-slate-800 hover:border-[#0c831f]'
                          : 'bg-amber-50/40 border-amber-200 text-slate-800 hover:border-amber-500'
                    }`}
                  >
                    T{n}
                    <span className="block text-[9px] font-medium opacity-75">
                      {isIndoor ? 'Indoor' : 'Outdoor'}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
