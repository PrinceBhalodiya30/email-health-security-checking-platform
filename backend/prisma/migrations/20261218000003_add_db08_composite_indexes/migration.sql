-- DB-08: Add composite indexes for monitoring, scans, alerts, and hosted DNS queries.
-- Data impact: index creation only (no table or row changes).
-- Rollback: DROP INDEX IF EXISTS for each of the 5 indexes below.

CREATE INDEX IF NOT EXISTS monitoring_domains_domain_idx
  ON public.monitoring_domains (domain_id);

CREATE INDEX IF NOT EXISTS monitoring_domains_active_status_next_scan_idx
  ON public.monitoring_domains (active, status, next_scan_at);

CREATE INDEX IF NOT EXISTS scans_source_status_started_idx
  ON public.scans (source, status, started_at);

CREATE INDEX IF NOT EXISTS alerts_status_category_created_idx
  ON public.alerts (status, category, created_at);

CREATE INDEX IF NOT EXISTS hosted_dns_records_kind_disabled_idx
  ON public.hosted_dns_records (kind, disabled_at);
