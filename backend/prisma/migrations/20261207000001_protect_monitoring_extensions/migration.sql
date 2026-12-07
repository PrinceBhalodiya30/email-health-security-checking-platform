-- Additive migration for PROTECT Continuous Domain Monitoring

-- 1. New enums
DO $$ BEGIN
  CREATE TYPE "domain_verification_status" AS ENUM (
    'PENDING',
    'VERIFIED',
    'EXPIRED',
    'FAILED',
    'TEMPORARILY_UNAVAILABLE'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "monitoring_lifecycle_status" AS ENUM (
    'INACTIVE',
    'PENDING_INITIAL_SCAN',
    'ACTIVE',
    'PAUSED',
    'SUSPENDED',
    'FAILED'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "monitoring_finding_classification" AS ENUM (
    'CONFIRMED_CHANGE',
    'SECURITY_DEGRADATION',
    'SECURITY_IMPROVEMENT',
    'TEMPORARY_LOOKUP_FAILURE',
    'ASSESSMENT_UNAVAILABLE'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "dmarc_source_classification" AS ENUM (
    'KNOWN_LEGITIMATE',
    'NEW_SOURCE',
    'AUTHENTICATION_FAILURE',
    'SUSPICIOUS_SOURCE',
    'UNCLASSIFIED'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "alert_lifecycle_status" AS ENUM (
    'OPEN',
    'ACKNOWLEDGED',
    'RESOLVED',
    'DISMISSED'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TYPE "alert_type" ADD VALUE IF NOT EXISTS 'VERIFICATION_LOST';
ALTER TYPE "alert_type" ADD VALUE IF NOT EXISTS 'DMARC_VOLUME_ANOMALY';
ALTER TYPE "alert_type" ADD VALUE IF NOT EXISTS 'NEW_SENDING_SOURCE';

-- 2. Extend domains for verification status & maintenance
ALTER TABLE "domains"
  ADD COLUMN IF NOT EXISTS "verification_status" "domain_verification_status" NOT NULL DEFAULT 'PENDING',
  ADD COLUMN IF NOT EXISTS "verification_method" "verify_method" DEFAULT 'DNS_TXT',
  ADD COLUMN IF NOT EXISTS "verification_failure_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "verification_grace_until" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "last_verification_checked_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "dmarc_rua_rotated_at" TIMESTAMPTZ(6);

UPDATE "domains"
SET "verification_status" = 'VERIFIED'
WHERE "verified_at" IS NOT NULL AND "verification_status" = 'PENDING';

-- 3. Extend domain_verifications for challenge revocation & check tracking
ALTER TABLE "domain_verifications"
  ADD COLUMN IF NOT EXISTS "revoked_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "last_checked_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "last_status" "domain_verification_status";

-- 4. Extend monitoring_domains & decouple from mandatory subscription_id
ALTER TABLE "monitoring_domains"
  ALTER COLUMN "subscription_id" DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS "status" "monitoring_lifecycle_status" NOT NULL DEFAULT 'INACTIVE',
  ADD COLUMN IF NOT EXISTS "interval_hours" INTEGER NOT NULL DEFAULT 24,
  ADD COLUMN IF NOT EXISTS "baseline_scan_id" TEXT,
  ADD COLUMN IF NOT EXISTS "consecutive_failures" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "suspended_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "suspended_reason" TEXT;

DO $$ BEGIN
  ALTER TABLE "monitoring_domains"
    ADD CONSTRAINT "monitoring_domains_baseline_scan_id_fkey"
    FOREIGN KEY ("baseline_scan_id") REFERENCES "scans"("id")
    ON DELETE SET NULL ON UPDATE NO ACTION;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

UPDATE "monitoring_domains"
SET "status" = CASE WHEN "active" = true THEN 'ACTIVE'::"monitoring_lifecycle_status" ELSE 'PAUSED'::"monitoring_lifecycle_status" END
WHERE "status" = 'INACTIVE'::"monitoring_lifecycle_status";

-- 5. Create monitoring_findings
CREATE TABLE IF NOT EXISTS "monitoring_findings" (
  "id" TEXT NOT NULL DEFAULT (gen_random_uuid())::text,
  "monitoring_domain_id" TEXT NOT NULL,
  "monitoring_history_id" TEXT,
  "scan_id" TEXT,
  "check_type" "check_type" NOT NULL,
  "classification" "monitoring_finding_classification" NOT NULL,
  "severity" "priority" NOT NULL DEFAULT 'MEDIUM',
  "title" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "previous_status" TEXT,
  "new_status" TEXT,
  "previous_value" TEXT,
  "new_value" TEXT,
  "evidence" JSONB,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "monitoring_findings_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "monitoring_findings_monitoring_domain_id_fkey"
    FOREIGN KEY ("monitoring_domain_id") REFERENCES "monitoring_domains"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "monitoring_findings_monitoring_history_id_fkey"
    FOREIGN KEY ("monitoring_history_id") REFERENCES "monitoring_history"("id") ON DELETE SET NULL ON UPDATE NO ACTION,
  CONSTRAINT "monitoring_findings_scan_id_fkey"
    FOREIGN KEY ("scan_id") REFERENCES "scans"("id") ON DELETE SET NULL ON UPDATE NO ACTION
);

CREATE INDEX IF NOT EXISTS "monitoring_findings_domain_idx"
  ON "monitoring_findings" ("monitoring_domain_id", "created_at" DESC);

-- 6. Create dmarc_sending_sources
CREATE TABLE IF NOT EXISTS "dmarc_sending_sources" (
  "id" TEXT NOT NULL DEFAULT (gen_random_uuid())::text,
  "domain_id" TEXT NOT NULL,
  "organisation_id" TEXT NOT NULL,
  "source_ip" INET NOT NULL,
  "classification" "dmarc_source_classification" NOT NULL DEFAULT 'UNCLASSIFIED',
  "sender_service_id" TEXT,
  "total_messages" INTEGER NOT NULL DEFAULT 0,
  "spf_pass_count" INTEGER NOT NULL DEFAULT 0,
  "dkim_pass_count" INTEGER NOT NULL DEFAULT 0,
  "dmarc_aligned_count" INTEGER NOT NULL DEFAULT 0,
  "failed_count" INTEGER NOT NULL DEFAULT 0,
  "first_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "last_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "evidence" JSONB,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "dmarc_sending_sources_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "dmarc_sending_sources_domain_ip_key" UNIQUE ("domain_id", "source_ip"),
  CONSTRAINT "dmarc_sending_sources_domain_id_fkey"
    FOREIGN KEY ("domain_id") REFERENCES "domains"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "dmarc_sending_sources_organisation_id_fkey"
    FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "dmarc_sending_sources_sender_service_id_fkey"
    FOREIGN KEY ("sender_service_id") REFERENCES "sender_services"("id") ON DELETE SET NULL ON UPDATE NO ACTION
);

CREATE INDEX IF NOT EXISTS "dmarc_sending_sources_classification_idx"
  ON "dmarc_sending_sources" ("domain_id", "classification");

-- 7. Create dmarc_report_ingestions
CREATE TABLE IF NOT EXISTS "dmarc_report_ingestions" (
  "id" TEXT NOT NULL DEFAULT (gen_random_uuid())::text,
  "domain_id" TEXT,
  "provider" TEXT NOT NULL,
  "recipient_address" TEXT,
  "status" TEXT NOT NULL,
  "attachment_count" INTEGER NOT NULL DEFAULT 0,
  "error" TEXT,
  "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "processed_at" TIMESTAMPTZ(6),
  CONSTRAINT "dmarc_report_ingestions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "dmarc_report_ingestions_domain_id_fkey"
    FOREIGN KEY ("domain_id") REFERENCES "domains"("id") ON DELETE SET NULL ON UPDATE NO ACTION
);

CREATE INDEX IF NOT EXISTS "dmarc_report_ingestions_domain_idx"
  ON "dmarc_report_ingestions" ("domain_id", "received_at" DESC);

-- 8. Extend alerts for lifecycle, cooldown, and evidence links
ALTER TABLE "alerts"
  ADD COLUMN IF NOT EXISTS "domain_id" TEXT,
  ADD COLUMN IF NOT EXISTS "category" TEXT NOT NULL DEFAULT 'MONITORING',
  ADD COLUMN IF NOT EXISTS "lifecycle_status" "alert_lifecycle_status" NOT NULL DEFAULT 'OPEN',
  ADD COLUMN IF NOT EXISTS "recommended_action" TEXT,
  ADD COLUMN IF NOT EXISTS "related_scan_id" TEXT,
  ADD COLUMN IF NOT EXISTS "related_dmarc_report_id" TEXT,
  ADD COLUMN IF NOT EXISTS "cooldown_until" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "acknowledged_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "acknowledged_by_user_id" TEXT,
  ADD COLUMN IF NOT EXISTS "resolved_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "resolved_by_user_id" TEXT,
  ADD COLUMN IF NOT EXISTS "dismissed_at" TIMESTAMPTZ(6);

DO $$ BEGIN
  ALTER TABLE "alerts"
    ADD CONSTRAINT "alerts_domain_id_fkey"
    FOREIGN KEY ("domain_id") REFERENCES "domains"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "alerts"
    ADD CONSTRAINT "alerts_acknowledged_by_user_id_fkey"
    FOREIGN KEY ("acknowledged_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "alerts"
    ADD CONSTRAINT "alerts_resolved_by_user_id_fkey"
    FOREIGN KEY ("resolved_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS "alerts_domain_id_idx" ON "alerts" ("domain_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "alerts_lifecycle_idx" ON "alerts" ("organisation_id", "lifecycle_status");
