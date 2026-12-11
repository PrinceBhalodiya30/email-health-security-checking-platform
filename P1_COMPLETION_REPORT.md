# DomainPulse – P1 Completion Report (22 in-scope features)

Date: 2026-12-11 (updated after the "Final P1 Completion – Minimal Changes Only" pass). Scope: roadmap items 1.1–1.8, 2.1–2.5, 3.1–3.5, 3.7, 4.1–4.3. Section 5, P2/P3, 3.6 and billing are out of scope.

## A. Executive summary

| Status | Count | Features |
|---|---|---|
| VERIFIED | 11 | 1.1, 1.2, 1.5, 2.2, 2.3, 3.2, 3.3, 3.4, 4.1, 4.2, 4.3 |
| PARTIALLY VERIFIED | 11 | 1.3, 1.4, 1.6, 1.7, 1.8, 2.1, 2.4, 2.5, 3.1, 3.5, 3.7 |
| BLOCKED | 0 | (external dependencies are listed in section F) |
| FAILED | 0 | |
| NOT IMPLEMENTED | 0 | |

**Final decision: P1 is NOT fully verified. It is IMPLEMENTATION COMPLETE – EXTERNAL VERIFICATION PENDING. 22/22 is not claimed.**
No known reproducible defect remains in the 22 features. Nine defects were found and fixed across both passes, each with a regression test. The 11 PARTIALLY VERIFIED features are missing evidence that needs something this environment does not have or may not touch: an authorised disposable DNS domain, real Slack/Teams webhooks, a real inbound-mail provider, and real expiry/TLS/new-blocklist conditions. A feature is VERIFIED only where every acceptance criterion was demonstrated (a few sub-cases proven by unit test only are noted in the table).

## B. Feature-by-feature acceptance

| ID | Feature | Fix applied | Evidence | Status |
|---|---|---|---|---|
| 1.1 | Fairer scoring | Marketing copy for blocklist rule | Live public scan `progressiveparts.com` (p=none) = 79/C with cap explanation. DB audit of 85 scored scans: no cap violations except one pre-cap scan (rescan compliant). Unit: caps | **VERIFIED** |
| 1.2 | DKIM selector entry | None | Live: `s1` → VALID RSA-2048; `google` → NOT_FOUND; invalid/empty → 400. DNS-error vs missing: unit | **VERIFIED** |
| 1.3 | Who sends as you | None | Unit tests; live fix plans had no detected platforms | PARTIALLY VERIFIED |
| 1.4 | Sender compliance | None | Unit tests; platform-dependent items need an email-platform result | PARTIALLY VERIFIED |
| 1.5 | Wider blocklists | Partial provider coverage → WARNING, excluded from score (C-6) | Live via real provider class and real DNS: standard test points (127.0.0.2, dbltest.com) → ABUSE_LISTED for spamcop, spamhaus zen and dbl; surbl and uribl → NOT_LISTED; clean IP/domain → all NOT_LISTED. A real scan with one provider unreachable produced "13 of 14 checks" WARNING, then recovered. Refused-response (127.255.255.x) case: unit only | **VERIFIED** |
| 1.6 | Check again | None | Live: DMARC/SPF rechecks → NOT_YET with correct delta; row in `scan_recheck_results`; other account 403. FIXED outcome needs a real DNS change | PARTIALLY VERIFIED |
| 1.7 | DNS provider instructions | None | Playwright: provider select has ≥18 options; selecting Cloudflare shows its steps. Only Cloudflare text exercised in a browser | PARTIALLY VERIFIED |
| 1.8 | Exact DNS fix records | None | Live fix plans: exact `_dmarc` TXT preserves existing `rua`; no invented SPF/MX/DKIM values. Publication untested (no authorised domain) | PARTIALLY VERIFIED |
| 2.1 | Multi-domain dashboard | None | Live: 25 domains created, 26th → 409, other user sees none. Aggregate dashboard metrics: unit only | PARTIALLY VERIFIED |
| 2.2 | Domain page | None | Playwright: tabs, Scan Now (navigates to report), daily/weekly interval, pause/resume; VIEWER sees no controls and backend returns 403 | **VERIFIED** |
| 2.3 | Scheduled rescans | Job id keyed on `next_scan_at` (C-4) | Live worker + Redis + Postgres: daily/weekly intervals, duplicate ticks → 1 scan, pause/resume, `next_scan_at` exact. Resilience (private Redis): worker restart processes queued job; job survives Redis kill/restart (AOF); running worker reconnects and delivers; terminal failure → FAILED after 3 attempts; retry succeeds on attempt 2; duplicate enqueue → 0 extra emails | **VERIFIED** |
| 2.4 | Change alerts | Record-change alerts (C-3), nameserver alerts (C-8) | Live with controlled baselines: SPF, DMARC, MX alerts (3 emails); DKIM change, blocklist RECOVERED, SCORE_DROPPED (100→79), nameserver change (4 emails), all SENT; repeat runs → no duplicates. Domain-expiry (30/14/7/1), certificate/TLS expiry and genuinely new blocklisting need real conditions: unit only | PARTIALLY VERIFIED |
| 2.5 | Alert channels | Recovery sweep (C-1), bounded enqueue (C-7) | Email: live recovery of a never-enqueued intent delivered once, second sweep idempotent, stale → FAILED, Redis outage fails fast and recovers. Slack/Teams not contacted | PARTIALLY VERIFIED |
| 3.1 | Report intake | None | Live: XML, GZIP, ZIP, EML → QUEUED → PROCESSED by worker; duplicate detected; empty 400; other account 404. No inbound mail provider | PARTIALLY VERIFIED |
| 3.2 | Safe parsing | Retention aggregate fix (C-9) | Live: DTD/XXE, zip traversal, wrong-domain, junk gzip, 40 MB bomb → FAILED `INVALID_REPORT`. Retention: default expiry 120 days; purge removes import/report/records/file, keeps newer ones; readiness coverage recomputed; sender totals correct after purge | **VERIFIED** |
| 3.3 | Sender identification | None | Live DMARC upload: 209.85.220.41 real PTR `mail-sor-f41.google.com` → Google Workspace; 198.51.100.10 (no PTR) → Klaviyo via DKIM domain; 203.0.113.9 stays Unknown. Conflicting-evidence matrix: unit | **VERIFIED** |
| 3.4 | Sender decisions | None | Live: BLOCKED/APPROVED persisted; other account 404; blocked sender stops counting | **VERIFIED** |
| 3.5 | Ready-to-enforce | None | Live: 4 days → INSUFFICIENT_DATA; unknown failing sender → ACTION_REQUIRED; after block/approve → READY_FOR_QUARANTINE. Gap and known-failing cases: unit | PARTIALLY VERIFIED |
| 3.7 | DMARC setup helper | None | Live: host `_dmarc.<domain>` and `v=DMARC1; p=none` when no record exists. Helper against a real published record needs an authorised domain; tag preservation: unit | PARTIALLY VERIFIED |
| 4.1 | Client workspaces | None | Playwright: create, switch; live cross-workspace isolation (404); outsider sees no tabs | **VERIFIED** |
| 4.2 | Team roles | None | Playwright + API: VIEWER no controls and 403; MEMBER can create domains; ADMIN can invite; OWNER-role invite rejected | **VERIFIED** |
| 4.3 | Invitations | No-downgrade (C-5) | Playwright invite and accept via `/invite`; live: email delivered, duplicate 409, simultaneous accepts → one membership, wrong email rejected, expired 409. Deleted/revoked workspace: unit only | **VERIFIED** |

## C. Defects fixed

| # | Defect | Fix | Regression test |
|---|---|---|---|
| C-1 | Notification intents lost when queue unavailable at insertion (critical) | `recoverPendingNotifications()` + 5-minute `notifications.recover-pending` job; idempotent jobIds; >24 h → FAILED | `notification-recovery.spec.ts` |
| C-2 | Weekly summary re-sent to everyone on scheduler re-registration | Skip users with a summary in the last 6 days | `notifications.spec.ts` |
| C-3 | SPF/DKIM/DMARC/MX value changes never alerted | MODIFIED changes alert | `monitoring.spec.ts` |
| C-4 | Resume/reschedule in same hour never scanned (jobId collision) | jobId keyed on `next_scan_at` | `monitoring.spec.ts` |
| C-5 | Invitation could downgrade an existing member | Raise role only, never lower | `workspaces.spec.ts` |
| C-6 | Blocklist aggregate PASS hid unavailable providers | WARNING + excluded from score | `checkers.spec.ts`, `scoring.service.spec.ts` |
| C-7 | `queue.add` hangs while Redis is down, stalling the caller | `enqueueBounded` (5 s race); intent stays recoverable | `notification-recovery.spec.ts` (fail-fast test) |
| C-8 | Nameserver-change alerts never fired: code read `dns_records` NS rows that are never persisted | `extractNameservers()` reads `scan_results.summary.domainBasics.nameservers` | `monitoring.spec.ts` (2 tests); `protection-flow.spec.ts` mock updated |
| C-9 | After retention purge, sender aggregates kept stale totals (20 messages instead of 10) | `purgeExpiredImports` re-aggregates affected domains; `aggregateSenders` removes senders no longer present | `dmarc.service.spec.ts` |

Other changes: optional `REDIS_DB` (default 0) for queue isolation in tests; `frontend/next.config.ts` `outputFileTracingRoot` and optional `NEXT_DIST_DIR`; `frontend/playwright.config.ts` baseURL overridable through `PLAYWRIGHT_BASE_URL`.

## D. Test execution report

| Check | Command | Result |
|---|---|---|
| Backend Jest | `node node_modules/jest/bin/jest.js` (backend) | 50 suites, **342 tests passed** |
| Backend e2e | `jest --config ./test/jest-e2e.json` | 1 suite, 7 passed (in-memory storage, mocked queues) |
| Backend build | `nest build` | Passed |
| Prisma | `prisma validate`, `prisma migrate status` | Valid; database schema up to date |
| Frontend Jest | `jest` | 9 suites, 35 passed |
| Frontend types | `tsc --noEmit` | Exit 0 |
| Frontend lint | ESLint on new spec, `playwright.config.ts`, `next.config.ts` | No errors |
| Playwright | `PW_SCAN_ID=… PLAYWRIGHT_BASE_URL=http://localhost:3101 PLAYWRIGHT_API_URL=http://localhost:3100 node ./node_modules/@playwright/test/cli.js test p1-authenticated` | **6/6 passed** against an isolated API/worker/Redis DB 7/frontend stack |
| Backend lint, changed files | ESLint on all changed backend `.ts` files | **0 errors** (the previous 3 are fixed) |
| Backend lint, project-wide | ESLint `src` | **Not clean: pre-existing baseline of ~209 errors in 26 files**, 157 of them in the untouched, security-sensitive `dmarc-report-parser.service.ts`; others in `create-public-scan.use-case.ts`, `configurable-captcha.verifier.ts`, `users.service.spec.ts`, `postmark-email.adapter.ts`. Not refactored (out of scope) |

Live scripts in `qa-audit/` (kept as QA evidence): `live-notification-recovery.js`, `live-monitoring.js`, `live-change-alerts.js`, `live-change-alerts2.js`, `live-dmarc.js`, `live-p1-final.js`, `live-retention.js`, `live-resilience.js`, `live-dnsbl.js`, `s1-final.js`, `cap-audit.js`, `db-fixture.js`, `smtp-sink.js`. Playwright spec: `frontend/tests/e2e/p1-authenticated.spec.ts`.

## E. Infrastructure verification

| Component | Status |
|---|---|
| PostgreSQL | Real local DB; all live tests wrote and read real rows |
| Redis | Real. Shared Redis DB 7 for queue tests; a private Memurai instance (port 6390, AOF) for kill/restart tests |
| BullMQ + worker | Real separate worker process; `api-worker-separation.spec.ts` passes and only the worker module declares processors. Config via REDIS_HOST/PORT/PASSWORD/DB |
| Mail | No Mailpit/Docker available. A local SMTP capture sink was used, which proves delivery through the real SMTP adapter, not Mailpit |
| Slack/Teams | Not contacted |
| Migrations | `20261211000001_add_scan_recheck_results` is committed in HEAD; nothing under `backend/prisma` is uncommitted; this task added no migration and no dependency |

Safety: `backend/.env` points SMTP at a real relay. Every test process overrode SMTP to the local sink and used a separate Redis DB, so no external email was sent and no customer DNS was changed. No user data or QA evidence was deleted.

## F. EXTERNAL VERIFICATION PENDING

1. **Slack/Teams delivery**: the webhook client accepts only public HTTPS destinations, so a local endpoint is impossible. Needs authorised test webhooks.
2. **Live DNS-fix confirmation (1.6 FIXED outcome, 1.8 publication, 3.7 against a real published record)**: needs an authorised disposable domain.
3. **Inbound DMARC email provider (3.1)**: none configured. Manual XML/GZIP/ZIP/EML paths verified.
4. **Real expiry/TLS and newly-listed blocklist alerts (2.4)**: need real conditions; unit tests only.
5. **Mailpit**: not installed; local sink used instead.
6. Unit-only sub-cases: DNSBL refused response, deleted/revoked-workspace invitation, DNS-error vs missing DKIM, dashboard aggregates, readiness gap cases.

## G. Files changed

Backend source: `notifications.service.ts`, `notifications.processor.ts`, `recurring-jobs.scheduler.ts`, `queue.constants.ts`, `monitoring.service.ts`, `workspaces.service.ts`, `dmarc.service.ts`, `blocklists.checker.ts`, `scoring.service.ts`, `redis.config.ts`, `env.validation.ts`.
Backend tests: `notification-recovery.spec.ts` (new), `notifications.spec.ts`, `monitoring.spec.ts`, `workspaces.spec.ts`, `dmarc.service.spec.ts`, `checkers.spec.ts`, `scoring.service.spec.ts`, `protection-flow.spec.ts`.
Frontend: `next.config.ts`, `playwright.config.ts`, `how-scoring-works/page.tsx`, `tests/e2e/p1-authenticated.spec.ts` (new).
Other files already modified in the working tree by earlier sessions (auth, workspaces guards, webhook channel, etc.) were not touched. Nothing is committed by this task.

## H. Operational cleanup

Done: stopped the API (:3100), worker, frontend dev server (:3101) and SMTP sink I started, by PID; removed `frontend/.next-e2e`, `frontend/test-results` and scratch output files. Not touched: the user's own API/worker processes and a `next dev -p 3001` server whose origin I could not confirm.
Still required: delete the leftover `qa-*` users, domains and `backend/storage/artifacts/dmarc/*` fixtures from the dev database/storage when no longer needed as evidence; flush Redis DB 7 (test queues); the real SMTP credentials in `backend/.env` should be rotated if that file was ever shared.

## I. Final sign-off

**P1 is not fully verified.** 11 of 22 features are VERIFIED and 11 are PARTIALLY VERIFIED, with the remaining gaps limited to the external dependencies in section F. Implementation is complete, locally testable behaviour was exercised against real PostgreSQL, Redis, API, worker and browser, and all defects found were fixed with regression tests. The project-wide lint baseline remains unclean in untouched legacy files.

---

## J. Addendum – feature audit, implementation and stabilization (see `FEATURE_IMPLEMENTATION_REPORT.md`)

Roadmap IDs and names are preserved from section B above (an earlier addendum mislabelled 1.1/1.2; corrected: **1.1 Fairer scoring**, **1.2 DKIM selector entry**). Evidence labels: LIVE, PLAYWRIGHT (MOCKED-API where stated), FIXTURE, UNIT.

| ID | Roadmap name | Status after this pass | Evidence | Remaining external dependency |
|---|---|---|---|---|
| 1.1 | Fairer scoring | Unchanged, VERIFIED | LIVE + UNIT | – |
| 1.2 | DKIM selector entry | Unchanged, VERIFIED | LIVE + UNIT | – |
| 1.3 | Who sends as you | Defect fixed (shared DKIM selectors no longer create a platform) | LIVE + UNIT | – |
| 1.4 | Sender compliance | Unchanged; alignment/unsubscribe/spam rate stay `PLATFORM_CHECK` | LIVE + UNIT | Email-platform result |
| 1.5 | Wider blocklists | Defect fixed (non-127 DNSBL answer is `UNAVAILABLE`) | LIVE + FIXTURE | – |
| 1.6 | Check again | Controlled-DNS test + Playwright added | LIVE (NOT_YET, persisted) + FIXTURE with real DB (FIXED, score delta, regression) + PLAYWRIGHT (MOCKED-API for the Fixed/+8 display) | Authorised disposable domain for a real FIXED |
| 1.7 | DNS provider instructions | All 10 providers verified in the browser | PLAYWRIGHT (live report) + UNIT | – |
| 1.8 | Exact DNS fix records | Fixes derive from the existing record | UNIT + LIVE + PLAYWRIGHT (values in delivered email) | Publication needs an authorised domain |
| 1.9 | MX STARTTLS / TLS version / certificate (port 25) | Implemented; acceptance matrix strengthened | LIVE for blocked-port SKIPPED; FIXTURE for PASS/WARNING/FAIL/expired/untrusted/legacy-TLS/timeout | Host with outbound port 25 |
| 1.10 | Website certificate, redirect, HSTS | Implemented; false "no redirect" on 403/429/5xx fixed | LIVE + FIXTURE + UNIT | – |
| 1.12 | 30-day / persistent report links | Implemented, reviewed | LIVE API + FIXTURE (expired) + PLAYWRIGHT | – |
| 1.13 | Email fixes to developer | Implemented | LIVE + PLAYWRIGHT to the local SMTP sink only | Authorisation + mailbox for real relay delivery |
| 1.14 | SPF / DMARC / MTA-STS / TLS-RPT generators | Implemented; SPF `redirect=`-with-`all` counting defect fixed | LIVE + UNIT + PLAYWRIGHT | – |
| 1.16 | FAQ | 13 complete answers, inaccurate claims corrected | UNIT + PLAYWRIGHT | – |

Latest results: backend Jest 55 suites passed + 1 DB-gated suite skipped (437 tests); controlled-DNS recheck integration 1/1 against real PostgreSQL; backend e2e 7/7; frontend Jest 10 suites; Playwright `p2-features` + `p2-authenticated` 8/8 (twice). `next build` has since been run in an isolated copy and passed (see below).

---

## K. Addendum – final production-readiness pass (2026-12-11; details in `FEATURE_IMPLEMENTATION_REPORT.md` section 11)

- **Builds:** backend production compile clean (scratch outDir); frontend `next build` **passed** in an isolated copy (exit 0, 23/23 pages), the running `.next` and `dist` untouched.
- **Tests:** backend Jest **55 suites + 1 skipped / 441 passed + 1 skipped**; backend e2e 7/7; frontend Jest 10 suites / 64 passed; frontend `tsc` exit 0; frontend ESLint 0 errors. Playwright and live scripts **not re-run**.
- **Known failing gate:** `tsc -p tsconfig.json --noEmit` (includes specs) reports 16 errors in spec/e2e files; the production build excludes them.
- **Changes:** 1.6 now distinguishes `ALREADY_OK` from `FIXED` (no migration; `outcome` is a plain string); `TLS_CERTIFICATE` lists every not-assessed website part and exposes `coverage` FULL/PARTIAL; `.gitignore` ignores `qa-audit/sessions/`.
- **Security review:** share links, fix-email (Reply-To, limits), SSRF guards, rate limiting and secret exposure reviewed; no defect found. Open item: QA session cookies and magic-link emails are tracked in git history (`qa-audit/sessions/`, `qa-audit/mail/`).
- **Not declared production-ready:** external verification (section F and the feature report) is still pending, and production config was not exercised.


## Addendum: real email infrastructure pass (2026-12-11)

Full detail is in section 12 of `FEATURE_IMPLEMENTATION_REPORT.md`. Summary:

- **TCP 25: BLOCKED** by upstream (ISP) filtering; all MX probes time out, `smtp.gmail.com:25` connects, Windows Firewall has no block rules. Real MX STARTTLS **not** verified.
- **Inbound DMARC:** raw-MIME endpoint `POST /api/dmarc-inbound/email` + Cloudflare Email Worker implemented; locally verified 20/20 and live-dmarc pass. **Real reception needs a domain: blocked.**
- **Brevo:** SMTP connect/TLS/AUTH verified, nothing sent. Test runs are now forced to loopback SMTP.
- **Fixed:** 16 spec/e2e type errors (R4 for type errors resolved; ESLint baseline remains). Added ALREADY_OK frontend unit + Playwright tests.
- **Results:** backend Jest 459 passed, e2e 7/7, tsc incl. specs clean, frontend Jest 68, `next build` ok, Playwright 9/9.
- **Open:** R1 (tracked QA sessions/mail, steps in section 12.6), `IP_HASH_SECRET` unset, Gmail delivery test awaiting your address and approval.
