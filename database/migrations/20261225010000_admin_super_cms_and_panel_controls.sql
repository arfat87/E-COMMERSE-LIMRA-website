-- ============================================================================
-- Migration: 20261225010000_admin_super_cms_and_panel_controls.sql
-- Purpose:   LIMRA Super Admin Command Center — Full Website CMS (Branding,
--            Logo, Hero, Announcement, About/Chef Letter, Gallery, Footer,
--            Legal, Store/Payment Switches), Blog/Letters Posts, Dynamic Menu
--            Categories, Media Library, and Multi-Panel Master Switches.
-- Safety:    100% idempotent (IF NOT EXISTS / OR REPLACE). Preserves all 47
--            prior migrations and atomic RPCs.
-- ============================================================================

-- 1. Single-Row Master Site CMS & Panel Control Config
CREATE TABLE IF NOT EXISTS public.site_cms_config (
  id TEXT PRIMARY KEY DEFAULT 'default',
  config JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.site_cms_config (id, config)
VALUES ('default', '{}'::jsonb)
ON CONFLICT (id) DO NOTHING;

-- 2. Blog Posts, Chef's Letters, Stories & Festival Offers
CREATE TABLE IF NOT EXISTS public.blog_posts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  subtitle TEXT NOT NULL DEFAULT '',
  excerpt TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  cover_image_url TEXT NOT NULL DEFAULT '/images/placeholder_food.jpg',
  author_name TEXT NOT NULL DEFAULT 'LIMRA Kitchen',
  category TEXT NOT NULL DEFAULT 'story'
    CHECK (category IN ('story', 'blog', 'offer', 'letter', 'news')),
  is_pinned BOOLEAN NOT NULL DEFAULT false,
  published BOOLEAN NOT NULL DEFAULT true,
  published_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_blog_posts_published_pinned
  ON public.blog_posts (published, is_pinned DESC, published_at DESC);

-- 3. Dynamic Menu Categories (Label, Emoji, Order, Visibility, Banner)
CREATE TABLE IF NOT EXISTS public.menu_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  emoji TEXT NOT NULL DEFAULT '🍛',
  sort_order INTEGER NOT NULL DEFAULT 100,
  visible BOOLEAN NOT NULL DEFAULT true,
  banner_image_url TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_menu_categories_sort
  ON public.menu_categories (visible, sort_order ASC);

-- 4. Central Media Library (Uploaded Logo, Banners, Dishes, Blog, Gallery)
CREATE TABLE IF NOT EXISTS public.media_library (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  url TEXT NOT NULL,
  filename TEXT NOT NULL,
  folder TEXT NOT NULL DEFAULT 'general'
    CHECK (folder IN ('logo', 'hero', 'menu', 'blog', 'gallery', 'general')),
  size_kb NUMERIC(10, 1) NOT NULL DEFAULT 0,
  uploaded_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_media_library_folder_created
  ON public.media_library (folder, created_at DESC);

-- 5. Enable Row-Level Security (RLS)
ALTER TABLE public.site_cms_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.blog_posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.menu_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.media_library ENABLE ROW LEVEL SECURITY;

-- Public read policies (Storefront & Table QR read live published content)
DROP POLICY IF EXISTS "Public read site_cms_config" ON public.site_cms_config;
CREATE POLICY "Public read site_cms_config"
  ON public.site_cms_config FOR SELECT
  USING (true);

DROP POLICY IF EXISTS "Public read published blog_posts" ON public.blog_posts;
CREATE POLICY "Public read published blog_posts"
  ON public.blog_posts FOR SELECT
  USING (published = true OR EXISTS (
    SELECT 1 FROM public.admin_users au
    WHERE au.user_id = (SELECT auth.uid()) AND COALESCE(au.is_active, true) = true
  ));

DROP POLICY IF EXISTS "Public read menu_categories" ON public.menu_categories;
CREATE POLICY "Public read menu_categories"
  ON public.menu_categories FOR SELECT
  USING (true);

DROP POLICY IF EXISTS "Staff read media_library" ON public.media_library;
CREATE POLICY "Staff read media_library"
  ON public.media_library FOR SELECT
  USING (EXISTS (
    SELECT 1 FROM public.admin_users au
    WHERE au.user_id = (SELECT auth.uid()) AND COALESCE(au.is_active, true) = true
  ));

-- Admin write policies (Owner / Admin / Manager)
DROP POLICY IF EXISTS "Admin manage site_cms_config" ON public.site_cms_config;
CREATE POLICY "Admin manage site_cms_config"
  ON public.site_cms_config FOR ALL
  USING (EXISTS (
    SELECT 1 FROM public.admin_users au
    WHERE au.user_id = (SELECT auth.uid())
      AND COALESCE(au.is_active, true) = true
      AND LOWER(COALESCE(au.role, 'admin')) IN ('owner', 'admin', 'manager')
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.admin_users au
    WHERE au.user_id = (SELECT auth.uid())
      AND COALESCE(au.is_active, true) = true
      AND LOWER(COALESCE(au.role, 'admin')) IN ('owner', 'admin', 'manager')
  ));

DROP POLICY IF EXISTS "Admin manage blog_posts" ON public.blog_posts;
CREATE POLICY "Admin manage blog_posts"
  ON public.blog_posts FOR ALL
  USING (EXISTS (
    SELECT 1 FROM public.admin_users au
    WHERE au.user_id = (SELECT auth.uid())
      AND COALESCE(au.is_active, true) = true
      AND LOWER(COALESCE(au.role, 'admin')) IN ('owner', 'admin', 'manager')
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.admin_users au
    WHERE au.user_id = (SELECT auth.uid())
      AND COALESCE(au.is_active, true) = true
      AND LOWER(COALESCE(au.role, 'admin')) IN ('owner', 'admin', 'manager')
  ));

DROP POLICY IF EXISTS "Admin manage menu_categories" ON public.menu_categories;
CREATE POLICY "Admin manage menu_categories"
  ON public.menu_categories FOR ALL
  USING (EXISTS (
    SELECT 1 FROM public.admin_users au
    WHERE au.user_id = (SELECT auth.uid())
      AND COALESCE(au.is_active, true) = true
      AND LOWER(COALESCE(au.role, 'admin')) IN ('owner', 'admin', 'manager')
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.admin_users au
    WHERE au.user_id = (SELECT auth.uid())
      AND COALESCE(au.is_active, true) = true
      AND LOWER(COALESCE(au.role, 'admin')) IN ('owner', 'admin', 'manager')
  ));

DROP POLICY IF EXISTS "Admin manage media_library" ON public.media_library;
CREATE POLICY "Admin manage media_library"
  ON public.media_library FOR ALL
  USING (EXISTS (
    SELECT 1 FROM public.admin_users au
    WHERE au.user_id = (SELECT auth.uid())
      AND COALESCE(au.is_active, true) = true
      AND LOWER(COALESCE(au.role, 'admin')) IN ('owner', 'admin', 'manager')
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.admin_users au
    WHERE au.user_id = (SELECT auth.uid())
      AND COALESCE(au.is_active, true) = true
      AND LOWER(COALESCE(au.role, 'admin')) IN ('owner', 'admin', 'manager')
  ));

-- 6. Realtime DB Broadcast trigger on site_cms_config updates (non-fatal)
CREATE OR REPLACE FUNCTION public.broadcast_site_cms_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  BEGIN
    PERFORM realtime.send(
      jsonb_build_object(
        'event', 'cms_updated',
        'id', NEW.id,
        'updated_at', NEW.updated_at
      ),
      'cms_updated',
      'limra:cms',
      false
    );
  EXCEPTION WHEN OTHERS THEN
    -- Ignore if realtime.send is unavailable in local/test DB
    NULL;
  END;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_broadcast_site_cms_change ON public.site_cms_config;
CREATE TRIGGER trg_broadcast_site_cms_change
  AFTER INSERT OR UPDATE ON public.site_cms_config
  FOR EACH ROW
  EXECUTE FUNCTION public.broadcast_site_cms_change();
