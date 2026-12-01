-- =============================================================================
-- MIGRATION: 20261126010000_enterprise_pos_core_schema.sql
-- DESCRIPTION: Enterprise POS & Multi-Store Back-Office Core Schema (Step 1)
-- TARGET: LIMRA Restaurant POS (Supabase PostgreSQL)
-- NOTES:
--   * 100% idempotent (safe to re-run) and backward-compatible with existing
--     orders, order_items, stock_items (TEXT PK), admin_users, and printer_settings.
-- =============================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- =============================================================================
-- 1. MULTI-STORE & POS TERMINALS
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.stores (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  address TEXT DEFAULT '',
  city TEXT DEFAULT '',
  state TEXT DEFAULT '',
  postal_code TEXT DEFAULT '',
  country TEXT NOT NULL DEFAULT 'India',
  phone TEXT DEFAULT '',
  gstin TEXT DEFAULT '',
  fssai TEXT DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Seed default store if none exists
INSERT INTO public.stores (name, address, city, state, country, phone, is_active)
SELECT
  'Main Branch - LIMRA Restaurant',
  'Main Road, Near Bus Stand',
  'Egra',
  'West Bengal',
  'India',
  '+91 98765 43210',
  true
WHERE NOT EXISTS (SELECT 1 FROM public.stores);

CREATE TABLE IF NOT EXISTS public.pos_devices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id UUID REFERENCES public.stores(id) ON DELETE CASCADE,
  device_name TEXT NOT NULL,
  activation_code TEXT UNIQUE NOT NULL,
  is_activated BOOLEAN NOT NULL DEFAULT false,
  printer_config JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_seen_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Add nullable store_id to existing operational tables and backfill to default store
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS store_id UUID REFERENCES public.stores(id) ON DELETE SET NULL;
ALTER TABLE public.stock_items ADD COLUMN IF NOT EXISTS store_id UUID REFERENCES public.stores(id) ON DELETE SET NULL;
ALTER TABLE public.stock_in ADD COLUMN IF NOT EXISTS store_id UUID REFERENCES public.stores(id) ON DELETE SET NULL;
ALTER TABLE public.stock_out ADD COLUMN IF NOT EXISTS store_id UUID REFERENCES public.stores(id) ON DELETE SET NULL;
ALTER TABLE public.admin_users ADD COLUMN IF NOT EXISTS store_id UUID REFERENCES public.stores(id) ON DELETE SET NULL;
ALTER TABLE public.printer_settings ADD COLUMN IF NOT EXISTS store_id UUID REFERENCES public.stores(id) ON DELETE SET NULL;

DO $$
DECLARE
  v_default_store_id UUID;
BEGIN
  SELECT id INTO v_default_store_id
  FROM public.stores
  ORDER BY created_at ASC
  LIMIT 1;

  IF v_default_store_id IS NOT NULL THEN
    UPDATE public.orders SET store_id = v_default_store_id WHERE store_id IS NULL;
    UPDATE public.stock_items SET store_id = v_default_store_id WHERE store_id IS NULL;
    UPDATE public.stock_in SET store_id = v_default_store_id WHERE store_id IS NULL;
    UPDATE public.stock_out SET store_id = v_default_store_id WHERE store_id IS NULL;
    UPDATE public.admin_users SET store_id = v_default_store_id WHERE store_id IS NULL;
    UPDATE public.printer_settings SET store_id = v_default_store_id WHERE store_id IS NULL;
  END IF;
END $$;

-- =============================================================================
-- 2. GRANULAR FEATURE FLAGS, PAYMENTS, TAXES & RECEIPT CONFIG
-- =============================================================================

-- Extend existing printer_settings for backward compatibility
ALTER TABLE public.printer_settings
  ADD COLUMN IF NOT EXISTS shifts_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS time_clock_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS open_tickets_enabled BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS kitchen_printers_enabled BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS customer_display_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS dining_options_enabled BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS low_stock_alerts BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS negative_stock_alerts BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS weight_barcodes_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS printed_logo_url TEXT DEFAULT '/images/logo.png',
  ADD COLUMN IF NOT EXISTS emailed_logo_url TEXT DEFAULT '/images/logo.png',
  ADD COLUMN IF NOT EXISTS receipt_header TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS receipt_footer TEXT DEFAULT 'Thank you for dining with us! Please visit again.',
  ADD COLUMN IF NOT EXISTS show_customer_info BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS show_comments BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS receipt_language TEXT NOT NULL DEFAULT 'en',
  ADD COLUMN IF NOT EXISTS bill_format TEXT NOT NULL DEFAULT '80mm';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'printer_settings_receipt_language_check'
      AND conrelid = 'public.printer_settings'::regclass
  ) THEN
    ALTER TABLE public.printer_settings
      ADD CONSTRAINT printer_settings_receipt_language_check
      CHECK (receipt_language IN ('en', 'bn'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'printer_settings_bill_format_check'
      AND conrelid = 'public.printer_settings'::regclass
  ) THEN
    ALTER TABLE public.printer_settings
      ADD CONSTRAINT printer_settings_bill_format_check
      CHECK (bill_format IN ('80mm', '58mm', 'A4'));
  END IF;
END $$;

-- Per-store normalized store_settings table keyed by store_id
CREATE TABLE IF NOT EXISTS public.store_settings (
  store_id UUID PRIMARY KEY REFERENCES public.stores(id) ON DELETE CASCADE,
  shifts_enabled BOOLEAN NOT NULL DEFAULT false,
  time_clock_enabled BOOLEAN NOT NULL DEFAULT false,
  open_tickets_enabled BOOLEAN NOT NULL DEFAULT true,
  kitchen_printers_enabled BOOLEAN NOT NULL DEFAULT true,
  customer_display_enabled BOOLEAN NOT NULL DEFAULT false,
  dining_options_enabled BOOLEAN NOT NULL DEFAULT true,
  low_stock_alerts BOOLEAN NOT NULL DEFAULT true,
  negative_stock_alerts BOOLEAN NOT NULL DEFAULT true,
  weight_barcodes_enabled BOOLEAN NOT NULL DEFAULT false,
  printed_logo_url TEXT DEFAULT '/images/logo.png',
  emailed_logo_url TEXT DEFAULT '/images/logo.png',
  receipt_header TEXT DEFAULT '',
  receipt_footer TEXT DEFAULT 'Thank you for dining with us! Please visit again.',
  show_customer_info BOOLEAN NOT NULL DEFAULT true,
  show_comments BOOLEAN NOT NULL DEFAULT true,
  receipt_language TEXT NOT NULL DEFAULT 'en' CHECK (receipt_language IN ('en', 'bn')),
  bill_format TEXT NOT NULL DEFAULT '80mm' CHECK (bill_format IN ('80mm', '58mm', 'A4')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Seed store_settings for every existing store
INSERT INTO public.store_settings (store_id)
SELECT s.id
FROM public.stores s
ON CONFLICT (store_id) DO NOTHING;

-- Custom Payment Types
CREATE TABLE IF NOT EXISTS public.payment_types (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  code TEXT UNIQUE NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('cash', 'card', 'upi', 'online', 'pay_later', 'other')),
  store_ids UUID[] NOT NULL DEFAULT '{}'::uuid[],
  is_default BOOLEAN NOT NULL DEFAULT false,
  active BOOLEAN NOT NULL DEFAULT true,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.payment_types (name, code, type, is_default, active, sort_order)
VALUES
  ('Cash', 'cash', 'cash', true, true, 1),
  ('Card', 'card', 'card', false, true, 2),
  ('UPI', 'upi', 'upi', false, true, 3),
  ('Online', 'online', 'online', false, true, 4)
ON CONFLICT (code) DO NOTHING;

-- Custom Tax Rules
CREATE TABLE IF NOT EXISTS public.taxes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  rate NUMERIC(5, 2) NOT NULL CHECK (rate >= 0 AND rate <= 100),
  tax_type TEXT NOT NULL CHECK (tax_type IN ('included', 'added')) DEFAULT 'added',
  apply_to_all BOOLEAN NOT NULL DEFAULT true,
  store_ids UUID[] NOT NULL DEFAULT '{}'::uuid[],
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.taxes (name, rate, tax_type, apply_to_all, active)
SELECT 'Restaurant GST 5%', 5.00, 'added', true, true
WHERE NOT EXISTS (SELECT 1 FROM public.taxes WHERE lower(name) = 'restaurant gst 5%');

-- Orders breakdown JSONB columns (split payments & multi-tax breakdown)
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS payment_breakdown JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS tax_breakdown JSONB NOT NULL DEFAULT '[]'::jsonb;

-- =============================================================================
-- 3. NORMALIZED CATALOG, VARIANTS, MODIFIERS, RECIPES & DISCOUNTS
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  slug TEXT UNIQUE NOT NULL,
  color_hex TEXT NOT NULL DEFAULT '#10b981',
  emoji TEXT DEFAULT '🍽️',
  sort_order INT NOT NULL DEFAULT 0,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  legacy_menu_id TEXT UNIQUE,
  name TEXT NOT NULL,
  category_id UUID REFERENCES public.categories(id) ON DELETE SET NULL,
  description TEXT DEFAULT '',
  available_for_sale BOOLEAN NOT NULL DEFAULT true,
  sold_by TEXT NOT NULL CHECK (sold_by IN ('each', 'weight')) DEFAULT 'each',
  price NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK (price >= 0),
  cost NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK (cost >= 0),
  sku TEXT UNIQUE,
  barcode TEXT,
  is_composite BOOLEAN NOT NULL DEFAULT false,
  track_stock BOOLEAN NOT NULL DEFAULT false,
  pos_representation TEXT NOT NULL CHECK (pos_representation IN ('color_shape', 'image')) DEFAULT 'image',
  color_hex TEXT NOT NULL DEFAULT '#3b82f6',
  shape TEXT NOT NULL DEFAULT 'square',
  image_url TEXT,
  tax_ids UUID[] NOT NULL DEFAULT '{}'::uuid[],
  diet TEXT DEFAULT 'nonveg',
  featured BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.item_variants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id UUID NOT NULL REFERENCES public.items(id) ON DELETE CASCADE,
  option_name TEXT NOT NULL,
  price NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK (price >= 0),
  cost NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK (cost >= 0),
  sku TEXT,
  barcode TEXT,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.modifier_groups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  min_select INT NOT NULL DEFAULT 0 CHECK (min_select >= 0),
  max_select INT NOT NULL DEFAULT 1 CHECK (max_select >= 1),
  required BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.modifier_options (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id UUID NOT NULL REFERENCES public.modifier_groups(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  price NUMERIC(10, 2) NOT NULL DEFAULT 0,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.item_modifier_groups (
  item_id UUID NOT NULL REFERENCES public.items(id) ON DELETE CASCADE,
  group_id UUID NOT NULL REFERENCES public.modifier_groups(id) ON DELETE CASCADE,
  PRIMARY KEY (item_id, group_id)
);

-- Extend order_items with variant, modifier selections, and decimal weight quantities
ALTER TABLE public.order_items
  ADD COLUMN IF NOT EXISTS modifier_selections JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS variant_id UUID REFERENCES public.item_variants(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS item_uuid UUID REFERENCES public.items(id) ON DELETE SET NULL;

ALTER TABLE public.order_items
  ALTER COLUMN quantity TYPE NUMERIC(10, 3) USING quantity::NUMERIC(10, 3);

-- Bill of Materials / Recipes (note: stock_items.id is TEXT in LIMRA schema)
CREATE TABLE IF NOT EXISTS public.item_recipes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id UUID NOT NULL REFERENCES public.items(id) ON DELETE CASCADE,
  variant_id UUID REFERENCES public.item_variants(id) ON DELETE CASCADE,
  stock_item_id TEXT NOT NULL REFERENCES public.stock_items(id) ON DELETE RESTRICT,
  qty_required NUMERIC(10, 4) NOT NULL CHECK (qty_required > 0),
  unit TEXT NOT NULL DEFAULT 'pcs',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Reusable Discounts (Percentage & Fixed Amount)
CREATE TABLE IF NOT EXISTS public.discounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  discount_type TEXT NOT NULL CHECK (discount_type IN ('percentage', 'fixed')),
  value NUMERIC(10, 2) NOT NULL CHECK (value >= 0),
  restricted_access BOOLEAN NOT NULL DEFAULT false,
  scope TEXT NOT NULL CHECK (scope IN ('order', 'item', 'category')) DEFAULT 'order',
  target_ids UUID[] NOT NULL DEFAULT '{}'::uuid[],
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Upgrade deduct_order_inventory_atomic to support item_recipes BOM deduction + fallback to stock_items.name
CREATE OR REPLACE FUNCTION public.deduct_order_inventory_atomic(
  p_order_id uuid,
  p_order_number integer,
  p_items jsonb DEFAULT '[]'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_item jsonb;
  v_qty numeric;
  v_name text;
  v_item_uuid uuid;
  v_variant_id uuid;
  v_menu_item_id text;
  v_resolved_item_id uuid;
  v_recipe_row record;
  v_used_recipe boolean := false;
  v_deduct_qty numeric;
  v_stk public.stock_items%ROWTYPE;
  v_deducted_count integer := 0;
  v_already_logged boolean := false;
  v_order_store_id uuid;
  v_order_tag text := 'Order #' || COALESCE(p_order_number, 0) ||
    CASE WHEN p_order_id IS NOT NULL THEN ' [OrderID:' || p_order_id::text || ']' ELSE '' END;
BEGIN
  -- 1. Idempotency check against stock_logs
  SELECT EXISTS (
    SELECT 1 FROM public.stock_logs
    WHERE action = 'ORDER_DEDUCT'
      AND (
        (p_order_number IS NOT NULL AND p_order_number > 0 AND details ILIKE '%Order #' || p_order_number || '%')
        OR (p_order_id IS NOT NULL AND details ILIKE '%[OrderID:' || p_order_id::text || ']%')
      )
  ) INTO v_already_logged;

  IF v_already_logged THEN
    RETURN jsonb_build_object(
      'success', true,
      'already_deducted', true,
      'deducted_count', 0,
      'message', 'Inventory was already deducted for Order #' || COALESCE(p_order_number, 0)
    );
  END IF;

  IF p_items IS NULL OR jsonb_array_length(p_items) = 0 THEN
    RETURN jsonb_build_object('success', true, 'already_deducted', false, 'deducted_count', 0);
  END IF;

  IF p_order_id IS NOT NULL THEN
    SELECT store_id INTO v_order_store_id FROM public.orders WHERE id = p_order_id;
  END IF;

  -- 2. Iterate over order line items
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items)
  LOOP
    v_qty := GREATEST(0.0001, COALESCE((v_item->>'quantity')::numeric, (v_item->>'qty')::numeric, 1));
    v_name := trim(regexp_replace(COALESCE(v_item->>'name', v_item->>'item_name', ''), '\s*\[Note:.*\]$', '', 'i'));
    v_menu_item_id := NULLIF(trim(COALESCE(v_item->>'menu_item_id', '')), '');

    v_item_uuid := NULL;
    BEGIN
      IF NULLIF(trim(COALESCE(v_item->>'item_uuid', v_item->>'item_id', '')), '') IS NOT NULL THEN
        v_item_uuid := (COALESCE(v_item->>'item_uuid', v_item->>'item_id'))::uuid;
      END IF;
    EXCEPTION WHEN invalid_text_representation THEN
      v_item_uuid := NULL;
    END;

    v_variant_id := NULL;
    BEGIN
      IF NULLIF(trim(COALESCE(v_item->>'variant_id', '')), '') IS NOT NULL THEN
        v_variant_id := (v_item->>'variant_id')::uuid;
      END IF;
    EXCEPTION WHEN invalid_text_representation THEN
      v_variant_id := NULL;
    END;

    -- Resolve catalog item ID if not explicitly passed
    v_resolved_item_id := v_item_uuid;
    IF v_resolved_item_id IS NULL AND v_menu_item_id IS NOT NULL THEN
      SELECT id INTO v_resolved_item_id
      FROM public.items
      WHERE legacy_menu_id = v_menu_item_id
      LIMIT 1;
    END IF;
    IF v_resolved_item_id IS NULL AND v_name <> '' THEN
      SELECT id INTO v_resolved_item_id
      FROM public.items
      WHERE lower(trim(name)) = lower(v_name)
      LIMIT 1;
    END IF;

    v_used_recipe := false;

    -- 2A. Deduct via item_recipes BOM when configured
    IF v_resolved_item_id IS NOT NULL THEN
      FOR v_recipe_row IN
        SELECT r.stock_item_id, r.qty_required, r.unit
        FROM public.item_recipes r
        WHERE r.item_id = v_resolved_item_id
          AND (
            (v_variant_id IS NOT NULL AND r.variant_id = v_variant_id)
            OR r.variant_id IS NULL
          )
      LOOP
        v_used_recipe := true;
        v_deduct_qty := ROUND((v_recipe_row.qty_required * v_qty)::numeric, 4);

        SELECT * INTO v_stk
        FROM public.stock_items
        WHERE id = v_recipe_row.stock_item_id
        FOR UPDATE;

        IF FOUND THEN
          UPDATE public.stock_items
          SET qty = COALESCE(qty, 0) - v_deduct_qty,
              updated_at = now()
          WHERE id = v_stk.id;

          INSERT INTO public.stock_logs (id, action, details, created_at)
          VALUES (
            gen_random_uuid()::text,
            'ORDER_DEDUCT',
            v_stk.name || ' deducted ' || v_deduct_qty || ' ' || COALESCE(v_stk.unit, v_recipe_row.unit, 'pcs')
              || ' (Recipe: ' || COALESCE(NULLIF(v_name, ''), 'Menu Item') || ' x' || v_qty || ') for ' || v_order_tag,
            now()
          );

          INSERT INTO public.stock_out (
            id, item_id, item_sku, item_name, unit, qty, date, used_by, notes, store_id, created_at
          )
          VALUES (
            gen_random_uuid()::text,
            v_stk.id,
            COALESCE(v_stk.sku, ''),
            v_stk.name,
            COALESCE(v_stk.unit, v_recipe_row.unit, 'pcs'),
            v_deduct_qty,
            to_char(now(), 'YYYY-MM-DD'),
            'System Order Settlement (BOM)',
            'Recipe deduction for ' || v_order_tag,
            COALESCE(v_order_store_id, v_stk.store_id),
            now()
          );

          v_deducted_count := v_deducted_count + 1;
        END IF;
      END LOOP;
    END IF;

    -- 2B. Fallback to direct stock_items.name match if no recipe BOM existed
    IF NOT v_used_recipe AND v_name <> '' THEN
      SELECT * INTO v_stk
      FROM public.stock_items
      WHERE lower(trim(name)) = lower(v_name)
        AND (v_order_store_id IS NULL OR store_id IS NULL OR store_id = v_order_store_id)
      ORDER BY CASE WHEN store_id = v_order_store_id THEN 0 ELSE 1 END
      LIMIT 1
      FOR UPDATE;

      IF FOUND THEN
        UPDATE public.stock_items
        SET qty = GREATEST(0, (COALESCE(qty, 0) - v_qty)),
            updated_at = now()
        WHERE id = v_stk.id;

        INSERT INTO public.stock_logs (id, action, details, created_at)
        VALUES (
          gen_random_uuid()::text,
          'ORDER_DEDUCT',
          v_stk.name || ' deducted ' || v_qty || ' ' || COALESCE(v_stk.unit, 'pcs') || ' for ' || v_order_tag,
          now()
        );

        INSERT INTO public.stock_out (
          id, item_id, item_sku, item_name, unit, qty, date, used_by, notes, store_id, created_at
        )
        VALUES (
          gen_random_uuid()::text,
          v_stk.id,
          COALESCE(v_stk.sku, ''),
          v_stk.name,
          COALESCE(v_stk.unit, 'pcs'),
          v_qty,
          to_char(now(), 'YYYY-MM-DD'),
          'System Order Settlement',
          'Auto deduction for ' || v_order_tag,
          COALESCE(v_order_store_id, v_stk.store_id),
          now()
        );

        v_deducted_count := v_deducted_count + 1;
      END IF;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'already_deducted', false,
    'deducted_count', v_deducted_count
  );
END;
$$;

-- =============================================================================
-- 4. GRANULAR RBAC, PIN AUTH, SHIFTS, TIMECARDS, LOYALTY, INVENTORY OPS & TOKENS
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.roles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT UNIQUE NOT NULL,
  is_system BOOLEAN NOT NULL DEFAULT false,
  pos_permissions JSONB NOT NULL DEFAULT '{}'::jsonb,
  backoffice_permissions JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Seed 6 system roles matching the Enterprise POS RBAC Matrix
INSERT INTO public.roles (name, is_system, pos_permissions, backoffice_permissions)
VALUES
  (
    'Owner',
    true,
    '{
      "accept_payments": true,
      "apply_restricted_discounts": true,
      "change_taxes": true,
      "open_cash_drawer_no_sale": true,
      "view_all_receipts": true,
      "perform_refunds": true,
      "reprint_resend_receipts": true,
      "manage_items": true,
      "view_item_cost": true,
      "change_settings": true,
      "access_live_chat": true
    }'::jsonb,
    '{
      "view_sales_reports": true,
      "cancel_receipts": true,
      "manage_items": true,
      "view_item_cost": true,
      "manage_employees": true,
      "manage_customers": true,
      "manage_feature_settings": true,
      "manage_billing": true,
      "manage_payment_types": true,
      "manage_loyalty": true,
      "manage_taxes": true,
      "manage_pos_devices": true
    }'::jsonb
  ),
  (
    'Administrator',
    true,
    '{
      "accept_payments": true,
      "apply_restricted_discounts": true,
      "change_taxes": true,
      "open_cash_drawer_no_sale": true,
      "view_all_receipts": true,
      "perform_refunds": true,
      "reprint_resend_receipts": true,
      "manage_items": true,
      "view_item_cost": true,
      "change_settings": true,
      "access_live_chat": true
    }'::jsonb,
    '{
      "view_sales_reports": true,
      "cancel_receipts": true,
      "manage_items": true,
      "view_item_cost": true,
      "manage_employees": true,
      "manage_customers": true,
      "manage_feature_settings": true,
      "manage_billing": false,
      "manage_payment_types": true,
      "manage_loyalty": true,
      "manage_taxes": true,
      "manage_pos_devices": true
    }'::jsonb
  ),
  (
    'Manager',
    true,
    '{
      "accept_payments": true,
      "apply_restricted_discounts": true,
      "change_taxes": true,
      "open_cash_drawer_no_sale": true,
      "view_all_receipts": true,
      "perform_refunds": true,
      "reprint_resend_receipts": true,
      "manage_items": true,
      "view_item_cost": true,
      "change_settings": false,
      "access_live_chat": true
    }'::jsonb,
    '{
      "view_sales_reports": true,
      "cancel_receipts": true,
      "manage_items": true,
      "view_item_cost": true,
      "manage_employees": true,
      "manage_customers": true,
      "manage_feature_settings": false,
      "manage_billing": false,
      "manage_payment_types": true,
      "manage_loyalty": true,
      "manage_taxes": false,
      "manage_pos_devices": true
    }'::jsonb
  ),
  (
    'Cashier',
    true,
    '{
      "accept_payments": true,
      "apply_restricted_discounts": false,
      "change_taxes": false,
      "open_cash_drawer_no_sale": false,
      "view_all_receipts": true,
      "perform_refunds": false,
      "reprint_resend_receipts": true,
      "manage_items": false,
      "view_item_cost": false,
      "change_settings": false,
      "access_live_chat": false
    }'::jsonb,
    '{
      "view_sales_reports": false,
      "cancel_receipts": false,
      "manage_items": false,
      "view_item_cost": false,
      "manage_employees": false,
      "manage_customers": true,
      "manage_feature_settings": false,
      "manage_billing": false,
      "manage_payment_types": false,
      "manage_loyalty": false,
      "manage_taxes": false,
      "manage_pos_devices": false
    }'::jsonb
  ),
  (
    'Waiter',
    true,
    '{
      "accept_payments": false,
      "apply_restricted_discounts": false,
      "change_taxes": false,
      "open_cash_drawer_no_sale": false,
      "view_all_receipts": false,
      "perform_refunds": false,
      "reprint_resend_receipts": false,
      "manage_items": false,
      "view_item_cost": false,
      "change_settings": false,
      "access_live_chat": false
    }'::jsonb,
    '{
      "view_sales_reports": false,
      "cancel_receipts": false,
      "manage_items": false,
      "view_item_cost": false,
      "manage_employees": false,
      "manage_customers": false,
      "manage_feature_settings": false,
      "manage_billing": false,
      "manage_payment_types": false,
      "manage_loyalty": false,
      "manage_taxes": false,
      "manage_pos_devices": false
    }'::jsonb
  ),
  (
    'Delivery Partner',
    true,
    '{
      "accept_payments": true,
      "apply_restricted_discounts": false,
      "change_taxes": false,
      "open_cash_drawer_no_sale": false,
      "view_all_receipts": false,
      "perform_refunds": false,
      "reprint_resend_receipts": false,
      "manage_items": false,
      "view_item_cost": false,
      "change_settings": false,
      "access_live_chat": false
    }'::jsonb,
    '{
      "view_sales_reports": false,
      "cancel_receipts": false,
      "manage_items": false,
      "view_item_cost": false,
      "manage_employees": false,
      "manage_customers": false,
      "manage_feature_settings": false,
      "manage_billing": false,
      "manage_payment_types": false,
      "manage_loyalty": false,
      "manage_taxes": false,
      "manage_pos_devices": false
    }'::jsonb
  )
ON CONFLICT (name) DO NOTHING;

ALTER TABLE public.admin_users
  ADD COLUMN IF NOT EXISTS role_id UUID REFERENCES public.roles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS allowed_store_ids UUID[] NOT NULL DEFAULT '{}'::uuid[];

-- Backfill role_id on existing admin_users rows
UPDATE public.admin_users au
SET role_id = r.id
FROM public.roles r
WHERE au.role_id IS NULL
  AND (
    (lower(au.role) LIKE '%owner%' AND r.name = 'Owner')
    OR (lower(au.role) LIKE '%admin%' AND r.name = 'Administrator')
    OR (lower(au.role) LIKE '%manager%' AND r.name = 'Manager')
    OR (lower(au.role) LIKE '%cashier%' AND r.name = 'Cashier')
    OR ((lower(au.role) LIKE '%waiter%' OR lower(au.role) LIKE '%captain%' OR lower(au.role) LIKE '%kitchen%') AND r.name = 'Waiter')
    OR ((lower(au.role) LIKE '%rider%' OR lower(au.role) LIKE '%delivery%') AND r.name = 'Delivery Partner')
  );

-- Secure PIN setter RPC (hashes PIN using pgcrypto blowfish)
CREATE OR REPLACE FUNCTION public.set_staff_pin(
  p_staff_id uuid,
  p_pin text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_clean_pin text := trim(COALESCE(p_pin, ''));
BEGIN
  IF auth.role() = 'authenticated' AND NOT public.has_role(ARRAY['owner', 'manager', 'admin']) THEN
    RAISE EXCEPTION 'FORBIDDEN: Manager or Owner role required to update staff POS PIN';
  END IF;

  IF v_clean_pin = '' THEN
    UPDATE public.admin_users
    SET pin_hash = NULL, updated_at = now()
    WHERE id = p_staff_id;
    RETURN jsonb_build_object('success', true, 'cleared', true);
  END IF;

  IF v_clean_pin !~ '^\d{4,6}$' THEN
    RAISE EXCEPTION 'INVALID_PIN: POS PIN must be 4 to 6 digits';
  END IF;

  UPDATE public.admin_users
  SET pin_hash = crypt(v_clean_pin, gen_salt('bf')),
      updated_at = now()
  WHERE id = p_staff_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'STAFF_NOT_FOUND: Employee record does not exist';
  END IF;

  RETURN jsonb_build_object('success', true, 'staff_id', p_staff_id);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.set_staff_pin(uuid, text) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_staff_pin(uuid, text) TO authenticated, service_role;

-- Secure PIN verification RPC (never returns pin_hash)
CREATE OR REPLACE FUNCTION public.verify_staff_pin(
  p_pin text,
  p_store_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_clean_pin text := trim(COALESCE(p_pin, ''));
  v_staff record;
  v_sha256 text;
BEGIN
  IF v_clean_pin = '' OR v_clean_pin !~ '^\d{4,6}$' THEN
    RETURN jsonb_build_object('success', false, 'error', 'INVALID_PIN_FORMAT');
  END IF;

  v_sha256 := encode(digest(v_clean_pin, 'sha256'), 'hex');

  SELECT
    au.id,
    au.user_id,
    au.name,
    au.email,
    au.role,
    au.role_id,
    au.store_id,
    au.allowed_store_ids,
    au.is_active,
    r.name AS role_name,
    COALESCE(r.pos_permissions, '{}'::jsonb) AS pos_permissions,
    COALESCE(r.backoffice_permissions, '{}'::jsonb) AS backoffice_permissions
  INTO v_staff
  FROM public.admin_users au
  LEFT JOIN public.roles r ON r.id = au.role_id
  WHERE au.is_active = true
    AND au.pin_hash IS NOT NULL
    AND (
      au.pin_hash = v_sha256
      OR (au.pin_hash LIKE '$2%' AND crypt(v_clean_pin, au.pin_hash) = au.pin_hash)
    )
    AND (
      p_store_id IS NULL
      OR cardinality(au.allowed_store_ids) = 0
      OR p_store_id = ANY(au.allowed_store_ids)
      OR au.store_id = p_store_id
    )
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'INVALID_PIN_OR_UNAUTHORIZED');
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'staff', jsonb_build_object(
      'id', v_staff.id,
      'user_id', v_staff.user_id,
      'name', v_staff.name,
      'email', v_staff.email,
      'role', v_staff.role,
      'role_id', v_staff.role_id,
      'role_name', COALESCE(v_staff.role_name, v_staff.role),
      'store_id', v_staff.store_id,
      'allowed_store_ids', v_staff.allowed_store_ids
    ),
    'pos_permissions', v_staff.pos_permissions,
    'backoffice_permissions', v_staff.backoffice_permissions
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.verify_staff_pin(text, uuid) TO anon, authenticated, service_role;

-- Cash Drawer Shifts & Movements
CREATE TABLE IF NOT EXISTS public.cash_shifts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id UUID REFERENCES public.stores(id) ON DELETE SET NULL,
  pos_device_id UUID REFERENCES public.pos_devices(id) ON DELETE SET NULL,
  opened_by UUID REFERENCES public.admin_users(id) ON DELETE SET NULL,
  closed_by UUID REFERENCES public.admin_users(id) ON DELETE SET NULL,
  opened_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at TIMESTAMPTZ,
  opening_cash NUMERIC(10, 2) NOT NULL DEFAULT 0,
  cash_payments NUMERIC(10, 2) NOT NULL DEFAULT 0,
  cash_refunds NUMERIC(10, 2) NOT NULL DEFAULT 0,
  paid_in NUMERIC(10, 2) NOT NULL DEFAULT 0,
  paid_out NUMERIC(10, 2) NOT NULL DEFAULT 0,
  expected_cash NUMERIC(10, 2) NOT NULL DEFAULT 0,
  actual_cash NUMERIC(10, 2),
  difference NUMERIC(10, 2),
  status TEXT NOT NULL CHECK (status IN ('open', 'closed')) DEFAULT 'open',
  notes TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS public.cash_drawer_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shift_id UUID NOT NULL REFERENCES public.cash_shifts(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('pay_in', 'pay_out', 'no_sale_open')),
  amount NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK (amount >= 0),
  reason TEXT DEFAULT '',
  staff_id UUID REFERENCES public.admin_users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Employee Timecards
CREATE TABLE IF NOT EXISTS public.timecards (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id UUID NOT NULL REFERENCES public.admin_users(id) ON DELETE CASCADE,
  store_id UUID REFERENCES public.stores(id) ON DELETE SET NULL,
  clock_in TIMESTAMPTZ NOT NULL DEFAULT now(),
  clock_out TIMESTAMPTZ,
  total_minutes INT,
  notes TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Customer Loyalty Program
ALTER TABLE public.customer_profiles
  ADD COLUMN IF NOT EXISTS points_balance NUMERIC(10, 2) NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS public.loyalty_config (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id UUID REFERENCES public.stores(id) ON DELETE CASCADE,
  earn_percentage NUMERIC(5, 2) NOT NULL DEFAULT 1.00 CHECK (earn_percentage >= 0),
  point_value_inr NUMERIC(10, 2) NOT NULL DEFAULT 1.00 CHECK (point_value_inr > 0),
  active BOOLEAN NOT NULL DEFAULT true,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.loyalty_config (earn_percentage, point_value_inr, active)
SELECT 1.00, 1.00, true
WHERE NOT EXISTS (SELECT 1 FROM public.loyalty_config);

CREATE TABLE IF NOT EXISTS public.loyalty_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id UUID NOT NULL REFERENCES public.customer_profiles(id) ON DELETE CASCADE,
  order_id UUID REFERENCES public.orders(id) ON DELETE SET NULL,
  type TEXT NOT NULL CHECK (type IN ('earn', 'redeem', 'adjust')),
  points NUMERIC(10, 2) NOT NULL,
  notes TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Enterprise Inventory Operations (POs, Inter-Store Transfers, Stocktakes)
CREATE TABLE IF NOT EXISTS public.purchase_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  po_number TEXT UNIQUE NOT NULL,
  store_id UUID REFERENCES public.stores(id) ON DELETE SET NULL,
  supplier TEXT NOT NULL DEFAULT '',
  order_date DATE NOT NULL DEFAULT CURRENT_DATE,
  expected_date DATE,
  status TEXT NOT NULL CHECK (status IN ('draft', 'ordered', 'partial', 'received', 'cancelled')) DEFAULT 'draft',
  total_cost NUMERIC(12, 2) NOT NULL DEFAULT 0,
  notes TEXT DEFAULT '',
  created_by UUID REFERENCES public.admin_users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.purchase_order_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  po_id UUID NOT NULL REFERENCES public.purchase_orders(id) ON DELETE CASCADE,
  stock_item_id TEXT NOT NULL REFERENCES public.stock_items(id) ON DELETE RESTRICT,
  qty_ordered NUMERIC(12, 4) NOT NULL CHECK (qty_ordered > 0),
  qty_received NUMERIC(12, 4) NOT NULL DEFAULT 0 CHECK (qty_received >= 0),
  unit_cost NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
  unit TEXT NOT NULL DEFAULT 'pcs'
);

CREATE TABLE IF NOT EXISTS public.transfer_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_number TEXT UNIQUE NOT NULL,
  source_store_id UUID REFERENCES public.stores(id) ON DELETE SET NULL,
  destination_store_id UUID REFERENCES public.stores(id) ON DELETE SET NULL,
  status TEXT NOT NULL CHECK (status IN ('in_transit', 'transferred', 'cancelled')) DEFAULT 'in_transit',
  notes TEXT DEFAULT '',
  created_by UUID REFERENCES public.admin_users(id) ON DELETE SET NULL,
  transferred_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.transfer_order_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_id UUID NOT NULL REFERENCES public.transfer_orders(id) ON DELETE CASCADE,
  stock_item_id TEXT NOT NULL REFERENCES public.stock_items(id) ON DELETE RESTRICT,
  qty NUMERIC(12, 4) NOT NULL CHECK (qty > 0),
  unit TEXT NOT NULL DEFAULT 'pcs'
);

CREATE TABLE IF NOT EXISTS public.stocktakes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  count_number TEXT UNIQUE NOT NULL,
  store_id UUID REFERENCES public.stores(id) ON DELETE SET NULL,
  status TEXT NOT NULL CHECK (status IN ('in_progress', 'completed', 'cancelled')) DEFAULT 'in_progress',
  notes TEXT DEFAULT '',
  created_by UUID REFERENCES public.admin_users(id) ON DELETE SET NULL,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.stocktake_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  stocktake_id UUID NOT NULL REFERENCES public.stocktakes(id) ON DELETE CASCADE,
  stock_item_id TEXT NOT NULL REFERENCES public.stock_items(id) ON DELETE RESTRICT,
  expected_qty NUMERIC(12, 4) NOT NULL DEFAULT 0,
  counted_qty NUMERIC(12, 4),
  variance_qty NUMERIC(12, 4) NOT NULL DEFAULT 0,
  variance_cost NUMERIC(12, 2) NOT NULL DEFAULT 0
);

-- API Access Tokens for Integrations
CREATE TABLE IF NOT EXISTS public.api_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  token_hash TEXT UNIQUE NOT NULL,
  token_prefix TEXT DEFAULT '',
  scopes TEXT[] NOT NULL DEFAULT '{}'::text[],
  expires_at TIMESTAMPTZ,
  last_used_at TIMESTAMPTZ,
  revoked BOOLEAN NOT NULL DEFAULT false,
  created_by UUID REFERENCES public.admin_users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- =============================================================================
-- 5. PERFORMANCE INDEXES
-- =============================================================================

CREATE INDEX IF NOT EXISTS idx_pos_devices_store_id ON public.pos_devices(store_id);
CREATE INDEX IF NOT EXISTS idx_orders_store_id ON public.orders(store_id);
CREATE INDEX IF NOT EXISTS idx_stock_items_store_id ON public.stock_items(store_id);
CREATE INDEX IF NOT EXISTS idx_stock_in_store_id ON public.stock_in(store_id);
CREATE INDEX IF NOT EXISTS idx_stock_out_store_id ON public.stock_out(store_id);
CREATE INDEX IF NOT EXISTS idx_admin_users_store_id ON public.admin_users(store_id);
CREATE INDEX IF NOT EXISTS idx_admin_users_role_id ON public.admin_users(role_id);

CREATE INDEX IF NOT EXISTS idx_items_category_id ON public.items(category_id);
CREATE INDEX IF NOT EXISTS idx_items_sku ON public.items(sku) WHERE sku IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_items_barcode ON public.items(barcode) WHERE barcode IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_item_variants_item_id ON public.item_variants(item_id);
CREATE INDEX IF NOT EXISTS idx_item_variants_barcode ON public.item_variants(barcode) WHERE barcode IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_modifier_options_group_id ON public.modifier_options(group_id);
CREATE INDEX IF NOT EXISTS idx_order_items_item_uuid ON public.order_items(item_uuid) WHERE item_uuid IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_item_recipes_item_id ON public.item_recipes(item_id);
CREATE INDEX IF NOT EXISTS idx_item_recipes_stock_item_id ON public.item_recipes(stock_item_id);

CREATE INDEX IF NOT EXISTS idx_cash_shifts_store_id ON public.cash_shifts(store_id, status);
CREATE INDEX IF NOT EXISTS idx_cash_drawer_movements_shift_id ON public.cash_drawer_movements(shift_id);
CREATE INDEX IF NOT EXISTS idx_timecards_staff_id ON public.timecards(staff_id, clock_in DESC);
CREATE INDEX IF NOT EXISTS idx_timecards_store_id ON public.timecards(store_id);
CREATE INDEX IF NOT EXISTS idx_loyalty_transactions_customer_id ON public.loyalty_transactions(customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_store_id ON public.purchase_orders(store_id, status);
CREATE INDEX IF NOT EXISTS idx_transfer_orders_stores ON public.transfer_orders(source_store_id, destination_store_id);
CREATE INDEX IF NOT EXISTS idx_stocktakes_store_id ON public.stocktakes(store_id, status);

-- =============================================================================
-- 6. ROW LEVEL SECURITY (RLS) POLICIES
-- =============================================================================

ALTER TABLE public.stores ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.store_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.taxes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.item_variants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.modifier_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.modifier_options ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.item_modifier_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.item_recipes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_shifts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_drawer_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.timecards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transfer_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transfer_order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stocktakes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stocktake_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.api_tokens ENABLE ROW LEVEL SECURITY;

-- Public / POS Read Policies for Storefront & Active POS Terminals
DROP POLICY IF EXISTS "Public can view active stores" ON public.stores;
CREATE POLICY "Public can view active stores" ON public.stores FOR SELECT USING (true);

DROP POLICY IF EXISTS "Admins can manage stores" ON public.stores;
CREATE POLICY "Admins can manage stores" ON public.stores FOR ALL TO authenticated
  USING (public.has_role(ARRAY['owner', 'manager', 'admin']))
  WITH CHECK (public.has_role(ARRAY['owner', 'manager', 'admin']));

DROP POLICY IF EXISTS "Staff can view store settings" ON public.store_settings;
CREATE POLICY "Staff can view store settings" ON public.store_settings FOR SELECT USING (true);

DROP POLICY IF EXISTS "Admins can manage store settings" ON public.store_settings;
CREATE POLICY "Admins can manage store settings" ON public.store_settings FOR ALL TO authenticated
  USING (public.has_role(ARRAY['owner', 'manager', 'admin']))
  WITH CHECK (public.has_role(ARRAY['owner', 'manager', 'admin']));

DROP POLICY IF EXISTS "Staff can view pos devices" ON public.pos_devices;
CREATE POLICY "Staff can view pos devices" ON public.pos_devices FOR SELECT TO authenticated USING (public.is_admin());

DROP POLICY IF EXISTS "Admins can manage pos devices" ON public.pos_devices;
CREATE POLICY "Admins can manage pos devices" ON public.pos_devices FOR ALL TO authenticated
  USING (public.has_role(ARRAY['owner', 'manager', 'admin']))
  WITH CHECK (public.has_role(ARRAY['owner', 'manager', 'admin']));

DROP POLICY IF EXISTS "Public can view payment types" ON public.payment_types;
CREATE POLICY "Public can view payment types" ON public.payment_types FOR SELECT USING (true);

DROP POLICY IF EXISTS "Admins can manage payment types" ON public.payment_types;
CREATE POLICY "Admins can manage payment types" ON public.payment_types FOR ALL TO authenticated
  USING (public.has_role(ARRAY['owner', 'manager', 'admin']))
  WITH CHECK (public.has_role(ARRAY['owner', 'manager', 'admin']));

DROP POLICY IF EXISTS "Public can view taxes" ON public.taxes;
CREATE POLICY "Public can view taxes" ON public.taxes FOR SELECT USING (true);

DROP POLICY IF EXISTS "Admins can manage taxes" ON public.taxes;
CREATE POLICY "Admins can manage taxes" ON public.taxes FOR ALL TO authenticated
  USING (public.has_role(ARRAY['owner', 'manager', 'admin']))
  WITH CHECK (public.has_role(ARRAY['owner', 'manager', 'admin']));

-- Catalog Read (Public) & Write (Managers/Owners/Admins)
DROP POLICY IF EXISTS "Public can view categories" ON public.categories;
CREATE POLICY "Public can view categories" ON public.categories FOR SELECT USING (true);

DROP POLICY IF EXISTS "Admins can manage categories" ON public.categories;
CREATE POLICY "Admins can manage categories" ON public.categories FOR ALL TO authenticated
  USING (public.has_role(ARRAY['owner', 'manager', 'admin']))
  WITH CHECK (public.has_role(ARRAY['owner', 'manager', 'admin']));

DROP POLICY IF EXISTS "Public can view items" ON public.items;
CREATE POLICY "Public can view items" ON public.items FOR SELECT USING (true);

DROP POLICY IF EXISTS "Admins can manage items" ON public.items;
CREATE POLICY "Admins can manage items" ON public.items FOR ALL TO authenticated
  USING (public.has_role(ARRAY['owner', 'manager', 'admin']))
  WITH CHECK (public.has_role(ARRAY['owner', 'manager', 'admin']));

DROP POLICY IF EXISTS "Public can view item variants" ON public.item_variants;
CREATE POLICY "Public can view item variants" ON public.item_variants FOR SELECT USING (true);

DROP POLICY IF EXISTS "Admins can manage item variants" ON public.item_variants;
CREATE POLICY "Admins can manage item variants" ON public.item_variants FOR ALL TO authenticated
  USING (public.has_role(ARRAY['owner', 'manager', 'admin']))
  WITH CHECK (public.has_role(ARRAY['owner', 'manager', 'admin']));

DROP POLICY IF EXISTS "Public can view modifier groups" ON public.modifier_groups;
CREATE POLICY "Public can view modifier groups" ON public.modifier_groups FOR SELECT USING (true);

DROP POLICY IF EXISTS "Admins can manage modifier groups" ON public.modifier_groups;
CREATE POLICY "Admins can manage modifier groups" ON public.modifier_groups FOR ALL TO authenticated
  USING (public.has_role(ARRAY['owner', 'manager', 'admin']))
  WITH CHECK (public.has_role(ARRAY['owner', 'manager', 'admin']));

DROP POLICY IF EXISTS "Public can view modifier options" ON public.modifier_options;
CREATE POLICY "Public can view modifier options" ON public.modifier_options FOR SELECT USING (true);

DROP POLICY IF EXISTS "Admins can manage modifier options" ON public.modifier_options;
CREATE POLICY "Admins can manage modifier options" ON public.modifier_options FOR ALL TO authenticated
  USING (public.has_role(ARRAY['owner', 'manager', 'admin']))
  WITH CHECK (public.has_role(ARRAY['owner', 'manager', 'admin']));

DROP POLICY IF EXISTS "Public can view item modifier groups" ON public.item_modifier_groups;
CREATE POLICY "Public can view item modifier groups" ON public.item_modifier_groups FOR SELECT USING (true);

DROP POLICY IF EXISTS "Admins can manage item modifier groups" ON public.item_modifier_groups;
CREATE POLICY "Admins can manage item modifier groups" ON public.item_modifier_groups FOR ALL TO authenticated
  USING (public.has_role(ARRAY['owner', 'manager', 'admin']))
  WITH CHECK (public.has_role(ARRAY['owner', 'manager', 'admin']));

DROP POLICY IF EXISTS "Staff can view item recipes" ON public.item_recipes;
CREATE POLICY "Staff can view item recipes" ON public.item_recipes FOR SELECT TO authenticated USING (public.is_admin());

DROP POLICY IF EXISTS "Admins can manage item recipes" ON public.item_recipes;
CREATE POLICY "Admins can manage item recipes" ON public.item_recipes FOR ALL TO authenticated
  USING (public.has_role(ARRAY['owner', 'manager', 'admin']))
  WITH CHECK (public.has_role(ARRAY['owner', 'manager', 'admin']));

DROP POLICY IF EXISTS "Staff can view discounts" ON public.discounts;
CREATE POLICY "Staff can view discounts" ON public.discounts FOR SELECT TO authenticated USING (public.is_admin());

DROP POLICY IF EXISTS "Admins can manage discounts" ON public.discounts;
CREATE POLICY "Admins can manage discounts" ON public.discounts FOR ALL TO authenticated
  USING (public.has_role(ARRAY['owner', 'manager', 'admin']))
  WITH CHECK (public.has_role(ARRAY['owner', 'manager', 'admin']));

-- Roles & RBAC
DROP POLICY IF EXISTS "Staff can view roles" ON public.roles;
CREATE POLICY "Staff can view roles" ON public.roles FOR SELECT TO authenticated USING (public.is_admin());

DROP POLICY IF EXISTS "Owners and admins can manage roles" ON public.roles;
CREATE POLICY "Owners and admins can manage roles" ON public.roles FOR ALL TO authenticated
  USING (public.has_role(ARRAY['owner', 'admin']))
  WITH CHECK (public.has_role(ARRAY['owner', 'admin']));

-- Shifts & Cash Drawer
DROP POLICY IF EXISTS "Staff can manage cash shifts" ON public.cash_shifts;
CREATE POLICY "Staff can manage cash shifts" ON public.cash_shifts FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "Staff can manage cash drawer movements" ON public.cash_drawer_movements;
CREATE POLICY "Staff can manage cash drawer movements" ON public.cash_drawer_movements FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- Timecards (Staff can view/insert own timecards, Admins/Managers manage all)
DROP POLICY IF EXISTS "Staff can view own or admin timecards" ON public.timecards;
CREATE POLICY "Staff can view own or admin timecards" ON public.timecards FOR SELECT TO authenticated
  USING (
    public.has_role(ARRAY['owner', 'manager', 'admin'])
    OR EXISTS (
      SELECT 1 FROM public.admin_users au
      WHERE au.id = timecards.staff_id
        AND (au.user_id = auth.uid() OR lower(au.email) = lower(auth.jwt()->>'email'))
    )
  );

DROP POLICY IF EXISTS "Staff can clock in and out" ON public.timecards;
CREATE POLICY "Staff can clock in and out" ON public.timecards FOR INSERT TO authenticated
  WITH CHECK (
    public.has_role(ARRAY['owner', 'manager', 'admin'])
    OR EXISTS (
      SELECT 1 FROM public.admin_users au
      WHERE au.id = timecards.staff_id
        AND (au.user_id = auth.uid() OR lower(au.email) = lower(auth.jwt()->>'email'))
    )
  );

DROP POLICY IF EXISTS "Staff can update own or admin timecards" ON public.timecards;
CREATE POLICY "Staff can update own or admin timecards" ON public.timecards FOR UPDATE TO authenticated
  USING (
    public.has_role(ARRAY['owner', 'manager', 'admin'])
    OR EXISTS (
      SELECT 1 FROM public.admin_users au
      WHERE au.id = timecards.staff_id
        AND (au.user_id = auth.uid() OR lower(au.email) = lower(auth.jwt()->>'email'))
    )
  )
  WITH CHECK (
    public.has_role(ARRAY['owner', 'manager', 'admin'])
    OR EXISTS (
      SELECT 1 FROM public.admin_users au
      WHERE au.id = timecards.staff_id
        AND (au.user_id = auth.uid() OR lower(au.email) = lower(auth.jwt()->>'email'))
    )
  );

-- Loyalty
DROP POLICY IF EXISTS "Public can view loyalty config" ON public.loyalty_config;
CREATE POLICY "Public can view loyalty config" ON public.loyalty_config FOR SELECT USING (true);

DROP POLICY IF EXISTS "Admins can manage loyalty config" ON public.loyalty_config;
CREATE POLICY "Admins can manage loyalty config" ON public.loyalty_config FOR ALL TO authenticated
  USING (public.has_role(ARRAY['owner', 'manager', 'admin']))
  WITH CHECK (public.has_role(ARRAY['owner', 'manager', 'admin']));

DROP POLICY IF EXISTS "Staff can manage loyalty transactions" ON public.loyalty_transactions;
CREATE POLICY "Staff can manage loyalty transactions" ON public.loyalty_transactions FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "Users can view own loyalty transactions" ON public.loyalty_transactions;
CREATE POLICY "Users can view own loyalty transactions" ON public.loyalty_transactions FOR SELECT TO authenticated
  USING (customer_id = auth.uid());

-- Inventory Operations (POs, Transfers, Stocktakes)
DROP POLICY IF EXISTS "Admins can manage purchase orders" ON public.purchase_orders;
CREATE POLICY "Admins can manage purchase orders" ON public.purchase_orders FOR ALL TO authenticated
  USING (public.has_role(ARRAY['owner', 'manager', 'admin']))
  WITH CHECK (public.has_role(ARRAY['owner', 'manager', 'admin']));

DROP POLICY IF EXISTS "Admins can manage purchase order items" ON public.purchase_order_items;
CREATE POLICY "Admins can manage purchase order items" ON public.purchase_order_items FOR ALL TO authenticated
  USING (public.has_role(ARRAY['owner', 'manager', 'admin']))
  WITH CHECK (public.has_role(ARRAY['owner', 'manager', 'admin']));

DROP POLICY IF EXISTS "Admins can manage transfer orders" ON public.transfer_orders;
CREATE POLICY "Admins can manage transfer orders" ON public.transfer_orders FOR ALL TO authenticated
  USING (public.has_role(ARRAY['owner', 'manager', 'admin']))
  WITH CHECK (public.has_role(ARRAY['owner', 'manager', 'admin']));

DROP POLICY IF EXISTS "Admins can manage transfer order items" ON public.transfer_order_items;
CREATE POLICY "Admins can manage transfer order items" ON public.transfer_order_items FOR ALL TO authenticated
  USING (public.has_role(ARRAY['owner', 'manager', 'admin']))
  WITH CHECK (public.has_role(ARRAY['owner', 'manager', 'admin']));

DROP POLICY IF EXISTS "Admins can manage stocktakes" ON public.stocktakes;
CREATE POLICY "Admins can manage stocktakes" ON public.stocktakes FOR ALL TO authenticated
  USING (public.has_role(ARRAY['owner', 'manager', 'admin']))
  WITH CHECK (public.has_role(ARRAY['owner', 'manager', 'admin']));

DROP POLICY IF EXISTS "Admins can manage stocktake items" ON public.stocktake_items;
CREATE POLICY "Admins can manage stocktake items" ON public.stocktake_items FOR ALL TO authenticated
  USING (public.has_role(ARRAY['owner', 'manager', 'admin']))
  WITH CHECK (public.has_role(ARRAY['owner', 'manager', 'admin']));

-- API Access Tokens (Owner / Admin only)
DROP POLICY IF EXISTS "Owners and admins can manage api tokens" ON public.api_tokens;
CREATE POLICY "Owners and admins can manage api tokens" ON public.api_tokens FOR ALL TO authenticated
  USING (public.has_role(ARRAY['owner', 'admin']))
  WITH CHECK (public.has_role(ARRAY['owner', 'admin']));

COMMIT;

NOTIFY pgrst, 'reload schema';
