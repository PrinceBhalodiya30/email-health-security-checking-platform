-- 4.4 workspace branding + 4.5 revocable public report links. Additive.
-- Rollback: DROP TABLE report_share_links; ALTER TABLE workspaces DROP COLUMN brand_*.
ALTER TABLE "workspaces"
  ADD COLUMN IF NOT EXISTS "brand_company_name" text NULL,
  ADD COLUMN IF NOT EXISTS "brand_logo_url" text NULL,
  ADD COLUMN IF NOT EXISTS "brand_color" varchar(7) NULL,
  ADD COLUMN IF NOT EXISTS "brand_report_footer" text NULL;
ALTER TABLE "workspaces" DROP CONSTRAINT IF EXISTS "workspaces_brand_color_hex";
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_brand_color_hex"
  CHECK ("brand_color" IS NULL OR "brand_color" ~ '^#[0-9A-Fa-f]{6}$');

CREATE TABLE IF NOT EXISTS "report_share_links" (
  "id" text PRIMARY KEY DEFAULT (gen_random_uuid())::text,
  "workspace_id" text NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "domain_id" text NOT NULL REFERENCES "domains"("id") ON DELETE CASCADE,
  "token_hash" text NOT NULL UNIQUE,
  "created_by_user_id" text NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "expires_at" timestamptz NULL,
  "revoked_at" timestamptz NULL,
  "last_viewed_at" timestamptz NULL,
  "created_at" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "report_share_links_workspace_idx" ON "report_share_links" ("workspace_id", "domain_id");
