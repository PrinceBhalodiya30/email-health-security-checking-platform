-- Grace period anchor for failed renewals.
-- Stripe advances current_period_end to the next cycle when a renewal payment fails, so using
-- current_period_end as the anchor would stretch the 7-day grace to ~37 days. past_due_since records
-- the FIRST transition into PAST_DUE (kept while the subscription stays PAST_DUE, cleared when it
-- leaves PAST_DUE). Additive, nullable, no backfill: legacy PAST_DUE rows with NULL fall back to
-- current_period_end in application code (fail-closed if both are NULL).
ALTER TABLE "subscriptions" ADD COLUMN IF NOT EXISTS "past_due_since" TIMESTAMPTZ(6);

COMMENT ON COLUMN "subscriptions"."past_due_since" IS
  'When the subscription first entered PAST_DUE (start of the payment grace period). NULL when not past due or unknown.';
