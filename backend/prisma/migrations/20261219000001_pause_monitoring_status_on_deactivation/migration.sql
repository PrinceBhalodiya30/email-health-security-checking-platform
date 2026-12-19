-- Keep monitoring_domains.status consistent with active when a trigger deactivates a monitor.
-- Before: both triggers set only active = false, so a cancelled subscription or a deleted domain left
-- status = 'ACTIVE' on an inactive monitor. Now they also mark it PAUSED and record why, the same
-- way the application code does. History rows are kept; no column or table changes.

CREATE OR REPLACE FUNCTION public.deactivate_monitoring_on_status() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE monitoring_domains
     SET active = false, status = 'PAUSED', suspended_at = now(),
         suspended_reason = 'SUBSCRIPTION_INACTIVE', updated_at = now()
   WHERE subscription_id = NEW.id AND active;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.deactivate_monitoring_on_domain_delete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE monitoring_domains
     SET active = false, status = 'PAUSED', suspended_at = now(),
         suspended_reason = 'DOMAIN_DELETED', updated_at = now()
   WHERE domain_id = NEW.id AND active;
  RETURN NULL;
END $$;

-- One-off repair of rows already left inconsistent (inactive but still marked ACTIVE).
UPDATE monitoring_domains
   SET status = 'PAUSED',
       suspended_at = COALESCE(suspended_at, now()),
       suspended_reason = COALESCE(suspended_reason, 'SUBSCRIPTION_INACTIVE'),
       updated_at = now()
 WHERE active = false AND status = 'ACTIVE';
