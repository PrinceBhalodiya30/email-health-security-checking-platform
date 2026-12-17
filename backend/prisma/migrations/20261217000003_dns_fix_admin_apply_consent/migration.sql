-- Customer's explicit opt-in for Sendora staff to apply a DNS fix directly, plus who applied it.
-- Additive and nullable: existing rows stay NULL (= no direct-apply authorisation).
-- Rollback: ALTER TABLE dns_fix_proposals DROP COLUMN admin_apply_authorized_at,
--             DROP COLUMN admin_apply_authorized_by_user_id, DROP COLUMN admin_apply_consent_version,
--             DROP COLUMN applied_by_user_id;
-- Apply BEFORE deploying code that reads or writes these columns.
ALTER TABLE "dns_fix_proposals"
  ADD COLUMN IF NOT EXISTS "admin_apply_authorized_at" timestamptz NULL,
  ADD COLUMN IF NOT EXISTS "admin_apply_authorized_by_user_id" text NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS "admin_apply_consent_version" text NULL,
  ADD COLUMN IF NOT EXISTS "applied_by_user_id" text NULL REFERENCES "users"("id") ON DELETE RESTRICT;
