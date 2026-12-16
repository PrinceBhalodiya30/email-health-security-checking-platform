-- Merge the entitlement feature flags into plans that already carry legacy feature keys.
-- Migration 20261216000003 only filled plans whose features were '{}', so databases that
-- already had legacy keys (daily_checks, lookalike_watch, ...) never received the flags the
-- entitlement service reads. Existing keys always win (defaults || existing), so nothing an
-- operator set is overwritten; only missing keys are added. Idempotent.
BEGIN;

UPDATE plans SET features = jsonb_build_object(
  'manualScans', true, 'reports', true, 'fixRecommendations', true, 'fixWizard', true,
  'dnsInstructions', true, 'cloudflareSelfService', true, 'manualDmarcUpload', true,
  'scheduledMonitoring', false, 'continuousDmarc', false, 'lookalikeMonitoring', false
) || features
WHERE code = 'FREE';

UPDATE plans SET features = jsonb_build_object(
  'scheduledMonitoring', true, 'continuousDmarc', true, 'lookalikeMonitoring', true,
  'alerts', true, 'scoreHistory', true, 'reports', true,
  'billingScope', 'WORKSPACE', 'quantityUnit', 'PROTECTED_DOMAIN'
) || features
WHERE code = 'PROTECT';

UPDATE plans SET features = jsonb_build_object(
  'billingScope', 'WORKSPACE', 'purchase', 'ONE_OFF', 'requiresProtect', false
) || features
WHERE code = 'DONE_FOR_YOU';

COMMIT;
