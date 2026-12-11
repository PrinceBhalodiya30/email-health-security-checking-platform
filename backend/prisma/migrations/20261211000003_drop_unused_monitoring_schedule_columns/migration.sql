-- Cleanup of 20261211000002: the daily/weekly fixed-time schedule options were
-- dropped from scope. Only plain interval schedules (interval_hours) remain.
-- All rows hold schedule_type = 'INTERVAL' and NULL time/weekday/timezone, so
-- no business data is lost. last_manual_run_at is kept (manual "Check now"
-- throttle).
ALTER TABLE "monitoring_domains"
  DROP CONSTRAINT IF EXISTS "monitoring_domains_schedule_shape_check",
  DROP CONSTRAINT IF EXISTS "monitoring_domains_schedule_weekday_check",
  DROP CONSTRAINT IF EXISTS "monitoring_domains_schedule_time_check",
  DROP CONSTRAINT IF EXISTS "monitoring_domains_schedule_type_check";

ALTER TABLE "monitoring_domains"
  DROP COLUMN IF EXISTS "schedule_type",
  DROP COLUMN IF EXISTS "schedule_time",
  DROP COLUMN IF EXISTS "schedule_weekday",
  DROP COLUMN IF EXISTS "schedule_timezone";
