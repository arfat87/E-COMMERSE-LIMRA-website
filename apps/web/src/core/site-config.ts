/**
 * apps/web/src/core/site-config.ts
 *
 * Shared live CMS loader & React hook (`useSiteConfig`) used by Storefront,
 * Table QR, Admin, and Staff Portals without any cross-module imports.
 * Backed by `/api/cms` + IndexedDB offline cache + Supabase Broadcast auto-refresh.
 */

import { useCallback, useEffect, useState } from 'react';
import {
  DEFAULT_SITE_CMS_CONFIG,
  normalizeSiteCmsConfig,
  type BlogPostRecord,
  type MenuCategoryRecord,
  type SiteCmsConfig,
} from '@limra/shared';
import { apiGet } from './api-client.js';
import { getReferenceCache, setReferenceCache } from './offline-db.js';
import { supabase } from './supabase.js';

export interface SiteCmsBundle {
  config: SiteCmsConfig;
  posts: BlogPostRecord[];
  categories: MenuCategoryRecord[];
  loaded: boolean;
}

const CMS_CACHE_KEY = 'limra_site_cms_bundle_v1';

interface CmsApiResponse {
  config?: Record<string, unknown>;
  posts?: BlogPostRecord[];
  categories?: MenuCategoryRecord[];
}

export function applySiteThemeVariables(config: SiteCmsConfig): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (config.primary_color) {
    root.style.setProperty('--limra-primary', config.primary_color);
  }
  if (config.accent_color) {
    root.style.setProperty('--limra-accent', config.accent_color);
  }
  if (config.seo_title && window.location.pathname === '/') {
    document.title = config.seo_title;
  }
  if (config.favicon_url) {
    const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (link) link.href = config.favicon_url;
  }
}

function sanitizeHeroUrl(config: SiteCmsConfig): SiteCmsConfig {
  const rawHero = String(config.hero_bg_url || '').trim();
  if (!rawHero || /canva/i.test(rawHero) || /missing-item-placeholder/i.test(rawHero)) {
    return { ...config, hero_bg_url: DEFAULT_SITE_CMS_CONFIG.hero_bg_url };
  }
  return config;
}

export async function fetchSiteCmsBundle(includeDrafts = false): Promise<SiteCmsBundle> {
  const res = await apiGet<CmsApiResponse>('/api/cms', {
    auth: includeDrafts,
    query: includeDrafts ? { includeDrafts: 'true' } : undefined,
  });

  const config = sanitizeHeroUrl(normalizeSiteCmsConfig(res?.config || {}, DEFAULT_SITE_CMS_CONFIG));
  const posts = Array.isArray(res?.posts) ? res.posts : [];
  const categories = Array.isArray(res?.categories) ? res.categories : [];
  const bundle: SiteCmsBundle = { config, posts, categories, loaded: true };

  if (!includeDrafts) {
    void setReferenceCache(CMS_CACHE_KEY, bundle).catch(() => {});
  }
  return bundle;
}

export function useSiteConfig(options: { includeDrafts?: boolean } = {}): SiteCmsBundle & {
  refresh: () => Promise<void>;
} {
  const includeDrafts = Boolean(options.includeDrafts);
  const [bundle, setBundle] = useState<SiteCmsBundle>({
    config: DEFAULT_SITE_CMS_CONFIG,
    posts: [],
    categories: [],
    loaded: false,
  });

  const refresh = useCallback(async () => {
    try {
      const next = await fetchSiteCmsBundle(includeDrafts);
      setBundle(next);
      applySiteThemeVariables(next.config);
    } catch {
      // Fall back to cached or default config silently
    }
  }, [includeDrafts]);

  useEffect(() => {
    let mounted = true;
    if (!includeDrafts) {
      getReferenceCache<SiteCmsBundle>(CMS_CACHE_KEY)
        .then((cached) => {
          if (mounted && cached?.config) {
            const norm = sanitizeHeroUrl(normalizeSiteCmsConfig(cached.config, DEFAULT_SITE_CMS_CONFIG));
            setBundle({
              config: norm,
              posts: Array.isArray(cached.posts) ? cached.posts : [],
              categories: Array.isArray(cached.categories) ? cached.categories : [],
              loaded: true,
            });
            applySiteThemeVariables(norm);
          }
        })
        .catch(() => {});
    }

    void refresh();

    // Live refresh when Admin broadcasts CMS update
    let channel: ReturnType<typeof supabase.channel> | null = null;
    try {
      channel = supabase
        .channel('limra:cms')
        .on('broadcast', { event: 'cms_updated' }, () => {
          void refresh();
        })
        .subscribe();
    } catch {
      // Non-fatal
    }

    return () => {
      mounted = false;
      if (channel) {
        try {
          void supabase.removeChannel(channel);
        } catch {
          // Ignore
        }
      }
    };
  }, [includeDrafts, refresh]);

  return { ...bundle, refresh };
}
