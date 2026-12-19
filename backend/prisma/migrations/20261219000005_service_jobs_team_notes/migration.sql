-- DFY audit P2-7: split the shared notes column.
--
-- service_jobs.customer_notes was written by BOTH the customer (hand-over notes) and staff
-- (notes shown to the customer / in the completion report), so each overwrote the other.
-- customer_notes now holds only the customer's own text; team_notes holds what staff write for
-- the customer.
--
-- Additive and reversible. Existing customer_notes values are left untouched (it is not possible
-- to tell afterwards who wrote them); review recent jobs by hand if needed.
--
-- ROLLBACK:
--   ALTER TABLE "service_jobs" DROP COLUMN IF EXISTS "team_notes";

ALTER TABLE "service_jobs" ADD COLUMN IF NOT EXISTS "team_notes" TEXT;
