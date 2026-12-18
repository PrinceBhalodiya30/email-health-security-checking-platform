-- DB-03: stored procedures that no longer matched the schema.
--   purge_expired_data(): referenced the dropped table organisation_invitations, so the whole
--     function failed at runtime. Now purges expired workspace_invitations (same rule: never
--     accepted, expired > 30 days).
--   anonymise_user(): hard-deleted domains/scans/reports/alerts, which fails against
--     orders.domain_id / test_emails.domain_id (NO ACTION) and destroys history. It now mirrors
--     the application's eraseUserAccount(): soft-delete only workspaces nobody else belongs to
--     (with every domain in them), disable hosted DNS / share links / reporting addresses /
--     open fix proposals / Cloudflare tokens, revoke sessions, scrub PII, keep financial rows.
-- Data impact: none at deploy time (function definitions only). No table or index changes.
-- Rollback: re-create the previous definitions from migrations 20261209000001 / 20261208000001.
-- Statements are separated by a marker line so tests can run them one by one.

CREATE OR REPLACE FUNCTION public.purge_expired_data(p_batch_size integer DEFAULT 5000)
 RETURNS TABLE(item text, rows_affected bigint)
 LANGUAGE plpgsql
AS $function$
DECLARE
  n BIGINT;
  d INTEGER;
BEGIN
  IF p_batch_size IS NULL OR p_batch_size < 1 THEN
    RAISE EXCEPTION 'p_batch_size must be >= 1';
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtext('email_health.purge_expired_data')) THEN
    RAISE NOTICE 'purge_expired_data is already running; skipping';
    RETURN;
  END IF;
  PERFORM set_config('lock_timeout', '5s', true);

  WITH x AS (SELECT id FROM scans WHERE expires_at < now() ORDER BY expires_at LIMIT p_batch_size FOR UPDATE SKIP LOCKED)
  DELETE FROM scans s USING x WHERE s.id = x.id;
  GET DIAGNOSTICS n = ROW_COUNT;  item := 'expired scans';                rows_affected := n; RETURN NEXT;

  WITH x AS (SELECT id FROM test_emails WHERE expires_at < now() ORDER BY expires_at LIMIT p_batch_size FOR UPDATE SKIP LOCKED)
  DELETE FROM test_emails t USING x WHERE t.id = x.id;
  GET DIAGNOSTICS n = ROW_COUNT;  item := 'expired test emails';          rows_affected := n; RETURN NEXT;

  WITH x AS (SELECT id FROM magic_link_tokens WHERE expires_at < now() - interval '1 day' LIMIT p_batch_size FOR UPDATE SKIP LOCKED)
  DELETE FROM magic_link_tokens m USING x WHERE m.id = x.id;
  GET DIAGNOSTICS n = ROW_COUNT;  item := 'magic link tokens';            rows_affected := n; RETURN NEXT;

  WITH x AS (SELECT id FROM sessions WHERE expires_at < now() LIMIT p_batch_size FOR UPDATE SKIP LOCKED)
  DELETE FROM sessions s USING x WHERE s.id = x.id;
  GET DIAGNOSTICS n = ROW_COUNT;  item := 'sessions';                     rows_affected := n; RETURN NEXT;

  WITH x AS (SELECT id FROM domain_verifications
              WHERE (verified_at IS NULL AND expires_at < now() - interval '7 days')
                 OR (verified_at IS NOT NULL AND verified_at < now() - interval '30 days')
              LIMIT p_batch_size FOR UPDATE SKIP LOCKED)
  DELETE FROM domain_verifications v USING x WHERE v.id = x.id;
  GET DIAGNOSTICS n = ROW_COUNT;  item := 'domain verification tokens';   rows_affected := n; RETURN NEXT;

  WITH x AS (SELECT id FROM workspace_invitations
              WHERE accepted_at IS NULL AND expires_at < now() - interval '30 days'
              LIMIT p_batch_size FOR UPDATE SKIP LOCKED)
  DELETE FROM workspace_invitations i USING x WHERE i.id = x.id;
  GET DIAGNOSTICS n = ROW_COUNT;  item := 'expired invitations';          rows_affected := n; RETURN NEXT;

  WITH x AS (SELECT id FROM rdap_cache WHERE expires_at < now() LIMIT p_batch_size FOR UPDATE SKIP LOCKED)
  DELETE FROM rdap_cache c USING x WHERE c.id = x.id;
  GET DIAGNOSTICS n = ROW_COUNT;  item := 'rdap cache';                   rows_affected := n; RETURN NEXT;

  WITH x AS (SELECT id FROM blocklist_cache WHERE expires_at < now() LIMIT p_batch_size FOR UPDATE SKIP LOCKED)
  DELETE FROM blocklist_cache c USING x WHERE c.id = x.id;
  GET DIAGNOSTICS n = ROW_COUNT;  item := 'blocklist cache';              rows_affected := n; RETURN NEXT;

  UPDATE reports SET status = 'EXPIRED'
   WHERE id IN (SELECT id FROM reports WHERE status = 'READY' AND expires_at < now() LIMIT p_batch_size FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS n = ROW_COUNT;  item := 'reports expired';              rows_affected := n; RETURN NEXT;

  UPDATE fix_pack_artifacts SET status = 'EXPIRED'
   WHERE id IN (SELECT id FROM fix_pack_artifacts WHERE status = 'READY' AND expires_at < now() LIMIT p_batch_size FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS n = ROW_COUNT;  item := 'fix pack files marked expired'; rows_affected := n; RETURN NEXT;

  n := 0;  d := retention_days('TEST_EMAIL_RAW_HEADERS');
  IF d IS NOT NULL THEN
    UPDATE email_headers
       SET raw = NULL, parsed = '{}'::jsonb, received_chain = NULL, return_path = NULL, raw_purged_at = now()
     WHERE id IN (SELECT id FROM email_headers
                   WHERE raw_purged_at IS NULL AND created_at < now() - make_interval(days => d)
                   ORDER BY created_at LIMIT p_batch_size FOR UPDATE SKIP LOCKED);
    GET DIAGNOSTICS n = ROW_COUNT;
    UPDATE test_emails SET subject = NULL, from_address = NULL
     WHERE id IN (SELECT id FROM test_emails
                   WHERE (subject IS NOT NULL OR from_address IS NOT NULL) AND created_at < now() - make_interval(days => d)
                   LIMIT p_batch_size FOR UPDATE SKIP LOCKED);
  END IF;
  item := 'raw email headers redacted'; rows_affected := n; RETURN NEXT;

  n := 0;  d := retention_days('STRIPE_WEBHOOK_PAYLOAD');
  IF d IS NOT NULL THEN
    UPDATE stripe_webhook_events
       SET payload = '{"redacted":true}'::jsonb, payload_redacted_at = now()
     WHERE id IN (SELECT id FROM stripe_webhook_events
                   WHERE payload_redacted_at IS NULL AND processed_at IS NOT NULL
                     AND received_at < now() - make_interval(days => d)
                   ORDER BY received_at LIMIT p_batch_size FOR UPDATE SKIP LOCKED);
    GET DIAGNOSTICS n = ROW_COUNT;
  END IF;
  item := 'webhook payloads redacted'; rows_affected := n; RETURN NEXT;

  n := 0;  d := retention_days('NOTIFICATION_LOGS');
  IF d IS NOT NULL THEN
    UPDATE notification_logs
       SET email = ('redacted+' || id || '@invalid.local')::citext, subject = '[redacted]'
     WHERE id IN (SELECT id FROM notification_logs
                   WHERE created_at < now() - make_interval(days => d) AND email NOT LIKE 'redacted+%@invalid.local'
                   ORDER BY created_at LIMIT p_batch_size FOR UPDATE SKIP LOCKED);
    GET DIAGNOSTICS n = ROW_COUNT;
  END IF;
  item := 'notification logs anonymised'; rows_affected := n; RETURN NEXT;

  n := 0;  d := retention_days('SERVICE_JOB_ACCESS_NOTES');
  IF d IS NOT NULL THEN
    UPDATE service_jobs SET access_notes = NULL
     WHERE id IN (SELECT id FROM service_jobs
                   WHERE access_notes IS NOT NULL AND completed_at < now() - make_interval(days => d)
                   LIMIT p_batch_size FOR UPDATE SKIP LOCKED);
    GET DIAGNOSTICS n = ROW_COUNT;
  END IF;
  item := 'service job access notes cleared'; rows_affected := n; RETURN NEXT;

  n := 0;
  IF EXISTS (SELECT 1 FROM retention_policies
              WHERE data_class = 'AUDIT_LOGS' AND enabled AND action = 'DELETE' AND retain_days IS NOT NULL) THEN
    SELECT retain_days INTO d FROM retention_policies WHERE data_class = 'AUDIT_LOGS';
    PERFORM set_config('app.allow_audit_purge', 'on', true);
    WITH x AS (SELECT id FROM audit_logs WHERE created_at < now() - make_interval(days => d)
                ORDER BY created_at LIMIT p_batch_size FOR UPDATE SKIP LOCKED)
    DELETE FROM audit_logs a USING x WHERE a.id = x.id;
    GET DIAGNOSTICS n = ROW_COUNT;
    PERFORM set_config('app.allow_audit_purge', 'off', true);
  END IF;
  item := 'audit logs (policy)'; rows_affected := n; RETURN NEXT;
END
$function$;

-- @@statement

CREATE OR REPLACE FUNCTION public.anonymise_user(p_user_id text)
 RETURNS void
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_email       citext;
  v_role        text;
  v_anon        citext;
  v_now         timestamptz := now();
  v_ws          text[] := '{}';
  m             record;
  v_others      integer;
  v_other_owner integer;
BEGIN
  SELECT email, role::text INTO v_email, v_role
    FROM users WHERE id = p_user_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'User % not found or already anonymised', p_user_id;
  END IF;
  v_anon := ('deleted+' || p_user_id || '@deleted.invalid')::citext;

  -- the last platform admin cannot be removed (serialised with role changes)
  IF v_role = 'ADMIN' THEN
    PERFORM pg_advisory_xact_lock(hashtext('admin-role-change'));
    IF NOT EXISTS (SELECT 1 FROM users
                    WHERE role::text = 'ADMIN' AND deleted_at IS NULL
                      AND status::text = 'ACTIVE' AND id <> p_user_id) THEN
      RAISE EXCEPTION 'User % is the last platform admin', p_user_id;
    END IF;
  END IF;

  IF EXISTS (SELECT 1 FROM subscriptions
              WHERE user_id = p_user_id
                AND status::text IN ('TRIALING', 'ACTIVE', 'PAST_DUE', 'UNPAID', 'PAUSED', 'INCOMPLETE')) THEN
    RAISE EXCEPTION 'User % still has a live subscription; cancel it first', p_user_id;
  END IF;

  -- 1. workspaces: delete only those nobody else belongs to
  FOR m IN
    SELECT wm.workspace_id, wm.role::text AS role, w.workspace_type::text AS workspace_type
      FROM workspace_memberships wm
      JOIN workspaces w ON w.id = wm.workspace_id AND w.deleted_at IS NULL
     WHERE wm.user_id = p_user_id
  LOOP
    SELECT count(*), count(*) FILTER (WHERE role::text = 'OWNER')
      INTO v_others, v_other_owner
      FROM workspace_memberships
     WHERE workspace_id = m.workspace_id AND user_id <> p_user_id;
    IF v_others = 0 THEN
      v_ws := v_ws || m.workspace_id;
    ELSIF m.role = 'OWNER' AND v_other_owner = 0 AND m.workspace_type <> 'PERSONAL' THEN
      RAISE EXCEPTION 'User % is the only owner of workspace % that still has members', p_user_id, m.workspace_id;
    END IF;
  END LOOP;
  v_ws := v_ws || ARRAY(SELECT id FROM workspaces
                         WHERE created_by_user_id = p_user_id AND workspace_type::text = 'PERSONAL'
                           AND deleted_at IS NULL AND NOT (id = ANY (v_ws)));

  IF cardinality(v_ws) > 0 THEN
    -- Soft delete (never hard delete): orders and test_emails reference domains
    -- with NO ACTION, and history must be kept. Every domain in the workspace goes,
    -- whoever added it, and everything that serves or acts for it is switched off.
    UPDATE monitoring_domains
       SET active = false, status = 'PAUSED', suspended_at = v_now,
           suspended_reason = 'ACCOUNT_DELETED', updated_at = v_now
     WHERE domain_id IN (SELECT id FROM domains WHERE workspace_id = ANY (v_ws));
    UPDATE hosted_dns_records SET disabled_at = v_now, updated_at = v_now
     WHERE workspace_id = ANY (v_ws) AND disabled_at IS NULL;
    UPDATE report_share_links SET revoked_at = v_now
     WHERE workspace_id = ANY (v_ws) AND revoked_at IS NULL;
    UPDATE dns_fix_proposals
       SET status = 'CLOSED', result_note = 'Domain or workspace deleted.', updated_at = v_now
     WHERE workspace_id = ANY (v_ws) AND status::text IN ('REQUESTED', 'PROPOSED');
    UPDATE dmarc_reporting_addresses SET active = false, updated_at = v_now
     WHERE active AND domain_id IN (SELECT id FROM domains WHERE workspace_id = ANY (v_ws));
    UPDATE cloudflare_connections SET status = 'REVOKED', revoked_at = v_now
     WHERE workspace_id = ANY (v_ws) AND status::text = 'ACTIVE';
    UPDATE domains SET deleted_at = v_now, updated_at = v_now
     WHERE workspace_id = ANY (v_ws) AND deleted_at IS NULL;
    UPDATE workspaces SET deleted_at = v_now, updated_at = v_now WHERE id = ANY (v_ws);
  END IF;

  -- 2. credentials, secrets and personal operational data
  UPDATE workspace_invitations
     SET status = 'REVOKED', revoked_at = v_now, updated_at = v_now
   WHERE invited_by_user_id = p_user_id AND status::text = 'PENDING';
  DELETE FROM workspace_memberships    WHERE user_id = p_user_id;
  DELETE FROM notification_preferences WHERE user_id = p_user_id;
  DELETE FROM magic_link_tokens        WHERE user_id = p_user_id OR email = v_email;
  UPDATE sessions SET revoked_at = v_now WHERE user_id = p_user_id AND revoked_at IS NULL;

  -- 3. scrub personal data that stays for statistics / audit references
  UPDATE notification_logs
     SET email = v_anon, subject = '[redacted]', destination_hash = NULL,
         provider_message_id = NULL, error = NULL
   WHERE user_id = p_user_id;
  UPDATE test_emails SET from_address = NULL, subject = NULL WHERE user_id = p_user_id;
  UPDATE email_headers
     SET raw = NULL, raw_purged_at = v_now, parsed = '{}'::jsonb,
         received_chain = NULL, return_path = NULL, sending_ip = NULL
   WHERE test_email_id IN (SELECT id FROM test_emails WHERE user_id = p_user_id);
  UPDATE fix_plans    SET user_id = NULL WHERE user_id = p_user_id;
  UPDATE partners     SET user_id = NULL WHERE user_id = p_user_id;
  UPDATE service_jobs SET user_id = NULL WHERE user_id = p_user_id;
  UPDATE service_jobs SET assigned_to_user_id = NULL WHERE assigned_to_user_id = p_user_id;

  -- 4. the user row stays (financial and audit rows reference it);
  --    stripe_customer_id is kept on purpose to reconcile retained financial records
  UPDATE users
     SET email = v_anon, name = NULL, company_name = NULL, google_sub = NULL,
         linnworks_account_ref = NULL, is_linnworks_client = false,
         marketing_opt_in = false, active_workspace_id = NULL,
         deleted_at = v_now, updated_at = v_now
   WHERE id = p_user_id;

  INSERT INTO audit_logs (action, entity_type, entity_id) VALUES ('user.anonymised', 'user', p_user_id);
END $function$;
