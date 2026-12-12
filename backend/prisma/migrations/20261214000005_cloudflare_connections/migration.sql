-- 4.12 encrypted Cloudflare API token per workspace. Additive.
-- Rollback: DROP TABLE cloudflare_connections;
CREATE TABLE IF NOT EXISTS "cloudflare_connections" (
  "id" text PRIMARY KEY DEFAULT (gen_random_uuid())::text,
  "workspace_id" text NOT NULL UNIQUE REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "token_ciphertext" text NOT NULL,
  "token_iv" text NOT NULL,
  "token_tag" text NOT NULL,
  "token_last4" varchar(4) NOT NULL,
  "created_by_user_id" text NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "last_verified_at" timestamptz NULL,
  "revoked_at" timestamptz NULL,
  "created_at" timestamptz NOT NULL DEFAULT now()
);
