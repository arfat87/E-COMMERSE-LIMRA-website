-- =============================================================================
-- MIGRATION: 20261201010000_allow_hold_in_orders_status_check.sql
-- DESCRIPTION: Ensures public.orders CHECK constraint permits 'hold' status
--   alongside pending/confirmed/preparing/ready/delivered/cancelled.
-- =============================================================================

BEGIN;

ALTER TABLE public.orders
  DROP CONSTRAINT IF EXISTS orders_status_check;

ALTER TABLE public.orders
  ADD CONSTRAINT orders_status_check
  CHECK (status IN ('pending', 'confirmed', 'preparing', 'ready', 'delivered', 'cancelled', 'hold'));

COMMIT;
