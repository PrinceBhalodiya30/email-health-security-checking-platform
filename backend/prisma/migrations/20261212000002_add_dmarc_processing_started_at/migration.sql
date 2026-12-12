-- Records when a worker started processing a DMARC import, so the recovery
-- sweep can tell a slow healthy import from a stuck one (received_at cannot).
-- Additive and nullable: no rewrite, no data loss. Rollback: DROP COLUMN.
ALTER TABLE "dmarc_report_imports"
  ADD COLUMN IF NOT EXISTS "processing_started_at" timestamptz NULL;
