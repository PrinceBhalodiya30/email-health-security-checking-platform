ALTER TABLE "notification_preferences"
  ADD COLUMN "slack_enabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "teams_enabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "slack_webhook_url_encrypted" TEXT,
  ADD COLUMN "teams_webhook_url_encrypted" TEXT;

ALTER TABLE "notification_logs"
  ADD COLUMN "channel" TEXT NOT NULL DEFAULT 'EMAIL',
  ADD COLUMN "destination_hash" TEXT;

ALTER TYPE "check_type" ADD VALUE IF NOT EXISTS 'TLS_CERTIFICATE';

