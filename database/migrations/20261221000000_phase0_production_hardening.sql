-- =============================================================================
-- MIGRATION: 20261221000000_phase0_production_hardening.sql
-- DESCRIPTION: Phase 0 Shared Contracts, Schema Hardening, RLS Lockdown & RPC Auth
-- =============================================================================

BEGIN;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. ORDERS TABLE: ADD STRUCTURED ADDRESS & RIDER NOTES + FIX DELIVERY CHECK
-- ─────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS delivery_address TEXT,
  ADD COLUMN IF NOT EXISTS rider_notes TEXT;

-- Drop any existing delivery_status check constraint and recreate with 'accepted'
DO $$
DECLARE
  v_con record;
BEGIN
  FOR v_con IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.orders'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%delivery_status%'
  LOOP
    EXECUTE format('ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS %I', v_con.conname);
  END LOOP;

  ALTER TABLE public.orders
    ADD CONSTRAINT orders_delivery_status_check
    CHECK (
      delivery_status IS NULL
      OR delivery_status IN ('assigned', 'accepted', 'picked_up', 'out_for_delivery', 'delivered')
    );
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. ENABLE RLS ON sync_queue & LOCK DOWN WIDE-OPEN anon RLS POLICIES
-- ─────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.sync_queue ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins can manage sync queue" ON public.sync_queue;
CREATE POLICY "Admins can manage sync queue"
  ON public.sync_queue
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 2a. public.orders: Remove wide-open anon read/update; scope to owner/staff
DROP POLICY IF EXISTS "Public can view orders" ON public.orders;
DROP POLICY IF EXISTS "Public can update orders" ON public.orders;
DROP POLICY IF EXISTS "Public can create orders" ON public.orders;
DROP POLICY IF EXISTS "Users can view own orders" ON public.orders;
DROP POLICY IF EXISTS "Staff can manage orders" ON public.orders;

CREATE POLICY "Users can view own orders"
  ON public.orders
  FOR SELECT
  TO authenticated
  USING (user_id = auth.uid() OR public.is_admin());

CREATE POLICY "Staff can manage orders"
  ON public.orders
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 2b. public.order_items: Remove wide-open anon ALL; scope to own orders / staff
DROP POLICY IF EXISTS "Public can manage order items" ON public.order_items;
DROP POLICY IF EXISTS "Users can view own order items" ON public.order_items;
DROP POLICY IF EXISTS "Staff can manage order items" ON public.order_items;

CREATE POLICY "Users can view own order items"
  ON public.order_items
  FOR SELECT
  TO authenticated
  USING (
    public.is_admin()
    OR EXISTS (
      SELECT 1 FROM public.orders o
      WHERE o.id = order_id AND o.user_id = auth.uid()
    )
  );

CREATE POLICY "Staff can manage order items"
  ON public.order_items
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 2c. public.notifications: Remove wide-open anon ALL; scope to own user / staff
DROP POLICY IF EXISTS "Public can manage notifications" ON public.notifications;
DROP POLICY IF EXISTS "Users can view own notifications" ON public.notifications;
DROP POLICY IF EXISTS "Users can update own notifications" ON public.notifications;
DROP POLICY IF EXISTS "Staff can manage notifications" ON public.notifications;

CREATE POLICY "Users can view own notifications"
  ON public.notifications
  FOR SELECT
  TO authenticated
  USING (user_id = auth.uid() OR public.is_admin());

CREATE POLICY "Users can update own notifications"
  ON public.notifications
  FOR UPDATE
  TO authenticated
  USING (user_id = auth.uid() OR public.is_admin())
  WITH CHECK (user_id = auth.uid() OR public.is_admin());

CREATE POLICY "Staff can manage notifications"
  ON public.notifications
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 2d. public.payment_history: Restrict to authenticated staff only
DROP POLICY IF EXISTS "POS can insert payment history" ON public.payment_history;
DROP POLICY IF EXISTS "Public can view payment history" ON public.payment_history;
DROP POLICY IF EXISTS "Staff can view payment history" ON public.payment_history;
DROP POLICY IF EXISTS "Staff can insert payment history" ON public.payment_history;

CREATE POLICY "Staff can view payment history"
  ON public.payment_history
  FOR SELECT
  TO authenticated
  USING (public.has_role(ARRAY['owner', 'admin', 'manager', 'cashier']));

CREATE POLICY "Staff can insert payment history"
  ON public.payment_history
  FOR INSERT
  TO authenticated
  WITH CHECK (public.has_role(ARRAY['owner', 'admin', 'manager', 'cashier']));

-- 2e. public.coupons: Remove anon UPDATE; allow read-only SELECT of active coupons
DROP POLICY IF EXISTS "Public can increment coupon usage" ON public.coupons;
DROP POLICY IF EXISTS "Public can view active coupons" ON public.coupons;
DROP POLICY IF EXISTS "Admins can manage coupons" ON public.coupons;

CREATE POLICY "Public can view active coupons"
  ON public.coupons
  FOR SELECT
  TO anon, authenticated
  USING (active = true);

CREATE POLICY "Admins can manage coupons"
  ON public.coupons
  FOR ALL
  TO authenticated
  USING (public.has_role(ARRAY['owner', 'admin', 'manager']))
  WITH CHECK (public.has_role(ARRAY['owner', 'admin', 'manager']));

-- 2f. public.printer_settings: Block anon read of secrets (alert emails, UPI, maps key)
DROP POLICY IF EXISTS "Public can view printer settings" ON public.printer_settings;
DROP POLICY IF EXISTS "Staff can view printer settings" ON public.printer_settings;
DROP POLICY IF EXISTS "Admins can manage printer settings" ON public.printer_settings;

CREATE POLICY "Staff can view printer settings"
  ON public.printer_settings
  FOR SELECT
  TO authenticated
  USING (public.is_admin());

CREATE POLICY "Admins can manage printer settings"
  ON public.printer_settings
  FOR ALL
  TO authenticated
  USING (public.has_role(ARRAY['owner', 'admin', 'manager']))
  WITH CHECK (public.has_role(ARRAY['owner', 'admin', 'manager']));

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. LOCK DOWN SECURITY DEFINER RPCS (REVOKE anon + REQUIRE auth.uid() & ROLE)
-- ─────────────────────────────────────────────────────────────────────────────

-- 3a. Revoke anon/authenticated execute on forged-UTR vector verify_upi_payment
REVOKE ALL ON FUNCTION public.verify_upi_payment(numeric, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_upi_payment(numeric, text, text) TO service_role;

-- 3b. deduct_order_inventory_atomic: Require service_role or authorized staff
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
  v_stk public.stock_items%ROWTYPE;
  v_deducted_count integer := 0;
  v_already_logged boolean := false;
BEGIN
  IF auth.role() <> 'service_role'
     AND (auth.uid() IS NULL OR NOT public.has_role(ARRAY['owner', 'admin', 'manager', 'cashier'])) THEN
    RAISE EXCEPTION 'FORBIDDEN: Authorized staff credentials required to deduct inventory';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.stock_logs
    WHERE action = 'ORDER_DEDUCT'
      AND details ILIKE '%Order #' || p_order_number || '%'
  ) INTO v_already_logged;

  IF v_already_logged THEN
    RETURN jsonb_build_object(
      'success', true,
      'already_deducted', true,
      'message', 'Inventory was already deducted for Order #' || p_order_number
    );
  END IF;

  IF p_items IS NULL OR jsonb_array_length(p_items) = 0 THEN
    RETURN jsonb_build_object('success', true, 'deducted_count', 0);
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items)
  LOOP
    v_qty := GREATEST(1, COALESCE((v_item->>'quantity')::numeric, (v_item->>'qty')::numeric, 1));
    v_name := trim(COALESCE(v_item->>'name', v_item->>'item_name', ''));

    IF v_name <> '' THEN
      SELECT * INTO v_stk
      FROM public.stock_items
      WHERE lower(trim(name)) = lower(v_name)
      FOR UPDATE;

      IF FOUND THEN
        UPDATE public.stock_items
        SET qty = GREATEST(0, (COALESCE(qty, 0) - v_qty)),
            updated_at = now()
        WHERE id = v_stk.id;

        INSERT INTO public.stock_logs (id, action, details, created_at)
        VALUES (
          gen_random_uuid(),
          'ORDER_DEDUCT',
          'Deducted ' || v_qty || ' for Order #' || p_order_number || ' (' || v_name || ')',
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

REVOKE ALL ON FUNCTION public.deduct_order_inventory_atomic(uuid, integer, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.deduct_order_inventory_atomic(uuid, integer, jsonb) TO authenticated, service_role;

-- 3c. settle_order_atomic: Require service_role or authorized cashier/admin/manager/owner
CREATE OR REPLACE FUNCTION public.settle_order_atomic(
  p_order_id uuid,
  p_payment_method text DEFAULT 'cash',
  p_notes text DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_prev_pay_status text;
  v_items jsonb;
  v_inv_result jsonb := jsonb_build_object('success', true, 'already_deducted', false, 'deducted_count', 0);
  v_cashier_id uuid := auth.uid();
  v_clean_key text := NULLIF(trim(COALESCE(p_idempotency_key, '')), '');
  v_clean_method text := lower(trim(COALESCE(NULLIF(trim(COALESCE(p_payment_method, '')), ''), 'cash')));
  v_history_inserted boolean := false;
BEGIN
  IF auth.role() <> 'service_role'
     AND (auth.uid() IS NULL OR NOT public.has_role(ARRAY['owner', 'admin', 'manager', 'cashier'])) THEN
    RAISE EXCEPTION 'FORBIDDEN: Authorized staff credentials required to settle orders';
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND: Order % does not exist', p_order_id;
  END IF;

  IF v_order.status = 'cancelled' OR v_order.ticket_status = 'CANCELLED' THEN
    RAISE EXCEPTION 'ORDER_CANCELLED: Order #% is cancelled and cannot be settled.', v_order.order_number;
  END IF;

  IF v_order.ticket_status = 'CLOSED' AND v_order.payment_status = 'paid' THEN
    IF v_clean_key IS NOT NULL AND v_order.idempotency_key = v_clean_key THEN
      RETURN jsonb_build_object(
        'success', true,
        'order_id', v_order.id,
        'order_number', v_order.order_number,
        'status', v_order.status,
        'payment_status', v_order.payment_status,
        'ticket_status', v_order.ticket_status,
        'payment_method', v_order.payment_method,
        'total_amount', v_order.total_amount,
        'settled_at', v_order.settled_at,
        'idempotent_replay', true,
        'message', 'Order already settled',
        'order', row_to_json(v_order)
      );
    ELSE
      RAISE EXCEPTION 'ORDER_ALREADY_SETTLED: Order #% has already been settled and closed by another cashier.', v_order.order_number;
    END IF;
  END IF;

  v_prev_pay_status := COALESCE(v_order.payment_status, 'unpaid');
  IF v_clean_method = 'online' THEN
    v_clean_method := 'upi';
  END IF;

  UPDATE public.orders
  SET status = 'delivered',
      payment_status = 'paid',
      ticket_status = 'CLOSED',
      payment_method = COALESCE(v_clean_method, v_order.payment_method, 'cash'),
      notes = COALESCE(NULLIF(trim(COALESCE(p_notes, '')), ''), v_order.notes),
      idempotency_key = COALESCE(v_clean_key, v_order.idempotency_key),
      settled_at = COALESCE(v_order.settled_at, now()),
      updated_at = now()
  WHERE id = p_order_id
  RETURNING * INTO v_order;

  IF NOT EXISTS (
    SELECT 1 FROM public.payment_history
    WHERE order_id = p_order_id
      AND new_status = 'paid'
  ) THEN
    INSERT INTO public.payment_history (
      order_id, user_id, previous_status, new_status, changed_by, notes, reason, created_at
    )
    VALUES (
      p_order_id,
      v_cashier_id,
      v_prev_pay_status,
      'paid',
      COALESCE(v_cashier_id::text, 'pos_cashier'),
      COALESCE(NULLIF(trim(COALESCE(p_notes, '')), ''), 'POS Final Bill Settlement (' || UPPER(v_order.payment_method) || ')'),
      'POS Final Bill Settlement (' || UPPER(v_order.payment_method) || ')',
      now()
    );
    v_history_inserted := true;
  END IF;

  SELECT jsonb_agg(jsonb_build_object('name', item_name, 'quantity', quantity))
  INTO v_items
  FROM public.order_items
  WHERE order_id = p_order_id;

  IF v_items IS NOT NULL AND jsonb_array_length(v_items) > 0 THEN
    v_inv_result := public.deduct_order_inventory_atomic(p_order_id, v_order.order_number, v_items);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.sync_queue
    WHERE entity_type = 'google_sheet'
      AND entity_id = v_order.id::text
  ) THEN
    INSERT INTO public.sync_queue (entity_type, entity_id, payload, status, created_at, updated_at)
    VALUES (
      'google_sheet',
      v_order.id::text,
      jsonb_build_object(
        'order_id', v_order.id,
        'order_number', v_order.order_number,
        'total_amount', v_order.total_amount,
        'order_type', v_order.order_type,
        'payment_method', v_order.payment_method,
        'table_number', v_order.table_number,
        'customer_name', v_order.customer_name,
        'customer_phone', v_order.customer_phone,
        'settled_at', v_order.settled_at
      ),
      'pending',
      now(),
      now()
    );
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'order_id', v_order.id,
    'order_number', v_order.order_number,
    'status', v_order.status,
    'payment_status', v_order.payment_status,
    'ticket_status', v_order.ticket_status,
    'payment_method', v_order.payment_method,
    'total_amount', v_order.total_amount,
    'settled_at', v_order.settled_at,
    'payment_history_logged', v_history_inserted,
    'inventory_deduction', v_inv_result,
    'idempotent_replay', false,
    'order', row_to_json(v_order)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.settle_order_atomic(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.settle_order_atomic(uuid, text, text, text) TO authenticated, service_role;

-- 3d. transfer_table_session_atomic: Require service_role or authorized staff
CREATE OR REPLACE FUNCTION public.transfer_table_session_atomic(
  p_source_table integer,
  p_target_table integer,
  p_staff_name text DEFAULT NULL,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_id uuid := auth.uid();
  v_actor_email text := '';
  v_actor_role text := 'staff';
  v_source_order_ids uuid[];
  v_target_order_ids uuid[];
  v_source_count integer;
  v_audit_details jsonb;
  v_clean_reason text := NULLIF(trim(COALESCE(p_reason, '')), '');
  v_clean_staff text := NULLIF(trim(COALESCE(p_staff_name, '')), '');
BEGIN
  IF auth.role() <> 'service_role'
     AND (auth.uid() IS NULL OR NOT public.has_role(ARRAY['owner', 'admin', 'manager', 'cashier', 'waiter'])) THEN
    RAISE EXCEPTION 'FORBIDDEN: Authorized staff credentials required to transfer table sessions';
  END IF;

  IF v_actor_id IS NOT NULL THEN
    SELECT email, role INTO v_actor_email, v_actor_role
    FROM public.admin_users
    WHERE user_id = v_actor_id;
  END IF;

  IF v_clean_staff IS NULL THEN
    v_clean_staff := COALESCE(v_actor_email, 'Staff');
  END IF;

  IF p_source_table IS NULL OR p_source_table <= 0 THEN
    RAISE EXCEPTION 'INVALID_SOURCE_TABLE: Source table must be a positive integer.';
  END IF;

  IF p_target_table IS NULL OR p_target_table <= 0 THEN
    RAISE EXCEPTION 'INVALID_TARGET_TABLE: Target table must be a positive integer.';
  END IF;

  IF p_source_table = p_target_table THEN
    RAISE EXCEPTION 'SAME_TABLE: Source and target table cannot be the same (Table %).', p_source_table;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('table_lock_' || LEAST(p_source_table, p_target_table)::text));
  PERFORM pg_advisory_xact_lock(hashtext('table_lock_' || GREATEST(p_source_table, p_target_table)::text));

  SELECT array_agg(id) INTO v_source_order_ids
  FROM public.orders
  WHERE (table_number = p_source_table OR notes ~* ('\[TABLE:\s*' || p_source_table || '\]'))
    AND status NOT IN ('delivered', 'cancelled')
    AND ticket_status NOT IN ('CLOSED', 'CANCELLED', 'BILLED')
  FOR UPDATE;

  v_source_count := COALESCE(array_length(v_source_order_ids, 1), 0);
  IF v_source_count = 0 THEN
    RAISE EXCEPTION 'SOURCE_TABLE_EMPTY: Table % has no active running sessions to transfer.', p_source_table;
  END IF;

  SELECT array_agg(id) INTO v_target_order_ids
  FROM public.orders
  WHERE (table_number = p_target_table OR notes ~* ('\[TABLE:\s*' || p_target_table || '\]'))
    AND status NOT IN ('delivered', 'cancelled')
    AND ticket_status NOT IN ('CLOSED', 'CANCELLED')
  FOR UPDATE;

  IF v_target_order_ids IS NOT NULL AND array_length(v_target_order_ids, 1) > 0 THEN
    RAISE EXCEPTION 'TARGET_TABLE_OCCUPIED: Table % is currently occupied or has an active/billed session. Use Table Swap if both tables have active guests.', p_target_table;
  END IF;

  UPDATE public.orders
  SET table_number = p_target_table,
      notes = regexp_replace(
        regexp_replace(COALESCE(notes, ''), '\[TABLE:\s*' || p_source_table || '\]', '[TABLE: ' || p_target_table || ']', 'gi'),
        '\[TABLE:\s*Table\s*' || p_source_table || '\]',
        '[TABLE: Table ' || p_target_table || ']',
        'gi'
      ) || ' [TRANSFERRED_FROM_TABLE_' || p_source_table || '_BY_' || v_clean_staff || ']',
      updated_at = now()
  WHERE id = ANY(v_source_order_ids);

  v_audit_details := jsonb_build_object(
    'operation', 'TABLE_TRANSFER',
    'source_table', p_source_table,
    'target_table', p_target_table,
    'orders_count', v_source_count,
    'order_ids', v_source_order_ids,
    'reason', v_clean_reason,
    'staff_name', v_clean_staff,
    'actor', jsonb_build_object('id', v_actor_id, 'email', v_actor_email, 'role', v_actor_role),
    'timestamp', now()
  );

  INSERT INTO public.security_audit_logs (user_id, action, result, details, created_at)
  VALUES (v_actor_id, 'TABLE_TRANSFER', 'success', v_audit_details, now());

  RETURN jsonb_build_object(
    'success', true,
    'source_table', p_source_table,
    'target_table', p_target_table,
    'transferred_orders_count', v_source_count,
    'order_ids', v_source_order_ids,
    'staff_name', v_clean_staff,
    'message', format('Table %s successfully transferred to Table %s (%s active tickets moved)', p_source_table, p_target_table, v_source_count)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.transfer_table_session_atomic(integer, integer, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.transfer_table_session_atomic(integer, integer, text, text) TO authenticated, service_role;

-- 3e. swap_table_sessions_atomic: Require service_role or authorized staff
CREATE OR REPLACE FUNCTION public.swap_table_sessions_atomic(
  p_table_a integer,
  p_table_b integer,
  p_staff_name text DEFAULT NULL,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_id uuid := auth.uid();
  v_actor_email text := '';
  v_actor_role text := 'staff';
  v_orders_a uuid[];
  v_orders_b uuid[];
  v_count_a integer;
  v_count_b integer;
  v_audit_details jsonb;
  v_clean_reason text := NULLIF(trim(COALESCE(p_reason, '')), '');
  v_clean_staff text := NULLIF(trim(COALESCE(p_staff_name, '')), '');
BEGIN
  IF auth.role() <> 'service_role'
     AND (auth.uid() IS NULL OR NOT public.has_role(ARRAY['owner', 'admin', 'manager', 'cashier', 'waiter'])) THEN
    RAISE EXCEPTION 'FORBIDDEN: Authorized staff credentials required to swap table sessions';
  END IF;

  IF v_actor_id IS NOT NULL THEN
    SELECT email, role INTO v_actor_email, v_actor_role
    FROM public.admin_users
    WHERE user_id = v_actor_id;
  END IF;

  IF v_clean_staff IS NULL THEN
    v_clean_staff := COALESCE(v_actor_email, 'Staff');
  END IF;

  IF p_table_a IS NULL OR p_table_a <= 0 OR p_table_b IS NULL OR p_table_b <= 0 THEN
    RAISE EXCEPTION 'INVALID_TABLE_NUMBERS: Both table numbers must be positive integers.';
  END IF;

  IF p_table_a = p_table_b THEN
    RAISE EXCEPTION 'SAME_TABLE: Cannot swap Table % with itself.', p_table_a;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('table_lock_' || LEAST(p_table_a, p_table_b)::text));
  PERFORM pg_advisory_xact_lock(hashtext('table_lock_' || GREATEST(p_table_a, p_table_b)::text));

  SELECT array_agg(id) INTO v_orders_a
  FROM public.orders
  WHERE (table_number = p_table_a OR notes ~* ('\[TABLE:\s*' || p_table_a || '\]'))
    AND status NOT IN ('delivered', 'cancelled')
    AND ticket_status NOT IN ('CLOSED', 'CANCELLED')
  FOR UPDATE;

  SELECT array_agg(id) INTO v_orders_b
  FROM public.orders
  WHERE (table_number = p_table_b OR notes ~* ('\[TABLE:\s*' || p_table_b || '\]'))
    AND status NOT IN ('delivered', 'cancelled')
    AND ticket_status NOT IN ('CLOSED', 'CANCELLED')
  FOR UPDATE;

  v_count_a := COALESCE(array_length(v_orders_a, 1), 0);
  v_count_b := COALESCE(array_length(v_orders_b, 1), 0);

  IF v_count_a = 0 AND v_count_b = 0 THEN
    RAISE EXCEPTION 'BOTH_TABLES_EMPTY: Neither Table % nor Table % has active running sessions to swap.', p_table_a, p_table_b;
  END IF;

  UPDATE public.orders
  SET table_number = p_table_a,
      notes = regexp_replace(
        regexp_replace(COALESCE(notes, ''), '\[TABLE:\s*' || p_table_b || '\]', '[TABLE: ' || p_table_a || ']', 'gi'),
        '\[TABLE:\s*Table\s*' || p_table_b || '\]',
        '[TABLE: Table ' || p_table_a || ']',
        'gi'
      ) || ' [SWAPPED_FROM_TABLE_' || p_table_b || '_BY_' || v_clean_staff || ']',
      updated_at = now()
  WHERE id = ANY(v_orders_b);

  UPDATE public.orders
  SET table_number = p_table_b,
      notes = regexp_replace(
        regexp_replace(COALESCE(notes, ''), '\[TABLE:\s*' || p_table_a || '\]', '[TABLE: ' || p_table_b || ']', 'gi'),
        '\[TABLE:\s*Table\s*' || p_table_a || '\]',
        '[TABLE: Table ' || p_table_b || ']',
        'gi'
      ) || ' [SWAPPED_FROM_TABLE_' || p_table_a || '_BY_' || v_clean_staff || ']',
      updated_at = now()
  WHERE id = ANY(v_orders_a);

  v_audit_details := jsonb_build_object(
    'operation', 'TABLE_SWAP',
    'table_a', p_table_a,
    'table_b', p_table_b,
    'table_a_orders_count', v_count_a,
    'table_b_orders_count', v_count_b,
    'table_a_order_ids', v_orders_a,
    'table_b_order_ids', v_orders_b,
    'reason', v_clean_reason,
    'staff_name', v_clean_staff,
    'actor', jsonb_build_object('id', v_actor_id, 'email', v_actor_email, 'role', v_actor_role),
    'timestamp', now()
  );

  INSERT INTO public.security_audit_logs (user_id, action, result, details, created_at)
  VALUES (v_actor_id, 'TABLE_SWAP', 'success', v_audit_details, now());

  RETURN jsonb_build_object(
    'success', true,
    'table_a', p_table_a,
    'table_b', p_table_b,
    'table_a_orders_count', v_count_a,
    'table_b_orders_count', v_count_b,
    'staff_name', v_clean_staff,
    'message', format('Table %s and Table %s successfully swapped (%s and %s tickets interchanged)', p_table_a, p_table_b, v_count_a, v_count_b)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.swap_table_sessions_atomic(integer, integer, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.swap_table_sessions_atomic(integer, integer, text, text) TO authenticated, service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. ENSURE SUPABASE REALTIME PUBLICATION FOR orders & notifications
-- ─────────────────────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'orders'
  ) THEN
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.orders;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'notifications'
  ) THEN
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.notifications;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
  END IF;
END $$;

ALTER TABLE public.orders REPLICA IDENTITY FULL;
ALTER TABLE public.notifications REPLICA IDENTITY FULL;

COMMIT;

NOTIFY pgrst, 'reload schema';
