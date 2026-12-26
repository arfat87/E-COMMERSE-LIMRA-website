-- ============================================================================
-- Migration: 20261225020000_enterprise_resilience_idempotency_jobs_controls.sql
-- Purpose:   Enterprise Resilience, Route-Scoped Idempotency Keys, Background
--            Job Queue, Argon2id Staff PIN Hash v2, and Printer Studio Controls.
-- Safety:    100% idempotent (IF NOT EXISTS / ADD COLUMN IF NOT EXISTS).
-- ============================================================================

-- 1. Route-Scoped Idempotency Keys (supports composite PK (route, key))
CREATE TABLE IF NOT EXISTS public.idempotency_keys (
  route TEXT NOT NULL,
  key TEXT NOT NULL,
  request_hash TEXT,
  status_code INTEGER,
  response_body JSONB,
  locked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '24 hours'),
  PRIMARY KEY (route, key)
);

CREATE INDEX IF NOT EXISTS idx_idempotency_keys_expires_at
  ON public.idempotency_keys (expires_at);

ALTER TABLE public.idempotency_keys ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Service role full access idempotency_keys" ON public.idempotency_keys;
CREATE POLICY "Service role full access idempotency_keys"
  ON public.idempotency_keys FOR ALL
  USING (auth.role() = 'service_role')
  WITH CHECK (auth.role() = 'service_role');

-- 2. Durable Background Job Queue (Processed via /api/cron-watchdog?mode=jobs)
CREATE TABLE IF NOT EXISTS public.background_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_type TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  last_error TEXT,
  run_after TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  locked_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_background_jobs_status_run_after
  ON public.background_jobs (status, run_after);

ALTER TABLE public.background_jobs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Service role manage background_jobs" ON public.background_jobs;
CREATE POLICY "Service role manage background_jobs"
  ON public.background_jobs FOR ALL
  USING (auth.role() = 'service_role')
  WITH CHECK (auth.role() = 'service_role');

DROP POLICY IF EXISTS "Admin read background_jobs" ON public.background_jobs;
CREATE POLICY "Admin read background_jobs"
  ON public.background_jobs FOR SELECT
  USING (EXISTS (
    SELECT 1 FROM public.admin_users au
    WHERE au.user_id = (SELECT auth.uid())
      AND COALESCE(au.is_active, true) = true
      AND LOWER(COALESCE(au.role, 'admin')) IN ('owner', 'admin', 'manager')
  ));

-- 3. Staff Argon2id / Scrypt PIN Hash v2 (alongside legacy pin_hash)
ALTER TABLE public.admin_users
  ADD COLUMN IF NOT EXISTS pin_hash_v2 TEXT;

-- 4. Printer Studio Controls on public.printer_settings
ALTER TABLE public.printer_settings
  ADD COLUMN IF NOT EXISTS auto_silent_print BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS bill_copies INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS kot_copies INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS bill_show_logo BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS bill_show_upi_qr BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS bill_header_text TEXT DEFAULT '';
