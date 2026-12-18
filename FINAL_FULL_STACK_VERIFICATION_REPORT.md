# Final Full-Stack Verification Report

**Verification Date:** 2026-12-18  
**Scope:** Frontend (`frontend/`), Backend (`backend/`), Database (`backend/prisma/`), Live PostgreSQL (`localhost:5433`), Live Redis/BullMQ (`127.0.0.1:6379`), and Playwright E2E

---

## 1. Executive Summary & Production Readiness Verdict

**Verdict:** **NOT READY FOR PRODUCTION (Conditional — Core Audit Remediation Verified; Authenticated E2E & Turnstile Live Check Pending)**

All critical and high-severity code/schema defects from the original audit (`FE-01`..`FE-10`, `BE-01`..`BE-10`, `DB-01`..`DB-08`) have been remediated and verified at the unit, build, migration, and live DB/Redis/BullMQ integration levels. However, full production readiness cannot be declared yet because:
1. **Authenticated Playwright E2E** (`p1-authenticated.spec.ts`, `p2-authenticated.spec.ts`, and Mailpit OTP login in `public-scan.spec.ts`) could not run because local Mailpit (`1025`/`8025`) and the dedicated E2E API (`:3100`) were not running.
2. **3 of 6 public Playwright E2E tests** failed on `p2-features.spec.ts` (FAQ initial visible count `7` vs `>= 10` after "Show more" pagination, and `record-generators` API responses on `:3000`).
3. **Cloudflare Turnstile** compatibility under the new nonce-based enforcing CSP (`script-src 'self' 'nonce-...' 'strict-dynamic' https://challenges.cloudflare.com`) was verified at the header/build level, not with a live Turnstile challenge (`CAPTCHA_ENABLED=true`).
4. **HSTS `includeSubDomains`** remains omitted (`max-age=15552000`) until all production subdomains are verified HTTPS-ready.
5. **Real Email Testing (`H.1`)** remains **NOT IMPLEMENTED** (explicitly deferred to a separate future phase).

---

## 2. Approved Architecture & Policy Decisions

| Decision ID | Decision | Implementation Status | Details |
|---|---|---|---|
| **BE-02** | **Option B** — Keep Billing, Stripe & DFY in scope | **Implemented** | Updated `AGENTS.md §9` ("Billing, Stripe & Done For You (In Scope)"). Preserved `UnconfiguredPaymentProvider` fail-closed `503 PAYMENT_PROVIDER_NOT_CONFIGURED`, `StripeWebhookController` signature verification, and workspace/role/entitlement guards. |
| **FE-07-A** | **Option B** — Staged nonce-based CSP; HSTS `includeSubDomains` gated | **Implemented (CSP)** / **Gated (HSTS)** | Added `frontend/src/lib/csp.ts` and CSP-only `frontend/src/middleware.ts` generating a per-request `x-nonce` and enforcing `Content-Security-Policy`; wired `nonce` into `frontend/src/app/layout.tsx` `<Script>`. HSTS stays `max-age=15552000` without `includeSubDomains` pending subdomain TLS verification. |
| **FE-07-B** | **Option A** — Keep client-side route guards + strict NestJS backend authz | **Preserved** | No auth/redirect logic added to `middleware.ts`; `ehp_access` (`path: '/api'`) and `ehp_refresh` (`path: '/api/auth'`) cookie scoping left unchanged. |
| **H.1** | **Real Email Testing** — Separate future phase | **Not Implemented** | Tables `test_emails`, `email_headers`, `sending_sources` remain retention/erasure-managed only; no runtime ingestion/analysis added. |

---

## 3. Issue-by-Issue Audit Verification

### Frontend (`FE-01` – `FE-10`)
| ID | Issue | Status | Verification Evidence |
|---|---|---|---|
| **FE-01** | `'WARN'` vs `'WARNING'` mismatch | **Fixed** | `frontend/src/features/reports/utils/check-status.ts`, `scan-report-body.tsx`, `check-evidence-mapper.ts`, `plan-panel.ts`; verified by `tests/unit/check-status.test.ts` & `report-plan-panel.test.tsx`. |
| **FE-02** | `HostedDnsCard` SPF state hydration & reset | **Fixed** | `frontend/src/features/pro/components/domain-pro-panels.tsx`; verified by `tests/unit/hosted-dns-card.test.tsx`. |
| **FE-03** | `AdminShell` `isFetching` redirect race | **Fixed** | `frontend/src/components/layout/admin-shell.tsx`. |
| **FE-04** | `AdminScansManagement` `/50` vs `/100` | **Fixed** | `frontend/src/features/admin/components/admin-scans-management.tsx`. |
| **FE-05** | Paginated domain filtering / KPI totals | **Fixed** | `frontend/src/app/(dashboard)/dashboard/domains/page.tsx`, `dashboard/page.tsx`. |
| **FE-06** | Suppressed error/retry UI for `VIEWER` / empty state | **Fixed** | `frontend/src/app/(dashboard)/dashboard/domains/page.tsx`, `dashboard/page.tsx`. |
| **FE-07** | CSP `Report-Only` + `'unsafe-inline'`; HSTS `includeSubDomains` | **CSP Enforced (Nonce)** / **HSTS Gated** | `frontend/src/middleware.ts`, `frontend/src/lib/csp.ts`, `frontend/src/app/layout.tsx`, `frontend/next.config.ts`; verified by `tests/unit/security-headers.test.ts` and live HTTP header check on `next start -p 3002`. |
| **FE-08** | Unvalidated `receiptUrl` / `hostedInvoiceUrl` / `invoicePdfUrl` | **Fixed** | `isSafeCheckoutUrl()` enforced in `frontend/src/features/billing/safe-url.ts`, `payment-history.tsx`, `order-detail.tsx`. |
| **FE-09** | Stale cache after report recheck / custom DKIM | **Fixed** | `scan-report-body.tsx` invalidates `['scan-recheck-results', ...]` and report queries via `useQueryClient()`. |
| **FE-10** | `Fix Wizard` on non-completed scans; `sitemap.ts` routes | **Fixed** | `scans/page.tsx`, `history-panels.tsx`, `frontend/src/app/sitemap.ts` updated with `/pricing`, `/done-for-you`, `/tools/*`. |

### Backend (`BE-01` – `BE-10`)
| ID | Issue | Status | Verification Evidence |
|---|---|---|---|
| **BE-01** | `ValidationPipe` boolean coercion (`"false"` → `true`) | **Fixed** | `@StrictBoolean()` (`backend/src/common/dto/strict-boolean.decorator.ts`) applied across confirmation/consent DTOs; verified by `strict-boolean.decorator.spec.ts` & `cloudflare-apply-confirm.spec.ts`. |
| **BE-02** | Deferred billing/Stripe scope conflict | **Resolved (Option B)** | `AGENTS.md §9` amended; fail-closed `503`, webhook signature verification, and RBAC/entitlements verified by billing/DFY unit suites. |
| **BE-03** | DMARC Postmark payload validation & inbound rate limit | **Fixed** | `dmarc.controller.ts`, `dmarc.dto.ts`, `inbound-rate-limit.guard.ts`; verified by `dmarc-inbound.controller.spec.ts`. |
| **BE-04** | Missing queues in `ALL_QUEUE_NAMES` | **Fixed** | `queue.constants.ts`, `queue-health.service.ts`; verified by `queue-health.service.spec.ts` and `phase3-worker-reliability.live-e2e-spec.ts`. |
| **BE-05** | `NotificationsProcessor` timeout & failed-delivery retry | **Fixed** | `notifications.processor.ts`, `job-timeout.ts`; verified by `notifications.processor.spec.ts` and `phase3-worker-reliability.live-e2e-spec.ts`. |
| **BE-06** | `DmarcReportProcessor` timeout & self-`DUPLICATE` retry | **Fixed** | `dmarc-report.processor.ts`, `dmarc.service.ts`; verified by `dmarc-report.processor.spec.ts` and `phase3-worker-reliability.live-e2e-spec.ts`. |
| **BE-07** | Prior OTPs not invalidated on re-request | **Fixed** | `prisma-auth.repository.ts`; verified by `magic-link-supersede.spec.ts`. |
| **BE-08** | Public scan reuse cache before CAPTCHA/rate limit | **Fixed** | `create-public-scan.use-case.ts`; verified by `public-scans.use-cases.spec.ts`. |
| **BE-09** | `.env.example` `SCANNER_RULES_VERSION=v1.0.0` & missing vars | **Fixed** | `backend/.env.example` updated to `v1.3.0` + `GOOGLE_*` and `ADMIN_EMAILS`. |
| **BE-10** | `DELETE /users/me` cookies, Google OAuth timeout, `Retry-After` | **Fixed** | `users.controller.ts`, `auth.service.ts` (`AbortSignal.timeout(10_000)`), `public-scans.controller.ts` (`Retry-After` header on 429). |
| **F-Table** | Raw IP in DFY order metadata | **Fixed** | `done-for-you-orders.service.ts` hashes IP with `hashIp(..., resolveIpHashSecret(...))`; verified by `done-for-you-orders.service.spec.ts`. |

### Database (`DB-01` – `DB-08`)
| ID | Issue | Status | Verification Evidence |
|---|---|---|---|
| **DB-01** | Unapplied migrations & missing `migration_lock.toml` | **Fixed** | `migration_lock.toml` present; `20261217000003`, `20261217000004`, `20261218000001`, `20261218000002`, and `20261218000003` applied. `prisma migrate status` reports `41 migrations found`, `Database schema is up to date!`. |
| **DB-02** | Soft-deleted domains/workspaces serving Hosted DNS & Badges | **Fixed** | `hosted-dns.service.ts`, `trust-badge.service.ts`, `domain-deletion-cleanup.ts`; verified by `phase1-db-integrity.live-e2e-spec.ts`. |
| **DB-03** | Broken `purge_expired_data()` & `anonymise_user()` procedures | **Fixed** | `20261218000002_fix_retention_and_anonymise_procedures` applied; verified by `phase2-db-procedures.live-e2e-spec.ts`. |
| **DB-04** | `audit_logs_no_delete` & `test_emails` FK blocking cleanup | **Fixed** | `retention.service.ts` + `20261218000001_test_emails_scan_fk_set_null`; verified by `phase1-db-integrity.live-e2e-spec.ts`. |
| **DB-05** | `eraseUserAccount` domain scope & PII scrubbing | **Fixed** | `account-erasure.ts`; verified by `account-erasure.spec.ts`. |
| **DB-06** | `schema.prisma` alignment (`Timestamptz(6)` & `SetNull`) | **Aligned** | Added `@db.Timestamptz(6)` to `workspaces.deleted_at`. 3 `prisma validate` warnings remain due to PG15 column-specific `ON DELETE SET NULL (col)` FKs on `recommendations`, `scans`, and `sending_sources`. |
| **DB-07** | Missing `$transaction` / `P2002` handling | **Fixed** | `dmarc.service.ts`, `done-for-you-orders.service.ts`, `workspaces.service.ts`, `fix-plan.service.ts`; verified by unit specs. |
| **DB-08** | Missing composite indexes | **Fixed** | Added 5 indexes via `20261218000003_add_db08_composite_indexes` (`monitoring_domains_domain_idx`, `monitoring_domains_active_status_next_scan_idx`, `scans_source_status_started_idx`, `alerts_status_category_created_idx`, `hosted_dns_records_kind_disabled_idx`). |

---

## 4. Test, Build & Live Integration Results

| Check | Command | Result |
|---|---|---|
| **Prisma Migrate Status** | `npx.cmd prisma migrate status` | **PASS** (`41 migrations found`, `Database schema is up to date!`) |
| **Prisma Schema Validate** | `npx.cmd prisma validate` | **PASS** (valid; 3 pre-existing PG15 composite `SetNull` warnings) |
| **Backend Unit & Module Suites** | `cd backend; npm.cmd test` | **154 passed, 1 skipped** (`1591 passed, 1 skipped` tests) |
| **Backend TypeScript Build** | `cd backend; npm.cmd run build` | **PASS** |
| **Backend E2E & Live DB/Redis/BullMQ** | `cd backend; $env:LIVE_DB_E2E='1'; $env:LIVE_REDIS_E2E='1'; npx.cmd jest --config ./test/jest-e2e.json --runInBand --forceExit` | **5/5 suites passed** (`32/32` tests: `app.e2e-spec.ts`, `monitoring-pipeline.live-e2e-spec.ts`, `phase1-db-integrity.live-e2e-spec.ts`, `phase2-db-procedures.live-e2e-spec.ts`, `phase3-worker-reliability.live-e2e-spec.ts`) |
| **Frontend Typecheck** | `cd frontend; npx.cmd tsc --noEmit` | **PASS** |
| **Frontend Lint** | `cd frontend; npm.cmd run lint` | **PASS** (`No ESLint warnings or errors`) |
| **Frontend Unit Suites** | `cd frontend; npm.cmd test -- --no-cache --runInBand` | **59/59 suites passed** (`466/466` tests) |
| **Frontend Production Build** | `cd frontend; $env:NEXT_DIST_DIR='.next-verify'; npm.cmd run build` | **PASS** (`46/46` routes compiled, `Middleware 34.4 kB`) |
| **Playwright Public E2E (on `.next-verify` `:3002`)** | `playwright test tests/e2e/email-header-analyzer.spec.ts tests/e2e/p2-features.spec.ts` & `public-scan.spec.ts -g "landing page"` | **3 passed, 3 failed** (Passed: `public-scan` landing, `email-header-analyzer`, `p2-features` invalid share link; Failed: `p2-features` FAQ count `7` vs `>=10` and `record-generators` SPF/DMARC) |
| **Playwright Authenticated E2E** | `p1-authenticated.spec.ts`, `p2-authenticated.spec.ts`, Mailpit OTP | **NOT VERIFIED** (Mailpit `1025`/`8025` and E2E API `:3100` not running) |
