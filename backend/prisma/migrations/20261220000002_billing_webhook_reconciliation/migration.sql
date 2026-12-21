-- Permanent webhook reconciliation failures (e.g. the validate_subscription trigger rejects a paid
-- subscription). Such events are acknowledged (HTTP 200) so Stripe stops retrying, but must stay
-- visible to staff and replayable. Additive, nullable column; existing rows are untouched.
ALTER TABLE "billing_webhook_events"
  ADD COLUMN IF NOT EXISTS "reconciliation_status" TEXT;

ALTER TABLE "billing_webhook_events"
  ADD CONSTRAINT "billing_webhook_events_reconciliation_status_check"
  CHECK ("reconciliation_status" IS NULL OR "reconciliation_status" IN ('NEEDS_REVIEW', 'RESOLVED'));

CREATE INDEX IF NOT EXISTS "billing_webhook_events_needs_review_idx"
  ON "billing_webhook_events" ("received_at")
  WHERE "reconciliation_status" = 'NEEDS_REVIEW';

COMMENT ON COLUMN "billing_webhook_events"."reconciliation_status" IS
  'NEEDS_REVIEW: permanent failure acknowledged to the provider, staff action/replay required. RESOLVED: replayed successfully.';
