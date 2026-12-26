import React, { useCallback, useEffect, useState } from 'react';
import {
  DEFAULT_CASHIER_SECTION_ORDER,
  DEFAULT_CASHIER_SECTIONS_VISIBILITY,
  DEFAULT_SITE_CMS_CONFIG,
  DEFAULT_SITE_SECTION_BLOCKS,
  DEFAULT_WEBSITE_SECTION_ORDER,
  normalizeSiteCmsConfig,
  type CashierSectionKey,
  type GalleryImageItem,
  type SiteCmsConfig,
  type SiteSectionBlocks,
  type SiteSectionsVisibility,
  type WebsiteSectionKey,
} from '@limra/shared';
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  Eye,
  EyeOff,
  Globe,
  GripVertical,
  Image as ImageIcon,
  Layout,
  MapPin,
  Palette,
  Phone,
  Plus,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Type,
} from 'lucide-react';
import { apiGet, apiPatch } from '../../core/api-client.js';
import { AdminImageField, AdminMediaPickerModal } from './AdminMediaPickerModal.js';
import type { AdminWebsiteTabKey } from './types.js';

export interface AdminWebsiteStudioSectionProps {
  activeTab?: AdminWebsiteTabKey;
  onTabChange?: (tab: AdminWebsiteTabKey) => void;
  onOpenBlog?: () => void;
  onToast: (message: string, kind?: 'success' | 'error' | 'info') => void;
}

const WEBSITE_SECTION_META: Readonly<
  Record<WebsiteSectionKey, { label: string; hint: string }>
> = {
  hero: {
    label: 'Hero Banner Section',
    hint: 'Full-width culinary hero photograph, headline, tagline & primary CTAs',
  },
  trust_strip: {
    label: 'Trust & Hospitality Strip',
    hint: '4-pillar highlight cards (fresh dishes, Egra GPS, Table QR & GST verified)',
  },
  promo_banner: {
    label: 'Promotional Feature Banner',
    hint: 'Optional featured offer banner & visual highlight card',
  },
  chefs_picks: {
    label: "Chef's Picks & Popular Strip",
    hint: 'Horizontal featured bestsellers showcase row',
  },
  combos: {
    label: 'Family Combos Showcase',
    hint: 'Displays active combo meals & value packs from Menu Hub',
  },
  full_menu: {
    label: 'Full Categorized Menu Grid',
    hint: 'Search bar, Pure Veg filter, category pills & add-to-cart dish grid',
  },
  about_letter: {
    label: "About Us & Chef's Letter",
    hint: 'Restaurant heritage story, letter & kitchen photograph',
  },
  blog_posts: {
    label: 'Blog, News & Festival Letters',
    hint: 'Published posts & seasonal notes from Blog & Letters CMS',
  },
  gallery: {
    label: 'Restaurant Photo Gallery',
    hint: 'Dining hall ambience, signature dishes & kitchen showcase',
  },
  order_tracker: {
    label: 'Guest Order Tracking Box',
    hint: 'Live order lookup by order ID + 10-digit phone number',
  },
};

const FIXED_CHROME_TOGGLES: ReadonlyArray<{
  key: keyof SiteSectionsVisibility;
  label: string;
  hint: string;
}> = [
  {
    key: 'announcement',
    label: 'Top Announcement Strip',
    hint: 'Slim festival / promo offer bar pinned above the storefront navbar',
  },
  {
    key: 'dine_in_cta',
    label: 'Dine-In Table QR Buttons',
    hint: 'Header & Hero quick buttons linking to the /table contactless menu',
  },
  {
    key: 'whatsapp_fab',
    label: 'Floating WhatsApp Button',
    hint: '1-tap floating WhatsApp customer support button in bottom corner',
  },
];

const CASHIER_SECTION_META: Readonly<
  Record<CashierSectionKey, { label: string; hint: string; primary?: boolean }>
> = {
  pos: {
    label: 'POS Billing Counter',
    hint: 'Primary counter billing, cart, running-table lock, KOT & checkout',
    primary: true,
  },
  tables: {
    label: 'Tables Floor Plan (19)',
    hint: 'Live dining table occupancy, multi-round tracking & settle',
  },
  hold: {
    label: 'Held Bills Queue',
    hint: 'Unsettled counter & table bills waiting for Cash / UPI / Card settlement',
  },
  online: {
    label: 'Online Orders Queue',
    hint: 'Live website delivery, pickup & Table QR intake with looping alert tone',
  },
  item_report: {
    label: 'Item Report',
    hint: 'Dish-wise qty, revenue, 5% GST, CSV export & 80mm shift summary print',
  },
  sales: {
    label: 'Shift & Sales',
    hint: 'Shift revenue KPIs, payment splits & recent settled bills',
  },
  delivery: {
    label: 'Delivery Dispatch',
    hint: 'Rider assignment, doorstep COD tracking & cash handover',
  },
  stock: {
    label: 'Godown Stock',
    hint: 'Quick godown balances & daily kitchen stock movements',
  },
};

function reorderArray<T>(list: readonly T[], fromIdx: number, toIdx: number): T[] {
  if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0 || fromIdx >= list.length || toIdx >= list.length) {
    return [...list];
  }
  const next = [...list];
  const [moved] = next.splice(fromIdx, 1);
  if (moved !== undefined) {
    next.splice(toIdx, 0, moved);
  }
  return next;
}

interface SectionBlockGroup {
  id: string;
  title: string;
  description: string;
  fields: Array<{
    key: keyof SiteSectionBlocks;
    label: string;
    multiline?: boolean;
    spanFull?: boolean;
  }>;
}

const SECTION_BLOCK_GROUPS: ReadonlyArray<SectionBlockGroup> = [
  {
    id: 'hero_blocks',
    title: 'Hero Trust Badge & Craving Deal Card',
    description: 'Controls the right-side hero badge and featured craving deal callout on the storefront.',
    fields: [
      { key: 'hero_trust_badge', label: 'Hero Trust Badge Text' },
      { key: 'hero_craving_deal_badge', label: 'Craving Deal Pill Badge' },
      { key: 'hero_craving_deal_title', label: 'Craving Deal Title' },
      { key: 'hero_craving_deal_subtitle', label: 'Craving Deal Subtitle' },
    ],
  },
  {
    id: 'chefs_picks_blocks',
    title: "Chef's Picks Strip Copy",
    description: 'Heading copy above the featured bestsellers horizontal showcase.',
    fields: [
      { key: 'chefs_picks_kicker', label: 'Section Kicker Label' },
      { key: 'chefs_picks_title', label: 'Section Heading' },
      { key: 'chefs_picks_subtitle', label: 'Section Subtitle', spanFull: true },
    ],
  },
  {
    id: 'menu_blocks',
    title: 'Full Menu Section Copy',
    description: 'Headings and Veg-Only filter label for the primary categorized menu.',
    fields: [
      { key: 'menu_kicker', label: 'Menu Kicker Label' },
      { key: 'menu_title', label: 'Menu Heading' },
      { key: 'menu_subtitle', label: 'Menu Subtitle' },
      { key: 'veg_only_label', label: 'Pure Veg Filter Label' },
    ],
  },
  {
    id: 'trust_bento_blocks',
    title: 'Trust & Hospitality Bento Cards (4 Pillars)',
    description: '4 highlight cards shown below the Hero banner (fresh dishes, Egra GPS, Table QR, GST/Razorpay).',
    fields: [
      { key: 'trust_card_1_title', label: 'Trust Card 1 — Title' },
      { key: 'trust_card_1_desc', label: 'Trust Card 1 — Description' },
      { key: 'trust_card_2_title', label: 'Trust Card 2 — Title' },
      { key: 'trust_card_2_desc', label: 'Trust Card 2 — Description' },
      { key: 'trust_card_3_title', label: 'Trust Card 3 — Title' },
      { key: 'trust_card_3_desc', label: 'Trust Card 3 — Description' },
      { key: 'trust_card_4_title', label: 'Trust Card 4 — Title' },
      { key: 'trust_card_4_desc', label: 'Trust Card 4 — Description' },
    ],
  },
  {
    id: 'blog_gallery_blocks',
    title: 'Blog, Letters & Photo Gallery Headings',
    description: 'Section kickers and titles for published Chef Letters and the Ambience Gallery.',
    fields: [
      { key: 'blog_kicker', label: 'Blog / Letters Kicker' },
      { key: 'blog_title', label: 'Blog / Letters Heading' },
      { key: 'gallery_kicker', label: 'Gallery Kicker' },
      { key: 'gallery_title', label: 'Gallery Heading' },
    ],
  },
  {
    id: 'tracker_blocks',
    title: 'Live Guest Order Tracker Copy',
    description: 'Heading, helper copy, and primary button text on the guest order tracking card.',
    fields: [
      { key: 'tracker_kicker', label: 'Order Tracker Kicker' },
      { key: 'tracker_title', label: 'Order Tracker Title' },
      { key: 'tracker_subtitle', label: 'Order Tracker Subtitle' },
      { key: 'tracker_cta_label', label: 'Track Button Label' },
    ],
  },
];

export function AdminWebsiteStudioSection({
  activeTab,
  onTabChange,
  onOpenBlog,
  onToast,
}: AdminWebsiteStudioSectionProps): React.ReactElement {
  const [internalTab, setInternalTab] = useState<AdminWebsiteTabKey>(activeTab || 'branding');
  const tab = activeTab ?? internalTab;
  const setTab = useCallback(
    (next: AdminWebsiteTabKey) => {
      setInternalTab(next);
      onTabChange?.(next);
    },
    [onTabChange],
  );

  useEffect(() => {
    if (activeTab) setInternalTab(activeTab);
  }, [activeTab]);

  const [config, setConfig] = useState<SiteCmsConfig>({ ...DEFAULT_SITE_CMS_CONFIG });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [galleryPickerOpen, setGalleryPickerOpen] = useState(false);
  const [arrangerView, setArrangerView] = useState<'website' | 'cashier'>('website');
  const [dragWebIdx, setDragWebIdx] = useState<number | null>(null);
  const [overWebIdx, setOverWebIdx] = useState<number | null>(null);
  const [dragCashierIdx, setDragCashierIdx] = useState<number | null>(null);
  const [overCashierIdx, setOverCashierIdx] = useState<number | null>(null);

  const loadCms = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiGet<{ config?: Record<string, unknown> }>('/api/cms', {
        query: { includeDrafts: 'true' },
      });
      if (res?.config) {
        setConfig(normalizeSiteCmsConfig(res.config, DEFAULT_SITE_CMS_CONFIG));
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to load Website Studio config.', 'error');
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    void loadCms();
  }, [loadCms]);

  const handleSave = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setSaving(true);
    try {
      const res = await apiPatch<{ config?: SiteCmsConfig }>('/api/cms', { config });
      if (res?.config) {
        setConfig(normalizeSiteCmsConfig(res.config, DEFAULT_SITE_CMS_CONFIG));
      }
      onToast('Website Studio changes saved & published live!', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save Website Studio.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const updateSectionBlock = (key: keyof SiteSectionBlocks, value: string) => {
    setConfig((prev) => ({
      ...prev,
      section_blocks: {
        ...DEFAULT_SITE_SECTION_BLOCKS,
        ...(prev.section_blocks || {}),
        [key]: value,
      },
    }));
  };

  const resetSectionBlocksToDefaults = () => {
    setConfig((prev) => ({
      ...prev,
      section_blocks: { ...DEFAULT_SITE_SECTION_BLOCKS },
    }));
    onToast('Section blocks reset to defaults — click "Save & Publish Live" to apply.', 'info');
  };

  const addGalleryPhoto = (url: string) => {
    const item: GalleryImageItem = {
      id: `gal-${Date.now()}`,
      url,
      caption: 'LIMRA Restaurant Egra',
      category: 'ambience',
      visible: true,
    };
    setConfig((prev) => ({
      ...prev,
      gallery_images: [item, ...prev.gallery_images],
    }));
  };

  const updateGalleryItem = (id: string, patch: Partial<GalleryImageItem>) => {
    setConfig((prev) => ({
      ...prev,
      gallery_images: prev.gallery_images.map((g) => (g.id === id ? { ...g, ...patch } : g)),
    }));
  };

  const removeGalleryItem = (id: string) => {
    setConfig((prev) => ({
      ...prev,
      gallery_images: prev.gallery_images.filter((g) => g.id !== id),
    }));
  };

  const blocks = config.section_blocks || DEFAULT_SITE_SECTION_BLOCKS;
  const websiteOrder: WebsiteSectionKey[] =
    Array.isArray(config.website_section_order) && config.website_section_order.length > 0
      ? config.website_section_order
      : [...DEFAULT_WEBSITE_SECTION_ORDER];
  const cashierOrder: CashierSectionKey[] =
    Array.isArray(config.cashier_section_order) && config.cashier_section_order.length > 0
      ? config.cashier_section_order
      : [...DEFAULT_CASHIER_SECTION_ORDER];
  const cashierVisibility = {
    ...DEFAULT_CASHIER_SECTIONS_VISIBILITY,
    ...(config.cashier_sections_visibility || {}),
  };

  const moveWebsiteSection = (fromIdx: number, toIdx: number) => {
    setConfig((prev) => ({
      ...prev,
      website_section_order: reorderArray(
        prev.website_section_order?.length ? prev.website_section_order : DEFAULT_WEBSITE_SECTION_ORDER,
        fromIdx,
        toIdx,
      ),
    }));
  };

  const moveCashierSection = (fromIdx: number, toIdx: number) => {
    setConfig((prev) => ({
      ...prev,
      cashier_section_order: reorderArray(
        prev.cashier_section_order?.length ? prev.cashier_section_order : DEFAULT_CASHIER_SECTION_ORDER,
        fromIdx,
        toIdx,
      ),
    }));
  };

  const resetWebsiteOrder = () => {
    setConfig((prev) => ({
      ...prev,
      website_section_order: [...DEFAULT_WEBSITE_SECTION_ORDER],
    }));
    onToast('Website section order reset to default — click "Save & Publish" to apply.', 'info');
  };

  const resetCashierOrder = () => {
    setConfig((prev) => ({
      ...prev,
      cashier_section_order: [...DEFAULT_CASHIER_SECTION_ORDER],
    }));
    onToast('Cashier sidebar order reset to default — click "Save & Publish" to apply.', 'info');
  };

  return (
    <div className="space-y-4">
      {/* Studio Top Bar */}
      <div className="bg-white border border-slate-200/80 rounded-xl p-5 space-y-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">
            Website Studio — Brand, Hero, Section Blocks &amp; Visibility
          </h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Control every headline, trust card, banner, photo, visibility toggle, and footer detail live.
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {onOpenBlog && (
            <button
              type="button"
              onClick={onOpenBlog}
              className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              <BookOpen className="w-3.5 h-3.5 text-slate-400" />
              Blog &amp; Letters
            </button>
          )}
          <a
            href="/"
            target="_blank"
            rel="noreferrer"
            className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium inline-flex items-center gap-1.5 no-underline"
          >
            <Globe className="w-3.5 h-3.5 text-slate-400" />
            Live Site
          </a>
          <button
            type="button"
            disabled={saving || loading}
            onClick={() => void handleSave()}
            className="px-4 py-1.5 rounded-lg bg-[#0c831f] hover:bg-[#096818] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? 'Publishing…' : 'Save & Publish'}
          </button>
        </div>
      </div>

      {/* Sub-Tabs */}
      <div className="bg-white border border-slate-200/80 rounded-xl p-2 flex flex-wrap gap-1">
        {(
          [
            { key: 'branding', label: 'Brand & Theme', icon: Palette },
            { key: 'hero', label: 'Hero & Offers', icon: Sparkles },
            { key: 'blocks', label: 'Section Copy (27)', icon: Type },
            { key: 'sections', label: 'Sections & Layout', icon: SlidersHorizontal },
            { key: 'story', label: "About & Chef's Letter", icon: Layout },
            { key: 'gallery', label: `Gallery (${config.gallery_images.length})`, icon: ImageIcon },
            { key: 'footer', label: 'Footer & Contact', icon: Phone },
          ] as const
        ).map((item) => {
          const Icon = item.icon;
          const isActive = tab === item.key;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key)}
              className={`px-3 py-1.5 rounded-lg text-xs inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                isActive
                  ? 'bg-emerald-50/80 text-[#0c831f] font-semibold'
                  : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900 font-medium'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {item.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: BRANDING & THEME */}
      {tab === 'branding' && (
        <div className="bg-white border border-slate-200/80 rounded-xl p-5 space-y-5">
          {/* Live Header Preview */}
          <div className="rounded-2xl border border-slate-200 p-3 bg-slate-50">
            <p className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400 mb-2">
              Live Header Preview
            </p>
            <div className="bg-white rounded-xl border border-slate-200 px-4 py-2.5 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <img
                  src={config.logo_url || '/images/logo.png'}
                  alt={config.brand_name}
                  className="w-9 h-9 rounded-full object-cover border"
                  style={{ borderColor: config.primary_color }}
                />
                <div>
                  <div className="flex items-center gap-1.5">
                    <span className="font-extrabold text-sm text-slate-900">{config.brand_name}</span>
                    <span className="px-2 py-0.5 rounded-full bg-[#f0fdf4] border border-emerald-200 text-[#0c831f] text-[10px] font-bold">
                      {config.header_badge_text}
                    </span>
                  </div>
                  <p className="text-[11px] font-bold inline-flex items-center gap-1" style={{ color: config.accent_color }}>
                    <MapPin className="w-3 h-3" /> Egra Town · 0.5 km
                  </p>
                </div>
              </div>
              <span
                className="px-3.5 py-1.5 rounded-xl text-white text-xs font-extrabold"
                style={{ backgroundColor: config.primary_color }}
              >
                Cart · ₹0
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <AdminImageField
              label="Website Logo (Header & Table QR)"
              value={config.logo_url}
              folder="logo"
              placeholder="/images/logo.png"
              onChange={(url) => setConfig({ ...config, logo_url: url })}
              onToast={onToast}
            />
            <AdminImageField
              label="Browser Favicon Icon"
              value={config.favicon_url}
              folder="logo"
              placeholder="/favicon.png"
              onChange={(url) => setConfig({ ...config, favicon_url: url })}
              onToast={onToast}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <div>
              <label className="block font-bold text-slate-700 mb-1">Brand Display Name</label>
              <input
                type="text"
                value={config.brand_name}
                onChange={(e) => setConfig({ ...config, brand_name: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:border-[#0c831f]"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-1">Header Status Badge</label>
              <input
                type="text"
                value={config.header_badge_text}
                onChange={(e) => setConfig({ ...config, header_badge_text: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:border-[#0c831f]"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-1">Primary Brand Color</label>
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  value={config.primary_color}
                  onChange={(e) => setConfig({ ...config, primary_color: e.target.value })}
                  className="w-10 h-9 rounded-lg border border-slate-300 cursor-pointer"
                />
                <input
                  type="text"
                  value={config.primary_color}
                  onChange={(e) => setConfig({ ...config, primary_color: e.target.value })}
                  className="flex-1 px-2.5 py-2 rounded-xl border border-slate-300 font-mono"
                />
              </div>
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-1">Accent / Craving Color</label>
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  value={config.accent_color}
                  onChange={(e) => setConfig({ ...config, accent_color: e.target.value })}
                  className="w-10 h-9 rounded-lg border border-slate-300 cursor-pointer"
                />
                <input
                  type="text"
                  value={config.accent_color}
                  onChange={(e) => setConfig({ ...config, accent_color: e.target.value })}
                  className="flex-1 px-2.5 py-2 rounded-xl border border-slate-300 font-mono"
                />
              </div>
            </div>
            <div className="sm:col-span-2 lg:col-span-4">
              <label className="block font-bold text-slate-700 mb-1">Search Bar Placeholder Text</label>
              <input
                type="text"
                value={config.search_placeholder}
                onChange={(e) => setConfig({ ...config, search_placeholder: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:border-[#0c831f]"
              />
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: HERO & ANNOUNCEMENTS */}
      {tab === 'hero' && (
        <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-5 text-xs shadow-2xs">
          <div className="rounded-2xl bg-[#f0fdf4] border border-emerald-200 p-4 space-y-2.5">
            <label className="inline-flex items-center gap-2 font-extrabold text-slate-900 cursor-pointer">
              <input
                type="checkbox"
                checked={config.announcement_enabled}
                onChange={(e) => setConfig({ ...config, announcement_enabled: e.target.checked })}
                className="accent-[#0c831f]"
              />
              Enable Top Festival / Offer Announcement Bar
            </label>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
              <input
                type="text"
                value={config.announcement_text}
                onChange={(e) => setConfig({ ...config, announcement_text: e.target.value })}
                placeholder="Announcement message shown across top of website"
                className="md:col-span-2 px-3 py-2 rounded-xl border border-emerald-200 bg-white focus:outline-none focus:border-[#0c831f]"
              />
              <input
                type="text"
                value={config.announcement_link}
                onChange={(e) => setConfig({ ...config, announcement_link: e.target.value })}
                placeholder="Optional link (e.g. /table)"
                className="px-3 py-2 rounded-xl border border-emerald-200 bg-white font-mono focus:outline-none focus:border-[#0c831f]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <AdminImageField
              label="Main Hero Background Photo"
              value={config.hero_bg_url}
              folder="hero"
              placeholder="/images/hero_bg.png"
              onChange={(url) => setConfig({ ...config, hero_bg_url: url })}
              onToast={onToast}
            />
            <AdminImageField
              label="Promo Banner Image"
              value={config.promo_banner_url}
              folder="hero"
              placeholder="/images/food_biryani.png"
              onChange={(url) => setConfig({ ...config, promo_banner_url: url })}
              onToast={onToast}
            />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="block font-bold text-slate-700 mb-1">Hero Pill Badge Text</label>
              <input
                type="text"
                value={config.hero_badge}
                onChange={(e) => setConfig({ ...config, hero_badge: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:border-[#0c831f]"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-1">Hero Headline</label>
              <input
                type="text"
                value={config.hero_headline}
                onChange={(e) => setConfig({ ...config, hero_headline: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 font-bold focus:outline-none focus:border-[#0c831f]"
              />
            </div>
            <div className="md:col-span-2">
              <label className="block font-bold text-slate-700 mb-1">Hero Tagline / Subtitle</label>
              <textarea
                rows={2}
                value={config.hero_tagline}
                onChange={(e) => setConfig({ ...config, hero_tagline: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:border-[#0c831f]"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-1">Primary CTA Button Label</label>
              <input
                type="text"
                value={config.hero_primary_cta_label}
                onChange={(e) => setConfig({ ...config, hero_primary_cta_label: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:border-[#0c831f]"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-1">Secondary CTA Button Label</label>
              <input
                type="text"
                value={config.hero_secondary_cta_label}
                onChange={(e) => setConfig({ ...config, hero_secondary_cta_label: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:border-[#0c831f]"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-1">Promo Feature Title</label>
              <input
                type="text"
                value={config.promo_banner_title}
                onChange={(e) => setConfig({ ...config, promo_banner_title: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:border-[#0c831f]"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-1">Promo Feature Subtitle</label>
              <input
                type="text"
                value={config.promo_banner_subtitle}
                onChange={(e) => setConfig({ ...config, promo_banner_subtitle: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:border-[#0c831f]"
              />
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: SECTION BLOCKS COPY (ALL 27 CMS KEYS) */}
      {tab === 'blocks' && (
        <div className="space-y-4 text-xs">
          <div className="bg-white border border-slate-200 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3 shadow-2xs">
            <div>
              <h4 className="text-sm font-extrabold text-slate-900">
                Storefront Section Blocks Copy (27 Live Fields)
              </h4>
              <p className="text-slate-500">
                Edit every storefront heading, kicker, trust pillar, veg filter label, and order tracker CTA live.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={resetSectionBlocksToDefaults}
                className="px-3 py-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-bold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reset Defaults
              </button>
              <button
                type="button"
                onClick={() => setTab('sections')}
                className="px-3 py-1.5 rounded-xl border border-emerald-200 bg-[#f0fdf4] text-[#0c831f] font-bold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Eye className="w-3.5 h-3.5" />
                Section Order &amp; Visibility
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {SECTION_BLOCK_GROUPS.map((group) => (
              <div
                key={group.id}
                className="bg-white border border-slate-200/80 rounded-xl p-5 space-y-5 space-y-3"
              >
                <div className="border-b border-slate-100 pb-2.5">
                  <h5 className="text-xs font-extrabold uppercase tracking-wider text-slate-900">
                    {group.title}
                  </h5>
                  <p className="text-[11px] text-slate-500 mt-0.5">{group.description}</p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {group.fields.map((field) => (
                    <div key={field.key} className={field.spanFull ? 'sm:col-span-2' : ''}>
                      <label className="block font-bold text-slate-700 mb-1 flex items-center justify-between gap-2">
                        <span>{field.label}</span>
                        <span className="font-mono text-[10px] font-normal text-slate-400">
                          {field.key}
                        </span>
                      </label>
                      <input
                        type="text"
                        value={blocks[field.key] ?? DEFAULT_SITE_SECTION_BLOCKS[field.key]}
                        onChange={(e) => updateSectionBlock(field.key, e.target.value)}
                        placeholder={DEFAULT_SITE_SECTION_BLOCKS[field.key]}
                        className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-slate-900 focus:outline-none focus:border-[#0c831f]"
                      />
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 4: SECTION ORDER & VISIBILITY ARRANGER (WEBSITE + CASHIER) */}
      {tab === 'sections' && (
        <div className="space-y-5 text-xs">
          {/* Arranger Surface Switcher */}
          <div className="bg-white border border-slate-200/80 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50/70 p-0.5">
              <button
                type="button"
                onClick={() => setArrangerView('website')}
                className={`px-3.5 py-1.5 rounded-md text-xs cursor-pointer transition-colors ${
                  arrangerView === 'website'
                    ? 'bg-white text-[#0c831f] font-semibold'
                    : 'text-slate-600 hover:text-slate-900 font-medium'
                }`}
              >
                Website Sections ({websiteOrder.length})
              </button>
              <button
                type="button"
                onClick={() => setArrangerView('cashier')}
                className={`px-3.5 py-1.5 rounded-md text-xs cursor-pointer transition-colors ${
                  arrangerView === 'cashier'
                    ? 'bg-white text-[#0c831f] font-semibold'
                    : 'text-slate-600 hover:text-slate-900 font-medium'
                }`}
              >
                Cashier Panel Sections ({cashierOrder.length})
              </button>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={arrangerView === 'website' ? resetWebsiteOrder : resetCashierOrder}
                className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reset Default Order
              </button>
              <button
                type="button"
                onClick={() => setTab('blocks')}
                className="px-3 py-1.5 rounded-lg border border-emerald-200 bg-emerald-50/70 text-[#0c831f] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Type className="w-3.5 h-3.5" />
                Edit Copy (27)
              </button>
            </div>
          </div>

          {arrangerView === 'website' ? (
            <>
              {/* Reorderable 10 Website Sections */}
              <div className="bg-white border border-slate-200/80 rounded-xl overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-200/70 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="text-sm font-semibold text-slate-900">
                      Customer Storefront Section Order &amp; Visibility
                    </h4>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Drag rows or use Move Up / Down to arrange the live homepage sequence, then click Save &amp; Publish.
                    </p>
                  </div>
                  <span className="text-[11px] font-medium text-slate-400">
                    {websiteOrder.filter((k) => Boolean(config.sections_visibility[k])).length} of{' '}
                    {websiteOrder.length} visible
                  </span>
                </div>

                <div className="divide-y divide-slate-100">
                  {websiteOrder.map((secKey, idx) => {
                    const meta = WEBSITE_SECTION_META[secKey];
                    const isVisible = Boolean(config.sections_visibility[secKey]);
                    const isDragTarget = overWebIdx === idx && dragWebIdx !== null && dragWebIdx !== idx;
                    return (
                      <div
                        key={secKey}
                        draggable
                        onDragStart={(e) => {
                          setDragWebIdx(idx);
                          e.dataTransfer.effectAllowed = 'move';
                          e.dataTransfer.setData('text/plain', String(idx));
                        }}
                        onDragOver={(e) => {
                          e.preventDefault();
                          e.dataTransfer.dropEffect = 'move';
                          if (overWebIdx !== idx) setOverWebIdx(idx);
                        }}
                        onDragLeave={() => {
                          if (overWebIdx === idx) setOverWebIdx(null);
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          const from = dragWebIdx;
                          setDragWebIdx(null);
                          setOverWebIdx(null);
                          if (from !== null && from !== idx) {
                            moveWebsiteSection(from, idx);
                          }
                        }}
                        onDragEnd={() => {
                          setDragWebIdx(null);
                          setOverWebIdx(null);
                        }}
                        className={`px-5 py-3.5 flex items-center justify-between gap-3 transition-colors ${
                          isDragTarget
                            ? 'bg-emerald-50/70 ring-1 ring-inset ring-[#0c831f]'
                            : dragWebIdx === idx
                              ? 'bg-slate-50 opacity-60'
                              : 'bg-white hover:bg-slate-50/60'
                        }`}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <span
                            className="text-slate-300 hover:text-slate-500 cursor-grab active:cursor-grabbing shrink-0"
                            title="Drag to reorder"
                          >
                            <GripVertical className="w-4 h-4" />
                          </span>
                          <span className="w-7 text-center font-mono text-[11px] font-semibold text-slate-400 shrink-0 tabular-nums">
                            #{idx + 1}
                          </span>
                          <div className="min-w-0">
                            <div
                              className={`font-semibold truncate ${
                                isVisible ? 'text-slate-900' : 'text-slate-400 line-through'
                              }`}
                            >
                              {meta.label}
                            </div>
                            <div className="text-[11px] text-slate-400 truncate mt-0.5">
                              {meta.hint}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={idx === 0}
                              onClick={() => moveWebsiteSection(idx, idx - 1)}
                              aria-label={`Move ${meta.label} up`}
                              title="Move up"
                              className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 disabled:opacity-30 cursor-pointer"
                            >
                              <ArrowUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={idx === websiteOrder.length - 1}
                              onClick={() => moveWebsiteSection(idx, idx + 1)}
                              aria-label={`Move ${meta.label} down`}
                              title="Move down"
                              className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 disabled:opacity-30 cursor-pointer"
                            >
                              <ArrowDown className="w-3.5 h-3.5" />
                            </button>
                          </div>

                          <button
                            type="button"
                            role="switch"
                            aria-checked={isVisible}
                            aria-label={`Toggle ${meta.label}`}
                            onClick={() =>
                              setConfig((prev) => ({
                                ...prev,
                                sections_visibility: {
                                  ...prev.sections_visibility,
                                  [secKey]: !isVisible,
                                },
                              }))
                            }
                            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                              isVisible ? 'bg-[#0c831f]' : 'bg-slate-200'
                            }`}
                          >
                            <span
                              className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                                isVisible ? 'translate-x-4.5' : 'translate-x-1'
                              }`}
                            />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* 3 Fixed Storefront Chrome Controls */}
              <div className="bg-white border border-slate-200/80 rounded-xl p-5 space-y-3">
                <div>
                  <h4 className="text-sm font-semibold text-slate-900">
                    Fixed Storefront Controls
                  </h4>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Pinned bars and floating action buttons outside the vertical section flow.
                  </p>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  {FIXED_CHROME_TOGGLES.map((item) => {
                    const checked = Boolean(config.sections_visibility[item.key]);
                    return (
                      <div
                        key={item.key}
                        className="p-3.5 rounded-xl border border-slate-200/80 bg-slate-50/50 flex items-start justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-900">{item.label}</div>
                          <div className="text-[11px] text-slate-400 mt-0.5 leading-snug">
                            {item.hint}
                          </div>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={checked}
                          aria-label={`Toggle ${item.label}`}
                          onClick={() =>
                            setConfig((prev) => ({
                              ...prev,
                              sections_visibility: {
                                ...prev.sections_visibility,
                                [item.key]: !checked,
                              },
                            }))
                          }
                          className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer mt-0.5 ${
                            checked ? 'bg-[#0c831f]' : 'bg-slate-200'
                          }`}
                        >
                          <span
                            className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                              checked ? 'translate-x-4.5' : 'translate-x-1'
                            }`}
                          />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          ) : (
            /* Reorderable 8 Cashier Panel Sidebar Sections */
            <div className="bg-white border border-slate-200/80 rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200/70 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-sm font-semibold text-slate-900">
                    Cashier Left Sidebar Order &amp; Visibility
                  </h4>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Reorder or show/hide tabs inside the Cashier Portal. POS Billing Counter is the primary screen — if hidden or moved, Cashier opens the first visible tab automatically.
                  </p>
                </div>
                <span className="text-[11px] font-medium text-slate-400">
                  {cashierOrder.filter((k) => cashierVisibility[k] !== false).length} of{' '}
                  {cashierOrder.length} visible
                </span>
              </div>

              <div className="divide-y divide-slate-100">
                {cashierOrder.map((secKey, idx) => {
                  const meta = CASHIER_SECTION_META[secKey];
                  const isVisible = cashierVisibility[secKey] !== false;
                  const isDragTarget =
                    overCashierIdx === idx && dragCashierIdx !== null && dragCashierIdx !== idx;
                  return (
                    <div
                      key={secKey}
                      draggable
                      onDragStart={(e) => {
                        setDragCashierIdx(idx);
                        e.dataTransfer.effectAllowed = 'move';
                        e.dataTransfer.setData('text/plain', String(idx));
                      }}
                      onDragOver={(e) => {
                        e.preventDefault();
                        e.dataTransfer.dropEffect = 'move';
                        if (overCashierIdx !== idx) setOverCashierIdx(idx);
                      }}
                      onDragLeave={() => {
                        if (overCashierIdx === idx) setOverCashierIdx(null);
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        const from = dragCashierIdx;
                        setDragCashierIdx(null);
                        setOverCashierIdx(null);
                        if (from !== null && from !== idx) {
                          moveCashierSection(from, idx);
                        }
                      }}
                      onDragEnd={() => {
                        setDragCashierIdx(null);
                        setOverCashierIdx(null);
                      }}
                      className={`px-5 py-3.5 flex items-center justify-between gap-3 transition-colors ${
                        isDragTarget
                          ? 'bg-emerald-50/70 ring-1 ring-inset ring-[#0c831f]'
                          : dragCashierIdx === idx
                            ? 'bg-slate-50 opacity-60'
                            : 'bg-white hover:bg-slate-50/60'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span
                          className="text-slate-300 hover:text-slate-500 cursor-grab active:cursor-grabbing shrink-0"
                          title="Drag to reorder"
                        >
                          <GripVertical className="w-4 h-4" />
                        </span>
                        <span className="w-7 text-center font-mono text-[11px] font-semibold text-slate-400 shrink-0 tabular-nums">
                          #{idx + 1}
                        </span>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span
                              className={`font-semibold truncate ${
                                isVisible ? 'text-slate-900' : 'text-slate-400 line-through'
                              }`}
                            >
                              {meta.label}
                            </span>
                            {meta.primary && (
                              <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-[#0c831f] text-[10px] font-semibold">
                                Primary
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-400 truncate mt-0.5">
                            {meta.hint}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => moveCashierSection(idx, idx - 1)}
                            aria-label={`Move ${meta.label} up`}
                            title="Move up"
                            className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 disabled:opacity-30 cursor-pointer"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === cashierOrder.length - 1}
                            onClick={() => moveCashierSection(idx, idx + 1)}
                            aria-label={`Move ${meta.label} down`}
                            title="Move down"
                            className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 disabled:opacity-30 cursor-pointer"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        <button
                          type="button"
                          role="switch"
                          aria-checked={isVisible}
                          aria-label={`Toggle ${meta.label}`}
                          onClick={() =>
                            setConfig((prev) => ({
                              ...prev,
                              cashier_sections_visibility: {
                                ...DEFAULT_CASHIER_SECTIONS_VISIBILITY,
                                ...(prev.cashier_sections_visibility || {}),
                                [secKey]: !isVisible,
                              },
                            }))
                          }
                          className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                            isVisible ? 'bg-[#0c831f]' : 'bg-slate-200'
                          }`}
                        >
                          <span
                            className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                              isVisible ? 'translate-x-4.5' : 'translate-x-1'
                            }`}
                          />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 5: ABOUT & CHEF'S LETTER */}
      {tab === 'story' && (
        <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4 text-xs shadow-2xs">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <AdminImageField
              label="About / Kitchen Story Photo"
              value={config.about_photo_url}
              folder="gallery"
              placeholder="/images/about.jpg"
              onChange={(url) => setConfig({ ...config, about_photo_url: url })}
              onToast={onToast}
            />
            <AdminImageField
              label="Restaurant Exterior Photo"
              value={config.exterior_photo_url}
              folder="gallery"
              placeholder="/images/restaurant_exterior.png"
              onChange={(url) => setConfig({ ...config, exterior_photo_url: url })}
              onToast={onToast}
            />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="block font-bold text-slate-700 mb-1">Story / Letter Heading</label>
              <input
                type="text"
                value={config.about_title}
                onChange={(e) => setConfig({ ...config, about_title: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 font-bold focus:outline-none focus:border-[#0c831f]"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-1">Subtitle / Kicker</label>
              <input
                type="text"
                value={config.about_subtitle}
                onChange={(e) => setConfig({ ...config, about_subtitle: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:border-[#0c831f]"
              />
            </div>
          </div>
          <div>
            <label className="block font-bold text-slate-700 mb-1">
              Full Chef&apos;s Letter / Restaurant Story (supports multiple paragraphs)
            </label>
            <textarea
              rows={7}
              value={config.about_body_letter}
              onChange={(e) => setConfig({ ...config, about_body_letter: e.target.value })}
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 leading-relaxed focus:outline-none focus:border-[#0c831f]"
            />
          </div>
        </div>
      )}

      {/* TAB 6: PHOTO GALLERY */}
      {tab === 'gallery' && (
        <div className="bg-white border border-slate-200/80 rounded-xl p-5 space-y-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-700">
                Website Photo Gallery ({config.gallery_images.length})
              </h4>
              <p className="text-xs text-slate-500">
                Upload dining hall, kitchen, dish or event photos. Click &ldquo;Save &amp; Publish Live&rdquo; after changes.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setGalleryPickerOpen(true)}
              className="px-3.5 py-2 rounded-xl bg-[#0c831f] hover:bg-[#096818] text-white text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Gallery Photo
            </button>
          </div>

          {config.gallery_images.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 p-8 text-center text-xs text-slate-500">
              No gallery photos yet. Click &ldquo;Add Gallery Photo&rdquo; to upload or select from Media Library.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {config.gallery_images.map((g) => (
                <div
                  key={g.id}
                  className={`rounded-2xl border p-3 space-y-2 ${
                    g.visible ? 'border-slate-200 bg-white' : 'border-slate-200 bg-slate-50 opacity-60'
                  }`}
                >
                  <div className="aspect-[16/10] rounded-xl bg-slate-100 overflow-hidden">
                    <img src={g.url} alt={g.caption} className="w-full h-full object-cover" />
                  </div>
                  <input
                    type="text"
                    value={g.caption}
                    onChange={(e) => updateGalleryItem(g.id, { caption: e.target.value })}
                    placeholder="Photo caption"
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs focus:outline-none focus:border-[#0c831f]"
                  />
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <select
                      value={g.category}
                      onChange={(e) => updateGalleryItem(g.id, { category: e.target.value })}
                      className="px-2 py-1 rounded-lg border border-slate-300 bg-white text-[11px] font-bold"
                    >
                      <option value="ambience">Ambience</option>
                      <option value="dishes">Signature Dishes</option>
                      <option value="kitchen">Kitchen</option>
                      <option value="events">Events</option>
                    </select>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => updateGalleryItem(g.id, { visible: !g.visible })}
                        className="p-1.5 rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50 cursor-pointer"
                        title={g.visible ? 'Hide photo' : 'Show photo'}
                      >
                        {g.visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                      </button>
                      <button
                        type="button"
                        onClick={() => removeGalleryItem(g.id)}
                        className="p-1.5 rounded-lg border border-red-200 text-red-600 hover:bg-red-50 cursor-pointer"
                        title="Remove photo"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          <AdminMediaPickerModal
            open={galleryPickerOpen}
            folder="gallery"
            onClose={() => setGalleryPickerOpen(false)}
            onSelect={addGalleryPhoto}
            onToast={onToast}
          />
        </div>
      )}

      {/* TAB 7: CONTACT, SOCIALS, FOOTER & LEGAL */}
      {tab === 'footer' && (
        <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4 text-xs shadow-2xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            <div>
              <label className="block font-bold text-slate-700 mb-1">Public Phone</label>
              <input
                type="text"
                value={config.phone}
                onChange={(e) => setConfig({ ...config, phone: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:border-[#0c831f]"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-1">WhatsApp Number (digits w/ 91)</label>
              <input
                type="text"
                value={config.whatsapp_number}
                onChange={(e) =>
                  setConfig({ ...config, whatsapp_number: e.target.value.replace(/\D/g, '') })
                }
                placeholder="917501299357"
                className="w-full px-3 py-2 rounded-xl border border-slate-300 font-mono focus:outline-none focus:border-[#0c831f]"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-1">Support Email</label>
              <input
                type="email"
                value={config.email}
                onChange={(e) => setConfig({ ...config, email: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:border-[#0c831f]"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block font-bold text-slate-700 mb-1">Full Address</label>
              <input
                type="text"
                value={config.address}
                onChange={(e) => setConfig({ ...config, address: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:border-[#0c831f]"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-1">Opening Hours Text</label>
              <input
                type="text"
                value={config.opening_hours_text}
                onChange={(e) => setConfig({ ...config, opening_hours_text: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:border-[#0c831f]"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-1">Google Maps Link</label>
              <input
                type="text"
                value={config.google_maps_url}
                onChange={(e) => setConfig({ ...config, google_maps_url: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 font-mono focus:outline-none focus:border-[#0c831f]"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-1">Google Review Link</label>
              <input
                type="text"
                value={config.google_review_url}
                onChange={(e) => setConfig({ ...config, google_review_url: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 font-mono focus:outline-none focus:border-[#0c831f]"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-1">Instagram URL</label>
              <input
                type="text"
                value={config.instagram_url}
                onChange={(e) => setConfig({ ...config, instagram_url: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 font-mono focus:outline-none focus:border-[#0c831f]"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-1">Facebook URL</label>
              <input
                type="text"
                value={config.facebook_url}
                onChange={(e) => setConfig({ ...config, facebook_url: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 font-mono focus:outline-none focus:border-[#0c831f]"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block font-bold text-slate-700 mb-1">Footer Tagline</label>
              <input
                type="text"
                value={config.footer_tagline}
                onChange={(e) => setConfig({ ...config, footer_tagline: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:border-[#0c831f]"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-1">SEO Browser Title</label>
              <input
                type="text"
                value={config.seo_title}
                onChange={(e) => setConfig({ ...config, seo_title: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:border-[#0c831f]"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block font-bold text-slate-700 mb-1">SEO Description</label>
              <input
                type="text"
                value={config.seo_description}
                onChange={(e) => setConfig({ ...config, seo_description: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:border-[#0c831f]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-slate-200">
            <div>
              <label className="block font-bold text-slate-700 mb-1">
                Custom Privacy Policy Text (blank = built-in default)
              </label>
              <textarea
                rows={5}
                value={config.privacy_policy_md}
                onChange={(e) => setConfig({ ...config, privacy_policy_md: e.target.value })}
                placeholder="Write custom privacy policy paragraphs..."
                className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:border-[#0c831f]"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-1">
                Custom Terms &amp; Refund Policy Text
              </label>
              <textarea
                rows={5}
                value={config.terms_md}
                onChange={(e) => setConfig({ ...config, terms_md: e.target.value })}
                placeholder="Write custom terms, cancellation & refund notes..."
                className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:border-[#0c831f]"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
