-- 4.12 Cloudflare: explicit zone binding per domain, apply history, soft disconnect. Additive.
-- Rollback:
--   DROP TABLE cloudflare_dns_changes; DROP TABLE cloudflare_domain_zones;
--   DROP TYPE cloudflare_change_status; DROP TYPE cloudflare_connection_status;
--   ALTER TABLE cloudflare_connections DROP COLUMN status, DROP COLUMN permissions_checked_at;
--   (token_* nullability is intentionally not restored: rows may now hold NULL after a disconnect)

DO $$ BEGIN CREATE TYPE "cloudflare_connection_status" AS ENUM ('ACTIVE','REVOKED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "cloudflare_change_status" AS ENUM ('PENDING','VERIFIED','VERIFICATION_PENDING','FAILED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Disconnect keeps the row (so history keeps its anchor) but wipes the secret.
ALTER TABLE "cloudflare_connections"
  ADD COLUMN IF NOT EXISTS "status" "cloudflare_connection_status" NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN IF NOT EXISTS "permissions_checked_at" timestamptz NULL,
  ALTER COLUMN "token_ciphertext" DROP NOT NULL,
  ALTER COLUMN "token_iv" DROP NOT NULL,
  ALTER COLUMN "token_tag" DROP NOT NULL,
  ALTER COLUMN "token_last4" DROP NOT NULL;
UPDATE "cloudflare_connections" SET "status" = 'REVOKED' WHERE "revoked_at" IS NOT NULL AND "status" = 'ACTIVE';
ALTER TABLE "cloudflare_connections" ADD CONSTRAINT "cloudflare_connections_secret_chk"
  CHECK ("status" = 'REVOKED' OR ("token_ciphertext" IS NOT NULL AND "token_iv" IS NOT NULL AND "token_tag" IS NOT NULL));

CREATE TABLE IF NOT EXISTS "cloudflare_domain_zones" (
  "id" text PRIMARY KEY DEFAULT (gen_random_uuid())::text,
  "domain_id" text NOT NULL UNIQUE REFERENCES "domains"("id") ON DELETE CASCADE,
  "connection_id" text NOT NULL REFERENCES "cloudflare_connections"("id") ON DELETE CASCADE,
  "workspace_id" text NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "zone_id" text NOT NULL,
  "zone_name" text NOT NULL,
  "selected_by_user_id" text NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "verified_at" timestamptz NOT NULL DEFAULT now(),
  "created_at" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "cloudflare_domain_zones_connection_idx" ON "cloudflare_domain_zones" ("connection_id");

CREATE TABLE IF NOT EXISTS "cloudflare_dns_changes" (
  "id" text PRIMARY KEY DEFAULT (gen_random_uuid())::text,
  "workspace_id" text NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "domain_id" text NOT NULL REFERENCES "domains"("id") ON DELETE CASCADE,
  "applied_by_user_id" text NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "proposal_id" text NULL REFERENCES "dns_fix_proposals"("id") ON DELETE SET NULL,
  "zone_id" text NOT NULL,
  "zone_name" text NOT NULL,
  "action" text NOT NULL,
  "service" text NULL,
  "changes" jsonb NOT NULL,
  "status" "cloudflare_change_status" NOT NULL DEFAULT 'PENDING',
  "error" text NULL,
  "verification" jsonb NULL,
  "verified_at" timestamptz NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "completed_at" timestamptz NULL,
  CONSTRAINT "cloudflare_dns_changes_action_chk" CHECK ("action" IN ('SPF_ADD_SERVICE','SPF_USE_HOSTED','DMARC_USE_HOSTED'))
);
CREATE INDEX IF NOT EXISTS "cloudflare_dns_changes_domain_idx" ON "cloudflare_dns_changes" ("domain_id","created_at" DESC);
CREATE INDEX IF NOT EXISTS "cloudflare_dns_changes_workspace_idx" ON "cloudflare_dns_changes" ("workspace_id","created_at" DESC);
-- at most one in-flight apply per domain: the database enforces the concurrency lock
CREATE UNIQUE INDEX IF NOT EXISTS "cloudflare_dns_changes_one_pending_per_domain" ON "cloudflare_dns_changes" ("domain_id") WHERE "status" = 'PENDING';
