-- Remove organisations, organisation_members, organisation_invitations, and org_role
-- Scope all operational resources directly to users (PlatformRole: USER | ADMIN)

BEGIN;

-- 1. Drop triggers and functions tied to organisations
DROP TRIGGER IF EXISTS users_create_personal_org ON users;
DROP FUNCTION IF EXISTS create_personal_organisation();

DROP TRIGGER IF EXISTS organisation_members_default_prefs ON organisation_members;
DROP TRIGGER IF EXISTS organisation_members_protect_last_owner ON organisation_members;
DROP FUNCTION IF EXISTS protect_last_owner();

-- 2. Backfill user_id on tables before dropping organisation_id
UPDATE domains d
SET user_id = COALESCE(
  d.user_id,
  (SELECT o.created_by_user_id FROM organisations o WHERE o.id = d.organisation_id),
  (SELECT om.user_id FROM organisation_members om WHERE om.organisation_id = d.organisation_id ORDER BY CASE om.role WHEN 'OWNER' THEN 0 ELSE 1 END LIMIT 1)
)
WHERE d.user_id IS NULL;

UPDATE alerts a
SET user_id = COALESCE(
  a.user_id,
  (SELECT d.user_id FROM domains d WHERE d.id = a.domain_id),
  (SELECT o.created_by_user_id FROM organisations o WHERE o.id = a.organisation_id)
)
WHERE a.user_id IS NULL;

UPDATE scans s
SET user_id = COALESCE(
  s.user_id,
  (SELECT d.user_id FROM domains d WHERE d.id = s.domain_id),
  (SELECT o.created_by_user_id FROM organisations o WHERE o.id = s.organisation_id)
)
WHERE s.user_id IS NULL AND s.organisation_id IS NOT NULL;

UPDATE reports r
SET user_id = COALESCE(
  r.user_id,
  (SELECT o.created_by_user_id FROM organisations o WHERE o.id = r.organisation_id)
)
WHERE r.user_id IS NULL AND r.organisation_id IS NOT NULL;

UPDATE test_emails t
SET user_id = COALESCE(
  t.user_id,
  (SELECT d.user_id FROM domains d WHERE d.id = t.domain_id),
  (SELECT o.created_by_user_id FROM organisations o WHERE o.id = t.organisation_id)
)
WHERE t.user_id IS NULL AND t.organisation_id IS NOT NULL;

-- 3. Add user_id to monitoring_domains and backfill
ALTER TABLE monitoring_domains ADD COLUMN IF NOT EXISTS user_id TEXT;

UPDATE monitoring_domains m
SET user_id = COALESCE(
  (SELECT d.user_id FROM domains d WHERE d.id = m.domain_id),
  (SELECT o.created_by_user_id FROM organisations o WHERE o.id = m.organisation_id)
)
WHERE m.user_id IS NULL;

ALTER TABLE monitoring_domains ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE monitoring_domains
  ADD CONSTRAINT monitoring_domains_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE ON UPDATE NO ACTION;
CREATE INDEX IF NOT EXISTS monitoring_domains_user_idx ON monitoring_domains (user_id);

-- 4. Deduplicate notification_preferences per user_id and re-link to users
DELETE FROM notification_preferences np
USING (
  SELECT id, ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY updated_at DESC, created_at DESC) AS rn
  FROM notification_preferences
) ranked
WHERE np.id = ranked.id AND ranked.rn > 1;

ALTER TABLE notification_preferences DROP CONSTRAINT IF EXISTS notification_preferences_organisation_id_user_id_fkey;
ALTER TABLE notification_preferences DROP CONSTRAINT IF EXISTS notification_preferences_organisation_id_user_id_key;
ALTER TABLE notification_preferences DROP COLUMN IF EXISTS organisation_id;
ALTER TABLE notification_preferences
  ADD CONSTRAINT notification_preferences_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE notification_preferences
  ADD CONSTRAINT notification_preferences_user_id_key UNIQUE (user_id);

-- 5. Drop FKs, check constraints, and indexes referencing organisation_id
ALTER TABLE alerts DROP CONSTRAINT IF EXISTS alerts_monitoring_domain_id_organisation_id_fkey;
ALTER TABLE alerts DROP CONSTRAINT IF EXISTS alerts_organisation_id_fkey;
DROP INDEX IF EXISTS alerts_org_idx;
DROP INDEX IF EXISTS alerts_lifecycle_idx;
ALTER TABLE alerts DROP COLUMN IF EXISTS organisation_id;
ALTER TABLE alerts
  ADD CONSTRAINT alerts_monitoring_domain_id_fkey
  FOREIGN KEY (monitoring_domain_id) REFERENCES monitoring_domains(id) ON DELETE SET NULL ON UPDATE NO ACTION;
CREATE INDEX IF NOT EXISTS alerts_user_lifecycle_idx ON alerts (user_id, lifecycle_status);

ALTER TABLE audit_logs DROP CONSTRAINT IF EXISTS audit_logs_organisation_id_fkey;
DROP INDEX IF EXISTS audit_logs_org_idx;
ALTER TABLE audit_logs DROP COLUMN IF EXISTS organisation_id;

ALTER TABLE dmarc_sending_sources DROP CONSTRAINT IF EXISTS dmarc_sending_sources_organisation_id_fkey;
ALTER TABLE dmarc_sending_sources DROP COLUMN IF EXISTS organisation_id;

ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_domain_id_organisation_id_fkey;
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_organisation_id_fkey;
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_user_needs_org;
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_domain_needs_org;
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_id_organisation_id_key CASCADE;
DROP INDEX IF EXISTS orders_org_idx;
ALTER TABLE orders DROP COLUMN IF EXISTS organisation_id;
ALTER TABLE orders
  ADD CONSTRAINT orders_domain_id_fkey
  FOREIGN KEY (domain_id) REFERENCES domains(id) ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE reports DROP CONSTRAINT IF EXISTS reports_organisation_id_fkey;
DROP INDEX IF EXISTS reports_org_idx;
ALTER TABLE reports DROP COLUMN IF EXISTS organisation_id;

ALTER TABLE service_jobs DROP CONSTRAINT IF EXISTS service_jobs_after_scan_id_organisation_id_fkey;
ALTER TABLE service_jobs DROP CONSTRAINT IF EXISTS service_jobs_before_scan_id_organisation_id_fkey;
ALTER TABLE service_jobs DROP CONSTRAINT IF EXISTS service_jobs_domain_id_organisation_id_fkey;
ALTER TABLE service_jobs DROP CONSTRAINT IF EXISTS service_jobs_order_id_organisation_id_fkey;
ALTER TABLE service_jobs DROP CONSTRAINT IF EXISTS service_jobs_organisation_id_fkey;
ALTER TABLE service_jobs DROP CONSTRAINT IF EXISTS service_jobs_order_id_organisation_id_key;
DROP INDEX IF EXISTS service_jobs_org_idx;
ALTER TABLE service_jobs DROP COLUMN IF EXISTS organisation_id;
ALTER TABLE service_jobs
  ADD CONSTRAINT service_jobs_after_scan_id_fkey
  FOREIGN KEY (after_scan_id) REFERENCES scans(id) ON DELETE SET NULL ON UPDATE NO ACTION;
ALTER TABLE service_jobs
  ADD CONSTRAINT service_jobs_before_scan_id_fkey
  FOREIGN KEY (before_scan_id) REFERENCES scans(id) ON DELETE SET NULL ON UPDATE NO ACTION;
ALTER TABLE service_jobs
  ADD CONSTRAINT service_jobs_domain_id_fkey
  FOREIGN KEY (domain_id) REFERENCES domains(id) ON DELETE SET NULL ON UPDATE NO ACTION;
ALTER TABLE service_jobs
  ADD CONSTRAINT service_jobs_order_id_fkey
  FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE test_emails DROP CONSTRAINT IF EXISTS test_emails_domain_id_organisation_id_fkey;
ALTER TABLE test_emails DROP CONSTRAINT IF EXISTS test_emails_organisation_id_fkey;
ALTER TABLE test_emails DROP CONSTRAINT IF EXISTS test_emails_scan_id_organisation_id_fkey;
DROP INDEX IF EXISTS test_emails_org_idx;
ALTER TABLE test_emails DROP COLUMN IF EXISTS organisation_id;
ALTER TABLE test_emails
  ADD CONSTRAINT test_emails_domain_id_fkey
  FOREIGN KEY (domain_id) REFERENCES domains(id) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE test_emails
  ADD CONSTRAINT test_emails_scan_id_fkey
  FOREIGN KEY (scan_id) REFERENCES scans(id) ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE monitoring_domains DROP CONSTRAINT IF EXISTS monitoring_domains_domain_id_organisation_id_fkey;
ALTER TABLE monitoring_domains DROP CONSTRAINT IF EXISTS monitoring_domains_subscription_id_organisation_id_fkey;
ALTER TABLE monitoring_domains DROP CONSTRAINT IF EXISTS monitoring_domains_id_organisation_id_key CASCADE;
DROP INDEX IF EXISTS monitoring_domains_org_idx;
ALTER TABLE monitoring_domains DROP COLUMN IF EXISTS organisation_id;
ALTER TABLE monitoring_domains
  ADD CONSTRAINT monitoring_domains_domain_id_fkey
  FOREIGN KEY (domain_id) REFERENCES domains(id) ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE monitoring_domains
  ADD CONSTRAINT monitoring_domains_subscription_id_fkey
  FOREIGN KEY (subscription_id) REFERENCES subscriptions(id) ON DELETE CASCADE ON UPDATE NO ACTION;

ALTER TABLE scans DROP CONSTRAINT IF EXISTS scans_domain_id_organisation_id_fkey;
ALTER TABLE scans DROP CONSTRAINT IF EXISTS scans_organisation_id_fkey;
ALTER TABLE scans DROP CONSTRAINT IF EXISTS scans_anonymous_must_expire;
ALTER TABLE scans DROP CONSTRAINT IF EXISTS scans_domain_needs_org;
ALTER TABLE scans DROP CONSTRAINT IF EXISTS scans_id_organisation_id_key CASCADE;
DROP INDEX IF EXISTS scans_org_idx;
ALTER TABLE scans DROP COLUMN IF EXISTS organisation_id;
ALTER TABLE scans
  ADD CONSTRAINT scans_domain_id_fkey
  FOREIGN KEY (domain_id) REFERENCES domains(id) ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE scans
  ADD CONSTRAINT scans_anonymous_must_expire
  CHECK ((user_id IS NOT NULL) OR (expires_at IS NOT NULL));
ALTER TABLE scans
  ADD CONSTRAINT scans_domain_needs_user
  CHECK ((domain_id IS NULL) OR (user_id IS NOT NULL));

ALTER TABLE subscriptions DROP CONSTRAINT IF EXISTS subscriptions_organisation_id_fkey;
ALTER TABLE subscriptions DROP CONSTRAINT IF EXISTS subscriptions_id_organisation_id_key CASCADE;
DROP INDEX IF EXISTS subscriptions_one_live_per_plan_key;
ALTER TABLE subscriptions DROP COLUMN IF EXISTS organisation_id;
CREATE UNIQUE INDEX IF NOT EXISTS subscriptions_one_live_per_plan_key
  ON subscriptions (user_id, plan_id)
  WHERE (status = ANY (ARRAY['TRIALING'::sub_status, 'ACTIVE'::sub_status, 'PAST_DUE'::sub_status, 'UNPAID'::sub_status, 'PAUSED'::sub_status]));

ALTER TABLE domains DROP CONSTRAINT IF EXISTS domains_organisation_id_fkey;
ALTER TABLE domains DROP CONSTRAINT IF EXISTS domains_id_organisation_id_key CASCADE;
DROP INDEX IF EXISTS domains_org_name_key;
ALTER TABLE domains DROP COLUMN IF EXISTS organisation_id;
CREATE UNIQUE INDEX IF NOT EXISTS domains_user_name_key
  ON domains (user_id, name)
  WHERE (deleted_at IS NULL);

ALTER TABLE sessions DROP CONSTRAINT IF EXISTS sessions_active_organisation_id_fkey;
ALTER TABLE sessions DROP COLUMN IF EXISTS active_organisation_id;

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_default_organisation_id_fkey;
DROP INDEX IF EXISTS users_default_org_idx;
ALTER TABLE users DROP COLUMN IF EXISTS default_organisation_id;

-- 6. Drop organisation tables and org_role enum
DROP TABLE IF EXISTS organisation_invitations;
DROP TABLE IF EXISTS organisation_members;
DROP TABLE IF EXISTS organisations;
DROP TYPE IF EXISTS org_role;

-- 7. Update database functions/triggers to use user_id
CREATE OR REPLACE FUNCTION public.create_default_notification_preferences()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  INSERT INTO notification_preferences (user_id)
  VALUES (NEW.id)
  ON CONFLICT (user_id) DO NOTHING;
  RETURN NULL;
END $function$;

CREATE TRIGGER users_default_prefs
AFTER INSERT ON users
FOR EACH ROW
EXECUTE FUNCTION create_default_notification_preferences();

CREATE OR REPLACE FUNCTION public.enforce_test_email_rules()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.scan_id IS DISTINCT FROM OLD.scan_id
     OR NEW.domain_id IS DISTINCT FROM OLD.domain_id
     OR NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    IF NEW.user_id IS NULL THEN
      IF NEW.domain_id IS NOT NULL THEN
        RAISE EXCEPTION 'Anonymous test email cannot reference a domain' USING ERRCODE = 'check_violation';
      END IF;
      IF NEW.scan_id IS NOT NULL AND EXISTS (SELECT 1 FROM scans WHERE id = NEW.scan_id AND user_id IS NOT NULL) THEN
        RAISE EXCEPTION 'Anonymous test email cannot reference an owned scan' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.token_hash <> OLD.token_hash OR NEW.token_expires_at <> OLD.token_expires_at THEN
      RAISE EXCEPTION 'Test email tokens are immutable' USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.received_at IS NOT NULL AND NEW.received_at IS DISTINCT FROM OLD.received_at THEN
      RAISE EXCEPTION 'Test email address already used' USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.received_at IS NULL AND NEW.received_at IS NOT NULL AND now() > OLD.token_expires_at THEN
      RAISE EXCEPTION 'Test email address expired' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $function$;

DROP FUNCTION IF EXISTS public.should_notify(text, text, priority);
CREATE OR REPLACE FUNCTION public.should_notify(p_user_id text, p_severity priority)
RETURNS boolean
LANGUAGE sql
STABLE
AS $function$
  SELECT coalesce(
    (SELECT email_enabled AND CASE p_severity
              WHEN 'CRITICAL' THEN critical_alerts
              WHEN 'HIGH'     THEN warning_alerts
              WHEN 'MEDIUM'   THEN warning_alerts
              ELSE false END
       FROM notification_preferences
      WHERE user_id = p_user_id),
    false)
$function$;

CREATE OR REPLACE FUNCTION public.anonymise_user(p_user_id text)
RETURNS void
LANGUAGE plpgsql
AS $function$
DECLARE
  v_email  CITEXT;
  v_anon   CITEXT;
BEGIN
  SELECT email INTO v_email FROM users WHERE id = p_user_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'User % not found or already anonymised', p_user_id;
  END IF;
  v_anon := ('deleted-' || p_user_id || '@invalid.local')::citext;

  IF EXISTS (SELECT 1 FROM subscriptions
              WHERE user_id = p_user_id
                AND status IN ('TRIALING', 'ACTIVE', 'PAST_DUE', 'UNPAID', 'PAUSED', 'INCOMPLETE')) THEN
    RAISE EXCEPTION 'User % still has a live subscription; cancel it first', p_user_id;
  END IF;

  -- 1. credentials and personal operational data
  DELETE FROM sessions            WHERE user_id = p_user_id;
  DELETE FROM magic_link_tokens   WHERE user_id = p_user_id OR email = v_email;
  DELETE FROM test_emails         WHERE user_id = p_user_id;
  DELETE FROM scans               WHERE user_id = p_user_id;
  DELETE FROM domains             WHERE user_id = p_user_id;
  DELETE FROM reports             WHERE user_id = p_user_id;
  DELETE FROM alerts              WHERE user_id = p_user_id;

  -- 2. detach the person from remaining records
  UPDATE fix_plans     SET user_id = NULL             WHERE user_id = p_user_id;
  UPDATE partners      SET user_id = NULL             WHERE user_id = p_user_id;
  UPDATE service_jobs  SET user_id = NULL             WHERE user_id = p_user_id;
  UPDATE service_jobs  SET assigned_to_user_id = NULL WHERE assigned_to_user_id = p_user_id;
  UPDATE notification_logs SET email = v_anon, subject = '[redacted]', user_id = NULL WHERE user_id = p_user_id;

  -- 3. the user shell stays (referenced by financial and audit rows)
  UPDATE users
     SET email                 = v_anon,
         name                  = NULL,
         company_name          = NULL,
         linnworks_account_ref = NULL,
         marketing_opt_in      = false,
         deleted_at            = now()
   WHERE id = p_user_id;

  INSERT INTO audit_logs (action, entity_type, entity_id) VALUES ('user.anonymised', 'user', p_user_id);
END $function$;

COMMIT;
