# Frontend Functional Audit: Admin & User Panels (DomainPulse)

**Audit date:** 11 December 2026
**Scope:** The whole Next.js frontend (`frontend/src/app`) and its integration with the live NestJS API, worker, PostgreSQL and Redis.
**Type:** Audit only. No application source code, configuration, API contract or database schema was changed. Nothing was committed or pushed.

---

## 0. How this audit was performed

| Layer | What was done | Real or mocked |
|---|---|---|
| Architecture discovery | Graphify knowledge-graph queries, then direct reading of the routes, components, API client and backend controllers/DTOs. Three parallel static traces mapped every page's API calls to backend routes and DTOs. | Static |
| Static gates | `npm run typecheck`, `npm run lint`, `npm test` (Jest). A production `next build` was run on a scratch copy of the frontend so the running dev server was not touched. | Static |
| Route crawl | A Playwright crawler visited all 25 routes as 8 identities: anonymous, workspace OWNER, ADMIN, MEMBER, VIEWER, an outsider, a brand-new user and a platform ADMIN. That was 80 desktop page loads at 1440×900, plus 34 mobile loads at 390×844. For each load it recorded redirects, console and page errors, failed API calls, visible controls and horizontal overflow, and took screenshots. | **Real API** |
| Interactive flows | Playwright clicked real buttons and submitted real forms on the live dev frontend (`:3001`). Browser API calls were rewritten from `:3000` to a second instance of the same API build on `:3100`. That instance uses the same database, Redis and worker, but its SMTP was pointed at a local capture sink, so no customer-facing email was sent. | **Real API, live worker** |
| Existing e2e specs | `p2-features.spec.ts` and `public-scan.spec.ts` were run against `:3001`. | Real |
| Existing mocked tests | The unit tests and the `MOCKED` steps inside `p2-authenticated.spec.ts` are reported separately and were **not** counted as functional proof. | Mocked |

**Test identities.** These are isolated QA accounts (`qa-*@example.com`) in the workspace "PW Client 1796972617719", which has all four workspace roles, plus an outsider account in a different workspace. A QA platform admin (`qa-fe-audit-padmin@example.com`) was created by allow-listing it on the isolated API instance only.

**Constraints that limited testing:**
- The shared BullMQ worker sends invitation and alert emails through the real Brevo SMTP relay. Flows that would send real email through the worker (send invitation, test alert, webhooks) were **not submitted** and are marked NOT TESTED or BLOCKED.
- The magic-link IP limit (15 per hour) was reached during the audit. It is a working security control and was not bypassed. As a result, alert acknowledge/resolve, which needed one more sign-in, could not be run in the audit window.
- Twice, the test harness changed the owner's active workspace (once by creating a client workspace, once through the workspace switcher). The runs affected were repeated after reactivating the workspace, and only the clean results are reported. The side effect itself exposed BUG-05.

---

## 1. Executive summary

**114 features** were inventoried across 25 routes.

| Status | Count |
|---|---|
| WORKING | 59 |
| PARTIALLY WORKING | 19 |
| NOT WORKING | 8 |
| UI ONLY | 1 |
| NOT IMPLEMENTED | 7 |
| BLOCKED | 2 |
| NOT TESTED | 18 |

**Bugs:** 0 × P0, 4 × P1, 11 × P2, 12 × P3 (section 9). There are also 9 code-only observations that were not reproduced at runtime (section 9.5).

**Headline findings**

1. **Workspace collaboration breaks down after the list views.** Workspaces are shared at the list level, but several features are still keyed to the individual user:
   - Monitoring and lookalikes are scoped to the user who enabled them (BUG-02).
   - The Fix Wizard returns 403 to every teammate, including workspace ADMINs (BUG-03).
2. **Scans started from inside the dashboard are lost.** "Scan Now", the row "Scan" button and the Overview quick scan create unlinked public scans. These never appear in Scan History and never update the domain's score (BUG-04).
3. **Sign out does not sign the user out** once the 15-minute access token has expired. The user is silently signed back in (BUG-01).
4. **Several role-gating mismatches.** The UI shows controls that the backend rejects: MEMBER "Remove domain", VIEWER "Share link", and the ADMIN role select (BUG-06, BUG-07, BUG-14).
5. **The core flows work end to end against the live stack:**
   - Public scan through the worker.
   - OTP and magic-link sign-in.
   - Domain add.
   - DMARC upload → worker processing → sender decisions.
   - Fix Wizard steps, DNS verify and "email fixes".
   - Share link create → anonymous view → revoke.
   - All seven admin pages.
6. **The build is healthy.** Typecheck and lint are clean, all 68 unit tests pass, and the production build succeeds (28 routes).

---

## 2. Route inventory

### 2.1 Public, marketing and auth routes
| Route | Purpose | Guard |
|---|---|---|
| `/` | Landing page, public scanner, FAQ, example report | Public |
| `/how-scoring-works` | Scoring weights explainer | Public |
| `/tools/record-generators` | SPF / DMARC / MTA-STS / TLS-RPT generators | Public |
| `/login` | Google OAuth, email magic link and 6-digit OTP | Public; redirects signed-in users to `/dashboard` |
| `/invite?token=` | Accept a workspace invitation | Public; needs sign-in to accept |
| `/scans/[scanId]` | Public scan progress | Capability token (localStorage) |
| `/scans/[scanId]/report` | Public scan report | Capability token |
| `/shared/[token]` | Read-only shared report | Share token |
| `*` | 404 page | Public |

### 2.2 User dashboard routes (client guard in `DashboardShell`)
| Route | Purpose |
|---|---|
| `/dashboard` | Workspace overview: KPIs, quick scan, recent scans |
| `/dashboard/domains` | Managed domains: list, add, remove, scan |
| `/dashboard/domains/[domainId]` | Domain detail with tabs Overview (metadata, verification, findings, monitoring), DMARC Reports, History (lookalikes, change history), Alerts |
| `/dashboard/scans` | Scan history: filters, compare, link, delete |
| `/dashboard/scans/[scanId]` | Authenticated scan report: fixes, recheck, share, print |
| `/dashboard/fix-wizard/[scanId]` | Guided Fix Wizard |
| `/dashboard/clients` | Client workspaces |
| `/dashboard/workspaces/[workspaceId]/team` | Members, roles, invitations |
| `/dashboard/notifications` | Alerts feed, email delivery history |
| `/dashboard/settings` | Profile, sessions, notification preferences, deactivate account |

There are **no** separate Profile or FAQ routes. Profile is part of Settings, and the FAQ is an in-page section of `/`. No navigation link points to a non-existent route.

### 2.3 Platform admin routes (client guard in `AdminShell`: `platformRole === 'ADMIN'`; server guard `PlatformRoleGuard`)
| Route | Purpose |
|---|---|
| `/admin` | Platform overview: KPIs with a 24h/7d/30d/All window, latest scans, latest audit events |
| `/admin/users` | Users & platform roles: search, filter, inspect, force sign-out |
| `/admin/scans` | All scans: search, scope/status filters, detail drawer |
| `/admin/monitoring` | Monitored domains, failing-only filter, recent alerts |
| `/admin/abuse` | Abuse signals: 24h/7d window, top IP hashes and domains, security events |
| `/admin/audit-logs` | Audit log: search, action and entity filters, diff view |
| `/admin/system` | Queue health, failed jobs, worker ping |

### 2.4 Access verified at runtime
| Identity | `/dashboard/*` | `/admin/*` | `/admin/*` API |
|---|---|---|---|
| Anonymous | → `/login` | → `/login` | 401 |
| USER (OWNER, ADMIN, MEMBER, VIEWER, outsider) | Allowed | → `/dashboard` | **403** (verified) |
| Platform ADMIN | Allowed | Allowed | 200 |
| Outsider on another workspace's domain, scan or team | "Managed domain not found" (404), "You do not have access to this scan" (403), "Could not load workspace members" | — | 404/403 (verified) |

---

## 3. Feature-by-feature audit results

Legend: **W** WORKING · **PW** PARTIALLY WORKING · **NW** NOT WORKING · **UI** UI ONLY · **NI** NOT IMPLEMENTED · **B** BLOCKED · **NT** NOT TESTED. "Evidence" names the runtime check (live API unless stated).

### 3.1 Public and marketing (12)
| ID | Feature | Status | Evidence / notes |
|---|---|---|---|
| P1 | Landing page renders | W | Crawl: no page errors on desktop or mobile; e2e "landing page renders" passed |
| P2 | Public scan: form → progress → report | W | Live: `example.com` → `POST /public/scans` 202 → polling → report "A · 95/100, 9 of 13 checks assessed" |
| P3 | Domain input validation | W | Invalid text gives "Enter a valid public domain name"; a URL such as `https://Example.COM/path` is rejected with "Enter a bare domain only" (BUG-25 UX note); `Example.COM` is accepted |
| P4 | FAQ accordion | W | e2e "every question opens to a non-empty answer" passed |
| P5 | How scoring works | W | Renders. Static check: weights match backend `CHECK_WEIGHT_TABLE` |
| P6 | SPF / DMARC / MTA-STS / TLS-RPT generators | W | Two e2e generator tests passed (real `POST /tools/records/*`) |
| P7 | DKIM generator | NI | No tab or endpoint |
| P8 | Public report opened without a capability token | W | Clear "Scan Access Token Missing or Expired" message |
| P9 | Shared report link: valid / invalid / revoked | W | Live: create → anonymous view → revoke → "This report link is no longer available"; e2e invalid-token test passed |
| P10 | 404 page | W | Branded 404 page with recovery links |
| P11 | "Save & Claim to Workspace" from a public report | NT | Not exercised end to end |
| P12 | Print / PDF | NT | Calls `window.print()` only; there is no server-side export |

### 3.2 Authentication (14)
| ID | Feature | Status | Evidence / notes |
|---|---|---|---|
| A1 | Email + OTP sign-in through the UI | W | Live: "Continue with Email" → 202 → code from mail sink → lands on `/dashboard` (new user gets a personal workspace) |
| A2 | Wrong OTP | W | Generic "Invalid or expired code or sign-in link." |
| A3 | Magic-link URL sign-in (`/login?token=`) | W | Live: one `POST /auth/verify` 200 → `/dashboard`. The suspected StrictMode double-consume was **not reproduced** |
| A4 | Non-enumerating response | W | "If your email address is eligible, a sign-in link and code have been sent." |
| A5 | Sign-in rate limiting | W | Live: 429 "Too many sign-in requests" after 15 requests per IP per hour |
| A6 | Google OAuth | B | External Google consent screen; not available to automation |
| A7 | CAPTCHA (when `CAPTCHA_ENABLED`) | NI | Backend supports it, but the UI has no widget (static) |
| A8 | Route protection for anonymous users | W | `/dashboard*` and `/admin*` redirect to `/login` |
| A9 | Signed-in user visiting `/login` | W | Redirected to `/dashboard` |
| A10 | Sign out (fresh session) | W | `POST /auth/logout` 200 → `/login`; revisiting `/dashboard` → `/login` |
| A11 | Sign out after the access token expires | **NW** | **BUG-01** |
| A12 | Invite page: missing or invalid token | W | "Invitation missing" / "Invitation not found." |
| A13 | Accept a valid invitation | NT | Creating an invitation sends real email through the shared worker; not submitted |
| A14 | Pending-invite token cleanup | PW | **BUG-21**: a bogus token is persisted and re-sent on later pages |

### 3.3 Layout and navigation (5)
| ID | Feature | Status | Evidence / notes |
|---|---|---|---|
| L1 | Sidebar links (Overview, Scans, Managed Domains, Clients, Alerts, Settings, Public Scanner) | W | All routes exist and load for every role |
| L2 | Workspace switcher | W | `POST /workspaces/:id/activate`; all data reloads for the new workspace |
| L3 | Admin console link and client admin guard | W | Hidden for USER; USER visiting `/admin` → `/dashboard` |
| L4 | Dark-mode toggle | NT | Not clicked in the browser (unit test `theme-provider` passes, mocked DOM) |
| L5 | Responsive layout (390 px) | PW | 33 of 34 pages have no horizontal overflow. Domain detail overflows by 89–95 px (**BUG-18**) |

### 3.4 Dashboard overview (4)
| ID | Feature | Status | Evidence / notes |
|---|---|---|---|
| O1 | KPI cards (domains, average score, claimed scans, pending alerts) | PW | Render correctly. "Pending Alerts" counts *delivery* status (**BUG-11**). "Claimed Scans" misses unlinked scans (BUG-04) |
| O2 | Recent scans table, View Report, Fix Wizard | PW | Links work. The status column shows the scan *job* status as a security badge (PARTIAL → "WARN") (**BUG-10**) |
| O3 | Quick scan | PW | Starts a scan, but it is a public scan that is not linked to the workspace (BUG-04) |
| O4 | Charts | NI | No charts on the overview. Sparklines exist only in the domains list; the History tab says a chart needs at least 2 scans |

### 3.5 Managed domains and domain detail (24)
| ID | Feature | Status | Evidence / notes |
|---|---|---|---|
| D1 | Domains list and pagination | W | `GET /domains` 200 for all roles |
| D2 | Add domain (and duplicate handling) | W | Live: `POST /domains` 201; duplicate → 409 "…is already managed in your account." shown |
| D3 | Remove domain (OWNER/ADMIN) | NT | Run interrupted before this step |
| D4 | Remove domain shown to MEMBER | **NW** | **BUG-06**: button visible; API returns 403 |
| D5 | Row "Scan" | PW | BUG-04 |
| D6 | Domain detail load | W | All four tabs load for workspace members |
| D7 | Domain in a non-active or foreign workspace | PW | **BUG-05** and **BUG-19** |
| D8 | Provider metadata save | NT | Run interrupted. Static: a cleared field is never sent, so it can't be cleared |
| D9 | Ownership verification state display | W | "Ownership verified via live DNS TXT lookup… Status: VERIFIED" |
| D10 | Generate / regenerate challenge, verify now | NT | Run interrupted |
| D11 | "Scan Now" | PW | Live: navigates to `/scans/4b37…` and the report renders, but the scan is **not** in history and the domain's `currentScore` stays `null` (BUG-04) |
| D12 | Monitoring status and "Check Now" (for the user who enabled it) | W | Live: `POST …/monitoring/run-now` 202; "Check started. This page updates automatically" |
| D13 | Pause / resume / update schedule / disable / preflight | NT | Not reached in this run (the existing p1 e2e covers them but was not re-run). The schedule options 6/12/24/72/168 h render correctly |
| D14 | Monitoring seen by other workspace members | **NW** | **BUG-02** |
| D15 | Findings list status mapping | PW | **BUG-09**: `ASSESSMENT_UNAVAILABLE` rendered as **WARN** |
| D16 | Lookalike watch | PW | 200 for the user who enabled monitoring, **404 for every teammate** (BUG-02) |
| D17 | History tab (change history, timeline) | W | For the user who enabled monitoring |
| D18 | DMARC aggregate upload | W | Live: `POST …/dmarc/reports/upload` 201 → worker → import `PROCESSED` within about 1 s → 2 senders identified |
| D19 | DMARC invalid file | W | 400 → "Unsupported report format. Upload XML, GZIP, ZIP or EML." |
| D20 | Sender decisions ("This is mine" / Reset) | W | Live: `PATCH …/senders/:id/status` 200 twice |
| D21 | Readiness and DMARC setup helper | PW | Works for OWNER. VIEWER gets `GET …/dmarc/setup` 403 and the helper silently disappears (BUG-23) |
| D22 | Parsed DMARC report list (`GET …/dmarc/reports`) | NI | Backend route exists; there is no UI |
| D23 | Domain Alerts tab | PW | Read-only, no actions; a failed load shows "No alerts" (static) |
| D24 | Real email testing | NI | No UI and no backend module, although it is in the product scope |

### 3.6 Scan history (6)
| ID | Feature | Status | Evidence / notes |
|---|---|---|---|
| S1 | History list | PW | Lists workspace-linked and monitor scans only. Dashboard-started scans are missing (BUG-04) |
| S2 | Filters (status, grade, domain, page size) | W | Live: `status=COMPLETE`, `grade=A`, `domain=pw-` and `limit=20` all 200 with correct results. The status filter has no QUEUED/RUNNING option (BUG-26) |
| S3 | Compare two scans | W | Live: `GET /scans/compare?baselineScanId&targetScanId` 200 and the drawer renders (owner's own scans). Static: teammates' scans → 403 (BUG-03 family) |
| S4 | Delete scan | NT | Not exercised |
| S5 | Link scan to domain | **NW** | The button only appears for scans with `domainId == null`, and the list never returns such scans (static, plus runtime evidence from BUG-04) |
| S6 | Status badge | PW | BUG-10 |

### 3.7 Authenticated scan report (7)
| ID | Feature | Status | Evidence / notes |
|---|---|---|---|
| R1 | Report render; FAIL / WARN / PASS / NOT ASSESSED distinguished | W | DKIM shown as "NOT ASSESSED", SPF as "FAIL 0/16", with "Needs attention (10) / Passed (3) / All (13)" |
| R2 | "Check again" (per-check recheck) | W | Live: `POST …/recheck-check` 200, outcome NOT_YET |
| R3 | Custom DKIM selector | NT | — |
| R4 | Share link create, copy and revoke | W | Live: 201 → anonymous view OK → `DELETE` 200 → link dead |
| R5 | Share link shown to VIEWER | PW | **BUG-14**: 403 "Your workspace role cannot perform this operation." (handled, but the control shouldn't be shown) |
| R6 | Copy Fixes | NT | Clipboard not verified |
| R7 | Teammate access to a workspace report | W | ADMIN, MEMBER and VIEWER: `GET /scans/:id/report` 200 |

### 3.8 Fix Wizard (7)
| ID | Feature | Status | Evidence / notes |
|---|---|---|---|
| F1 | Load or auto-create the plan (scan owner) | W | `GET /fix-plans/by-scan` 404 → `POST /fix-plans/from-scan` → 200 |
| F2 | Mark as Applied / Undo | W | Live: `PATCH …/steps/:id` 200; button changes to "Confirmed (Undo)" |
| F3 | Verify with DNS | W | Live: 200 → "The DNS change is not visible yet." |
| F4 | Email fixes to a developer | W | Live: 200, and the email was captured in the local sink ("DNS fixes needed for …") |
| F5 | Run Verification Rescan | NT | Starts a public scan (subject to BUG-04) |
| F6 | Fix Wizard for workspace teammates | **NW** | **BUG-03** |
| F7 | No-access state | PW | Shows the error, but also "0/0 confirmed" and an active "Run Verification Rescan" (BUG-19) |

### 3.9 Clients, workspaces and team (10)
| ID | Feature | Status | Evidence / notes |
|---|---|---|---|
| W1 | Client list with metrics | PW | "Average score —" while the overview shows 40/100 for the same workspace (BUG-22) |
| W2 | Create client workspace | W | Live: `POST /workspaces` 201. It **auto-activates** the new workspace (see BUG-05) |
| W3 | Members list (OWNER/ADMIN) | W | — |
| W4 | Change member role, with confirmation | W | Live: MEMBER → VIEWER → MEMBER, `PATCH` 200 ×2, "Member role updated to VIEWER." (QA data restored) |
| W5 | Role select seen by a workspace ADMIN on ADMIN rows | **NW** | **BUG-07** |
| W6 | Invite form validation | W | The browser blocks `not-an-email`; no request is sent |
| W7 | Send invitation | NT | Would send real email through the shared worker |
| W8 | Revoke invitation | NT | — |
| W9 | Team page for MEMBER / VIEWER / outsider | PW | Generic "Could not load workspace members." instead of a permission message (BUG-20) |
| W10 | Rename/delete workspace, remove member, leave or transfer ownership | NI | The backend has rename, delete and remove-member routes; none are reachable from the UI |

### 3.10 Notifications and alerts (4)
| ID | Feature | Status | Evidence / notes |
|---|---|---|---|
| N1 | Alerts feed with status and severity filters | W | API 200, empty state shown. The "All Alert Statuses" filter actually filters delivery status (BUG-26) |
| N2 | Email Delivery History tab | W | `GET /notifications/delivery-logs` 200 |
| N3 | Acknowledge / Resolve / Dismiss | NT | Needs a user with open alerts; the sign-in rate limit was reached (see section 0). Static: endpoints and DTOs match |
| N4 | Send test alert | NT | Sends through the shared worker |

### 3.11 Settings and profile (9)
| ID | Feature | Status | Evidence / notes |
|---|---|---|---|
| ST1 | Profile save (name, company) | W | Live: `PATCH /users/me` 200; persisted and shown after reload |
| ST2 | Clear a profile field | **NW** | **BUG-08** |
| ST3 | Sessions list | W | Current session shown with its creation time |
| ST4 | Revoke one session / revoke others | NT | — (admin force sign-out was verified separately) |
| ST5 | Notification preference toggles (autosave) | W | Live: toggling "Weekly Posture Digest" sends `PATCH /notifications/preferences` 200 (restored afterwards) |
| ST6 | "Daily Monitoring Summary" toggle | UI | **BUG-15**: saved, but no job ever reads it |
| ST7 | Slack and Teams webhooks (save and test) | B | Needs external webhook endpoints |
| ST8 | Deactivate account | NT | Destructive |
| ST9 | Preferences for a user whose *active* workspace role is VIEWER | PW | **BUG-13**: the Notification Preferences section is not rendered |

### 3.12 Platform admin (12)
| ID | Feature | Status | Evidence / notes |
|---|---|---|---|
| AD1 | Admin access control (client and server) | W | USER → `/dashboard` and API 403; anonymous → `/login` |
| AD2 | Overview KPIs and 24h/7d/30d/All window | W | `GET /admin/overview?window=…` 200 ×3 |
| AD3 | "All N platform scans" link | **NW** | **BUG-16**: goes to `/admin/abuse` |
| AD4 | Users list, search and role filter | W | `GET /admin/users?search=` 200 |
| AD5 | Inspect user (sessions, domains) | W | `GET /admin/users/:id` 200 |
| AD6 | Force Sign-Out | W | Live: `revoke-sessions` 200; the target user's `/auth/me` → 401. No confirmation step (BUG-17) |
| AD7 | Change platform role | NI | **BUG-12**: `PATCH /admin/users/:id/role` exists but no UI calls it |
| AD8 | Scans list, filters and detail drawer | W | Status filter 200; drawer `GET /admin/scans/:id` 200 |
| AD9 | Audit logs with action/entity filters | W | `action=admin.organisation_viewed` 200 |
| AD10 | Monitoring overview, "failing only" | W | `failingOnly=true` 200 (read-only page; no pause or retry actions) |
| AD11 | Abuse 24h/7d | W | `windowHours=24` and `168` 200 |
| AD12 | System queues, failed jobs, Send Worker Ping | W | `POST /diagnostics/ping` 202 |

---

## 4. Broken buttons, forms and components

| Page | Control | Problem | Bug |
|---|---|---|---|
| Sidebar / admin shell | Sign out | Does nothing once the access token has expired | BUG-01 |
| Domain detail (teammates) | Enable Monitoring / monitoring panel | Shows "INACTIVE" and offers Enable for a domain that is already monitored | BUG-02 |
| Fix Wizard (teammates) | Whole page | 403 for workspace ADMIN/MEMBER/VIEWER | BUG-03 |
| Domains list / domain detail / overview | Scan, Scan Now, Run Scan | The scan never appears in history or on the domain | BUG-04 |
| Scan history | Link Domain | Can never appear | BUG-04 |
| Domains list (MEMBER) | Remove *domain* | Visible, but always 403 | BUG-06 |
| Team page (workspace ADMIN) | Role select on ADMIN rows | Shows "Member" for an ADMIN | BUG-07 |
| Settings | Save Profile with an empty field | Says "Profile updated." but the value is unchanged | BUG-08 |
| Report (VIEWER) | Share link (30 days) | Visible, but 403 | BUG-14 |
| Settings | Daily Monitoring Summary toggle | No effect | BUG-15 |
| Admin overview | "All N platform scans" | Wrong destination | BUG-16 |
| Admin users | Force Sign-Out | No confirmation | BUG-17 |
| Fix Wizard (no access) | Run Verification Rescan | Shown next to the access error | BUG-19 |
| Admin users | Change platform role | Missing | BUG-12 |

---

## 5. API integration problems

**Verified at runtime**
- `GET /domains/:id/monitoring`, `…/history` and `…/findings` return an empty or INACTIVE state for every workspace member except the one who enabled monitoring. `…/lookalikes` returns **404 "Managed domain not found."** for them. Cause: the monitoring service filters on `user_id: userId` (`backend/src/modules/monitoring/application/monitoring.service.ts:91, 197` and others). (BUG-02)
- `GET /fix-plans/by-scan/:scanId` returns **403** for workspace ADMIN, MEMBER and VIEWER on a workspace scan. Cause: `fix-plan.service.ts:305` (`scan.user_id !== userId`). The same ownership pattern applies to compare, delete and link (`scan-claim.service.ts:388, 442, 534`). (BUG-03)
- Scans started from the dashboard use `POST /public/scans`. They are claimed by the user but have `domain_id = null`, and `GET /scans` lists only scans joined through the domain's workspace (`scan-claim.service.ts:185`). Observed: history total 2 → 2 after "Scan Now"; domain `currentScore` stays `null`. (BUG-04)
- `GET /domains/:id/dmarc/setup` returns 403 for VIEWER, and the UI hides the section silently. (BUG-23)
- `GET /workspaces/invitations/preview?token=bogus-token` (404) is re-sent on `/dashboard`, `/dashboard/domains` and `/admin` after an earlier visit to an invalid invite link. (BUG-21)

**Checked and consistent.** No method, path, query-parameter, DTO-whitelist (`forbidNonWhitelisted`), enum or multipart field-name mismatches were found anywhere in the frontend. Every non-2xx response seen in the crawl is explained by authorisation or scoping, not by contract drift.

**Console noise.** Every anonymous page logs two console errors (`GET /auth/me 401`, `POST /auth/refresh 401`) from the session probe. This is harmless but pollutes monitoring.

---

## 6. Authentication and permission issues

| # | Issue | Severity |
|---|---|---|
| 1 | Sign out does not revoke the session after access-token expiry (BUG-01) | P1 |
| 2 | Per-user scoping inside shared workspaces: monitoring, lookalikes, Fix Wizard, compare, delete, link (BUG-02, BUG-03) | P1 |
| 3 | The UI shows controls the backend forbids: MEMBER Remove domain, VIEWER Share link (BUG-06, BUG-14) | P2 / P3 |
| 4 | The backend *allows* VIEWER to trigger `recheck-check` (verified: 200, writes a recheck row), while it blocks other VIEWER mutations such as `monitoring/run-now` (verified: 403). This is inconsistent read-only semantics (BUG-14) | P3 |
| 5 | Gating by the *active* workspace role hides user-level features (notification preferences, Clients, Create client) (BUG-13) | P2 |
| 6 | A workspace ADMIN's role select misrepresents ADMIN rows (BUG-07) | P2 |
| 7 | Platform role management is missing from the admin UI (BUG-12) | P2 |
| **Verified working** | Cross-workspace isolation (outsider gets 404/403 on domain, scan, Fix Wizard and team). USER → admin API 403. VIEWER → `monitoring/run-now` 403. MEMBER → `DELETE /domains/:id` 403. Admin force sign-out invalidates sessions. Magic-link IP rate limit. Non-enumerating login messages. HTTP-only access and refresh cookies with a CSRF double-submit header. | — |

---

## 7. UI, responsive and runtime errors

- **Runtime JavaScript errors:** none. There were **0 uncaught page errors** across 80 desktop and 34 mobile page loads.
- **Responsive:** `/dashboard/domains/[id]` overflows horizontally by 89–95 px at 390 px. The long domain name in the `<h1>` doesn't wrap and pushes the verification badge off-screen (BUG-18). Every other page has no overflow.
- **Error-state rendering:**
  - A foreign domain page shows "Domain Unavailable" but still renders the metadata form, verification panel and tabs (BUG-19).
  - The Fix Wizard no-access state keeps the action buttons (BUG-19).
  - The team page shows a generic error to MEMBER and VIEWER (BUG-20).
- **Visual semantics:**
  - Ownership verification uses a "PASS" security-style badge next to the domain name (BUG-27).
  - Scan job status is shown as a PASS/WARN/FAIL badge (BUG-10).
  - `ASSESSMENT_UNAVAILABLE` findings are shown as WARN (BUG-09). This breaks the project rule that FAIL, WARNING, PASS and NOT_ASSESSED must be distinguished.

---

## 8. Test results

### 8.1 Static and unit (mocked, not functional proof)
| Command | Result |
|---|---|
| `npm run typecheck` | ✅ exit 0 |
| `npm run lint` | ✅ "No ESLint warnings or errors" (`next lint` deprecation notice only) |
| `npm test` (Jest, jsdom, mocked API) | ✅ 11 suites, **68/68 tests passed** |
| `next build` (scratch copy) | ✅ 28 routes, exit 0. `/invite` prerenders statically, so the suspected missing-Suspense build failure was **not reproduced** |

### 8.2 Existing Playwright specs
| Spec | Mode | Result |
|---|---|---|
| `p2-features.spec.ts`: FAQ, SPF generator, DMARC/MTA-STS/TLS-RPT generators, invalid shared link | Real | ✅ 4/4 passed |
| `public-scan.spec.ts`: landing validation | Real | ✅ passed |
| `public-scan.spec.ts`: "authenticates through a real Mailpit magic-link OTP" | Real | ❌ **BLOCKED**: Mailpit (`127.0.0.1:8025`) not running. ⚠ Before failing, this test sent one sign-in email through the live API's real SMTP relay to the reserved address `p1-e2e-<timestamp>@example.com` |
| `p1-authenticated.spec.ts`, `p2-authenticated.spec.ts` | Real, plus some **MOCKED** recheck displays in p2 | **Not run.** They need the isolated `:3100/:3101` stack and send invitations through the worker. Their equivalent checks were covered by the custom flows below |

### 8.3 Audit Playwright runs (real API, live worker)
| Flow | Result |
|---|---|
| Route × role crawl (80 desktop, 34 mobile) | 0 page errors; failures listed in sections 5–7 |
| Public scan (`example.com`) | ✅ |
| OTP sign-in, wrong OTP, magic-link URL, sign out | ✅ ✅ ✅ ✅ |
| Sign out with an expired access token | ❌ BUG-01 |
| Add domain, duplicate add | ✅ ✅ |
| Domain Scan Now → history / domain score | ❌ BUG-04 |
| Monitoring visibility across roles | ❌ BUG-02 |
| Monitoring Check Now (enabling user) | ✅ |
| DMARC upload → processed → senders → This is mine / Reset; invalid file | ✅ ✅ ✅ ✅ |
| Report: Check again, share create → anonymous view → revoke | ✅ ✅ ✅ ✅ |
| Fix Wizard (owner): load, mark applied, verify, email fixes | ✅ ✅ ✅ ✅ |
| Fix Wizard (workspace ADMIN, MEMBER, VIEWER) | ❌ BUG-03 |
| Scan history filters, compare | ✅ ✅ |
| Team role change with confirmation, restored | ✅ |
| Workspace ADMIN role select | ❌ BUG-07 |
| Settings: profile save, clear field, preference autosave | ✅ ❌ ✅ |
| Admin: overview windows, users search and inspect, force sign-out, scans drawer, audit filter, monitoring filter, abuse window, worker ping | ✅ for all |
| Role API checks: USER → admin 403, outsider → domain 404, VIEWER → run-now 403, MEMBER → delete 403 | ✅ for all |

---

## 9. Prioritised bug list

There are no P0 issues. No data leak across tenants, crash, or total outage was found.

### P1: core functionality broken

**BUG-01: Sign out fails once the access token has expired; the user is signed straight back in**
- **Page:** dashboard sidebar and admin shell, "Sign out".
- **Expected:** the session is revoked and the user stays signed out.
- **Actual:**
  - `POST /auth/logout` is sent with `skipAuthRefresh` and returns 401.
  - The refresh cookie survives.
  - `/login` then calls `/auth/me` → 401 → `/auth/refresh` 200, and redirects back to `/dashboard`.
- **Repro:**
  1. Sign in.
  2. Wait 15 minutes, or delete the `ehp_access` cookie.
  3. Click Sign out.
  4. Open `/dashboard`: you are still signed in.
- **Evidence:** live calls `POST /auth/logout 401 → GET /auth/me 401 → POST /auth/refresh 200 → GET /auth/me 200`; final URL `/dashboard`. Code: `frontend/src/features/auth/use-auth.ts:39`.

**BUG-02: Monitoring and lookalikes are visible only to the member who enabled them**
- **Page:** `/dashboard/domains/[id]`.
- **Expected:** all members of the workspace see the domain's monitoring state, history, findings and lookalikes.
- **Actual:**
  - OWNER (who enabled it) sees ACTIVE, weekly, with history.
  - ADMIN, MEMBER and VIEWER see "INACTIVE" and empty history.
  - ADMIN and MEMBER are offered "Enable Monitoring", which risks a duplicate monitor.
  - Lookalikes return 404 for them.
- **Repro:**
  1. As OWNER, enable monitoring on a verified domain.
  2. Sign in as a workspace ADMIN and open the same domain.
- **Evidence:** live `GET …/monitoring`: OWNER `{"enabled":true,"status":"ACTIVE","intervalHours":168}`, ADMIN `{"enabled":false,"status":"INACTIVE"}`; ADMIN `GET …/lookalikes` 404. Code: `monitoring.service.ts:91, 197` (`user_id: userId`).

**BUG-03: Workspace teammates cannot open the Fix Wizard for workspace scans**
- **Page:** `/dashboard/fix-wizard/[scanId]`, reached from the Fix Wizard links on Overview and Scans.
- **Expected:** OWNER and ADMIN (at least) can work the fix plan for a workspace scan.
- **Actual:** 403 "You do not have access to this scan." for ADMIN, MEMBER and VIEWER. The report itself loads (200). Compare, delete and link use the same per-user ownership check.
- **Repro:** As a workspace ADMIN, go to Overview, find a scan in the workspace and click Fix Wizard.
- **Evidence:** live `GET /fix-plans/by-scan/7df7d4c4… 403` (ADMIN, MEMBER, VIEWER). Code: `backend/src/modules/remediation/application/fix-plan.service.ts:305`; `scan-claim.service.ts:388, 442, 534`.

**BUG-04: Scans started inside the dashboard vanish; they are not in history and do not update the domain**
- **Page:** Overview "Run Scan", Domains "Scan", domain detail "Scan Now", Fix Wizard "Run Verification Rescan".
- **Expected:** the scan is linked to the managed domain, appears in Scan History, and updates the domain score, trend and urgent fixes.
- **Actual:** it is created as an anonymous public scan and claimed, but `domain_id` stays null. History is unchanged and the domain `currentScore` stays null. The "Link Domain" rescue button can never appear.
- **Repro:**
  1. Note the Scan History count.
  2. Open a verified domain and click Scan Now; wait for the report.
  3. Return to Scan History.
- **Evidence:** live history total 2 → 2 after scan `4b3718e8…`; `GET /domains/:id` → `"currentScore":null,"scoreTrend":[]`. Code: `scan-claim.service.ts:185-201` (workspace join on `domain_id`).

### P2: significant functional, permission or accuracy problems

| Bug | Page | Expected | Actual | Repro | Evidence |
|---|---|---|---|---|---|
| **BUG-05** Deep links fail outside the active workspace; creating a client silently switches workspace | Domain detail, report | Opening a domain you have access to (from an alert, email or bookmark) loads it, or offers to switch workspace | "Managed domain not found." with the forms still rendered. Creating a client auto-activates it, so every previously open domain URL breaks | Create a client on `/dashboard/clients`, then open a domain from the previous workspace | Live 404 on `GET /domains/:id` and every subresource after `POST /workspaces`; `workspaces.service.ts:91` |
| **BUG-06** MEMBER sees "Remove domain" | `/dashboard/domains` | Hidden for MEMBER (backend allows only OWNER/ADMIN) | Visible; API returns 403 | As MEMBER, open Managed Domains | Crawl buttons list for MEMBER includes "Remove …"; live MEMBER `DELETE /domains/:id` 403 |
| **BUG-07** Workspace ADMIN's role select misrepresents ADMIN rows | `/dashboard/workspaces/[id]/team` | ADMIN rows read-only for a non-OWNER, showing "Admin" | The ADMIN's own row renders a select showing **"Member"** (options MEMBER and VIEWER only); changing it gives 409 | Sign in as a workspace ADMIN and open Team | Live: `value=MEMBER shown=Member options=MEMBER,VIEWER` for an ADMIN user; `team/page.tsx:140-162` |
| **BUG-08** Clearing a profile field reports success but doesn't save | `/dashboard/settings` | The field is cleared, or validation explains why it can't be | "Profile updated." while the name is unchanged | Set a name, save, clear it, save, reload | Live: `PATCH /users/me 200`, `GET /users/me` name still "QA Audit User" |
| **BUG-09** Unassessed monitoring findings shown as WARN | Domain detail → Detected Changes & Findings | `ASSESSMENT_UNAVAILABLE` / `TEMPORARY_LOOKUP_FAILURE` shown as NOT ASSESSED | "WARN DKIM · ASSESSMENT_UNAVAILABLE" | Open a monitored domain where DKIM couldn't be assessed | Live UI text; `domains/[domainId]/page.tsx:142-147` |
| **BUG-10** Scan job status shown as a security badge | Overview, Scans, domain related scans | Job status (COMPLETE, PARTIAL, RUNNING) shown neutrally; the grade conveys security | PARTIAL → "WARN"; per code, COMPLETE → "PASS" even for grade F, and QUEUED/RUNNING → "FAIL" | Open Scan History | Live: "40/100 (F) WARN"; `scans/page.tsx:55-59`, `dashboard/page.tsx:69-73` |
| **BUG-11** "Pending Alerts" KPI counts delivery status | `/dashboard` | Count of OPEN alerts | Uses `status=PENDING` (notification delivery), so delivered open alerts are not counted; the domains page counts lifecycle OPEN, so the numbers disagree | Compare the Overview KPI with Alerts | `dashboard/page.tsx:200`; `notifications.service.ts:81` (static, plus API semantics confirmed) |
| **BUG-12** No platform role management in the admin UI | `/admin/users` | "Users & Platform Roles" lets an admin promote or demote | No control; `PATCH /admin/users/:id/role` is unused | Inspect any user | Live detail panel has only Force Sign-Out; no PATCH reference in `features/admin` |
| **BUG-13** Active-workspace VIEWER loses user-level features | Settings, sidebar, Clients | Personal notification preferences and creating your own client are always available | Hidden when the active workspace role is VIEWER | Sign in as a user whose active workspace role is VIEWER and open Settings | Crawl: VIEWER Settings has no preferences section and the sidebar has no Clients link; `settings/page.tsx:295`, `dashboard-sidebar.tsx:147-151` |
| **BUG-14** VIEWER role gating is inconsistent | Report, Fix Wizard | VIEWER sees no mutating controls, and the backend consistently blocks them | Share link shown, then 403. "Check again" is shown and *allowed* (200, writes a DB row). Fix-step buttons have no role gating | As VIEWER, open a scan report and click Share link | Live 403 on share-links; live VIEWER `recheck-check` 200 |
| **BUG-15** "Daily Monitoring Summary" toggle does nothing | Settings | A daily digest is sent when enabled | Saved but never read by any job (only a weekly scheduler exists) | Toggle it; no daily job exists | `daily_summary` referenced only in `notifications.service.ts` (CRUD) |

### P3: minor, UX or cosmetic

| Bug | Page | Issue | Evidence |
|---|---|---|---|
| BUG-16 | `/admin` | "All N platform scans" links to `/admin/abuse` instead of `/admin/scans` | Live href `/admin/abuse`; `admin/page.tsx:311` |
| BUG-17 | `/admin/users` | Force Sign-Out runs with no confirmation | Live: no dialog, 200 immediately |
| BUG-18 | Domain detail (mobile) | The `<h1>` domain name doesn't wrap: 89–95 px horizontal overflow and the badge is off-screen | Mobile crawl, `overflowX=89/95` |
| BUG-19 | Domain detail, Fix Wizard | Error states still render the forms and actions ("Save Metadata", verification, "Run Verification Rescan", "0/0 confirmed") | Outsider and teammate screenshots |
| BUG-20 | Team page | MEMBER, VIEWER and outsider see "Could not load workspace members." instead of a permission message; MEMBER can reach the page from the Clients link | Crawl body text; `members` 403 |
| BUG-21 | `/invite` → any page | An invalid invite token is stored and `GET /workspaces/invitations/preview?token=…` 404 is re-sent on later pages (dashboard, admin) | Crawl API failures on later anonymous pages |
| BUG-22 | `/dashboard/clients` | "Average score —" while the overview shows 40/100 for the same workspace | Crawl text |
| BUG-23 | Domain → DMARC (VIEWER) | DMARC setup helper 403; the section silently disappears | Live `GET …/dmarc/setup 403` |
| BUG-24 | `/admin/scans` | `failureReason` shows raw OpenSSL/TLS error strings (admin-only) | `GET /admin/scans` payload |
| BUG-25 | Landing scanner | URL input (`https://shop.com/path`) is rejected rather than normalised to the bare domain | Live validation message |
| BUG-26 | Scans / Alerts filters | Scan status filter lacks QUEUED/RUNNING; "All Alert Statuses" filters delivery status, not lifecycle | Live option lists |
| BUG-27 | Domain detail header | Ownership verification shown with a "PASS" security badge | Screenshot |

### 9.5 Code-only observations (not reproduced at runtime; verify before fixing)
- Google OAuth errors (consent denied, missing state) return raw JSON on the API host instead of redirecting to `/login` (`auth.controller.ts:207-236`).
- With `CAPTCHA_ENABLED=true`, sign-in and dashboard scans would fail with 400 because the UI has no CAPTCHA widget.
- The login invite banner ignores the preview `status`, so expired or revoked invitations still say "You've been invited…".
- Expired invitations are still listed as PENDING with a Revoke button, which returns 409.
- Scan capability tokens persist in localStorage after logout.
- Admin search inputs send a request on every keystroke (no debounce).
- `/admin/abuse` has no loading state, and the "Auth / Policy Events" KPI is capped at 20.
- On `/admin/system`, an empty `counts` object (Redis down) renders " failed" with no number.
- Domains-list KPI cards are computed from the current page only.

---

## 10. Recommended fix order

1. **BUG-01 (logout).** Small, isolated and security-relevant. Make logout work from the refresh cookie, or refresh before logging out.
2. **BUG-04 (dashboard scans not linked).** Start authenticated scans through an authenticated endpoint that sets `domain_id` and `workspace_id`. This also fixes S5, O1 "Claimed Scans", D11 and F5.
3. **BUG-02 and BUG-03 (per-user scoping in shared workspaces).** Replace `user_id === userId` ownership checks in monitoring, lookalikes, fix plans, compare, delete and link with workspace-membership plus role checks. Then re-run the role matrix.
4. **Role-gating alignment: BUG-06, BUG-07, BUG-13, BUG-14.** Use one capability helper per action, shared by the UI and backend rules (for example `canManageWorkspace`, `canOperate`). Decide whether VIEWER may recheck.
5. **Status accuracy: BUG-09, BUG-10, BUG-11, BUG-27.** These matter because of the project rule on FAIL/WARN/PASS/NOT_ASSESSED.
6. **BUG-05 (workspace-aware deep links), then BUG-08, BUG-12 and BUG-15.**
7. **The P3 list**, then the section 9.5 items after they are confirmed.
8. **Close the test gaps.** Run `p1-` and `p2-authenticated` on a fully isolated stack (its own worker with an SMTP sink, and Mailpit), and add e2e coverage for: alert acknowledge/resolve/dismiss, invitation send/accept/revoke, session revoke, domain verification challenge, monitoring pause/resume/schedule/disable, scan delete, DKIM selector, and the BLOCKED Google OAuth and webhook flows (with test credentials).

---

## Appendix A: QA data created or changed during the audit (isolated QA accounts only)

| Item | Detail |
|---|---|
| New users | `qa-fe-audit-padmin@example.com` (platform ADMIN, via the isolated API's allow-list); `qa-fe-audit-new-…`, `qa-fe-audit-login-…`, `qa-fe-audit-logout-…`, `qa-fe-audit-link-…@example.com` |
| Workspace | "QA FE Audit Client 1796994922403" (owner `qa-pw-owner-1796972617719`); the owner's active workspace was restored to "PW Client 1796972617719" |
| Domain | `qa-fe-audit-1796994922403.example.com` (pending, still present; safe to remove) |
| Scans | Public scans of `example.com` and `pw-1796972617719.example.com`; one monitoring "Check Now" run |
| Fix plan | Up to 3 steps marked "applied" and DNS-verified on scan `7df7d4c4…` |
| DMARC | Two QA aggregate imports for `pw-1796972617719.example.com` (synthetic IPs from the 203.0.113.0/24 and 198.51.100.0/24 documentation ranges); sender decision set and reset |
| Share links | Created and revoked |
| Roles and preferences | MEMBER → VIEWER → MEMBER (restored); weekly digest toggled twice (restored) |
| Sessions | The QA user `qa-fe-audit-new-…` was force-signed-out from the admin console |
| Email | All API-sent mail (OTP, magic links, "email fixes") went to the local capture sink, **except one** sign-in email to `p1-e2e-<timestamp>@example.com` sent by the existing `public-scan.spec.ts` through the live API's SMTP relay (reserved domain, no real recipient) |
