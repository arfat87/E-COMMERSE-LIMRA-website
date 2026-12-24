-- =============================================================================
-- MIGRATION: 20261224010000_m1_monorepo_canonical_schema_gst_broadcast.sql
-- DESCRIPTION: M1 Canonical Schema, FY GST Invoicing (Rule 46 / SAC 996331),
--              Rider GPS Tracking, Delivery RPC Hardening & DB Broadcast Triggers
-- NOTES:
--   * 100% idempotent (safe to re-run multiple times).
--   * Preserves all 46 existing migrations and atomic RPCs:
--     settle_order_atomic, deduct_order_inventory_atomic,
--     transfer_table_session_atomic, swap_table_sessions_atomic.
-- =============================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- =============================================================================
-- 1. CANONICAL public.menu_items TABLE, SEQUENCE, TRIGGERS, RLS & BACKFILL
-- =============================================================================

CREATE SEQUENCE IF NOT EXISTS public.menu_items_id_seq
  START WITH 1000
  INCREMENT BY 1
  MINVALUE 1000
  NO MAXVALUE
  CACHE 1;

CREATE TABLE IF NOT EXISTS public.menu_items (
  id INTEGER PRIMARY KEY DEFAULT nextval('public.menu_items_id_seq'),
  legacy_menu_id INTEGER UNIQUE,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  diet TEXT NOT NULL DEFAULT 'veg',
  price NUMERIC(10, 2) NOT NULL CHECK (price >= 0),
  mrp NUMERIC(10, 2) CHECK (mrp IS NULL OR mrp >= 0),
  description TEXT NOT NULL DEFAULT '',
  image TEXT NOT NULL DEFAULT '/images/placeholder_food.jpg',
  available BOOLEAN NOT NULL DEFAULT true,
  featured BOOLEAN NOT NULL DEFAULT false,
  gst_applicable BOOLEAN NOT NULL DEFAULT true,
  sac_code TEXT NOT NULL DEFAULT '996331',
  is_combo BOOLEAN NOT NULL DEFAULT false,
  combo_items JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_deleted BOOLEAN NOT NULL DEFAULT false,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.menu_items
  ALTER COLUMN id SET DEFAULT nextval('public.menu_items_id_seq');

ALTER SEQUENCE public.menu_items_id_seq OWNED BY public.menu_items.id;

CREATE INDEX IF NOT EXISTS idx_menu_items_category
  ON public.menu_items(category, sort_order, id)
  WHERE is_deleted = false;

CREATE INDEX IF NOT EXISTS idx_menu_items_available
  ON public.menu_items(available)
  WHERE is_deleted = false;

CREATE INDEX IF NOT EXISTS idx_menu_items_featured
  ON public.menu_items(featured, sort_order)
  WHERE is_deleted = false AND featured = true;

CREATE INDEX IF NOT EXISTS idx_menu_items_active_sort
  ON public.menu_items(sort_order, id)
  WHERE is_deleted = false;

CREATE OR REPLACE FUNCTION public.tr_menu_items_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.tr_menu_items_updated_at() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS menu_items_updated_at ON public.menu_items;
CREATE TRIGGER menu_items_updated_at
  BEFORE UPDATE ON public.menu_items
  FOR EACH ROW
  EXECUTE FUNCTION public.tr_menu_items_updated_at();

-- Enforce column-level restriction for Kitchen role (may toggle available only)
CREATE OR REPLACE FUNCTION public.tr_menu_items_kitchen_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF auth.role() = 'authenticated'
     AND public.has_role(ARRAY['kitchen'])
     AND NOT public.has_role(ARRAY['owner', 'admin', 'manager', 'data_user']) THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.legacy_menu_id IS DISTINCT FROM OLD.legacy_menu_id
       OR NEW.name IS DISTINCT FROM OLD.name
       OR NEW.category IS DISTINCT FROM OLD.category
       OR NEW.diet IS DISTINCT FROM OLD.diet
       OR NEW.price IS DISTINCT FROM OLD.price
       OR NEW.mrp IS DISTINCT FROM OLD.mrp
       OR NEW.description IS DISTINCT FROM OLD.description
       OR NEW.image IS DISTINCT FROM OLD.image
       OR NEW.featured IS DISTINCT FROM OLD.featured
       OR NEW.gst_applicable IS DISTINCT FROM OLD.gst_applicable
       OR NEW.sac_code IS DISTINCT FROM OLD.sac_code
       OR NEW.is_combo IS DISTINCT FROM OLD.is_combo
       OR NEW.combo_items IS DISTINCT FROM OLD.combo_items
       OR NEW.is_deleted IS DISTINCT FROM OLD.is_deleted
       OR NEW.sort_order IS DISTINCT FROM OLD.sort_order
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'FORBIDDEN: Kitchen role may only update availability on menu_items';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.tr_menu_items_kitchen_guard() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_menu_items_kitchen_guard ON public.menu_items;
CREATE TRIGGER trg_menu_items_kitchen_guard
  BEFORE UPDATE ON public.menu_items
  FOR EACH ROW
  EXECUTE FUNCTION public.tr_menu_items_kitchen_guard();

-- Strict RLS on public.menu_items
ALTER TABLE public.menu_items ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.menu_items FROM PUBLIC;
GRANT SELECT ON public.menu_items TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON public.menu_items TO authenticated;
GRANT ALL ON public.menu_items TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.menu_items_id_seq TO authenticated, service_role;

DROP POLICY IF EXISTS "Public can view active menu items" ON public.menu_items;
CREATE POLICY "Public can view active menu items"
  ON public.menu_items
  FOR SELECT
  TO anon, authenticated
  USING (is_deleted = false);

DROP POLICY IF EXISTS "Staff can manage menu items" ON public.menu_items;
CREATE POLICY "Staff can manage menu items"
  ON public.menu_items
  FOR ALL
  TO authenticated
  USING (public.has_role(ARRAY['owner', 'admin', 'manager', 'data_user']))
  WITH CHECK (public.has_role(ARRAY['owner', 'admin', 'manager', 'data_user']));

DROP POLICY IF EXISTS "Kitchen can toggle menu availability" ON public.menu_items;
CREATE POLICY "Kitchen can toggle menu availability"
  ON public.menu_items
  FOR UPDATE
  TO authenticated
  USING (public.has_role(ARRAY['kitchen']) AND is_deleted = false)
  WITH CHECK (public.has_role(ARRAY['kitchen']) AND is_deleted = false);

-- Idempotent backfill from public.menu_overrides and public.combos (custom dishes)
DO $$
DECLARE
  v_has_is_custom_col BOOLEAN := false;
BEGIN
  IF to_regclass('public.menu_overrides') IS NOT NULL THEN
    INSERT INTO public.menu_items (
      id,
      legacy_menu_id,
      name,
      category,
      diet,
      price,
      mrp,
      description,
      image,
      available,
      featured,
      gst_applicable,
      sac_code,
      is_combo,
      combo_items,
      is_deleted,
      sort_order,
      updated_at
    )
    SELECT
      mo.id,
      mo.id,
      COALESCE(
        NULLIF(trim((regexp_match(COALESCE(mo.description, ''), '\[NAME:([^\]]*)\]'))[1]), ''),
        'Dish #' || mo.id::text
      ),
      COALESCE(
        NULLIF(trim((regexp_match(COALESCE(mo.description, ''), '\[CAT:([^\]]*)\]'))[1]), ''),
        'General'
      ),
      COALESCE(
        NULLIF(lower(trim((regexp_match(COALESCE(mo.description, ''), '\[DIET:([^\]]*)\]'))[1])), ''),
        'veg'
      ),
      GREATEST(0, COALESCE(mo.price, 0)),
      CASE WHEN mo.mrp IS NOT NULL AND mo.mrp >= 0 THEN mo.mrp ELSE NULL END,
      trim(
        regexp_replace(
          regexp_replace(
            regexp_replace(
              regexp_replace(
                regexp_replace(
                  regexp_replace(COALESCE(mo.description, ''), '\[NO_GST\]', '', 'g'),
                  '\[DELETED\]', '', 'g'
                ),
                '\[NAME:[^\]]*\]', '', 'g'
              ),
              '\[CAT:[^\]]*\]', '', 'g'
            ),
            '\[DIET:[^\]]*\]', '', 'g'
          ),
          '\[IMAGE:[^\]]*\]', '', 'g'
        )
      ),
      COALESCE(
        NULLIF(trim((regexp_match(COALESCE(mo.description, ''), '\[IMAGE:([^\]]*)\]'))[1]), ''),
        '/images/placeholder_food.jpg'
      ),
      COALESCE(mo.available, true),
      COALESCE(mo.featured, false),
      NOT (COALESCE(mo.description, '') LIKE '%[NO_GST]%'),
      '996331',
      false,
      '[]'::jsonb,
      COALESCE(mo.description, '') LIKE '%[DELETED]%',
      mo.id,
      COALESCE(mo.updated_at, now())
    FROM public.menu_overrides mo
    WHERE NOT EXISTS (
      SELECT 1 FROM public.menu_items mi
      WHERE mi.id = mo.id OR mi.legacy_menu_id = mo.id
    )
    ON CONFLICT (id) DO NOTHING;
  END IF;

  IF to_regclass('public.combos') IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'combos'
        AND column_name = 'is_custom_dish'
    ) INTO v_has_is_custom_col;

    IF v_has_is_custom_col THEN
      EXECUTE $sql$
        INSERT INTO public.menu_items (
          id,
          name,
          category,
          diet,
          price,
          mrp,
          description,
          image,
          available,
          featured,
          gst_applicable,
          sac_code,
          is_combo,
          combo_items,
          is_deleted,
          sort_order,
          created_at,
          updated_at
        )
        SELECT
          nextval('public.menu_items_id_seq'),
          trim(c.name),
          COALESCE(NULLIF(trim(c.items->>'category'), ''), 'General'),
          COALESCE(
            NULLIF(lower(trim(c.items->>'diet')), ''),
            CASE WHEN lower(COALESCE(c.items->>'is_veg', 'true')) = 'false' THEN 'nonveg' ELSE 'veg' END
          ),
          GREATEST(0, COALESCE(c.price, 0)),
          CASE WHEN c.mrp IS NOT NULL AND c.mrp >= 0 THEN c.mrp ELSE NULL END,
          COALESCE(c.description, ''),
          COALESCE(NULLIF(trim(c.image_url), ''), '/images/placeholder_food.jpg'),
          COALESCE(c.available, true),
          lower(COALESCE(c.items->>'featured', 'false')) = 'true',
          lower(COALESCE(c.items->>'gst_applicable', 'true')) <> 'false',
          '996331',
          false,
          '[]'::jsonb,
          false,
          1000 + c.id,
          COALESCE(c.created_at, now()),
          now()
        FROM public.combos c
        WHERE (
          c.is_custom_dish = true
          OR (
            jsonb_typeof(c.items) = 'object'
            AND lower(COALESCE(c.items->>'is_custom_dish', 'false')) IN ('true', '1')
          )
        )
          AND NOT EXISTS (
            SELECT 1 FROM public.menu_items mi
            WHERE lower(trim(mi.name)) = lower(trim(c.name))
              AND mi.is_combo = false
          )
      $sql$;
    ELSE
      INSERT INTO public.menu_items (
        id,
        name,
        category,
        diet,
        price,
        mrp,
        description,
        image,
        available,
        featured,
        gst_applicable,
        sac_code,
        is_combo,
        combo_items,
        is_deleted,
        sort_order,
        created_at,
        updated_at
      )
      SELECT
        nextval('public.menu_items_id_seq'),
        trim(c.name),
        COALESCE(NULLIF(trim(c.items->>'category'), ''), 'General'),
        COALESCE(
          NULLIF(lower(trim(c.items->>'diet')), ''),
          CASE WHEN lower(COALESCE(c.items->>'is_veg', 'true')) = 'false' THEN 'nonveg' ELSE 'veg' END
        ),
        GREATEST(0, COALESCE(c.price, 0)),
        CASE WHEN c.mrp IS NOT NULL AND c.mrp >= 0 THEN c.mrp ELSE NULL END,
        COALESCE(c.description, ''),
        COALESCE(NULLIF(trim(c.image_url), ''), '/images/placeholder_food.jpg'),
        COALESCE(c.available, true),
        lower(COALESCE(c.items->>'featured', 'false')) = 'true',
        lower(COALESCE(c.items->>'gst_applicable', 'true')) <> 'false',
        '996331',
        false,
        '[]'::jsonb,
        false,
        1000 + c.id,
        COALESCE(c.created_at, now()),
        now()
      FROM public.combos c
      WHERE jsonb_typeof(c.items) = 'object'
        AND lower(COALESCE(c.items->>'is_custom_dish', 'false')) IN ('true', '1')
        AND NOT EXISTS (
          SELECT 1 FROM public.menu_items mi
          WHERE lower(trim(mi.name)) = lower(trim(c.name))
            AND mi.is_combo = false
        );
    END IF;
  END IF;

  PERFORM setval(
    'public.menu_items_id_seq',
    GREATEST(1000, COALESCE((SELECT MAX(id) FROM public.menu_items), 999) + 1),
    false
  );
END $$;

-- =============================================================================
-- 2. CANONICAL public.rider_locations TABLE & STRICT RLS POLICIES
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.rider_locations (
  rider_id TEXT PRIMARY KEY,
  staff_id UUID REFERENCES public.admin_users(id) ON DELETE CASCADE,
  order_id UUID REFERENCES public.orders(id) ON DELETE SET NULL,
  latitude NUMERIC(10, 7) NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude NUMERIC(10, 7) NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  accuracy NUMERIC(8, 2),
  heading NUMERIC(6, 2),
  speed NUMERIC(6, 2),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_rider_locations_staff_id
  ON public.rider_locations(staff_id)
  WHERE staff_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_rider_locations_order_id
  ON public.rider_locations(order_id)
  WHERE order_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_rider_locations_updated_at
  ON public.rider_locations(updated_at DESC);

ALTER TABLE public.rider_locations ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.rider_locations FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE ON public.rider_locations TO authenticated;
GRANT ALL ON public.rider_locations TO service_role;

DROP POLICY IF EXISTS "Staff can view rider locations" ON public.rider_locations;
CREATE POLICY "Staff can view rider locations"
  ON public.rider_locations
  FOR SELECT
  TO authenticated
  USING (public.has_role(ARRAY['owner', 'admin', 'manager', 'cashier']));

DROP POLICY IF EXISTS "Delivery partners can view own rider location" ON public.rider_locations;
CREATE POLICY "Delivery partners can view own rider location"
  ON public.rider_locations
  FOR SELECT
  TO authenticated
  USING (
    public.has_role(ARRAY['delivery'])
    AND staff_id IN (
      SELECT au.id FROM public.admin_users au
      WHERE au.user_id = auth.uid()
        AND COALESCE(au.is_active, true) = true
    )
  );

DROP POLICY IF EXISTS "Delivery partners can insert own rider location" ON public.rider_locations;
CREATE POLICY "Delivery partners can insert own rider location"
  ON public.rider_locations
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.has_role(ARRAY['delivery'])
    AND staff_id IN (
      SELECT au.id FROM public.admin_users au
      WHERE au.user_id = auth.uid()
        AND COALESCE(au.is_active, true) = true
    )
  );

DROP POLICY IF EXISTS "Delivery partners can update own rider location" ON public.rider_locations;
CREATE POLICY "Delivery partners can update own rider location"
  ON public.rider_locations
  FOR UPDATE
  TO authenticated
  USING (
    public.has_role(ARRAY['delivery'])
    AND staff_id IN (
      SELECT au.id FROM public.admin_users au
      WHERE au.user_id = auth.uid()
        AND COALESCE(au.is_active, true) = true
    )
  )
  WITH CHECK (
    public.has_role(ARRAY['delivery'])
    AND staff_id IN (
      SELECT au.id FROM public.admin_users au
      WHERE au.user_id = auth.uid()
        AND COALESCE(au.is_active, true) = true
    )
  );

-- =============================================================================
-- 3. FY SEQUENTIAL invoice_number, GSTIN, FSSAI & SAC 996331
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.invoice_sequences (
  fy_code TEXT PRIMARY KEY,
  last_seq INTEGER NOT NULL DEFAULT 0 CHECK (last_seq >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.invoice_sequences ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.invoice_sequences FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.invoice_sequences TO service_role;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS invoice_number TEXT,
  ADD COLUMN IF NOT EXISTS sac_code TEXT NOT NULL DEFAULT '996331',
  ADD COLUMN IF NOT EXISTS gstin TEXT,
  ADD COLUMN IF NOT EXISTS fssai TEXT,
  ADD COLUMN IF NOT EXISTS payment_confirmed_by_cashier BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS delivery_address TEXT,
  ADD COLUMN IF NOT EXISTS rider_notes TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_invoice_number_unique
  ON public.orders(invoice_number)
  WHERE invoice_number IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.store_settings (
  store_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.store_settings
  ADD COLUMN IF NOT EXISTS gstin TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS fssai TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS sac_code TEXT NOT NULL DEFAULT '996331';

ALTER TABLE public.printer_settings
  ADD COLUMN IF NOT EXISTS gstin TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS fssai TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS sac_code TEXT NOT NULL DEFAULT '996331';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'store_settings_gstin_check'
      AND conrelid = 'public.store_settings'::regclass
  ) THEN
    ALTER TABLE public.store_settings
      ADD CONSTRAINT store_settings_gstin_check
      CHECK (
        gstin IS NULL
        OR gstin = ''
        OR gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$'
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'store_settings_fssai_check'
      AND conrelid = 'public.store_settings'::regclass
  ) THEN
    ALTER TABLE public.store_settings
      ADD CONSTRAINT store_settings_fssai_check
      CHECK (
        fssai IS NULL
        OR fssai = ''
        OR fssai ~ '^[0-9]{14}$'
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'printer_settings_gstin_check'
      AND conrelid = 'public.printer_settings'::regclass
  ) THEN
    ALTER TABLE public.printer_settings
      ADD CONSTRAINT printer_settings_gstin_check
      CHECK (
        gstin IS NULL
        OR gstin = ''
        OR gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$'
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'printer_settings_fssai_check'
      AND conrelid = 'public.printer_settings'::regclass
  ) THEN
    ALTER TABLE public.printer_settings
      ADD CONSTRAINT printer_settings_fssai_check
      CHECK (
        fssai IS NULL
        OR fssai = ''
        OR fssai ~ '^[0-9]{14}$'
      );
  END IF;
END $$;

-- Atomic Indian Financial Year (Apr 1 - Mar 31 in Asia/Kolkata) invoice sequence generator
CREATE OR REPLACE FUNCTION public.next_fy_invoice_number(
  p_ts TIMESTAMPTZ DEFAULT now()
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ist TIMESTAMP;
  v_year INTEGER;
  v_month INTEGER;
  v_start_year INTEGER;
  v_fy TEXT;
  v_seq INTEGER;
  v_seq_str TEXT;
BEGIN
  v_ist := COALESCE(p_ts, now()) AT TIME ZONE 'Asia/Kolkata';
  v_year := EXTRACT(YEAR FROM v_ist)::INTEGER;
  v_month := EXTRACT(MONTH FROM v_ist)::INTEGER;

  IF v_month >= 4 THEN
    v_start_year := v_year;
  ELSE
    v_start_year := v_year - 1;
  END IF;

  v_fy := lpad((v_start_year % 100)::TEXT, 2, '0')
    || '-'
    || lpad(((v_start_year + 1) % 100)::TEXT, 2, '0');

  INSERT INTO public.invoice_sequences (fy_code, last_seq, updated_at)
  VALUES (v_fy, 1, now())
  ON CONFLICT (fy_code) DO UPDATE
    SET last_seq = public.invoice_sequences.last_seq + 1,
        updated_at = now()
  RETURNING last_seq INTO v_seq;

  v_seq_str := CASE
    WHEN v_seq >= 10000 THEN v_seq::TEXT
    ELSE lpad(v_seq::TEXT, 4, '0')
  END;

  RETURN 'LIM/' || v_fy || '/' || v_seq_str;
END;
$$;

REVOKE ALL ON FUNCTION public.next_fy_invoice_number(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.next_fy_invoice_number(timestamptz) TO service_role;

-- Trigger to assign FY invoice_number when an order becomes BILLED, PAID, CLOSED, or paid
CREATE OR REPLACE FUNCTION public.tr_orders_assign_invoice_number()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  NEW.sac_code := COALESCE(NULLIF(trim(COALESCE(NEW.sac_code, '')), ''), '996331');

  IF NEW.invoice_number IS NULL
     AND (NEW.ticket_status IN ('BILLED', 'PAID', 'CLOSED') OR NEW.payment_status = 'paid') THEN
    NEW.invoice_number := public.next_fy_invoice_number(COALESCE(NEW.settled_at, NEW.created_at, now()));
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.tr_orders_assign_invoice_number() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_orders_assign_invoice_number ON public.orders;
CREATE TRIGGER trg_orders_assign_invoice_number
  BEFORE INSERT OR UPDATE ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.tr_orders_assign_invoice_number();

-- Update settle_order_atomic preserving exact signature & staff guard, adding FY invoice_number, sac_code & payment_confirmed_by_cashier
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
        'invoice_number', v_order.invoice_number,
        'sac_code', COALESCE(NULLIF(v_order.sac_code, ''), '996331'),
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
      payment_confirmed_by_cashier = true,
      sac_code = COALESCE(NULLIF(sac_code, ''), '996331'),
      invoice_number = COALESCE(invoice_number, public.next_fy_invoice_number(now())),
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
        'invoice_number', v_order.invoice_number,
        'sac_code', v_order.sac_code,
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
    'invoice_number', v_order.invoice_number,
    'sac_code', COALESCE(NULLIF(v_order.sac_code, ''), '996331'),
    'payment_history_logged', v_history_inserted,
    'inventory_deduction', v_inv_result,
    'idempotent_replay', false,
    'order', row_to_json(v_order)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.settle_order_atomic(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.settle_order_atomic(uuid, text, text, text) TO authenticated, service_role;

-- =============================================================================
-- 4. PRESERVE & ENFORCE SECURITY LOCKDOWN ON ATOMIC INVENTORY / TABLE RPCS
-- =============================================================================

DO $$
BEGIN
  IF to_regprocedure('public.deduct_order_inventory_atomic(uuid,integer,jsonb)') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.deduct_order_inventory_atomic(uuid, integer, jsonb) FROM PUBLIC, anon;
    GRANT EXECUTE ON FUNCTION public.deduct_order_inventory_atomic(uuid, integer, jsonb) TO authenticated, service_role;
  END IF;

  IF to_regprocedure('public.transfer_table_session_atomic(integer,integer,text,text)') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.transfer_table_session_atomic(integer, integer, text, text) FROM PUBLIC, anon;
    GRANT EXECUTE ON FUNCTION public.transfer_table_session_atomic(integer, integer, text, text) TO authenticated, service_role;
  END IF;

  IF to_regprocedure('public.swap_table_sessions_atomic(integer,integer,text,text)') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.swap_table_sessions_atomic(integer, integer, text, text) FROM PUBLIC, anon;
    GRANT EXECUTE ON FUNCTION public.swap_table_sessions_atomic(integer, integer, text, text) TO authenticated, service_role;
  END IF;
END $$;

-- =============================================================================
-- 5. DELIVERY CONSTRAINT & DELIVERY RPC HARDENING
-- =============================================================================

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

-- Rider Cash Handover Settlement RPC: strictly filter delivery_payment_mode = 'cash'
CREATE OR REPLACE FUNCTION public.settle_rider_handover_atomic(
  p_rider_id uuid,
  p_settled_by uuid DEFAULT NULL,
  p_notes text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_count integer := 0;
  v_total numeric(10, 2) := 0.00;
BEGIN
  IF auth.role() <> 'service_role'
     AND (auth.uid() IS NULL OR NOT public.has_role(ARRAY['owner', 'admin', 'manager', 'cashier'])) THEN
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
      AND delivery_payment_mode = 'cash'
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

REVOKE ALL ON FUNCTION public.settle_rider_handover_atomic(uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.settle_rider_handover_atomic(uuid, uuid, text) TO authenticated, service_role;

-- Atomic Delivery Progress RPC: supports 'accepted', writes rider_notes, blocks unpaid delivery, enforces rider IDOR
CREATE OR REPLACE FUNCTION public.update_delivery_order_progress(
  p_order_id uuid,
  p_delivery_status text,
  p_notes text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_clean_status text := lower(trim(COALESCE(p_delivery_status, '')));
  v_order public.orders%ROWTYPE;
  v_caller_staff_id uuid;
BEGIN
  IF auth.role() <> 'service_role'
     AND (auth.uid() IS NULL OR NOT public.has_role(ARRAY['owner', 'admin', 'manager', 'cashier', 'delivery'])) THEN
    RAISE EXCEPTION 'FORBIDDEN: Unauthorized role for delivery progress update';
  END IF;

  IF v_clean_status NOT IN ('accepted', 'picked_up', 'out_for_delivery', 'delivered') THEN
    RAISE EXCEPTION 'INVALID_DELIVERY_STATUS: Only accepted, picked_up, out_for_delivery, or delivered milestones are permitted';
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND: Order does not exist';
  END IF;

  IF v_order.status = 'cancelled' OR v_order.ticket_status = 'CANCELLED' THEN
    RAISE EXCEPTION 'ORDER_CANCELLED: Cannot update delivery status of a cancelled order';
  END IF;

  -- Enforce assigned_delivery_partner_id ownership for non-manager delivery callers
  IF auth.role() <> 'service_role'
     AND NOT public.has_role(ARRAY['owner', 'admin', 'manager', 'cashier']) THEN
    SELECT au.id INTO v_caller_staff_id
    FROM public.admin_users au
    WHERE (au.user_id = auth.uid() OR lower(au.email) = lower(auth.jwt()->>'email'))
      AND COALESCE(au.is_active, true) = true
    LIMIT 1;

    IF v_caller_staff_id IS NULL THEN
      RAISE EXCEPTION 'FORBIDDEN: Active delivery partner profile not found';
    END IF;

    IF v_order.assigned_delivery_partner_id IS NOT NULL
       AND v_order.assigned_delivery_partner_id <> v_caller_staff_id THEN
      RAISE EXCEPTION 'FORBIDDEN: Order is assigned to another delivery partner';
    END IF;

    IF v_order.assigned_delivery_partner_id IS NULL AND v_clean_status <> 'accepted' THEN
      RAISE EXCEPTION 'FORBIDDEN: Order must be accepted before updating delivery milestone';
    END IF;
  END IF;

  -- Enforce paid payment_status before marking order delivered (COD payment gate)
  IF v_clean_status = 'delivered' AND COALESCE(v_order.payment_status, 'unpaid') <> 'paid' THEN
    RAISE EXCEPTION 'COD_PAYMENT_REQUIRED: Cannot mark order as delivered before payment is collected';
  END IF;

  UPDATE public.orders
  SET
    assigned_delivery_partner_id = CASE
      WHEN v_clean_status = 'accepted' AND assigned_delivery_partner_id IS NULL AND v_caller_staff_id IS NOT NULL
        THEN v_caller_staff_id
      ELSE assigned_delivery_partner_id
    END,
    delivery_status = v_clean_status,
    delivery_assigned_at = CASE
      WHEN v_clean_status = 'accepted' THEN COALESCE(delivery_assigned_at, now())
      ELSE delivery_assigned_at
    END,
    accepted_at = CASE
      WHEN v_clean_status = 'accepted' THEN COALESCE(accepted_at, now())
      ELSE accepted_at
    END,
    delivery_picked_up_at = CASE
      WHEN v_clean_status IN ('picked_up', 'out_for_delivery', 'delivered') THEN COALESCE(delivery_picked_up_at, now())
      ELSE delivery_picked_up_at
    END,
    delivery_delivered_at = CASE
      WHEN v_clean_status = 'delivered' THEN COALESCE(delivery_delivered_at, now())
      ELSE delivery_delivered_at
    END,
    status = CASE
      WHEN v_clean_status = 'accepted' AND status = 'pending' THEN 'confirmed'
      WHEN v_clean_status = 'delivered' THEN 'delivered'
      ELSE status
    END,
    rider_notes = CASE
      WHEN p_notes IS NOT NULL AND trim(p_notes) <> '' THEN trim(p_notes)
      ELSE rider_notes
    END,
    updated_at = now()
  WHERE id = p_order_id
  RETURNING * INTO v_order;

  RETURN jsonb_build_object(
    'success', true,
    'order_id', v_order.id,
    'status', v_order.status,
    'delivery_status', v_order.delivery_status,
    'assigned_delivery_partner_id', v_order.assigned_delivery_partner_id,
    'delivery_picked_up_at', v_order.delivery_picked_up_at,
    'delivery_delivered_at', v_order.delivery_delivered_at,
    'rider_notes', v_order.rider_notes
  );
END;
$$;

REVOKE ALL ON FUNCTION public.update_delivery_order_progress(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_delivery_order_progress(uuid, text, text) TO authenticated, service_role;

-- =============================================================================
-- 6. REALTIME DB BROADCAST TRIGGERS (realtime.send()) & PUBLICATION SYNC
-- =============================================================================

CREATE OR REPLACE FUNCTION public.tr_broadcast_order_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_payload JSONB;
  v_has_realtime_send BOOLEAN := false;
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'realtime'
      AND p.proname = 'send'
  ) INTO v_has_realtime_send;

  IF NOT v_has_realtime_send THEN
    RETURN NEW;
  END IF;

  v_payload := jsonb_build_object(
    'id', NEW.id,
    'order_number', NEW.order_number,
    'status', NEW.status,
    'ticket_status', NEW.ticket_status,
    'delivery_status', NEW.delivery_status,
    'payment_status', NEW.payment_status,
    'invoice_number', NEW.invoice_number,
    'updated_at', NEW.updated_at
  );

  BEGIN
    PERFORM realtime.send(v_payload, 'order_status_updated', 'order:' || NEW.id::text, false);
    PERFORM realtime.send(v_payload, 'order_status_updated', 'orders:staff', false);
  EXCEPTION WHEN undefined_function OR invalid_schema_name OR OTHERS THEN
    NULL;
  END;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.tr_broadcast_order_change() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_orders_broadcast_change ON public.orders;
CREATE TRIGGER trg_orders_broadcast_change
  AFTER INSERT OR UPDATE ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.tr_broadcast_order_change();

CREATE OR REPLACE FUNCTION public.tr_broadcast_rider_location()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_payload JSONB;
  v_has_realtime_send BOOLEAN := false;
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'realtime'
      AND p.proname = 'send'
  ) INTO v_has_realtime_send;

  IF NOT v_has_realtime_send THEN
    RETURN NEW;
  END IF;

  v_payload := jsonb_build_object(
    'rider_id', NEW.rider_id,
    'staff_id', NEW.staff_id,
    'order_id', NEW.order_id,
    'latitude', NEW.latitude,
    'longitude', NEW.longitude,
    'accuracy', NEW.accuracy,
    'heading', NEW.heading,
    'speed', NEW.speed,
    'updated_at', NEW.updated_at
  );

  BEGIN
    IF NEW.order_id IS NOT NULL THEN
      PERFORM realtime.send(v_payload, 'rider_location_updated', 'order:' || NEW.order_id::text, false);
    END IF;
    PERFORM realtime.send(v_payload, 'rider_location_updated', 'delivery:fleet', false);
  EXCEPTION WHEN undefined_function OR invalid_schema_name OR OTHERS THEN
    NULL;
  END;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.tr_broadcast_rider_location() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_rider_locations_broadcast ON public.rider_locations;
CREATE TRIGGER trg_rider_locations_broadcast
  AFTER INSERT OR UPDATE ON public.rider_locations
  FOR EACH ROW
  EXECUTE FUNCTION public.tr_broadcast_rider_location();

-- Add canonical tables to supabase_realtime publication when available
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'menu_items'
    ) THEN
      BEGIN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.menu_items;
      EXCEPTION WHEN duplicate_object OR OTHERS THEN NULL;
      END;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'rider_locations'
    ) THEN
      BEGIN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.rider_locations;
      EXCEPTION WHEN duplicate_object OR OTHERS THEN NULL;
      END;
    END IF;
  END IF;
END $$;

ALTER TABLE public.menu_items REPLICA IDENTITY FULL;
ALTER TABLE public.rider_locations REPLICA IDENTITY FULL;

COMMIT;

NOTIFY pgrst, 'reload schema';
