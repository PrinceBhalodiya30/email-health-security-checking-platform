-- Approved cleanup of legacy unused billing schema (verified 0 rows / 0 non-null values / 0 code refs).
DROP TABLE IF EXISTS "stripe_webhook_events";
ALTER TABLE "products" DROP COLUMN IF EXISTS "stripe_price_id";
