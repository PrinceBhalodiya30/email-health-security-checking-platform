BEGIN;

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

  WITH x AS (SELECT id FROM organisation_invitations
              WHERE accepted_at IS NULL AND expires_at < now() - interval '30 days'
              LIMIT p_batch_size FOR UPDATE SKIP LOCKED)
  DELETE FROM organisation_invitations i USING x WHERE i.id = x.id;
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

UPDATE notification_logs
SET alert_id = NULL
WHERE alert_id IN (SELECT id FROM alerts WHERE category = 'DMARC');

DELETE FROM alerts WHERE category = 'DMARC';
ALTER TABLE alerts DROP COLUMN related_dmarc_report_id;

DROP TABLE dmarc_report_records;
DROP TABLE dmarc_reports;
DROP TABLE dmarc_report_ingestions;
DROP TABLE dmarc_sending_sources;

ALTER TABLE domains
  DROP COLUMN dmarc_rua_token,
  DROP COLUMN dmarc_rua_rotated_at;

ALTER TABLE retention_policies
  DROP CONSTRAINT retention_policies_data_class_check;

DELETE FROM retention_policies WHERE data_class = 'DMARC_RAW_XML';

ALTER TABLE retention_policies
  ADD CONSTRAINT retention_policies_data_class_check
  CHECK (data_class = ANY (ARRAY[
    'TEST_EMAIL_RAW_HEADERS'::text,
    'STRIPE_WEBHOOK_PAYLOAD'::text,
    'NOTIFICATION_LOGS'::text,
    'SERVICE_JOB_ACCESS_NOTES'::text,
    'AUDIT_LOGS'::text,
    'FINANCIAL_RECORDS'::text
  ]));

UPDATE plans
SET features = features - 'dmarc_reports'
WHERE features ? 'dmarc_reports';

CREATE TYPE alert_type_without_dmarc_reports AS ENUM (
  'SCORE_DROPPED',
  'SENDER_FAILING',
  'DELIVERY_FAILURE',
  'SPOOFING_ATTEMPT',
  'LOOKALIKE_DOMAIN',
  'BLOCKLISTED',
  'DOMAIN_EXPIRING',
  'DNS_RECORD_CHANGED',
  'DMARC_POLICY_CHANGED',
  'FORGOTTEN_SERVICE',
  'RECOVERED',
  'VERIFICATION_LOST'
);

ALTER TABLE alerts
  ALTER COLUMN type TYPE alert_type_without_dmarc_reports
  USING type::text::alert_type_without_dmarc_reports;

DROP TYPE alert_type;
ALTER TYPE alert_type_without_dmarc_reports RENAME TO alert_type;

DROP TYPE dmarc_disposition;
DROP TYPE dmarc_source_classification;

COMMIT;
