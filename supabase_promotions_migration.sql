-- ============================================================================
-- ZAFAR SARWAR TRADERS — HARDENED PROMOTION SYSTEM SQL MIGRATION
-- Target Database: Supabase PostgreSQL (public schema)
-- Mode: ADDITIVE, NON-DESTRUCTIVE, FAIL-FAST & IDEMPOTENT PREPARATION ONLY
--
-- MANDATORY SECURITY & BACKEND AUTHENTICATION PREREQUISITES:
-- 1. Trusted Backend Enforcement Required:
--    All identity-accepting promotion RPCs (`validate_promotion_or_coupon`,
--    `claim_promotion_voucher`, `get_customer_vouchers`,
--    `commit_order_promotion`, `submit_customer_order_with_promotion`,
--    `release_order_promotion`) are REVOKED from PUBLIC, anon, and
--    authenticated, and granted STRICTLY to `service_role`.
-- 2. Caller Identity Verification Contract (Before Calling Any RPC):
--    - `p_profile_id`: Must be derived strictly from a verified Supabase Auth
--      JWT (`auth.getUser(token)`) — never from raw request body fields.
--    - `p_visitor_id`: Must be verified via cryptographic HMAC signature
--      (`zst_visitor_token` / `x-visitor-token`) — never from unsigned JSON.
--    - `p_customer_phone`: Must be extracted and normalized server-side from
--      validated checkout/profile payloads.
--    - `p_customer_key`: Must be constructed server-side from the authenticated
--      identity (`prof:<uuid>`, `vis:<verified_visitor_id>`, or `phone:<norm>`).
-- 3. Trusted Product Pricing & City Fees:
--    - `validate_promotion_or_coupon` NEVER trusts client-supplied unit prices
--      when cart items are submitted; unknown or missing `product_id` entries
--      are rejected immediately, and prices are read strictly from `products`.
--    - Unknown or inactive `delivery_cities` entries are rejected explicitly.
-- 4. Legacy Compatibility Choice (`per_customer_limit = 1000`):
--    - Legacy coupons backfilled from `site_settings(id='config').checkout_settings`
--      (`ZSTNOV26`, `SAVE20`, `ZST2863`, `ZST5`) had no per-customer cap in JSON.
--      Setting `per_customer_limit = 1000` intentionally preserves repeat usage
--      compatibility for existing coupons while new coupons default to `1`.
-- ============================================================================


-- ============================================================================
-- SECTION 1: FAIL-FAST SCHEMA & COMPATIBILITY PRE-FLIGHT ASSERTIONS
-- Aborts immediately (RAISE EXCEPTION) if required live tables, columns,
-- column types, existing RPCs, or partial promotion tables are incompatible.
-- ============================================================================

DO $$
DECLARE
  v_missing TEXT := '';
  v_type TEXT;
BEGIN
  -- 1.1 Verify core base tables exist in public schema
  IF to_regclass('public.products') IS NULL THEN v_missing := v_missing || ' table:products'; END IF;
  IF to_regclass('public.categories') IS NULL THEN v_missing := v_missing || ' table:categories'; END IF;
  IF to_regclass('public.orders') IS NULL THEN v_missing := v_missing || ' table:orders'; END IF;
  IF to_regclass('public.profiles') IS NULL THEN v_missing := v_missing || ' table:profiles'; END IF;
  IF to_regclass('public.delivery_cities') IS NULL THEN v_missing := v_missing || ' table:delivery_cities'; END IF;
  IF to_regclass('public.site_settings') IS NULL THEN v_missing := v_missing || ' table:site_settings'; END IF;

  IF v_missing <> '' THEN
    RAISE EXCEPTION 'PRECHECK_FAILED: Missing required base table(s):%', v_missing;
  END IF;

  -- 1.2 Verify primary key types on referenced tables
  SELECT data_type INTO v_type FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = 'products' AND column_name = 'id';
  IF v_type NOT IN ('text', 'character varying') THEN
    RAISE EXCEPTION 'PRECHECK_FAILED: Expected public.products.id to be text/varchar, found %.', COALESCE(v_type, 'MISSING');
  END IF;

  SELECT data_type INTO v_type FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = 'categories' AND column_name = 'id';
  IF v_type NOT IN ('text', 'character varying') THEN
    RAISE EXCEPTION 'PRECHECK_FAILED: Expected public.categories.id to be text/varchar, found %.', COALESCE(v_type, 'MISSING');
  END IF;

  SELECT data_type INTO v_type FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = 'orders' AND column_name = 'id';
  IF v_type NOT IN ('text', 'character varying') THEN
    RAISE EXCEPTION 'PRECHECK_FAILED: Expected public.orders.id to be text/varchar, found %.', COALESCE(v_type, 'MISSING');
  END IF;

  SELECT data_type INTO v_type FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'id';
  IF v_type <> 'uuid' THEN
    RAISE EXCEPTION 'PRECHECK_FAILED: Expected public.profiles.id to be uuid, found %.', COALESCE(v_type, 'MISSING');
  END IF;

  -- 1.3 Verify required columns on products, delivery_cities, site_settings, orders
  IF (
    SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'products'
      AND column_name IN ('id', 'category_id', 'price', 'sale_price', 'sale_enabled')
  ) < 5 THEN
    RAISE EXCEPTION 'PRECHECK_FAILED: public.products is missing one or more required columns (id, category_id, price, sale_price, sale_enabled).';
  END IF;

  IF (
    SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'delivery_cities'
      AND column_name IN ('id', 'name', 'fee', 'active')
  ) < 4 THEN
    RAISE EXCEPTION 'PRECHECK_FAILED: public.delivery_cities is missing one or more required columns (id, name, fee, active).';
  END IF;

  IF (
    SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'site_settings'
      AND column_name IN ('id', 'checkout_settings')
  ) < 2 THEN
    RAISE EXCEPTION 'PRECHECK_FAILED: public.site_settings is missing required columns (id, checkout_settings).';
  END IF;

  IF (
    SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'orders'
      AND column_name IN (
        'id', 'subtotal', 'delivery_fee', 'discount_amount', 'coupon_code',
        'tax_amount', 'total_amount', 'is_advance_payment',
        'advance_percentage', 'advance_amount_required', 'advance_paid_amount',
        'remaining_cod_amount'
      )
  ) < 12 THEN
    RAISE EXCEPTION 'PRECHECK_FAILED: public.orders is missing expected financial/advance columns required by commit_order_promotion.';
  END IF;

  -- 1.4 Verify existing submit_customer_order(text, jsonb, jsonb) RPC exists
  IF to_regprocedure('public.submit_customer_order(text, jsonb, jsonb)') IS NULL THEN
    RAISE EXCEPTION 'PRECHECK_FAILED: Existing RPC public.submit_customer_order(text, jsonb, jsonb) not found.';
  END IF;

  -- 1.5 Guard against partially created promotion tables with incompatible PK types
  IF to_regclass('public.promotion_campaigns') IS NOT NULL THEN
    SELECT data_type INTO v_type FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'promotion_campaigns' AND column_name = 'id';
    IF v_type IS DISTINCT FROM 'uuid' THEN
      RAISE EXCEPTION 'PRECHECK_FAILED: Existing public.promotion_campaigns.id type is %, expected uuid.', COALESCE(v_type, 'MISSING');
    END IF;
  END IF;

  IF to_regclass('public.coupon_codes') IS NOT NULL THEN
    SELECT data_type INTO v_type FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'coupon_codes' AND column_name = 'id';
    IF v_type NOT IN ('text', 'character varying') THEN
      RAISE EXCEPTION 'PRECHECK_FAILED: Existing public.coupon_codes.id type is %, expected text.', COALESCE(v_type, 'MISSING');
    END IF;
  END IF;

  IF to_regclass('public.promotion_vouchers') IS NOT NULL THEN
    SELECT data_type INTO v_type FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'promotion_vouchers' AND column_name = 'id';
    IF v_type IS DISTINCT FROM 'uuid' THEN
      RAISE EXCEPTION 'PRECHECK_FAILED: Existing public.promotion_vouchers.id type is %, expected uuid.', COALESCE(v_type, 'MISSING');
    END IF;
  END IF;

  IF to_regclass('public.voucher_claims') IS NOT NULL THEN
    SELECT data_type INTO v_type FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'voucher_claims' AND column_name = 'id';
    IF v_type IS DISTINCT FROM 'uuid' THEN
      RAISE EXCEPTION 'PRECHECK_FAILED: Existing public.voucher_claims.id type is %, expected uuid.', COALESCE(v_type, 'MISSING');
    END IF;
  END IF;

  IF to_regclass('public.promotion_redemptions') IS NOT NULL THEN
    SELECT data_type INTO v_type FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'promotion_redemptions' AND column_name = 'id';
    IF v_type IS DISTINCT FROM 'uuid' THEN
      RAISE EXCEPTION 'PRECHECK_FAILED: Existing public.promotion_redemptions.id type is %, expected uuid.', COALESCE(v_type, 'MISSING');
    END IF;
  END IF;
END $$;

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE OR REPLACE FUNCTION public.update_promotion_updated_at_column()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;


-- ============================================================================
-- SECTION 2: CREATE / REPAIR MISSING PROMOTION TABLES, COLUMNS, CONSTRAINTS & INDEXES
-- Safe against partially existing tables without dropping existing objects.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 2.1 `public.promotion_campaigns`
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.promotion_campaigns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  banner_image_url TEXT,
  badge_text TEXT,
  offer_type TEXT NOT NULL DEFAULT 'percentage',
  discount_value NUMERIC(12,2) NOT NULL DEFAULT 0,
  max_discount_amount NUMERIC(12,2),
  min_order_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  starts_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'active',
  applies_to_all BOOLEAN NOT NULL DEFAULT true,
  eligible_product_ids TEXT[] NOT NULL DEFAULT '{}',
  eligible_category_ids TEXT[] NOT NULL DEFAULT '{}',
  eligible_city_ids TEXT[] NOT NULL DEFAULT '{}',
  auto_show_on_product BOOLEAN NOT NULL DEFAULT true,
  auto_show_in_cart BOOLEAN NOT NULL DEFAULT true,
  display_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Repair missing columns if table partially pre-existed
ALTER TABLE public.promotion_campaigns
  ADD COLUMN IF NOT EXISTS slug TEXT,
  ADD COLUMN IF NOT EXISTS name TEXT,
  ADD COLUMN IF NOT EXISTS description TEXT,
  ADD COLUMN IF NOT EXISTS banner_image_url TEXT,
  ADD COLUMN IF NOT EXISTS badge_text TEXT,
  ADD COLUMN IF NOT EXISTS offer_type TEXT NOT NULL DEFAULT 'percentage',
  ADD COLUMN IF NOT EXISTS discount_value NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS max_discount_amount NUMERIC(12,2),
  ADD COLUMN IF NOT EXISTS min_order_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS starts_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS applies_to_all BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS eligible_product_ids TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS eligible_category_ids TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS eligible_city_ids TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS auto_show_on_product BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS auto_show_in_cart BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS display_order INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DO $$
DECLARE
  v_rel REGCLASS := 'public.promotion_campaigns'::regclass;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'chk_promotion_campaigns_offer_type') THEN
    ALTER TABLE public.promotion_campaigns ADD CONSTRAINT chk_promotion_campaigns_offer_type
      CHECK (offer_type IN ('percentage', 'fixed', 'free_delivery', 'voucher_drop'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'chk_promotion_campaigns_discount_val') THEN
    ALTER TABLE public.promotion_campaigns ADD CONSTRAINT chk_promotion_campaigns_discount_val
      CHECK (discount_value >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'chk_promotion_campaigns_max_disc') THEN
    ALTER TABLE public.promotion_campaigns ADD CONSTRAINT chk_promotion_campaigns_max_disc
      CHECK (max_discount_amount IS NULL OR max_discount_amount >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'chk_promotion_campaigns_min_order') THEN
    ALTER TABLE public.promotion_campaigns ADD CONSTRAINT chk_promotion_campaigns_min_order
      CHECK (min_order_amount >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'chk_promotion_campaigns_status') THEN
    ALTER TABLE public.promotion_campaigns ADD CONSTRAINT chk_promotion_campaigns_status
      CHECK (status IN ('active', 'inactive', 'scheduled', 'expired'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'chk_promotion_campaigns_dates') THEN
    ALTER TABLE public.promotion_campaigns ADD CONSTRAINT chk_promotion_campaigns_dates
      CHECK (expires_at IS NULL OR starts_at IS NULL OR expires_at >= starts_at);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'chk_promotion_campaigns_pct_bounds') THEN
    ALTER TABLE public.promotion_campaigns ADD CONSTRAINT chk_promotion_campaigns_pct_bounds
      CHECK (offer_type <> 'percentage' OR discount_value <= 100);
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_promotion_campaigns_slug
  ON public.promotion_campaigns (LOWER(TRIM(slug)));

CREATE INDEX IF NOT EXISTS idx_promotion_campaigns_active_window
  ON public.promotion_campaigns (status, starts_at, expires_at, display_order);

CREATE INDEX IF NOT EXISTS idx_promotion_campaigns_eligible_products
  ON public.promotion_campaigns USING GIN (eligible_product_ids);

CREATE INDEX IF NOT EXISTS idx_promotion_campaigns_eligible_categories
  ON public.promotion_campaigns USING GIN (eligible_category_ids);

-- ----------------------------------------------------------------------------
-- 2.2 `public.coupon_codes`
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.coupon_codes (
  id TEXT PRIMARY KEY,
  campaign_id UUID,
  code TEXT NOT NULL,
  description TEXT,
  discount_type TEXT NOT NULL DEFAULT 'percentage',
  discount_value NUMERIC(12,2) NOT NULL DEFAULT 0,
  max_discount_amount NUMERIC(12,2),
  min_order_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  free_delivery BOOLEAN NOT NULL DEFAULT false,
  total_usage_limit INTEGER,
  per_customer_limit INTEGER NOT NULL DEFAULT 1,
  used_count INTEGER NOT NULL DEFAULT 0,
  starts_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  is_active BOOLEAN NOT NULL DEFAULT true,
  applies_to_all BOOLEAN NOT NULL DEFAULT true,
  eligible_product_ids TEXT[] NOT NULL DEFAULT '{}',
  eligible_category_ids TEXT[] NOT NULL DEFAULT '{}',
  eligible_city_ids TEXT[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.coupon_codes
  ADD COLUMN IF NOT EXISTS campaign_id UUID,
  ADD COLUMN IF NOT EXISTS code TEXT,
  ADD COLUMN IF NOT EXISTS description TEXT,
  ADD COLUMN IF NOT EXISTS discount_type TEXT NOT NULL DEFAULT 'percentage',
  ADD COLUMN IF NOT EXISTS discount_value NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS max_discount_amount NUMERIC(12,2),
  ADD COLUMN IF NOT EXISTS min_order_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS free_delivery BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS total_usage_limit INTEGER,
  ADD COLUMN IF NOT EXISTS per_customer_limit INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS used_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS starts_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS applies_to_all BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS eligible_product_ids TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS eligible_category_ids TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS eligible_city_ids TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DO $$
DECLARE
  v_rel REGCLASS := 'public.coupon_codes'::regclass;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'fk_coupon_codes_campaign_id') THEN
    ALTER TABLE public.coupon_codes ADD CONSTRAINT fk_coupon_codes_campaign_id
      FOREIGN KEY (campaign_id) REFERENCES public.promotion_campaigns(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'chk_coupon_codes_discount_type') THEN
    ALTER TABLE public.coupon_codes ADD CONSTRAINT chk_coupon_codes_discount_type
      CHECK (discount_type IN ('percentage', 'fixed', 'free_delivery'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'chk_coupon_codes_discount_val') THEN
    ALTER TABLE public.coupon_codes ADD CONSTRAINT chk_coupon_codes_discount_val
      CHECK (discount_value >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'chk_coupon_codes_max_disc') THEN
    ALTER TABLE public.coupon_codes ADD CONSTRAINT chk_coupon_codes_max_disc
      CHECK (max_discount_amount IS NULL OR max_discount_amount >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'chk_coupon_codes_min_order') THEN
    ALTER TABLE public.coupon_codes ADD CONSTRAINT chk_coupon_codes_min_order
      CHECK (min_order_amount >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'chk_coupon_codes_total_limit') THEN
    ALTER TABLE public.coupon_codes ADD CONSTRAINT chk_coupon_codes_total_limit
      CHECK (total_usage_limit IS NULL OR total_usage_limit > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'chk_coupon_codes_cust_limit') THEN
    ALTER TABLE public.coupon_codes ADD CONSTRAINT chk_coupon_codes_cust_limit
      CHECK (per_customer_limit > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'chk_coupon_codes_used_count') THEN
    ALTER TABLE public.coupon_codes ADD CONSTRAINT chk_coupon_codes_used_count
      CHECK (used_count >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'chk_coupon_codes_dates') THEN
    ALTER TABLE public.coupon_codes ADD CONSTRAINT chk_coupon_codes_dates
      CHECK (expires_at IS NULL OR starts_at IS NULL OR expires_at >= starts_at);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'chk_coupon_codes_pct_bounds') THEN
    ALTER TABLE public.coupon_codes ADD CONSTRAINT chk_coupon_codes_pct_bounds
      CHECK (discount_type <> 'percentage' OR discount_value <= 100);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'chk_coupon_codes_usage_cap') THEN
    ALTER TABLE public.coupon_codes ADD CONSTRAINT chk_coupon_codes_usage_cap
      CHECK (total_usage_limit IS NULL OR used_count <= total_usage_limit);
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_coupon_codes_code_upper
  ON public.coupon_codes (UPPER(TRIM(code)));

CREATE INDEX IF NOT EXISTS idx_coupon_codes_active_dates
  ON public.coupon_codes (is_active, starts_at, expires_at);

CREATE INDEX IF NOT EXISTS idx_coupon_codes_campaign
  ON public.coupon_codes (campaign_id);

-- ----------------------------------------------------------------------------
-- 2.3 `public.promotion_vouchers`
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.promotion_vouchers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id UUID NOT NULL,
  voucher_code TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  benefit_type TEXT NOT NULL DEFAULT 'percentage',
  benefit_value NUMERIC(12,2) NOT NULL DEFAULT 0,
  max_discount_amount NUMERIC(12,2),
  min_order_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  free_delivery BOOLEAN NOT NULL DEFAULT false,
  total_quantity INTEGER,
  claimed_count INTEGER NOT NULL DEFAULT 0,
  redeemed_count INTEGER NOT NULL DEFAULT 0,
  per_customer_claim_limit INTEGER NOT NULL DEFAULT 1,
  max_redemptions_per_claim INTEGER NOT NULL DEFAULT 1,
  starts_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  is_active BOOLEAN NOT NULL DEFAULT true,
  applies_to_all BOOLEAN NOT NULL DEFAULT true,
  eligible_product_ids TEXT[] NOT NULL DEFAULT '{}',
  eligible_category_ids TEXT[] NOT NULL DEFAULT '{}',
  eligible_city_ids TEXT[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.promotion_vouchers
  ADD COLUMN IF NOT EXISTS campaign_id UUID,
  ADD COLUMN IF NOT EXISTS voucher_code TEXT,
  ADD COLUMN IF NOT EXISTS title TEXT,
  ADD COLUMN IF NOT EXISTS description TEXT,
  ADD COLUMN IF NOT EXISTS benefit_type TEXT NOT NULL DEFAULT 'percentage',
  ADD COLUMN IF NOT EXISTS benefit_value NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS max_discount_amount NUMERIC(12,2),
  ADD COLUMN IF NOT EXISTS min_order_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS free_delivery BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS total_quantity INTEGER,
  ADD COLUMN IF NOT EXISTS claimed_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS redeemed_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS per_customer_claim_limit INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS max_redemptions_per_claim INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS starts_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS applies_to_all BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS eligible_product_ids TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS eligible_category_ids TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS eligible_city_ids TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DO $$
DECLARE
  v_rel REGCLASS := 'public.promotion_vouchers'::regclass;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'fk_promotion_vouchers_campaign_id') THEN
    ALTER TABLE public.promotion_vouchers ADD CONSTRAINT fk_promotion_vouchers_campaign_id
      FOREIGN KEY (campaign_id) REFERENCES public.promotion_campaigns(id) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'chk_promotion_vouchers_benefit_type') THEN
    ALTER TABLE public.promotion_vouchers ADD CONSTRAINT chk_promotion_vouchers_benefit_type
      CHECK (benefit_type IN ('percentage', 'fixed', 'free_delivery'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'chk_promotion_vouchers_benefit_val') THEN
    ALTER TABLE public.promotion_vouchers ADD CONSTRAINT chk_promotion_vouchers_benefit_val
      CHECK (benefit_value >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'chk_promotion_vouchers_max_disc') THEN
    ALTER TABLE public.promotion_vouchers ADD CONSTRAINT chk_promotion_vouchers_max_disc
      CHECK (max_discount_amount IS NULL OR max_discount_amount >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'chk_promotion_vouchers_min_order') THEN
    ALTER TABLE public.promotion_vouchers ADD CONSTRAINT chk_promotion_vouchers_min_order
      CHECK (min_order_amount >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'chk_promotion_vouchers_total_qty') THEN
    ALTER TABLE public.promotion_vouchers ADD CONSTRAINT chk_promotion_vouchers_total_qty
      CHECK (total_quantity IS NULL OR total_quantity > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'chk_promotion_vouchers_claimed_cnt') THEN
    ALTER TABLE public.promotion_vouchers ADD CONSTRAINT chk_promotion_vouchers_claimed_cnt
      CHECK (claimed_count >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'chk_promotion_vouchers_redeemed_cnt') THEN
    ALTER TABLE public.promotion_vouchers ADD CONSTRAINT chk_promotion_vouchers_redeemed_cnt
      CHECK (redeemed_count >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'chk_promotion_vouchers_cust_claim_limit') THEN
    ALTER TABLE public.promotion_vouchers ADD CONSTRAINT chk_promotion_vouchers_cust_claim_limit
      CHECK (per_customer_claim_limit > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'chk_promotion_vouchers_max_redemptions') THEN
    ALTER TABLE public.promotion_vouchers ADD CONSTRAINT chk_promotion_vouchers_max_redemptions
      CHECK (max_redemptions_per_claim > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'chk_promotion_vouchers_dates') THEN
    ALTER TABLE public.promotion_vouchers ADD CONSTRAINT chk_promotion_vouchers_dates
      CHECK (expires_at IS NULL OR starts_at IS NULL OR expires_at >= starts_at);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'chk_promotion_vouchers_pct_bounds') THEN
    ALTER TABLE public.promotion_vouchers ADD CONSTRAINT chk_promotion_vouchers_pct_bounds
      CHECK (benefit_type <> 'percentage' OR benefit_value <= 100);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'chk_promotion_vouchers_claim_quota') THEN
    ALTER TABLE public.promotion_vouchers ADD CONSTRAINT chk_promotion_vouchers_claim_quota
      CHECK (total_quantity IS NULL OR claimed_count <= total_quantity);
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_promotion_vouchers_code_upper
  ON public.promotion_vouchers (UPPER(TRIM(voucher_code)));

CREATE INDEX IF NOT EXISTS idx_promotion_vouchers_campaign_active
  ON public.promotion_vouchers (campaign_id, is_active, starts_at, expires_at);

-- ----------------------------------------------------------------------------
-- 2.4 `public.voucher_claims`
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.voucher_claims (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  voucher_id UUID NOT NULL,
  campaign_id UUID NOT NULL,
  profile_id UUID,
  visitor_id TEXT,
  customer_phone_norm TEXT,
  customer_identity_key TEXT NOT NULL,
  claim_seq INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'claimed',
  max_uses INTEGER NOT NULL DEFAULT 1,
  uses_remaining INTEGER NOT NULL DEFAULT 1,
  claimed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ,
  last_redeemed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.voucher_claims
  ADD COLUMN IF NOT EXISTS voucher_id UUID,
  ADD COLUMN IF NOT EXISTS campaign_id UUID,
  ADD COLUMN IF NOT EXISTS profile_id UUID,
  ADD COLUMN IF NOT EXISTS visitor_id TEXT,
  ADD COLUMN IF NOT EXISTS customer_phone_norm TEXT,
  ADD COLUMN IF NOT EXISTS customer_identity_key TEXT,
  ADD COLUMN IF NOT EXISTS claim_seq INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'claimed',
  ADD COLUMN IF NOT EXISTS max_uses INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS uses_remaining INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_redeemed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DO $$
DECLARE
  v_rel REGCLASS := 'public.voucher_claims'::regclass;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'fk_voucher_claims_voucher_id') THEN
    ALTER TABLE public.voucher_claims ADD CONSTRAINT fk_voucher_claims_voucher_id
      FOREIGN KEY (voucher_id) REFERENCES public.promotion_vouchers(id) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'fk_voucher_claims_campaign_id') THEN
    ALTER TABLE public.voucher_claims ADD CONSTRAINT fk_voucher_claims_campaign_id
      FOREIGN KEY (campaign_id) REFERENCES public.promotion_campaigns(id) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'fk_voucher_claims_profile_id') THEN
    ALTER TABLE public.voucher_claims ADD CONSTRAINT fk_voucher_claims_profile_id
      FOREIGN KEY (profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'chk_voucher_claims_seq') THEN
    ALTER TABLE public.voucher_claims ADD CONSTRAINT chk_voucher_claims_seq
      CHECK (claim_seq >= 1);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'chk_voucher_claims_status') THEN
    ALTER TABLE public.voucher_claims ADD CONSTRAINT chk_voucher_claims_status
      CHECK (status IN ('claimed', 'partially_redeemed', 'redeemed', 'expired', 'revoked'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'chk_voucher_claims_max_uses') THEN
    ALTER TABLE public.voucher_claims ADD CONSTRAINT chk_voucher_claims_max_uses
      CHECK (max_uses > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'chk_voucher_claims_uses_remaining') THEN
    ALTER TABLE public.voucher_claims ADD CONSTRAINT chk_voucher_claims_uses_remaining
      CHECK (uses_remaining >= 0 AND uses_remaining <= max_uses);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'uq_voucher_claims_voucher_identity_seq') THEN
    ALTER TABLE public.voucher_claims ADD CONSTRAINT uq_voucher_claims_voucher_identity_seq
      UNIQUE (voucher_id, customer_identity_key, claim_seq);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_voucher_claims_customer_status
  ON public.voucher_claims (customer_identity_key, status);

CREATE INDEX IF NOT EXISTS idx_voucher_claims_profile_id
  ON public.voucher_claims (profile_id)
  WHERE profile_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_voucher_claims_phone_norm
  ON public.voucher_claims (customer_phone_norm)
  WHERE customer_phone_norm IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_voucher_claims_voucher_id
  ON public.voucher_claims (voucher_id);

-- ----------------------------------------------------------------------------
-- 2.5 `public.promotion_redemptions`
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.promotion_redemptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id TEXT NOT NULL,
  promotion_kind TEXT NOT NULL,
  coupon_id TEXT,
  campaign_id UUID,
  voucher_id UUID,
  voucher_claim_id UUID,
  profile_id UUID,
  visitor_id TEXT,
  customer_phone_norm TEXT,
  customer_identity_key TEXT NOT NULL,
  applied_code TEXT,
  eligible_subtotal NUMERIC(12,2) NOT NULL DEFAULT 0,
  discount_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  delivery_discount_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  free_delivery_applied BOOLEAN NOT NULL DEFAULT false,
  status TEXT NOT NULL DEFAULT 'committed',
  release_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  released_at TIMESTAMPTZ
);

ALTER TABLE public.promotion_redemptions
  ADD COLUMN IF NOT EXISTS order_id TEXT,
  ADD COLUMN IF NOT EXISTS promotion_kind TEXT,
  ADD COLUMN IF NOT EXISTS coupon_id TEXT,
  ADD COLUMN IF NOT EXISTS campaign_id UUID,
  ADD COLUMN IF NOT EXISTS voucher_id UUID,
  ADD COLUMN IF NOT EXISTS voucher_claim_id UUID,
  ADD COLUMN IF NOT EXISTS profile_id UUID,
  ADD COLUMN IF NOT EXISTS visitor_id TEXT,
  ADD COLUMN IF NOT EXISTS customer_phone_norm TEXT,
  ADD COLUMN IF NOT EXISTS customer_identity_key TEXT,
  ADD COLUMN IF NOT EXISTS applied_code TEXT,
  ADD COLUMN IF NOT EXISTS eligible_subtotal NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS discount_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS delivery_discount_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS free_delivery_applied BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'committed',
  ADD COLUMN IF NOT EXISTS release_reason TEXT,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS released_at TIMESTAMPTZ;

DO $$
DECLARE
  v_rel REGCLASS := 'public.promotion_redemptions'::regclass;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'fk_promotion_redemptions_order_id') THEN
    ALTER TABLE public.promotion_redemptions ADD CONSTRAINT fk_promotion_redemptions_order_id
      FOREIGN KEY (order_id) REFERENCES public.orders(id) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'fk_promotion_redemptions_coupon_id') THEN
    ALTER TABLE public.promotion_redemptions ADD CONSTRAINT fk_promotion_redemptions_coupon_id
      FOREIGN KEY (coupon_id) REFERENCES public.coupon_codes(id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'fk_promotion_redemptions_campaign_id') THEN
    ALTER TABLE public.promotion_redemptions ADD CONSTRAINT fk_promotion_redemptions_campaign_id
      FOREIGN KEY (campaign_id) REFERENCES public.promotion_campaigns(id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'fk_promotion_redemptions_voucher_id') THEN
    ALTER TABLE public.promotion_redemptions ADD CONSTRAINT fk_promotion_redemptions_voucher_id
      FOREIGN KEY (voucher_id) REFERENCES public.promotion_vouchers(id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'fk_promotion_redemptions_claim_id') THEN
    ALTER TABLE public.promotion_redemptions ADD CONSTRAINT fk_promotion_redemptions_claim_id
      FOREIGN KEY (voucher_claim_id) REFERENCES public.voucher_claims(id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'fk_promotion_redemptions_profile_id') THEN
    ALTER TABLE public.promotion_redemptions ADD CONSTRAINT fk_promotion_redemptions_profile_id
      FOREIGN KEY (profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'chk_promotion_redemptions_kind') THEN
    ALTER TABLE public.promotion_redemptions ADD CONSTRAINT chk_promotion_redemptions_kind
      CHECK (promotion_kind IN ('coupon', 'voucher', 'campaign'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'chk_promotion_redemptions_elig_sub') THEN
    ALTER TABLE public.promotion_redemptions ADD CONSTRAINT chk_promotion_redemptions_elig_sub
      CHECK (eligible_subtotal >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'chk_promotion_redemptions_disc_amt') THEN
    ALTER TABLE public.promotion_redemptions ADD CONSTRAINT chk_promotion_redemptions_disc_amt
      CHECK (discount_amount >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'chk_promotion_redemptions_deliv_disc') THEN
    ALTER TABLE public.promotion_redemptions ADD CONSTRAINT chk_promotion_redemptions_deliv_disc
      CHECK (delivery_discount_amount >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_rel AND conname = 'chk_promotion_redemptions_status') THEN
    ALTER TABLE public.promotion_redemptions ADD CONSTRAINT chk_promotion_redemptions_status
      CHECK (status IN ('committed', 'released'));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_promotion_redemptions_order_kind_committed
  ON public.promotion_redemptions (order_id, promotion_kind)
  WHERE status = 'committed';

CREATE INDEX IF NOT EXISTS idx_promotion_redemptions_coupon_customer
  ON public.promotion_redemptions (coupon_id, customer_identity_key)
  WHERE status = 'committed' AND coupon_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_promotion_redemptions_coupon_phone
  ON public.promotion_redemptions (coupon_id, customer_phone_norm)
  WHERE status = 'committed' AND coupon_id IS NOT NULL AND customer_phone_norm IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_promotion_redemptions_coupon_profile
  ON public.promotion_redemptions (coupon_id, profile_id)
  WHERE status = 'committed' AND coupon_id IS NOT NULL AND profile_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_promotion_redemptions_voucher_claim
  ON public.promotion_redemptions (voucher_claim_id)
  WHERE status = 'committed' AND voucher_claim_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_promotion_redemptions_order_id
  ON public.promotion_redemptions (order_id);


-- ============================================================================
-- SECTION 3: ADDITIVE PROMOTION COLUMNS ON EXISTING `public.orders` TABLE
-- ============================================================================

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS promotion_source TEXT,
  ADD COLUMN IF NOT EXISTS coupon_id TEXT,
  ADD COLUMN IF NOT EXISTS promotion_campaign_id UUID,
  ADD COLUMN IF NOT EXISTS voucher_id UUID,
  ADD COLUMN IF NOT EXISTS voucher_claim_id UUID,
  ADD COLUMN IF NOT EXISTS applied_coupon_code TEXT,
  ADD COLUMN IF NOT EXISTS promotion_discount_type TEXT,
  ADD COLUMN IF NOT EXISTS promotion_discount_amount NUMERIC(12,2) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS free_delivery_applied BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS delivery_discount_amount NUMERIC(12,2) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS customer_identity_key TEXT;

DO $$
DECLARE
  v_orders_rel REGCLASS := 'public.orders'::regclass;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_orders_rel AND conname = 'fk_orders_coupon_id') THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT fk_orders_coupon_id
      FOREIGN KEY (coupon_id) REFERENCES public.coupon_codes(id) ON DELETE SET NULL;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_orders_rel AND conname = 'fk_orders_promotion_campaign_id') THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT fk_orders_promotion_campaign_id
      FOREIGN KEY (promotion_campaign_id) REFERENCES public.promotion_campaigns(id) ON DELETE SET NULL;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_orders_rel AND conname = 'fk_orders_voucher_id') THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT fk_orders_voucher_id
      FOREIGN KEY (voucher_id) REFERENCES public.promotion_vouchers(id) ON DELETE SET NULL;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_orders_rel AND conname = 'fk_orders_voucher_claim_id') THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT fk_orders_voucher_claim_id
      FOREIGN KEY (voucher_claim_id) REFERENCES public.voucher_claims(id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_orders_applied_coupon_code
  ON public.orders (UPPER(TRIM(applied_coupon_code)))
  WHERE applied_coupon_code IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_orders_coupon_id
  ON public.orders (coupon_id)
  WHERE coupon_id IS NOT NULL;


-- ============================================================================
-- SECTION 4: UPDATED_AT TRIGGERS FOR NEW PROMOTION TABLES (IDEMPOTENT)
-- Checks `tgrelid` explicitly to avoid cross-table name collisions.
-- ============================================================================

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'public.promotion_campaigns'::regclass
      AND tgname = 'trg_promotion_campaigns_updated_at'
  ) THEN
    CREATE TRIGGER trg_promotion_campaigns_updated_at
      BEFORE UPDATE ON public.promotion_campaigns
      FOR EACH ROW EXECUTE FUNCTION public.update_promotion_updated_at_column();
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'public.coupon_codes'::regclass
      AND tgname = 'trg_coupon_codes_updated_at'
  ) THEN
    CREATE TRIGGER trg_coupon_codes_updated_at
      BEFORE UPDATE ON public.coupon_codes
      FOR EACH ROW EXECUTE FUNCTION public.update_promotion_updated_at_column();
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'public.promotion_vouchers'::regclass
      AND tgname = 'trg_promotion_vouchers_updated_at'
  ) THEN
    CREATE TRIGGER trg_promotion_vouchers_updated_at
      BEFORE UPDATE ON public.promotion_vouchers
      FOR EACH ROW EXECUTE FUNCTION public.update_promotion_updated_at_column();
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'public.voucher_claims'::regclass
      AND tgname = 'trg_voucher_claims_updated_at'
  ) THEN
    CREATE TRIGGER trg_voucher_claims_updated_at
      BEFORE UPDATE ON public.voucher_claims
      FOR EACH ROW EXECUTE FUNCTION public.update_promotion_updated_at_column();
  END IF;
END $$;


-- ============================================================================
-- SECTION 5: SAFE, IDEMPOTENT & FAIL-SAFE BACKFILL OF EXISTING COUPONS
-- Reads `site_settings(id = 'config').checkout_settings -> 'coupons'`.
-- Preserves `ZSTNOV26`, `SAVE20`, `ZST2863`, `ZST5` without modifying `site_settings`.
--
-- LEGACY COMPATIBILITY CHOICE (`per_customer_limit = 1000`):
-- Legacy JSON coupons had no per-customer cap; repeat usage was allowed up to
-- expiry. Assigning `per_customer_limit = 1000` intentionally preserves legacy
-- behavior so migration does not unexpectedly block repeat orders on `ZSTNOV26`
-- or `ZST2863`. Admins may lower `per_customer_limit` per coupon at any time.
-- ============================================================================

DO $$
DECLARE
  v_has_config BOOLEAN := false;
  v_coupons JSONB;
  v_item JSONB;
  v_id TEXT;
  v_code TEXT;
  v_desc TEXT;
  v_pct NUMERIC;
  v_fixed NUMERIC;
  v_disc_type TEXT;
  v_disc_val NUMERIC;
  v_min_amt NUMERIC;
  v_max_disc NUMERIC;
  v_is_active BOOLEAN;
  v_usage_cnt INTEGER;
  v_exp_raw TEXT;
  v_expires_at TIMESTAMPTZ;
  v_created_at TIMESTAMPTZ;
  v_updated_at TIMESTAMPTZ;
  v_migrated INTEGER := 0;
  v_existing INTEGER := 0;
  v_malformed INTEGER := 0;
BEGIN
  SELECT true, checkout_settings->'coupons'
  INTO v_has_config, v_coupons
  FROM public.site_settings
  WHERE id = 'config'
  LIMIT 1;

  IF NOT COALESCE(v_has_config, false) THEN
    RAISE EXCEPTION 'BACKFILL_FAILED: site_settings row with id = ''config'' does not exist.';
  END IF;

  IF v_coupons IS NULL THEN
    RAISE NOTICE 'site_settings(id=config).checkout_settings->coupons is NULL. No legacy coupons to migrate.';
    RETURN;
  END IF;

  IF jsonb_typeof(v_coupons) <> 'array' THEN
    RAISE EXCEPTION 'BACKFILL_FAILED: Expected site_settings(id=config).checkout_settings->coupons to be a JSON array, got %.', jsonb_typeof(v_coupons);
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(v_coupons)
  LOOP
    IF v_item IS NULL OR jsonb_typeof(v_item) <> 'object' THEN
      v_malformed := v_malformed + 1;
      CONTINUE;
    END IF;

    v_code := UPPER(TRIM(COALESCE(v_item->>'code', '')));
    IF v_code = '' THEN
      v_malformed := v_malformed + 1;
      CONTINUE;
    END IF;

    v_id := NULLIF(TRIM(COALESCE(v_item->>'id', '')), '');
    IF v_id IS NULL THEN
      v_id := 'coupon-' || LOWER(REGEXP_REPLACE(v_code, '[^A-Z0-9]+', '-', 'g'));
    END IF;

    v_desc := NULLIF(TRIM(COALESCE(v_item->>'description', '')), '');

    BEGIN
      v_pct := GREATEST(0, LEAST(100, COALESCE(NULLIF(TRIM(v_item->>'discountPercentage'), '')::NUMERIC, 0)));
    EXCEPTION WHEN OTHERS THEN
      v_pct := 0;
    END;

    BEGIN
      v_fixed := GREATEST(0, COALESCE(NULLIF(TRIM(v_item->>'discountAmount'), '')::NUMERIC, 0));
    EXCEPTION WHEN OTHERS THEN
      v_fixed := 0;
    END;

    IF v_pct > 0 THEN
      v_disc_type := 'percentage';
      v_disc_val := v_pct;
    ELSIF v_fixed > 0 THEN
      v_disc_type := 'fixed';
      v_disc_val := v_fixed;
    ELSE
      v_disc_type := 'percentage';
      v_disc_val := 0;
    END IF;

    BEGIN
      v_min_amt := GREATEST(0, COALESCE(NULLIF(TRIM(v_item->>'minOrderAmount'), '')::NUMERIC, 0));
    EXCEPTION WHEN OTHERS THEN
      v_min_amt := 0;
    END;

    BEGIN
      v_max_disc := NULLIF(TRIM(v_item->>'maxDiscountAmount'), '')::NUMERIC;
      IF v_max_disc IS NOT NULL AND v_max_disc <= 0 THEN
        v_max_disc := NULL;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_max_disc := NULL;
    END;

    BEGIN
      v_is_active := COALESCE((v_item->>'isEnabled')::BOOLEAN, true);
    EXCEPTION WHEN OTHERS THEN
      v_is_active := true;
    END;

    BEGIN
      v_usage_cnt := GREATEST(0, COALESCE(NULLIF(TRIM(v_item->>'usageCount'), '')::INTEGER, 0));
    EXCEPTION WHEN OTHERS THEN
      v_usage_cnt := 0;
    END;

    -- Preserve YYYY-MM-DD end-of-day inclusive expiry in Asia/Karachi (+05:00)
    v_expires_at := NULL;
    v_exp_raw := NULLIF(TRIM(COALESCE(v_item->>'expiryDate', '')), '');
    IF v_exp_raw IS NOT NULL THEN
      BEGIN
        IF v_exp_raw ~ '^\d{4}-\d{2}-\d{2}$' THEN
          v_expires_at := (v_exp_raw || 'T23:59:59.999+05:00')::TIMESTAMPTZ;
        ELSE
          v_expires_at := v_exp_raw::TIMESTAMPTZ;
        END IF;
      EXCEPTION WHEN OTHERS THEN
        v_expires_at := NULL;
      END;
    END IF;

    BEGIN
      v_created_at := COALESCE(NULLIF(TRIM(v_item->>'createdAt'), '')::TIMESTAMPTZ, NOW());
    EXCEPTION WHEN OTHERS THEN
      v_created_at := NOW();
    END;

    BEGIN
      v_updated_at := COALESCE(NULLIF(TRIM(v_item->>'updatedAt'), '')::TIMESTAMPTZ, v_created_at, NOW());
    EXCEPTION WHEN OTHERS THEN
      v_updated_at := NOW();
    END;

    IF NOT EXISTS (
      SELECT 1 FROM public.coupon_codes c
      WHERE c.id = v_id OR UPPER(TRIM(c.code)) = v_code
    ) THEN
      INSERT INTO public.coupon_codes (
        id,
        code,
        description,
        discount_type,
        discount_value,
        max_discount_amount,
        min_order_amount,
        free_delivery,
        total_usage_limit,
        per_customer_limit,
        used_count,
        starts_at,
        expires_at,
        is_active,
        applies_to_all,
        created_at,
        updated_at
      ) VALUES (
        v_id,
        v_code,
        v_desc,
        v_disc_type,
        v_disc_val,
        v_max_disc,
        v_min_amt,
        false,
        NULL,
        1000, -- Intentional compatibility limit for legacy unlimited-repeat coupons
        v_usage_cnt,
        NULL,
        v_expires_at,
        v_is_active,
        true,
        v_created_at,
        v_updated_at
      );
      v_migrated := v_migrated + 1;
    ELSE
      v_existing := v_existing + 1;
    END IF;
  END LOOP;

  IF v_malformed > 0 THEN
    RAISE EXCEPTION 'BACKFILL_FAILED: Encountered % malformed coupon entry/entries in site_settings.checkout_settings->coupons.', v_malformed;
  END IF;

  RAISE NOTICE 'Legacy coupon backfill complete: inserted %, already present %.', v_migrated, v_existing;
END $$;


-- ============================================================================
-- SECTION 6: ROW-LEVEL SECURITY (RLS), GRANTS & PRIVACY HARDENING
-- ============================================================================

ALTER TABLE public.promotion_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.coupon_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.promotion_vouchers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.voucher_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.promotion_redemptions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.promotion_campaigns FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.coupon_codes FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.promotion_vouchers FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.voucher_claims FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.promotion_redemptions FROM PUBLIC, anon, authenticated;

GRANT SELECT ON public.promotion_campaigns TO anon, authenticated;
GRANT SELECT ON public.promotion_vouchers TO anon, authenticated;
GRANT SELECT ON public.voucher_claims TO authenticated;

GRANT ALL ON public.promotion_campaigns TO service_role;
GRANT ALL ON public.coupon_codes TO service_role;
GRANT ALL ON public.promotion_vouchers TO service_role;
GRANT ALL ON public.voucher_claims TO service_role;
GRANT ALL ON public.promotion_redemptions TO service_role;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'promotion_campaigns'
      AND policyname = 'Public read currently active promotion_campaigns'
  ) THEN
    CREATE POLICY "Public read currently active promotion_campaigns"
      ON public.promotion_campaigns
      FOR SELECT
      TO anon, authenticated
      USING (
        status = 'active'
        AND (starts_at IS NULL OR NOW() >= starts_at)
        AND (expires_at IS NULL OR NOW() <= expires_at)
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'promotion_vouchers'
      AND policyname = 'Public read currently active promotion_vouchers'
  ) THEN
    CREATE POLICY "Public read currently active promotion_vouchers"
      ON public.promotion_vouchers
      FOR SELECT
      TO anon, authenticated
      USING (
        is_active = true
        AND (starts_at IS NULL OR NOW() >= starts_at)
        AND (expires_at IS NULL OR NOW() <= expires_at)
        AND EXISTS (
          SELECT 1 FROM public.promotion_campaigns c
          WHERE c.id = promotion_vouchers.campaign_id
            AND c.status = 'active'
            AND (c.starts_at IS NULL OR NOW() >= c.starts_at)
            AND (c.expires_at IS NULL OR NOW() <= c.expires_at)
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'voucher_claims'
      AND policyname = 'Authenticated users read own voucher_claims'
  ) THEN
    CREATE POLICY "Authenticated users read own voucher_claims"
      ON public.voucher_claims
      FOR SELECT
      TO authenticated
      USING (auth.uid() IS NOT NULL AND profile_id = auth.uid());
  END IF;
END $$;


-- ============================================================================
-- SECTION 7: HARDENED ATOMIC RPC FUNCTIONS (SECURITY DEFINER)
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 7.1 Phone normalization helper
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.normalize_promotion_phone(p_phone TEXT)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_digits TEXT;
BEGIN
  v_digits := REGEXP_REPLACE(COALESCE(p_phone, ''), '\D', '', 'g');
  IF LENGTH(v_digits) = 0 THEN
    RETURN NULL;
  END IF;
  IF LENGTH(v_digits) > 10 THEN
    RETURN RIGHT(v_digits, 10);
  END IF;
  RETURN v_digits;
END;
$$;

-- ----------------------------------------------------------------------------
-- 7.2 `public.validate_promotion_or_coupon`
-- Authoritative promotion & coupon validator (service_role ONLY):
-- - Rejects unknown or missing `product_id` when cart items are provided; NEVER
--   trusts client-supplied `unit_price` / `numericPrice`.
-- - Rejects unknown or inactive `delivery_cities`; requires an active city when
--   `p_shipping_city` is provided or when offer has free delivery / city rules.
-- - Enforces schedule, min purchase, max cap, free delivery, total usage limit,
--   and per-customer usage limit across identity key, phone, and profile_id.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.validate_promotion_or_coupon(
  p_code TEXT DEFAULT NULL,
  p_voucher_claim_id UUID DEFAULT NULL,
  p_order_subtotal NUMERIC DEFAULT 0,
  p_items JSONB DEFAULT '[]'::jsonb,
  p_shipping_city TEXT DEFAULT NULL,
  p_customer_key TEXT DEFAULT NULL,
  p_customer_phone TEXT DEFAULT NULL,
  p_profile_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_clean_code TEXT := UPPER(TRIM(COALESCE(p_code, '')));
  v_raw_city TEXT := NULLIF(TRIM(COALESCE(p_shipping_city, '')), '');
  v_phone_norm TEXT := public.normalize_promotion_phone(p_customer_phone);
  v_cust_key TEXT := NULLIF(TRIM(COALESCE(p_customer_key, '')), '');
  v_city_rec RECORD;
  v_city_id TEXT := NULL;
  v_delivery_fee NUMERIC := 0;

  v_coupon public.coupon_codes%ROWTYPE;
  v_claim public.voucher_claims%ROWTYPE;
  v_voucher public.promotion_vouchers%ROWTYPE;
  v_campaign public.promotion_campaigns%ROWTYPE;

  v_kind TEXT;
  v_disc_type TEXT;
  v_disc_val NUMERIC := 0;
  v_max_cap NUMERIC := NULL;
  v_min_order NUMERIC := 0;
  v_free_delivery BOOLEAN := false;
  v_applies_to_all BOOLEAN := true;
  v_elig_products TEXT[] := '{}';
  v_elig_categories TEXT[] := '{}';
  v_elig_cities TEXT[] := '{}';

  v_item JSONB;
  v_prod RECORD;
  v_pid TEXT;
  v_cid TEXT;
  v_qty_raw TEXT;
  v_qty INTEGER;
  v_unit_price NUMERIC;
  v_line_total NUMERIC;
  v_item_eligible BOOLEAN;
  v_computed_subtotal NUMERIC := 0;
  v_eligible_subtotal NUMERIC := 0;
  v_has_eligible_item BOOLEAN := false;

  v_cust_used_count INTEGER := 0;
  v_discount_amount NUMERIC := 0;
  v_delivery_discount NUMERIC := 0;
BEGIN
  -- Validate profile_id if provided
  IF p_profile_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_profile_id) THEN
      RETURN jsonb_build_object('valid', false, 'error', 'Customer profile does not exist.');
    END IF;
    IF v_cust_key IS NOT NULL AND v_cust_key LIKE 'prof:%' AND v_cust_key <> ('prof:' || p_profile_id::text) THEN
      RETURN jsonb_build_object('valid', false, 'error', 'Customer identity mismatch.');
    END IF;
  END IF;

  -- Validate customer phone if provided
  IF NULLIF(TRIM(COALESCE(p_customer_phone, '')), '') IS NOT NULL
     AND (v_phone_norm IS NULL OR LENGTH(v_phone_norm) < 7) THEN
    RETURN jsonb_build_object('valid', false, 'error', 'Invalid customer phone number format.');
  END IF;

  -- Validate shipping city strictly against live delivery_cities (`fee`, `active`)
  IF v_raw_city IS NOT NULL THEN
    SELECT id, fee, active
    INTO v_city_rec
    FROM public.delivery_cities
    WHERE LOWER(TRIM(name)) = LOWER(v_raw_city) OR id = v_raw_city
    LIMIT 1;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('valid', false, 'error', 'Invalid or unsupported delivery city.');
    END IF;

    IF COALESCE(v_city_rec.active, false) = false THEN
      RETURN jsonb_build_object('valid', false, 'error', 'Delivery is currently unavailable for the selected city.');
    END IF;

    v_city_id := v_city_rec.id;
    v_delivery_fee := GREATEST(0, COALESCE(v_city_rec.fee, 0));
  END IF;

  -- Resolve target promotion source: Voucher Claim OR Coupon Code
  IF p_voucher_claim_id IS NOT NULL THEN
    SELECT * INTO v_claim FROM public.voucher_claims WHERE id = p_voucher_claim_id;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('valid', false, 'error', 'Claimed voucher not found.');
    END IF;

    -- Verify caller owns this claim across provided verified identifiers
    IF v_cust_key IS NULL AND p_profile_id IS NULL AND v_phone_norm IS NULL THEN
      RETURN jsonb_build_object('valid', false, 'error', 'Verified customer identity is required to use a voucher.');
    END IF;

    IF NOT (
      (v_cust_key IS NOT NULL AND v_claim.customer_identity_key = v_cust_key)
      OR (p_profile_id IS NOT NULL AND v_claim.profile_id = p_profile_id)
      OR (v_phone_norm IS NOT NULL AND v_claim.customer_phone_norm = v_phone_norm)
    ) THEN
      RETURN jsonb_build_object('valid', false, 'error', 'This voucher belongs to a different customer.');
    END IF;

    IF v_claim.status IN ('redeemed', 'revoked', 'expired') OR v_claim.uses_remaining <= 0 THEN
      RETURN jsonb_build_object('valid', false, 'error', 'This voucher has already been used or revoked.');
    END IF;

    IF v_claim.expires_at IS NOT NULL AND NOW() > v_claim.expires_at THEN
      RETURN jsonb_build_object('valid', false, 'error', 'This claimed voucher has expired.');
    END IF;

    SELECT * INTO v_voucher FROM public.promotion_vouchers WHERE id = v_claim.voucher_id;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('valid', false, 'error', 'Voucher campaign is unavailable.');
    END IF;

    SELECT * INTO v_campaign FROM public.promotion_campaigns WHERE id = v_claim.campaign_id;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('valid', false, 'error', 'Voucher campaign is unavailable.');
    END IF;

    IF v_voucher.is_active = false OR v_campaign.status <> 'active' THEN
      RETURN jsonb_build_object('valid', false, 'error', 'This voucher offer is currently inactive.');
    END IF;

    IF (v_voucher.starts_at IS NOT NULL AND NOW() < v_voucher.starts_at)
       OR (v_campaign.starts_at IS NOT NULL AND NOW() < v_campaign.starts_at) THEN
      RETURN jsonb_build_object('valid', false, 'error', 'This voucher campaign has not started yet.');
    END IF;

    IF (v_voucher.expires_at IS NOT NULL AND NOW() > v_voucher.expires_at)
       OR (v_campaign.expires_at IS NOT NULL AND NOW() > v_campaign.expires_at) THEN
      RETURN jsonb_build_object('valid', false, 'error', 'This voucher campaign has expired.');
    END IF;

    v_kind := 'voucher';
    v_clean_code := UPPER(TRIM(v_voucher.voucher_code));
    v_disc_type := v_voucher.benefit_type;
    v_disc_val := v_voucher.benefit_value;
    v_max_cap := v_voucher.max_discount_amount;
    v_min_order := GREATEST(0, COALESCE(v_voucher.min_order_amount, 0));
    v_free_delivery := COALESCE(v_voucher.free_delivery, false) OR (v_voucher.benefit_type = 'free_delivery');
    v_applies_to_all := COALESCE(v_voucher.applies_to_all, true) AND COALESCE(v_campaign.applies_to_all, true);
    v_elig_products := COALESCE(v_voucher.eligible_product_ids, '{}');
    IF ARRAY_LENGTH(v_elig_products, 1) IS NULL THEN
      v_elig_products := COALESCE(v_campaign.eligible_product_ids, '{}');
    END IF;
    v_elig_categories := COALESCE(v_voucher.eligible_category_ids, '{}');
    IF ARRAY_LENGTH(v_elig_categories, 1) IS NULL THEN
      v_elig_categories := COALESCE(v_campaign.eligible_category_ids, '{}');
    END IF;
    v_elig_cities := COALESCE(v_voucher.eligible_city_ids, '{}');
    IF ARRAY_LENGTH(v_elig_cities, 1) IS NULL THEN
      v_elig_cities := COALESCE(v_campaign.eligible_city_ids, '{}');
    END IF;

  ELSIF v_clean_code <> '' THEN
    SELECT * INTO v_coupon
    FROM public.coupon_codes
    WHERE UPPER(TRIM(code)) = v_clean_code
    LIMIT 1;

    IF NOT FOUND OR v_coupon.is_active = false THEN
      RETURN jsonb_build_object('valid', false, 'error', 'Invalid or unavailable promo code.');
    END IF;

    IF v_coupon.starts_at IS NOT NULL AND NOW() < v_coupon.starts_at THEN
      RETURN jsonb_build_object('valid', false, 'error', 'This promo code is not active yet.');
    END IF;

    IF v_coupon.expires_at IS NOT NULL AND NOW() > v_coupon.expires_at THEN
      RETURN jsonb_build_object('valid', false, 'error', 'This promo code has expired.');
    END IF;

    IF v_coupon.total_usage_limit IS NOT NULL AND v_coupon.used_count >= v_coupon.total_usage_limit THEN
      RETURN jsonb_build_object('valid', false, 'error', 'This promo code has reached its maximum usage limit.');
    END IF;

    IF v_cust_key IS NOT NULL OR p_profile_id IS NOT NULL OR v_phone_norm IS NOT NULL THEN
      SELECT COUNT(*)::INTEGER
      INTO v_cust_used_count
      FROM public.promotion_redemptions r
      WHERE r.coupon_id = v_coupon.id
        AND r.status = 'committed'
        AND (
          (v_cust_key IS NOT NULL AND r.customer_identity_key = v_cust_key)
          OR (p_profile_id IS NOT NULL AND r.profile_id = p_profile_id)
          OR (v_phone_norm IS NOT NULL AND r.customer_phone_norm = v_phone_norm)
        );

      IF v_cust_used_count >= v_coupon.per_customer_limit THEN
        RETURN jsonb_build_object('valid', false, 'error', 'You have already reached the usage limit for this promo code.');
      END IF;
    END IF;

    v_kind := 'coupon';
    v_disc_type := v_coupon.discount_type;
    v_disc_val := v_coupon.discount_value;
    v_max_cap := v_coupon.max_discount_amount;
    v_min_order := GREATEST(0, COALESCE(v_coupon.min_order_amount, 0));
    v_free_delivery := COALESCE(v_coupon.free_delivery, false) OR (v_coupon.discount_type = 'free_delivery');
    v_applies_to_all := COALESCE(v_coupon.applies_to_all, true);
    v_elig_products := COALESCE(v_coupon.eligible_product_ids, '{}');
    v_elig_categories := COALESCE(v_coupon.eligible_category_ids, '{}');
    v_elig_cities := COALESCE(v_coupon.eligible_city_ids, '{}');
  ELSE
    RETURN jsonb_build_object('valid', false, 'error', 'Invalid or unavailable promo code.');
  END IF;

  -- Check delivery city eligibility (require active city if restricted or free delivery)
  IF (ARRAY_LENGTH(v_elig_cities, 1) IS NOT NULL AND ARRAY_LENGTH(v_elig_cities, 1) > 0) THEN
    IF v_city_id IS NULL THEN
      RETURN jsonb_build_object('valid', false, 'error', 'Please select a valid delivery city for this promotion.');
    END IF;
    IF NOT (v_city_id = ANY(v_elig_cities)) THEN
      RETURN jsonb_build_object('valid', false, 'error', 'This promotion is not valid for the selected delivery city.');
    END IF;
  END IF;

  IF p_items IS NOT NULL AND jsonb_typeof(p_items) <> 'array' THEN
    RETURN jsonb_build_object('valid', false, 'error', 'Invalid cart items format.');
  END IF;

  -- Authoritative server-side cart calculation from verified DB products ONLY
  IF p_items IS NOT NULL AND jsonb_array_length(p_items) > 0 THEN
    FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
    LOOP
      IF v_item IS NULL OR jsonb_typeof(v_item) <> 'object' THEN
        RETURN jsonb_build_object('valid', false, 'error', 'Invalid cart item entry.');
      END IF;

      v_pid := COALESCE(NULLIF(TRIM(v_item->>'product_id'), ''), NULLIF(TRIM(v_item->>'productId'), ''));
      IF v_pid IS NULL THEN
        RETURN jsonb_build_object('valid', false, 'error', 'Every cart item must include a valid product ID.');
      END IF;

      v_qty_raw := NULLIF(TRIM(COALESCE(v_item->>'quantity', '')), '');
      IF v_qty_raw IS NULL OR v_qty_raw !~ '^\d+$' THEN
        RETURN jsonb_build_object('valid', false, 'error', 'Invalid item quantity for product ' || v_pid || '.');
      END IF;
      v_qty := v_qty_raw::INTEGER;
      IF v_qty < 1 OR v_qty > 500 THEN
        RETURN jsonb_build_object('valid', false, 'error', 'Item quantity out of allowed bounds for product ' || v_pid || '.');
      END IF;

      SELECT id, category_id, price, sale_price, sale_enabled
      INTO v_prod
      FROM public.products
      WHERE id = v_pid
      LIMIT 1;

      IF NOT FOUND THEN
        RETURN jsonb_build_object('valid', false, 'error', 'Unknown or unavailable product ID: ' || v_pid || '.');
      END IF;

      v_cid := NULLIF(TRIM(COALESCE(v_prod.category_id, '')), '');

      IF COALESCE(v_prod.sale_enabled, false) = true
         AND v_prod.sale_price IS NOT NULL
         AND v_prod.sale_price > 0 THEN
        v_unit_price := v_prod.sale_price;
      ELSE
        v_unit_price := GREATEST(0, COALESCE(v_prod.price, 0));
      END IF;

      v_line_total := ROUND(v_unit_price * v_qty, 2);
      v_computed_subtotal := v_computed_subtotal + v_line_total;

      v_item_eligible := false;
      IF v_applies_to_all
         AND (ARRAY_LENGTH(v_elig_products, 1) IS NULL)
         AND (ARRAY_LENGTH(v_elig_categories, 1) IS NULL) THEN
        v_item_eligible := true;
      ELSE
        IF v_pid = ANY(v_elig_products) THEN
          v_item_eligible := true;
        ELSIF v_cid IS NOT NULL AND v_cid = ANY(v_elig_categories) THEN
          v_item_eligible := true;
        END IF;
      END IF;

      IF v_item_eligible THEN
        v_eligible_subtotal := v_eligible_subtotal + v_line_total;
        v_has_eligible_item := true;
      END IF;
    END LOOP;
  ELSE
    -- Subtotal-only preview mode (allowed only for global offers; commit_order_promotion always requires p_items)
    v_computed_subtotal := GREATEST(0, COALESCE(p_order_subtotal, 0));
    IF v_applies_to_all
       AND (ARRAY_LENGTH(v_elig_products, 1) IS NULL)
       AND (ARRAY_LENGTH(v_elig_categories, 1) IS NULL) THEN
      v_eligible_subtotal := v_computed_subtotal;
      v_has_eligible_item := true;
    END IF;
  END IF;

  IF NOT v_has_eligible_item OR v_eligible_subtotal <= 0 THEN
    RETURN jsonb_build_object('valid', false, 'error', 'No items in your cart qualify for this promotion.');
  END IF;

  IF v_min_order > 0 AND v_computed_subtotal < v_min_order THEN
    RETURN jsonb_build_object(
      'valid', false,
      'error', 'Minimum order subtotal of Rs. ' || TO_CHAR(v_min_order, 'FM999,999,999') || ' is required for this promotion.'
    );
  END IF;

  IF v_disc_type = 'percentage' THEN
    v_discount_amount := ROUND((v_eligible_subtotal * LEAST(100, GREATEST(0, v_disc_val))) / 100.0);
    IF v_max_cap IS NOT NULL AND v_max_cap > 0 THEN
      v_discount_amount := LEAST(v_discount_amount, v_max_cap);
    END IF;
  ELSIF v_disc_type = 'fixed' THEN
    v_discount_amount := ROUND(GREATEST(0, v_disc_val));
    IF v_max_cap IS NOT NULL AND v_max_cap > 0 THEN
      v_discount_amount := LEAST(v_discount_amount, v_max_cap);
    END IF;
  ELSIF v_disc_type = 'free_delivery' THEN
    v_discount_amount := 0;
  END IF;

  v_discount_amount := LEAST(v_discount_amount, v_eligible_subtotal);

  IF v_free_delivery AND v_delivery_fee > 0 THEN
    v_delivery_discount := v_delivery_fee;
  END IF;

  RETURN jsonb_build_object(
    'valid', true,
    'kind', v_kind,
    'coupon', jsonb_build_object(
      'id', COALESCE(v_coupon.id, v_voucher.id::text),
      'couponId', v_coupon.id,
      'voucherId', v_voucher.id,
      'voucherClaimId', v_claim.id,
      'campaignId', COALESCE(v_coupon.campaign_id, v_campaign.id),
      'code', v_clean_code,
      'discountType', v_disc_type,
      'discountPercentage', CASE WHEN v_disc_type = 'percentage' THEN v_disc_val ELSE 0 END,
      'discountValue', v_disc_val,
      'discountAmount', v_discount_amount,
      'freeDelivery', v_free_delivery,
      'deliveryFee', v_delivery_fee,
      'deliveryDiscountAmount', v_delivery_discount,
      'originalTotal', v_computed_subtotal,
      'eligibleSubtotal', v_eligible_subtotal,
      'finalTotal', GREATEST(0, v_computed_subtotal - v_discount_amount),
      'minOrderAmount', NULLIF(v_min_order, 0),
      'maxDiscountAmount', v_max_cap
    )
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 7.3 `public.claim_promotion_voucher`
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.claim_promotion_voucher(
  p_voucher_id UUID,
  p_customer_key TEXT,
  p_profile_id UUID DEFAULT NULL,
  p_visitor_id TEXT DEFAULT NULL,
  p_customer_phone TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_cust_key TEXT := NULLIF(TRIM(COALESCE(p_customer_key, '')), '');
  v_visitor_id TEXT := NULLIF(TRIM(COALESCE(p_visitor_id, '')), '');
  v_phone_norm TEXT := public.normalize_promotion_phone(p_customer_phone);
  v_voucher public.promotion_vouchers%ROWTYPE;
  v_campaign public.promotion_campaigns%ROWTYPE;
  v_existing_claims INTEGER := 0;
  v_next_seq INTEGER := 1;
  v_claim_id UUID;
  v_effective_expiry TIMESTAMPTZ;
BEGIN
  IF p_voucher_id IS NULL OR v_cust_key IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Verified customer identity and voucher ID are required.');
  END IF;

  IF p_profile_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_profile_id) THEN
      RETURN jsonb_build_object('success', false, 'error', 'Authenticated profile does not exist.');
    END IF;
    IF v_cust_key LIKE 'prof:%' AND v_cust_key <> ('prof:' || p_profile_id::text) THEN
      RETURN jsonb_build_object('success', false, 'error', 'Customer identity does not match authenticated profile.');
    END IF;
  END IF;

  IF v_visitor_id IS NOT NULL THEN
    IF v_visitor_id !~ '^[A-Za-z0-9_-]{8,128}$' THEN
      RETURN jsonb_build_object('success', false, 'error', 'Invalid verified visitor identity format.');
    END IF;
    IF v_cust_key LIKE 'vis:%' AND v_cust_key <> ('vis:' || v_visitor_id) THEN
      RETURN jsonb_build_object('success', false, 'error', 'Customer identity does not match visitor identity.');
    END IF;
  END IF;

  IF NULLIF(TRIM(COALESCE(p_customer_phone, '')), '') IS NOT NULL
     AND (v_phone_norm IS NULL OR LENGTH(v_phone_norm) < 7) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Invalid customer phone number.');
  END IF;

  -- Lock voucher row first to serialize concurrent claims for the same offer
  SELECT * INTO v_voucher
  FROM public.promotion_vouchers
  WHERE id = p_voucher_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Voucher not found.');
  END IF;

  SELECT * INTO v_campaign
  FROM public.promotion_campaigns
  WHERE id = v_voucher.campaign_id
  FOR SHARE;

  IF NOT FOUND OR v_voucher.is_active = false OR v_campaign.status <> 'active' THEN
    RETURN jsonb_build_object('success', false, 'error', 'This voucher offer is not currently active.');
  END IF;

  IF (v_voucher.starts_at IS NOT NULL AND NOW() < v_voucher.starts_at)
     OR (v_campaign.starts_at IS NOT NULL AND NOW() < v_campaign.starts_at) THEN
    RETURN jsonb_build_object('success', false, 'error', 'This voucher is not open for claiming yet.');
  END IF;

  IF (v_voucher.expires_at IS NOT NULL AND NOW() > v_voucher.expires_at)
     OR (v_campaign.expires_at IS NOT NULL AND NOW() > v_campaign.expires_at) THEN
    RETURN jsonb_build_object('success', false, 'error', 'This voucher offer has expired.');
  END IF;

  IF v_voucher.total_quantity IS NOT NULL AND v_voucher.claimed_count >= v_voucher.total_quantity THEN
    RETURN jsonb_build_object('success', false, 'error', 'All vouchers for this offer have been claimed.');
  END IF;

  SELECT COUNT(*)::INTEGER, COALESCE(MAX(claim_seq), 0) + 1
  INTO v_existing_claims, v_next_seq
  FROM public.voucher_claims vc
  WHERE vc.voucher_id = p_voucher_id
    AND vc.status <> 'revoked'
    AND (
      vc.customer_identity_key = v_cust_key
      OR (v_phone_norm IS NOT NULL AND vc.customer_phone_norm = v_phone_norm)
      OR (p_profile_id IS NOT NULL AND vc.profile_id = p_profile_id)
    );

  IF v_existing_claims >= v_voucher.per_customer_claim_limit THEN
    RETURN jsonb_build_object('success', false, 'error', 'You have already claimed the maximum allowed vouchers for this offer.');
  END IF;

  v_effective_expiry := COALESCE(v_voucher.expires_at, v_campaign.expires_at);

  INSERT INTO public.voucher_claims (
    voucher_id,
    campaign_id,
    profile_id,
    visitor_id,
    customer_phone_norm,
    customer_identity_key,
    claim_seq,
    status,
    max_uses,
    uses_remaining,
    claimed_at,
    expires_at
  ) VALUES (
    v_voucher.id,
    v_voucher.campaign_id,
    p_profile_id,
    v_visitor_id,
    v_phone_norm,
    v_cust_key,
    v_next_seq,
    'claimed',
    v_voucher.max_redemptions_per_claim,
    v_voucher.max_redemptions_per_claim,
    NOW(),
    v_effective_expiry
  )
  RETURNING id INTO v_claim_id;

  UPDATE public.promotion_vouchers
  SET claimed_count = claimed_count + 1
  WHERE id = v_voucher.id;

  RETURN jsonb_build_object(
    'success', true,
    'claim', jsonb_build_object(
      'id', v_claim_id,
      'voucherId', v_voucher.id,
      'campaignId', v_voucher.campaign_id,
      'voucherCode', v_voucher.voucher_code,
      'title', v_voucher.title,
      'status', 'claimed',
      'usesRemaining', v_voucher.max_redemptions_per_claim,
      'expiresAt', v_effective_expiry
    )
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 7.4 `public.get_customer_vouchers`
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_customer_vouchers(
  p_customer_key TEXT,
  p_profile_id UUID DEFAULT NULL,
  p_customer_phone TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_cust_key TEXT := NULLIF(TRIM(COALESCE(p_customer_key, '')), '');
  v_phone_norm TEXT := public.normalize_promotion_phone(p_customer_phone);
  v_claims JSONB := '[]'::jsonb;
  v_available JSONB := '[]'::jsonb;
BEGIN
  IF p_profile_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_profile_id) THEN
      RETURN jsonb_build_object('success', false, 'error', 'Customer profile not found.');
    END IF;
    IF v_cust_key IS NOT NULL AND v_cust_key LIKE 'prof:%' AND v_cust_key <> ('prof:' || p_profile_id::text) THEN
      RETURN jsonb_build_object('success', false, 'error', 'Customer identity mismatch.');
    END IF;
  END IF;

  IF v_cust_key IS NOT NULL OR p_profile_id IS NOT NULL OR v_phone_norm IS NOT NULL THEN
    SELECT COALESCE(jsonb_agg(
      jsonb_build_object(
        'claimId', vc.id,
        'voucherId', v.id,
        'campaignId', c.id,
        'campaignName', c.name,
        'bannerImageUrl', c.banner_image_url,
        'title', v.title,
        'description', v.description,
        'voucherCode', v.voucher_code,
        'benefitType', v.benefit_type,
        'benefitValue', v.benefit_value,
        'maxDiscountAmount', v.max_discount_amount,
        'minOrderAmount', v.min_order_amount,
        'freeDelivery', v.free_delivery,
        'maxUses', vc.max_uses,
        'usesRemaining', vc.uses_remaining,
        'claimedAt', vc.claimed_at,
        'expiresAt', vc.expires_at,
        'lastRedeemedAt', vc.last_redeemed_at,
        'effectiveStatus', CASE
          WHEN vc.status = 'revoked' THEN 'expired'
          WHEN vc.uses_remaining <= 0 OR vc.status = 'redeemed' THEN 'redeemed'
          WHEN vc.expires_at IS NOT NULL AND NOW() > vc.expires_at THEN 'expired'
          WHEN v.is_active = false OR c.status <> 'active' THEN 'expired'
          ELSE vc.status
        END
      ) ORDER BY vc.claimed_at DESC
    ), '[]'::jsonb)
    INTO v_claims
    FROM public.voucher_claims vc
    JOIN public.promotion_vouchers v ON v.id = vc.voucher_id
    JOIN public.promotion_campaigns c ON c.id = vc.campaign_id
    WHERE (v_cust_key IS NOT NULL AND vc.customer_identity_key = v_cust_key)
       OR (p_profile_id IS NOT NULL AND vc.profile_id = p_profile_id)
       OR (v_phone_norm IS NOT NULL AND vc.customer_phone_norm = v_phone_norm);
  END IF;

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'voucherId', v.id,
      'campaignId', c.id,
      'campaignName', c.name,
      'bannerImageUrl', c.banner_image_url,
      'title', v.title,
      'description', v.description,
      'benefitType', v.benefit_type,
      'benefitValue', v.benefit_value,
      'maxDiscountAmount', v.max_discount_amount,
      'minOrderAmount', v.min_order_amount,
      'freeDelivery', v.free_delivery,
      'totalQuantity', v.total_quantity,
      'claimedCount', v.claimed_count,
      'perCustomerClaimLimit', v.per_customer_claim_limit,
      'maxRedemptionsPerClaim', v.max_redemptions_per_claim,
      'startsAt', COALESCE(v.starts_at, c.starts_at),
      'expiresAt', COALESCE(v.expires_at, c.expires_at)
    ) ORDER BY c.display_order ASC, v.created_at DESC
  ), '[]'::jsonb)
  INTO v_available
  FROM public.promotion_vouchers v
  JOIN public.promotion_campaigns c ON c.id = v.campaign_id
  WHERE v.is_active = true
    AND c.status = 'active'
    AND (v.starts_at IS NULL OR NOW() >= v.starts_at)
    AND (c.starts_at IS NULL OR NOW() >= c.starts_at)
    AND (v.expires_at IS NULL OR NOW() <= v.expires_at)
    AND (c.expires_at IS NULL OR NOW() <= c.expires_at)
    AND (v.total_quantity IS NULL OR v.claimed_count < v.total_quantity);

  RETURN jsonb_build_object(
    'success', true,
    'claims', v_claims,
    'available', v_available
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 7.5 `public.commit_order_promotion`
-- Transactionally locks target order + coupon/voucher/claim, requires valid
-- active shipping city and verified item list, commits redemption, and updates
-- `orders` (`discount_amount`, `coupon_code`, `delivery_fee`, `total_amount`,
-- `advance_amount_required`/`remaining_cod_amount`, and promotion metadata).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.commit_order_promotion(
  p_order_id TEXT,
  p_code TEXT DEFAULT NULL,
  p_voucher_claim_id UUID DEFAULT NULL,
  p_items JSONB DEFAULT '[]'::jsonb,
  p_shipping_city TEXT DEFAULT NULL,
  p_customer_key TEXT DEFAULT NULL,
  p_profile_id UUID DEFAULT NULL,
  p_visitor_id TEXT DEFAULT NULL,
  p_customer_phone TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_clean_code TEXT := UPPER(TRIM(COALESCE(p_code, '')));
  v_raw_city TEXT := NULLIF(TRIM(COALESCE(p_shipping_city, '')), '');
  v_visitor_id TEXT := NULLIF(TRIM(COALESCE(p_visitor_id, '')), '');
  v_phone_norm TEXT := public.normalize_promotion_phone(p_customer_phone);
  v_cust_key TEXT := COALESCE(
    NULLIF(TRIM(COALESCE(p_customer_key, '')), ''),
    CASE WHEN p_profile_id IS NOT NULL THEN 'prof:' || p_profile_id::text ELSE NULL END,
    CASE WHEN v_visitor_id IS NOT NULL THEN 'vis:' || v_visitor_id ELSE NULL END,
    CASE WHEN v_phone_norm IS NOT NULL THEN 'phone:' || v_phone_norm ELSE NULL END
  );
  v_order_rec public.orders%ROWTYPE;
  v_val JSONB;
  v_c JSONB;
  v_kind TEXT;
  v_coupon public.coupon_codes%ROWTYPE;
  v_claim public.voucher_claims%ROWTYPE;
  v_voucher public.promotion_vouchers%ROWTYPE;
  v_cust_used_count INTEGER := 0;
  v_disc_amt NUMERIC := 0;
  v_deliv_disc NUMERIC := 0;
  v_free_deliv BOOLEAN := false;
  v_orig_total NUMERIC := 0;
  v_city_deliv_fee NUMERIC := 0;
  v_new_deliv_fee NUMERIC := 0;
  v_new_total NUMERIC := 0;
  v_new_adv_req NUMERIC := 0;
  v_new_rem_cod NUMERIC := 0;
BEGIN
  IF NULLIF(TRIM(COALESCE(p_order_id, '')), '') IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Order ID is required.');
  END IF;

  -- Lock order row first
  SELECT * INTO v_order_rec
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Order must exist before committing promotion.');
  END IF;

  -- No promotion requested -> preserve order untouched
  IF p_voucher_claim_id IS NULL AND v_clean_code = '' THEN
    RETURN jsonb_build_object('success', true, 'applied', false);
  END IF;

  IF v_cust_key IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Verified customer identity is required to commit a promotion.');
  END IF;

  IF v_visitor_id IS NOT NULL AND v_visitor_id !~ '^[A-Za-z0-9_-]{8,128}$' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Invalid verified visitor identity format.');
  END IF;

  IF v_raw_city IS NULL THEN
    v_raw_city := NULLIF(TRIM(COALESCE(v_order_rec.shipping_city, v_order_rec.city, '')), '');
  END IF;
  IF v_raw_city IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'A valid delivery city is required to commit a promotion.');
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Verified order items are required to commit a promotion.');
  END IF;

  -- Lock target promotion rows before validation to prevent TOCTOU races
  IF p_voucher_claim_id IS NOT NULL THEN
    SELECT * INTO v_claim FROM public.voucher_claims WHERE id = p_voucher_claim_id FOR UPDATE;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('success', false, 'error', 'Claimed voucher not found.');
    END IF;
    SELECT * INTO v_voucher FROM public.promotion_vouchers WHERE id = v_claim.voucher_id FOR UPDATE;
  ELSE
    SELECT * INTO v_coupon FROM public.coupon_codes WHERE UPPER(TRIM(code)) = v_clean_code FOR UPDATE;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('success', false, 'error', 'Invalid or unavailable promo code.');
    END IF;
  END IF;

  -- Authoritative re-validation under row locks
  v_val := public.validate_promotion_or_coupon(
    p_code := p_code,
    p_voucher_claim_id := p_voucher_claim_id,
    p_order_subtotal := 0,
    p_items := p_items,
    p_shipping_city := v_raw_city,
    p_customer_key := v_cust_key,
    p_customer_phone := p_customer_phone,
    p_profile_id := p_profile_id
  );

  IF COALESCE((v_val->>'valid')::BOOLEAN, false) = false THEN
    RETURN jsonb_build_object('success', false, 'error', COALESCE(v_val->>'error', 'Promotion validation failed.'));
  END IF;

  v_kind := v_val->>'kind';
  v_c := v_val->'coupon';
  v_disc_amt := COALESCE((v_c->>'discountAmount')::NUMERIC, 0);
  v_city_deliv_fee := COALESCE((v_c->>'deliveryFee')::NUMERIC, 0);
  v_deliv_disc := COALESCE((v_c->>'deliveryDiscountAmount')::NUMERIC, 0);
  v_free_deliv := COALESCE((v_c->>'freeDelivery')::BOOLEAN, false);
  v_orig_total := COALESCE((v_c->>'originalTotal')::NUMERIC, 0);

  IF EXISTS (
    SELECT 1 FROM public.promotion_redemptions
    WHERE order_id = p_order_id AND promotion_kind = v_kind AND status = 'committed'
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'A promotion of this type is already committed to this order.');
  END IF;

  IF v_kind = 'coupon' THEN
    IF v_coupon.total_usage_limit IS NOT NULL AND v_coupon.used_count >= v_coupon.total_usage_limit THEN
      RETURN jsonb_build_object('success', false, 'error', 'Coupon total usage limit has been reached.');
    END IF;

    SELECT COUNT(*)::INTEGER INTO v_cust_used_count
    FROM public.promotion_redemptions r
    WHERE r.coupon_id = v_coupon.id
      AND r.status = 'committed'
      AND (
        r.customer_identity_key = v_cust_key
        OR (p_profile_id IS NOT NULL AND r.profile_id = p_profile_id)
        OR (v_phone_norm IS NOT NULL AND r.customer_phone_norm = v_phone_norm)
      );

    IF v_cust_used_count >= v_coupon.per_customer_limit THEN
      RETURN jsonb_build_object('success', false, 'error', 'Customer coupon usage limit reached.');
    END IF;

    UPDATE public.coupon_codes
    SET used_count = used_count + 1
    WHERE id = v_coupon.id;

  ELSIF v_kind = 'voucher' THEN
    IF v_claim.uses_remaining <= 0 THEN
      RETURN jsonb_build_object('success', false, 'error', 'Voucher has no remaining uses.');
    END IF;

    UPDATE public.voucher_claims
    SET uses_remaining = uses_remaining - 1,
        status = CASE WHEN uses_remaining - 1 <= 0 THEN 'redeemed' ELSE 'partially_redeemed' END,
        last_redeemed_at = NOW()
    WHERE id = v_claim.id;

    UPDATE public.promotion_vouchers
    SET redeemed_count = redeemed_count + 1
    WHERE id = v_voucher.id;
  END IF;

  INSERT INTO public.promotion_redemptions (
    order_id,
    promotion_kind,
    coupon_id,
    campaign_id,
    voucher_id,
    voucher_claim_id,
    profile_id,
    visitor_id,
    customer_phone_norm,
    customer_identity_key,
    applied_code,
    eligible_subtotal,
    discount_amount,
    delivery_discount_amount,
    free_delivery_applied,
    status
  ) VALUES (
    p_order_id,
    v_kind,
    v_coupon.id,
    COALESCE(v_coupon.campaign_id, v_voucher.campaign_id),
    v_voucher.id,
    v_claim.id,
    p_profile_id,
    v_visitor_id,
    v_phone_norm,
    v_cust_key,
    v_c->>'code',
    COALESCE((v_c->>'eligibleSubtotal')::NUMERIC, 0),
    v_disc_amt,
    v_deliv_disc,
    v_free_deliv,
    'committed'
  );

  -- Compute consistent delivery fee and totals using live delivery_cities.fee + tax_amount
  v_new_deliv_fee := CASE WHEN v_free_deliv THEN 0 ELSE v_city_deliv_fee END;
  v_new_total := GREATEST(
    0,
    ROUND((v_orig_total + v_new_deliv_fee + GREATEST(0, COALESCE(v_order_rec.tax_amount, 0)) - v_disc_amt)::NUMERIC, 2)
  );

  IF COALESCE(v_order_rec.is_advance_payment, false) = true AND COALESCE(v_order_rec.advance_percentage, 0) > 0 THEN
    v_new_adv_req := ROUND((v_new_total * v_order_rec.advance_percentage) / 100.0, 2);
    v_new_rem_cod := GREATEST(0, v_new_total - GREATEST(COALESCE(v_order_rec.advance_paid_amount, 0), v_new_adv_req));
  ELSE
    v_new_adv_req := COALESCE(v_order_rec.advance_amount_required, 0);
    v_new_rem_cod := COALESCE(v_order_rec.remaining_cod_amount, 0);
  END IF;

  UPDATE public.orders
  SET promotion_source = v_kind,
      coupon_id = v_coupon.id,
      promotion_campaign_id = COALESCE(v_coupon.campaign_id, v_voucher.campaign_id),
      voucher_id = v_voucher.id,
      voucher_claim_id = v_claim.id,
      applied_coupon_code = v_c->>'code',
      coupon_code = v_c->>'code',
      promotion_discount_type = v_c->>'discountType',
      promotion_discount_amount = v_disc_amt,
      discount_amount = v_disc_amt,
      free_delivery_applied = v_free_deliv,
      delivery_discount_amount = v_deliv_disc,
      customer_identity_key = v_cust_key,
      subtotal = v_orig_total,
      delivery_fee = v_new_deliv_fee,
      total_amount = v_new_total,
      advance_amount_required = v_new_adv_req,
      remaining_cod_amount = v_new_rem_cod
  WHERE id = p_order_id;

  RETURN jsonb_build_object(
    'success', true,
    'applied', true,
    'delivery_fee', v_new_deliv_fee,
    'total_amount', v_new_total,
    'promotion', v_c
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 7.6 `public.submit_customer_order_with_promotion`
-- Wraps untouched `public.submit_customer_order(text, jsonb, jsonb)` inside a
-- single atomic transaction. Preserves 100% of existing order behavior when no
-- promotion is applied; when a promotion IS applied, strips client-supplied
-- discount fields before calling `submit_customer_order`, verifies returned
-- order ID exists in `public.orders`, commits the promotion under row locks,
-- and raises `PROMO_REJECTED:` on any error to roll back the entire order.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.submit_customer_order_with_promotion(
  order_id TEXT,
  order_data JSONB,
  items_data JSONB,
  promo_data JSONB DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order_res JSONB;
  v_sanitized_order_data JSONB;
  v_created_order_id TEXT;
  v_promo_code TEXT := NULLIF(TRIM(COALESCE(promo_data->>'code', order_data->>'appliedCouponCode', order_data->>'couponCode', '')), '');
  v_claim_id UUID := NULL;
  v_cust_key TEXT := NULLIF(TRIM(COALESCE(promo_data->>'customerKey', '')), '');
  v_profile_id UUID := NULL;
  v_visitor_id TEXT := NULLIF(TRIM(COALESCE(promo_data->>'visitorId', '')), '');
  v_phone TEXT := COALESCE(order_data->>'customer_phone', order_data->>'phoneNumber', '');
  v_city TEXT := COALESCE(order_data->>'shipping_city', order_data->>'city', '');
  v_commit_res JSONB;
BEGIN
  IF NULLIF(TRIM(COALESCE(promo_data->>'voucherClaimId', '')), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    v_claim_id := (promo_data->>'voucherClaimId')::UUID;
  ELSIF NULLIF(TRIM(COALESCE(promo_data->>'voucherClaimId', '')), '') IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Invalid voucherClaimId format.');
  END IF;

  IF NULLIF(TRIM(COALESCE(promo_data->>'profileId', '')), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    v_profile_id := (promo_data->>'profileId')::UUID;
  ELSIF NULLIF(TRIM(COALESCE(promo_data->>'profileId', '')), '') IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Invalid profileId format.');
  END IF;

  -- Strip client-supplied discount values if a promotion is being committed server-side
  IF v_promo_code IS NOT NULL OR v_claim_id IS NOT NULL THEN
    v_sanitized_order_data := COALESCE(order_data, '{}'::jsonb)
      - 'discount_amount'
      - 'discountAmount'
      - 'couponDiscountAmount';
  ELSE
    v_sanitized_order_data := order_data;
  END IF;

  -- Delegate order + order_items creation to untouched existing RPC
  v_order_res := public.submit_customer_order(order_id, v_sanitized_order_data, items_data)::JSONB;

  IF v_order_res IS NULL OR COALESCE((v_order_res->>'success')::BOOLEAN, false) = false THEN
    RETURN COALESCE(v_order_res, jsonb_build_object('success', false, 'error', 'Order creation failed.'));
  END IF;

  v_created_order_id := NULLIF(TRIM(COALESCE(
    v_order_res->>'id',
    v_order_res->>'order_id',
    v_order_res->>'orderId',
    order_id,
    ''
  )), '');

  IF v_created_order_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.orders WHERE id = v_created_order_id) THEN
    RAISE EXCEPTION 'PROMO_REJECTED: Existing submit_customer_order did not return a verifiable persisted order ID.';
  END IF;

  -- Commit promotion atomically inside the same transaction or roll back everything
  IF v_promo_code IS NOT NULL OR v_claim_id IS NOT NULL THEN
    v_commit_res := public.commit_order_promotion(
      p_order_id := v_created_order_id,
      p_code := v_promo_code,
      p_voucher_claim_id := v_claim_id,
      p_items := items_data,
      p_shipping_city := v_city,
      p_customer_key := v_cust_key,
      p_profile_id := v_profile_id,
      p_visitor_id := v_visitor_id,
      p_customer_phone := v_phone
    );

    IF COALESCE((v_commit_res->>'success')::BOOLEAN, false) = false THEN
      RAISE EXCEPTION 'PROMO_REJECTED: %', COALESCE(v_commit_res->>'error', 'Invalid promotion.');
    END IF;

    RETURN v_order_res || jsonb_build_object(
      'id', v_created_order_id,
      'subtotal', COALESCE((v_commit_res->'promotion'->>'originalTotal')::NUMERIC, (v_order_res->>'subtotal')::NUMERIC),
      'delivery_fee', COALESCE((v_commit_res->>'delivery_fee')::NUMERIC, (v_order_res->>'delivery_fee')::NUMERIC),
      'discount_amount', COALESCE((v_commit_res->'promotion'->>'discountAmount')::NUMERIC, 0),
      'total_amount', COALESCE((v_commit_res->>'total_amount')::NUMERIC, (v_order_res->>'total_amount')::NUMERIC),
      'promotion', v_commit_res->'promotion'
    );
  END IF;

  RETURN v_order_res;
EXCEPTION WHEN OTHERS THEN
  IF SQLERRM LIKE 'PROMO_REJECTED:%' THEN
    RETURN jsonb_build_object('success', false, 'error', TRIM(SUBSTRING(SQLERRM FROM 16)));
  END IF;
  RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END;
$$;

-- ----------------------------------------------------------------------------
-- 7.7 `public.release_order_promotion`
-- Idempotent rollback when an order is cancelled or payment rejected.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.release_order_promotion(
  p_order_id TEXT,
  p_reason TEXT DEFAULT 'order_cancelled'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_red RECORD;
  v_released_count INTEGER := 0;
BEGIN
  IF NULLIF(TRIM(COALESCE(p_order_id, '')), '') IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Order ID is required.');
  END IF;

  -- Lock order row to serialize concurrent release attempts
  PERFORM 1 FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Order not found.');
  END IF;

  FOR v_red IN
    SELECT *
    FROM public.promotion_redemptions
    WHERE order_id = p_order_id
      AND status = 'committed'
    FOR UPDATE
  LOOP
    UPDATE public.promotion_redemptions
    SET status = 'released',
        release_reason = COALESCE(NULLIF(TRIM(p_reason), ''), 'order_cancelled'),
        released_at = NOW()
    WHERE id = v_red.id;

    IF v_red.coupon_id IS NOT NULL THEN
      UPDATE public.coupon_codes
      SET used_count = GREATEST(0, used_count - 1)
      WHERE id = v_red.coupon_id;
    END IF;

    IF v_red.voucher_id IS NOT NULL THEN
      UPDATE public.promotion_vouchers
      SET redeemed_count = GREATEST(0, redeemed_count - 1)
      WHERE id = v_red.voucher_id;
    END IF;

    IF v_red.voucher_claim_id IS NOT NULL THEN
      UPDATE public.voucher_claims
      SET uses_remaining = LEAST(max_uses, uses_remaining + 1),
          status = CASE
            WHEN expires_at IS NOT NULL AND NOW() > expires_at THEN 'expired'
            WHEN LEAST(max_uses, uses_remaining + 1) >= max_uses THEN 'claimed'
            ELSE 'partially_redeemed'
          END
      WHERE id = v_red.voucher_claim_id;
    END IF;

    v_released_count := v_released_count + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'orderId', p_order_id,
    'releasedCount', v_released_count
  );
END;
$$;


-- ============================================================================
-- SECTION 8: HARDENED RPC EXECUTE PERMISSIONS, SCHEMA RELOAD & POST-APPLY ASSERTIONS
-- ============================================================================

REVOKE ALL ON FUNCTION public.normalize_promotion_phone(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.normalize_promotion_phone(TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.validate_promotion_or_coupon(TEXT, UUID, NUMERIC, JSONB, TEXT, TEXT, TEXT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_promotion_or_coupon(TEXT, UUID, NUMERIC, JSONB, TEXT, TEXT, TEXT, UUID) TO service_role;

REVOKE ALL ON FUNCTION public.claim_promotion_voucher(UUID, TEXT, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_promotion_voucher(UUID, TEXT, UUID, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.get_customer_vouchers(TEXT, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_customer_vouchers(TEXT, UUID, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.commit_order_promotion(TEXT, TEXT, UUID, JSONB, TEXT, TEXT, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commit_order_promotion(TEXT, TEXT, UUID, JSONB, TEXT, TEXT, UUID, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.submit_customer_order_with_promotion(TEXT, JSONB, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_customer_order_with_promotion(TEXT, JSONB, JSONB, JSONB) TO service_role;

REVOKE ALL ON FUNCTION public.release_order_promotion(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_order_promotion(TEXT, TEXT) TO service_role;

-- Mandatory Post-Apply Integrity Verification (Fails & rolls back on any gap)
DO $$
DECLARE
  v_cnt INTEGER;
  v_fn REGPROCEDURE;
  v_legacy_missing INTEGER := 0;
BEGIN
  -- 8.1 Verify all 5 tables exist and have RLS enabled
  SELECT COUNT(*) INTO v_cnt
  FROM pg_tables
  WHERE schemaname = 'public'
    AND rowsecurity = true
    AND tablename IN (
      'promotion_campaigns',
      'coupon_codes',
      'promotion_vouchers',
      'voucher_claims',
      'promotion_redemptions'
    );
  IF v_cnt <> 5 THEN
    RAISE EXCEPTION 'POSTCHECK_FAILED: Expected 5 promotion tables with RLS enabled, found %.', v_cnt;
  END IF;

  -- 8.2 Verify zero public/anon/authenticated grants on sensitive promotion tables
  SELECT COUNT(*) INTO v_cnt
  FROM information_schema.role_table_grants
  WHERE table_schema = 'public'
    AND table_name IN ('coupon_codes', 'voucher_claims', 'promotion_redemptions')
    AND grantee IN ('PUBLIC', 'anon', 'authenticated')
    AND NOT (table_name = 'voucher_claims' AND grantee = 'authenticated' AND privilege_type = 'SELECT');
  IF v_cnt > 0 THEN
    RAISE EXCEPTION 'POSTCHECK_FAILED: Found % unexpected table privilege(s) on sensitive promotion tables.', v_cnt;
  END IF;

  -- 8.3 Verify all 11 additive columns exist on public.orders
  SELECT COUNT(*) INTO v_cnt
  FROM information_schema.columns
  WHERE table_schema = 'public'
    AND table_name = 'orders'
    AND column_name IN (
      'promotion_source', 'coupon_id', 'promotion_campaign_id', 'voucher_id',
      'voucher_claim_id', 'applied_coupon_code', 'promotion_discount_type',
      'promotion_discount_amount', 'free_delivery_applied',
      'delivery_discount_amount', 'customer_identity_key'
    );
  IF v_cnt <> 11 THEN
    RAISE EXCEPTION 'POSTCHECK_FAILED: Expected 11 promotion columns on public.orders, found %.', v_cnt;
  END IF;

  -- 8.4 Verify every promotion function is restricted strictly to service_role
  FOR v_fn IN
    SELECT p.oid::regprocedure
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN (
        'normalize_promotion_phone',
        'validate_promotion_or_coupon',
        'claim_promotion_voucher',
        'get_customer_vouchers',
        'commit_order_promotion',
        'submit_customer_order_with_promotion',
        'release_order_promotion'
      )
  LOOP
    IF has_function_privilege('anon', v_fn, 'EXECUTE')
       OR has_function_privilege('authenticated', v_fn, 'EXECUTE')
       OR NOT has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'POSTCHECK_FAILED: Unsafe execute privilege detected on function %.', v_fn;
    END IF;
  END LOOP;

  -- 8.5 Verify every legacy coupon code in site_settings exists in public.coupon_codes
  SELECT COUNT(*) INTO v_legacy_missing
  FROM public.site_settings s,
       LATERAL jsonb_array_elements(
         CASE
           WHEN jsonb_typeof(s.checkout_settings->'coupons') = 'array'
           THEN s.checkout_settings->'coupons'
           ELSE '[]'::jsonb
         END
       ) elem
  WHERE s.id = 'config'
    AND NULLIF(TRIM(COALESCE(elem->>'code', '')), '') IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM public.coupon_codes c
      WHERE UPPER(TRIM(c.code)) = UPPER(TRIM(elem->>'code'))
    );

  IF v_legacy_missing > 0 THEN
    RAISE EXCEPTION 'POSTCHECK_FAILED: % legacy coupon(s) from site_settings failed to backfill into coupon_codes.', v_legacy_missing;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
