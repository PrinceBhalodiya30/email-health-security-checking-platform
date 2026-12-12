-- Staff-assisted DNS fixes: customer requests help, staff proposes, customer approves. Additive.
-- Rollback: DROP TABLE dns_fix_proposals; DROP TYPE dns_fix_status;
DO $$ BEGIN CREATE TYPE "dns_fix_status" AS ENUM
  ('REQUESTED','PROPOSED','APPLIED','REJECTED','EXPIRED','FAILED','CLOSED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "dns_fix_proposals" (
  "id" text PRIMARY KEY DEFAULT (gen_random_uuid())::text,
  "workspace_id" text NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "domain_id" text NOT NULL REFERENCES "domains"("id") ON DELETE CASCADE,
  "status" "dns_fix_status" NOT NULL DEFAULT 'REQUESTED',
  "request_note" text NULL,
  "requested_by_user_id" text NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "action" text NULL,
  "service" text NULL,
  "plan" jsonb NULL,
  "proposed_by_user_id" text NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "decided_by_user_id" text NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "result_note" text NULL,
  "expires_at" timestamptz NULL,
  "decided_at" timestamptz NULL,
  "applied_at" timestamptz NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "dns_fix_proposals_action_chk" CHECK ("action" IS NULL OR "action" IN ('SPF_ADD_SERVICE','SPF_USE_HOSTED','DMARC_USE_HOSTED')),
  CONSTRAINT "dns_fix_proposals_proposed_chk" CHECK ("status" NOT IN ('PROPOSED','APPLIED') OR ("action" IS NOT NULL AND "plan" IS NOT NULL AND "proposed_by_user_id" IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS "dns_fix_proposals_workspace_idx" ON "dns_fix_proposals" ("workspace_id","status","created_at" DESC);
CREATE INDEX IF NOT EXISTS "dns_fix_proposals_status_idx" ON "dns_fix_proposals" ("status","created_at" DESC);
-- one open request/proposal per domain at a time
CREATE UNIQUE INDEX IF NOT EXISTS "dns_fix_proposals_one_open_per_domain" ON "dns_fix_proposals" ("domain_id") WHERE "status" IN ('REQUESTED','PROPOSED');
