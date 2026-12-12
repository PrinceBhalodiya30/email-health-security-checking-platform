-- Domain ownership integrity (audit P0 item 4 / P1 workspace uniqueness).
-- Approved by the project owner. Preflight against the live database found no
-- existing duplicates for either rule. Partial unique indexes cannot be
-- expressed in schema.prisma, so this is raw SQL (like domains_user_name_key).

-- A domain name can be VERIFIED by at most one live domain row, platform-wide.
-- Backs up the application check in DomainVerificationService.verifyOwnership.
CREATE UNIQUE INDEX IF NOT EXISTS "domains_verified_name_key"
  ON "domains" ("name")
  WHERE "verified_at" IS NOT NULL AND "deleted_at" IS NULL;

-- A domain name can exist once per workspace, whichever member added it.
CREATE UNIQUE INDEX IF NOT EXISTS "domains_workspace_name_key"
  ON "domains" ("workspace_id", "name")
  WHERE "workspace_id" IS NOT NULL AND "deleted_at" IS NULL;
