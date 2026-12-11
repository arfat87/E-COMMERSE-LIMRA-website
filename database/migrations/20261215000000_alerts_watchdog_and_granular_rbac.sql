-- =============================================================================
-- MIGRATION: 20261215000000_alerts_watchdog_and_granular_rbac.sql
-- DESCRIPTION: Phase 2 — Server-Side Alerts, Unaccepted Order Watchdog,
--              Low-Stock Alert Tracking, Push Subscriptions & 16 Granular
--              Cashier RBAC Toggles + Discount Cap Guardrail
-- NOTES:
--   * 100% idempotent (safe to re-run multiple times).
--   * Backward-compatible with store_settings, printer_settings, orders,
--     stock_items (min_qty & min_stock), and roles.
-- =============================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- =============================================================================
-- 1. ALERT & STORE ONLINE-ACCEPTANCE SETTINGS (store_settings + printer_settings)
-- =============================================================================

-- Ensure base store_settings and pos_devices tables exist if enterprise migration hasn't run yet
CREATE TABLE IF NOT EXISTS public.store_settings (
  store_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.pos_devices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id UUID,
  device_name TEXT NOT NULL,
  activation_code TEXT UNIQUE NOT NULL,
  is_activated BOOLEAN NOT NULL DEFAULT false,
  printer_config JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_seen_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.store_settings
  ADD COLUMN IF NOT EXISTS admin_alert_emails TEXT[] NOT NULL DEFAULT ARRAY['limrarestaurant99@gmail.com']::text[],
  ADD COLUMN IF NOT EXISTS notify_on_new_online_order BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS unaccepted_order_alert_minutes INT NOT NULL DEFAULT 3,
  ADD COLUMN IF NOT EXISTS unaccepted_order_critical_minutes INT NOT NULL DEFAULT 7,
  ADD COLUMN IF NOT EXISTS notify_on_low_stock BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS low_stock_alert_cooldown_hours INT NOT NULL DEFAULT 12,
  ADD COLUMN IF NOT EXISTS daily_digest_enabled BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS daily_digest_time TEXT NOT NULL DEFAULT '09:00',
  ADD COLUMN IF NOT EXISTS store_accepting_online_orders BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS delivery_pricing JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS website_media JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.printer_settings
  ADD COLUMN IF NOT EXISTS admin_alert_emails TEXT[] NOT NULL DEFAULT ARRAY['limrarestaurant99@gmail.com']::text[],
  ADD COLUMN IF NOT EXISTS notify_on_new_online_order BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS unaccepted_order_alert_minutes INT NOT NULL DEFAULT 3,
  ADD COLUMN IF NOT EXISTS unaccepted_order_critical_minutes INT NOT NULL DEFAULT 7,
  ADD COLUMN IF NOT EXISTS notify_on_low_stock BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS low_stock_alert_cooldown_hours INT NOT NULL DEFAULT 12,
  ADD COLUMN IF NOT EXISTS daily_digest_enabled BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS daily_digest_time TEXT NOT NULL DEFAULT '09:00',
  ADD COLUMN IF NOT EXISTS store_accepting_online_orders BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS delivery_pricing JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS website_media JSONB NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'store_settings_unaccepted_alert_mins_check'
      AND conrelid = 'public.store_settings'::regclass
  ) THEN
    ALTER TABLE public.store_settings
      ADD CONSTRAINT store_settings_unaccepted_alert_mins_check
      CHECK (unaccepted_order_alert_minutes >= 1 AND unaccepted_order_alert_minutes <= 120);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'store_settings_unaccepted_critical_mins_check'
      AND conrelid = 'public.store_settings'::regclass
  ) THEN
    ALTER TABLE public.store_settings
      ADD CONSTRAINT store_settings_unaccepted_critical_mins_check
      CHECK (unaccepted_order_critical_minutes >= 1 AND unaccepted_order_critical_minutes <= 240);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'store_settings_low_stock_cooldown_check'
      AND conrelid = 'public.store_settings'::regclass
  ) THEN
    ALTER TABLE public.store_settings
      ADD CONSTRAINT store_settings_low_stock_cooldown_check
      CHECK (low_stock_alert_cooldown_hours >= 1 AND low_stock_alert_cooldown_hours <= 168);
  END IF;
END $$;

-- =============================================================================
-- 2. ORDERS ACCEPTANCE & ESCALATION TRACKING COLUMNS
-- =============================================================================

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS accepted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS alert_sent_count INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_alert_sent_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS distance_km NUMERIC(8, 2),
  ADD COLUMN IF NOT EXISTS late_night_fee NUMERIC(10, 2) NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'orders_alert_sent_count_check'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_alert_sent_count_check
      CHECK (alert_sent_count >= 0);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_orders_pending_watchdog
  ON public.orders(status, created_at DESC)
  WHERE status = 'pending';

-- =============================================================================
-- 3. STOCK ITEMS MIN-STOCK THRESHOLD & LOW-STOCK ALERT COOLDOWN
-- =============================================================================

ALTER TABLE public.stock_items
  ADD COLUMN IF NOT EXISTS min_stock NUMERIC NOT NULL DEFAULT 5,
  ADD COLUMN IF NOT EXISTS last_low_stock_alert_at TIMESTAMPTZ;

-- Sync min_stock from legacy min_qty column if present
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'stock_items'
      AND column_name = 'min_qty'
  ) THEN
    UPDATE public.stock_items
    SET min_stock = COALESCE(min_qty, 5)
    WHERE min_qty IS NOT NULL
      AND min_stock = 5
      AND min_qty <> 5;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_stock_items_low_stock_alert
  ON public.stock_items(qty, min_stock, last_low_stock_alert_at);

-- =============================================================================
-- 4. NOTIFICATION LOGS TABLE (AUDIT & ANTI-SPAM TRAIL)
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.notification_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type TEXT NOT NULL CHECK (
    event_type IN (
      'new_order',
      'unaccepted_escalation',
      'unaccepted_critical',
      'low_stock',
      'out_of_stock',
      'daily_digest',
      'test'
    )
  ),
  channel TEXT NOT NULL DEFAULT 'email' CHECK (
    channel IN ('email', 'web_push', 'whatsapp', 'webhook')
  ),
  recipient TEXT NOT NULL,
  subject TEXT DEFAULT '',
  reference_id TEXT,
  status TEXT NOT NULL DEFAULT 'sent' CHECK (
    status IN ('sent', 'failed', 'skipped', 'simulated')
  ),
  provider TEXT DEFAULT 'resend',
  provider_response JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_notification_logs_created_at
  ON public.notification_logs(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_notification_logs_event_ref
  ON public.notification_logs(event_type, reference_id, created_at DESC)
  WHERE reference_id IS NOT NULL;

ALTER TABLE public.notification_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Staff can view notification_logs" ON public.notification_logs;
CREATE POLICY "Staff can view notification_logs"
  ON public.notification_logs
  FOR SELECT
  TO authenticated
  USING (public.is_admin());

DROP POLICY IF EXISTS "Admins can manage notification_logs" ON public.notification_logs;
CREATE POLICY "Admins can manage notification_logs"
  ON public.notification_logs
  FOR ALL
  TO authenticated
  USING (public.has_role(ARRAY['owner', 'admin', 'manager']))
  WITH CHECK (public.has_role(ARRAY['owner', 'admin', 'manager']));

-- =============================================================================
-- 5. PUSH SUBSCRIPTIONS TABLE (PWA / MOBILE / DESKTOP OWNER ALERTS)
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  staff_id UUID REFERENCES public.admin_users(id) ON DELETE CASCADE,
  store_id UUID,
  endpoint TEXT UNIQUE NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  device_label TEXT DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT true,
  last_used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_active
  ON public.push_subscriptions(is_active, store_id)
  WHERE is_active = true;

ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Staff can manage push_subscriptions" ON public.push_subscriptions;
CREATE POLICY "Staff can manage push_subscriptions"
  ON public.push_subscriptions
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- =============================================================================
-- 6. EXPANDED 16 GRANULAR CASHIER TOGGLES & MAX DISCOUNT GUARDRAIL (public.roles)
-- =============================================================================

ALTER TABLE public.admin_users
  ADD COLUMN IF NOT EXISTS max_discount_pct NUMERIC(5, 2);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'roles'
  ) THEN
    ALTER TABLE public.roles
      ADD COLUMN IF NOT EXISTS max_discount_pct NUMERIC(5, 2) NOT NULL DEFAULT 5.00;

    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = 'roles_max_discount_pct_check'
        AND conrelid = 'public.roles'::regclass
    ) THEN
      ALTER TABLE public.roles
        ADD CONSTRAINT roles_max_discount_pct_check
        CHECK (max_discount_pct >= 0 AND max_discount_pct <= 100);
    END IF;

    -- Merge full Cashier toggles (including item_report, show_total_sales & sales_days_limit) into Owner / Administrator / Manager
    UPDATE public.roles
    SET
      section_toggles = '{
        "admin.full_control": true,
        "cashier.pos_billing": true,
        "cashier.hold_orders": true,
        "cashier.kot_print": true,
        "cashier.online_orders": true,
        "cashier.tables": true,
        "cashier.delivery_dispatch": true,
        "cashier.daily_data_only": false,
        "cashier.full_sales": true,
        "cashier.shift_management": true,
        "cashier.stock_view": true,
        "cashier.stock_in_out": true,
        "cashier.void_discount": true,
        "cashier.refund_closed": true,
        "cashier.reprint_bill": true,
        "cashier.edit_item_price": true,
        "cashier.customer_lookup": true,
        "cashier.item_report": true,
        "cashier.show_total_sales": true,
        "cashier.sales_days_limit": 0,
        "cashier.max_discount_pct": 100
      }'::jsonb || COALESCE(section_toggles, '{}'::jsonb),
      max_discount_pct = 100.00,
      updated_at = now()
    WHERE name IN ('Owner', 'Administrator', 'Manager');

    -- Merge granular Cashier toggle keys (including item_report, show_total_sales & sales_days_limit) into Cashier role (defaults || existing to preserve prior edits)
    UPDATE public.roles
    SET
      section_toggles = '{
        "cashier.pos_billing": true,
        "cashier.hold_orders": true,
        "cashier.kot_print": true,
        "cashier.online_orders": true,
        "cashier.tables": true,
        "cashier.delivery_dispatch": true,
        "cashier.daily_data_only": true,
        "cashier.full_sales": false,
        "cashier.shift_management": true,
        "cashier.stock_view": true,
        "cashier.stock_in_out": false,
        "cashier.void_discount": false,
        "cashier.refund_closed": false,
        "cashier.reprint_bill": true,
        "cashier.edit_item_price": false,
        "cashier.customer_lookup": true,
        "cashier.item_report": true,
        "cashier.show_total_sales": true,
        "cashier.sales_days_limit": 1,
        "cashier.max_discount_pct": 5
      }'::jsonb || COALESCE(section_toggles, '{}'::jsonb),
      max_discount_pct = COALESCE(NULLIF(max_discount_pct, 0), 5.00),
      updated_at = now()
    WHERE name = 'Cashier';
  END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
