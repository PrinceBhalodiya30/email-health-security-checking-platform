-- Restores the previous trigger bodies. The repaired rows are not reverted (PAUSED is the correct state).
CREATE OR REPLACE FUNCTION public.deactivate_monitoring_on_status() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE monitoring_domains SET active = false WHERE subscription_id = NEW.id AND active;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.deactivate_monitoring_on_domain_delete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE monitoring_domains SET active = false WHERE domain_id = NEW.id AND active;
  RETURN NULL;
END $$;
