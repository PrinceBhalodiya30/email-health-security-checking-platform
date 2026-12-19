-- DFY audit P3: database backstop for "one unpaid order per domain".
--
-- The application serialises order creation with an advisory lock; this partial unique index is
-- the safety net if that ever fails. Only PENDING is constrained: a PAID order is allowed to
-- coexist with a new one once its job is closed, which an index cannot express.
-- The application already treats a unique violation here as "resume the existing order".
--
-- Prisma cannot express partial indexes, so schema.prisma is intentionally unchanged.
-- Checked on the live database before writing: no workspace/domain has two PENDING orders.
-- If this fails on another database, cancel or merge the duplicate PENDING orders first:
--   SELECT workspace_id, domain_id, count(*) FROM orders
--   WHERE status = 'PENDING' AND domain_id IS NOT NULL GROUP BY 1,2 HAVING count(*) > 1;
--
-- ROLLBACK:
--   DROP INDEX IF EXISTS "orders_one_pending_per_domain_idx";

CREATE UNIQUE INDEX IF NOT EXISTS "orders_one_pending_per_domain_idx"
  ON "orders" ("workspace_id", "domain_id")
  WHERE "status" = 'PENDING' AND "domain_id" IS NOT NULL;
