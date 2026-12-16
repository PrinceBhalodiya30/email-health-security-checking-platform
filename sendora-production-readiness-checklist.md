# Sendora – Production Readiness Checklist (2026-12-16)

Legend: IMPL = implemented in code; LOCAL = verified by automated tests locally; EXT = verified against a real external service; PROD = verified in production. **Nothing is PROD-verified.**

| Area | IMPL | LOCAL | EXT | PROD | Notes |
|---|---|---|---|---|---|
| Entitlements, subscription lifecycle logic | Yes | Unit tests pass | No | No | No live run |
| Payment provider (Stripe) | **No** | No | No | No | Only an unconfigured port; no adapter, checkout, webhook, refunds |
| Webhook signature verification / idempotency | **No** | No | No | No | No webhook endpoint exists |
| Done for You (orders, jobs) | **No** | No | No | No | Deferred |
| Protect UI, pricing UI | Yes | Unit tests, build | No | No | Not browser-checked |
| PostgreSQL / Redis | Running locally | Used by tests | n/a | No | Production config unverified |
| API process health | Yes | `/api/health`, `/api/ready` 200 on isolated stack | n/a | No | DB and Redis up |
| Worker process | Yes | Starts and runs scheduled jobs cleanly on isolated stack | No | No | Monitoring/DMARC live pipeline not run (needs Protect) |
| Inbound/outbound email | Partially | Unit tests | No | No | Unverified with a real provider |
| DNS/RDAP/blocklist providers | Yes | Unit tests | No | No | Live lookups not exercised |
| Cloudflare | Yes | Unit tests | No | No | |
| CAPTCHA / abuse protection | Yes | Unit tests | No | No | Verifier logs "secret key empty" in a negative-path test; check production env |
| Logging, backups, recovery | See docs/OPERATIONS_RUNBOOK.md | Not tested | No | No | Restore never rehearsed in this pass |
| Lint | n/a | Passes (0 errors, 21 warnings) | | | |
| Secrets / dev DB password | | | | | Investigation: the password is not in any tracked file or git history (`backend/.env` is git-ignored). How it was exposed is not established by this check (it was reported leaked in an earlier phase); a scan of git-ignored local files was still running when this was written. Safe rotation: (1) `ALTER ROLE <role> PASSWORD '<new>'` on the Postgres server (as superuser), (2) update `backend/.env` and any other local `.env`/service config, (3) restart API, worker and dev tools, (4) confirm login works, (5) check no other copies exist (shell history, notes, qa-audit scripts). Do it yourself or with approval; no credential was written to any report |
| Admin account `princebhalodiya1111@gmail.com` | | Untouched; platform-ADMIN behaviour tested with a scratch fixture user | | | Its own role not re-verified |
| Live PROTECT plan feature flags | **Wrong in live DB** | Verified fix on scratch only | | | Paying customers would get no monitoring until a data migration is approved and applied |

## Blockers to production
1. Stripe adapter, checkout, webhook handler (signature check, event ordering, idempotency), refund handling: not built.
2. Done for You: not built.
3. Payment provider approval, legal entity, prices, tax and refund rules (business decisions).
4. Live E2E and workspace-isolation testing not yet run.
5. Lint failures; error-code filter bug; API health unconfirmed.
6. Rotate the leaked dev DB password; confirm production secrets and CAPTCHA configuration.


---
## Update (Stripe phase)
| Area | IMPL | LOCAL | EXT (Stripe sandbox) | PROD |
|---|---|---|---|---|
| Stripe checkout / quantity / cancel adapter | Yes | Unit tests (stubbed SDK) | **Not yet** (needs test keys) | No |
| Webhook signature verification | Yes | Unit tests + live route test (8/8) | Not yet | No |
| Webhook idempotency / ordering | Yes (re-fetch current state, unique event id) | Unit tests, DB integrity 20/20 | Not yet | No |
| Live-mode safety | Live keys rejected at startup | Unit test | n/a | n/a |
| Refunds | **No** | No | No | No |
| Live PROTECT plan flags | **Fixed** in dev DB (migration 5) | Verified | | Apply to production DB before launch |
| Done for You (one-time checkout, orders, jobs) | **No** (next phase) | DB level verified only | No | No |
Before production: Stripe account/legal entity and live-mode keys are a separate approval; production webhook endpoint must use HTTPS and its own signing secret; run the sandbox steps in the integration report first.
