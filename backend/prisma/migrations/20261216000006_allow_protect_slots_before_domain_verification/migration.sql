-- Allow workspace OWNERS to subscribe to 1..25 Protect slots before verifying domains.
-- Ownership verification remains strictly enforced when attaching domains to monitoring_domains.

CREATE OR REPLACE FUNCTION public.validate_subscription()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_max  integer;
  v_cap  integer := max_saved_domains_per_workspace();
  v_used integer;
BEGIN
  SELECT max_domains INTO v_max FROM plans WHERE id = NEW.plan_id;
  IF v_max IS NOT NULL AND v_max < v_cap THEN v_cap := v_max; END IF;

  IF NEW.domain_count > v_cap THEN
    RAISE EXCEPTION 'domain_count % exceeds the limit of %', NEW.domain_count, v_cap USING ERRCODE = 'check_violation';
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.workspace_id IS DISTINCT FROM OLD.workspace_id THEN
    RAISE EXCEPTION 'A subscription cannot move to another workspace' USING ERRCODE = 'check_violation';
  END IF;

  IF TG_OP = 'INSERT' AND NOT EXISTS (
       SELECT 1 FROM workspace_memberships
        WHERE workspace_id = NEW.workspace_id AND user_id = NEW.user_id AND role = 'OWNER') THEN
    RAISE EXCEPTION 'Only a workspace OWNER can purchase a subscription for the workspace' USING ERRCODE = 'check_violation';
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.domain_count < OLD.domain_count THEN
    SELECT count(*) INTO v_used FROM monitoring_domains WHERE subscription_id = NEW.id AND active;
    IF v_used > NEW.domain_count THEN
      RAISE EXCEPTION 'Cannot reduce to % domain(s): % are still monitored; deactivate some first', NEW.domain_count, v_used
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $function$;
