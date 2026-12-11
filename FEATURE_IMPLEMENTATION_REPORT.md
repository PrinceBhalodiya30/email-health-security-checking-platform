# DomainPulse – Feature Audit & Implementation Report

Scope: P1 1.1–1.8, P2 1.9, 1.10, 1.12, 1.13, 1.14, 1.16. No database schema change was made (AGENTS.md §4).
Verification labels: **LIVE** = real local PostgreSQL/Redis/BullMQ/API/worker + real DNS/HTTP; **FIXTURE** = controlled local fake server or mocked DNS; **UNIT** = Jest only.

## 1. Summary table

| # | Feature | Original status | Changes made | Final verification |
|---|---|---|---|---|
| 1.1 | Scan core | Fully implemented & verified (P1 report) | None | LIVE (prior report + this run) |
| 1.2 | Report/scoring | Fully implemented & verified | None | LIVE |
| 1.3 | Platform detection (SPF/DKIM/MX) | Implemented, defect | Shared selectors (`s1`, `s2`…) no longer create a platform on their own; +3 tests | LIVE (Mailchimp, M365, Google, Mailgun, SendGrid, Zendesk, Brevo detected) + UNIT |
| 1.4 | Sender compliance | Implemented | None; alignment, one-click unsubscribe, spam rate remain `PLATFORM_CHECK` | LIVE |
| 1.5 | Blocklists | Implemented, defect | Non-`127.x` answers (wildcard/hijacked resolver) now `UNAVAILABLE`, never clean; +2 tests | LIVE (18 checks) + FIXTURE for refused/non-127 paths |
| 1.6 | Per-fix recheck | Implemented | None | LIVE for NOT_YET + delta; **FIXED outcome FIXTURE/UNIT only** (needs a real DNS change) |
| 1.7 | Provider-specific instructions (10 providers) | Implemented, unverified | Fasthosts NS patterns widened; test covers all 10 | UNIT (frontend) |
| 1.8 | Exact DNS records preserving existing config | Partial / defective | Fix generator now derives SPF/DMARC from the published record (no dropped `ip4/mx/a`, no DMARC downgrade); frontend `suggestSpfRecord` merges duplicates, keeps rua/sp/pct etc. | UNIT + LIVE (email shows Type/Host/Current/New) |
| 1.9 | MX STARTTLS / TLS version / cert on :25 | Not implemented | New MX probe (max 3 hosts, public IPs only, never MAIL/RCPT/DATA); SKIPPED when unreachable; folded into `TLS_CERTIFICATE` | LIVE for SKIPPED path (port 25 blocked here); positive handshake FIXTURE only |
| 1.10 | Website cert, HTTP→HTTPS, HSTS | Partial | New website probe; recommendations for renew/redirect/HSTS | LIVE (shopify.com, progressiveparts.com) + FIXTURE |
| 1.12 | 30-day report links | Not implemented | HMAC share links, max 30 d, owner-only create/revoke, public read endpoint, `/shared/[token]` page | LIVE (create/view/403/401/tamper 404/revoke 410/expired 410) + UNIT + Playwright (invalid token) |
| 1.13 | Email fixes to developer | Not implemented | Endpoint + renderer + `replyTo` in SMTP/Postmark adapters; limits 10/h/user, 3/day/recipient | LIVE to local SMTP sink only (To, Reply-To, exact Type/Host/Current/New rows, 400/403/429) |
| 1.14 | SPF/DMARC/MTA-STS/TLS-RPT generators | Not implemented | Pure generators, public rate-limited endpoints, `/tools/record-generators`, nested SPF lookup counter (RFC 7208 recursion, loop detection) | LIVE API + UNIT + Playwright |
| 1.16 | FAQ | 4 items, one inaccurate claim | 13 complete answers; "100% read-only DNS" corrected; retention text corrected | UNIT + Playwright (all open to non-empty answers) |

## 2. Test results (this run)

- Backend Jest: **55 suites / 417 tests passed** (baseline 50 / 342).
- Backend `nest build` and non-spec `tsc`: clean. Backend e2e (`test:e2e`, SMTP overridden to the local sink): 7/7.
- Frontend Jest: **10 suites / 62 tests passed**. `tsc --noEmit` clean. `next build` succeeded.
- Playwright `p2-features.spec.ts` (frontend :3101 → API :3100): **4/4** (FAQ, SPF generator, DMARC/MTA-STS/TLS-RPT, invalid shared link).
- Live script `qa-audit/live-features.js` against `shopify.com` and `progressiveparts.com`: all assertions as listed above.
- ESLint: frontend changed files clean; backend changed files clean apart from pre-existing prettier (CRLF) noise in `postmark-email.adapter.ts` and one pre-existing assertion in `scan-claim.service.ts` (scan delete audit).

## 3. Changed files
Backend – new: `scanner/infrastructure/probes/{public-address,mx-starttls.probe,website-https.probe,probes.spec}.ts`, `scanner/.../spf-lookup-analysis.spec.ts`, `remediation/application/{record-generators,record-generators.spec,fix-email.renderer,fix-email.service,fix-email.spec}.ts`, `remediation/presentation/record-tools.controller.ts`, `scans/application/{share-link.service,share-link.service.spec}.ts`, `scans/presentation/shared-reports.controller.ts`, `test/fixtures/test-selfsigned.{key,crt}` (test-only).
Backend – modified: sender-compliance, configurable-blocklist, tls-certificate checker, spf checker, scanner/remediation/scans modules, recommendation engine, fix-wizard generator/controller, scan-claim service, scans controller/DTO, recheck DTO, env validation, email provider interface + SMTP/Postmark adapters.
Frontend – new: `features/reports/components/{email-fixes-card,share-report-control,shared-report-view}.tsx`, `app/(public-scan)/shared/[token]/page.tsx`, `features/tools/record-generators.tsx`, `app/(marketing)/tools/record-generators/page.tsx`, `tests/unit/feature-audit.test.tsx`, `tests/e2e/p2-features.spec.ts`.
Frontend – modified: landing FAQ, check-evidence mapper, scan-report-body, checks constants, how-scoring page, public footer, fix-wizard and scan report pages.
QA: `qa-audit/live-features.js`.
Config added: `SCAN_MX_STARTTLS_ENABLED` (default true), `SCAN_MX_PROBE_EHLO_HOSTNAME`.

## 4. External dependencies & remaining limitations

1. **Port 25** is blocked from this network: every real MX probe returned SKIPPED (correct behaviour). A positive STARTTLS result has only been shown against local fixtures. Needs a host with outbound 25.
2. **1.6 FIXED outcome** against a real domain needs an authorized DNS change; I did not modify any DNS. FIXED is covered by fixture/unit tests.
3. **1.13** was verified only against a local SMTP sink. No external email was sent. Delivery through the real Brevo/Postmark relay needs your authorization and a mailbox you control.
4. **No schema change.** 1.9/1.10 live inside the existing `TLS_CERTIFICATE` check (evidence JSON). A dedicated `check_type` enum value would need an approved migration.
5. Share links are stateless HMAC tokens; revocation is an `audit_logs` row (`scan.share_links_revoked`) revoking links issued before it. Per-link revocation is not supported.
6. The developer email is sent directly through the email provider, not via the worker queue.
7. Playwright coverage for the authenticated UI (share control, email-fixes card, per-provider instruction panels) was **not written**; those paths are covered by unit tests and live API calls only.
8. 1.4 alignment, one-click unsubscribe and spam-complaint rate cannot be assessed from DNS; they stay `PLATFORM_CHECK`.
9. Pre-existing: spec-file TS errors in monitoring/notifications/public-scans/fix-plan/public-scan.processor specs; legacy lint baseline.
10. Steps in the fix-plan email without a DNS record show "Where: DNS (domain)" even for non-DNS checks (cosmetic, not changed).

## 5. QA artefacts
Users `qa-feat-*` and their scans remain in the dev database as evidence. Logs/captured mail: `qa-audit/run/`.
