-- Sendora billing & entitlements, step 2: domain capacity and cross-workspace integrity enforced IN THE DATABASE.
-- Replaces functions enforce_monitoring_domain_limit() and validate_subscription() (CREATE OR REPLACE) and adds new
-- triggers. Seeds only approved entitlement definitions: NO prices, NO active payment products.
-- Transitional policy (documented, not silent): monitoring_domains rows with subscription_id IS NULL are still
-- accepted, exactly as before this migration, because the backend does not yet attach subscriptions. The backend phase
-- must supply the subscription, after which a follow-up migration removes the NULL allowance.
-- Rollback: see down.sql in this folder.

-- ---------------------------------------------------------------------
-- 1. The approved capacity rule lives in one place
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.max_saved_domains_per_workspace() RETURNS integer
LANGUAGE sql IMMUTABLE AS $$ SELECT 25 $$;

-- ---------------------------------------------------------------------
-- 2. domains: max 25 live domains per workspace, safe under concurrency
--    Lock key matches the application ('domain-limit:' || workspace_id, else user_id) so both serialise together.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_workspace_domain_capacity() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_key  text;
  v_used integer;
BEGIN
  IF NEW.deleted_at IS NOT NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.deleted_at IS NULL
     AND OLD.workspace_id IS NOT DISTINCT FROM NEW.workspace_id
     AND OLD.user_id IS NOT DISTINCT FROM NEW.user_id THEN
    RETURN NEW; -- already counted in the same bucket
  END IF;

  v_key := COALESCE(NEW.workspace_id, NEW.user_id, '');
  PERFORM pg_advisory_xact_lock(hashtext('domain-limit:' || v_key));

  SELECT count(*) INTO v_used
    FROM domains
   WHERE deleted_at IS NULL
     AND id <> NEW.id
     AND CASE WHEN NEW.workspace_id IS NOT NULL THEN workspace_id = NEW.workspace_id
              ELSE workspace_id IS NULL AND user_id IS NOT DISTINCT FROM NEW.user_id END;

  IF v_used >= max_saved_domains_per_workspace() THEN
    RAISE EXCEPTION 'A workspace can hold at most % saved domains', max_saved_domains_per_workspace()
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER domains_capacity
  BEFORE INSERT OR UPDATE OF workspace_id, user_id, deleted_at ON domains
  FOR EACH ROW EXECUTE FUNCTION enforce_workspace_domain_capacity();

-- A domain that is billed or has orders/monitors cannot silently move to another workspace.
CREATE OR REPLACE FUNCTION public.guard_domain_workspace_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM monitoring_domains WHERE domain_id = NEW.id)
     OR EXISTS (SELECT 1 FROM orders WHERE domain_id = NEW.id)
     OR EXISTS (SELECT 1 FROM service_jobs WHERE domain_id = NEW.id) THEN
    RAISE EXCEPTION 'Domain % has monitoring, orders or service jobs and cannot change workspace', NEW.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER domains_workspace_change_guard
  BEFORE UPDATE OF workspace_id ON domains
  FOR EACH ROW WHEN (OLD.workspace_id IS NOT NULL AND OLD.workspace_id IS DISTINCT FROM NEW.workspace_id)
  EXECUTE FUNCTION guard_domain_workspace_change();

-- Deleting (soft) a domain stops its monitoring but keeps all history rows.
CREATE OR REPLACE FUNCTION public.deactivate_monitoring_on_domain_delete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE monitoring_domains SET active = false WHERE domain_id = NEW.id AND active;
  RETURN NULL;
END $$;

CREATE TRIGGER domains_deactivate_monitoring
  AFTER UPDATE OF deleted_at ON domains
  FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
  EXECUTE FUNCTION deactivate_monitoring_on_domain_delete();

-- ---------------------------------------------------------------------
-- 3. subscriptions: workspace-owned, OWNER purchaser, quantity <= eligible domains <= 25
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.validate_subscription() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_max      integer;
  v_cap      integer := max_saved_domains_per_workspace();
  v_used     integer;
  v_eligible integer;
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

  -- quantity may not exceed the workspace's eligible (live, verified) domains; checked whenever quantity is set or raised
  IF TG_OP = 'INSERT' OR NEW.domain_count > OLD.domain_count THEN
    SELECT count(*) INTO v_eligible
      FROM domains WHERE workspace_id = NEW.workspace_id AND deleted_at IS NULL AND verified_at IS NOT NULL;
    IF NEW.domain_count > v_eligible THEN
      RAISE EXCEPTION 'domain_count % exceeds the % eligible (verified) domain(s) in the workspace', NEW.domain_count, v_eligible
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.domain_count < OLD.domain_count THEN
    SELECT count(*) INTO v_used FROM monitoring_domains WHERE subscription_id = NEW.id AND active;
    IF v_used > NEW.domain_count THEN
      RAISE EXCEPTION 'Cannot reduce to % domain(s): % are still monitored; deactivate some first', NEW.domain_count, v_used
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER subscriptions_validate ON subscriptions;
CREATE TRIGGER subscriptions_validate
  BEFORE INSERT OR UPDATE OF domain_count, plan_id, workspace_id ON subscriptions
  FOR EACH ROW EXECUTE FUNCTION validate_subscription();

-- ---------------------------------------------------------------------
-- 4. monitoring_domains: workspace derived from the domain; subscription must be the same workspace
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_monitoring_domain_limit() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  s       subscriptions%ROWTYPE;
  d       domains%ROWTYPE;
  v_used  integer;
BEGIN
  SELECT * INTO d FROM domains WHERE id = NEW.domain_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Domain % not found', NEW.domain_id USING ERRCODE = 'foreign_key_violation';
  END IF;

  -- workspace always equals the domain's workspace
  IF NEW.workspace_id IS NULL THEN
    NEW.workspace_id := d.workspace_id;
  ELSIF NEW.workspace_id IS DISTINCT FROM d.workspace_id THEN
    RAISE EXCEPTION 'monitoring_domains.workspace_id must equal the domain''s workspace' USING ERRCODE = 'check_violation';
  END IF;

  IF NOT NEW.active THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.active AND OLD.subscription_id IS NOT DISTINCT FROM NEW.subscription_id AND OLD.domain_id = NEW.domain_id THEN
    RETURN NEW;
  END IF;

  IF d.deleted_at IS NOT NULL OR d.verified_at IS NULL THEN
    RAISE EXCEPTION 'Domain % must be verified (and not deleted) before it can be monitored', NEW.domain_id
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.subscription_id IS NULL THEN
    RETURN NEW; -- transitional, see header
  END IF;

  SELECT * INTO s FROM subscriptions WHERE id = NEW.subscription_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Subscription % not found', NEW.subscription_id USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF s.workspace_id IS DISTINCT FROM d.workspace_id THEN
    RAISE EXCEPTION 'Subscription % belongs to a different workspace than domain %', s.id, d.id USING ERRCODE = 'check_violation';
  END IF;
  IF s.status NOT IN ('ACTIVE', 'TRIALING') THEN
    RAISE EXCEPTION 'Subscription % is % and cannot monitor new domains', s.id, s.status USING ERRCODE = 'check_violation';
  END IF;
  IF s.current_period_end IS NOT NULL AND s.current_period_end <= now() THEN
    RAISE EXCEPTION 'Subscription % has expired (period ended %)', s.id, s.current_period_end USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM plans WHERE id = s.plan_id AND active AND monitoring_enabled) THEN
    RAISE EXCEPTION 'The plan of subscription % does not include monitoring', s.id USING ERRCODE = 'check_violation';
  END IF;

  SELECT count(*) INTO v_used
    FROM monitoring_domains
   WHERE subscription_id = NEW.subscription_id AND active AND id IS DISTINCT FROM NEW.id;
  IF v_used + 1 > s.domain_count THEN
    RAISE EXCEPTION 'Subscription % allows % monitored domain(s); limit reached', s.id, s.domain_count
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER monitoring_domains_limit ON monitoring_domains;
CREATE TRIGGER monitoring_domains_limit
  BEFORE INSERT OR UPDATE OF active, subscription_id, domain_id, workspace_id ON monitoring_domains
  FOR EACH ROW EXECUTE FUNCTION enforce_monitoring_domain_limit();

-- ---------------------------------------------------------------------
-- 5. orders / service_jobs: same-workspace consistency (Done for You is independent of subscriptions)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_order_workspace() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE d_ws text;
BEGIN
  IF NEW.domain_id IS NOT NULL THEN
    SELECT workspace_id INTO d_ws FROM domains WHERE id = NEW.domain_id;
    IF d_ws IS DISTINCT FROM NEW.workspace_id THEN
      RAISE EXCEPTION 'Order domain belongs to a different workspace' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER orders_workspace_consistency
  BEFORE INSERT OR UPDATE OF workspace_id, domain_id ON orders
  FOR EACH ROW EXECUTE FUNCTION enforce_order_workspace();

CREATE OR REPLACE FUNCTION public.enforce_service_job_workspace() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  o_ws text;
  d_ws text;
  o_dom text;
BEGIN
  SELECT workspace_id, domain_id INTO o_ws, o_dom FROM orders WHERE id = NEW.order_id;
  IF NEW.workspace_id IS NULL THEN
    NEW.workspace_id := o_ws;
  ELSIF NEW.workspace_id IS DISTINCT FROM o_ws THEN
    RAISE EXCEPTION 'Service job workspace must equal its order''s workspace' USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.domain_id IS NOT NULL THEN
    SELECT workspace_id INTO d_ws FROM domains WHERE id = NEW.domain_id;
    IF d_ws IS DISTINCT FROM NEW.workspace_id THEN
      RAISE EXCEPTION 'Service job domain belongs to a different workspace' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.before_scan_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM scans WHERE id = NEW.before_scan_id AND domain_id = NEW.domain_id) THEN
      RAISE EXCEPTION 'before_scan_id must be a scan of the job''s domain' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.after_scan_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM scans WHERE id = NEW.after_scan_id AND domain_id = NEW.domain_id) THEN
      RAISE EXCEPTION 'after_scan_id must be a scan of the job''s domain' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER service_jobs_workspace_consistency
  BEFORE INSERT OR UPDATE OF workspace_id, domain_id, order_id, before_scan_id, after_scan_id ON service_jobs
  FOR EACH ROW EXECUTE FUNCTION enforce_service_job_workspace();

-- ---------------------------------------------------------------------
-- 6. Approved entitlement definitions (data only; no prices; products remain inactive)
-- ---------------------------------------------------------------------
UPDATE plans SET max_domains = 25 WHERE code IN ('FREE', 'PROTECT') AND max_domains IS NULL;

UPDATE plans SET features = jsonb_build_object(
  'manualScans', true, 'reports', true, 'fixRecommendations', true, 'fixWizard', true,
  'dnsInstructions', true, 'cloudflareSelfService', true, 'manualDmarcUpload', true,
  'scheduledMonitoring', false, 'continuousDmarc', false, 'lookalikeMonitoring', false)
 WHERE code = 'FREE' AND features = '{}'::jsonb;

UPDATE plans SET features = jsonb_build_object(
  'scheduledMonitoring', true, 'continuousDmarc', true, 'lookalikeMonitoring', true,
  'alerts', true, 'scoreHistory', true, 'reports', true, 'billingScope', 'WORKSPACE', 'quantityUnit', 'PROTECTED_DOMAIN')
 WHERE code = 'PROTECT' AND features = '{}'::jsonb;

UPDATE plans SET features = jsonb_build_object(
  'billingScope', 'WORKSPACE', 'purchase', 'ONE_OFF', 'requiresProtect', false)
 WHERE code = 'DONE_FOR_YOU' AND features = '{}'::jsonb;
