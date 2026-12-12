-- 4.11 per-candidate duplicate-alert prevention. Additive, nullable.
-- Rollback: ALTER TABLE lookalike_domains DROP COLUMN alert_sent_at;
ALTER TABLE "lookalike_domains" ADD COLUMN IF NOT EXISTS "alert_sent_at" timestamptz NULL;
