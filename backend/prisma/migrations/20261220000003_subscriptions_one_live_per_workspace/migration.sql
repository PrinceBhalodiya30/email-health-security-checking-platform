-- Business rule: ONE live subscription per workspace (previously one per workspace+plan).
-- This migration never deletes or alters data. If existing rows already violate the rule it only
-- reports them (RAISE NOTICE) and skips creating the index; resolve the listed workspaces manually
-- (cancel the extra subscription at the provider) and re-run a follow-up migration.
DO $$
DECLARE
  violators integer;
  r record;
BEGIN
  SELECT count(*) INTO violators FROM (
    SELECT "workspace_id"
    FROM "subscriptions"
    WHERE "status" IN ('TRIALING', 'ACTIVE', 'PAST_DUE', 'UNPAID', 'PAUSED')
    GROUP BY "workspace_id"
    HAVING count(*) > 1
  ) v;

  IF violators > 0 THEN
    RAISE NOTICE 'subscriptions_one_live_per_workspace_key NOT created: % workspace(s) have more than one live subscription', violators;
    FOR r IN
      SELECT "workspace_id", count(*) AS live_count
      FROM "subscriptions"
      WHERE "status" IN ('TRIALING', 'ACTIVE', 'PAST_DUE', 'UNPAID', 'PAUSED')
      GROUP BY "workspace_id"
      HAVING count(*) > 1
    LOOP
      RAISE NOTICE 'workspace_id=% live_subscriptions=%', r."workspace_id", r.live_count;
    END LOOP;
  ELSE
    CREATE UNIQUE INDEX IF NOT EXISTS "subscriptions_one_live_per_workspace_key"
      ON "subscriptions" ("workspace_id")
      WHERE "status" IN ('TRIALING', 'ACTIVE', 'PAST_DUE', 'UNPAID', 'PAUSED');
  END IF;
END
$$;
