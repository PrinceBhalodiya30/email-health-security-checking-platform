-- Flexible monitoring schedules (additive, backwards compatible).
-- Existing rows keep behaving as plain interval schedules (schedule_type = 'INTERVAL').
ALTER TABLE "monitoring_domains"
  ADD COLUMN "schedule_type"      TEXT        NOT NULL DEFAULT 'INTERVAL',
  ADD COLUMN "schedule_time"      TEXT,
  ADD COLUMN "schedule_weekday"   SMALLINT,
  ADD COLUMN "schedule_timezone"  TEXT,
  ADD COLUMN "last_manual_run_at" TIMESTAMPTZ(6);

ALTER TABLE "monitoring_domains"
  ADD CONSTRAINT "monitoring_domains_schedule_type_check"
    CHECK ("schedule_type" IN ('INTERVAL', 'DAILY', 'WEEKLY')),
  ADD CONSTRAINT "monitoring_domains_schedule_time_check"
    CHECK ("schedule_time" IS NULL OR "schedule_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  ADD CONSTRAINT "monitoring_domains_schedule_weekday_check"
    CHECK ("schedule_weekday" IS NULL OR "schedule_weekday" BETWEEN 1 AND 7),
  ADD CONSTRAINT "monitoring_domains_schedule_shape_check"
    CHECK (
      ("schedule_type" = 'INTERVAL')
      OR ("schedule_type" = 'DAILY'  AND "schedule_time" IS NOT NULL AND "schedule_timezone" IS NOT NULL)
      OR ("schedule_type" = 'WEEKLY' AND "schedule_time" IS NOT NULL AND "schedule_timezone" IS NOT NULL AND "schedule_weekday" IS NOT NULL)
    );
