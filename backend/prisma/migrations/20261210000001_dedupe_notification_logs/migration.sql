BEGIN;

WITH ranked AS (
  SELECT
    id,
    ROW_NUMBER() OVER (
      PARTITION BY alert_id, user_id, channel
      ORDER BY created_at ASC, id ASC
    ) AS duplicate_rank
  FROM notification_logs
  WHERE alert_id IS NOT NULL
    AND user_id IS NOT NULL
)
DELETE FROM notification_logs
WHERE id IN (
  SELECT id
  FROM ranked
  WHERE duplicate_rank > 1
);

ALTER TABLE notification_logs
  ADD CONSTRAINT notification_logs_alert_user_channel_key
  UNIQUE (alert_id, user_id, channel);

COMMIT;
