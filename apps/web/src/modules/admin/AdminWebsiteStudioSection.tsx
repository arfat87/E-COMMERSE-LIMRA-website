import React, { useCallback, useEffect, useState } from 'react';
import {
  DEFAULT_SITE_CMS_CONFIG,
  DEFAULT_SITE_SECTION_BLOCKS,
  normalizeSiteCmsConfig,
  type GalleryImageItem,
  type SiteCmsConfig,
  type SiteSectionBlocks,
  type SiteSectionsVisibility,
} from '@limra/shared';
import {
  BookOpen,
  Eye,
  EyeOff,
  Globe,
  Image as ImageIcon,
  Layout,
  MapPin,
  Palette,
  Phone,
  Plus,
  RotateCcw,
  Save,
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

const SECTION_LABELS: Array<{
  key: keyof SiteSectionsVisibility;
  label: string;
  hint: string;
}> = [
  { key: 'announcement', label: 'Top Announcement / Offer Strip', hint: 'Slim accent banner above sticky navbar' },
  { key: 'distance_banner', label: 'Egra Distance Tier Banner', hint: 'Shows live ₹10/km & 5km/10km min subtotal rules' },
  { key: 'hero', label: 'Hero Banner Section', hint: 'Main welcome photo, headline, tagline & CTAs' },
  { key: 'promo_banner', label: 'Promotional Feature Banner', hint: 'Optional highlight card below Hero' },
  { key: 'chefs_picks', label: "Chef's Picks & Popular Strip", hint: 'Horizontal featured bestsellers row' },
  { key: 'combos', label: 'Family Combos Showcase', hint: 'Displays active combo packs from Menu Hub' },
  { key: 'full_menu', label: 'Full Categorized Menu Grid', hint: 'Search, veg filter, categories & add-to-cart grid' },
  { key: 'about_letter', label: "About Us & Chef's Letter", hint: 'Restaurant story letter & exterior/kitchen photo' },
  { key: 'blog_posts', label: 'Blog, News & Festival Letters', hint: 'Published posts from Blog & Letters CMS' },
  { key: 'gallery', label: 'Restaurant Photo Gallery', hint: 'Ambience, dishes & kitchen showcase strip' },
  { key: 'order_tracker', label: 'Guest Order Tracking Box', hint: 'Lookup order by UUID + 10-digit phone' },
  { key: 'dine_in_cta', label: 'Dine-In Table QR Buttons', hint: 'Header & Hero shortcuts to /table menu' },
  { key: 'whatsapp_fab', label: 'Floating WhatsApp Support Button', hint: '1-tap WhatsApp chat button in bottom corner' },
];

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
            { key: 'blocks', label: 'Section Blocks Copy (27)', icon: Type },
            { key: 'sections', label: 'Visibility (13)', icon: Eye },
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
                Visibility Toggles (13)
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

      {/* TAB 4: PAGE SECTIONS VISIBILITY */}
      {tab === 'sections' && (
        <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3 shadow-2xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-800">
                Show / Hide Website Sections Live (13 Toggles)
              </h4>
              <p className="text-xs text-slate-500">
                Toggle any customer-facing storefront block on or off instantly.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setTab('blocks')}
              className="px-3 py-1.5 rounded-xl border border-emerald-200 bg-[#f0fdf4] text-[#0c831f] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Type className="w-3.5 h-3.5" />
              Edit Section Copy (27)
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
            {SECTION_LABELS.map((item) => {
              const checked = Boolean(config.sections_visibility[item.key]);
              return (
                <label
                  key={item.key}
                  className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition-colors ${
                    checked ? 'bg-[#f0fdf4] border-emerald-200' : 'bg-slate-50 border-slate-200'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) =>
                      setConfig({
                        ...config,
                        sections_visibility: {
                          ...config.sections_visibility,
                          [item.key]: e.target.checked,
                        },
                      })
                    }
                    className="mt-0.5 accent-[#0c831f]"
                  />
                  <div>
                    <div className="font-bold text-slate-900">{item.label}</div>
                    <div className="text-[11px] text-slate-500">{item.hint}</div>
                  </div>
                </label>
              );
            })}
          </div>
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
