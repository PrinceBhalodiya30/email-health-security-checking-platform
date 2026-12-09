-- =====================================================================
-- Email Health & Security Check for Online Sellers  -  PostgreSQL schema
-- VERSION 2  (hardening of v1; same tables and features, see CHANGES below)
--
-- Target: PostgreSQL 15+ (uses ON DELETE SET NULL (column) which needs 15).
--         Tested on PostgreSQL 16. PostgreSQL 14 reached end of life in Nov 2026.
-- Extensions: citext, btree_gist (both are standard contrib extensions and are
--             available on RDS, Cloud SQL, Azure, Supabase, Neon, Crunchy).
-- Flow covered: Scan (free) -> Fix (plan / done-for-you) -> Protect (monthly)
--
-- Conventions
--   * ids are TEXT (UUID string by default) so Prisma cuid/uuid both work
--   * money is stored in minor units (pence) + ISO currency code
--   * all timestamps are TIMESTAMPTZ (UTC)
--   * secrets (verification, test-mail, magic-link, session, invitation and
--     report-link tokens) are NEVER stored: only their SHA-256 hex hash
--   * financial rows (orders, payments, subscriptions) are never deleted by
--     cascade and are guarded by a delete-blocking trigger
--   * every cleanup is driven by retention_policies and runs from
--     purge_expired_data() (batched, advisory-locked, safe to schedule)
--
-- Install:  psql -v ON_ERROR_STOP=1 -f email_health_schema_v2.sql
-- Prisma:   treat this file as the source of truth (see notes at the bottom).
-- =====================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS btree_gist;   -- price band overlap exclusion

-- =====================================================================
-- 1. ENUM TYPES
-- =====================================================================
CREATE TYPE user_role          AS ENUM ('USER', 'PARTNER', 'SUPPORT', 'ADMIN');
CREATE TYPE org_role           AS ENUM ('OWNER', 'ADMIN', 'MEMBER', 'VIEWER');
CREATE TYPE grade              AS ENUM ('A', 'B', 'C', 'D', 'E', 'F');
CREATE TYPE priority           AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL');
CREATE TYPE check_status       AS ENUM ('PASS', 'WARN', 'FAIL', 'INFO', 'SKIPPED', 'ERROR');
CREATE TYPE check_category     AS ENUM ('DELIVERY', 'SECURITY');
CREATE TYPE check_type         AS ENUM (
  'SPF', 'DKIM', 'DMARC',                      -- fake email protection
  'MX', 'SENDING_SOURCES', 'TEST_EMAIL',       -- delivery
  'LOOKALIKE_DOMAINS', 'BLOCKLISTS',
  'MTA_STS', 'TLS_RPT',                        -- mail encryption
  'DNSSEC', 'CAA',                             -- domain and DNS safety
  'DOMAIN_EXPIRY', 'FORGOTTEN_SERVICES'
);
CREATE TYPE scan_source        AS ENUM ('WEB', 'API', 'MONITOR', 'PARTNER_REPORT');
CREATE TYPE scan_status        AS ENUM ('QUEUED', 'RUNNING', 'COMPLETE', 'PARTIAL', 'FAILED');
CREATE TYPE verify_method      AS ENUM ('DNS_TXT', 'EMAIL', 'FILE');
CREATE TYPE fix_timing         AS ENUM ('NOW', 'THIS_WEEK', 'LATER');
CREATE TYPE report_status      AS ENUM ('BUILDING', 'READY', 'FAILED', 'EXPIRED');
CREATE TYPE product_type       AS ENUM ('ONE_OFF', 'SUBSCRIPTION');
CREATE TYPE order_status       AS ENUM ('PENDING', 'PAID', 'FAILED', 'CANCELED', 'REFUNDED', 'PARTIALLY_REFUNDED');
CREATE TYPE payment_status     AS ENUM ('SUCCEEDED', 'FAILED', 'REFUNDED', 'PARTIALLY_REFUNDED');
-- mirrors Stripe subscription statuses
CREATE TYPE sub_status         AS ENUM ('INCOMPLETE', 'INCOMPLETE_EXPIRED', 'TRIALING', 'ACTIVE', 'PAST_DUE', 'UNPAID', 'PAUSED', 'CANCELED');
CREATE TYPE billing_interval   AS ENUM ('MONTH', 'YEAR');
CREATE TYPE monitor_state      AS ENUM ('UNKNOWN', 'HEALTHY', 'DEGRADED', 'FAILING', 'PENDING_CONFIRM');
CREATE TYPE alert_type         AS ENUM (
  'SCORE_DROPPED', 'SENDER_FAILING', 'DELIVERY_FAILURE', 'SPOOFING_ATTEMPT',
  'LOOKALIKE_DOMAIN', 'BLOCKLISTED', 'DOMAIN_EXPIRING', 'DNS_RECORD_CHANGED',
  'DMARC_POLICY_CHANGED', 'FORGOTTEN_SERVICE', 'RECOVERED'
);
CREATE TYPE alert_status       AS ENUM ('PENDING', 'SENT', 'FAILED', 'SUPPRESSED');
CREATE TYPE notify_status      AS ENUM ('QUEUED', 'SENT', 'DELIVERED', 'BOUNCED', 'FAILED');
CREATE TYPE test_email_status  AS ENUM ('QUEUED', 'WAITING', 'RECEIVED', 'EXPIRED', 'FAILED');
CREATE TYPE mailbox_placement  AS ENUM ('INBOX', 'SPAM', 'UNKNOWN');
CREATE TYPE lookalike_kind     AS ENUM ('TYPO', 'HOMOGLYPH', 'HYPHEN', 'TLD_SWAP', 'KEYWORD', 'OTHER');
CREATE TYPE lookalike_status   AS ENUM ('NEW', 'REVIEWED', 'DISMISSED', 'REPORTED', 'TAKEN_DOWN');
CREATE TYPE job_status         AS ENUM ('QUEUED', 'AWAITING_ACCESS', 'IN_PROGRESS', 'AWAITING_CUSTOMER', 'DONE', 'CANCELED');
CREATE TYPE artifact_type      AS ENUM ('DNS_RECORDS_TXT', 'ZONE_FILE', 'PDF_GUIDE', 'CSV_RECORDS', 'JSON_EXPORT', 'PLATFORM_GUIDE', 'OTHER');
CREATE TYPE artifact_status    AS ENUM ('PENDING', 'GENERATING', 'READY', 'FAILED', 'EXPIRED', 'DELETED');
CREATE TYPE retention_action   AS ENUM ('NONE', 'REDACT', 'ANONYMISE', 'DELETE');

-- =====================================================================
-- 2. HELPERS
-- =====================================================================

-- Lower-case, syntactically valid host name (punycode allowed, no trailing dot)
CREATE DOMAIN fqdn AS CITEXT
  CHECK (
    VALUE = lower(VALUE::text)::citext
    AND length(VALUE::text) BETWEEN 3 AND 253
    AND VALUE::text ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$'
  );

-- Keeps updated_at honest. Respects a value the application set itself (Prisma @updatedAt).
CREATE FUNCTION set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.updated_at IS NOT DISTINCT FROM OLD.updated_at THEN
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END $$;

-- Default score -> grade mapping. Change the cut-offs to suit the business.
CREATE FUNCTION grade_for_score(p_score INTEGER) RETURNS grade
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN p_score IS NULL THEN NULL
    WHEN p_score >= 90 THEN 'A'::grade
    WHEN p_score >= 80 THEN 'B'::grade
    WHEN p_score >= 70 THEN 'C'::grade
    WHEN p_score >= 60 THEN 'D'::grade
    WHEN p_score >= 50 THEN 'E'::grade
    ELSE 'F'::grade
  END
$$;

-- SHA-256 hex of a token. The application generates a random token (>= 32 bytes from a
-- CSPRNG), shows/sends it ONCE, and stores only this hash. Uses core sha256(), no pgcrypto.
CREATE FUNCTION hash_token(p_token TEXT) RETURNS TEXT
LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
$$;

-- =====================================================================
-- 3. ORGANISATIONS, USERS & AUTH
-- A "business account" (organisation) owns domains, subscriptions, scans, reports and
-- monitoring. Several employees can be members. Every user gets a personal organisation
-- automatically (trigger below), so a solo seller never has to think about it.
-- =====================================================================
CREATE TABLE organisations (
  id                  TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  name                TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  created_by_user_id  TEXT,                          -- FK added after users exists
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at          TIMESTAMPTZ
);
CREATE INDEX organisations_created_by_idx ON organisations (created_by_user_id);
CREATE INDEX organisations_deleted_at_idx ON organisations (deleted_at) WHERE deleted_at IS NOT NULL;

CREATE TABLE users (
  id                      TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  email                   CITEXT NOT NULL UNIQUE,
  name                    TEXT,
  company_name            TEXT,
  role                    user_role NOT NULL DEFAULT 'USER',
  default_organisation_id TEXT REFERENCES organisations (id) ON DELETE SET NULL,
  is_linnworks_client     BOOLEAN NOT NULL DEFAULT false,
  linnworks_account_ref   TEXT,
  stripe_customer_id      TEXT UNIQUE,
  marketing_opt_in        BOOLEAN NOT NULL DEFAULT false,
  email_verified_at       TIMESTAMPTZ,
  last_login_at           TIMESTAMPTZ,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at              TIMESTAMPTZ
);
CREATE INDEX users_role_idx             ON users (role);
CREATE INDEX users_created_at_idx       ON users (created_at);
CREATE INDEX users_deleted_at_idx       ON users (deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX users_linnworks_idx        ON users (is_linnworks_client) WHERE is_linnworks_client;
CREATE INDEX users_default_org_idx      ON users (default_organisation_id);

ALTER TABLE organisations
  ADD CONSTRAINT organisations_created_by_user_id_fkey
  FOREIGN KEY (created_by_user_id) REFERENCES users (id) ON DELETE SET NULL;

CREATE TABLE organisation_members (
  id               TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  organisation_id  TEXT NOT NULL REFERENCES organisations (id) ON DELETE CASCADE,
  user_id          TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role             org_role NOT NULL DEFAULT 'MEMBER',
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (organisation_id, user_id)
);
CREATE INDEX organisation_members_user_idx ON organisation_members (user_id);

CREATE TABLE organisation_invitations (
  id                  TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  organisation_id     TEXT NOT NULL REFERENCES organisations (id) ON DELETE CASCADE,
  email               CITEXT NOT NULL,
  role                org_role NOT NULL DEFAULT 'MEMBER' CHECK (role <> 'OWNER'),
  token_hash          TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  invited_by_user_id  TEXT REFERENCES users (id) ON DELETE SET NULL,
  expires_at          TIMESTAMPTZ NOT NULL,
  accepted_at         TIMESTAMPTZ,
  revoked_at          TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (expires_at > created_at)
);
-- one open invitation per organisation + email (revoke or accept before re-inviting)
CREATE UNIQUE INDEX organisation_invitations_open_key
  ON organisation_invitations (organisation_id, email)
  WHERE accepted_at IS NULL AND revoked_at IS NULL;
CREATE INDEX organisation_invitations_email_idx      ON organisation_invitations (email);
CREATE INDEX organisation_invitations_invited_by_idx ON organisation_invitations (invited_by_user_id);
CREATE INDEX organisation_invitations_expires_idx    ON organisation_invitations (expires_at) WHERE accepted_at IS NULL;

CREATE TABLE magic_link_tokens (
  id          TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id     TEXT REFERENCES users (id) ON DELETE CASCADE,
  email       CITEXT NOT NULL,
  token_hash  TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),   -- hash only, never the raw token
  expires_at  TIMESTAMPTZ NOT NULL,
  used_at     TIMESTAMPTZ,
  ip_hash     TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (expires_at > created_at)
);
CREATE INDEX magic_link_tokens_email_idx   ON magic_link_tokens (email);
CREATE INDEX magic_link_tokens_user_idx    ON magic_link_tokens (user_id);
CREATE INDEX magic_link_tokens_expires_idx ON magic_link_tokens (expires_at);

CREATE TABLE sessions (
  id            TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id       TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  token_hash    TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  user_agent    TEXT,
  ip_hash       TEXT,
  expires_at    TIMESTAMPTZ NOT NULL,
  last_seen_at  TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user_idx    ON sessions (user_id);
CREATE INDEX sessions_expires_idx ON sessions (expires_at);

-- Personal organisation for every new user (skip with: SET LOCAL app.skip_personal_org = 'on')
CREATE FUNCTION create_personal_organisation() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_org TEXT;
BEGIN
  IF NEW.default_organisation_id IS NOT NULL
     OR coalesce(current_setting('app.skip_personal_org', true), '') = 'on' THEN
    RETURN NULL;
  END IF;
  INSERT INTO organisations (name, created_by_user_id)
  VALUES (coalesce(nullif(btrim(NEW.company_name), ''), nullif(btrim(NEW.name), ''), NEW.email::text), NEW.id)
  RETURNING id INTO v_org;
  INSERT INTO organisation_members (organisation_id, user_id, role) VALUES (v_org, NEW.id, 'OWNER');
  UPDATE users SET default_organisation_id = v_org WHERE id = NEW.id;
  RETURN NULL;
END $$;

CREATE TRIGGER users_create_personal_org
  AFTER INSERT ON users
  FOR EACH ROW EXECUTE FUNCTION create_personal_organisation();

-- An active organisation can never be left without an OWNER
CREATE FUNCTION protect_last_owner() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.role = 'OWNER'
     AND (TG_OP = 'DELETE' OR NEW.role <> 'OWNER' OR NEW.organisation_id <> OLD.organisation_id)
     AND EXISTS (SELECT 1 FROM organisations WHERE id = OLD.organisation_id AND deleted_at IS NULL)
     AND NOT EXISTS (SELECT 1 FROM organisation_members
                      WHERE organisation_id = OLD.organisation_id AND role = 'OWNER' AND id <> OLD.id)
  THEN
    RAISE EXCEPTION 'Organisation % must keep at least one OWNER; transfer ownership first', OLD.organisation_id
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER organisation_members_protect_last_owner
  BEFORE UPDATE OF role, organisation_id OR DELETE ON organisation_members
  FOR EACH ROW EXECUTE FUNCTION protect_last_owner();

-- =====================================================================
-- 4. DOMAINS
-- =====================================================================
CREATE TABLE domains (
  id                TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  organisation_id   TEXT NOT NULL REFERENCES organisations (id) ON DELETE CASCADE,
  user_id           TEXT REFERENCES users (id) ON DELETE SET NULL,   -- who added it
  name              fqdn NOT NULL,
  verified_at       TIMESTAMPTZ,
  dns_provider      TEXT,                        -- e.g. Krystal, Cloudflare, GoDaddy
  mail_provider     TEXT,                        -- e.g. Microsoft 365, Google Workspace
  current_score     SMALLINT CHECK (current_score BETWEEN 0 AND 100),
  current_grade     grade,
  last_scan_id      TEXT,                        -- FK added after scans exists
  last_scanned_at   TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at        TIMESTAMPTZ,
  -- targets for composite foreign keys that prove ownership / name consistency
  UNIQUE (id, organisation_id),
  UNIQUE (id, name)
);
CREATE UNIQUE INDEX domains_org_name_key   ON domains (organisation_id, name) WHERE deleted_at IS NULL;
CREATE INDEX domains_user_idx              ON domains (user_id);
CREATE INDEX domains_last_scan_idx         ON domains (last_scan_id);
CREATE INDEX domains_last_scanned_idx      ON domains (last_scanned_at);
CREATE INDEX domains_deleted_at_idx        ON domains (deleted_at) WHERE deleted_at IS NOT NULL;

CREATE TABLE domain_verifications (
  id           TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  domain_id    TEXT NOT NULL REFERENCES domains (id) ON DELETE CASCADE,
  method       verify_method NOT NULL DEFAULT 'DNS_TXT',
  token_hash   TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),   -- SHA-256 of the random token
  expires_at   TIMESTAMPTZ NOT NULL,
  verified_at  TIMESTAMPTZ,                                                   -- set once = token consumed
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (expires_at > created_at)
);
CREATE INDEX domain_verifications_domain_idx  ON domain_verifications (domain_id);
CREATE INDEX domain_verifications_expires_idx ON domain_verifications (expires_at);

-- Single-use + expiring + immutable token. Enforced here so no application bug can bypass it.
CREATE FUNCTION enforce_verification_token_rules() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.token_hash <> OLD.token_hash OR NEW.expires_at <> OLD.expires_at
     OR NEW.domain_id <> OLD.domain_id OR NEW.method <> OLD.method THEN
    RAISE EXCEPTION 'Verification tokens are immutable; create a new one' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.verified_at IS NOT NULL AND NEW.verified_at IS DISTINCT FROM OLD.verified_at THEN
    RAISE EXCEPTION 'Verification token already used' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.verified_at IS NULL AND NEW.verified_at IS NOT NULL AND now() > OLD.expires_at THEN
    RAISE EXCEPTION 'Verification token expired' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER domain_verifications_token_rules
  BEFORE UPDATE ON domain_verifications
  FOR EACH ROW EXECUTE FUNCTION enforce_verification_token_rules();

-- Atomic "check the token and use it up". Returns the verified domain id, or NULL when the
-- token is wrong, already used or expired (all three look the same to the caller).
CREATE FUNCTION consume_domain_verification(p_domain_id TEXT, p_token TEXT) RETURNS TEXT
LANGUAGE plpgsql AS $$
DECLARE
  v_id TEXT;
BEGIN
  UPDATE domain_verifications
     SET verified_at = now()
   WHERE domain_id = p_domain_id
     AND token_hash = hash_token(p_token)
     AND verified_at IS NULL
     AND expires_at > now()
  RETURNING domain_id INTO v_id;
  IF v_id IS NOT NULL THEN
    UPDATE domains SET verified_at = coalesce(verified_at, now()) WHERE id = v_id;
  END IF;
  RETURN v_id;
END $$;

-- =====================================================================
-- 5. SCAN  (free check)
-- Anonymous scans (no organisation) must expire. Owned scans can only point at a domain
-- of the SAME organisation and with the SAME name (composite foreign keys).
-- =====================================================================
CREATE TABLE scans (
  id                 TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  organisation_id    TEXT REFERENCES organisations (id) ON DELETE CASCADE,     -- NULL = anonymous free check
  user_id            TEXT REFERENCES users (id) ON DELETE SET NULL,            -- who ran it
  domain_id          TEXT,
  parent_scan_id     TEXT,
  normalized_domain  fqdn NOT NULL,
  source             scan_source NOT NULL DEFAULT 'WEB',
  status             scan_status NOT NULL DEFAULT 'QUEUED',
  score_total        SMALLINT CHECK (score_total    BETWEEN 0 AND 100),
  score_delivery     SMALLINT CHECK (score_delivery BETWEEN 0 AND 100),
  score_security     SMALLINT CHECK (score_security BETWEEN 0 AND 100),
  grade              grade,
  rules_version      TEXT,
  failure_reason     TEXT,
  requester_ip_hash  TEXT,
  started_at         TIMESTAMPTZ,
  completed_at       TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at         TIMESTAMPTZ,
  CONSTRAINT scans_anonymous_must_expire CHECK (organisation_id IS NOT NULL OR (user_id IS NULL AND expires_at IS NOT NULL)),
  CONSTRAINT scans_domain_needs_org      CHECK (domain_id IS NULL OR organisation_id IS NOT NULL),
  CONSTRAINT scans_complete_has_scores   CHECK (status <> 'COMPLETE' OR score_total IS NOT NULL),
  -- targets for composite foreign keys from child tables
  UNIQUE (id, organisation_id),
  UNIQUE (id, domain_id),
  UNIQUE (id, normalized_domain),
  FOREIGN KEY (domain_id, organisation_id)   REFERENCES domains (id, organisation_id) ON DELETE CASCADE,
  FOREIGN KEY (domain_id, normalized_domain) REFERENCES domains (id, name)            ON DELETE CASCADE
);
-- a re-scan must be of the same domain name as its parent
ALTER TABLE scans
  ADD CONSTRAINT scans_parent_same_domain_fkey
  FOREIGN KEY (parent_scan_id, normalized_domain) REFERENCES scans (id, normalized_domain) ON DELETE SET NULL (parent_scan_id);

CREATE INDEX scans_org_idx         ON scans (organisation_id);
CREATE INDEX scans_user_idx        ON scans (user_id);
CREATE INDEX scans_domain_idx      ON scans (domain_id, created_at DESC);
CREATE INDEX scans_parent_idx      ON scans (parent_scan_id);
CREATE INDEX scans_normalized_idx  ON scans (normalized_domain, created_at DESC);
CREATE INDEX scans_status_idx      ON scans (status) WHERE status IN ('QUEUED', 'RUNNING');
CREATE INDEX scans_created_idx     ON scans (created_at);
CREATE INDEX scans_expires_idx     ON scans (expires_at) WHERE expires_at IS NOT NULL;
CREATE INDEX scans_grade_idx       ON scans (grade);

ALTER TABLE domains
  ADD CONSTRAINT domains_last_scan_id_fkey
  FOREIGN KEY (last_scan_id) REFERENCES scans (id) ON DELETE SET NULL;

-- One row of overall output per scan (summary + detected providers)
CREATE TABLE scan_results (
  id                  TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  scan_id             TEXT NOT NULL UNIQUE REFERENCES scans (id) ON DELETE CASCADE,
  summary             JSONB NOT NULL DEFAULT '{}'::jsonb,
  detected_providers  JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Rules that turn raw DNS results into plain-English findings
CREATE TABLE security_rules (
  id                TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  code              TEXT NOT NULL,
  rules_version     TEXT NOT NULL,
  check_type        check_type NOT NULL,
  category          check_category NOT NULL,
  severity          priority NOT NULL,
  title             TEXT NOT NULL,
  plain_english     TEXT NOT NULL,
  fix_template      JSONB,
  score_penalty     SMALLINT NOT NULL DEFAULT 0 CHECK (score_penalty >= 0),
  active            BOOLEAN NOT NULL DEFAULT true,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (code, rules_version)
);
CREATE INDEX security_rules_check_idx   ON security_rules (check_type);
CREATE INDEX security_rules_version_idx ON security_rules (rules_version);

-- Pass / warning / fail per security or delivery check
CREATE TABLE scan_checks (
  id          TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  scan_id     TEXT NOT NULL REFERENCES scans (id) ON DELETE CASCADE,
  check_type  check_type NOT NULL,
  category    check_category NOT NULL,
  status      check_status NOT NULL,
  score       SMALLINT CHECK (score >= 0),
  max_score   SMALLINT CHECK (max_score >= 0),
  summary     TEXT,
  details     JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (scan_id, check_type),
  UNIQUE (id, scan_id),                                   -- composite FK target
  CHECK (score IS NULL OR max_score IS NULL OR score <= max_score)
);
CREATE INDEX scan_checks_status_idx ON scan_checks (status);

-- A finding's scan_check must belong to the same scan as the finding
CREATE TABLE findings (
  id             TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  scan_id        TEXT NOT NULL REFERENCES scans (id) ON DELETE CASCADE,
  scan_check_id  TEXT,
  rule_id        TEXT REFERENCES security_rules (id) ON DELETE SET NULL,
  severity       priority NOT NULL,
  title          TEXT NOT NULL,
  detail         TEXT,
  evidence       JSONB,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, scan_id),                                   -- composite FK target
  FOREIGN KEY (scan_check_id, scan_id) REFERENCES scan_checks (id, scan_id) ON DELETE CASCADE
);
CREATE INDEX findings_scan_idx       ON findings (scan_id);
CREATE INDEX findings_scan_check_idx ON findings (scan_check_id, scan_id);
CREATE INDEX findings_rule_idx       ON findings (rule_id);

CREATE TABLE dns_records (
  id                TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  scan_id           TEXT NOT NULL REFERENCES scans (id) ON DELETE CASCADE,
  domain_id         TEXT,
  query_name        TEXT NOT NULL,
  record_type       TEXT NOT NULL,
  rcode             TEXT,
  answers           JSONB NOT NULL DEFAULT '[]'::jsonb,
  ttl               INTEGER,
  dnssec_validated  BOOLEAN,
  queried_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- a record's domain must be the domain of its scan
  FOREIGN KEY (scan_id, domain_id) REFERENCES scans (id, domain_id) ON DELETE CASCADE
);
CREATE INDEX dns_records_scan_idx    ON dns_records (scan_id);
CREATE INDEX dns_records_domain_idx  ON dns_records (domain_id);
CREATE INDEX dns_records_name_idx    ON dns_records (query_name, record_type);
CREATE INDEX dns_records_queried_idx ON dns_records (queried_at);

-- "What a scammer could send today" example shown in the report
CREATE TABLE spoof_examples (
  id            TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  scan_id       TEXT NOT NULL UNIQUE REFERENCES scans (id) ON DELETE CASCADE,
  from_address  TEXT NOT NULL,
  subject       TEXT NOT NULL,
  body_preview  TEXT NOT NULL,
  would_pass    BOOLEAN NOT NULL,
  reason        TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- =====================================================================
-- 6. SENDING SYSTEMS (Linnworks, Shopify, WooCommerce, Klaviyo ...)
-- =====================================================================
CREATE TABLE sender_services (
  id                TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  service_key       TEXT NOT NULL UNIQUE,
  display_name      TEXT NOT NULL,
  spf_includes      TEXT[] NOT NULL DEFAULT '{}',
  dkim_selectors    TEXT[] NOT NULL DEFAULT '{}',
  ip_ranges         CIDR[] NOT NULL DEFAULT '{}',
  help_url          TEXT,
  fix_guidance      JSONB,
  active            BOOLEAN NOT NULL DEFAULT true,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Test email the seller sends to a unique, random, single-use address.
-- Only the HASH of the address token is stored; the address is shown to the seller once.
-- Two clocks: token_expires_at = how long the address accepts mail (short),
--             expires_at       = when the row and its personal data are deleted (retention).
CREATE TABLE test_emails (
  id                TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  organisation_id   TEXT REFERENCES organisations (id) ON DELETE CASCADE,     -- NULL = anonymous free check
  user_id           TEXT REFERENCES users (id) ON DELETE SET NULL,
  scan_id           TEXT,
  domain_id         TEXT,
  from_address      CITEXT,
  subject           TEXT,
  token_hash        TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  status            test_email_status NOT NULL DEFAULT 'WAITING',
  placement         mailbox_placement NOT NULL DEFAULT 'UNKNOWN',
  sent_at           TIMESTAMPTZ,
  received_at       TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  token_expires_at  TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '24 hours'),
  expires_at        TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '30 days'),
  CHECK (token_expires_at > created_at AND token_expires_at <= expires_at),
  UNIQUE (id, scan_id),                                                       -- composite FK target
  FOREIGN KEY (domain_id, organisation_id) REFERENCES domains (id, organisation_id) ON DELETE SET NULL (domain_id),
  FOREIGN KEY (scan_id,   organisation_id) REFERENCES scans   (id, organisation_id) ON DELETE SET NULL (scan_id)
);
CREATE INDEX test_emails_org_idx     ON test_emails (organisation_id);
CREATE INDEX test_emails_user_idx    ON test_emails (user_id);
CREATE INDEX test_emails_scan_idx    ON test_emails (scan_id);
CREATE INDEX test_emails_domain_idx  ON test_emails (domain_id);
CREATE INDEX test_emails_status_idx  ON test_emails (status);
CREATE INDEX test_emails_expires_idx ON test_emails (expires_at);

-- Anonymous test emails may only touch anonymous scans; owned ones are checked by the FKs above.
CREATE FUNCTION enforce_test_email_rules() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.scan_id IS DISTINCT FROM OLD.scan_id
     OR NEW.domain_id IS DISTINCT FROM OLD.domain_id
     OR NEW.organisation_id IS DISTINCT FROM OLD.organisation_id THEN
    IF NEW.organisation_id IS NULL THEN
      IF NEW.domain_id IS NOT NULL THEN
        RAISE EXCEPTION 'Anonymous test email cannot reference a domain' USING ERRCODE = 'check_violation';
      END IF;
      IF NEW.scan_id IS NOT NULL AND EXISTS (SELECT 1 FROM scans WHERE id = NEW.scan_id AND organisation_id IS NOT NULL) THEN
        RAISE EXCEPTION 'Anonymous test email cannot reference an owned scan' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.token_hash <> OLD.token_hash OR NEW.token_expires_at <> OLD.token_expires_at THEN
      RAISE EXCEPTION 'Test email tokens are immutable' USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.received_at IS NOT NULL AND NEW.received_at IS DISTINCT FROM OLD.received_at THEN
      RAISE EXCEPTION 'Test email address already used' USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.received_at IS NULL AND NEW.received_at IS NOT NULL AND now() > OLD.token_expires_at THEN
      RAISE EXCEPTION 'Test email address expired' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER test_emails_rules
  BEFORE INSERT OR UPDATE ON test_emails
  FOR EACH ROW EXECUTE FUNCTION enforce_test_email_rules();

-- Atomic single-use lookup for the inbound-mail handler: pass the random local part of the
-- recipient address; returns the test_email id, or NULL if unknown / used / expired.
CREATE FUNCTION consume_test_email_token(p_token TEXT) RETURNS TEXT
LANGUAGE plpgsql AS $$
DECLARE
  v_id TEXT;
BEGIN
  UPDATE test_emails
     SET received_at = now(), status = 'RECEIVED'
   WHERE token_hash = hash_token(p_token)
     AND received_at IS NULL
     AND token_expires_at > now()
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

-- Headers only (never the body: test mails may be real order emails)
CREATE TABLE email_headers (
  id                TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  test_email_id     TEXT NOT NULL UNIQUE REFERENCES test_emails (id) ON DELETE CASCADE,
  raw               TEXT,                            -- blanked by purge_expired_data()
  parsed            JSONB NOT NULL DEFAULT '{}'::jsonb,
  spf_auth          TEXT,
  dkim_auth         TEXT,
  dmarc_auth        TEXT,
  spf_domain        fqdn,
  dkim_domain       fqdn,
  dkim_selector     TEXT,
  return_path       CITEXT,
  from_domain       fqdn,
  dmarc_alignment   JSONB,
  received_chain    JSONB,
  sending_ip        INET,
  raw_purged_at     TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX email_headers_unpurged_idx ON email_headers (created_at) WHERE raw_purged_at IS NULL;

-- One row per system that sends email for the domain, with pass / fail.
-- A linked test email must belong to the same scan.
CREATE TABLE sending_sources (
  id                   TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  scan_id              TEXT NOT NULL REFERENCES scans (id) ON DELETE CASCADE,
  sender_service_id    TEXT REFERENCES sender_services (id) ON DELETE SET NULL,
  test_email_id        TEXT,
  display_name         TEXT NOT NULL,
  detection_method     TEXT NOT NULL,
  spf_status           check_status,
  dkim_status          check_status,
  dmarc_aligned_status check_status,
  overall_status       check_status NOT NULL,
  source_ips           INET[] NOT NULL DEFAULT '{}',
  evidence             JSONB,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (test_email_id, scan_id) REFERENCES test_emails (id, scan_id) ON DELETE SET NULL (test_email_id)
);
CREATE INDEX sending_sources_scan_idx    ON sending_sources (scan_id);
CREATE INDEX sending_sources_service_idx ON sending_sources (sender_service_id);
CREATE INDEX sending_sources_test_idx    ON sending_sources (test_email_id, scan_id);

-- =====================================================================
-- 7. FIX PLAN & FIX PACK FILES
-- =====================================================================
CREATE TABLE recommendations (
  id           TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  scan_id      TEXT NOT NULL REFERENCES scans (id) ON DELETE CASCADE,
  rule_id      TEXT REFERENCES security_rules (id) ON DELETE SET NULL,
  finding_id   TEXT,
  priority     priority NOT NULL,
  title        TEXT NOT NULL,
  explanation  TEXT NOT NULL,
  sort_order   INTEGER NOT NULL DEFAULT 0,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, scan_id),
  -- a recommendation may only reference a finding of its own scan
  FOREIGN KEY (finding_id, scan_id) REFERENCES findings (id, scan_id) ON DELETE SET NULL (finding_id)
);
CREATE INDEX recommendations_scan_idx     ON recommendations (scan_id, sort_order);
CREATE INDEX recommendations_rule_idx     ON recommendations (rule_id);
CREATE INDEX recommendations_finding_idx  ON recommendations (finding_id, scan_id);
CREATE INDEX recommendations_priority_idx ON recommendations (priority);

CREATE TABLE fix_plans (
  id          TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  scan_id     TEXT NOT NULL UNIQUE REFERENCES scans (id) ON DELETE CASCADE,
  user_id     TEXT REFERENCES users (id) ON DELETE SET NULL,
  dns_host    TEXT,
  platforms   TEXT[] NOT NULL DEFAULT '{}',
  headline    TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, scan_id)
);
CREATE INDEX fix_plans_user_idx ON fix_plans (user_id);

CREATE TABLE fix_plan_steps (
  id                TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  fix_plan_id       TEXT NOT NULL REFERENCES fix_plans (id) ON DELETE CASCADE,
  recommendation_id TEXT REFERENCES recommendations (id) ON DELETE SET NULL,
  rule_id           TEXT REFERENCES security_rules (id) ON DELETE SET NULL,
  step_order        INTEGER NOT NULL,
  title             TEXT NOT NULL,
  location          TEXT,
  timing            fix_timing,
  record_text       TEXT,
  unlocked          BOOLEAN NOT NULL DEFAULT false,
  UNIQUE (fix_plan_id, step_order)
);
CREATE INDEX fix_plan_steps_recommendation_idx ON fix_plan_steps (recommendation_id);
CREATE INDEX fix_plan_steps_rule_idx           ON fix_plan_steps (rule_id);

-- A step's recommendation must come from the same scan as the plan
CREATE FUNCTION enforce_fix_step_scan() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.recommendation_id IS NOT NULL AND NOT EXISTS (
       SELECT 1
         FROM fix_plans p
         JOIN recommendations r ON r.scan_id = p.scan_id
        WHERE p.id = NEW.fix_plan_id AND r.id = NEW.recommendation_id) THEN
    RAISE EXCEPTION 'Recommendation % belongs to a different scan than fix plan %', NEW.recommendation_id, NEW.fix_plan_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER fix_plan_steps_scan_rule
  BEFORE INSERT OR UPDATE OF fix_plan_id, recommendation_id ON fix_plan_steps
  FOR EACH ROW EXECUTE FUNCTION enforce_fix_step_scan();

-- Generated fix-pack files. PostgreSQL stores only the REFERENCE; the bytes live in object storage.
CREATE TABLE fix_pack_artifacts (
  id               TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  fix_plan_id      TEXT NOT NULL REFERENCES fix_plans (id) ON DELETE CASCADE,
  artifact_type    artifact_type NOT NULL,
  file_name        TEXT NOT NULL CHECK (length(file_name) BETWEEN 1 AND 255 AND file_name !~ '[/\\]'),
  mime_type        TEXT,
  storage_key      TEXT NOT NULL UNIQUE
                     CHECK (length(storage_key) BETWEEN 1 AND 1024 AND storage_key !~ '^/' AND storage_key !~ '\.\.'),
  size_bytes       BIGINT CHECK (size_bytes >= 0),
  checksum_sha256  TEXT CHECK (checksum_sha256 ~ '^[0-9a-f]{64}$'),
  status           artifact_status NOT NULL DEFAULT 'PENDING',
  error            TEXT,
  generated_at     TIMESTAMPTZ,
  expires_at       TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fix_pack_ready_complete CHECK (status <> 'READY' OR (generated_at IS NOT NULL AND size_bytes IS NOT NULL))
);
CREATE UNIQUE INDEX fix_pack_artifacts_live_name_key
  ON fix_pack_artifacts (fix_plan_id, file_name)
  WHERE status IN ('PENDING', 'GENERATING', 'READY');
CREATE INDEX fix_pack_artifacts_plan_idx   ON fix_pack_artifacts (fix_plan_id, artifact_type);
CREATE INDEX fix_pack_artifacts_expiry_idx ON fix_pack_artifacts (expires_at) WHERE status = 'READY';

-- =====================================================================
-- 8. LOOKALIKE DOMAIN WATCH
-- =====================================================================
CREATE TABLE lookalike_domains (
  id                TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  domain_id         TEXT NOT NULL REFERENCES domains (id) ON DELETE CASCADE,
  candidate_domain  fqdn NOT NULL,
  kind              lookalike_kind NOT NULL DEFAULT 'OTHER',
  similarity        NUMERIC(4,3) CHECK (similarity BETWEEN 0 AND 1),
  registered_at     TIMESTAMPTZ,
  registrar         TEXT,
  has_mx            BOOLEAN,
  has_web           BOOLEAN,
  status            lookalike_status NOT NULL DEFAULT 'NEW',
  first_seen_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (domain_id, candidate_domain)
);
CREATE INDEX lookalike_domains_status_idx     ON lookalike_domains (domain_id, status);
CREATE INDEX lookalike_domains_first_seen_idx ON lookalike_domains (first_seen_at);

-- =====================================================================
-- 9. PARTNERS (e.g. Linnworks) & SHAREABLE REPORTS
-- =====================================================================
CREATE TABLE partners (
  id                TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id           TEXT REFERENCES users (id) ON DELETE SET NULL,
  code              TEXT NOT NULL UNIQUE,
  business_name     TEXT NOT NULL,
  attribution_rate  NUMERIC(5,4) NOT NULL CHECK (attribution_rate BETWEEN 0 AND 1),
  active            BOOLEAN NOT NULL DEFAULT true,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX partners_user_idx ON partners (user_id);

CREATE TABLE reports (
  id                 TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  organisation_id    TEXT REFERENCES organisations (id) ON DELETE CASCADE,   -- NULL for partner-generated reports
  user_id            TEXT REFERENCES users (id) ON DELETE SET NULL,
  partner_id         TEXT REFERENCES partners (id) ON DELETE SET NULL,
  prepared_by        TEXT NOT NULL,
  powered_by         TEXT NOT NULL,
  partner_code       TEXT,
  access_token_hash  TEXT NOT NULL UNIQUE CHECK (access_token_hash ~ '^[0-9a-f]{64}$'),   -- link token is stored hashed
  counts             JSONB NOT NULL DEFAULT '{}'::jsonb,
  domain_count       INTEGER NOT NULL CHECK (domain_count >= 0),
  status             report_status NOT NULL DEFAULT 'BUILDING',
  pdf_status         TEXT,
  signature_kid      TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at         TIMESTAMPTZ NOT NULL
);
CREATE INDEX reports_org_idx     ON reports (organisation_id);
CREATE INDEX reports_user_idx    ON reports (user_id);
CREATE INDEX reports_partner_idx ON reports (partner_id);
CREATE INDEX reports_expires_idx ON reports (expires_at);

CREATE TABLE report_domains (
  id          TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  report_id   TEXT NOT NULL REFERENCES reports (id) ON DELETE CASCADE,
  domain      fqdn NOT NULL,
  scan_id     TEXT REFERENCES scans (id) ON DELETE SET NULL,
  score       SMALLINT CHECK (score BETWEEN 0 AND 100),
  grade       grade,
  top_fixes   JSONB,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  UNIQUE (report_id, domain)
);
CREATE INDEX report_domains_scan_idx ON report_domains (scan_id);

-- =====================================================================
-- 10. PLANS, PRODUCTS, SUBSCRIPTIONS, ORDERS, PAYMENTS
--
--   plans         = WHAT you get (entitlements / limits)
--   products      = WHAT you can buy (and its price). ONE_OFF or SUBSCRIPTION.
--                   A SUBSCRIPTION product belongs to exactly one plan.
--   price_bands   = per-domain volume pricing of a SUBSCRIPTION product
--   subscriptions = recurring purchases (Protect). Always a SUBSCRIPTION product.
--   orders        = one-time purchases (Done for you). Always a ONE_OFF product.
--   payments      = money events for an order OR a subscription (exactly one)
-- =====================================================================
CREATE TABLE plans (
  id                  TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  code                TEXT NOT NULL UNIQUE,                -- FREE / DONE_FOR_YOU / PROTECT
  name                TEXT NOT NULL,
  features            JSONB NOT NULL DEFAULT '{}'::jsonb,
  monitoring_enabled  BOOLEAN NOT NULL DEFAULT false,      -- may add monitored domains
  max_domains         INTEGER CHECK (max_domains >= 1),    -- NULL = no plan-level cap
  active              BOOLEAN NOT NULL DEFAULT true,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE products (
  id               TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  code             TEXT NOT NULL UNIQUE,
  name             TEXT NOT NULL,
  description      TEXT,
  type             product_type NOT NULL,
  plan_id          TEXT REFERENCES plans (id) ON DELETE RESTRICT,
  price_minor      INTEGER CHECK (price_minor >= 0),
  currency         CHAR(3) NOT NULL DEFAULT 'GBP' CHECK (currency = upper(currency)),
  stripe_price_id  TEXT UNIQUE,
  active           BOOLEAN NOT NULL DEFAULT true,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- prices are still to be decided: a product can only be sold once it has a price
  CONSTRAINT products_active_needs_price CHECK (NOT active OR price_minor IS NOT NULL),
  -- recurring products belong to a plan, one-off products never do (no ambiguity)
  CONSTRAINT products_plan_matches_type  CHECK ((type = 'SUBSCRIPTION') = (plan_id IS NOT NULL)),
  UNIQUE (id, type),
  UNIQUE (id, type, plan_id)
);
CREATE INDEX products_plan_idx ON products (plan_id);

-- Per-domain volume pricing for subscription products; bands may not overlap
CREATE TABLE price_bands (
  id                  TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  product_id          TEXT NOT NULL,
  product_type        product_type NOT NULL DEFAULT 'SUBSCRIPTION' CHECK (product_type = 'SUBSCRIPTION'),
  min_domains         INTEGER NOT NULL CHECK (min_domains >= 1),
  max_domains         INTEGER NOT NULL,
  unit_monthly_minor  INTEGER NOT NULL CHECK (unit_monthly_minor >= 0),
  unit_yearly_minor   INTEGER NOT NULL CHECK (unit_yearly_minor  >= 0),
  CHECK (max_domains >= min_domains),
  UNIQUE (product_id, min_domains),
  EXCLUDE USING gist (product_id WITH =, int4range(min_domains, max_domains, '[]') WITH &&),
  FOREIGN KEY (product_id, product_type) REFERENCES products (id, type) ON DELETE CASCADE
);

-- Recurring purchases. One live subscription per organisation per plan; the number of
-- domains is the quantity (domain_count), not a reason for a second subscription.
CREATE TABLE subscriptions (
  id                      TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  organisation_id         TEXT NOT NULL REFERENCES organisations (id) ON DELETE RESTRICT,
  user_id                 TEXT NOT NULL REFERENCES users (id) ON DELETE RESTRICT,     -- purchaser
  product_id              TEXT NOT NULL,
  product_type            product_type NOT NULL DEFAULT 'SUBSCRIPTION' CHECK (product_type = 'SUBSCRIPTION'),
  plan_id                 TEXT NOT NULL,
  status                  sub_status NOT NULL DEFAULT 'INCOMPLETE',
  billing_interval        billing_interval NOT NULL DEFAULT 'MONTH',
  domain_count            INTEGER NOT NULL DEFAULT 1 CHECK (domain_count >= 1),
  unit_amount_minor       INTEGER NOT NULL DEFAULT 0 CHECK (unit_amount_minor >= 0),
  currency                CHAR(3) NOT NULL DEFAULT 'GBP' CHECK (currency = upper(currency)),
  stripe_subscription_id  TEXT UNIQUE,
  current_period_start    TIMESTAMPTZ,
  current_period_end      TIMESTAMPTZ,
  cancel_at_period_end    BOOLEAN NOT NULL DEFAULT false,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  canceled_at             TIMESTAMPTZ,
  UNIQUE (id, organisation_id),                                   -- composite FK target
  -- the plan must be the product's plan (and the product must be a subscription product)
  FOREIGN KEY (product_id, product_type, plan_id) REFERENCES products (id, type, plan_id) ON DELETE RESTRICT,
  CONSTRAINT subscriptions_billing_ref CHECK (
    status IN ('INCOMPLETE', 'INCOMPLETE_EXPIRED') OR stripe_subscription_id IS NOT NULL),
  CONSTRAINT subscriptions_period_order CHECK (
    current_period_start IS NULL OR current_period_end IS NULL OR current_period_end > current_period_start),
  CONSTRAINT subscriptions_canceled_date CHECK (status <> 'CANCELED' OR canceled_at IS NOT NULL)
);
-- business rule: one live subscription per organisation per plan
CREATE UNIQUE INDEX subscriptions_one_live_per_plan_key
  ON subscriptions (organisation_id, plan_id)
  WHERE status IN ('TRIALING', 'ACTIVE', 'PAST_DUE', 'UNPAID', 'PAUSED');
CREATE INDEX subscriptions_user_idx    ON subscriptions (user_id);
CREATE INDEX subscriptions_product_idx ON subscriptions (product_id, product_type, plan_id);
CREATE INDEX subscriptions_status_idx  ON subscriptions (status);

-- One-time purchases (Done for you etc.)
CREATE TABLE orders (
  id                        TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  organisation_id           TEXT REFERENCES organisations (id) ON DELETE RESTRICT,
  user_id                   TEXT REFERENCES users (id) ON DELETE RESTRICT,      -- NULL = guest checkout
  customer_email            CITEXT NOT NULL,
  product_id                TEXT NOT NULL,
  product_type              product_type NOT NULL DEFAULT 'ONE_OFF' CHECK (product_type = 'ONE_OFF'),
  domain_id                 TEXT,
  domain_name               fqdn,                                              -- snapshot: survives domain deletion
  quantity                  INTEGER NOT NULL DEFAULT 1 CHECK (quantity >= 1),
  amount_minor              INTEGER NOT NULL CHECK (amount_minor >= 0),
  currency                  CHAR(3) NOT NULL DEFAULT 'GBP' CHECK (currency = upper(currency)),
  status                    order_status NOT NULL DEFAULT 'PENDING',
  stripe_session_id         TEXT UNIQUE,
  stripe_payment_intent_id  TEXT UNIQUE,
  idempotency_key           TEXT UNIQUE,
  metadata                  JSONB,
  paid_at                   TIMESTAMPTZ,
  created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT orders_paid_has_date       CHECK (status <> 'PAID' OR paid_at IS NOT NULL),
  CONSTRAINT orders_user_needs_org      CHECK (user_id IS NULL OR organisation_id IS NOT NULL),
  CONSTRAINT orders_domain_needs_org    CHECK (domain_id IS NULL OR organisation_id IS NOT NULL),
  UNIQUE (id, organisation_id),
  FOREIGN KEY (product_id, product_type) REFERENCES products (id, type) ON DELETE RESTRICT,
  FOREIGN KEY (domain_id, organisation_id) REFERENCES domains (id, organisation_id) ON DELETE SET NULL (domain_id)
);
CREATE INDEX orders_org_idx            ON orders (organisation_id);
CREATE INDEX orders_user_idx           ON orders (user_id);
CREATE INDEX orders_customer_email_idx ON orders (customer_email);
CREATE INDEX orders_product_idx        ON orders (product_id, product_type);
CREATE INDEX orders_domain_idx         ON orders (domain_id);
CREATE INDEX orders_status_idx         ON orders (status);
CREATE INDEX orders_created_idx        ON orders (created_at);

-- Money events: a one-off order payment OR a subscription (renewal) payment
CREATE TABLE payments (
  id               TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  order_id         TEXT REFERENCES orders (id) ON DELETE RESTRICT,
  subscription_id  TEXT REFERENCES subscriptions (id) ON DELETE RESTRICT,
  stripe_event_id  TEXT NOT NULL UNIQUE,             -- makes webhook handling idempotent
  amount_minor     INTEGER NOT NULL CHECK (amount_minor >= 0),
  currency         CHAR(3) NOT NULL DEFAULT 'GBP' CHECK (currency = upper(currency)),
  status           payment_status NOT NULL,
  method           TEXT,
  receipt_url      TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT payments_one_parent CHECK (num_nonnulls(order_id, subscription_id) = 1)
);
CREATE INDEX payments_order_idx        ON payments (order_id);
CREATE INDEX payments_subscription_idx ON payments (subscription_id);

CREATE TABLE partner_attributions (
  id                TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  partner_id        TEXT NOT NULL REFERENCES partners (id) ON DELETE RESTRICT,
  order_id          TEXT NOT NULL UNIQUE REFERENCES orders (id) ON DELETE RESTRICT,
  commission_minor  INTEGER NOT NULL CHECK (commission_minor >= 0),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX partner_attributions_partner_idx ON partner_attributions (partner_id);

-- Financial history is never deleted by accident: DELETE is blocked unless a DBA
-- deliberately opts in for the current transaction (SET LOCAL app.allow_financial_delete = 'on')
-- after a documented retention decision. (Foreign keys above are RESTRICT as a second layer.)
CREATE FUNCTION prevent_financial_delete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF coalesce(current_setting('app.allow_financial_delete', true), '') <> 'on' THEN
    RAISE EXCEPTION 'Deleting rows from % is not allowed (financial retention). Use status changes instead.', TG_TABLE_NAME
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN OLD;
END $$;

CREATE TRIGGER orders_no_delete                BEFORE DELETE ON orders               FOR EACH ROW EXECUTE FUNCTION prevent_financial_delete();
CREATE TRIGGER payments_no_delete              BEFORE DELETE ON payments             FOR EACH ROW EXECUTE FUNCTION prevent_financial_delete();
CREATE TRIGGER subscriptions_no_delete         BEFORE DELETE ON subscriptions        FOR EACH ROW EXECUTE FUNCTION prevent_financial_delete();
CREATE TRIGGER partner_attributions_no_delete  BEFORE DELETE ON partner_attributions FOR EACH ROW EXECUTE FUNCTION prevent_financial_delete();

-- Subscription consistency: plan limits and domain count
CREATE FUNCTION validate_subscription() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_max  INTEGER;
  v_used INTEGER;
BEGIN
  SELECT max_domains INTO v_max FROM plans WHERE id = NEW.plan_id;
  IF v_max IS NOT NULL AND NEW.domain_count > v_max THEN
    RAISE EXCEPTION 'domain_count % exceeds the plan limit of %', NEW.domain_count, v_max
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.domain_count < OLD.domain_count THEN
    -- the row is locked by this UPDATE, so concurrent monitor inserts wait for us
    SELECT count(*) INTO v_used FROM monitoring_domains WHERE subscription_id = NEW.id AND active;
    IF v_used > NEW.domain_count THEN
      RAISE EXCEPTION 'Cannot reduce to % domain(s): % are still monitored; deactivate some first', NEW.domain_count, v_used
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER subscriptions_validate
  BEFORE INSERT OR UPDATE OF domain_count, plan_id ON subscriptions
  FOR EACH ROW EXECUTE FUNCTION validate_subscription();

-- When a subscription stops being usable, its monitors stop immediately
CREATE FUNCTION deactivate_monitoring_on_status() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE monitoring_domains SET active = false WHERE subscription_id = NEW.id AND active;
  RETURN NULL;
END $$;

CREATE TRIGGER subscriptions_deactivate_monitoring
  AFTER UPDATE OF status ON subscriptions
  FOR EACH ROW
  WHEN (NEW.status IN ('CANCELED', 'UNPAID', 'INCOMPLETE_EXPIRED', 'PAUSED') AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION deactivate_monitoring_on_status();

-- Raw Stripe webhook log (dedupe + replay). Payloads are redacted by retention policy.
CREATE TABLE stripe_webhook_events (
  id                   TEXT PRIMARY KEY,                    -- Stripe event id (evt_...)
  type                 TEXT NOT NULL,
  payload              JSONB NOT NULL,
  received_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at         TIMESTAMPTZ,
  payload_redacted_at  TIMESTAMPTZ,
  error                TEXT
);
CREATE INDEX stripe_webhook_events_unprocessed_idx
  ON stripe_webhook_events (received_at) WHERE processed_at IS NULL;
CREATE INDEX stripe_webhook_events_unredacted_idx
  ON stripe_webhook_events (received_at) WHERE payload_redacted_at IS NULL;

-- "Done for you": tracks the actual fixing work after the one-off order is paid
CREATE TABLE service_jobs (
  id                    TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  organisation_id       TEXT NOT NULL REFERENCES organisations (id) ON DELETE RESTRICT,
  order_id              TEXT NOT NULL UNIQUE,
  user_id               TEXT REFERENCES users (id) ON DELETE SET NULL,
  domain_id             TEXT,
  fix_plan_id           TEXT REFERENCES fix_plans (id) ON DELETE SET NULL,
  assigned_to_user_id   TEXT REFERENCES users (id) ON DELETE SET NULL,
  status                job_status NOT NULL DEFAULT 'QUEUED',
  dns_host              TEXT,
  access_notes          TEXT,                        -- never store passwords here; redacted after completion
  customer_notes        TEXT,
  internal_notes        TEXT,
  before_scan_id        TEXT,
  after_scan_id         TEXT,
  started_at            TIMESTAMPTZ,
  completed_at          TIMESTAMPTZ,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- the job, its order, domain and scans must all belong to the same organisation
  FOREIGN KEY (order_id, organisation_id)       REFERENCES orders  (id, organisation_id) ON DELETE RESTRICT,
  FOREIGN KEY (domain_id, organisation_id)      REFERENCES domains (id, organisation_id) ON DELETE SET NULL (domain_id),
  FOREIGN KEY (before_scan_id, organisation_id) REFERENCES scans   (id, organisation_id) ON DELETE SET NULL (before_scan_id),
  FOREIGN KEY (after_scan_id, organisation_id)  REFERENCES scans   (id, organisation_id) ON DELETE SET NULL (after_scan_id)
);
CREATE INDEX service_jobs_org_idx      ON service_jobs (organisation_id);
CREATE INDEX service_jobs_status_idx   ON service_jobs (status);
CREATE INDEX service_jobs_user_idx     ON service_jobs (user_id);
CREATE INDEX service_jobs_domain_idx   ON service_jobs (domain_id);
CREATE INDEX service_jobs_plan_idx     ON service_jobs (fix_plan_id);
CREATE INDEX service_jobs_assigned_idx ON service_jobs (assigned_to_user_id);
CREATE INDEX service_jobs_before_idx   ON service_jobs (before_scan_id);
CREATE INDEX service_jobs_after_idx    ON service_jobs (after_scan_id);

-- =====================================================================
-- 11. PROTECT (monthly monitoring)
-- =====================================================================
CREATE TABLE monitoring_domains (
  id                     TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  organisation_id        TEXT NOT NULL,
  subscription_id        TEXT NOT NULL,
  domain_id              TEXT NOT NULL,
  name                   fqdn NOT NULL,
  active                 BOOLEAN NOT NULL DEFAULT true,
  current_score          SMALLINT CHECK (current_score BETWEEN 0 AND 100),
  current_grade          grade,
  previous_grade         grade,
  last_state             monitor_state NOT NULL DEFAULT 'UNKNOWN',
  last_good_state        JSONB,
  pending_confirm_grade  grade,
  next_scan_at           TIMESTAMPTZ,
  last_scanned_at        TIMESTAMPTZ,
  last_alerted_at        TIMESTAMPTZ,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (subscription_id, name),
  UNIQUE (id, organisation_id),
  -- subscription, domain and monitor all belong to the same organisation; name matches the domain
  FOREIGN KEY (subscription_id, organisation_id) REFERENCES subscriptions (id, organisation_id) ON DELETE CASCADE,
  FOREIGN KEY (domain_id, organisation_id)       REFERENCES domains       (id, organisation_id) ON DELETE CASCADE,
  FOREIGN KEY (domain_id, name)                  REFERENCES domains       (id, name)            ON DELETE CASCADE
);
-- a domain is monitored by at most one active subscription
CREATE UNIQUE INDEX monitoring_domains_one_active_key ON monitoring_domains (domain_id) WHERE active;
CREATE INDEX monitoring_domains_org_idx ON monitoring_domains (organisation_id);
CREATE INDEX monitoring_domains_due_idx ON monitoring_domains (next_scan_at) WHERE active;

-- Concurrency-safe limit + eligibility check.
-- The subscription row is locked FOR UPDATE, so two simultaneous requests for the same
-- subscription are serialised: the second one waits, then sees the first one's row.
CREATE FUNCTION enforce_monitoring_domain_limit() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  s       subscriptions%ROWTYPE;
  d       domains%ROWTYPE;
  v_used  INTEGER;
BEGIN
  IF NOT NEW.active THEN
    RETURN NEW;
  END IF;
  -- unchanged active row (e.g. other columns updated): nothing to re-validate
  IF TG_OP = 'UPDATE' AND OLD.active AND OLD.subscription_id = NEW.subscription_id AND OLD.domain_id = NEW.domain_id THEN
    RETURN NEW;
  END IF;

  SELECT * INTO s FROM subscriptions WHERE id = NEW.subscription_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Subscription % not found', NEW.subscription_id USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF s.status NOT IN ('ACTIVE', 'TRIALING') THEN
    RAISE EXCEPTION 'Subscription % is % and cannot monitor new domains', s.id, s.status USING ERRCODE = 'check_violation';
  END IF;
  IF s.current_period_end IS NOT NULL AND s.current_period_end <= now() THEN
    RAISE EXCEPTION 'Subscription % has expired (period ended %)', s.id, s.current_period_end USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM plans WHERE id = s.plan_id AND active AND monitoring_enabled) THEN
    RAISE EXCEPTION 'The plan of subscription % does not include monitoring', s.id USING ERRCODE = 'check_violation';
  END IF;

  SELECT * INTO d FROM domains WHERE id = NEW.domain_id;
  IF d.deleted_at IS NOT NULL OR d.verified_at IS NULL THEN
    RAISE EXCEPTION 'Domain % must be verified (and not deleted) before it can be monitored', NEW.domain_id
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT count(*) INTO v_used
    FROM monitoring_domains
   WHERE subscription_id = NEW.subscription_id AND active AND id IS DISTINCT FROM NEW.id;
  IF v_used + 1 > s.domain_count THEN
    RAISE EXCEPTION 'Subscription % allows % monitored domain(s); limit reached', s.id, s.domain_count
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER monitoring_domains_limit
  BEFORE INSERT OR UPDATE OF active, subscription_id, domain_id ON monitoring_domains
  FOR EACH ROW EXECUTE FUNCTION enforce_monitoring_domain_limit();

CREATE TABLE monitoring_history (
  id                    TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  monitoring_domain_id  TEXT NOT NULL REFERENCES monitoring_domains (id) ON DELETE CASCADE,
  scan_id               TEXT REFERENCES scans (id) ON DELETE SET NULL,
  score                 SMALLINT CHECK (score BETWEEN 0 AND 100),
  grade                 grade NOT NULL,
  state                 monitor_state NOT NULL,
  changes               JSONB,
  confirmed_at          TIMESTAMPTZ,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX monitoring_history_domain_idx ON monitoring_history (monitoring_domain_id, created_at DESC);
CREATE INDEX monitoring_history_scan_idx   ON monitoring_history (scan_id);

-- The scan recorded in history must be a scan of the monitored domain
CREATE FUNCTION enforce_monitoring_history_scan() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.scan_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM scans s JOIN monitoring_domains m ON m.domain_id = s.domain_id
        WHERE s.id = NEW.scan_id AND m.id = NEW.monitoring_domain_id) THEN
    RAISE EXCEPTION 'Scan % is not a scan of the monitored domain', NEW.scan_id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER monitoring_history_scan_rule
  BEFORE INSERT OR UPDATE OF scan_id, monitoring_domain_id ON monitoring_history
  FOR EACH ROW EXECUTE FUNCTION enforce_monitoring_history_scan();

CREATE TABLE alerts (
  id                    TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  organisation_id       TEXT NOT NULL REFERENCES organisations (id) ON DELETE CASCADE,
  user_id               TEXT REFERENCES users (id) ON DELETE SET NULL,    -- NULL = every member who opted in
  monitoring_domain_id  TEXT,
  type                  alert_type NOT NULL,
  severity              priority NOT NULL,
  title                 TEXT NOT NULL,
  body                  TEXT NOT NULL,
  payload               JSONB,
  status                alert_status NOT NULL DEFAULT 'PENDING',
  dedupe_key            TEXT NOT NULL UNIQUE,
  sent_at               TIMESTAMPTZ,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (monitoring_domain_id, organisation_id)
    REFERENCES monitoring_domains (id, organisation_id) ON DELETE SET NULL (monitoring_domain_id)
);
CREATE INDEX alerts_org_idx     ON alerts (organisation_id, created_at DESC);
CREATE INDEX alerts_user_idx    ON alerts (user_id, created_at DESC);
CREATE INDEX alerts_pending_idx ON alerts (created_at) WHERE status = 'PENDING';
CREATE INDEX alerts_domain_idx  ON alerts (monitoring_domain_id);

CREATE TABLE notification_logs (
  id                   TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id              TEXT REFERENCES users (id) ON DELETE SET NULL,
  alert_id             TEXT REFERENCES alerts (id) ON DELETE SET NULL,
  email                CITEXT NOT NULL,
  template             TEXT NOT NULL,
  subject              TEXT NOT NULL,
  provider_message_id  TEXT,
  status               notify_status NOT NULL DEFAULT 'QUEUED',
  error                TEXT,
  sent_at              TIMESTAMPTZ,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX notification_logs_user_idx    ON notification_logs (user_id);
CREATE INDEX notification_logs_alert_idx   ON notification_logs (alert_id);
CREATE INDEX notification_logs_email_idx   ON notification_logs (email);
CREATE INDEX notification_logs_created_idx ON notification_logs (created_at);

-- Per member, per organisation. A row is created automatically for every new member.
CREATE TABLE notification_preferences (
  id               TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  organisation_id  TEXT NOT NULL,
  user_id          TEXT NOT NULL,
  email_enabled    BOOLEAN NOT NULL DEFAULT true,     -- master switch
  critical_alerts  BOOLEAN NOT NULL DEFAULT true,     -- severity CRITICAL
  warning_alerts   BOOLEAN NOT NULL DEFAULT true,     -- severity HIGH and MEDIUM
  daily_summary    BOOLEAN NOT NULL DEFAULT false,
  weekly_summary   BOOLEAN NOT NULL DEFAULT true,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (organisation_id, user_id),
  FOREIGN KEY (organisation_id, user_id)
    REFERENCES organisation_members (organisation_id, user_id) ON DELETE CASCADE
);
CREATE INDEX notification_preferences_user_idx ON notification_preferences (user_id);

CREATE FUNCTION create_default_notification_preferences() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO notification_preferences (organisation_id, user_id)
  VALUES (NEW.organisation_id, NEW.user_id)
  ON CONFLICT (organisation_id, user_id) DO NOTHING;
  RETURN NULL;
END $$;

CREATE TRIGGER organisation_members_default_prefs
  AFTER INSERT ON organisation_members
  FOR EACH ROW EXECUTE FUNCTION create_default_notification_preferences();

-- Should this member get an email for an alert of this severity? (LOW is digest-only.)
CREATE FUNCTION should_notify(p_user_id TEXT, p_organisation_id TEXT, p_severity priority) RETURNS BOOLEAN
LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    (SELECT email_enabled AND CASE p_severity
              WHEN 'CRITICAL' THEN critical_alerts
              WHEN 'HIGH'     THEN warning_alerts
              WHEN 'MEDIUM'   THEN warning_alerts
              ELSE false END
       FROM notification_preferences
      WHERE user_id = p_user_id AND organisation_id = p_organisation_id),
    false)
$$;

-- =====================================================================
-- 13. CACHES, AUDIT, STATISTICS
-- =====================================================================
CREATE TABLE rdap_cache (
  id          TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  key         TEXT NOT NULL UNIQUE,
  response    JSONB NOT NULL,
  fetched_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at  TIMESTAMPTZ NOT NULL
);
CREATE INDEX rdap_cache_expires_idx ON rdap_cache (expires_at);

CREATE TABLE blocklist_cache (
  id          TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  key         TEXT NOT NULL UNIQUE,
  response    JSONB NOT NULL,
  fetched_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at  TIMESTAMPTZ NOT NULL
);
CREATE INDEX blocklist_cache_expires_idx ON blocklist_cache (expires_at);

-- Aggregate stats, e.g. "how common are the problems across 30 client domains"
CREATE TABLE observatory_snapshots (
  id           TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  captured_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  period       TEXT NOT NULL,
  sample_size  INTEGER NOT NULL CHECK (sample_size >= 0),
  payload      JSONB NOT NULL
);
CREATE INDEX observatory_snapshots_captured_idx ON observatory_snapshots (captured_at);

-- =====================================================================
-- 14. AUDIT LOG  (append-only, secrets are scrubbed on the way in)
-- =====================================================================

-- Recursively replaces secret-looking keys ("password", "token", "api_key", "authorization",
-- "cookie", ...) and secret-looking values (Stripe keys, webhook secrets, bearer tokens, JWTs).
CREATE FUNCTION redact_secrets(p JSONB) RETURNS JSONB
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  k   TEXT;
  v   JSONB;
  res JSONB;
  t   TEXT;
BEGIN
  IF p IS NULL THEN
    RETURN NULL;
  END IF;
  CASE jsonb_typeof(p)
    WHEN 'object' THEN
      res := '{}'::jsonb;
      FOR k, v IN SELECT key, value FROM jsonb_each(p) LOOP
        IF k ~* '(password|passwd|secret|token|api[_-]?key|authorization|cookie|credential|private[_-]?key|bearer)'
           OR k ~* '(^|[_.-])otp($|[_.-])' THEN
          res := res || jsonb_build_object(k, '[REDACTED]');
        ELSE
          res := res || jsonb_build_object(k, redact_secrets(v));
        END IF;
      END LOOP;
      RETURN res;
    WHEN 'array' THEN
      SELECT coalesce(jsonb_agg(redact_secrets(e.value) ORDER BY e.ord), '[]'::jsonb)
        INTO res
        FROM jsonb_array_elements(p) WITH ORDINALITY AS e(value, ord);
      RETURN res;
    WHEN 'string' THEN
      t := p #>> '{}';
      IF t ~ '(sk|rk|pk)_(live|test)_[A-Za-z0-9]{8,}'
         OR t ~ 'whsec_[A-Za-z0-9]{8,}'
         OR t ~* 'bearer[[:space:]]+[A-Za-z0-9._~+/=-]{8,}'
         OR t ~ 'eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.' THEN
        RETURN to_jsonb('[REDACTED]'::text);
      END IF;
      RETURN p;
    ELSE
      RETURN p;
  END CASE;
END $$;

-- Audit rows keep a real foreign key to the actor, and users are never hard-deleted while
-- audit history exists (RESTRICT): users are anonymised instead, which keeps the trail.
CREATE TABLE audit_logs (
  id               TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  actor_user_id    TEXT REFERENCES users (id) ON DELETE RESTRICT,
  organisation_id  TEXT REFERENCES organisations (id) ON DELETE RESTRICT,
  actor_ip_hash    TEXT,
  action           TEXT NOT NULL,
  entity_type      TEXT NOT NULL,
  entity_id        TEXT,
  before           JSONB,
  after            JSONB,
  request_id       TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_actor_idx   ON audit_logs (actor_user_id);
CREATE INDEX audit_logs_org_idx     ON audit_logs (organisation_id);
CREATE INDEX audit_logs_action_idx  ON audit_logs (action);
CREATE INDEX audit_logs_entity_idx  ON audit_logs (entity_type, entity_id);
CREATE INDEX audit_logs_created_idx ON audit_logs (created_at);

CREATE FUNCTION audit_logs_sanitise() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.before := redact_secrets(NEW.before);
  NEW.after  := redact_secrets(NEW.after);
  RETURN NEW;
END $$;

CREATE TRIGGER audit_logs_redact
  BEFORE INSERT ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION audit_logs_sanitise();

-- Append-only. Only purge_expired_data() may delete, and only when the AUDIT_LOGS
-- retention policy has been explicitly enabled with action DELETE.
CREATE FUNCTION audit_logs_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND coalesce(current_setting('app.allow_audit_purge', true), '') = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'audit_logs is append-only (% blocked)', TG_OP USING ERRCODE = 'restrict_violation';
END $$;

CREATE TRIGGER audit_logs_no_update BEFORE UPDATE ON audit_logs FOR EACH ROW EXECUTE FUNCTION audit_logs_append_only();
CREATE TRIGGER audit_logs_no_delete BEFORE DELETE ON audit_logs FOR EACH ROW EXECUTE FUNCTION audit_logs_append_only();

-- =====================================================================
-- 15. RETENTION POLICIES
-- Nothing personal or sensitive is kept forever by accident, and nothing financial or audit
-- is ever removed without an explicit, recorded decision.
-- =====================================================================
CREATE TABLE retention_policies (
  data_class   TEXT PRIMARY KEY CHECK (data_class IN (
                 'TEST_EMAIL_RAW_HEADERS', 'STRIPE_WEBHOOK_PAYLOAD',
                 'NOTIFICATION_LOGS', 'SERVICE_JOB_ACCESS_NOTES', 'AUDIT_LOGS', 'FINANCIAL_RECORDS')),
  action       retention_action NOT NULL DEFAULT 'NONE',
  retain_days  INTEGER CHECK (retain_days > 0),
  enabled      BOOLEAN NOT NULL DEFAULT false,
  legal_basis  TEXT,
  notes        TEXT,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- financial records can never be given an automatic delete/redact action
  CONSTRAINT retention_financial_never_auto CHECK (data_class <> 'FINANCIAL_RECORDS' OR (action = 'NONE' AND NOT enabled)),
  CONSTRAINT retention_enabled_needs_days   CHECK (NOT enabled OR action = 'NONE' OR retain_days IS NOT NULL)
);

-- days to keep, or NULL when the class has no active automatic action
CREATE FUNCTION retention_days(p_class TEXT) RETURNS INTEGER
LANGUAGE sql STABLE AS $$
  SELECT retain_days FROM retention_policies
   WHERE data_class = p_class AND enabled AND action <> 'NONE'
$$;

-- Policy changes are themselves audited
CREATE FUNCTION audit_retention_policy_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO audit_logs (action, entity_type, entity_id, before, after)
  VALUES ('retention_policy.changed', 'retention_policy', NEW.data_class,
          CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) END, to_jsonb(NEW));
  RETURN NULL;
END $$;

CREATE TRIGGER retention_policies_audit
  AFTER INSERT OR UPDATE ON retention_policies
  FOR EACH ROW EXECUTE FUNCTION audit_retention_policy_change();

-- =====================================================================
-- 16. updated_at TRIGGERS  (attached to every table that has the column)
-- =====================================================================
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT c.table_name
      FROM information_schema.columns c
      JOIN information_schema.tables t
        ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
     WHERE c.table_schema = current_schema() AND c.column_name = 'updated_at'
     ORDER BY c.table_name
  LOOP
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION set_updated_at()',
      r.table_name || '_set_updated_at', r.table_name);
  END LOOP;
END $$;

-- =====================================================================
-- 17. PRIVACY & HOUSEKEEPING FUNCTIONS
-- =====================================================================

-- Run daily (pg_cron / app scheduler). Safe to schedule:
--   * advisory lock: a second run while one is active just exits
--   * batched: each step touches at most p_batch_size rows; call again while a step
--     returns a full batch
--   * lock_timeout: never queues behind long transactions
--   * every step except the first four is driven by retention_policies
--   * it NEVER touches orders, payments, subscriptions or (unless the AUDIT_LOGS
--     policy is explicitly enabled with action DELETE) audit_logs.
-- Files referenced by fix_pack_artifacts are not deleted here: rows are marked EXPIRED,
-- the app deletes the objects from storage and then marks them DELETED.
CREATE FUNCTION purge_expired_data(p_batch_size INTEGER DEFAULT 5000)
RETURNS TABLE (item TEXT, rows_affected BIGINT)
LANGUAGE plpgsql AS $$
DECLARE
  n BIGINT;
  d INTEGER;
BEGIN
  IF p_batch_size IS NULL OR p_batch_size < 1 THEN
    RAISE EXCEPTION 'p_batch_size must be >= 1';
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtext('email_health.purge_expired_data')) THEN
    RAISE NOTICE 'purge_expired_data is already running; skipping';
    RETURN;
  END IF;
  PERFORM set_config('lock_timeout', '5s', true);

  -- ---- operational data with its own expiry timestamp -------------------------------
  WITH x AS (SELECT id FROM scans WHERE expires_at < now() ORDER BY expires_at LIMIT p_batch_size FOR UPDATE SKIP LOCKED)
  DELETE FROM scans s USING x WHERE s.id = x.id;
  GET DIAGNOSTICS n = ROW_COUNT;  item := 'expired scans';                rows_affected := n; RETURN NEXT;

  WITH x AS (SELECT id FROM test_emails WHERE expires_at < now() ORDER BY expires_at LIMIT p_batch_size FOR UPDATE SKIP LOCKED)
  DELETE FROM test_emails t USING x WHERE t.id = x.id;
  GET DIAGNOSTICS n = ROW_COUNT;  item := 'expired test emails';          rows_affected := n; RETURN NEXT;

  WITH x AS (SELECT id FROM magic_link_tokens WHERE expires_at < now() - interval '1 day' LIMIT p_batch_size FOR UPDATE SKIP LOCKED)
  DELETE FROM magic_link_tokens m USING x WHERE m.id = x.id;
  GET DIAGNOSTICS n = ROW_COUNT;  item := 'magic link tokens';            rows_affected := n; RETURN NEXT;

  WITH x AS (SELECT id FROM sessions WHERE expires_at < now() LIMIT p_batch_size FOR UPDATE SKIP LOCKED)
  DELETE FROM sessions s USING x WHERE s.id = x.id;
  GET DIAGNOSTICS n = ROW_COUNT;  item := 'sessions';                     rows_affected := n; RETURN NEXT;

  WITH x AS (SELECT id FROM domain_verifications
              WHERE (verified_at IS NULL AND expires_at < now() - interval '7 days')
                 OR (verified_at IS NOT NULL AND verified_at < now() - interval '30 days')
              LIMIT p_batch_size FOR UPDATE SKIP LOCKED)
  DELETE FROM domain_verifications v USING x WHERE v.id = x.id;
  GET DIAGNOSTICS n = ROW_COUNT;  item := 'domain verification tokens';   rows_affected := n; RETURN NEXT;

  WITH x AS (SELECT id FROM organisation_invitations
              WHERE accepted_at IS NULL AND expires_at < now() - interval '30 days'
              LIMIT p_batch_size FOR UPDATE SKIP LOCKED)
  DELETE FROM organisation_invitations i USING x WHERE i.id = x.id;
  GET DIAGNOSTICS n = ROW_COUNT;  item := 'expired invitations';          rows_affected := n; RETURN NEXT;

  WITH x AS (SELECT id FROM rdap_cache WHERE expires_at < now() LIMIT p_batch_size FOR UPDATE SKIP LOCKED)
  DELETE FROM rdap_cache c USING x WHERE c.id = x.id;
  GET DIAGNOSTICS n = ROW_COUNT;  item := 'rdap cache';                   rows_affected := n; RETURN NEXT;

  WITH x AS (SELECT id FROM blocklist_cache WHERE expires_at < now() LIMIT p_batch_size FOR UPDATE SKIP LOCKED)
  DELETE FROM blocklist_cache c USING x WHERE c.id = x.id;
  GET DIAGNOSTICS n = ROW_COUNT;  item := 'blocklist cache';              rows_affected := n; RETURN NEXT;

  UPDATE reports SET status = 'EXPIRED'
   WHERE id IN (SELECT id FROM reports WHERE status = 'READY' AND expires_at < now() LIMIT p_batch_size FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS n = ROW_COUNT;  item := 'reports expired';              rows_affected := n; RETURN NEXT;

  UPDATE fix_pack_artifacts SET status = 'EXPIRED'
   WHERE id IN (SELECT id FROM fix_pack_artifacts WHERE status = 'READY' AND expires_at < now() LIMIT p_batch_size FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS n = ROW_COUNT;  item := 'fix pack files marked expired'; rows_affected := n; RETURN NEXT;

  -- ---- policy-driven redaction of personal / sensitive content ----------------------
  n := 0;  d := retention_days('TEST_EMAIL_RAW_HEADERS');
  IF d IS NOT NULL THEN
    UPDATE email_headers
       SET raw = NULL, parsed = '{}'::jsonb, received_chain = NULL, return_path = NULL, raw_purged_at = now()
     WHERE id IN (SELECT id FROM email_headers
                   WHERE raw_purged_at IS NULL AND created_at < now() - make_interval(days => d)
                   ORDER BY created_at LIMIT p_batch_size FOR UPDATE SKIP LOCKED);
    GET DIAGNOSTICS n = ROW_COUNT;
    UPDATE test_emails SET subject = NULL, from_address = NULL
     WHERE id IN (SELECT id FROM test_emails
                   WHERE (subject IS NOT NULL OR from_address IS NOT NULL) AND created_at < now() - make_interval(days => d)
                   LIMIT p_batch_size FOR UPDATE SKIP LOCKED);
  END IF;
  item := 'raw email headers redacted'; rows_affected := n; RETURN NEXT;

  n := 0;  d := retention_days('STRIPE_WEBHOOK_PAYLOAD');
  IF d IS NOT NULL THEN
    UPDATE stripe_webhook_events
       SET payload = '{"redacted":true}'::jsonb, payload_redacted_at = now()
     WHERE id IN (SELECT id FROM stripe_webhook_events
                   WHERE payload_redacted_at IS NULL AND processed_at IS NOT NULL
                     AND received_at < now() - make_interval(days => d)
                   ORDER BY received_at LIMIT p_batch_size FOR UPDATE SKIP LOCKED);
    GET DIAGNOSTICS n = ROW_COUNT;
  END IF;
  item := 'webhook payloads redacted'; rows_affected := n; RETURN NEXT;

  n := 0;  d := retention_days('NOTIFICATION_LOGS');
  IF d IS NOT NULL THEN
    UPDATE notification_logs
       SET email = ('redacted+' || id || '@invalid.local')::citext, subject = '[redacted]'
     WHERE id IN (SELECT id FROM notification_logs
                   WHERE created_at < now() - make_interval(days => d) AND email NOT LIKE 'redacted+%@invalid.local'
                   ORDER BY created_at LIMIT p_batch_size FOR UPDATE SKIP LOCKED);
    GET DIAGNOSTICS n = ROW_COUNT;
  END IF;
  item := 'notification logs anonymised'; rows_affected := n; RETURN NEXT;

  n := 0;  d := retention_days('SERVICE_JOB_ACCESS_NOTES');
  IF d IS NOT NULL THEN
    UPDATE service_jobs SET access_notes = NULL
     WHERE id IN (SELECT id FROM service_jobs
                   WHERE access_notes IS NOT NULL AND completed_at < now() - make_interval(days => d)
                   LIMIT p_batch_size FOR UPDATE SKIP LOCKED);
    GET DIAGNOSTICS n = ROW_COUNT;
  END IF;
  item := 'service job access notes cleared'; rows_affected := n; RETURN NEXT;

  -- ---- audit log: ONLY with an explicit, enabled DELETE policy -----------------------
  n := 0;
  IF EXISTS (SELECT 1 FROM retention_policies
              WHERE data_class = 'AUDIT_LOGS' AND enabled AND action = 'DELETE' AND retain_days IS NOT NULL) THEN
    SELECT retain_days INTO d FROM retention_policies WHERE data_class = 'AUDIT_LOGS';
    PERFORM set_config('app.allow_audit_purge', 'on', true);
    WITH x AS (SELECT id FROM audit_logs WHERE created_at < now() - make_interval(days => d)
                ORDER BY created_at LIMIT p_batch_size FOR UPDATE SKIP LOCKED)
    DELETE FROM audit_logs a USING x WHERE a.id = x.id;
    GET DIAGNOSTICS n = ROW_COUNT;
    PERFORM set_config('app.allow_audit_purge', 'off', true);
  END IF;
  item := 'audit logs (policy)'; rows_affected := n; RETURN NEXT;
END $$;

-- GDPR erasure of a person. Keeps orders, payments, subscriptions and audit history intact
-- (they reference the user row, which stays as an anonymised shell). Order/customer emails
-- are retained under the FINANCIAL_RECORDS legal-obligation policy.
CREATE FUNCTION anonymise_user(p_user_id TEXT) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_email  CITEXT;
  m        RECORD;
  v_anon   CITEXT;
BEGIN
  SELECT email INTO v_email FROM users WHERE id = p_user_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'User % not found or already anonymised', p_user_id;
  END IF;
  v_anon := ('deleted-' || p_user_id || '@invalid.local')::citext;

  -- 1. organisations: never orphan other members or a live subscription
  FOR m IN
    SELECT om.organisation_id, om.role
      FROM organisation_members om
      JOIN organisations g ON g.id = om.organisation_id AND g.deleted_at IS NULL
     WHERE om.user_id = p_user_id
  LOOP
    IF m.role = 'OWNER' AND NOT EXISTS (
         SELECT 1 FROM organisation_members
          WHERE organisation_id = m.organisation_id AND role = 'OWNER' AND user_id <> p_user_id) THEN
      IF EXISTS (SELECT 1 FROM organisation_members WHERE organisation_id = m.organisation_id AND user_id <> p_user_id) THEN
        RAISE EXCEPTION 'User % is the only OWNER of organisation % which has other members; transfer ownership first',
          p_user_id, m.organisation_id;
      END IF;
      IF EXISTS (SELECT 1 FROM subscriptions
                  WHERE organisation_id = m.organisation_id
                    AND status IN ('TRIALING', 'ACTIVE', 'PAST_DUE', 'UNPAID', 'PAUSED', 'INCOMPLETE')) THEN
        RAISE EXCEPTION 'Organisation % still has a live subscription; cancel it first', m.organisation_id;
      END IF;
      -- sole member: dissolve the organisation's operational data (financial rows stay)
      UPDATE organisations SET deleted_at = now(), name = 'Deleted organisation' WHERE id = m.organisation_id;
      DELETE FROM scans                    WHERE organisation_id = m.organisation_id;
      DELETE FROM domains                  WHERE organisation_id = m.organisation_id;   -- cascades monitoring, lookalikes, DMARC
      DELETE FROM reports                  WHERE organisation_id = m.organisation_id;
      DELETE FROM alerts                   WHERE organisation_id = m.organisation_id;
      DELETE FROM test_emails              WHERE organisation_id = m.organisation_id;
      DELETE FROM organisation_invitations WHERE organisation_id = m.organisation_id;
    END IF;
    DELETE FROM organisation_members WHERE organisation_id = m.organisation_id AND user_id = p_user_id;
  END LOOP;

  -- 2. credentials and personal operational data
  DELETE FROM sessions            WHERE user_id = p_user_id;
  DELETE FROM magic_link_tokens   WHERE user_id = p_user_id OR email = v_email;
  DELETE FROM organisation_invitations WHERE email = v_email;
  DELETE FROM test_emails         WHERE user_id = p_user_id;     -- raw headers cascade

  -- 3. detach the person from shared business data (the business keeps its records)
  UPDATE domains       SET user_id = NULL             WHERE user_id = p_user_id;
  UPDATE scans         SET user_id = NULL             WHERE user_id = p_user_id;
  UPDATE fix_plans     SET user_id = NULL             WHERE user_id = p_user_id;
  UPDATE reports       SET user_id = NULL             WHERE user_id = p_user_id;
  UPDATE alerts        SET user_id = NULL             WHERE user_id = p_user_id;
  UPDATE partners      SET user_id = NULL             WHERE user_id = p_user_id;
  UPDATE service_jobs  SET user_id = NULL             WHERE user_id = p_user_id;
  UPDATE service_jobs  SET assigned_to_user_id = NULL WHERE assigned_to_user_id = p_user_id;
  UPDATE service_jobs  SET customer_notes = NULL, access_notes = NULL WHERE user_id IS NULL AND false;  -- placeholder removed below
  UPDATE organisation_invitations SET invited_by_user_id = NULL WHERE invited_by_user_id = p_user_id;
  UPDATE organisations SET created_by_user_id = NULL  WHERE created_by_user_id = p_user_id;
  UPDATE notification_logs SET email = v_anon, subject = '[redacted]', user_id = NULL WHERE user_id = p_user_id;

  -- 4. orders / payments / subscriptions are deliberately NOT touched.

  -- 5. the user shell stays (referenced by financial and audit rows)
  UPDATE users
     SET email                   = v_anon,
         name                    = NULL,
         company_name            = NULL,
         linnworks_account_ref   = NULL,
         marketing_opt_in        = false,
         default_organisation_id = NULL,
         deleted_at              = now()
   WHERE id = p_user_id;

  INSERT INTO audit_logs (action, entity_type, entity_id) VALUES ('user.anonymised', 'user', p_user_id);
END $$;

-- =====================================================================
-- 18. SEED DATA  (idempotent: safe to run on a fresh database or re-run)
-- =====================================================================
INSERT INTO plans (code, name, features, monitoring_enabled) VALUES
  ('FREE',         'Free check',   '{"scan":true,"test_email":true,"score":true,"fix_plan":true}', false),
  ('DONE_FOR_YOU', 'Done for you', '{"we_make_the_fixes":true}', false),
  ('PROTECT',      'Protect',      '{"daily_checks":true,"lookalike_watch":true,"alerts":true}', true)
ON CONFLICT (code) DO NOTHING;

-- Prices are still to be decided, so these are inactive until a price is set:
--   UPDATE products SET price_minor = <pence>, active = true WHERE code = '...';
INSERT INTO products (code, name, description, type, plan_id, price_minor, active)
SELECT 'DONE_FOR_YOU', 'Done for you', 'One-off fee: we make the DNS and platform fixes for you',
       'ONE_OFF', NULL, NULL, false
ON CONFLICT (code) DO NOTHING;

INSERT INTO products (code, name, description, type, plan_id, price_minor, active)
SELECT 'PROTECT_PER_DOMAIN', 'Protect', 'Monthly monitoring fee per domain',
       'SUBSCRIPTION', p.id, NULL, false
  FROM plans p WHERE p.code = 'PROTECT'
ON CONFLICT (code) DO NOTHING;

-- Only providers whose SPF include is well known are pre-filled. Add the rest as you learn them.
INSERT INTO sender_services (service_key, display_name, spf_includes) VALUES
  ('microsoft365', 'Microsoft 365',    '{spf.protection.outlook.com}'),
  ('google',       'Google Workspace', '{_spf.google.com}'),
  ('amazon_ses',   'Amazon SES',       '{amazonses.com}'),
  ('sendgrid',     'SendGrid',         '{sendgrid.net}'),
  ('mailgun',      'Mailgun',          '{mailgun.org}'),
  ('linnworks',    'Linnworks',        '{}'),
  ('shopify',      'Shopify',          '{}'),
  ('woocommerce',  'WooCommerce',      '{}'),
  ('klaviyo',      'Klaviyo',          '{}'),
  ('mailchimp',    'Mailchimp',        '{}')
ON CONFLICT (service_key) DO NOTHING;

-- Proposed retention. Items marked "needs approval" are OFF until you decide.
INSERT INTO retention_policies (data_class, action, retain_days, enabled, legal_basis, notes) VALUES
  ('TEST_EMAIL_RAW_HEADERS',   'REDACT',    14,   true,  'Data minimisation',
     'Raw headers of test emails can contain order details; verdict columns are kept.'),
  ('STRIPE_WEBHOOK_PAYLOAD',   'REDACT',    90,   true,  'Data minimisation',
     'Payload may hold customer emails. payments/orders keep the financial facts.'),
  ('SERVICE_JOB_ACCESS_NOTES', 'REDACT',    30,   true,  'Security',
     'How DNS access was shared; cleared 30 days after the job is completed.'),
  ('NOTIFICATION_LOGS',        'ANONYMISE', 365,  false, 'Data minimisation',
     'Needs approval: anonymise recipient email after 12 months.'),
  ('AUDIT_LOGS',               'NONE',      NULL, false, 'Security / accountability',
     'Needs approval: kept indefinitely until a retention period is chosen. Append-only.'),
  ('FINANCIAL_RECORDS',        'NONE',      NULL, false, 'Legal obligation (UK accounting/tax records, typically 6 years)',
     'orders, payments, subscriptions: NEVER deleted automatically. Confirm period with your accountant.')
ON CONFLICT (data_class) DO NOTHING;

COMMIT;

-- =====================================================================
-- NOTES FOR THE NESTJS + PRISMA BACKEND
--   * This SQL is the source of truth. Prisma cannot express partial unique indexes, CHECK and
--     EXCLUDE constraints, triggers, composite FKs with "ON DELETE SET NULL (col)", or the
--     citext/fqdn types. Apply it as the baseline migration (prisma migrate diff / resolve),
--     then run `prisma db pull` to generate models; keep later changes as SQL migrations.
--     Map citext columns with @db.Citext or Unsupported("citext") and use raw SQL where needed.
--   * Token flow: generate >= 32 random bytes (crypto.randomBytes), send/show it once, store
--     sha256 hex only. Use consume_domain_verification() / consume_test_email_token() for the
--     atomic single-use check, or run the same UPDATE ... WHERE token_hash = $1 AND used... yourself.
--   * Tenant scoping is enforced by constraints (same organisation) but NOT by row-level
--     security. Always filter by the caller's organisation_id (membership) in the API layer.
--   * Never write secrets into audit_logs on purpose; the trigger is a safety net, not a licence.
-- =====================================================================
