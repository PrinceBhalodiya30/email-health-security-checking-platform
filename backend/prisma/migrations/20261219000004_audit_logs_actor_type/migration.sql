-- Phase 6 / M3: record WHO KIND of actor wrote an audit row.
--
-- actor_type separates human actions from system, worker and webhook actions
-- without parsing `after`:
--   USER     an authenticated person (actor_user_id is set)
--   SYSTEM   application logic with no user and no job (includes anonymous requests)
--   WORKER   a BullMQ job
--   WEBHOOK  an inbound provider webhook (Stripe, Postmark)
--
-- Additive: a nullable column with no default is metadata-only (instant, no
-- table rewrite). There is deliberately NO backfill: the append-only UPDATE
-- trigger forbids it. NULL therefore means "legacy row"; a legacy row with a
-- non-null actor_user_id was written by a user.
--
-- The audit_logs_redact trigger and the SQL procedures that insert audit rows
-- (anonymise_user, audit_retention_policy_change) do not name this column and
-- are unaffected; their rows get NULL.
--
-- ROLLBACK (values written since this migration are lost):
--   ALTER TABLE "audit_logs" DROP CONSTRAINT IF EXISTS "audit_logs_actor_type_check";
--   ALTER TABLE "audit_logs" DROP COLUMN IF EXISTS "actor_type";

ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "actor_type" TEXT;

ALTER TABLE "audit_logs" DROP CONSTRAINT IF EXISTS "audit_logs_actor_type_check";
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actor_type_check"
  CHECK ("actor_type" IS NULL OR "actor_type" IN ('USER', 'SYSTEM', 'WORKER', 'WEBHOOK'));
