-- Removes only the keys this migration may have added. Review before use: keys that were
-- already present before the migration (e.g. 'alerts', 'reports') are not distinguishable.
BEGIN;
UPDATE plans SET features = features - ARRAY['scheduledMonitoring','continuousDmarc','lookalikeMonitoring','scoreHistory','billingScope','quantityUnit']
WHERE code = 'PROTECT';
UPDATE plans SET features = features - ARRAY['manualScans','fixRecommendations','fixWizard','dnsInstructions','cloudflareSelfService','manualDmarcUpload','scheduledMonitoring','continuousDmarc','lookalikeMonitoring']
WHERE code = 'FREE';
UPDATE plans SET features = features - ARRAY['billingScope','purchase','requiresProtect'] WHERE code = 'DONE_FOR_YOU';
COMMIT;
