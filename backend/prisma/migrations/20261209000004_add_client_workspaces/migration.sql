BEGIN;

CREATE TYPE "workspace_type" AS ENUM ('PERSONAL', 'CLIENT');
CREATE TYPE "workspace_role" AS ENUM ('OWNER', 'ADMIN', 'MEMBER', 'VIEWER');
CREATE TYPE "workspace_invitation_status" AS ENUM ('PENDING', 'ACCEPTED', 'EXPIRED', 'REVOKED');

CREATE TABLE "workspaces" (
  "id" TEXT NOT NULL DEFAULT (gen_random_uuid())::text,
  "name" TEXT NOT NULL,
  "workspace_type" "workspace_type" NOT NULL DEFAULT 'CLIENT',
  "created_by_user_id" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "deleted_at" TIMESTAMPTZ(6),
  CONSTRAINT "workspaces_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "workspaces_created_by_user_id_fkey"
    FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION
);
CREATE INDEX "workspaces_created_by_idx" ON "workspaces"("created_by_user_id");
CREATE INDEX "workspaces_deleted_idx" ON "workspaces"("deleted_at");

CREATE TABLE "workspace_memberships" (
  "id" TEXT NOT NULL DEFAULT (gen_random_uuid())::text,
  "workspace_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "role" "workspace_role" NOT NULL DEFAULT 'MEMBER',
  "joined_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "workspace_memberships_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "workspace_memberships_workspace_user_key" UNIQUE ("workspace_id", "user_id"),
  CONSTRAINT "workspace_memberships_workspace_id_fkey"
    FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "workspace_memberships_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION
);
CREATE INDEX "workspace_memberships_user_idx" ON "workspace_memberships"("user_id");
CREATE INDEX "workspace_memberships_role_idx" ON "workspace_memberships"("workspace_id", "role");

CREATE TABLE "workspace_invitations" (
  "id" TEXT NOT NULL DEFAULT (gen_random_uuid())::text,
  "workspace_id" TEXT NOT NULL,
  "invited_email" CITEXT NOT NULL,
  "role" "workspace_role" NOT NULL,
  "token_hash" TEXT NOT NULL,
  "status" "workspace_invitation_status" NOT NULL DEFAULT 'PENDING',
  "invited_by_user_id" TEXT NOT NULL,
  "accepted_by_user_id" TEXT,
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  "accepted_at" TIMESTAMPTZ(6),
  "revoked_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "workspace_invitations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "workspace_invitations_token_hash_key" UNIQUE ("token_hash"),
  CONSTRAINT "workspace_invitations_workspace_id_fkey"
    FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "workspace_invitations_invited_by_user_id_fkey"
    FOREIGN KEY ("invited_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "workspace_invitations_accepted_by_user_id_fkey"
    FOREIGN KEY ("accepted_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION
);
CREATE INDEX "workspace_invitations_workspace_status_idx" ON "workspace_invitations"("workspace_id", "status");
CREATE INDEX "workspace_invitations_email_idx" ON "workspace_invitations"("invited_email");
CREATE INDEX "workspace_invitations_expires_idx" ON "workspace_invitations"("expires_at");
CREATE UNIQUE INDEX "workspace_invitations_active_email_key"
  ON "workspace_invitations"("workspace_id", "invited_email")
  WHERE "status" = 'PENDING';

ALTER TABLE "domains"
  ADD COLUMN "workspace_id" TEXT;
ALTER TABLE "users"
  ADD COLUMN "active_workspace_id" TEXT;

INSERT INTO "workspaces" ("id", "name", "workspace_type", "created_by_user_id")
SELECT
  gen_random_uuid()::text,
  COALESCE(NULLIF(BTRIM(u."name"), ''), 'Personal workspace'),
  'PERSONAL',
  u."id"
FROM "users" u
WHERE u."deleted_at" IS NULL
ON CONFLICT DO NOTHING;

INSERT INTO "workspace_memberships" ("id", "workspace_id", "user_id", "role")
SELECT gen_random_uuid()::text, w."id", w."created_by_user_id", 'OWNER'
FROM "workspaces" w
WHERE w."workspace_type" = 'PERSONAL'
ON CONFLICT ("workspace_id", "user_id") DO NOTHING;

UPDATE "domains" d
SET "workspace_id" = w."id"
FROM "workspaces" w
WHERE w."workspace_type" = 'PERSONAL'
  AND w."created_by_user_id" = d."user_id";

UPDATE "users" u
SET "active_workspace_id" = w."id"
FROM "workspaces" w
WHERE w."workspace_type" = 'PERSONAL'
  AND w."created_by_user_id" = u."id";

ALTER TABLE "domains"
  ADD CONSTRAINT "domains_workspace_id_fkey"
  FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE SET NULL ON UPDATE NO ACTION;
CREATE INDEX "domains_workspace_idx" ON "domains"("workspace_id");

ALTER TABLE "users"
  ADD CONSTRAINT "users_active_workspace_id_fkey"
  FOREIGN KEY ("active_workspace_id") REFERENCES "workspaces"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

COMMIT;
