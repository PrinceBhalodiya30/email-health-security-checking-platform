-- Manual rollback for 20261216000004_require_workspace_and_subscription (not run by Prisma).
ALTER TABLE "domains" DROP CONSTRAINT "domains_workspace_id_fkey";
ALTER TABLE "domains" ALTER COLUMN "workspace_id" DROP NOT NULL;
ALTER TABLE "domains" ADD CONSTRAINT "domains_workspace_id_fkey"
  FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE SET NULL ON UPDATE NO ACTION;
-- Restores the 20261216000003 monitoring trigger body (NULL subscription allowed again, PAST_DUE not accepted).
CREATE OR REPLACE FUNCTION public.enforce_monitoring_domain_limit() RETURNS trigger
LANGUAGE plpgsql AS $f$
DECLARE s subscriptions%ROWTYPE; d domains%ROWTYPE; v_used integer;
BEGIN
  SELECT * INTO d FROM domains WHERE id = NEW.domain_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Domain % not found', NEW.domain_id USING ERRCODE = 'foreign_key_violation'; END IF;
  IF NEW.workspace_id IS NULL THEN NEW.workspace_id := d.workspace_id;
  ELSIF NEW.workspace_id IS DISTINCT FROM d.workspace_id THEN RAISE EXCEPTION 'monitoring_domains.workspace_id must equal the domain''s workspace' USING ERRCODE = 'check_violation'; END IF;
  IF NOT NEW.active THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND OLD.active AND OLD.subscription_id IS NOT DISTINCT FROM NEW.subscription_id AND OLD.domain_id = NEW.domain_id THEN RETURN NEW; END IF;
  IF d.deleted_at IS NOT NULL OR d.verified_at IS NULL THEN RAISE EXCEPTION 'Domain % must be verified (and not deleted) before it can be monitored', NEW.domain_id USING ERRCODE = 'check_violation'; END IF;
  IF NEW.subscription_id IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO s FROM subscriptions WHERE id = NEW.subscription_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Subscription % not found', NEW.subscription_id USING ERRCODE = 'foreign_key_violation'; END IF;
  IF s.workspace_id IS DISTINCT FROM d.workspace_id THEN RAISE EXCEPTION 'Subscription % belongs to a different workspace than domain %', s.id, d.id USING ERRCODE = 'check_violation'; END IF;
  IF s.status NOT IN ('ACTIVE', 'TRIALING') THEN RAISE EXCEPTION 'Subscription % is % and cannot monitor new domains', s.id, s.status USING ERRCODE = 'check_violation'; END IF;
  IF s.current_period_end IS NOT NULL AND s.current_period_end <= now() THEN RAISE EXCEPTION 'Subscription % has expired (period ended %)', s.id, s.current_period_end USING ERRCODE = 'check_violation'; END IF;
  IF NOT EXISTS (SELECT 1 FROM plans WHERE id = s.plan_id AND active AND monitoring_enabled) THEN RAISE EXCEPTION 'The plan of subscription % does not include monitoring', s.id USING ERRCODE = 'check_violation'; END IF;
  SELECT count(*) INTO v_used FROM monitoring_domains WHERE subscription_id = NEW.subscription_id AND active AND id IS DISTINCT FROM NEW.id;
  IF v_used + 1 > s.domain_count THEN RAISE EXCEPTION 'Subscription % allows % monitored domain(s); limit reached', s.id, s.domain_count USING ERRCODE = 'check_violation'; END IF;
  RETURN NEW;
END $f$;
