-- Phase 6 / M1: find audit rows from a request id.
--
-- audit_logs.request_id is populated from the X-Request-Id / job correlation id
-- (request-context middleware, Phase 1; AuditService / withAuditContext, Phase 2).
-- A partial index keeps it tiny: legacy rows have no request id.
--
-- Additive and reversible. Prisma cannot express a partial index, so
-- schema.prisma is intentionally unchanged (same as other partial indexes here).
--
-- Large production table note: build this with CREATE INDEX CONCURRENTLY
-- outside a migration, because Prisma runs migrations inside a transaction.
--
-- ROLLBACK:
--   DROP INDEX IF EXISTS "audit_logs_request_id_idx";

CREATE INDEX IF NOT EXISTS "audit_logs_request_id_idx"
  ON "audit_logs" ("request_id")
  WHERE "request_id" IS NOT NULL;
