-- Remove the Slack and Microsoft Teams notification channels.
-- Notifications are email + in-app only.
--
-- Data impact: drops 5 columns that only the removed webhook channels used.
--   notification_preferences: slack_enabled, teams_enabled,
--     slack_webhook_url_encrypted, teams_webhook_url_encrypted
--   notification_logs: destination_hash
-- Verified on the live database before writing this migration: no preference
-- row had a Slack/Teams setting enabled or a stored webhook URL, no
-- notification_logs row had a destination_hash, and the only log channel was
-- 'EMAIL'. The two NOT NULL check constraints on the dropped boolean columns
-- go with them. notification_logs.channel is kept (part of the
-- alert/user/channel unique key; now always 'EMAIL').
-- Rollback: re-add the columns (see 20261209000002_add_notification_webhooks);
-- the dropped webhook URLs cannot be restored (none existed).

-- 1. anonymise_user() referenced notification_logs.destination_hash. Redefine it
--    first, unchanged apart from that assignment, so it keeps working once the
--    column is gone.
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
     SET email = v_anon, subject = '[redacted]',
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

-- 2. Drop the unused columns.
ALTER TABLE public.notification_preferences
  DROP COLUMN IF EXISTS slack_enabled,
  DROP COLUMN IF EXISTS teams_enabled,
  DROP COLUMN IF EXISTS slack_webhook_url_encrypted,
  DROP COLUMN IF EXISTS teams_webhook_url_encrypted;

ALTER TABLE public.notification_logs
  DROP COLUMN IF EXISTS destination_hash;
