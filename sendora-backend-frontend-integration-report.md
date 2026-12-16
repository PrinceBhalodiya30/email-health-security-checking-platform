# Sendora – Backend & Frontend Integration Report (updated 2026-12-16)

Scope of evidence: everything below was actually executed. Items marked NOT TESTED were not run.

## 1. Automated suites
| Check | Result |
|---|---|
| Backend unit tests | 118 suites passed, 1 skipped; **1255 passed**, 1 skipped (3 new filter regression tests) |
| Backend build | Passed |
| Backend lint | **0 errors**, 21 warnings (was 13 errors) |
| Frontend unit tests | 40 suites / 284 tests passed |
| Frontend typecheck / lint / production build | Passed |

## 2. Isolated environment (dev database untouched)
- Scratch database `sendora_e2e_scratch` on the same Postgres server (created and dropped by me; dev DB only read).
- The repo's base SQL (`Email_Health_Security_Platform.sql`) + migrations **cannot recreate the live schema**: migration `20261209000001` drops `dmarc_report_records`, which the v2 SQL never creates. So the scratch schema was cloned with `pg_dump --schema-only` from the live DB (65 tables, same as live), plus reference rows only (plans, products, price_bands, retention_policies, sender_services). No user data was copied.
- Stack: API :3100 (Redis DB 7), worker, frontend :3101, SMTP capture sink :2525, CAPTCHA disabled for this stack only, Brevo SMTP overridden. Dev API on :3000 kept running and was not modified.
- Health: `GET /api/health` → 200 `ok`; `GET /api/ready` → 200 with `database: up, redis: up`; worker started, ran its scheduled jobs (public-scan cleanup, verification recheck) with no errors in its log. `/api/health/deep` requires auth (401 anonymous).
- The earlier "no response" on :3000 was a watch-mode restart triggered by my own build/edit plus a wrong readiness path (`/api/ready`, not `/api/health/ready`); no code defect.

## 3. Live API integration (script: `backend/test/live/scratch-integration.live.cjs`) – **18/18 passed**
Magic-link + OTP login for 4 users; personal workspace per user (OWNER); unauthenticated billing → 401; Free entitlements (FREE, 25 domains, no recurring features); save domain; monitoring on unverified domain refused; **Free user blocked from scheduled monitoring (402) with `code: PROTECT_REQUIRED`** (proves the filter fix live); manual monitoring run refused; checkout → **503 `PAYMENT_PROVIDER_NOT_CONFIGURED`** (no fake success); quantity validation 400; **cross-workspace entitlements/billing/checkout denied**; other user cannot read/enable another user's domain monitoring; domain lists isolated; role matrix:

| Role | entitlements | billing summary | checkout | cancel |
|---|---|---|---|---|
| MEMBER | 200 | 403 | 403 | 403 |
| VIEWER | 200 | 403 | 403 | 403 |
| ADMIN | 200 | 200 | 403 | 403 |

Platform ADMIN gets 200 from `/admin/users`, normal user 403; public manual scan accepted.

## 4. NOT TESTED yet
Playwright suites (they need the qa-audit fixture flow; next step on the scratch stack), Fix Wizard live run, DMARC XML/ZIP live processing, monitoring pipeline live run (needs Protect, i.e. a payment path), email delivery to a real provider, Cloudflare, scan results against real DNS beyond acceptance of the public scan.
Journeys 4–8 depend on the Stripe and Done for You phases (not built yet).

## 5. Admin account
`princebhalodiya1111@gmail.com` was not touched. A read-only query of the dev DB confirmed the dev `users` table is intact (no writes were made to it). Its ADMIN role was not individually re-verified in this pass; platform-ADMIN behaviour was tested on the scratch DB with a separate fixture user.


---
## Update: Stripe Sandbox phase (implemented, locally tested, NOT yet verified against Stripe)

### Implemented
- `StripePaymentProvider` (Checkout Session in subscription mode, quantity change with prorations, cancel at period end) behind the existing payment port. Selected only when `STRIPE_SECRET_KEY` **and** `STRIPE_PROTECT_PRICE_ID` are set; otherwise the unconfigured provider keeps returning 503.
- **TEST mode enforced:** env validation rejects `sk_live_`/`rk_live_` keys at startup.
- `POST /api/webhooks/stripe` (public, raw body, signature verified with `constructEvent`, 300 s timestamp tolerance). Failure to verify -> 400 with a generic message; unconfigured -> 503; processing failure -> 500 so Stripe retries.
- Webhook design: events are only a trigger. The handler **re-reads the subscription from Stripe** and applies that current state through the idempotent `applyProviderState`, so replays and out-of-order events converge. Payment rows are deduplicated by Stripe event id (unique column; duplicate insert is a no-op). Handled events: `checkout.session.completed` (subscription mode), `customer.subscription.created/updated/deleted`, `invoice.paid`, `invoice.payment_failed`.
- Access follows the webhook-confirmed state only; the checkout redirect proves nothing. Frontend: `?checkout=success` shows "Payment pending" and polls entitlements until the backend reports PROTECT; `?checkout=canceled` says nothing was charged.
- New env vars (all optional, documented in `backend/.env.example`): `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PROTECT_PRICE_ID`, `APP_BASE_URL`.
- New dependency: `stripe@23.3.0` (approved).

### Evidence
| Check | Result |
|---|---|
| Backend unit tests | 121 suites passed; **1275 passed**, 1 skipped (20 new: mapping, provider, webhook verify/handle, env validation) |
| Backend lint / build | 0 errors, 21 warnings / OK |
| Frontend tests / typecheck / lint | 288 passed (4 new) / OK / OK |
| Live webhook route on isolated API (`test/live/stripe-webhook.live.cjs`) | unconfigured -> 503; configured: valid signature 200; wrong secret 400; tampered body 400; missing header 400; 1-hour-old timestamp 400; re-serialised body 400; duplicate delivery 200 - **8/8** |
| DB integrity script on scratch DB (`prisma/tests/billing-integrity.verify.cjs`) | **20/20** (domain cap, one sub per workspace, OWNER purchaser, quantity <= eligible, monitors deactivate on cancel with history kept, Done for You order without subscription, payments/webhook idempotency, 40-way concurrency) |

### NOT verified (needs your Stripe TEST keys)
Real Checkout Session creation, redirect and return, real webhook delivery from Stripe, quantity change/cancel against Stripe, past-due via a failed test card, refunds. Refund events (`charge.refunded`) are **not handled yet** (no refund-handling decision was made; no entitlement change is applied on refund).

### How to run the sandbox verification (you)
1. Stripe dashboard (test mode): create a product "Sendora Protect" with a recurring monthly price **per unit** (quantity); copy the `price_…` id. Do not use live mode.
2. `stripe listen --forward-to localhost:3100/api/webhooks/stripe` (or your API port); copy the printed `whsec_…`.
3. Put `STRIPE_SECRET_KEY=sk_test_…`, `STRIPE_WEBHOOK_SECRET=whsec_…`, `STRIPE_PROTECT_PRICE_ID=price_…` in the **scratch stack environment** (not your dev `.env`), restart the API.
4. Sign in as an OWNER, verify a domain, start Protect on the billing page, pay with test card 4242 4242 4242 4242, and confirm the page flips to "Protect is active"; use card 4000 0000 0000 0341 on renewal to test past-due.
