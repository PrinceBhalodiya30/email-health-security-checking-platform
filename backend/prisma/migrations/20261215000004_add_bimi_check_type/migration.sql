-- P3 BIMI Readiness. Additive: one new value for the "check_type" enum so a BIMI result can be stored as an
-- ordinary scan_checks row. The check is informational (status INFO, score NULL, max_score 0) and never
-- contributes to scoring. Existing rows and existing enum values are untouched.
-- Same pattern as 20261209000002 (TLS_CERTIFICATE).
-- Rollback: PostgreSQL cannot drop an enum value. If ever required, first
--   DELETE FROM scan_checks WHERE check_type = 'BIMI'; DELETE FROM scan_recheck_results WHERE check_type = 'BIMI';
-- then recreate the type without BIMI (a manual, reviewed operation). Leaving the unused value is harmless.

ALTER TYPE "check_type" ADD VALUE IF NOT EXISTS 'BIMI';
