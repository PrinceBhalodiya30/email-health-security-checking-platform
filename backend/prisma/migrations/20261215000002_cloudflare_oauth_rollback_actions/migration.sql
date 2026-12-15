-- 4.12 Cloudflare upgrade: multiple connections per workspace, OAuth, rollback, expanded fix actions. Additive
-- except for dropping the one-connection-per-workspace unique index and widening two action CHECKs.
-- Rollback (only safe while every workspace still has at most one connection and only the 3 original actions exist):
--   ALTER TABLE cloudflare_dns_changes DROP COLUMN reverted_by_change_id, DROP COLUMN reverted_at;
--   ALTER TABLE cloudflare_connections DROP COLUMN label, DROP COLUMN auth_type, DROP COLUMN refresh_ciphertext,
--     DROP COLUMN refresh_iv, DROP COLUMN refresh_tag, DROP COLUMN token_expires_at;
--   DROP INDEX cloudflare_connections_workspace_idx; DROP INDEX cloudflare_connections_workspace_label_uq;
--   CREATE UNIQUE INDEX cloudflare_connections_workspace_id_key ON cloudflare_connections (workspace_id);
--   DROP TYPE cloudflare_auth_type;  (and restore the two *_action_chk constraints to the 3 original values)

DO $$ BEGIN CREATE TYPE "cloudflare_auth_type" AS ENUM ('API_TOKEN','OAUTH');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE "cloudflare_connections"
  ADD COLUMN IF NOT EXISTS "label" varchar(100) NOT NULL DEFAULT 'Cloudflare',
  ADD COLUMN IF NOT EXISTS "auth_type" "cloudflare_auth_type" NOT NULL DEFAULT 'API_TOKEN',
  ADD COLUMN IF NOT EXISTS "refresh_ciphertext" text NULL,
  ADD COLUMN IF NOT EXISTS "refresh_iv" text NULL,
  ADD COLUMN IF NOT EXISTS "refresh_tag" text NULL,
  ADD COLUMN IF NOT EXISTS "token_expires_at" timestamptz NULL;

-- An OAuth refresh token is stored all-or-nothing.
ALTER TABLE "cloudflare_connections" ADD CONSTRAINT "cloudflare_connections_refresh_chk"
  CHECK (("refresh_ciphertext" IS NULL AND "refresh_iv" IS NULL AND "refresh_tag" IS NULL)
      OR ("refresh_ciphertext" IS NOT NULL AND "refresh_iv" IS NOT NULL AND "refresh_tag" IS NOT NULL));

ALTER TABLE "cloudflare_connections" DROP CONSTRAINT IF EXISTS "cloudflare_connections_workspace_id_key";
CREATE INDEX IF NOT EXISTS "cloudflare_connections_workspace_idx" ON "cloudflare_connections" ("workspace_id");
CREATE UNIQUE INDEX IF NOT EXISTS "cloudflare_connections_workspace_label_uq"
  ON "cloudflare_connections" ("workspace_id", lower("label")) WHERE "revoked_at" IS NULL;

ALTER TABLE "cloudflare_dns_changes"
  ADD COLUMN IF NOT EXISTS "reverted_at" timestamptz NULL,
  ADD COLUMN IF NOT EXISTS "reverted_by_change_id" text NULL REFERENCES "cloudflare_dns_changes"("id") ON DELETE SET NULL;

ALTER TABLE "cloudflare_dns_changes" DROP CONSTRAINT IF EXISTS "cloudflare_dns_changes_action_chk";
ALTER TABLE "cloudflare_dns_changes" ADD CONSTRAINT "cloudflare_dns_changes_action_chk"
  CHECK ("action" IN ('SPF_ADD_SERVICE','SPF_USE_HOSTED','DMARC_USE_HOSTED','DMARC_SET_POLICY','DKIM_ADD_RECORD','CUSTOM_DNS_RECORD','DNS_ROLLBACK'));

ALTER TABLE "dns_fix_proposals" DROP CONSTRAINT IF EXISTS "dns_fix_proposals_action_chk";
ALTER TABLE "dns_fix_proposals" ADD CONSTRAINT "dns_fix_proposals_action_chk"
  CHECK ("action" IS NULL OR "action" IN ('SPF_ADD_SERVICE','SPF_USE_HOSTED','DMARC_USE_HOSTED','DMARC_SET_POLICY','DKIM_ADD_RECORD','CUSTOM_DNS_RECORD'));
