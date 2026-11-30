-- =============================================================================
-- MIGRATION: 20261130010000_phase1_rbac_delivery_customer_foundation.sql
-- DESCRIPTION: Phase 1 Zero-Glitch Database & Security Foundation
--   1. Per-role & per-user live section_toggles JSONB (Cashier, Waiter,
--      Delivery Partner, Kitchen, Data/Stock User)
--   2. Default Delivery Partner auto-routing (no Accept/Reject button flow),
--      delivery progress milestones & rider COD handover settlement
--   3. Customer Profile editable fields, multi-address book support,
--      auth linkage, last_login_at & privacy_prefs JSONB
--   4. Hardened RLS & SECURITY DEFINER RPCs
-- =============================================================================

BEGIN;

-- =============================================================================
-- 1. GRANULAR SECTION TOGGLES & EXPANDED ROLES (public.roles, public.admin_users)
-- =============================================================================

ALTER TABLE public.roles
  ADD COLUMN IF NOT EXISTS section_toggles JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.admin_users
  ADD COLUMN IF NOT EXISTS section_overrides JSONB NOT NULL DEFAULT '{}'::jsonb;

-- Seed Kitchen and Data / Stock User system roles if missing
INSERT INTO public.roles (name, is_system, pos_permissions, backoffice_permissions)
VALUES
  (
    'Kitchen',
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
    'Data / Stock User',
    true,
    '{
      "accept_payments": false,
      "apply_restricted_discounts": false,
      "change_taxes": false,
      "open_cash_drawer_no_sale": false,
      "view_all_receipts": false,
      "perform_refunds": false,
      "reprint_resend_receipts": false,
      "manage_items": true,
      "view_item_cost": true,
      "change_settings": false,
      "access_live_chat": false
    }'::jsonb,
    '{
      "view_sales_reports": false,
      "cancel_receipts": false,
      "manage_items": true,
      "view_item_cost": true,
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

-- Backfill canonical section_toggles defaults for system roles when empty
UPDATE public.roles
SET section_toggles = '{
  "admin.full_control": true,
  "cashier.pos_billing": true,
  "cashier.daily_data_only": false,
  "cashier.full_sales": true,
  "cashier.online_orders": true,
  "cashier.tables": true,
  "cashier.delivery_dispatch": true,
  "cashier.stock_view": true,
  "cashier.void_discount": true
}'::jsonb,
updated_at = now()
WHERE name IN ('Owner', 'Administrator', 'Manager')
  AND section_toggles = '{}'::jsonb;

UPDATE public.roles
SET section_toggles = '{
  "cashier.pos_billing": true,
  "cashier.daily_data_only": true,
  "cashier.full_sales": false,
  "cashier.online_orders": true,
  "cashier.tables": true,
  "cashier.delivery_dispatch": true,
  "cashier.stock_view": false,
  "cashier.void_discount": false
}'::jsonb,
updated_at = now()
WHERE name = 'Cashier'
  AND section_toggles = '{}'::jsonb;

UPDATE public.roles
SET section_toggles = '{
  "waiter.floor_plan": true,
  "waiter.take_order": true,
  "waiter.alerts": true,
  "waiter.bill_request": true,
  "waiter.table_transfer": false
}'::jsonb,
updated_at = now()
WHERE name = 'Waiter'
  AND section_toggles = '{}'::jsonb;

UPDATE public.roles
SET section_toggles = '{
  "delivery.order_queue": true,
  "delivery.live_map": true,
  "delivery.payment_collect": true,
  "delivery.history_handover": true
}'::jsonb,
updated_at = now()
WHERE name = 'Delivery Partner'
  AND section_toggles = '{}'::jsonb;

UPDATE public.roles
SET section_toggles = '{
  "kitchen.kds_queue": true,
  "kitchen.oos_toggle": false
}'::jsonb,
updated_at = now()
WHERE name = 'Kitchen'
  AND section_toggles = '{}'::jsonb;

UPDATE public.roles
SET section_toggles = '{
  "data_user.inventory": true,
  "data_user.menu_edit": true,
  "data_user.finance": false
}'::jsonb,
updated_at = now()
WHERE name = 'Data / Stock User'
  AND section_toggles = '{}'::jsonb;

-- Backfill role_id for kitchen & data_user staff members
UPDATE public.admin_users au
SET role_id = r.id
FROM public.roles r
WHERE (lower(au.role) LIKE '%kitchen%' OR lower(au.role) LIKE '%chef%' OR lower(au.role) LIKE '%cook%')
  AND r.name = 'Kitchen';

UPDATE public.admin_users au
SET role_id = r.id
FROM public.roles r
WHERE (lower(au.role) LIKE '%data%' OR lower(au.role) LIKE '%stock%' OR lower(au.role) LIKE '%inventory%')
  AND r.name = 'Data / Stock User';

-- Upgrade is_admin() to include all active staff portal roles while blocking deactivated accounts
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_email text := auth.jwt()->>'email';
BEGIN
  IF v_uid IS NULL THEN
    RETURN FALSE;
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM public.admin_users
    WHERE (user_id = v_uid OR lower(email) = lower(v_email))
      AND COALESCE(is_active, true) = true
      AND lower(COALESCE(role, 'admin')) IN (
        'owner', 'manager', 'cashier', 'kitchen', 'waiter', 'captain',
        'delivery', 'delivery partner', 'rider', 'data_user', 'stock_user', 'admin', 'administrator'
      )
  );
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '';

REVOKE EXECUTE ON FUNCTION public.is_admin() FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated;

-- Upgrade has_role() to respect is_active = true
CREATE OR REPLACE FUNCTION public.has_role(required_roles text[])
RETURNS BOOLEAN AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_email text := auth.jwt()->>'email';
  v_role text;
BEGIN
  IF v_uid IS NULL THEN
    RETURN FALSE;
  END IF;
  SELECT lower(role) INTO v_role
  FROM public.admin_users
  WHERE (user_id = v_uid OR lower(email) = lower(v_email))
    AND COALESCE(is_active, true) = true
  LIMIT 1;

  IF v_role IS NULL THEN
    RETURN FALSE;
  END IF;

  IF v_role = 'owner' THEN
    RETURN TRUE;
  END IF;

  IF v_role = 'administrator' THEN
    v_role := 'admin';
  ELSIF v_role IN ('delivery partner', 'rider') THEN
    v_role := 'delivery';
  ELSIF v_role = 'captain' THEN
    v_role := 'waiter';
  ELSIF v_role IN ('stock_user', 'data / stock user') THEN
    v_role := 'data_user';
  END IF;

  RETURN v_role = ANY(required_roles);
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '';

REVOKE EXECUTE ON FUNCTION public.has_role(text[]) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.has_role(text[]) TO authenticated;

-- Upgrade verify_staff_pin RPC to return merged section_toggles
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
    COALESCE(r.backoffice_permissions, '{}'::jsonb) AS backoffice_permissions,
    (COALESCE(r.section_toggles, '{}'::jsonb) || COALESCE(au.section_overrides, '{}'::jsonb)) AS section_toggles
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
    'backoffice_permissions', v_staff.backoffice_permissions,
    'section_toggles', v_staff.section_toggles
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.verify_staff_pin(text, uuid) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.verify_staff_pin(text, uuid) TO authenticated, service_role;

-- =============================================================================
-- 2. DEFAULT DELIVERY PARTNER AUTO-ROUTING & ORDER DELIVERY TRACKING
-- =============================================================================

ALTER TABLE public.store_settings
  ADD COLUMN IF NOT EXISTS default_delivery_partner_id UUID REFERENCES public.admin_users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS google_maps_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS google_maps_public_key TEXT DEFAULT '';

ALTER TABLE public.printer_settings
  ADD COLUMN IF NOT EXISTS default_delivery_partner_id UUID REFERENCES public.admin_users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS google_maps_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS google_maps_public_key TEXT DEFAULT '';

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS assigned_delivery_partner_id UUID REFERENCES public.admin_users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS delivery_status TEXT DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS delivery_assigned_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS delivery_picked_up_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS delivery_delivered_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS delivery_collected_amount NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
  ADD COLUMN IF NOT EXISTS delivery_payment_mode TEXT DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS delivery_settled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS delivery_settled_by UUID REFERENCES public.admin_users(id) ON DELETE SET NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'orders_delivery_status_check'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_delivery_status_check
      CHECK (delivery_status IS NULL OR delivery_status IN ('assigned', 'picked_up', 'out_for_delivery', 'delivered'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'orders_delivery_collected_amount_check'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_delivery_collected_amount_check
      CHECK (delivery_collected_amount >= 0);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_orders_assigned_delivery_partner
  ON public.orders(assigned_delivery_partner_id, status, created_at DESC)
  WHERE assigned_delivery_partner_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_orders_delivery_unsettled
  ON public.orders(assigned_delivery_partner_id, delivery_settled_at)
  WHERE assigned_delivery_partner_id IS NOT NULL AND delivery_settled_at IS NULL;

-- Auto-assign Default Delivery Partner on delivery orders (No Accept/Reject friction)
CREATE OR REPLACE FUNCTION public.tr_auto_assign_default_delivery_partner()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_default_rider UUID;
BEGIN
  IF NEW.order_type = 'delivery'
     AND NEW.assigned_delivery_partner_id IS NULL
     AND COALESCE(NEW.status, 'pending') NOT IN ('cancelled') THEN

    -- 1. Check store_settings for matching store or primary store
    IF NEW.store_id IS NOT NULL THEN
      SELECT ss.default_delivery_partner_id INTO v_default_rider
      FROM public.store_settings ss
      JOIN public.admin_users au ON au.id = ss.default_delivery_partner_id AND au.is_active = true
      WHERE ss.store_id = NEW.store_id
      LIMIT 1;
    END IF;

    IF v_default_rider IS NULL THEN
      SELECT ss.default_delivery_partner_id INTO v_default_rider
      FROM public.store_settings ss
      JOIN public.admin_users au ON au.id = ss.default_delivery_partner_id AND au.is_active = true
      WHERE ss.default_delivery_partner_id IS NOT NULL
      LIMIT 1;
    END IF;

    -- 2. Fallback to printer_settings ('default')
    IF v_default_rider IS NULL THEN
      SELECT ps.default_delivery_partner_id INTO v_default_rider
      FROM public.printer_settings ps
      JOIN public.admin_users au ON au.id = ps.default_delivery_partner_id AND au.is_active = true
      WHERE ps.default_delivery_partner_id IS NOT NULL
      LIMIT 1;
    END IF;

    IF v_default_rider IS NOT NULL THEN
      NEW.assigned_delivery_partner_id := v_default_rider;
      NEW.delivery_status := COALESCE(NEW.delivery_status, 'assigned');
      NEW.delivery_assigned_at := COALESCE(NEW.delivery_assigned_at, now());
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.tr_auto_assign_default_delivery_partner() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS tr_orders_auto_assign_default_rider ON public.orders;
CREATE TRIGGER tr_orders_auto_assign_default_rider
  BEFORE INSERT OR UPDATE OF order_type, status ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.tr_auto_assign_default_delivery_partner();

-- Atomic Delivery Progress RPC (No Accept/Reject — strictly picked_up -> out_for_delivery -> delivered)
CREATE OR REPLACE FUNCTION public.update_delivery_order_progress(
  p_order_id uuid,
  p_delivery_status text,
  p_notes text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_clean_status text := lower(trim(COALESCE(p_delivery_status, '')));
  v_order public.orders%ROWTYPE;
BEGIN
  IF auth.role() = 'authenticated' AND NOT public.has_role(ARRAY['owner', 'admin', 'manager', 'cashier', 'delivery']) THEN
    RAISE EXCEPTION 'FORBIDDEN: Unauthorized role for delivery progress update';
  END IF;

  IF v_clean_status NOT IN ('picked_up', 'out_for_delivery', 'delivered') THEN
    RAISE EXCEPTION 'INVALID_DELIVERY_STATUS: Only picked_up, out_for_delivery, or delivered milestones are permitted';
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND: Order does not exist';
  END IF;

  IF v_order.status = 'cancelled' THEN
    RAISE EXCEPTION 'ORDER_CANCELLED: Cannot update delivery status of a cancelled order';
  END IF;

  UPDATE public.orders
  SET
    delivery_status = v_clean_status,
    delivery_picked_up_at = CASE
      WHEN v_clean_status IN ('picked_up', 'out_for_delivery', 'delivered') THEN COALESCE(delivery_picked_up_at, now())
      ELSE delivery_picked_up_at
    END,
    delivery_delivered_at = CASE
      WHEN v_clean_status = 'delivered' THEN COALESCE(delivery_delivered_at, now())
      ELSE delivery_delivered_at
    END,
    status = CASE
      WHEN v_clean_status = 'delivered' THEN 'delivered'
      ELSE status
    END,
    delivery_notes = CASE
      WHEN p_notes IS NOT NULL AND trim(p_notes) <> '' THEN trim(p_notes)
      ELSE delivery_notes
    END,
    updated_at = now()
  WHERE id = p_order_id
  RETURNING * INTO v_order;

  RETURN jsonb_build_object(
    'success', true,
    'order_id', v_order.id,
    'status', v_order.status,
    'delivery_status', v_order.delivery_status,
    'delivery_picked_up_at', v_order.delivery_picked_up_at,
    'delivery_delivered_at', v_order.delivery_delivered_at
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.update_delivery_order_progress(uuid, text, text) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.update_delivery_order_progress(uuid, text, text) TO authenticated, service_role;

-- Atomic Rider Cash Handover Settlement RPC
CREATE OR REPLACE FUNCTION public.settle_rider_handover_atomic(
  p_rider_id uuid,
  p_settled_by uuid DEFAULT NULL,
  p_notes text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count integer := 0;
  v_total numeric(10, 2) := 0.00;
BEGIN
  IF auth.role() = 'authenticated' AND NOT public.has_role(ARRAY['owner', 'admin', 'manager', 'cashier']) THEN
    RAISE EXCEPTION 'FORBIDDEN: Only Admin, Manager, Owner, or authorized Cashier can settle rider handover';
  END IF;

  WITH settled AS (
    UPDATE public.orders
    SET
      delivery_settled_at = now(),
      delivery_settled_by = p_settled_by,
      updated_at = now()
    WHERE assigned_delivery_partner_id = p_rider_id
      AND delivery_settled_at IS NULL
      AND status = 'delivered'
      AND (delivery_collected_amount > 0 OR payment_method = 'cash')
    RETURNING id, CASE WHEN delivery_collected_amount > 0 THEN delivery_collected_amount ELSE total_amount END AS amt
  )
  SELECT COUNT(*), COALESCE(SUM(amt), 0.00)
  INTO v_count, v_total
  FROM settled;

  RETURN jsonb_build_object(
    'success', true,
    'rider_id', p_rider_id,
    'settled_orders_count', v_count,
    'settled_amount', v_total,
    'settled_at', now()
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.settle_rider_handover_atomic(uuid, uuid, text) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.settle_rider_handover_atomic(uuid, uuid, text) TO authenticated, service_role;

-- =============================================================================
-- 3. CUSTOMER ACCOUNT EDITABLE PROFILE, ADDRESSES & PRIVACY PREFERENCES
-- =============================================================================

ALTER TABLE public.customer_profiles
  ADD COLUMN IF NOT EXISTS auth_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS auth_provider TEXT DEFAULT 'phone',
  ADD COLUMN IF NOT EXISTS default_address_id TEXT DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS privacy_prefs JSONB NOT NULL DEFAULT '{"save_addresses": true, "order_updates": true, "promo_offers": false, "share_live_location": true}'::jsonb;

CREATE INDEX IF NOT EXISTS idx_customer_profiles_email
  ON public.customer_profiles(lower(email))
  WHERE email IS NOT NULL AND email <> '';

CREATE INDEX IF NOT EXISTS idx_customer_profiles_auth_user_id
  ON public.customer_profiles(auth_user_id)
  WHERE auth_user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_customer_profiles_last_login
  ON public.customer_profiles(last_login_at DESC)
  WHERE last_login_at IS NOT NULL;

-- Harden customer_profiles RLS so authenticated customers can manage own profile via id, auth_user_id, or verified JWT email
DROP POLICY IF EXISTS "Users can view own profile" ON public.customer_profiles;
CREATE POLICY "Users can view own profile" ON public.customer_profiles
  FOR SELECT TO authenticated
  USING (
    id = auth.uid()
    OR auth_user_id = auth.uid()
    OR (email IS NOT NULL AND lower(email) = lower(auth.jwt()->>'email'))
  );

DROP POLICY IF EXISTS "Users can insert own profile" ON public.customer_profiles;
CREATE POLICY "Users can insert own profile" ON public.customer_profiles
  FOR INSERT TO authenticated
  WITH CHECK (
    id = auth.uid()
    OR auth_user_id = auth.uid()
    OR (email IS NOT NULL AND lower(email) = lower(auth.jwt()->>'email'))
  );

DROP POLICY IF EXISTS "Users can update own profile" ON public.customer_profiles;
CREATE POLICY "Users can update own profile" ON public.customer_profiles
  FOR UPDATE TO authenticated
  USING (
    id = auth.uid()
    OR auth_user_id = auth.uid()
    OR (email IS NOT NULL AND lower(email) = lower(auth.jwt()->>'email'))
  )
  WITH CHECK (
    id = auth.uid()
    OR auth_user_id = auth.uid()
    OR (email IS NOT NULL AND lower(email) = lower(auth.jwt()->>'email'))
  );

COMMIT;

NOTIFY pgrst, 'reload schema';
