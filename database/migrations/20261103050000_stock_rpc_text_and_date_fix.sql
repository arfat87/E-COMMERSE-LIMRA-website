-- Migration: 20261103050000_stock_rpc_text_and_date_fix.sql
-- Aligns record_stock_in, record_stock_out, and reverse_stock_entry RPCs with
-- TEXT stock_items.id, preserves backdated p_date entries, supports conditional
-- p_update_master_cost, avoids clamping negative stock on IN reversal, and
-- revokes anonymous execution.

DROP FUNCTION IF EXISTS public.record_stock_out(uuid, numeric, text, text, text, boolean);
DROP FUNCTION IF EXISTS public.record_stock_out(text, numeric, text, text, text, boolean);
DROP FUNCTION IF EXISTS public.record_stock_out(text, numeric, text, text, text, boolean, text);
DROP FUNCTION IF EXISTS public.record_stock_in(uuid, numeric, numeric, text, text);
DROP FUNCTION IF EXISTS public.record_stock_in(text, numeric, numeric, text, text);
DROP FUNCTION IF EXISTS public.record_stock_in(text, numeric, numeric, text, text, text);

CREATE OR REPLACE FUNCTION public.record_stock_out(
  p_item_id text,
  p_qty numeric,
  p_reason text DEFAULT 'Kitchen Prep',
  p_used_by text DEFAULT NULL,
  p_notes text DEFAULT NULL,
  p_allow_negative boolean DEFAULT false,
  p_entry_id text DEFAULT NULL,
  p_date text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_item public.stock_items%ROWTYPE;
  v_new_qty numeric;
  v_out_id text := COALESCE(NULLIF(trim(p_entry_id), ''), 'out_' || (extract(epoch from clock_timestamp()) * 1000)::bigint || '_' || substr(md5(random()::text), 1, 4));
  v_log_id text := 'log_' || (extract(epoch from clock_timestamp()) * 1000)::bigint || '_' || substr(md5(random()::text), 1, 4);
  v_entry_date text := COALESCE(NULLIF(trim(p_date), ''), to_char(now(), 'YYYY-MM-DD'));
  v_is_override boolean := false;
  v_details text;
BEGIN
  IF p_item_id IS NULL OR trim(p_item_id) = '' THEN
    RAISE EXCEPTION 'Item ID is required';
  END IF;
  IF p_qty IS NULL OR p_qty <= 0 THEN
    RAISE EXCEPTION 'Stock out quantity must be greater than 0';
  END IF;

  IF p_entry_id IS NOT NULL AND trim(p_entry_id) <> '' THEN
    IF EXISTS (SELECT 1 FROM public.stock_out WHERE id = p_entry_id) THEN
      SELECT * INTO v_item FROM public.stock_items WHERE id = p_item_id;
      RETURN jsonb_build_object(
        'success', true,
        'idempotent_replay', true,
        'entry_id', p_entry_id,
        'item_id', v_item.id,
        'item_name', v_item.name,
        'current_qty', v_item.qty,
        'unit', v_item.unit
      );
    END IF;
  END IF;

  SELECT * INTO v_item
  FROM public.stock_items
  WHERE id = p_item_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Stock item not found: %', p_item_id;
  END IF;

  IF (COALESCE(v_item.qty, 0) - p_qty) < 0 THEN
    IF NOT p_allow_negative THEN
      RAISE EXCEPTION 'INSUFFICIENT_STOCK: Available balance is % %, cannot deduct % % without authorized override.',
        COALESCE(v_item.qty, 0), COALESCE(v_item.unit, 'pcs'), p_qty, COALESCE(v_item.unit, 'pcs');
    ELSE
      v_is_override := true;
    END IF;
  END IF;

  v_new_qty := COALESCE(v_item.qty, 0) - p_qty;

  UPDATE public.stock_items
  SET qty = v_new_qty,
      updated_at = now()
  WHERE id = p_item_id;

  INSERT INTO public.stock_out (
    id, item_id, item_sku, item_name, unit, qty, date, used_by, notes, created_at
  )
  VALUES (
    v_out_id,
    v_item.id,
    COALESCE(v_item.sku, ''),
    v_item.name,
    COALESCE(v_item.unit, 'pcs'),
    p_qty,
    v_entry_date,
    COALESCE(p_used_by, p_reason, 'Kitchen Prep'),
    p_notes,
    now()
  );

  v_details := 'Deducted ' || p_qty || ' ' || COALESCE(v_item.unit, 'pcs') || ' of ' || v_item.name
            || ' (Reason: ' || COALESCE(p_reason, 'Kitchen Prep') || ', Balance: ' || v_new_qty || ', Entry: ' || v_out_id || ')';
  IF v_is_override THEN
    v_details := '[OVERRIDE: Negative Stock Allowed] ' || v_details;
  END IF;

  INSERT INTO public.stock_logs (id, action, details, created_at)
  VALUES (
    v_log_id,
    CASE WHEN v_is_override THEN 'STOCK_OUT_OVERRIDE' ELSE 'STOCK_OUT' END,
    v_details,
    now()
  );

  RETURN jsonb_build_object(
    'success', true,
    'entry_id', v_out_id,
    'item_id', v_item.id,
    'item_name', v_item.name,
    'previous_qty', v_item.qty,
    'deducted_qty', p_qty,
    'new_qty', v_new_qty,
    'unit', v_item.unit,
    'is_override', v_is_override
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.record_stock_out(text, numeric, text, text, text, boolean, text, text) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.record_stock_out(text, numeric, text, text, text, boolean, text, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.record_stock_in(
  p_item_id text,
  p_qty numeric,
  p_cost_price numeric DEFAULT NULL,
  p_supplier text DEFAULT NULL,
  p_notes text DEFAULT NULL,
  p_entry_id text DEFAULT NULL,
  p_date text DEFAULT NULL,
  p_update_master_cost boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_item public.stock_items%ROWTYPE;
  v_new_qty numeric;
  v_in_id text := COALESCE(NULLIF(trim(p_entry_id), ''), 'in_' || (extract(epoch from clock_timestamp()) * 1000)::bigint || '_' || substr(md5(random()::text), 1, 4));
  v_log_id text := 'log_' || (extract(epoch from clock_timestamp()) * 1000)::bigint || '_' || substr(md5(random()::text), 1, 4);
  v_entry_date text := COALESCE(NULLIF(trim(p_date), ''), to_char(now(), 'YYYY-MM-DD'));
BEGIN
  IF p_item_id IS NULL OR trim(p_item_id) = '' THEN
    RAISE EXCEPTION 'Item ID is required';
  END IF;
  IF p_qty IS NULL OR p_qty <= 0 THEN
    RAISE EXCEPTION 'Stock in quantity must be greater than 0';
  END IF;
  IF p_cost_price IS NOT NULL AND p_cost_price <= 0 THEN
    RAISE EXCEPTION 'Purchase rate / cost price must be greater than 0';
  END IF;

  IF p_entry_id IS NOT NULL AND trim(p_entry_id) <> '' THEN
    IF EXISTS (SELECT 1 FROM public.stock_in WHERE id = p_entry_id) THEN
      SELECT * INTO v_item FROM public.stock_items WHERE id = p_item_id;
      RETURN jsonb_build_object(
        'success', true,
        'idempotent_replay', true,
        'entry_id', p_entry_id,
        'item_id', v_item.id,
        'item_name', v_item.name,
        'current_qty', v_item.qty,
        'unit', v_item.unit
      );
    END IF;
  END IF;

  SELECT * INTO v_item
  FROM public.stock_items
  WHERE id = p_item_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Stock item not found: %', p_item_id;
  END IF;

  v_new_qty := COALESCE(v_item.qty, 0) + p_qty;

  UPDATE public.stock_items
  SET qty = v_new_qty,
      cost_price = CASE
        WHEN COALESCE(p_update_master_cost, true) OR COALESCE(v_item.cost_price, 0) <= 0
          THEN COALESCE(p_cost_price, v_item.cost_price)
        ELSE v_item.cost_price
      END,
      supplier = CASE
        WHEN COALESCE(p_update_master_cost, true) OR NULLIF(trim(COALESCE(v_item.supplier, '')), '') IS NULL
          THEN COALESCE(NULLIF(trim(p_supplier), ''), v_item.supplier)
        ELSE v_item.supplier
      END,
      updated_at = now()
  WHERE id = p_item_id;

  INSERT INTO public.stock_in (
    id, item_id, item_sku, item_name, unit, qty, cost_price, supplier, date, notes, created_at
  )
  VALUES (
    v_in_id,
    v_item.id,
    COALESCE(v_item.sku, ''),
    v_item.name,
    COALESCE(v_item.unit, 'pcs'),
    p_qty,
    COALESCE(p_cost_price, v_item.cost_price, 0),
    COALESCE(p_supplier, v_item.supplier, ''),
    v_entry_date,
    p_notes,
    now()
  );

  INSERT INTO public.stock_logs (id, action, details, created_at)
  VALUES (
    v_log_id,
    'STOCK_IN',
    'Added ' || p_qty || ' ' || COALESCE(v_item.unit, 'pcs') || ' of ' || v_item.name
    || ' @ ₹' || COALESCE(p_cost_price, v_item.cost_price, 0)
    || ' (New Balance: ' || v_new_qty || ', Entry: ' || v_in_id || ')',
    now()
  );

  RETURN jsonb_build_object(
    'success', true,
    'entry_id', v_in_id,
    'item_id', v_item.id,
    'item_name', v_item.name,
    'previous_qty', v_item.qty,
    'added_qty', p_qty,
    'new_qty', v_new_qty,
    'unit', v_item.unit,
    'cost_price', COALESCE(p_cost_price, v_item.cost_price, 0)
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.record_stock_in(text, numeric, numeric, text, text, text, text, boolean) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.record_stock_in(text, numeric, numeric, text, text, text, text, boolean) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.reverse_stock_entry(
  p_type text,
  p_entry_id text,
  p_reason text DEFAULT 'Manual reversal'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_in public.stock_in%ROWTYPE;
  v_out public.stock_out%ROWTYPE;
  v_item public.stock_items%ROWTYPE;
  v_new_qty numeric;
  v_log_id text := 'log_' || (extract(epoch from clock_timestamp()) * 1000)::bigint || '_' || substr(md5(random()::text), 1, 4);
BEGIN
  IF p_type IS NULL OR upper(trim(p_type)) NOT IN ('IN', 'OUT') THEN
    RAISE EXCEPTION 'Invalid entry type. Must be "IN" or "OUT".';
  END IF;
  IF p_entry_id IS NULL OR trim(p_entry_id) = '' THEN
    RAISE EXCEPTION 'Entry ID is required for reversal.';
  END IF;

  IF upper(trim(p_type)) = 'IN' THEN
    SELECT * INTO v_in FROM public.stock_in WHERE id = p_entry_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Stock IN entry "%" not found.', p_entry_id;
    END IF;

    SELECT * INTO v_item FROM public.stock_items
    WHERE id = v_in.item_id OR (v_in.item_sku IS NOT NULL AND sku = v_in.item_sku)
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Stock item not found for reversed entry.';
    END IF;

    v_new_qty := COALESCE(v_item.qty, 0) - COALESCE(v_in.qty, 0);

    UPDATE public.stock_items
    SET qty = v_new_qty,
        updated_at = now()
    WHERE id = v_item.id;

    DELETE FROM public.stock_in WHERE id = p_entry_id;

    INSERT INTO public.stock_logs (id, action, details, created_at)
    VALUES (
      v_log_id,
      'STOCK_IN_REVERSED',
      'Reversed Stock IN of ' || v_in.qty || ' ' || COALESCE(v_in.unit, 'pcs') || ' for ' || v_item.name
      || ' (Reason: ' || COALESCE(p_reason, 'Manual reversal') || ', New Balance: ' || v_new_qty || ', Deleted Entry: ' || p_entry_id || ')',
      now()
    );

    RETURN jsonb_build_object(
      'success', true,
      'type', 'IN',
      'entry_id', p_entry_id,
      'item_id', v_item.id,
      'reversed_qty', v_in.qty,
      'new_qty', v_new_qty
    );
  ELSE
    SELECT * INTO v_out FROM public.stock_out WHERE id = p_entry_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Stock OUT entry "%" not found.', p_entry_id;
    END IF;

    SELECT * INTO v_item FROM public.stock_items
    WHERE id = v_out.item_id OR (v_out.item_sku IS NOT NULL AND sku = v_out.item_sku)
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Stock item not found for reversed entry.';
    END IF;

    v_new_qty := COALESCE(v_item.qty, 0) + COALESCE(v_out.qty, 0);

    UPDATE public.stock_items
    SET qty = v_new_qty,
        updated_at = now()
    WHERE id = v_item.id;

    DELETE FROM public.stock_out WHERE id = p_entry_id;

    INSERT INTO public.stock_logs (id, action, details, created_at)
    VALUES (
      v_log_id,
      'STOCK_OUT_REVERSED',
      'Reversed Stock OUT of ' || v_out.qty || ' ' || COALESCE(v_out.unit, 'pcs') || ' for ' || v_item.name
      || ' (Reason: ' || COALESCE(p_reason, 'Manual reversal') || ', New Balance: ' || v_new_qty || ', Deleted Entry: ' || p_entry_id || ')',
      now()
    );

    RETURN jsonb_build_object(
      'success', true,
      'type', 'OUT',
      'entry_id', p_entry_id,
      'item_id', v_item.id,
      'reversed_qty', v_out.qty,
      'new_qty', v_new_qty
    );
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.reverse_stock_entry(text, text, text) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.reverse_stock_entry(text, text, text) TO authenticated, service_role;
