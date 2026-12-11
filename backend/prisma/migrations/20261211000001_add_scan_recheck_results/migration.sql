BEGIN;

CREATE TABLE "scan_recheck_results" (
  "id" TEXT NOT NULL DEFAULT (gen_random_uuid())::text,
  "scan_id" TEXT NOT NULL,
  "user_id" TEXT,
  "fix_plan_step_id" TEXT,
  "check_type" "check_type" NOT NULL,
  "result_kind" TEXT NOT NULL DEFAULT 'SINGLE_CHECK',
  "selector" TEXT,
  "previous_status" TEXT,
  "current_status" TEXT NOT NULL,
  "outcome" TEXT NOT NULL,
  "previous_score" SMALLINT,
  "new_score" SMALLINT,
  "score_delta" SMALLINT,
  "new_grade" TEXT,
  "summary" TEXT,
  "observed_value" TEXT,
  "evidence" JSONB NOT NULL DEFAULT '{}',
  "dns_records" JSONB NOT NULL DEFAULT '[]',
  "checked_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "scan_recheck_results_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "scan_recheck_results_kind_check"
    CHECK ("result_kind" IN ('SINGLE_CHECK', 'CUSTOM_DKIM_SELECTOR')),
  CONSTRAINT "scan_recheck_results_outcome_check"
    CHECK ("outcome" IN ('FIXED', 'NOT_YET', 'UNKNOWN', 'VALID', 'INVALID_KEY', 'REVOKED', 'NOT_FOUND', 'DNS_ERROR')),
  CONSTRAINT "scan_recheck_results_scan_id_fkey"
    FOREIGN KEY ("scan_id") REFERENCES "scans"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "scan_recheck_results_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION,
  CONSTRAINT "scan_recheck_results_fix_plan_step_id_fkey"
    FOREIGN KEY ("fix_plan_step_id") REFERENCES "fix_plan_steps"("id") ON DELETE SET NULL ON UPDATE NO ACTION
);

CREATE INDEX "scan_recheck_results_scan_checked_idx"
  ON "scan_recheck_results"("scan_id", "checked_at" DESC);
CREATE INDEX "scan_recheck_results_step_checked_idx"
  ON "scan_recheck_results"("fix_plan_step_id", "checked_at" DESC);
CREATE INDEX "scan_recheck_results_user_checked_idx"
  ON "scan_recheck_results"("user_id", "checked_at" DESC);

COMMIT;
