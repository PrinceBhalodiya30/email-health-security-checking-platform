-- Weekly look-alike sweep state moves out of audit_logs.
-- Before: "when was this domain last swept?" was an audit_logs lookup per domain (N+1, unordered
-- take:200 candidates, state in an append-only audit table). Now it is a column the sweep can
-- filter and order on in SQL. Additive and nullable; audit_logs rows are still written as an audit
-- trail but are no longer read for scheduling.
ALTER TABLE "monitoring_domains" ADD COLUMN IF NOT EXISTS "last_lookalike_scan_at" TIMESTAMPTZ(6);

COMMENT ON COLUMN "monitoring_domains"."last_lookalike_scan_at" IS
  'When the weekly look-alike sweep last completed for this monitor''s domain. NULL = never swept (first sweep records a baseline without alerting).';

-- Backfill from the existing audit marker so already-baselined domains are not re-baselined
-- (which would silently swallow their next real findings).
UPDATE "monitoring_domains" m
   SET "last_lookalike_scan_at" = a.last_scan
  FROM (
        SELECT entity_id, MAX(created_at) AS last_scan
          FROM "audit_logs"
         WHERE action = 'lookalike.weekly_scan'
           AND entity_type = 'domain'
           AND entity_id IS NOT NULL
         GROUP BY entity_id
       ) a
 WHERE a.entity_id = m."domain_id"
   AND m."last_lookalike_scan_at" IS NULL;

-- The sweep now selects alert candidates by alert_sent_at IS NULL, so rows that were recorded as a
-- baseline (never meant to alert) must be stamped, or the next sweep would alert on all of them.
UPDATE "lookalike_domains"
   SET "alert_sent_at" = "first_seen_at"
 WHERE "alert_sent_at" IS NULL;

-- Due-sweep lookup: oldest-first among active monitors.
CREATE INDEX IF NOT EXISTS "monitoring_domains_lookalike_due_idx"
    ON "monitoring_domains" ("last_lookalike_scan_at" ASC NULLS FIRST)
 WHERE "active" = true;
