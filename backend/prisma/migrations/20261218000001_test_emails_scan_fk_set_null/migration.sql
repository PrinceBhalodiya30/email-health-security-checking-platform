-- DB-04: deleting an expired anonymous scan failed whenever a test_emails row still
-- referenced it (test_emails_scan_id_fkey was NO ACTION). Historical test-email records
-- must survive scan expiry, so detach them instead: ON DELETE SET NULL.
--
-- Safety:
--   * test_emails.scan_id is already nullable; no data is changed by this migration.
--   * No rows are deleted. Only the constraint definition is replaced (same name).
--   * sending_sources.scan_id -> scans(id) stays ON DELETE CASCADE; its composite FK
--     (test_email_id, scan_id) -> test_emails(id, scan_id) is untouched.
-- Rollback:
--   ALTER TABLE test_emails DROP CONSTRAINT test_emails_scan_id_fkey;
--   ALTER TABLE test_emails ADD CONSTRAINT test_emails_scan_id_fkey
--     FOREIGN KEY (scan_id) REFERENCES scans(id);
BEGIN;
ALTER TABLE "test_emails" DROP CONSTRAINT "test_emails_scan_id_fkey";
ALTER TABLE "test_emails"
  ADD CONSTRAINT "test_emails_scan_id_fkey"
  FOREIGN KEY ("scan_id") REFERENCES "scans"("id") ON DELETE SET NULL ON UPDATE NO ACTION;
COMMIT;
