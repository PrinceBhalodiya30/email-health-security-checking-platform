BEGIN;

CREATE TYPE "dmarc_report_source" AS ENUM ('MANUAL_UPLOAD', 'INBOUND_EMAIL');
CREATE TYPE "dmarc_import_status" AS ENUM ('RECEIVED', 'QUEUED', 'PROCESSING', 'PROCESSED', 'DUPLICATE', 'FAILED');
CREATE TYPE "dmarc_disposition" AS ENUM ('NONE', 'QUARANTINE', 'REJECT');
CREATE TYPE "dmarc_auth_result" AS ENUM ('PASS', 'FAIL', 'NEUTRAL', 'TEMPERROR', 'PERMERROR', 'NONE');
CREATE TYPE "dmarc_sender_classification" AS ENUM ('IDENTIFIED', 'UNKNOWN', 'UNVERIFIED');
CREATE TYPE "dmarc_sender_status" AS ENUM ('UNREVIEWED', 'APPROVED', 'BLOCKED', 'IGNORED');
CREATE TYPE "dmarc_readiness_status" AS ENUM ('INSUFFICIENT_DATA', 'ACTION_REQUIRED', 'READY_FOR_QUARANTINE', 'READY_FOR_REJECT');

CREATE TABLE "dmarc_reporting_addresses" (
  "id" TEXT NOT NULL DEFAULT (gen_random_uuid())::text,
  "domain_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "local_part" TEXT NOT NULL,
  "reporting_address" TEXT NOT NULL,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "dmarc_reporting_addresses_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "dmarc_reporting_addresses_domain_id_key" UNIQUE ("domain_id"),
  CONSTRAINT "dmarc_reporting_addresses_reporting_address_key" UNIQUE ("reporting_address"),
  CONSTRAINT "dmarc_reporting_addresses_domain_id_fkey"
    FOREIGN KEY ("domain_id") REFERENCES "domains"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "dmarc_reporting_addresses_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION
);
CREATE INDEX "dmarc_reporting_addresses_user_idx" ON "dmarc_reporting_addresses"("user_id");

CREATE TABLE "dmarc_report_imports" (
  "id" TEXT NOT NULL DEFAULT (gen_random_uuid())::text,
  "domain_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "source" "dmarc_report_source" NOT NULL,
  "original_name" TEXT NOT NULL,
  "mime_type" TEXT NOT NULL,
  "size_bytes" BIGINT NOT NULL,
  "sha256" TEXT NOT NULL,
  "storage_key" TEXT NOT NULL,
  "status" "dmarc_import_status" NOT NULL DEFAULT 'RECEIVED',
  "error_code" TEXT,
  "error_detail" TEXT,
  "duplicate_of_id" TEXT,
  "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "processed_at" TIMESTAMPTZ(6),
  "expires_at" TIMESTAMPTZ(6) NOT NULL DEFAULT (now() + interval '120 days'),
  CONSTRAINT "dmarc_report_imports_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "dmarc_report_imports_storage_key_key" UNIQUE ("storage_key"),
  CONSTRAINT "dmarc_report_imports_domain_sha_key" UNIQUE ("domain_id", "sha256"),
  CONSTRAINT "dmarc_report_imports_domain_id_fkey"
    FOREIGN KEY ("domain_id") REFERENCES "domains"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "dmarc_report_imports_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION
);
CREATE INDEX "dmarc_report_imports_domain_idx" ON "dmarc_report_imports"("domain_id", "received_at" DESC);
CREATE INDEX "dmarc_report_imports_user_idx" ON "dmarc_report_imports"("user_id", "received_at" DESC);
CREATE INDEX "dmarc_report_imports_status_idx" ON "dmarc_report_imports"("status");
CREATE INDEX "dmarc_report_imports_expires_idx" ON "dmarc_report_imports"("expires_at");

CREATE TABLE "dmarc_reports" (
  "id" TEXT NOT NULL DEFAULT (gen_random_uuid())::text,
  "import_id" TEXT NOT NULL,
  "domain_id" TEXT NOT NULL,
  "org_name" TEXT NOT NULL,
  "report_id" TEXT NOT NULL,
  "begin_date" TIMESTAMPTZ(6) NOT NULL,
  "end_date" TIMESTAMPTZ(6) NOT NULL,
  "published_policy" JSONB NOT NULL,
  "header_from_domain" CITEXT NOT NULL,
  "report_xml_sha256" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "dmarc_reports_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "dmarc_reports_import_id_key" UNIQUE ("import_id"),
  CONSTRAINT "dmarc_reports_domain_report_key" UNIQUE ("domain_id", "report_id", "begin_date", "end_date"),
  CONSTRAINT "dmarc_reports_import_id_fkey"
    FOREIGN KEY ("import_id") REFERENCES "dmarc_report_imports"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "dmarc_reports_domain_id_fkey"
    FOREIGN KEY ("domain_id") REFERENCES "domains"("id") ON DELETE CASCADE ON UPDATE NO ACTION
);
CREATE INDEX "dmarc_reports_domain_date_idx" ON "dmarc_reports"("domain_id", "begin_date" DESC);
CREATE INDEX "dmarc_reports_xml_hash_idx" ON "dmarc_reports"("report_xml_sha256");

CREATE TABLE "dmarc_report_records" (
  "id" TEXT NOT NULL DEFAULT (gen_random_uuid())::text,
  "report_id" TEXT NOT NULL,
  "domain_id" TEXT NOT NULL,
  "source_ip" INET NOT NULL,
  "message_count" INTEGER NOT NULL,
  "disposition" "dmarc_disposition" NOT NULL,
  "spf_domain" CITEXT,
  "spf_result" "dmarc_auth_result" NOT NULL,
  "spf_aligned" BOOLEAN NOT NULL,
  "dkim_domains" JSONB NOT NULL DEFAULT '[]',
  "dkim_result" "dmarc_auth_result" NOT NULL,
  "dkim_aligned" BOOLEAN NOT NULL,
  "dmarc_pass" BOOLEAN NOT NULL,
  "envelope_from" CITEXT,
  "header_from" CITEXT NOT NULL,
  "reverse_dns" TEXT,
  "provider_hint" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "dmarc_report_records_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "dmarc_report_records_report_id_fkey"
    FOREIGN KEY ("report_id") REFERENCES "dmarc_reports"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "dmarc_report_records_domain_id_fkey"
    FOREIGN KEY ("domain_id") REFERENCES "domains"("id") ON DELETE CASCADE ON UPDATE NO ACTION
);
CREATE INDEX "dmarc_report_records_domain_ip_idx" ON "dmarc_report_records"("domain_id", "source_ip");
CREATE INDEX "dmarc_report_records_report_idx" ON "dmarc_report_records"("report_id");
CREATE INDEX "dmarc_report_records_provider_idx" ON "dmarc_report_records"("provider_hint");

CREATE TABLE "dmarc_senders" (
  "id" TEXT NOT NULL DEFAULT (gen_random_uuid())::text,
  "domain_id" TEXT NOT NULL,
  "provider_key" TEXT,
  "provider_name" TEXT NOT NULL,
  "source_ips" INET[] NOT NULL DEFAULT '{}',
  "classification" "dmarc_sender_classification" NOT NULL DEFAULT 'UNKNOWN',
  "total_messages" INTEGER NOT NULL DEFAULT 0,
  "passing_messages" INTEGER NOT NULL DEFAULT 0,
  "failing_messages" INTEGER NOT NULL DEFAULT 0,
  "spf_pass_count" INTEGER NOT NULL DEFAULT 0,
  "dkim_pass_count" INTEGER NOT NULL DEFAULT 0,
  "dmarc_pass_count" INTEGER NOT NULL DEFAULT 0,
  "evidence" JSONB NOT NULL DEFAULT '{}',
  "first_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "last_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "dmarc_senders_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "dmarc_senders_domain_provider_key" UNIQUE ("domain_id", "provider_key"),
  CONSTRAINT "dmarc_senders_domain_id_fkey"
    FOREIGN KEY ("domain_id") REFERENCES "domains"("id") ON DELETE CASCADE ON UPDATE NO ACTION
);
CREATE INDEX "dmarc_senders_domain_idx" ON "dmarc_senders"("domain_id", "classification");
CREATE INDEX "dmarc_senders_provider_idx" ON "dmarc_senders"("provider_name");

CREATE TABLE "dmarc_sender_decisions" (
  "id" TEXT NOT NULL DEFAULT (gen_random_uuid())::text,
  "domain_id" TEXT NOT NULL,
  "sender_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "status" "dmarc_sender_status" NOT NULL,
  "reason" TEXT,
  "decided_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "dmarc_sender_decisions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "dmarc_sender_decisions_sender_id_key" UNIQUE ("sender_id"),
  CONSTRAINT "dmarc_sender_decisions_domain_sender_key" UNIQUE ("domain_id", "sender_id"),
  CONSTRAINT "dmarc_sender_decisions_domain_id_fkey"
    FOREIGN KEY ("domain_id") REFERENCES "domains"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "dmarc_sender_decisions_sender_id_fkey"
    FOREIGN KEY ("sender_id") REFERENCES "dmarc_senders"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "dmarc_sender_decisions_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION
);
CREATE INDEX "dmarc_sender_decisions_domain_idx" ON "dmarc_sender_decisions"("domain_id", "status");
CREATE INDEX "dmarc_sender_decisions_user_idx" ON "dmarc_sender_decisions"("user_id");

CREATE TABLE "dmarc_readiness_snapshots" (
  "id" TEXT NOT NULL DEFAULT (gen_random_uuid())::text,
  "domain_id" TEXT NOT NULL,
  "status" "dmarc_readiness_status" NOT NULL,
  "coverage_start" TIMESTAMPTZ(6),
  "coverage_end" TIMESTAMPTZ(6),
  "identified_senders" INTEGER NOT NULL DEFAULT 0,
  "passing_senders" INTEGER NOT NULL DEFAULT 0,
  "failing_senders" INTEGER NOT NULL DEFAULT 0,
  "unknown_senders" INTEGER NOT NULL DEFAULT 0,
  "details" JSONB NOT NULL DEFAULT '{}',
  "computed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "dmarc_readiness_snapshots_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "dmarc_readiness_snapshots_domain_id_fkey"
    FOREIGN KEY ("domain_id") REFERENCES "domains"("id") ON DELETE CASCADE ON UPDATE NO ACTION
);
CREATE INDEX "dmarc_readiness_domain_idx" ON "dmarc_readiness_snapshots"("domain_id", "computed_at" DESC);

COMMIT;
