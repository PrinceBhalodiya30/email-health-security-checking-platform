-- Additive enum values only (own migration: ADD VALUE cannot share a transaction with their use).
-- Rollback: enum values cannot be dropped in PostgreSQL; unused values are harmless.
ALTER TYPE "lookalike_status" ADD VALUE IF NOT EXISTS 'OWNED';
ALTER TYPE "alert_type" ADD VALUE IF NOT EXISTS 'HOSTED_CONNECTION_LOST';
