-- DFY audit P2-1: map a payment to its Stripe charge.
--
-- Refunds and disputes arrive keyed by charge id. Without this column a refund that lands before
-- the payment intent is stored on the order cannot be matched reliably. Nullable and additive;
-- older rows stay NULL and are matched by payment intent / metadata as before.
--
-- ROLLBACK:
--   DROP INDEX IF EXISTS "payments_charge_idx";
--   ALTER TABLE "payments" DROP COLUMN IF EXISTS "provider_charge_id";

ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "provider_charge_id" TEXT;

CREATE INDEX IF NOT EXISTS "payments_charge_idx"
  ON "payments" ("provider_charge_id")
  WHERE "provider_charge_id" IS NOT NULL;
