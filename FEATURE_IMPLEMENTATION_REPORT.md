# DomainPulse – Feature Implementation & Stabilization Report

Scope: P1 roadmap items 1.1–1.8 and P2 items 1.9, 1.10, 1.12, 1.13, 1.14, 1.16.
No database schema change was made (AGENTS.md §4). Nothing is committed. No external email was sent and no real DNS was changed.

**Numbering correction.** An earlier version of this report mislabelled 1.1 as "Scan core" and 1.2 as "Report/scoring". The original roadmap names (as recorded in `P1_COMPLETION_REPORT.md` and `docs/P1_FEATURE_AUDIT.md`) are **1.1 Fairer scoring** and **1.2 DKIM selector entry**. IDs 1.3–1.8 were already correct. The roadmap file itself is not in the repository; the names for 1.9, 1.10, 1.12, 1.13, 1.14 and 1.16 below are taken from the acceptance criteria wording in the task brief (roadmap IDs 1.11 and 1.15 were out of scope).

## Evidence labels (used everywhere below)

| Label | Meaning |
|---|---|
| **LIVE** | Real local PostgreSQL, Redis (DB 7), BullMQ, API, worker, and real public DNS/HTTP for the scanned domain. |
| **PLAYWRIGHT** | Real browser against the isolated frontend (:3101) and API (:3100). Where a browser route is intercepted, it is labelled **MOCKED-API**. |
| **FIXTURE** | A controlled local fake: loopback SMTP/TLS/HTTP server, in-memory DNS, test certificate, or a locally signed token. Real code, simulated outside world. |
| **UNIT** | Jest/RTL only, with mocks. |

A feature is called *fully verified* only when its acceptance criterion has LIVE or PLAYWRIGHT evidence for every part that can be tested without credentials, authorisation or external infrastructure. Where a part has only FIXTURE/UNIT evidence it is stated.

## 1. Summary table

| ID | Roadmap name | Original status | Implementation status | Evidence | Remaining external dependency |
|---|---|---|---|---|---|
| 1.1 | Fairer scoring | VERIFIED (P1 report) | Unchanged | LIVE (P1 report) + UNIT | None |
| 1.2 | DKIM selector entry | VERIFIED (P1 report) | Unchanged | LIVE (P1 report) + UNIT | None |
| 1.3 | Who sends as you (platform detection from SPF/DKIM/MX) | PARTIALLY VERIFIED | Defect fixed: shared selectors (`s1`, `s2`…) no longer create a platform on their own | LIVE (Mailchimp, Microsoft 365, Google Workspace, Mailgun detected for progressiveparts.com; earlier SendGrid, Zendesk, Brevo) + UNIT | None |
| 1.4 | Sender compliance | PARTIALLY VERIFIED | Unchanged. Alignment, one-click unsubscribe and spam rate stay `PLATFORM_CHECK` by design | LIVE (SPF/DKIM/DMARC `PASS`, other three `PLATFORM_CHECK`) + UNIT | An email-platform result is needed to assess alignment, unsubscribe and spam rate; DNS cannot show them |
| 1.5 | Wider blocklists | VERIFIED | Defect fixed: a non-`127.x` DNSBL answer (wildcard/hijacked resolver) is `UNAVAILABLE`, never clean | LIVE (14–18 checks, PASS) + FIXTURE (refused / non-127 answers) | None |
| 1.6 | Check again (per-fix recheck, Fixed/Not yet, score comparison) | PARTIALLY VERIFIED (FIXED needed a real DNS change) | Unchanged logic. New controlled-DNS integration test; new Playwright flow. Observation in section 6 | LIVE (real `NOT_YET`, stored in `scan_recheck_results`, restored after reload) + **FIXTURE-with-real-DB** (in-memory DNS flips DMARC `p=none`→`p=reject`: `FIXED`, score up, both outcomes persisted, regression is negative delta) + PLAYWRIGHT (MOCKED-API for the `Fixed!`/`+8` display) | A real `FIXED` against a real domain needs an authorised DNS change on a disposable domain |
| 1.7 | DNS provider instructions (GoDaddy, Cloudflare, 123 Reg, Namecheap, Route 53, Squarespace, Wix, Hostinger, Fasthosts, Shopify) | PARTIALLY VERIFIED (only Cloudflare exercised) | Fasthosts nameserver patterns widened (earlier pass) | PLAYWRIGHT: all 10 panels, each shows its own steps and none of the other nine, on a live report; + UNIT | None |
| 1.8 | Exact DNS fix records | PARTIALLY VERIFIED | Fix generator derives SPF/DMARC from the published record (keeps `ip4/mx/a`, `rua`, never downgrades DMARC) | UNIT + LIVE (email carries Type/Host/Current/New) + PLAYWRIGHT (every plan DNS value found in the delivered email) | Publishing the record needs a real domain and authorisation |
| 1.9 | MX STARTTLS, negotiated TLS version and certificate checks (port 25) | NOT IMPLEMENTED | Implemented: probe (max 3 hosts, public IPs only, never MAIL/RCPT/DATA); folded into `TLS_CERTIFICATE`. This pass: trusted-CA test seam, partial-assessment labelling | LIVE for the **blocked-port SKIPPED** path (real port 25 times out here) + FIXTURE for every other outcome (see section 3) + UNIT | A host with outbound port 25 is needed to see a real STARTTLS handshake against a real MX |
| 1.10 | Website certificate trust/expiry, HTTP→HTTPS redirect, HSTS | PARTIALLY IMPLEMENTED | Implemented probe and recommendations. This pass: a 401/403/407/429/5xx answer to the plain-HTTP request is `NOT_ASSESSED`, not "no redirect" | LIVE (progressiveparts.com: certificate PASS/trusted/70 days, redirect `NOT_ASSESSED` after a 403, HSTS PASS; shopify.com earlier) + FIXTURE (self-signed, no-redirect, no-HSTS) + UNIT | None |
| 1.12 | 30-day / persistent report links with expiry and authorisation | NOT IMPLEMENTED | Implemented: HMAC links, max 30 days, owner-only create/revoke, public read page | LIVE API (create 201, anonymous view 200 with no token/e-mail leak, other user 403, unauthenticated 401, tampered 404, revoked 410, new link after revoke 200) + FIXTURE (validly signed expired link → 410) + PLAYWRIGHT (create, expiry date shown, anonymous read-only view, ownership, tamper, revoke from the UI, recreate) | None for the 30-day behaviour. Links expire by clock (cannot wait 30 real days; expiry is FIXTURE/UNIT) |
| 1.13 | Email all fixes with exact DNS values to a developer | NOT IMPLEMENTED | Implemented: endpoint, renderer, `Reply-To`, limits 10/h per user, 3/day per recipient | LIVE + PLAYWRIGHT against the **local SMTP sink only**: validation (client and 400), ownership (403), delivery, `To`, `Reply-To`, note, and every DNS step's type/host/current/new value present in the captured message; 429 limit | Delivery through the real Brevo/Postmark relay needs your authorisation and a mailbox you control |
| 1.14 | SPF / DMARC / MTA-STS / TLS-RPT generators with SPF 10-lookup counter | NOT IMPLEMENTED | Implemented. This pass: **defect fixed** — `redirect=` is ignored and not counted when an `all` term exists | LIVE API (all four generators 200, invalid input/unknown fields 400, real nested SPF count) + UNIT (nesting, loops, duplicates, diamond, limit) + PLAYWRIGHT (SPF and the other three tabs) | None |
| 1.16 | FAQ with complete, accurate answers | PARTIAL (4 items, one inaccurate claim) | 13 complete answers; inaccurate "100% read-only" and retention claims corrected | UNIT + PLAYWRIGHT (every question opens to a non-empty answer) | None |

## 2. This pass: what was reviewed and what changed

### Defects found and fixed (genuine only)
1. **1.14 / SPF counter:** `redirect=` placed *before* `all` was counted as a DNS lookup and then ignored. RFC 7208 §6.1 ignores `redirect=` whenever `all` is present. `parseSpfTokens` now neither follows nor counts it (`spf.checker.ts`). Tests added.
2. **1.10 / redirect:** a WAF/bot challenge (403), throttle (429) or outage (5xx) on the plain-HTTP probe was reported as the warning "Plain HTTP is served without redirecting visitors to HTTPS". That is an unproven claim. It is now `NOT_ASSESSED` with the status shown. **Observed live:** progressiveparts.com previously showed a false redirect WARNING; it now shows `NOT_ASSESSED 403`.
3. **1.9/1.10 / misleading PASS:** a `TLS_CERTIFICATE` check could read as a clean PASS while mail-server STARTTLS was skipped or only partly assessed. The check status is deliberately still PASS when nothing *assessed* is wrong (otherwise every scan from a network with port 25 blocked would be a warning), but the result now says so explicitly:
   - `evidence.skippedParts` also lists "mail-server STARTTLS for N of M mail server(s) (skipped)" for partial coverage (previously only the all-skipped case).
   - The report evidence shows a **"Not assessed"** row, and the mail-server row reads **"Pass (partial: 1 of 3 assessed)"** instead of "Pass".
   - The explanation sentence always carries "Not assessed: …".
4. Nothing else needed fixing: share-link expiry, ownership, tampering and revocation behaved correctly in every check (see section 5).

### Test-only seam added
`probeMxStartTls` accepts an optional `ca` (extra trusted CA) so a loopback fixture certificate can be verified as trusted and a genuine PASS can be tested. It defaults to the system trust store and is not used in production.

## 3. MX STARTTLS test matrix (1.9, FIXTURE — loopback SMTP/TLS servers)

Real probe code against controlled servers (`probes.spec.ts`, 26 tests):

| Scenario | Expected | Result |
|---|---|---|
| Successful handshake: trusted cert, TLS 1.2/1.3, STARTTLS offered | `PASS` (only way to get PASS) | passes |
| Hostname mismatch / untrusted issuer | never PASS; `WARNING`, "not publicly trusted" | passes |
| Expired certificate (clock moved past `notAfter`) | `FAIL`, "expired" | passes |
| Certificate within 30 days of expiry | `WARNING` | passes |
| Legacy TLS 1.0/1.1 only | never PASS, never SKIPPED; `WARNING` with version, or `FAIL` "handshake failed" if this OpenSSL cannot speak TLS 1.1 | passes |
| STARTTLS not advertised | `WARNING` | passes |
| STARTTLS command refused (454) | `FAIL` | passes |
| Garbage after `220 Ready` | `FAIL` "handshake failed" | passes |
| Stalled handshake after `220 Ready` | `FAIL` "timed out", bounded < 4 s | passes |
| Blocked port (nothing listening) | `SKIPPED`, not FAIL | passes |
| No banner (egress filtered) | `SKIPPED` within the timeout (< 3 s) | passes |
| `554` policy-block banner | `SKIPPED` | passes |
| Private/loopback MX target | `SKIPPED` (SSRF guard) | passes |
| No MAIL/RCPT/DATA ever sent | verified on the transcript | passes |
| Aggregation: all skipped → `SKIPPED`; PASS+SKIPPED → never FAIL; PASS+FAIL → FAIL | | passes |

LIVE: the real port 25 from this machine is blocked, so every real probe returned `SKIPPED` ("Could not connect to port 25 (Connection timed out)") and the check did not turn into a failure. **A real successful STARTTLS handshake against a real MX has not been observed.**

## 4. Per-fix recheck with a controlled DNS change (1.6)

`scan-recheck.controlled-dns.spec.ts` (gated by `QA_DB_INTEGRATION=1`, skipped in the default run): real `MxChecker`, `SpfChecker`, `DmarcChecker`, `ScoringService`, `ScanRecheckService` and **real PostgreSQL** (a QA-labelled scan row, `correlation_id = qa-controlled-dns-recheck`, and `scan_recheck_results` rows that are kept as evidence). DNS is an in-memory resolver the test changes, so no real DNS is touched.

Sequence verified: DMARC `p=none` → recheck = `NOT_YET`, delta 0 → "customer publishes" `p=reject` → recheck = `FIXED`, `currentStatus PASS`, `newScore > previousScore`, `scoreDelta = new − previous` → both outcomes read back from the database → record removed → `NOT_YET` with a **negative** delta (a regression is not silently "fixed").

Labelled **FIXTURE** (controlled DNS, real checkers/scoring/database), not LIVE. A truly live FIXED needs an authorised disposable domain.

## 5. Reviews

**Share links (1.12).** Stateless HMAC-SHA256 token `payload.mac`; payload `{v, scanId, expiry, issuedAt}`; key derived from the server secret; constant-time comparison; max 30 days (requests above are capped, below 1 day floored); create/revoke require ownership and write access (a viewer role is refused); a link is refused while the scan is queued/running. Status codes: invalid/tampered/other-secret/garbage → 404; expired or revoked → 410. Revocation writes an `audit_logs` row and kills links issued before it; later links work. The public payload leaks neither the scan capability token nor the owner's e-mail (LIVE check). *No defect found.* Limitations: revocation is "all links for the scan" (no per-link revoke); deleting the scan makes links return 404 (row gone).

**SPF counter (1.14).** Counts include/a/mx/ptr/exists/redirect once per evaluation; follows nested includes and `redirect=`; a shared (diamond) include is counted once per evaluation, as receivers do; a duplicated include is counted twice with its nested lookups; loops (including a→b→c→a) are detected and reported; void lookups counted; evaluation stops once the limit is exceeded, so the number is then a lower bound and the UI already shows `11+`. Exactly 10 is allowed, 11 reached only through nesting is flagged. One defect fixed (section 2). The generator removes duplicate includes it is given, warns at ≥ 8 static lookups and over 10.

**Website HTTPS (1.10).** Certificate trust/expiry (FAIL for untrusted/expired, WARNING under 30 days), redirect (PASS only to `https://`; relative or `http://` target is a WARNING; 301/308 permanent preferred), HSTS (PASS only with a trusted certificate and `max-age` ≥ 15 552 000 s; missing, 0, malformed, short or untrusted-certificate HSTS are WARNING). One defect fixed (section 2). `includeSubDomains`/`preload` are reported, not required.

**`TLS_CERTIFICATE` integration (1.9/1.10).** Website and mail evidence are shown as separate labelled rows. Status rules: any website FAIL → FAIL; website/mail WARNINGs → WARNING; mail FAIL is surfaced as a WARNING (opportunistic TLS tolerates it; severity HIGH); all-skipped mail never fails and never claims a pass; nothing assessable at all → `NOT_ASSESSED`. Partial coverage is now explicit (section 2).

## 6. Observations (not changed)
- ~~Rechecking a check that was already passing returned `FIXED`.~~ Resolved in section 11 (`ALREADY_OK`).
- Steps in the fix-plan email without a DNS record show "Where: DNS (domain)" even for non-DNS checks (cosmetic).
- The dev server shares `frontend/.next` when two `next dev` processes run from the same folder; running mine from an isolated copy removed intermittent 404/500 responses. This is a local-environment issue, not a product defect.

## 7. Test results (this pass)

| Suite | Result |
|---|---|
| Backend Jest (full) | **55 suites passed, 1 skipped (the DB-gated integration test) / 437 tests passed, 1 skipped** |
| Backend controlled-DNS recheck integration (`QA_DB_INTEGRATION=1`, real PostgreSQL) | 1/1 passed |
| Backend e2e (`test/jest-e2e.json`, SMTP→local sink, Redis DB 7) | 7/7 passed |
| Backend `tsc -p tsconfig.build.json`, `nest build` | clean |
| Backend ESLint on all files changed in this pass | clean |
| Frontend Jest | **10 suites / 64 tests passed** (adds TLS evidence labelling tests) |
| Frontend `tsc --noEmit`, ESLint on changed files | clean |
| Playwright `p2-features` (4) + `p2-authenticated` (4), isolated stack | **8/8 passed**, run twice consecutively |
| `qa-audit/live-features.js progressiveparts.com` | all assertions as in section 1 |
| Frontend `next build` | Superseded: **passed in the final readiness pass** (section 11). |

## 8. Changed files (this pass)

Backend – modified: `scanner/infrastructure/checkers/spf.checker.ts`, `scanner/infrastructure/checkers/tls-certificate.checker.ts`, `scanner/infrastructure/probes/mx-starttls.probe.ts`, `scanner/infrastructure/probes/website-https.probe.ts`, plus tests `probes.spec.ts`, `spf-lookup-analysis.spec.ts`, `tls-certificate.checker.spec.ts`.
Backend – new: `scanner/application/scan-recheck.controlled-dns.spec.ts`.
Frontend – modified: `features/reports/utils/check-evidence-mapper.ts`, `tests/unit/feature-audit.test.tsx`, `tests/e2e/p2-features.spec.ts` (wait for hydration).
Frontend – new: `tests/e2e/p2-authenticated.spec.ts`.
Reports: this file, `P1_COMPLETION_REPORT.md` (addendum).
Earlier passes (see previous version of this report and `git status`): the share-link, fix-email, record-generator, MX/website probe, FAQ and related files.

## 9. Anything that still needs your authorisation or resources

1. **A host with outbound TCP 25** to see a real STARTTLS handshake (1.9). Until then only `SKIPPED` is LIVE; PASS/WARNING/FAIL are FIXTURE.
2. **An authorised disposable domain** you control, to publish a real DNS fix and watch a real `FIXED` recheck (1.6) and publication of the 1.8 records. No customer DNS was changed.
3. **Authorisation and a mailbox** for one real delivery through the Brevo/Postmark relay (1.13). Only the local SMTP sink was used; `backend/.env` points at Brevo, so every test process overrode SMTP to `127.0.0.1:2525`.
4. **An email-platform result** (or DMARC aggregate data) for alignment, one-click unsubscribe and spam rate (1.4); these cannot be derived from DNS.
5. **Approval for a migration** only if you want a dedicated `check_type` value for the new TLS parts; today they live in the existing `TLS_CERTIFICATE` check's evidence JSON.
6. **Decision** on the observations in section 6 (already-passing recheck wording, per-link revocation).

## 10. QA artefacts preserved
Users `qa-feat-*` and `qa-pw2-*`, their scans, share/audit rows and `scan_recheck_results` stay in the dev database. Logs and captured mail: `qa-audit/run/`, `qa-audit/mail/`, `qa-audit/run/live-features-final.log`.

## 11. Final production-readiness pass (2026-12-11)

Nothing was committed, no external email was sent (SMTP forced to `127.0.0.1:2525`, nothing listening; Redis DB 7), no real DNS was changed, and no QA evidence was deleted. No schema, migration, dependency or `.env` change.

### Build and test results (exact)

| Check | Command (isolated where stated) | Result |
|---|---|---|
| Backend production compile | `tsc -p tsconfig.build.json --outDir <scratch>` (not `nest build`, so the running `backend/dist` is untouched) | exit 0; `api/main.js` and `worker/main.js` emitted |
| Frontend production build | `next build` in a **scratch copy** (own `node_modules`, `NEXT_DIST_DIR=.next-prodcheck`); run twice (before and after this pass's edits) | **exit 0**, compiled, 23/23 static pages; Google Fonts reachable this time; your `frontend/.next` was never touched |
| Backend Jest | `jest --ci` | **55 suites passed, 1 skipped (DB-gated) / 441 tests passed, 1 skipped** (437 before this pass; +4 new) |
| Backend e2e | `jest --config test/jest-e2e.json` | 7/7 passed |
| Backend `tsc -p tsconfig.json --noEmit` (includes specs and e2e) | | **FAILS: 16 type errors, all in spec/e2e files** (stale mocks vs `PublicScanRecord.organisationId`, `findQueuedScansOlderThan`, mock casts). The production build excludes specs, ts-jest still runs them. Pre-existing in committed files; two of my copied test casts were fixed |
| Backend ESLint, files changed in this pass | | 3 errors, all pre-existing in `fix-plan.spec.ts` (lines 27, 83, 95); no new ones. Project-wide baseline of about 209 errors (see P1 report D) is unchanged |
| Frontend `tsc --noEmit` | | exit 0 |
| Frontend Jest | | 10 suites / 64 tests passed |
| Frontend ESLint (`src`, `tests`) | | 0 errors, 1 warning (unused `act` import in `theme-provider.test.tsx`) |
| Playwright | | **Not re-run in this pass** (needs the isolated API/worker/SMTP-sink stack). Last result 8/8 twice, before the `ALREADY_OK` UI change |
| Live scripts (`qa-audit/live-*.js`) | | Not re-run |

### Changes made in this pass
1. **`ALREADY_OK` recheck outcome (task item 6).** `scan-recheck.service.ts`: a check that **passed in the original scan** and still passes with fresh evidence returns `ALREADY_OK`; one that was WARN/FAIL/error/not-assessed and now passes stays `FIXED`; still-failing stays `NOT_YET`; no evidence or not assessable stays `UNKNOWN`.
   - API impact: `outcome` is a free `String` column, so **no migration**. Old rows keep `FIXED`. Consumers updated: `fix-plan.service.ts` (an `ALREADY_OK` recheck unlocks the step and counts as `technicallyVerified`, same as before when it was reported as `FIXED`), `frontend/src/types/public-scan.ts`, fix-wizard page message ("already passing, nothing needed fixing"), `scan-report-body.tsx` (badge "Already OK", banner "Already passing.", history mapping no longer degrades it to `UNKNOWN`).
   - Tests: new `scan-recheck.service.spec.ts` (ALREADY_OK, persisted) and `fix-plan.spec.ts` (unlock) cases. The frontend display is verified by type-check and production build only; there is no unit or Playwright test for it yet.
   - **Deploy note:** API clients that switch on `FIXED | NOT_YET | UNKNOWN` need to handle the new value.
2. **TLS partial coverage (task item 7).** `tls-certificate.checker.ts`: website sub-checks that were `NOT_ASSESSED` (certificate, HTTP-to-HTTPS redirect, HSTS; e.g. a 403 on the plain-HTTP probe) were not listed anywhere; they are now in `evidence.skippedParts` as "... (not assessed)", and `evidence.coverage` is `FULL` or `PARTIAL`. Two tests added.
3. `.gitignore`: added `qa-audit/sessions/` (see risk R1).

### Review findings (security, errors, authorisation, SSRF, rate limits, secrets)
- **Share links (item 4): no defect.** HMAC-SHA256, constant-time compare, 600-char cap, payload validated; max 30 days; invalid/tampered 404, expired or revoked 410; create/revoke need workspace write access and report access; revoke is an `audit_logs` row and kills links issued before it; nothing purges `audit_logs`, so a revoked link cannot come back; public endpoint is rate limited (60/min/IP, fails closed with 503 in production if Redis is down) and exposes no scan capability token or owner email. The signing key comes from `IP_HASH_SECRET`, which `resolveIpHashSecret` refuses to default or shorten in production, so **links are forgeable if production runs with the development default**. Limitations: revocation is all-or-nothing per scan; `req.ip` relies on `trust proxy = 1` being correct behind your proxy.
- **Email-fix delivery (item 5): no defect.** Authenticated, CSRF-guarded, strict scan-owner check (404/403) before anything is sent; `To` validated by `@IsEmail`; `Reply-To` is the signed-in user's stored address (not client input); subject and display name stripped of CR/LF; every HTML value escaped; limits 10/hour/user and 3/day/user-recipient pair, fail closed in production if Redis is down; audit row stores the recipient domain only. Residual risk R3: the free-text note (1000 chars) goes out from the platform sender; accounts are cheap (magic link), so a per-day global or per-new-account cap is worth considering. Cosmetic: "Where: DNS (domain)" appears on non-DNS steps.
- **SSRF (website and MX probes): no defect.** Hostnames only (IP literals rejected), one resolution, every address checked with the SSRF guard, connection made to the validated IP, redirects never followed, MX probe capped at 3 hosts and never sends MAIL/RCPT/DATA. The only new option, `ca`, is a test seam not used in production paths.
- **Secrets:** no secret in any changed source or in these reports. `backend/.env` is git-ignored and holds a real SMTP relay credential.
- **Database (item 8):** no change under `backend/prisma`, no migration, no `package.json` or lockfile change. **Processes:** one API (:3000, `dist/api/main`), one worker, one `next dev` (:3001); no duplicates; nothing of mine left running (3100, 3101 and 2525 free). Your running API still serves the **previous** `dist`; it needs a rebuild and restart to pick up `ALREADY_OK`.

### Remaining risks
- **R1 (security hygiene).** 38 files in `qa-audit/sessions/` (live `ehp_access`/`ehp_refresh` cookies and CSRF tokens) and 162 `qa-audit/mail/*.eml` (magic links) are **already tracked in git history**. They belong to local `qa-*` users, but: revoke those sessions or delete the `qa-*` users once the evidence is archived, and run `git rm --cached` if you want them out of future commits (not done; it needs your decision, and history would remain).
- **R2.** `TLS_CERTIFICATE` is `PASS` when nothing that was *assessed* is wrong, even with part of the check skipped (typically mail-server STARTTLS from a network with port 25 blocked). It is never described as a full pass (explanation, "Not assessed" row, "Pass (partial: n of m)", `coverage: PARTIAL`), but the status itself is not downgraded because a `WARNING` would penalise every scan from such a network. Decision for you: keep, or add a distinct partial status (UI and scoring change).
- **R3.** See email-fix note above.
- **R4.** 16 spec/e2e type errors (not in the build) and the ESLint baseline are unresolved, so a CI step that type-checks specs or lints the whole project would fail.
- **R5.** Production configuration was not exercised: it needs a real `IP_HASH_SECRET` (32+ characters), a shared Redis, a CAPTCHA decision (currently disabled with a warning) and a real SMTP/Postmark relay.

### Status summary

| Level | Items |
|---|---|
| **Implemented** | 1.1-1.14 and 1.16 as listed in section 1; `ALREADY_OK` outcome; explicit not-assessed website parts and `coverage` flag |
| **Locally verified** (real PostgreSQL, Redis, API, worker, scratch production builds) | Backend and frontend production builds; all Jest suites above; backend e2e; share-link and fix-email live API checks from the earlier pass |
| **Fixture verified** | MX STARTTLS PASS/WARNING/FAIL/expired/legacy-TLS/timeout; website self-signed, no redirect, no HSTS; expired share link; FIXED recheck with controlled DNS against real PostgreSQL |
| **Externally verified** | Real public DNS/HTTP scan of progressiveparts.com and shopify.com only. Nothing else has been verified outside this machine |
| **Still pending** | Outbound port 25 (real STARTTLS), authorised disposable domain (real FIXED, record publication), real relay delivery to an owned mailbox, platform data for alignment/unsubscribe/spam rate, Playwright re-run, Slack/Teams, inbound DMARC provider, R1-R5 |

**Verdict:** the production build, type check, unit and e2e gates **pass**, and no security defect was found in the reviewed areas. I am **not declaring production readiness**: external verification (above) is pending, R1 needs action, and production configuration (R5) has not been exercised.


## 12. Real email infrastructure pass (2026-12-11)

Nothing committed, no purchase, no DNS change, no domain, no external email sent. Slack and Microsoft Teams untouched (**Deferred**). No schema, migration or `.env` change.

### 12.1 Outbound TCP 25 (feature 1.9): **BLOCKED (external)**

Diagnostic (Windows 11, Wi-Fi, ISP `AS45916 Gujarat Telelink`, public IP not recorded):

| Test | Result |
|---|---|
| TCP 25 to MX of gmail.com, outlook.com, yahoo.com, zoho.com, proton.me, icloud.com (`Test-NetConnection` and Node) | **All time out** (no RST: packets silently dropped) |
| Real probe `scripts/mx-starttls-diagnose.js` (gmail ×3, outlook) | 4/4 hosts `SKIPPED`, 0 handshakes |
| TCP 587/465/2525 to Brevo and Gmail submission; 443 to 1.1.1.1 | open (so DNS, routing and general outbound work) |
| `smtp.gmail.com:25` | connects (220 banner). Same process, same port: **this is not a local block** |
| ICMP/tracert to the Gmail MX | reaches it in 5 hops (hop 4 silent); only TCP 25 is dropped |
| Windows Firewall | 3 profiles on, default outbound allow, **0 outbound block rules**; Defender only |
| VPN | ExpressVPN installed, no VPN adapter up; no WinHTTP proxy |
| IPv6 | no route (not relevant) |

**Root cause:** upstream filtering of outbound TCP 25 by the ISP/home network (selective by destination). Nothing on this PC blocks it, and no code change can open it. Router-level filtering cannot be ruled out without its admin page; ISP-level is the most likely cause.
**Needs from you:** ask the ISP to unblock outbound port 25 (or a business plan/static IP), or run the probe from a network that allows it. A free option prepared but **not executed** (running it publishes the repo to a third party, needs your approval): run `backend/scripts/mx-starttls-diagnose.js` from a GitHub-hosted runner or Codespace; whether those allow outbound 25 is unverified.
**Status:** implemented and fixture-verified (section 3); live path = SKIPPED only. **A real STARTTLS handshake has not been observed. Do not call 1.9 live-verified.** The script exits 0 only after a real handshake, 3 when everything is skipped.

### 12.2 Inbound DMARC email (no domain)

Implemented (reuses the existing parser, storage, BullMQ job and sender identification):
`reporter MTA → MX → Cloudflare Email Worker → HTTPS POST /api/dmarc-inbound/email → raw .eml stored → PROCESS_IMPORT job → existing parser → PostgreSQL → existing reports UI`.
- API: `DmarcService.uploadInboundEmail`, route `POST /dmarc-inbound/email` (202). Constant-time shared secret; recipient must be an issued reporting address under `DMARC_INBOUND_DOMAIN` (unknown → 404, no DB lookup for malformed); body must look like RFC 5322; 10 MiB cap (413); identical bytes → `DUPLICATE` (retry safe); job id `dmarc-import-<id>` (idempotent). XXE/ZIP-bomb/traversal protection is the pre-existing parser's.
- `infra/cloudflare-email-worker/` (worker.js, wrangler.toml, README): forwards raw MIME, maps 404→reject, 400/413→reject, others→temporary failure. **Never deployed or run on Cloudflare.**
- Test generators/scripts: `backend/scripts/generate-dmarc-eml.js` (realistic gzip/zip/xml report emails), `backend/scripts/dmarc-inbound-e2e.js`.

Cloudflare answers (from documentation knowledge; I did not re-fetch the live pages): a **domain is mandatory** (zone on Cloudflare, free plan suffices; subdomain delegation to a zone is possible); a **public HTTPS endpoint is required** (free `cloudflared` tunnel works for dev); Workers can stream raw MIME to HTTPS; Email Routing max message 25 MiB (we cap 10). Reporters also need `rua=mailto:<address>` and, for an external receiving domain, `<reported>._report._dmarc.<receiving domain>` authorisation (RFC 7489 §7.1).
**Real internet reception is NOT possible with current resources** (no domain, no receiving MX). Status: **Implemented, Locally verified, Fixture verified. Not Externally verified. Blocked on domain ownership.**

Local verification (isolated API :3100 + worker + real PostgreSQL + Redis DB 7, SMTP forced to a loopback sink): `dmarc-inbound-e2e.js` **20/20** — missing secret 400, wrong secret 401, unknown/foreign recipient 404, no recipient 400, non-MIME 400, >10 MiB 413, 7 messages (gzip/zip/xml) accepted and PROCESSED, redelivery DUPLICATE, XXE and 40 MB gzip bomb FAILED safely (`INVALID_REPORT`, no leak), 8 reports and 3 senders persisted, source `INBOUND_EMAIL`. Existing `qa-audit/live-dmarc.js` also passes (XML/GZIP/ZIP/EML processed; DTD, traversal, wrong domain, junk, bomb failed safely).

### 12.3 Brevo outgoing mail
`transporter.verify()` against the configured relay: **connect + TLS + AUTH accepted** (credentials not printed; `backend/.env` is git-ignored). This proves SMTP configuration only. **No message was sent**; SMTP acceptance is not inbox delivery. For one real test email I need the recipient Gmail address and your explicit "send" confirmation.
Test safety added: `SmtpEmailAdapter.assertTestSafe` refuses non-loopback SMTP when `NODE_ENV=test` (override `ALLOW_EXTERNAL_SMTP_IN_TESTS=true`), and `backend/test/jest-env-safety.js` (jest + e2e `setupFiles`) pins SMTP to `127.0.0.1:2525`. The guard immediately caught 5 existing tests that were booting the full app with the Brevo `.env`.

### 12.4 Gaps closed
- **16 spec/e2e TypeScript errors: fixed** (stale mocks only; no production change). `tsc -p tsconfig.json --noEmit` is now clean.
- Frontend `ALREADY_OK`: new `tests/unit/recheck-already-ok.test.ts` (badge "Already OK", banner "Already passing.", history restore, UNKNOWN mapping; helpers now exported) and a Playwright test (MOCKED API response, LIVE page).
- TLS partial coverage: previously unit-verified; unchanged. Fix-wizard message for `ALREADY_OK` is verified by type-check/build only.

### 12.5 Results (this pass)
| Check | Result |
|---|---|
| Backend `tsc -p tsconfig.json --noEmit` (incl. specs/e2e) | clean |
| Backend production compile (`tsc -p tsconfig.build.json` to scratch dir) | ok (api + worker emitted) |
| Backend Jest | **57 suites passed, 1 skipped / 459 tests passed, 1 skipped** |
| Backend e2e | 7/7 |
| Controlled-DNS integration (`QA_DB_INTEGRATION=1`, real PostgreSQL) | 1/1 |
| Backend ESLint on touched dirs | new files clean; remaining errors are pre-existing (≈172 prettier, parser `any`) |
| Frontend `tsc`, ESLint | clean (1 pre-existing warning) |
| Frontend Jest | 11 suites / 68 tests |
| Frontend `next build` (`NEXT_DIST_DIR=.next-prodcheck`, your `.next` untouched) | exit 0 |
| Playwright `p2-features` + `p2-authenticated` (isolated :3101/:3100, mail to a scratch sink) | **9/9** |
| Live QA `live-dmarc.js` | pass (see 12.2) |
Isolated processes I started were stopped; your :3000/:3001 were never touched. Scratch dirs removed.

### 12.6 Security cleanup findings (nothing deleted or rewritten)
- Still tracked in git: **38 `qa-audit/sessions/*` (live cookies/CSRF) and 162 `qa-audit/mail/*.eml`** (+30 untracked). Safe steps, for your approval: (1) revoke/delete the `qa-*` users or their sessions in the dev DB; (2) archive the folders elsewhere; (3) `git rm -r --cached qa-audit/sessions qa-audit/mail` and add `qa-audit/mail/` to `.gitignore` (sessions already ignored); (4) history rewrite only if the repo was ever shared. `qa-audit/lib.js` and the p2 spec now honour `QA_MAIL_DIR` so new runs need not write into the repo.
- `IP_HASH_SECRET` is **not set** in `backend/.env` (development default in use). Share-link signing depends on it; production must set a 32+ char random value.
- `backend/storage/artifacts/dmarc/…` holds QA report files from my runs (kept as evidence).

### 12.7 Status by level
| Level | Items |
|---|---|
| Implemented | raw-MIME DMARC intake + Worker, generators, SMTP test guard, `mx-starttls-diagnose.js` |
| Locally verified | inbound pipeline 20/20, live-dmarc, builds, Jest/e2e/Playwright, Brevo `verify()` |
| Fixture verified | MX STARTTLS outcomes; controlled-DNS FIXED |
| Live verified | MX blocked-port `SKIPPED` path only |
| Externally verified | public DNS/HTTP scans only. **No real MX handshake, no real inbound email, no inbox delivery** |
| Blocked | real MX STARTTLS (ISP port 25), real inbound DMARC (no domain), real Gmail delivery (needs address + approval) |
| Deferred | Slack, Microsoft Teams, payments |
