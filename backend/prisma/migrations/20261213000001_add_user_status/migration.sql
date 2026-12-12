-- User suspension. Additive: every existing row becomes ACTIVE, nothing else
-- changes. Rollback (before the feature is used):
--   ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "users_suspended_has_timestamp";
--   ALTER TABLE "users" DROP COLUMN "suspended_reason", DROP COLUMN "suspended_at", DROP COLUMN "status";
--   DROP TYPE "user_status";
DO $$ BEGIN
  CREATE TYPE "user_status" AS ENUM ('ACTIVE', 'SUSPENDED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "status" "user_status" NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN IF NOT EXISTS "suspended_at" timestamptz NULL,
  ADD COLUMN IF NOT EXISTS "suspended_reason" text NULL;

-- A suspended row must say when it was suspended (Prisma cannot model CHECKs).
ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "users_suspended_has_timestamp";
ALTER TABLE "users" ADD CONSTRAINT "users_suspended_has_timestamp"
  CHECK ("status" = 'ACTIVE' OR "suspended_at" IS NOT NULL);
