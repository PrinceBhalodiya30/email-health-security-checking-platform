-- P1 1.6 Check Again Per Fix. Additive and nullable: a stable, persisted link between a fix step and the scan
-- check it remediates, so verification no longer depends on re-deriving the plan and matching step_order.
-- Existing rows keep NULL; the application backfills them lazily (step_order fallback) the first time a legacy
-- step is verified. No existing column, row, index or constraint is changed.
-- Rollback: ALTER TABLE "fix_plan_steps" DROP COLUMN "check_type";

ALTER TABLE "fix_plan_steps" ADD COLUMN IF NOT EXISTS "check_type" "check_type";
