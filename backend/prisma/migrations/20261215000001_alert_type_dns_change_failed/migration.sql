-- Own migration: ADD VALUE cannot share a transaction with its use. Rollback: unused enum values are harmless.
ALTER TYPE "alert_type" ADD VALUE IF NOT EXISTS 'DNS_CHANGE_VERIFICATION_FAILED';
