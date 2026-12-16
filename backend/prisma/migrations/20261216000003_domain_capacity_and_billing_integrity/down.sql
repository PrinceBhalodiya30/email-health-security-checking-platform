-- Manual rollback for 20261216000003_domain_capacity_and_billing_integrity (not run by Prisma).
DROP TRIGGER service_jobs_workspace_consistency ON service_jobs;
DROP FUNCTION enforce_service_job_workspace();
DROP TRIGGER orders_workspace_consistency ON orders;
DROP FUNCTION enforce_order_workspace();
DROP TRIGGER domains_deactivate_monitoring ON domains;
DROP FUNCTION deactivate_monitoring_on_domain_delete();
DROP TRIGGER domains_workspace_change_guard ON domains;
DROP FUNCTION guard_domain_workspace_change();
DROP TRIGGER domains_capacity ON domains;
DROP FUNCTION enforce_workspace_domain_capacity();
-- restore previous monitoring/subscription trigger bodies from migrations 20261207000002 and the baseline SQL
DROP TRIGGER monitoring_domains_limit ON monitoring_domains;
CREATE OR REPLACE FUNCTION public.enforce_monitoring_domain_limit() RETURNS trigger LANGUAGE plpgsql AS $f$
DECLARE s subscriptions%ROWTYPE; d domains%ROWTYPE; v_used INTEGER;
BEGIN
  IF NOT NEW.active THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND OLD.active AND OLD.subscription_id IS NOT DISTINCT FROM NEW.subscription_id AND OLD.domain_id = NEW.domain_id THEN RETURN NEW; END IF;
  SELECT * INTO d FROM domains WHERE id = NEW.domain_id;
  IF NOT FOUND OR d.deleted_at IS NOT NULL OR d.verified_at IS NULL THEN
    RAISE EXCEPTION 'Domain % must be verified (and not deleted) before it can be monitored', NEW.domain_id USING ERRCODE = 'check_violation'; END IF;
  IF NEW.subscription_id IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO s FROM subscriptions WHERE id = NEW.subscription_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Subscription % not found', NEW.subscription_id USING ERRCODE = 'foreign_key_violation'; END IF;
  IF s.status NOT IN ('ACTIVE', 'TRIALING') THEN RAISE EXCEPTION 'Subscription % is % and cannot monitor new domains', s.id, s.status USING ERRCODE = 'check_violation'; END IF;
  IF s.current_period_end IS NOT NULL AND s.current_period_end <= now() THEN RAISE EXCEPTION 'Subscription % has expired (period ended %)', s.id, s.current_period_end USING ERRCODE = 'check_violation'; END IF;
  IF NOT EXISTS (SELECT 1 FROM plans WHERE id = s.plan_id AND active AND monitoring_enabled) THEN RAISE EXCEPTION 'The plan of subscription % does not include monitoring', s.id USING ERRCODE = 'check_violation'; END IF;
  SELECT count(*) INTO v_used FROM monitoring_domains WHERE subscription_id = NEW.subscription_id AND active AND id IS DISTINCT FROM NEW.id;
  IF v_used + 1 > s.domain_count THEN RAISE EXCEPTION 'Subscription % allows % monitored domain(s); limit reached', s.id, s.domain_count USING ERRCODE = 'check_violation'; END IF;
  RETURN NEW;
END $f$;
CREATE TRIGGER monitoring_domains_limit BEFORE INSERT OR UPDATE OF active, subscription_id, domain_id ON monitoring_domains
  FOR EACH ROW EXECUTE FUNCTION enforce_monitoring_domain_limit();
DROP TRIGGER subscriptions_validate ON subscriptions;
CREATE OR REPLACE FUNCTION public.validate_subscription() RETURNS trigger LANGUAGE plpgsql AS $f$
DECLARE v_max INTEGER; v_used INTEGER;
BEGIN
  SELECT max_domains INTO v_max FROM plans WHERE id = NEW.plan_id;
  IF v_max IS NOT NULL AND NEW.domain_count > v_max THEN RAISE EXCEPTION 'domain_count % exceeds the plan limit of %', NEW.domain_count, v_max USING ERRCODE = 'check_violation'; END IF;
  IF TG_OP = 'UPDATE' AND NEW.domain_count < OLD.domain_count THEN
    SELECT count(*) INTO v_used FROM monitoring_domains WHERE subscription_id = NEW.id AND active;
    IF v_used > NEW.domain_count THEN RAISE EXCEPTION 'Cannot reduce to % domain(s): % are still monitored; deactivate some first', NEW.domain_count, v_used USING ERRCODE = 'check_violation'; END IF;
  END IF;
  RETURN NEW;
END $f$;
CREATE TRIGGER subscriptions_validate BEFORE INSERT OR UPDATE OF domain_count, plan_id ON subscriptions FOR EACH ROW EXECUTE FUNCTION validate_subscription();
DROP FUNCTION max_saved_domains_per_workspace();
UPDATE plans SET max_domains = NULL WHERE code IN ('FREE','PROTECT');
UPDATE plans SET features = '{}'::jsonb WHERE code IN ('FREE','PROTECT','DONE_FOR_YOU');
