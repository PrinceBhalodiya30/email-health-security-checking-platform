-- Own migration: ADD VALUE cannot share a transaction with its use. Rollback: unused enum values are harmless.
-- Apply BEFORE deploying code that raises this alert.
ALTER TYPE "alert_type" ADD VALUE IF NOT EXISTS 'DNS_FIX_APPLIED';
