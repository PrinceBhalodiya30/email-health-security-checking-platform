-- 4.6/4.7/4.9/4.10 hosted DMARC + SPF records served by DomainPulse DNS. Additive.
-- Rollback: DROP TABLE hosted_connection_checks; DROP TABLE hosted_dns_records; DROP TYPE ...
DO $$ BEGIN CREATE TYPE "hosted_record_kind" AS ENUM ('DMARC','SPF');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "hosted_connection_status" AS ENUM ('CONNECTED','MISSING','MISPOINTED','ERROR');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "hosted_dns_records" (
  "id" text PRIMARY KEY DEFAULT (gen_random_uuid())::text,
  "workspace_id" text NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "domain_id" text NOT NULL REFERENCES "domains"("id") ON DELETE CASCADE,
  "kind" "hosted_record_kind" NOT NULL,
  "hosted_label" text NOT NULL UNIQUE,
  "dmarc_policy" text NULL,
  "dmarc_rua" text NULL,
  "spf_services" jsonb NOT NULL DEFAULT '[]',
  "spf_ip_ranges" jsonb NOT NULL DEFAULT '[]',
  "spf_linked_record_ids" jsonb NOT NULL DEFAULT '[]',
  "rendered_value" text NOT NULL,
  "lookup_count" integer NOT NULL DEFAULT 0,
  "version" integer NOT NULL DEFAULT 1,
  "last_refreshed_at" timestamptz NULL,
  "disabled_at" timestamptz NULL,
  "created_by_user_id" text NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "hosted_dns_records_domain_kind_uq" UNIQUE ("domain_id","kind"),
  CONSTRAINT "hosted_dns_records_policy_chk" CHECK ("dmarc_policy" IS NULL OR "dmarc_policy" IN ('none','quarantine','reject')),
  CONSTRAINT "hosted_dns_records_lookups_chk" CHECK ("lookup_count" BETWEEN 0 AND 10)
);
CREATE INDEX IF NOT EXISTS "hosted_dns_records_workspace_idx" ON "hosted_dns_records" ("workspace_id");

CREATE TABLE IF NOT EXISTS "hosted_connection_checks" (
  "id" text PRIMARY KEY DEFAULT (gen_random_uuid())::text,
  "hosted_record_id" text NOT NULL REFERENCES "hosted_dns_records"("id") ON DELETE CASCADE,
  "status" "hosted_connection_status" NOT NULL,
  "observed_target" text NULL,
  "checked_at" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "hosted_connection_checks_record_idx" ON "hosted_connection_checks" ("hosted_record_id","checked_at" DESC);
