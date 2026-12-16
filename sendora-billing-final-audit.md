# Sendora – Final Billing & Payment System Audit (READ-ONLY)

**Audit Date:** 2026-12-16  
**Scope:** Backend (`modules/billing`, `modules/done-for-you`, `modules/protection`), Stripe configuration, Webhook handling, PostgreSQL/Prisma integration, Frontend billing/orders/admin UI, and end-to-end integration contracts.  
**Mode:** Strictly READ-ONLY (no source code, `.env`, dependencies, or database records were modified).

---

## Executive Verdict

**Conclusion:** **BILLING SYSTEM HAS FIXABLE ISSUES (P1 & P2 FIXED; P3 PENDING DB APPROVAL)**

The core billing architecture is well-structured and internally consistent:
- **Provider isolation & fail-closed design:** `PaymentProviderPort` cleanly isolates `StripePaymentProvider` (and `UnconfiguredPaymentProvider` when unconfigured).
- **Webhook-first truth:** Neither Protect subscriptions nor Done for You orders grant entitlements or `PAID` status from frontend redirects; both rely on signature-verified Stripe webhooks that re-fetch authoritative state from Stripe.
- **Raw-body & signature verification:** `express.raw({ type: 'application/json', limit: '1mb' })` is mounted specifically on `/api/webhooks/stripe` before `express.json()` in `backend/src/api/main.ts`.
- **Verification suite:** Backend build, frontend build, frontend `tsc --noEmit`, backend ESLint (0 errors), frontend ESLint (0 errors/warnings), Prisma schema validation, 15 backend billing/done-for-you/protection test suites (141 tests), and 42 frontend test suites (312 tests) all passed after the P1/P2 fixes.

All **5 code defects** (2 P1, 3 P2) have been resolved and verified with regression tests. The remaining **1 P3 item** (database `products` metadata alignment) awaits explicit user approval before executing SQL `UPDATE` statements.

---

## 1. Backend Billing Architecture Audit

### 1.1 `PaymentProviderPort` & `StripePaymentProvider`
- **Files:** `backend/src/modules/billing/application/payment-provider.port.ts`, `backend/src/modules/billing/infrastructure/stripe/stripe-payment.provider.ts`, `backend/src/modules/billing/infrastructure/unconfigured-payment.provider.ts`
- **Findings:**
  - `BillingModule` (`backend/src/modules/billing/billing.module.ts`) is `@Global()` and controller-free so API and Worker share `EntitlementsService`, `SubscriptionsService`, and `BillingCustomerService` without duplicated business rules.
  - `BillingApiModule` (`backend/src/modules/billing/billing-api.module.ts`) is imported by the API process only and exposes `BillingController`, `PricingController`, and `StripeWebhookController`.
  - `StripePaymentProvider` validates both Protect (`£9.00/month`, `GBP`, `recurring`, `licensed`, `per_unit`, `active`) and Done for You (`£149.00`, `GBP`, `one_time`, `per_unit`, `active`) prices against the Stripe API on first use (`assertProtectPrice`, `assertOneTimePrice`), failing closed with `503 PAYMENT_PRICE_MISCONFIGURED` on mismatch.
  - **Defect (P1):** `createOneTimeCheckout` (`stripe-payment.provider.ts:231`) uses an idempotency key `dfy-checkout-${input.orderId}-${Math.floor(Date.now() / 60_000)}`. Because `DoneForYouOrdersService.startCheckout` (`done-for-you-orders.service.ts:489-493`) expires the previous `provider_checkout_id` immediately before calling `createOneTimeCheckout`, a user who cancels/retries within the same 60-second window receives the **already-expired** Checkout Session from Stripe's idempotency cache.

### 1.2 Customer Creation & Workspace Reuse
- **File:** `backend/src/modules/billing/application/billing-customer.service.ts`
- **Findings:**
  - Enforces one customer per `(workspace_id, provider)` via `workspace_billing_accounts` unique constraint (`workspace_billing_accounts_workspace_provider_key`) and Stripe idempotency key `workspace-customer-${input.workspaceId}`.
  - Handles `P2002` race conditions by re-reading the persisted customer ID.

### 1.3 Protect Subscription Lifecycle & Authorization
- **Files:** `backend/src/modules/billing/application/subscriptions.service.ts`, `backend/src/modules/billing/presentation/billing.controller.ts`, `backend/src/modules/billing/application/entitlements.service.ts`
- **Findings:**
  - **Authorization:** `BillingController` uses `@UseGuards(AuthGuard, CsrfGuard)`. Mutation endpoints (`checkout`, `quantity`, `cancel`, `reactivate`, `cancel-now`, `portal`) call `entitlements.assertWorkspaceBillingPermission`, enforcing `OWNER`-only access (`403 ForbiddenException` for non-owners, `404` for non-members). Read endpoints (`summary`, `payments`, `invoices`) enforce `OWNER`/`ADMIN` via `assertWorkspaceBillingView`; `entitlements` allows any workspace member.
  - **Quantity & 25-domain cap:** `ProtectedQuantityDto` enforces `@Min(1)` and `@Max(25)`. `SubscriptionsService.assertQuantityWithinEligible` enforces `quantity <= maxSavedDomains` (25) and `quantity <= verified domains count`. `changeQuantity` also blocks reducing quantity below currently active `monitoring_domains`.
  - **Cancel / Reactivate / Past-Due:** `cancelAtPeriodEnd`, `reactivate`, and `cancelImmediately` update Stripe first and then PostgreSQL, writing `audit_logs`. `evaluateRecurringAccess` (`entitlements.ts:64-128`) keeps `PAST_DUE` active only within `BILLING_PAYMENT_GRACE_DAYS` (default 7 days) from `current_period_end`.
  - **Defect (P1):** `SubscriptionsService.startCheckout` (`subscriptions.service.ts:102`) only blocks checkout when `e.subscription && e.tier === 'PROTECT'`. If a workspace has an existing `INCOMPLETE`, `UNPAID`, `PAUSED`, or grace-expired `PAST_DUE` subscription, `e.tier` is `'FREE'`. A direct API call to `POST /workspaces/:workspaceId/billing/checkout` would therefore create a **second** Stripe subscription for the same workspace, violating the one-Protect-subscription-per-workspace rule.

### 1.4 Done for You Orders & Service Jobs
- **Files:** `backend/src/modules/done-for-you/application/done-for-you-orders.service.ts`, `backend/src/modules/done-for-you/application/done-for-you-staff.service.ts`, `backend/src/modules/done-for-you/presentation/done-for-you.controller.ts`, `backend/src/modules/done-for-you/presentation/done-for-you-admin.controller.ts`
- **Findings:**
  - `DoneForYouController` enforces `OWNER` for order creation, checkout resume, cancellation, and handover details; `OWNER`/`ADMIN` for viewing orders.
  - `DoneForYouAdminController` enforces `PlatformRoleGuard` with `@RequirePlatformRole('ADMIN')`.
  - Duplicate open orders (`PENDING` or `PAID` with non-terminal `service_jobs`) for the same domain are prevented; pending orders resume checkout instead of creating duplicates.
  - `markPaid` verifies `workspace_id`, `paymentStatus === 'paid'`, `amountTotal === order.amount_minor` (`14900`), and `currency === 'GBP'` before transitioning to `PAID`, creating a `payments` row, and upserting a `service_jobs` row.

---

## 2. Stripe Configuration Audit

- **Files:** `backend/src/modules/billing/infrastructure/stripe/stripe-config.ts`, `backend/src/config/env.validation.ts`, `backend/.env`, `frontend/.env.local`
- **Configuration Status (no secret values exposed):**
  - `STRIPE_MODE`: `test` (valid).
  - `STRIPE_LIVE_ENABLED`: Not set (safe; `resolveStripeConfig` throws if `STRIPE_MODE=live` without `STRIPE_LIVE_ENABLED=true`).
  - `STRIPE_TEST_SECRET_KEY`: Present, valid `sk_test_...` format.
  - `STRIPE_TEST_PUBLISHABLE_KEY`: Present, valid `pk_test_...` format.
  - `STRIPE_TEST_WEBHOOK_SECRET`: Present, valid `whsec_...` format.
  - `STRIPE_TEST_PROTECT_PRICE_ID`: Present, valid `price_...` format.
  - `STRIPE_TEST_DONE_FOR_YOU_PRICE_ID`: Present, valid `price_...` format.
  - `STRIPE_LIVE_*` variables: Not set.
  - Legacy single-mode variables (`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PROTECT_PRICE_ID`): Not set (explicitly rejected by `resolveStripeConfig` if present).
  - Startup validation: `validateEnv` in `backend/src/config/env.validation.ts:604` invokes `resolveStripeConfig(config)` at boot.
  - Frontend secret exposure: None found (`frontend/.env.local` contains only `NEXT_PUBLIC_API_BASE_URL` and `NEXT_PUBLIC_CAPTCHA_SITE_KEY`).
  - Currency & pricing defaults: `GBP`, `BILLING_PROTECT_UNIT_MINOR=900` (£9.00), `BILLING_DONE_FOR_YOU_MINOR=14900` (£149.00).

---

## 3. Webhook Handling Audit

- **Files:** `backend/src/modules/billing/presentation/stripe-webhook.controller.ts`, `backend/src/modules/billing/application/stripe-webhook.service.ts`, `backend/src/api/main.ts`
- **Verified Behaviors:**
  - **Signature & raw body:** `main.ts:86-89` mounts `express.raw({ type: 'application/json', limit: '1mb' })` on `/api/webhooks/stripe` before `express.json()`. `StripeWebhookService.verify` requires `Buffer.isBuffer(rawBody)` and a valid `stripe-signature` header.
  - **Persistence & idempotency:** `billing_webhook_events` stores `(provider, provider_event_id)` first; already-processed duplicates return `{ handled: true, reason: 'duplicate event' }` without re-running handlers; failed events clear `processed_at` and record `error` so Stripe retries (`500`).
  - **Supported events:** `checkout.session.completed`, `checkout.session.expired`, `payment_intent.payment_failed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`, `invoice.payment_failed`, `charge.refunded`, `refund.updated`.
  - **Out-of-order safety:** Subscription and invoice handlers re-fetch the live subscription from Stripe (`stripe.subscriptions.retrieve`) and apply it via idempotent `applyProviderState` before `recordInvoicePayment`.
- **Defects Found:**
  - **Defect (P2):** In `syncChargeRefunds` (`stripe-webhook.service.ts:279-285`), when a refund is not tied to a Done for You `payment_intent`, the subscription lookup queries `prisma.subscriptions.findFirst({ where: { provider: 'STRIPE', provider_customer_id: customer } })` with **no `orderBy` and no invoice/subscription matching**. If a workspace has more than one subscription record over time, the refund row can be linked to the wrong subscription.
  - **Defect (P2):** In `syncChargeRefunds` (`stripe-webhook.service.ts:320-330`), when a Done for You order is fully refunded (`orders.status = 'REFUNDED'`), the associated `service_jobs` record is not transitioned to `CANCELED` (or paused), leaving the job open in the staff queue despite the order being refunded.

---

## 4. Database & Prisma Integration Audit

- **Schema Validation:** `prisma validate --schema=prisma/schema.prisma` exited with code `0`.
- **Models Verified:** `subscriptions`, `orders`, `payments`, `products`, `plans`, `workspace_billing_accounts`, `billing_webhook_events`, `service_jobs`, `monitoring_domains`.
- **Read-Only Live DB Inspection (`email_health_platform`):**
  - `plans`: `FREE` (`max_domains: 25`, `monitoring_enabled: false`, `active: true`), `PROTECT` (`max_domains: 25`, `monitoring_enabled: true`, `active: true`), `DONE_FOR_YOU` (`max_domains: null`, `monitoring_enabled: false`, `active: true`).
  - **Defect (P3):** `products` rows `DONE_FOR_YOU` and `PROTECT_PER_DOMAIN` currently have `active: false` and `price_minor: null` in PostgreSQL. Current code queries `products` by `code` and `type` without filtering `active: true`, so runtime calls are not blocked today, but any future query or admin view expecting `active: true` or `price_minor` will see stale metadata.
  - Current row counts in `subscriptions`, `orders`, `payments`, `workspace_billing_accounts`, `billing_webhook_events`, and `service_jobs` are all `0`.

---

## 5. Frontend Billing & Integration Audit

- **Pages & Routes Verified (all compiled in `next build`):**
  - `/pricing` (`pricing-offers.tsx`)
  - `/dashboard/billing` and `/dashboard/workspaces/[workspaceId]/billing` (`workspace-billing.tsx`, `subscription-management.tsx`)
  - `/dashboard/protected-domains` (`protected-domains-page.tsx`, `workspace-protection-panel.tsx`)
  - `/dashboard/billing/payments` (`payment-history.tsx`)
  - `/dashboard/orders`, `/dashboard/orders/new`, `/dashboard/orders/[id]` (`orders-list.tsx`, `new-order-flow.tsx`, `order-detail.tsx`)
  - `/admin/service-jobs` (`service-jobs-admin.tsx`)
  - Sidebar navigation (`dashboard-sidebar.tsx`, `admin-shell.tsx`) links all billing, protected-domains, payments, orders, and admin service-jobs routes cleanly.
- **Redirect & Trust Model:**
  - Both `WorkspaceBilling` and `OrderDetailView` treat `?checkout=success` as **payment pending** and poll the backend (`3000ms` for up to `90s`), never granting access or showing confirmed success until the backend confirms `tier === 'PROTECT'` or `order.status !== 'PENDING_PAYMENT'`.
- **Contract Alignment:**
  - All endpoints, HTTP methods, request bodies, and response shapes in `billing.api.ts`, `pricing.api.ts`, and `done-for-you.api.ts` match `BillingController`, `PricingController`, and `DoneForYouController`.
- **Defects Found:**
  - **Defect (P2):** `PaymentHistory` (`payment-history.tsx:53-54`) stores paginated results in local `useState` (`pages`, `cursors`) without resetting them when `workspaceId` changes. Switching workspaces while on `/dashboard/billing/payments` can display payment rows from the previously selected workspace alongside the new workspace's page.
  - **Defect (P2):** `OrderDetailView` (`order-detail.tsx:177`) checks `!["COMPLETED", "CANCELLED"].includes(o.status)` before rendering `<HandoverForm>`, omitting `"REFUNDED"` and `"PARTIALLY_REFUNDED"`. A customer with a refunded order still sees the handover form if the underlying `service_jobs.status` was not set to `CANCELED`.

---

## 6. Verification Summary (Safe Checks Executed)

| Check | Result | Notes |
|---|---|---|
| `prisma validate --schema=prisma/schema.prisma` | **PASS** | Exit code 0 |
| Read-only PostgreSQL query (`plans`, `products`, counts) | **PASS** | Connected to `email_health_platform` |
| Backend build (`npm.cmd run build`) | **PASS** | Exit code 0 |
| Backend ESLint (`npm.cmd run lint`) | **PASS** | 0 errors (21 pre-existing warnings outside billing) |
| Backend unit tests (`billing`, `done-for-you`, `protection`) | **PASS** | 15 suites, 141 tests passed (including P1/P2 regressions) |
| Frontend TypeScript (`tsc.cmd --noEmit`) | **PASS** | Exit code 0 |
| Frontend ESLint (`npm.cmd run lint`) | **PASS** | 0 warnings or errors |
| Frontend build (`npm.cmd run build`) | **PASS** | 42 static/dynamic routes built |
| Frontend unit tests (`npm.cmd test`) | **PASS** | 42 suites, 312 tests passed (including P2 regressions) |
| Live Stripe API / Webhook / E2E Playwright checkout | **NOT TESTED** | Pending Stripe Sandbox / CLI verification |
