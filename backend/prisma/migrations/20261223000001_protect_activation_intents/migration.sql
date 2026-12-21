-- Protect activation intents: remembers WHICH domain the owner selected when a Protect quantity
-- increase needs extra payment, so the exact domain can be switched on after the payment provider
-- confirms it. Additive: one new table, no existing table or row is touched.
-- Nothing here grants protection by itself; activation still runs the normal monitoring and
-- entitlement checks.
CREATE TABLE IF NOT EXISTS "protect_activation_intents" (
  "id"                    TEXT        NOT NULL DEFAULT (gen_random_uuid())::text,
  "workspace_id"          TEXT        NOT NULL,
  "subscription_id"       TEXT        NOT NULL,
  "domain_id"             TEXT        NOT NULL,
  "requested_by_user_id"  TEXT        NOT NULL,
  "base_quantity"         INTEGER     NOT NULL,
  "target_quantity"       INTEGER     NOT NULL,
  "status"                TEXT        NOT NULL DEFAULT 'AWAITING_PAYMENT',
  "failure_code"          TEXT,
  "attempts"              INTEGER     NOT NULL DEFAULT 0,
  "retryable"             BOOLEAN     NOT NULL DEFAULT false,
  "lease_until"           TIMESTAMPTZ(6),
  "expires_at"            TIMESTAMPTZ(6) NOT NULL,
  "activated_at"          TIMESTAMPTZ(6),
  "created_at"            TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at"            TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "protect_activation_intents_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "protect_activation_intents_status_check"
    CHECK ("status" IN ('AWAITING_PAYMENT','ACTIVATING','ACTIVATED','ACTIVATION_FAILED','CANCELED','EXPIRED')),
  CONSTRAINT "protect_activation_intents_quantity_check"
    CHECK ("base_quantity" >= 0 AND "target_quantity" > "base_quantity"),
  CONSTRAINT "protect_activation_intents_workspace_fkey"
    FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "protect_activation_intents_subscription_fkey"
    FOREIGN KEY ("subscription_id") REFERENCES "subscriptions"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "protect_activation_intents_domain_fkey"
    FOREIGN KEY ("domain_id") REFERENCES "domains"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "protect_activation_intents_user_fkey"
    FOREIGN KEY ("requested_by_user_id") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
);

-- At most one open intent per workspace.
CREATE UNIQUE INDEX IF NOT EXISTS "protect_activation_intents_one_open_per_workspace_key"
  ON "protect_activation_intents" ("workspace_id")
  WHERE "status" IN ('AWAITING_PAYMENT','ACTIVATING','ACTIVATION_FAILED');

CREATE INDEX IF NOT EXISTS "protect_activation_intents_subscription_status_idx"
  ON "protect_activation_intents" ("subscription_id", "status");

COMMENT ON TABLE "protect_activation_intents" IS
  'Server-side record of the domain chosen for an extra paid Protect slot. AWAITING_PAYMENT grants nothing; activation runs only after the provider-confirmed quantity reaches target_quantity.';
