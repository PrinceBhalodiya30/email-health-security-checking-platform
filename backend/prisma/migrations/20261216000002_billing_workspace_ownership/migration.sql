-- Sendora billing & entitlements, step 1: workspace ownership and provider-neutral billing identifiers.
-- Additive except for the documented constraint replacements below. No rows are deleted or rewritten.
-- Approved rules: subscriptions belong to WORKSPACES (not users); one-off Done-for-You orders are independent
-- of subscriptions; payment provider is not fixed (Stripe columns are kept, generic provider_* columns added).
-- Pre-condition guard: subscriptions must be empty (no paid subscription may be silently assigned to a workspace).
-- Rollback: see down.sql in this folder.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM subscriptions) THEN
    RAISE EXCEPTION 'subscriptions is not empty: an approved workspace backfill policy is required before this migration';
  END IF;
END $$;

-- ---------------------------------------------------------------------
-- subscriptions: owned by a workspace
-- ---------------------------------------------------------------------
ALTER TABLE "subscriptions" ADD COLUMN "workspace_id" TEXT NOT NULL;
ALTER TABLE "subscriptions" ADD COLUMN "provider" TEXT;
ALTER TABLE "subscriptions" ADD COLUMN "provider_subscription_id" TEXT;
ALTER TABLE "subscriptions" ADD COLUMN "provider_customer_id" TEXT;
ALTER TABLE "subscriptions" ADD COLUMN "provider_price_id" TEXT;

ALTER TABLE "subscriptions"
  ADD CONSTRAINT "subscriptions_workspace_id_fkey"
  FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "subscriptions"
  ADD CONSTRAINT "subscriptions_provider_format_chk"
  CHECK ("provider" IS NULL OR "provider" ~ '^[A-Z][A-Z0-9_]{1,31}$');
ALTER TABLE "subscriptions"
  ADD CONSTRAINT "subscriptions_provider_ref_needs_provider_chk"
  CHECK (("provider_subscription_id" IS NULL AND "provider_customer_id" IS NULL AND "provider_price_id" IS NULL)
         OR "provider" IS NOT NULL);

-- A live subscription needs a payment-provider reference, but not necessarily a Stripe one.
ALTER TABLE "subscriptions" DROP CONSTRAINT "subscriptions_billing_ref";
ALTER TABLE "subscriptions"
  ADD CONSTRAINT "subscriptions_billing_ref" CHECK (
    "status" IN ('INCOMPLETE', 'INCOMPLETE_EXPIRED')
    OR "stripe_subscription_id" IS NOT NULL
    OR "provider_subscription_id" IS NOT NULL);

CREATE UNIQUE INDEX "subscriptions_provider_subscription_key"
  ON "subscriptions" ("provider", "provider_subscription_id") WHERE "provider_subscription_id" IS NOT NULL;

-- Business rule moves from "one live subscription per user+plan" to "per workspace+plan".
DROP INDEX "subscriptions_one_live_per_plan_key";
CREATE UNIQUE INDEX "subscriptions_one_live_per_plan_key"
  ON "subscriptions" ("workspace_id", "plan_id")
  WHERE "status" IN ('TRIALING', 'ACTIVE', 'PAST_DUE', 'UNPAID', 'PAUSED');
CREATE INDEX "subscriptions_workspace_idx" ON "subscriptions" ("workspace_id");

COMMENT ON COLUMN "subscriptions"."user_id" IS 'Purchaser (a workspace OWNER at purchase time). Ownership is workspace_id.';
COMMENT ON COLUMN "subscriptions"."domain_count" IS 'Protected-domain quantity billed for this workspace subscription.';

-- ---------------------------------------------------------------------
-- workspace_billing_accounts: provider customer per workspace
-- ---------------------------------------------------------------------
CREATE TABLE "workspace_billing_accounts" (
  "id"                   TEXT NOT NULL DEFAULT (gen_random_uuid())::text,
  "workspace_id"         TEXT NOT NULL,
  "provider"             TEXT NOT NULL,
  "provider_customer_id" TEXT NOT NULL,
  "created_at"           TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at"           TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "workspace_billing_accounts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "workspace_billing_accounts_provider_chk" CHECK ("provider" ~ '^[A-Z][A-Z0-9_]{1,31}$'),
  CONSTRAINT "workspace_billing_accounts_workspace_id_fkey"
    FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE NO ACTION
);
CREATE UNIQUE INDEX "workspace_billing_accounts_workspace_provider_key" ON "workspace_billing_accounts" ("workspace_id", "provider");
CREATE UNIQUE INDEX "workspace_billing_accounts_provider_customer_key" ON "workspace_billing_accounts" ("provider", "provider_customer_id");
CREATE TRIGGER "workspace_billing_accounts_set_updated_at"
  BEFORE UPDATE ON "workspace_billing_accounts"
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------
-- products: provider-neutral external product / price ids (no prices invented; products stay inactive)
-- ---------------------------------------------------------------------
ALTER TABLE "products" ADD COLUMN "provider" TEXT;
ALTER TABLE "products" ADD COLUMN "provider_product_id" TEXT;
ALTER TABLE "products" ADD COLUMN "provider_price_id" TEXT;
ALTER TABLE "products"
  ADD CONSTRAINT "products_provider_format_chk"
  CHECK ("provider" IS NULL OR "provider" ~ '^[A-Z][A-Z0-9_]{1,31}$');
ALTER TABLE "products"
  ADD CONSTRAINT "products_provider_ref_needs_provider_chk"
  CHECK (("provider_product_id" IS NULL AND "provider_price_id" IS NULL) OR "provider" IS NOT NULL);
CREATE UNIQUE INDEX "products_provider_price_key"
  ON "products" ("provider", "provider_price_id") WHERE "provider_price_id" IS NOT NULL;

-- ---------------------------------------------------------------------
-- orders: workspace ownership; still independent of subscriptions (no subscription_id by design)
-- ---------------------------------------------------------------------
ALTER TABLE "orders" ADD COLUMN "workspace_id" TEXT;
ALTER TABLE "orders" ADD COLUMN "provider" TEXT;
ALTER TABLE "orders" ADD COLUMN "provider_checkout_id" TEXT;
ALTER TABLE "orders" ADD COLUMN "provider_payment_id" TEXT;
ALTER TABLE "orders"
  ADD CONSTRAINT "orders_workspace_id_fkey"
  FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "orders"
  ADD CONSTRAINT "orders_domain_needs_workspace_chk" CHECK ("domain_id" IS NULL OR "workspace_id" IS NOT NULL);
ALTER TABLE "orders"
  ADD CONSTRAINT "orders_provider_format_chk" CHECK ("provider" IS NULL OR "provider" ~ '^[A-Z][A-Z0-9_]{1,31}$');
ALTER TABLE "orders"
  ADD CONSTRAINT "orders_provider_ref_needs_provider_chk"
  CHECK (("provider_checkout_id" IS NULL AND "provider_payment_id" IS NULL) OR "provider" IS NOT NULL);
CREATE UNIQUE INDEX "orders_provider_checkout_key" ON "orders" ("provider", "provider_checkout_id") WHERE "provider_checkout_id" IS NOT NULL;
CREATE UNIQUE INDEX "orders_provider_payment_key"  ON "orders" ("provider", "provider_payment_id")  WHERE "provider_payment_id"  IS NOT NULL;
CREATE INDEX "orders_workspace_idx" ON "orders" ("workspace_id");

-- ---------------------------------------------------------------------
-- service_jobs: workspace ownership (before/after scan references are unchanged)
-- ---------------------------------------------------------------------
ALTER TABLE "service_jobs" ADD COLUMN "workspace_id" TEXT;
ALTER TABLE "service_jobs"
  ADD CONSTRAINT "service_jobs_workspace_id_fkey"
  FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
CREATE INDEX "service_jobs_workspace_idx" ON "service_jobs" ("workspace_id");

-- ---------------------------------------------------------------------
-- payments: idempotent for any provider
-- ---------------------------------------------------------------------
ALTER TABLE "payments" ALTER COLUMN "stripe_event_id" DROP NOT NULL;
ALTER TABLE "payments" ADD COLUMN "provider" TEXT;
ALTER TABLE "payments" ADD COLUMN "provider_event_id" TEXT;
ALTER TABLE "payments"
  ADD CONSTRAINT "payments_event_ref_chk" CHECK ("stripe_event_id" IS NOT NULL OR "provider_event_id" IS NOT NULL);
ALTER TABLE "payments"
  ADD CONSTRAINT "payments_provider_format_chk" CHECK ("provider" IS NULL OR "provider" ~ '^[A-Z][A-Z0-9_]{1,31}$');
ALTER TABLE "payments"
  ADD CONSTRAINT "payments_provider_ref_needs_provider_chk" CHECK ("provider_event_id" IS NULL OR "provider" IS NOT NULL);
CREATE UNIQUE INDEX "payments_provider_event_key" ON "payments" ("provider", "provider_event_id") WHERE "provider_event_id" IS NOT NULL;

-- ---------------------------------------------------------------------
-- billing_webhook_events: provider-neutral webhook log (stripe_webhook_events is left untouched)
-- ---------------------------------------------------------------------
CREATE TABLE "billing_webhook_events" (
  "id"                  TEXT NOT NULL DEFAULT (gen_random_uuid())::text,
  "provider"            TEXT NOT NULL,
  "provider_event_id"   TEXT NOT NULL,
  "type"                TEXT NOT NULL,
  "payload"             JSONB NOT NULL,
  "received_at"         TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "processed_at"        TIMESTAMPTZ(6),
  "payload_redacted_at" TIMESTAMPTZ(6),
  "error"               TEXT,
  CONSTRAINT "billing_webhook_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "billing_webhook_events_provider_chk" CHECK ("provider" ~ '^[A-Z][A-Z0-9_]{1,31}$')
);
CREATE UNIQUE INDEX "billing_webhook_events_provider_event_key" ON "billing_webhook_events" ("provider", "provider_event_id");
CREATE INDEX "billing_webhook_events_unprocessed_idx" ON "billing_webhook_events" ("received_at") WHERE "processed_at" IS NULL;

-- ---------------------------------------------------------------------
-- monitoring_domains: workspace column (filled by trigger in the next migration) and no cascade from subscriptions
-- ---------------------------------------------------------------------
ALTER TABLE "monitoring_domains" ADD COLUMN "workspace_id" TEXT;
UPDATE "monitoring_domains" m SET "workspace_id" = d."workspace_id" FROM "domains" d WHERE d."id" = m."domain_id";
ALTER TABLE "monitoring_domains"
  ADD CONSTRAINT "monitoring_domains_workspace_id_fkey"
  FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
CREATE INDEX "monitoring_domains_workspace_idx" ON "monitoring_domains" ("workspace_id");
ALTER TABLE "monitoring_domains" DROP CONSTRAINT "monitoring_domains_subscription_id_fkey";
ALTER TABLE "monitoring_domains"
  ADD CONSTRAINT "monitoring_domains_subscription_id_fkey"
  FOREIGN KEY ("subscription_id") REFERENCES "subscriptions"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
