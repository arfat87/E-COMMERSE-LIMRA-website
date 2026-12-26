/**
 * @limra/shared — Super Admin Command Center CMS, Blog/Letters, Gallery,
 * Dynamic Menu Categories, Store/Payment Switches & Multi-Panel Controls
 */

import { z } from "zod";
import { CASHIER_TOGGLE_CATALOG, type ToggleDescriptor } from "./enums.js";

export const MISSING_ITEM_PLACEHOLDER_URL = "/images/missing-item-placeholder.webp" as const;

export interface PosWorkstationConfig {
  show_item_pictures: boolean;
  grid_density: "compact" | "comfortable";
  default_order_type: "dine_in" | "takeaway" | "delivery";
  auto_kot_on_hold: boolean;
}

export interface PrinterStudioConfig {
  // Restaurant & Receipt Identity
  restaurant_name?: string;
  restaurant_address?: string;
  restaurant_phone?: string;
  logo_url?: string;
  restaurant_logo?: string;
  bill_logo_url?: string;
  // Regulatory & Tax (Rule 46 / SAC 996331)
  gstin?: string;
  restaurant_gstin?: string;
  fssai_number?: string;
  restaurant_fssai?: string;
  sac_code?: string;
  cgst_rate?: number;
  sgst_rate?: number;
  // Payment & Review QR Controls
  bill_show_upi_qr?: boolean;
  upi_id?: string;
  bill_upi_id?: string;
  upi_name?: string;
  bill_upi_payee_name?: string;
  bill_qr_size?: "small" | "medium" | "large" | "none" | string;
  bill_show_review_qr?: boolean;
  bill_review_url?: string;
  bill_review_heading?: string;
  bill_review_subtext?: string;
  // Hardware, Paper & Typography Calibration (TVS RP3200 Plus)
  auto_silent_print?: boolean;
  bill_printer_name?: string;
  kot_printer_name?: string;
  bill_paper_width?: 58 | 80 | number;
  kot_paper_width?: 58 | 80 | number;
  bill_auto_cut?: "partial" | "full" | string;
  kot_auto_cut?: "partial" | "full" | string;
  bill_bottom_feed?: number;
  kot_bottom_feed?: number;
  bill_copies?: number;
  kot_copies?: number;
  bill_show_logo?: boolean;
  bill_show_tax_summary?: boolean;
  bill_header_text?: string;
  bill_footer_message?: string;
  bill_font_size?: number;
  bill_font_weight?: string;
  bill_density?: "ultra-compact" | "compact" | "comfortable" | string;
  kot_font_size?: "medium" | "large" | "xlarge" | string;
}

export interface DeliveryPartnerControls {
  mask_customer_phone: boolean;
  require_gps_on_milestone: boolean;
  allow_cod_collection: boolean;
  allow_upi_collection: boolean;
  max_cash_in_hand: number;
  auto_assign_default_partner: boolean;
}

export interface PaginationMeta {
  page: number;
  limit: number;
  offset: number;
  total: number;
  hasMore: boolean;
}

export const DEFAULT_POS_WORKSTATION_CONFIG: Readonly<PosWorkstationConfig> = Object.freeze({
  show_item_pictures: true,
  grid_density: "comfortable",
  default_order_type: "dine_in",
  auto_kot_on_hold: false,
});

export const DEFAULT_PRINTER_STUDIO_CONFIG: Readonly<PrinterStudioConfig> = Object.freeze({
  restaurant_name: "LIMRA RESTAURANT",
  restaurant_address: "Main Road, Near Bus Stand, Egra, Purba Medinipur, WB - 721429",
  restaurant_phone: "+91 7501299357",
  logo_url: "/images/logo.png",
  restaurant_logo: "/images/logo.png",
  bill_logo_url: "/images/logo.png",
  gstin: "",
  restaurant_gstin: "",
  fssai_number: "",
  restaurant_fssai: "",
  sac_code: "996331",
  cgst_rate: 2.5,
  sgst_rate: 2.5,
  bill_show_upi_qr: true,
  upi_id: "",
  bill_upi_id: "",
  upi_name: "LIMRA RESTAURANT",
  bill_upi_payee_name: "LIMRA RESTAURANT",
  bill_qr_size: "medium",
  bill_show_review_qr: false,
  bill_review_url: "",
  bill_review_heading: "LOVE YOUR EXPERIENCE?",
  bill_review_subtext: "Scan to leave us a Google Review",
  auto_silent_print: true,
  bill_printer_name: "",
  kot_printer_name: "",
  bill_paper_width: 80,
  kot_paper_width: 80,
  bill_auto_cut: "partial",
  kot_auto_cut: "partial",
  bill_bottom_feed: 3,
  kot_bottom_feed: 3,
  bill_copies: 1,
  kot_copies: 1,
  bill_show_logo: true,
  bill_show_tax_summary: true,
  bill_header_text: "",
  bill_footer_message: "Thank You! Visit Again.",
  bill_font_size: 11.5,
  bill_font_weight: "800",
  bill_density: "compact",
  kot_font_size: "large",
});

export const DEFAULT_DELIVERY_PARTNER_CONTROLS: Readonly<DeliveryPartnerControls> = Object.freeze({
  mask_customer_phone: false,
  require_gps_on_milestone: true,
  allow_cod_collection: true,
  allow_upi_collection: true,
  max_cash_in_hand: 5000,
  auto_assign_default_partner: false,
});

export interface GalleryImageItem {
  id: string;
  url: string;
  caption: string;
  category: "ambience" | "dishes" | "kitchen" | "events" | string;
  visible: boolean;
}

export interface SiteSectionsVisibility {
  announcement: boolean;
  distance_banner: boolean;
  hero: boolean;
  trust_strip: boolean;
  promo_banner: boolean;
  chefs_picks: boolean;
  combos: boolean;
  full_menu: boolean;
  about_letter: boolean;
  blog_posts: boolean;
  gallery: boolean;
  order_tracker: boolean;
  dine_in_cta: boolean;
  whatsapp_fab: boolean;
}

export type WebsiteSectionKey =
  | "hero"
  | "trust_strip"
  | "promo_banner"
  | "chefs_picks"
  | "combos"
  | "full_menu"
  | "about_letter"
  | "blog_posts"
  | "gallery"
  | "order_tracker";

export const DEFAULT_WEBSITE_SECTION_ORDER: readonly WebsiteSectionKey[] = Object.freeze([
  "hero",
  "trust_strip",
  "promo_banner",
  "chefs_picks",
  "combos",
  "full_menu",
  "about_letter",
  "blog_posts",
  "gallery",
  "order_tracker",
]);

export type CashierSectionKey =
  | "pos"
  | "tables"
  | "hold"
  | "online"
  | "item_report"
  | "sales"
  | "delivery"
  | "stock";

export const DEFAULT_CASHIER_SECTION_ORDER: readonly CashierSectionKey[] = Object.freeze([
  "pos",
  "tables",
  "hold",
  "online",
  "item_report",
  "sales",
  "delivery",
  "stock",
]);

export type CashierSectionsVisibility = Record<CashierSectionKey, boolean>;

export const DEFAULT_CASHIER_SECTIONS_VISIBILITY: Readonly<CashierSectionsVisibility> =
  Object.freeze({
    pos: true,
    tables: true,
    hold: true,
    online: true,
    item_report: true,
    sales: true,
    delivery: true,
    stock: true,
  });

export interface SiteSectionBlocks {
  hero_trust_badge: string;
  hero_craving_deal_title: string;
  hero_craving_deal_subtitle: string;
  hero_craving_deal_badge: string;
  chefs_picks_kicker: string;
  chefs_picks_title: string;
  chefs_picks_subtitle: string;
  menu_kicker: string;
  menu_title: string;
  menu_subtitle: string;
  veg_only_label: string;
  trust_card_1_title: string;
  trust_card_1_desc: string;
  trust_card_2_title: string;
  trust_card_2_desc: string;
  trust_card_3_title: string;
  trust_card_3_desc: string;
  trust_card_4_title: string;
  trust_card_4_desc: string;
  blog_kicker: string;
  blog_title: string;
  gallery_kicker: string;
  gallery_title: string;
  tracker_kicker: string;
  tracker_title: string;
  tracker_subtitle: string;
  tracker_cta_label: string;
}

export const DEFAULT_SITE_SECTION_BLOCKS: Readonly<SiteSectionBlocks> = Object.freeze({
  hero_trust_badge: "4.9 Rated in Egra · 12,400+ Hot Meals Delivered",
  hero_craving_deal_title: "Chef's Signature Dum Biryani",
  hero_craving_deal_subtitle: "Slow-cooked in sealed handi with saffron & aged basmati · Served hot",
  hero_craving_deal_badge: "Today's Craving",
  chefs_picks_kicker: "Most Loved in Egra",
  chefs_picks_title: "Chef's Signature Picks",
  chefs_picks_subtitle:
    "Our highest-rated biryanis, charcoal kebabs, and house specials cooked fresh to order.",
  menu_kicker: "Full Kitchen Menu",
  menu_title: "Order Fresh from LIMRA",
  menu_subtitle: "Browse by category, filter Pure Veg, or search your favorite dish.",
  veg_only_label: "Pure Veg Only",
  trust_card_1_title: "Freshly Cooked Menu",
  trust_card_1_desc: "Handi Dum Biryani, Charcoal Kebabs & Wok Chinese",
  trust_card_2_title: "Live Egra GPS Delivery",
  trust_card_2_desc: "Fast doorstep delivery across Egra · Transparent ₹10/km rate",
  trust_card_3_title: "Contactless Table QR",
  trust_card_3_desc: "Scan & order live rounds right at Tables 1–19",
  trust_card_4_title: "GST & Razorpay Verified",
  trust_card_4_desc: "5% GST (SAC 996331) · Safe UPI, Cards & COD",
  blog_kicker: "Kitchen Stories & Notes",
  blog_title: "From the LIMRA Journal",
  gallery_kicker: "Inside LIMRA Egra",
  gallery_title: "Food & Ambience Gallery",
  tracker_kicker: "Live Order Status",
  tracker_title: "Track Your Order in Real Time",
  tracker_subtitle:
    "Enter your order number or phone to follow kitchen prep and rider GPS live.",
  tracker_cta_label: "Track Order",
});

export interface PanelMasterSwitches {
  cashier_enabled: boolean;
  delivery_enabled: boolean;
  stock_enabled: boolean;
  table_qr_enabled: boolean;
  waiter_enabled: boolean;
  kitchen_enabled: boolean;
}

export interface SiteCmsConfig {
  // 1. Branding & Theme
  brand_name: string;
  logo_url: string;
  favicon_url: string;
  primary_color: string;
  accent_color: string;
  header_badge_text: string;
  search_placeholder: string;

  // 2. Announcement & Hero
  announcement_enabled: boolean;
  announcement_text: string;
  announcement_link: string;
  hero_bg_url: string;
  hero_badge: string;
  hero_headline: string;
  hero_tagline: string;
  hero_primary_cta_label: string;
  hero_secondary_cta_label: string;
  promo_banner_url: string;
  promo_banner_title: string;
  promo_banner_subtitle: string;

  // 3. About / Chef's Letter & Exterior
  about_title: string;
  about_subtitle: string;
  about_body_letter: string;
  about_photo_url: string;
  exterior_photo_url: string;

  // 4. Photo Gallery
  gallery_images: GalleryImageItem[];

  // 5. Section Visibility, Layout Ordering & Copy Blocks
  sections_visibility: SiteSectionsVisibility;
  website_section_order: WebsiteSectionKey[];
  cashier_section_order: CashierSectionKey[];
  cashier_sections_visibility: CashierSectionsVisibility;
  section_blocks: SiteSectionBlocks;

  // 6. Contact, Socials, Footer & Legal
  phone: string;
  whatsapp_number: string;
  email: string;
  address: string;
  google_maps_url: string;
  google_review_url: string;
  opening_hours_text: string;
  instagram_url: string;
  facebook_url: string;
  footer_tagline: string;
  privacy_policy_md: string;
  terms_md: string;
  seo_title: string;
  seo_description: string;

  // 7. Store, Payments & Dine-In Controls
  online_ordering_enabled: boolean;
  delivery_enabled: boolean;
  pickup_enabled: boolean;
  cod_enabled: boolean;
  razorpay_enabled: boolean;
  cod_max_amount: number;
  maintenance_mode: boolean;
  maintenance_message: string;
  table_qr_ordering_enabled: boolean;
  table_call_waiter_enabled: boolean;
  table_welcome_note: string;
  table_count: number;
  table_zones: string[];

  // 8. Multi-Panel Master Switches
  panel_switches: PanelMasterSwitches;

  // 9. POS Workstation, Printer Studio & Delivery Partner Controls
  pos_config?: PosWorkstationConfig;
  printer_studio?: PrinterStudioConfig;
  delivery_controls?: DeliveryPartnerControls;
}

export const DEFAULT_SITE_CMS_CONFIG: Readonly<SiteCmsConfig> = Object.freeze({
  brand_name: "LIMRA",
  logo_url: "/images/logo.png",
  favicon_url: "/favicon.png",
  primary_color: "#0c831f",
  accent_color: "#ea580c",
  header_badge_text: "Open · Egra",
  search_placeholder: "Search biryani, tandoori, momos, shakes…",

  announcement_enabled: false,
  announcement_text: "Fresh Dum Biryani & Tandoor Kebabs — Free Pickup or Fast GPS Delivery across Egra!",
  announcement_link: "",
  hero_bg_url: "/images/hero_bg.png",
  hero_badge: "Egra, Purba Medinipur · SAC 996331 GST Compliant",
  hero_headline: "Authentic Dum Biryani, Kebabs & Multi-Cuisine Delivered Hot",
  hero_tagline:
    "Freshly cooked to order at LIMRA Kitchen, Egra. Live GPS delivery up to 15 km or instant table QR dining.",
  hero_primary_cta_label: "Pin Delivery GPS",
  hero_secondary_cta_label: "Dine-In Menu",
  promo_banner_url: "/images/food_biryani.png",
  promo_banner_title: "Chef's Family Feast Combos",
  promo_banner_subtitle: "Curated biryani, kebab & gravy combos cooked fresh for every occasion.",

  about_title: "From Our Kitchen in Egra",
  about_subtitle: "A Letter from LIMRA Restaurant",
  about_body_letter:
    "Welcome to LIMRA Restaurant, Main Road, Near Bus Stand, Egra. Every handi of Dum Biryani, charcoal-grilled Tandoori Kebab, and wok-tossed Chinese platter is prepared fresh to order with handpicked spices and strict hygiene standards. Whether you dine at our tables or order online to your doorstep, our promise is authentic taste and honest hospitality.",
  about_photo_url: "/images/about.jpg",
  exterior_photo_url: "/images/restaurant_exterior.png",

  gallery_images: [],

  sections_visibility: {
    announcement: true,
    distance_banner: true,
    hero: true,
    trust_strip: true,
    promo_banner: false,
    chefs_picks: true,
    combos: true,
    full_menu: true,
    about_letter: true,
    blog_posts: true,
    gallery: true,
    order_tracker: true,
    dine_in_cta: true,
    whatsapp_fab: true,
  },

  website_section_order: [...DEFAULT_WEBSITE_SECTION_ORDER],
  cashier_section_order: [...DEFAULT_CASHIER_SECTION_ORDER],
  cashier_sections_visibility: { ...DEFAULT_CASHIER_SECTIONS_VISIBILITY },

  section_blocks: { ...DEFAULT_SITE_SECTION_BLOCKS },

  phone: "+91 7501299357",
  whatsapp_number: "917501299357",
  email: "skarfat78690@gmail.com",
  address: "Main Road, Near Bus Stand, Egra, Purba Medinipur, West Bengal — 721429",
  google_maps_url: "https://www.google.com/maps?q=21.8603074,87.4793798",
  google_review_url: "",
  opening_hours_text: "Open Daily · 11:00 AM – 11:00 PM IST",
  instagram_url: "",
  facebook_url: "",
  footer_tagline: "Authentic Dum Biryani, Charcoal Kebabs & Multi-Cuisine Dining in Egra.",
  privacy_policy_md: "",
  terms_md: "",
  seo_title: "LIMRA Restaurant Egra | Order Biryani, Tandoori & Book Table",
  seo_description:
    "Order authentic Dum Biryani, Tandoor Kebabs, Chinese & Multi-Cuisine online from LIMRA Restaurant, Egra with live GPS delivery and contactless Table QR dining.",

  online_ordering_enabled: true,
  delivery_enabled: true,
  pickup_enabled: true,
  cod_enabled: true,
  razorpay_enabled: true,
  cod_max_amount: 0,
  maintenance_mode: false,
  maintenance_message:
    "LIMRA Website is undergoing scheduled maintenance. Please call us or visit our restaurant in Egra.",
  table_qr_ordering_enabled: true,
  table_call_waiter_enabled: true,
  table_welcome_note: "Scan, add dishes to your table tray, and send fresh rounds straight to our kitchen.",
  table_count: 19,
  table_zones: ["Indoor", "AC Hall", "Family Lounge"],

  panel_switches: {
    cashier_enabled: true,
    delivery_enabled: true,
    stock_enabled: true,
    table_qr_enabled: true,
    waiter_enabled: false,
    kitchen_enabled: false,
  },

  pos_config: { ...DEFAULT_POS_WORKSTATION_CONFIG },
  printer_studio: { ...DEFAULT_PRINTER_STUDIO_CONFIG },
  delivery_controls: { ...DEFAULT_DELIVERY_PARTNER_CONTROLS },
});

export interface BlogPostRecord {
  id: string;
  slug: string;
  title: string;
  subtitle: string;
  excerpt: string;
  content: string;
  cover_image_url: string;
  author_name: string;
  category: "story" | "blog" | "offer" | "letter" | "news";
  is_pinned: boolean;
  published: boolean;
  published_at: string;
  created_at?: string;
  updated_at?: string;
}

export interface MenuCategoryRecord {
  id?: string;
  slug: string;
  label: string;
  emoji: string;
  sort_order: number;
  visible: boolean;
  banner_image_url?: string;
}

export interface MediaLibraryAsset {
  id: string;
  url: string;
  filename: string;
  folder: "logo" | "hero" | "menu" | "blog" | "gallery" | "general";
  size_kb: number;
  uploaded_by?: string | null;
  created_at: string;
}

// ---------------------------------------------------------------------------
// Complete Multi-Panel Role Toggle Catalogs (Admin -> All 5 Staff Portals)
// ---------------------------------------------------------------------------

export const DELIVERY_TOGGLE_CATALOG: readonly ToggleDescriptor[] = Object.freeze([
  {
    key: "delivery.order_queue",
    label: "Assigned Orders Queue",
    hint: "View IDOR-scoped orders assigned to the logged-in rider",
    locked: true,
    group: "Delivery Portal",
  },
  {
    key: "delivery.live_map",
    label: "1-Tap GPS Navigation & Live Map",
    hint: "Enable live GPS coordinates broadcast and Google Maps routing",
    group: "Delivery Portal",
  },
  {
    key: "delivery.payment_collect",
    label: "Doorstep COD Cash / UPI QR Collection",
    hint: "Collect Cash, Razorpay Dynamic Link, or UPI QR + 12-digit UTR at doorstep",
    group: "Delivery Portal",
  },
  {
    key: "delivery.history_handover",
    label: "Cash-Only Handover Ledger",
    hint: "View completed deliveries and unsettled cash handover balance",
    group: "Delivery Portal",
  },
]);

export const STOCK_TOGGLE_CATALOG: readonly ToggleDescriptor[] = Object.freeze([
  {
    key: "data_user.inventory",
    label: "Godown Inventory In / Out Ledger",
    hint: "Record opening stock, stock-in, stock-out, and FIFO lot entries",
    locked: true,
    group: "Stock Portal",
  },
  {
    key: "data_user.menu_edit",
    label: "Menu Master Availability & Price Edit",
    hint: "Allow stock manager to update dish availability and catalog details",
    group: "Stock Portal",
  },
  {
    key: "data_user.finance",
    label: "Show Financial Valuation & Purchase Cost (₹)",
    hint: "OFF masks purchase rates and total ₹ stock valuation for data_user role",
    group: "Stock Portal",
  },
]);

export const WAITER_TOGGLE_CATALOG: readonly ToggleDescriptor[] = Object.freeze([
  {
    key: "waiter.floor_plan",
    label: "Live Tables 1–19 Floor Plan",
    hint: "View occupied/vacant tables and running rounds",
    locked: true,
    group: "Waiter Portal",
  },
  {
    key: "waiter.take_order",
    label: "Take Table Order & Fire KOT Round",
    hint: "Add items and place supplementary rounds to tables",
    group: "Waiter Portal",
  },
  {
    key: "waiter.alerts",
    label: "Receive Call-Waiter & Ready Alerts",
    hint: "Real-time chimes when diners tap Call Waiter or kitchen marks Ready",
    group: "Waiter Portal",
  },
  {
    key: "waiter.bill_request",
    label: "Request Bill from Cashier",
    hint: "Trigger billing request (cannot settle/close cash bills directly)",
    group: "Waiter Portal",
  },
  {
    key: "waiter.table_transfer",
    label: "Transfer / Swap Table Sessions",
    hint: "Move an active table order to another table",
    group: "Waiter Portal",
  },
]);

export const KITCHEN_TOGGLE_CATALOG: readonly ToggleDescriptor[] = Object.freeze([
  {
    key: "kitchen.kds_queue",
    label: "Live Kitchen Display Queue (KDS)",
    hint: "View incoming KOTs and bump orders from Preparing to Ready",
    locked: true,
    group: "Kitchen KDS",
  },
  {
    key: "kitchen.oos_toggle",
    label: "Mark Dish Out-of-Stock (Availability Only)",
    hint: "Allow kitchen chefs to toggle dish availability without editing prices",
    group: "Kitchen KDS",
  },
]);

export const ALL_ROLE_TOGGLE_CATALOGS: Readonly<Record<string, readonly ToggleDescriptor[]>> =
  Object.freeze({
    cashier: CASHIER_TOGGLE_CATALOG,
    delivery: DELIVERY_TOGGLE_CATALOG,
    data_user: STOCK_TOGGLE_CATALOG,
    waiter: WAITER_TOGGLE_CATALOG,
    kitchen: KITCHEN_TOGGLE_CATALOG,
  });

// ---------------------------------------------------------------------------
// Sanitizers & Zod DTOs
// ---------------------------------------------------------------------------

function sanitizeSafeUrl(val: unknown, fallback = ""): string {
  const clean = String(val ?? "").trim();
  if (!clean) return fallback;
  if (
    clean.startsWith("/") ||
    /^https?:\/\//i.test(clean) ||
    /^data:image\/[a-z0-9.+-]+;base64,/i.test(clean)
  ) {
    return clean.slice(0, 2000);
  }
  return fallback;
}

function sanitizeHexColor(val: unknown, fallback: string): string {
  const clean = String(val ?? "").trim();
  if (/^#[0-9a-fA-F]{6}$/.test(clean) || /^#[0-9a-fA-F]{3}$/.test(clean)) {
    return clean;
  }
  return fallback;
}

function sanitizeString(val: unknown, fallback: string, maxLen = 500): string {
  if (val === undefined || val === null) return fallback;
  return String(val).slice(0, maxLen);
}

function sanitizeBool(val: unknown, fallback: boolean): boolean {
  if (typeof val === "boolean") return val;
  if (val === "true" || val === 1 || val === "1") return true;
  if (val === "false" || val === 0 || val === "0") return false;
  return fallback;
}

export function normalizeSiteCmsConfig(
  raw: Record<string, unknown> | Partial<SiteCmsConfig> = {},
  base: SiteCmsConfig = DEFAULT_SITE_CMS_CONFIG
): SiteCmsConfig {
  const src =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};

  const rawVis =
    src["sections_visibility"] && typeof src["sections_visibility"] === "object"
      ? (src["sections_visibility"] as Record<string, unknown>)
      : {};
  const sections_visibility: SiteSectionsVisibility = {
    announcement: sanitizeBool(rawVis["announcement"], base.sections_visibility.announcement),
    distance_banner: sanitizeBool(rawVis["distance_banner"], base.sections_visibility.distance_banner),
    hero: sanitizeBool(rawVis["hero"], base.sections_visibility.hero),
    trust_strip: sanitizeBool(rawVis["trust_strip"], base.sections_visibility.trust_strip ?? true),
    promo_banner: sanitizeBool(rawVis["promo_banner"], base.sections_visibility.promo_banner),
    chefs_picks: sanitizeBool(rawVis["chefs_picks"], base.sections_visibility.chefs_picks),
    combos: sanitizeBool(rawVis["combos"], base.sections_visibility.combos),
    full_menu: sanitizeBool(rawVis["full_menu"], base.sections_visibility.full_menu),
    about_letter: sanitizeBool(rawVis["about_letter"], base.sections_visibility.about_letter),
    blog_posts: sanitizeBool(rawVis["blog_posts"], base.sections_visibility.blog_posts),
    gallery: sanitizeBool(rawVis["gallery"], base.sections_visibility.gallery),
    order_tracker: sanitizeBool(rawVis["order_tracker"], base.sections_visibility.order_tracker),
    dine_in_cta: sanitizeBool(rawVis["dine_in_cta"], base.sections_visibility.dine_in_cta),
    whatsapp_fab: sanitizeBool(rawVis["whatsapp_fab"], base.sections_visibility.whatsapp_fab),
  };

  const sanitizeSectionOrder = <T extends string>(
    candidate: unknown,
    fallback: readonly T[],
    canonical: readonly T[]
  ): T[] => {
    const allowed = new Set<string>(canonical);
    const source = Array.isArray(candidate) ? candidate : fallback;
    const seen = new Set<T>();
    const out: T[] = [];
    for (const item of source) {
      const key = String(item ?? "").trim() as T;
      if (allowed.has(key) && !seen.has(key)) {
        seen.add(key);
        out.push(key);
      }
    }
    for (const key of canonical) {
      if (!seen.has(key)) {
        seen.add(key);
        out.push(key);
      }
    }
    return out;
  };

  const website_section_order: WebsiteSectionKey[] = sanitizeSectionOrder(
    src["website_section_order"],
    base.website_section_order ?? DEFAULT_WEBSITE_SECTION_ORDER,
    DEFAULT_WEBSITE_SECTION_ORDER
  );

  const cashier_section_order: CashierSectionKey[] = sanitizeSectionOrder(
    src["cashier_section_order"],
    base.cashier_section_order ?? DEFAULT_CASHIER_SECTION_ORDER,
    DEFAULT_CASHIER_SECTION_ORDER
  );

  const cashierVisBase: CashierSectionsVisibility =
    base.cashier_sections_visibility ?? DEFAULT_CASHIER_SECTIONS_VISIBILITY;
  const rawCashierVis =
    src["cashier_sections_visibility"] &&
    typeof src["cashier_sections_visibility"] === "object" &&
    !Array.isArray(src["cashier_sections_visibility"])
      ? (src["cashier_sections_visibility"] as Record<string, unknown>)
      : {};
  const cashier_sections_visibility: CashierSectionsVisibility = {
    pos: sanitizeBool(rawCashierVis["pos"], cashierVisBase.pos),
    tables: sanitizeBool(rawCashierVis["tables"], cashierVisBase.tables),
    hold: sanitizeBool(rawCashierVis["hold"], cashierVisBase.hold),
    online: sanitizeBool(rawCashierVis["online"], cashierVisBase.online),
    item_report: sanitizeBool(rawCashierVis["item_report"], cashierVisBase.item_report),
    sales: sanitizeBool(rawCashierVis["sales"], cashierVisBase.sales),
    delivery: sanitizeBool(rawCashierVis["delivery"], cashierVisBase.delivery),
    stock: sanitizeBool(rawCashierVis["stock"], cashierVisBase.stock),
  };

  const blocksBase: SiteSectionBlocks = base.section_blocks ?? DEFAULT_SITE_SECTION_BLOCKS;
  const rawBlocks =
    src["section_blocks"] &&
    typeof src["section_blocks"] === "object" &&
    !Array.isArray(src["section_blocks"])
      ? (src["section_blocks"] as Record<string, unknown>)
      : {};
  const section_blocks: SiteSectionBlocks = {
    hero_trust_badge: sanitizeString(
      rawBlocks["hero_trust_badge"],
      blocksBase.hero_trust_badge,
      140
    ),
    hero_craving_deal_title: sanitizeString(
      rawBlocks["hero_craving_deal_title"],
      blocksBase.hero_craving_deal_title,
      140
    ),
    hero_craving_deal_subtitle: sanitizeString(
      rawBlocks["hero_craving_deal_subtitle"],
      blocksBase.hero_craving_deal_subtitle,
      240
    ),
    hero_craving_deal_badge: sanitizeString(
      rawBlocks["hero_craving_deal_badge"],
      blocksBase.hero_craving_deal_badge,
      60
    ),
    chefs_picks_kicker: sanitizeString(
      rawBlocks["chefs_picks_kicker"],
      blocksBase.chefs_picks_kicker,
      80
    ),
    chefs_picks_title: sanitizeString(
      rawBlocks["chefs_picks_title"],
      blocksBase.chefs_picks_title,
      140
    ),
    chefs_picks_subtitle: sanitizeString(
      rawBlocks["chefs_picks_subtitle"],
      blocksBase.chefs_picks_subtitle,
      260
    ),
    menu_kicker: sanitizeString(rawBlocks["menu_kicker"], blocksBase.menu_kicker, 80),
    menu_title: sanitizeString(rawBlocks["menu_title"], blocksBase.menu_title, 140),
    menu_subtitle: sanitizeString(rawBlocks["menu_subtitle"], blocksBase.menu_subtitle, 260),
    veg_only_label: sanitizeString(rawBlocks["veg_only_label"], blocksBase.veg_only_label, 60),
    trust_card_1_title: sanitizeString(
      rawBlocks["trust_card_1_title"],
      blocksBase.trust_card_1_title,
      100
    ),
    trust_card_1_desc: sanitizeString(
      rawBlocks["trust_card_1_desc"],
      blocksBase.trust_card_1_desc,
      200
    ),
    trust_card_2_title: sanitizeString(
      rawBlocks["trust_card_2_title"],
      blocksBase.trust_card_2_title,
      100
    ),
    trust_card_2_desc: sanitizeString(
      rawBlocks["trust_card_2_desc"],
      blocksBase.trust_card_2_desc,
      200
    ),
    trust_card_3_title: sanitizeString(
      rawBlocks["trust_card_3_title"],
      blocksBase.trust_card_3_title,
      100
    ),
    trust_card_3_desc: sanitizeString(
      rawBlocks["trust_card_3_desc"],
      blocksBase.trust_card_3_desc,
      200
    ),
    trust_card_4_title: sanitizeString(
      rawBlocks["trust_card_4_title"],
      blocksBase.trust_card_4_title,
      100
    ),
    trust_card_4_desc: sanitizeString(
      rawBlocks["trust_card_4_desc"],
      blocksBase.trust_card_4_desc,
      200
    ),
    blog_kicker: sanitizeString(rawBlocks["blog_kicker"], blocksBase.blog_kicker, 80),
    blog_title: sanitizeString(rawBlocks["blog_title"], blocksBase.blog_title, 140),
    gallery_kicker: sanitizeString(rawBlocks["gallery_kicker"], blocksBase.gallery_kicker, 80),
    gallery_title: sanitizeString(rawBlocks["gallery_title"], blocksBase.gallery_title, 140),
    tracker_kicker: sanitizeString(rawBlocks["tracker_kicker"], blocksBase.tracker_kicker, 80),
    tracker_title: sanitizeString(rawBlocks["tracker_title"], blocksBase.tracker_title, 140),
    tracker_subtitle: sanitizeString(
      rawBlocks["tracker_subtitle"],
      blocksBase.tracker_subtitle,
      260
    ),
    tracker_cta_label: sanitizeString(
      rawBlocks["tracker_cta_label"],
      blocksBase.tracker_cta_label,
      60
    ),
  };

  const rawPanels =
    src["panel_switches"] && typeof src["panel_switches"] === "object"
      ? (src["panel_switches"] as Record<string, unknown>)
      : {};
  const panel_switches: PanelMasterSwitches = {
    cashier_enabled: sanitizeBool(rawPanels["cashier_enabled"], base.panel_switches.cashier_enabled),
    delivery_enabled: sanitizeBool(rawPanels["delivery_enabled"], base.panel_switches.delivery_enabled),
    stock_enabled: sanitizeBool(rawPanels["stock_enabled"], base.panel_switches.stock_enabled),
    table_qr_enabled: sanitizeBool(rawPanels["table_qr_enabled"], base.panel_switches.table_qr_enabled),
    waiter_enabled: sanitizeBool(rawPanels["waiter_enabled"], base.panel_switches.waiter_enabled),
    kitchen_enabled: sanitizeBool(rawPanels["kitchen_enabled"], base.panel_switches.kitchen_enabled),
  };

  const rawGallery = Array.isArray(src["gallery_images"])
    ? src["gallery_images"]
    : base.gallery_images;
  const gallery_images: GalleryImageItem[] = rawGallery
    .slice(0, 60)
    .map((entry, idx) => {
      const obj = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
      const url = sanitizeSafeUrl(obj["url"], "");
      if (!url) return null;
      return {
        id: sanitizeString(obj["id"], `gal-${idx + 1}`, 80) || `gal-${idx + 1}`,
        url,
        caption: sanitizeString(obj["caption"], "", 240),
        category: sanitizeString(obj["category"], "ambience", 40) || "ambience",
        visible: sanitizeBool(obj["visible"], true),
      };
    })
    .filter((x): x is GalleryImageItem => x !== null);

  const rawZones = Array.isArray(src["table_zones"]) ? src["table_zones"] : base.table_zones;
  const table_zones = rawZones
    .map((zVal) => String(zVal || "").trim().slice(0, 40))
    .filter(Boolean)
    .slice(0, 12);

  const rawTableCount = Number(src["table_count"] ?? base.table_count);
  const table_count = Number.isFinite(rawTableCount)
    ? Math.max(1, Math.min(99, Math.floor(rawTableCount)))
    : base.table_count;

  const rawCodMax = Number(src["cod_max_amount"] ?? base.cod_max_amount);
  const cod_max_amount = Number.isFinite(rawCodMax) ? Math.max(0, Math.round(rawCodMax)) : 0;

  const posBase: PosWorkstationConfig = base.pos_config ?? DEFAULT_POS_WORKSTATION_CONFIG;
  const rawPos =
    src["pos_config"] && typeof src["pos_config"] === "object" && !Array.isArray(src["pos_config"])
      ? (src["pos_config"] as Record<string, unknown>)
      : {};
  const rawDensity = String(rawPos["grid_density"] ?? posBase.grid_density);
  const grid_density: "compact" | "comfortable" =
    rawDensity === "compact" || rawDensity === "comfortable" ? rawDensity : posBase.grid_density;
  const rawOrderType = String(rawPos["default_order_type"] ?? posBase.default_order_type);
  const default_order_type: "dine_in" | "takeaway" | "delivery" =
    rawOrderType === "dine_in" || rawOrderType === "takeaway" || rawOrderType === "delivery"
      ? rawOrderType
      : posBase.default_order_type;
  const pos_config: PosWorkstationConfig = {
    show_item_pictures: sanitizeBool(rawPos["show_item_pictures"], posBase.show_item_pictures),
    grid_density,
    default_order_type,
    auto_kot_on_hold: sanitizeBool(rawPos["auto_kot_on_hold"], posBase.auto_kot_on_hold),
  };

  const printerBase: PrinterStudioConfig = base.printer_studio ?? DEFAULT_PRINTER_STUDIO_CONFIG;
  const rawPrinter =
    src["printer_studio"] &&
    typeof src["printer_studio"] === "object" &&
    !Array.isArray(src["printer_studio"])
      ? (src["printer_studio"] as Record<string, unknown>)
      : {};
  const clampIntRange = (val: unknown, fallback: number, min: number, max: number) => {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, Math.floor(n)));
  };
  const normWidth = (val: unknown, fallback: 58 | 80 | number = 80): 58 | 80 => {
    const n = Number(val);
    if (n === 58) return 58;
    if (n === 80) return 80;
    return Number(fallback) === 58 ? 58 : 80;
  };
  const normCut = (val: unknown, fallback: string = "partial"): "partial" | "full" => {
    if (val === "full") return "full";
    if (val === "partial") return "partial";
    return fallback === "full" ? "full" : "partial";
  };
  const resolvedLogoUrl = sanitizeSafeUrl(
    rawPrinter["bill_logo_url"] ?? rawPrinter["restaurant_logo"] ?? rawPrinter["logo_url"],
    printerBase.bill_logo_url ?? printerBase.logo_url ?? "/images/logo.png"
  );
  const resolvedGstin = sanitizeString(
    rawPrinter["gstin"] ?? rawPrinter["restaurant_gstin"],
    printerBase.gstin ?? printerBase.restaurant_gstin ?? "",
    20
  ).trim();
  const resolvedFssai = sanitizeString(
    rawPrinter["fssai_number"] ?? rawPrinter["restaurant_fssai"] ?? rawPrinter["fssai"],
    printerBase.fssai_number ?? printerBase.restaurant_fssai ?? "",
    20
  ).trim();
  const resolvedUpiId = sanitizeString(
    rawPrinter["upi_id"] ?? rawPrinter["bill_upi_id"],
    printerBase.upi_id ?? printerBase.bill_upi_id ?? "",
    120
  ).trim();
  const resolvedUpiName = sanitizeString(
    rawPrinter["upi_name"] ?? rawPrinter["bill_upi_payee_name"],
    printerBase.upi_name ?? printerBase.bill_upi_payee_name ?? "LIMRA RESTAURANT",
    120
  ).trim();
  const clampNumRange = (val: unknown, fallback: number, min: number, max: number) => {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
  };
  const normQrSize = (val: unknown, fallback: string = "medium"): "small" | "medium" | "large" | "none" => {
    const s = String(val ?? fallback).toLowerCase();
    if (s === "small" || s === "medium" || s === "large" || s === "none") return s;
    return "medium";
  };
  const normDensity = (
    val: unknown,
    fallback: string = "compact"
  ): "ultra-compact" | "compact" | "comfortable" => {
    const s = String(val ?? fallback).toLowerCase();
    if (s === "ultra-compact" || s === "compact" || s === "comfortable") return s;
    return "compact";
  };
  const normKotFontSize = (
    val: unknown,
    fallback: string = "large"
  ): "medium" | "large" | "xlarge" => {
    const s = String(val ?? fallback).toLowerCase();
    if (s === "medium" || s === "large" || s === "xlarge") return s;
    return "large";
  };

  const printer_studio: PrinterStudioConfig = {
    restaurant_name: sanitizeString(
      rawPrinter["restaurant_name"],
      printerBase.restaurant_name ?? "LIMRA RESTAURANT",
      120
    ),
    restaurant_address: sanitizeString(
      rawPrinter["restaurant_address"],
      printerBase.restaurant_address ?? "Main Road, Near Bus Stand, Egra, Purba Medinipur, WB - 721429",
      300
    ),
    restaurant_phone: sanitizeString(
      rawPrinter["restaurant_phone"],
      printerBase.restaurant_phone ?? "+91 7501299357",
      40
    ),
    logo_url: resolvedLogoUrl,
    restaurant_logo: resolvedLogoUrl,
    bill_logo_url: resolvedLogoUrl,
    gstin: resolvedGstin,
    restaurant_gstin: resolvedGstin,
    fssai_number: resolvedFssai,
    restaurant_fssai: resolvedFssai,
    sac_code: sanitizeString(rawPrinter["sac_code"], printerBase.sac_code ?? "996331", 16) || "996331",
    cgst_rate: clampNumRange(rawPrinter["cgst_rate"], printerBase.cgst_rate ?? 2.5, 0, 28),
    sgst_rate: clampNumRange(rawPrinter["sgst_rate"], printerBase.sgst_rate ?? 2.5, 0, 28),
    upi_id: resolvedUpiId,
    bill_upi_id: resolvedUpiId,
    upi_name: resolvedUpiName,
    bill_upi_payee_name: resolvedUpiName,
    bill_qr_size: normQrSize(rawPrinter["bill_qr_size"], printerBase.bill_qr_size ?? "medium"),
    auto_silent_print: sanitizeBool(
      rawPrinter["auto_silent_print"],
      printerBase.auto_silent_print ?? true
    ),
    bill_printer_name: sanitizeString(
      rawPrinter["bill_printer_name"],
      printerBase.bill_printer_name ?? "",
      160
    ),
    kot_printer_name: sanitizeString(
      rawPrinter["kot_printer_name"],
      printerBase.kot_printer_name ?? "",
      160
    ),
    bill_paper_width: normWidth(rawPrinter["bill_paper_width"], printerBase.bill_paper_width ?? 80),
    kot_paper_width: normWidth(rawPrinter["kot_paper_width"], printerBase.kot_paper_width ?? 80),
    bill_auto_cut: normCut(rawPrinter["bill_auto_cut"], printerBase.bill_auto_cut ?? "partial"),
    kot_auto_cut: normCut(rawPrinter["kot_auto_cut"], printerBase.kot_auto_cut ?? "partial"),
    bill_bottom_feed: clampIntRange(
      rawPrinter["bill_bottom_feed"],
      printerBase.bill_bottom_feed ?? 3,
      0,
      10
    ),
    kot_bottom_feed: clampIntRange(
      rawPrinter["kot_bottom_feed"],
      printerBase.kot_bottom_feed ?? 3,
      0,
      10
    ),
    bill_copies: clampIntRange(rawPrinter["bill_copies"], printerBase.bill_copies ?? 1, 1, 5),
    kot_copies: clampIntRange(rawPrinter["kot_copies"], printerBase.kot_copies ?? 1, 1, 5),
    bill_show_logo: sanitizeBool(rawPrinter["bill_show_logo"], printerBase.bill_show_logo ?? true),
    bill_show_tax_summary: sanitizeBool(
      rawPrinter["bill_show_tax_summary"],
      printerBase.bill_show_tax_summary ?? true
    ),
    bill_show_upi_qr: sanitizeBool(
      rawPrinter["bill_show_upi_qr"],
      printerBase.bill_show_upi_qr ?? true
    ),
    bill_show_review_qr: sanitizeBool(
      rawPrinter["bill_show_review_qr"],
      printerBase.bill_show_review_qr ?? false
    ),
    bill_header_text: sanitizeString(
      rawPrinter["bill_header_text"],
      printerBase.bill_header_text ?? "",
      300
    ),
    bill_footer_message: sanitizeString(
      rawPrinter["bill_footer_message"],
      printerBase.bill_footer_message ?? "Thank You! Visit Again.",
      300
    ),
    bill_review_url: sanitizeSafeUrl(
      rawPrinter["bill_review_url"],
      printerBase.bill_review_url ?? ""
    ),
    bill_review_heading: sanitizeString(
      rawPrinter["bill_review_heading"],
      printerBase.bill_review_heading ?? "LOVE YOUR EXPERIENCE?",
      120
    ),
    bill_review_subtext: sanitizeString(
      rawPrinter["bill_review_subtext"],
      printerBase.bill_review_subtext ?? "Scan to leave us a Google Review",
      180
    ),
    bill_font_size: clampNumRange(rawPrinter["bill_font_size"], printerBase.bill_font_size ?? 11.5, 9, 16),
    bill_font_weight: sanitizeString(
      rawPrinter["bill_font_weight"],
      printerBase.bill_font_weight ?? "800",
      10
    ),
    bill_density: normDensity(rawPrinter["bill_density"], printerBase.bill_density ?? "compact"),
    kot_font_size: normKotFontSize(rawPrinter["kot_font_size"], printerBase.kot_font_size ?? "large"),
  };

  const delBase: DeliveryPartnerControls =
    base.delivery_controls ?? DEFAULT_DELIVERY_PARTNER_CONTROLS;
  const rawDel =
    src["delivery_controls"] &&
    typeof src["delivery_controls"] === "object" &&
    !Array.isArray(src["delivery_controls"])
      ? (src["delivery_controls"] as Record<string, unknown>)
      : {};
  const rawMaxCash = Number(rawDel["max_cash_in_hand"] ?? delBase.max_cash_in_hand);
  const max_cash_in_hand = Number.isFinite(rawMaxCash)
    ? Math.max(0, Math.min(1000000, Math.round(rawMaxCash)))
    : delBase.max_cash_in_hand;
  const delivery_controls: DeliveryPartnerControls = {
    mask_customer_phone: sanitizeBool(
      rawDel["mask_customer_phone"],
      delBase.mask_customer_phone
    ),
    require_gps_on_milestone: sanitizeBool(
      rawDel["require_gps_on_milestone"],
      delBase.require_gps_on_milestone
    ),
    allow_cod_collection: sanitizeBool(
      rawDel["allow_cod_collection"],
      delBase.allow_cod_collection
    ),
    allow_upi_collection: sanitizeBool(
      rawDel["allow_upi_collection"],
      delBase.allow_upi_collection
    ),
    max_cash_in_hand,
    auto_assign_default_partner: sanitizeBool(
      rawDel["auto_assign_default_partner"],
      delBase.auto_assign_default_partner
    ),
  };

  return {
    brand_name: sanitizeString(src["brand_name"], base.brand_name, 80).trim() || base.brand_name,
    logo_url: sanitizeSafeUrl(src["logo_url"], base.logo_url),
    favicon_url: sanitizeSafeUrl(src["favicon_url"], base.favicon_url),
    primary_color: sanitizeHexColor(src["primary_color"], base.primary_color),
    accent_color: sanitizeHexColor(src["accent_color"], base.accent_color),
    header_badge_text: sanitizeString(src["header_badge_text"], base.header_badge_text, 60),
    search_placeholder: sanitizeString(src["search_placeholder"], base.search_placeholder, 120),

    announcement_enabled: sanitizeBool(src["announcement_enabled"], base.announcement_enabled),
    announcement_text: sanitizeString(src["announcement_text"], base.announcement_text, 300),
    announcement_link: sanitizeSafeUrl(src["announcement_link"], base.announcement_link),
    hero_bg_url: sanitizeSafeUrl(src["hero_bg_url"], base.hero_bg_url),
    hero_badge: sanitizeString(src["hero_badge"], base.hero_badge, 120),
    hero_headline: sanitizeString(src["hero_headline"], base.hero_headline, 200),
    hero_tagline: sanitizeString(src["hero_tagline"], base.hero_tagline, 400),
    hero_primary_cta_label: sanitizeString(src["hero_primary_cta_label"], base.hero_primary_cta_label, 50),
    hero_secondary_cta_label: sanitizeString(
      src["hero_secondary_cta_label"],
      base.hero_secondary_cta_label,
      50
    ),
    promo_banner_url: sanitizeSafeUrl(src["promo_banner_url"], base.promo_banner_url),
    promo_banner_title: sanitizeString(src["promo_banner_title"], base.promo_banner_title, 140),
    promo_banner_subtitle: sanitizeString(src["promo_banner_subtitle"], base.promo_banner_subtitle, 300),

    about_title: sanitizeString(src["about_title"], base.about_title, 160),
    about_subtitle: sanitizeString(src["about_subtitle"], base.about_subtitle, 160),
    about_body_letter: sanitizeString(src["about_body_letter"], base.about_body_letter, 8000),
    about_photo_url: sanitizeSafeUrl(src["about_photo_url"], base.about_photo_url),
    exterior_photo_url: sanitizeSafeUrl(src["exterior_photo_url"], base.exterior_photo_url),

    gallery_images,
    sections_visibility,
    website_section_order,
    cashier_section_order,
    cashier_sections_visibility,
    section_blocks,

    phone: sanitizeString(src["phone"], base.phone, 40),
    whatsapp_number: sanitizeString(src["whatsapp_number"], base.whatsapp_number, 25).replace(/[^\d]/g, ""),
    email: sanitizeString(src["email"], base.email, 120),
    address: sanitizeString(src["address"], base.address, 300),
    google_maps_url: sanitizeSafeUrl(src["google_maps_url"], base.google_maps_url),
    google_review_url: sanitizeSafeUrl(src["google_review_url"], base.google_review_url),
    opening_hours_text: sanitizeString(src["opening_hours_text"], base.opening_hours_text, 160),
    instagram_url: sanitizeSafeUrl(src["instagram_url"], base.instagram_url),
    facebook_url: sanitizeSafeUrl(src["facebook_url"], base.facebook_url),
    footer_tagline: sanitizeString(src["footer_tagline"], base.footer_tagline, 300),
    privacy_policy_md: sanitizeString(src["privacy_policy_md"], base.privacy_policy_md, 16000),
    terms_md: sanitizeString(src["terms_md"], base.terms_md, 16000),
    seo_title: sanitizeString(src["seo_title"], base.seo_title, 160),
    seo_description: sanitizeString(src["seo_description"], base.seo_description, 320),

    online_ordering_enabled: sanitizeBool(src["online_ordering_enabled"], base.online_ordering_enabled),
    delivery_enabled: sanitizeBool(src["delivery_enabled"], base.delivery_enabled),
    pickup_enabled: sanitizeBool(src["pickup_enabled"], base.pickup_enabled),
    cod_enabled: sanitizeBool(src["cod_enabled"], base.cod_enabled),
    razorpay_enabled: sanitizeBool(src["razorpay_enabled"], base.razorpay_enabled),
    cod_max_amount,
    maintenance_mode: sanitizeBool(src["maintenance_mode"], base.maintenance_mode),
    maintenance_message: sanitizeString(src["maintenance_message"], base.maintenance_message, 400),
    table_qr_ordering_enabled: sanitizeBool(
      src["table_qr_ordering_enabled"],
      base.table_qr_ordering_enabled
    ),
    table_call_waiter_enabled: sanitizeBool(
      src["table_call_waiter_enabled"],
      base.table_call_waiter_enabled
    ),
    table_welcome_note: sanitizeString(src["table_welcome_note"], base.table_welcome_note, 300),
    table_count,
    table_zones: table_zones.length > 0 ? table_zones : [...base.table_zones],

    panel_switches,
    pos_config,
    printer_studio,
    delivery_controls,
  };
}

export const BlogPostUpsertDto = z.object({
  id: z.string().uuid().optional(),
  slug: z.string().min(2).max(120).optional(),
  title: z.string().min(2).max(200),
  subtitle: z.string().max(240).optional().default(""),
  excerpt: z.string().max(500).optional().default(""),
  content: z.string().min(1).max(20000),
  cover_image_url: z.string().max(2000).optional().default("/images/placeholder_food.jpg"),
  author_name: z.string().max(100).optional().default("LIMRA Kitchen"),
  category: z.enum(["story", "blog", "offer", "letter", "news"]).optional().default("story"),
  is_pinned: z.boolean().optional().default(false),
  published: z.boolean().optional().default(true),
});

export const MenuCategoryUpsertDto = z.object({
  id: z.string().uuid().optional(),
  slug: z
    .string()
    .min(1)
    .max(60)
    .regex(/^[a-z0-9_-]+$/i, "Slug must be alphanumeric with dashes/underscores"),
  label: z.string().min(1).max(80),
  emoji: z.string().max(16).optional().default("🍛"),
  sort_order: z.coerce.number().int().min(0).max(9999).optional().default(100),
  visible: z.boolean().optional().default(true),
  banner_image_url: z.string().max(2000).optional().default(""),
});

export const SiteSectionBlocksSchema = z.object({
  hero_trust_badge: z.string().max(140).optional(),
  hero_craving_deal_title: z.string().max(140).optional(),
  hero_craving_deal_subtitle: z.string().max(240).optional(),
  hero_craving_deal_badge: z.string().max(60).optional(),
  chefs_picks_kicker: z.string().max(80).optional(),
  chefs_picks_title: z.string().max(140).optional(),
  chefs_picks_subtitle: z.string().max(260).optional(),
  menu_kicker: z.string().max(80).optional(),
  menu_title: z.string().max(140).optional(),
  menu_subtitle: z.string().max(260).optional(),
  veg_only_label: z.string().max(60).optional(),
  trust_card_1_title: z.string().max(100).optional(),
  trust_card_1_desc: z.string().max(200).optional(),
  trust_card_2_title: z.string().max(100).optional(),
  trust_card_2_desc: z.string().max(200).optional(),
  trust_card_3_title: z.string().max(100).optional(),
  trust_card_3_desc: z.string().max(200).optional(),
  trust_card_4_title: z.string().max(100).optional(),
  trust_card_4_desc: z.string().max(200).optional(),
  blog_kicker: z.string().max(80).optional(),
  blog_title: z.string().max(140).optional(),
  gallery_kicker: z.string().max(80).optional(),
  gallery_title: z.string().max(140).optional(),
  tracker_kicker: z.string().max(80).optional(),
  tracker_title: z.string().max(140).optional(),
  tracker_subtitle: z.string().max(260).optional(),
  tracker_cta_label: z.string().max(60).optional(),
});

export const WebsiteSectionKeySchema = z.enum([
  "hero",
  "trust_strip",
  "promo_banner",
  "chefs_picks",
  "combos",
  "full_menu",
  "about_letter",
  "blog_posts",
  "gallery",
  "order_tracker",
]);

export const CashierSectionKeySchema = z.enum([
  "pos",
  "tables",
  "hold",
  "online",
  "item_report",
  "sales",
  "delivery",
  "stock",
]);

export const CashierSectionsVisibilitySchema = z.object({
  pos: z.boolean().optional(),
  tables: z.boolean().optional(),
  hold: z.boolean().optional(),
  online: z.boolean().optional(),
  item_report: z.boolean().optional(),
  sales: z.boolean().optional(),
  delivery: z.boolean().optional(),
  stock: z.boolean().optional(),
});

export const SiteCmsConfigPatchDto = z
  .object({
    sections_visibility: z
      .object({
        announcement: z.boolean().optional(),
        distance_banner: z.boolean().optional(),
        hero: z.boolean().optional(),
        trust_strip: z.boolean().optional(),
        promo_banner: z.boolean().optional(),
        chefs_picks: z.boolean().optional(),
        combos: z.boolean().optional(),
        full_menu: z.boolean().optional(),
        about_letter: z.boolean().optional(),
        blog_posts: z.boolean().optional(),
        gallery: z.boolean().optional(),
        order_tracker: z.boolean().optional(),
        dine_in_cta: z.boolean().optional(),
        whatsapp_fab: z.boolean().optional(),
      })
      .optional(),
    website_section_order: z.array(WebsiteSectionKeySchema).optional(),
    cashier_section_order: z.array(CashierSectionKeySchema).optional(),
    cashier_sections_visibility: CashierSectionsVisibilitySchema.optional(),
    section_blocks: SiteSectionBlocksSchema.optional(),
  })
  .passthrough();
