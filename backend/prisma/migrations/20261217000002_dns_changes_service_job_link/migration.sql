-- Link Cloudflare DNS proposals/changes to the Done for You job they were made under.
-- Additive and nullable: existing rows are untouched (NULL). ON DELETE SET NULL so a job can never
-- block or cascade into DNS history.
-- Rollback: DROP INDEX IF EXISTS dns_fix_proposals_service_job_idx, cloudflare_dns_changes_service_job_idx;
--           ALTER TABLE dns_fix_proposals DROP COLUMN service_job_id;
--           ALTER TABLE cloudflare_dns_changes DROP COLUMN service_job_id;
-- Apply BEFORE deploying code that reads or writes these tables: the regenerated client selects the column.
ALTER TABLE "dns_fix_proposals"
  ADD COLUMN IF NOT EXISTS "service_job_id" text NULL REFERENCES "service_jobs"("id") ON DELETE SET NULL;
ALTER TABLE "cloudflare_dns_changes"
  ADD COLUMN IF NOT EXISTS "service_job_id" text NULL REFERENCES "service_jobs"("id") ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS "dns_fix_proposals_service_job_idx"
  ON "dns_fix_proposals" ("service_job_id") WHERE "service_job_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "cloudflare_dns_changes_service_job_idx"
  ON "cloudflare_dns_changes" ("service_job_id") WHERE "service_job_id" IS NOT NULL;
