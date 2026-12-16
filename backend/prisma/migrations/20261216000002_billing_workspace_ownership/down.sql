-- Manual rollback for 20261216000002_billing_workspace_ownership (not run by Prisma). Run 20261216000003/down.sql first.
ALTER TABLE "monitoring_domains" DROP CONSTRAINT "monitoring_domains_subscription_id_fkey";
ALTER TABLE "monitoring_domains" ADD CONSTRAINT "monitoring_domains_subscription_id_fkey"
  FOREIGN KEY ("subscription_id") REFERENCES "subscriptions"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
DROP INDEX "monitoring_domains_workspace_idx";
ALTER TABLE "monitoring_domains" DROP CONSTRAINT "monitoring_domains_workspace_id_fkey";
ALTER TABLE "monitoring_domains" DROP COLUMN "workspace_id";
DROP TABLE "billing_webhook_events";
DROP INDEX "payments_provider_event_key";
ALTER TABLE "payments" DROP CONSTRAINT "payments_provider_ref_needs_provider_chk", DROP CONSTRAINT "payments_provider_format_chk", DROP CONSTRAINT "payments_event_ref_chk";
ALTER TABLE "payments" DROP COLUMN "provider_event_id", DROP COLUMN "provider";
ALTER TABLE "payments" ALTER COLUMN "stripe_event_id" SET NOT NULL; -- fails if provider-only payments exist
DROP INDEX "service_jobs_workspace_idx";
ALTER TABLE "service_jobs" DROP CONSTRAINT "service_jobs_workspace_id_fkey";
ALTER TABLE "service_jobs" DROP COLUMN "workspace_id";
DROP INDEX "orders_workspace_idx", "orders_provider_payment_key", "orders_provider_checkout_key";
ALTER TABLE "orders" DROP CONSTRAINT "orders_provider_ref_needs_provider_chk", DROP CONSTRAINT "orders_provider_format_chk",
  DROP CONSTRAINT "orders_domain_needs_workspace_chk", DROP CONSTRAINT "orders_workspace_id_fkey";
ALTER TABLE "orders" DROP COLUMN "provider_payment_id", DROP COLUMN "provider_checkout_id", DROP COLUMN "provider", DROP COLUMN "workspace_id";
DROP INDEX "products_provider_price_key";
ALTER TABLE "products" DROP CONSTRAINT "products_provider_ref_needs_provider_chk", DROP CONSTRAINT "products_provider_format_chk";
ALTER TABLE "products" DROP COLUMN "provider_price_id", DROP COLUMN "provider_product_id", DROP COLUMN "provider";
DROP TABLE "workspace_billing_accounts";
DROP INDEX "subscriptions_workspace_idx", "subscriptions_one_live_per_plan_key", "subscriptions_provider_subscription_key";
CREATE UNIQUE INDEX "subscriptions_one_live_per_plan_key" ON "subscriptions" ("user_id", "plan_id")
  WHERE "status" IN ('TRIALING', 'ACTIVE', 'PAST_DUE', 'UNPAID', 'PAUSED');
ALTER TABLE "subscriptions" DROP CONSTRAINT "subscriptions_billing_ref";
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_billing_ref"
  CHECK ("status" IN ('INCOMPLETE','INCOMPLETE_EXPIRED') OR "stripe_subscription_id" IS NOT NULL);
ALTER TABLE "subscriptions" DROP CONSTRAINT "subscriptions_provider_ref_needs_provider_chk", DROP CONSTRAINT "subscriptions_provider_format_chk",
  DROP CONSTRAINT "subscriptions_workspace_id_fkey";
ALTER TABLE "subscriptions" DROP COLUMN "provider_price_id", DROP COLUMN "provider_customer_id",
  DROP COLUMN "provider_subscription_id", DROP COLUMN "provider", DROP COLUMN "workspace_id";
