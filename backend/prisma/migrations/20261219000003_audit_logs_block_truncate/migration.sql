-- Phase 6 / M2: close the one mutation path the append-only triggers miss.
--
-- audit_logs already blocks UPDATE and DELETE (triggers audit_logs_no_update /
-- audit_logs_no_delete; DELETE is only allowed inside a transaction that sets
-- app.allow_audit_purge='on', which the retention service does). TRUNCATE
-- bypasses row-level triggers, so it is blocked here with a statement-level
-- trigger that reuses the same function. audit_logs_append_only() raises for
-- every TG_OP other than a flagged DELETE, so TRUNCATE is always refused.
--
-- Note: TRUNCATE users CASCADE (which reaches audit_logs through its FK) is now
-- refused too. That is intended.
--
-- Limit: the table owner / a superuser can still disable or drop this trigger.
-- Tamper-resistance against the application itself needs a non-superuser app
-- role; that is a separate production-preparation task.
--
-- ROLLBACK:
--   DROP TRIGGER IF EXISTS audit_logs_no_truncate ON audit_logs;

DROP TRIGGER IF EXISTS audit_logs_no_truncate ON audit_logs;
CREATE TRIGGER audit_logs_no_truncate
  BEFORE TRUNCATE ON audit_logs
  FOR EACH STATEMENT
  EXECUTE FUNCTION audit_logs_append_only();
