# Sendora – Billing & Payment Test Matrix

**Audit Date:** 2026-12-16  
**Legend:**
- **PASS:** Verified by code inspection and passing automated unit tests/builds/checks.
- **FAIL:** Verified defect found in code or state.
- **NOT TESTED:** Requires live Stripe API/webhook execution or interactive browser E2E (excluded by read-only audit rules).

| Feature / Area | Status | Evidence / Notes |
|---|---|---|
| Stripe Config & Mode Guard (`STRIPE_MODE=test`, `STRIPE_LIVE_ENABLED`) | **PASS** | `stripe-config.ts`, `env.validation.ts`, `backend/.env` validated; `stripe-config.spec.ts` passed |
| No Stripe Secrets in Frontend | **PASS** | `frontend/.env.local` and `frontend/src/` contain no Stripe secret keys |
| Prisma Schema Validation | **PASS** | `prisma validate --schema=prisma/schema.prisma` exited 0 |
| Database `products` Metadata (`active`, `price_minor`) | **FAIL** | `products` rows have `active: false`, `price_minor: null` in `email_health_platform` (P3-01, SQL proposal awaiting approval) |
| Workspace Stripe Customer Creation & Reuse | **PASS** | `billing-customer.service.ts` + `billing-customer.service.spec.ts` passed |
| Protect Checkout Creation & Duplicate Guard | **PASS** | P1-01 fixed: `startCheckout` blocks all non-terminal statuses (`INCOMPLETE`, `UNPAID`, `PAUSED`, `PAST_DUE`, `ACTIVE`, `TRIALING`); `subscriptions.service.spec.ts` passed |
| Protect Quantity Update & 25-Domain Cap | **PASS** | `ProtectedQuantityDto`, `subscriptions.service.ts`, `subscriptions.service.spec.ts` passed |
| Protect Cancel at Period End, Reactivate, Cancel Now | **PASS** | `subscriptions.service.ts` + `subscription-management.tsx` + unit tests passed |
| Protect Past-Due Grace Period & Entitlements | **PASS** | `entitlements.ts`, `entitlements.service.ts`, `entitlements.spec.ts`, `entitlements.service.spec.ts` passed |
| Stripe Customer Portal Session | **PASS** | `stripe-payment.provider.ts`, `billing.controller.ts`, `subscription-management.tsx` |
| Payment & Invoice History (Backend) | **PASS** | `subscriptions.service.ts` (`listPayments`, `listInvoices`) + unit tests passed |
| Payment History Pagination on Workspace Switch (Frontend) | **PASS** | P2-03 fixed: `payment-history.tsx` scopes pagination state to `workspaceId`; `billing-money-and-history.test.tsx` passed |
| OWNER-Only Billing Authorization | **PASS** | `assertWorkspaceBillingPermission` on all mutations; `billingPermission` UI gating |
| Webhook Raw-Body & Signature Verification | **PASS** | `main.ts` `express.raw` on `/api/webhooks/stripe`; `stripe-webhook.service.spec.ts` passed |
| Webhook Persistence, Idempotency & Out-of-Order Sync | **PASS** | `billing_webhook_events` + `stripe-webhook.service.spec.ts` passed |
| Subscription Refund Attribution (`charge.refunded` / `refund.updated`) | **PASS** | P2-01 fixed: `syncChargeRefunds` resolves via `charge.invoice` subscription first, then `provider_customer_id` ordered by `created_at desc`; `stripe-webhook-events.spec.ts` passed |
| Done for You Order Creation & Resume Checkout | **PASS** | P1-02 fixed: `attemptKey` prevents expired-session idempotency replay; `stripe-payment.provider.spec.ts` & `done-for-you-orders.service.spec.ts` passed |
| Done for You Full Refund -> Service Job & UI Sync | **PASS** | P2-02 fixed: full refund cancels non-`DONE` `service_jobs` and hides `HandoverForm` for `REFUNDED`/`PARTIALLY_REFUNDED`; backend & frontend tests passed |
| Done for You Admin Service Jobs | **PASS** | `done-for-you-admin.controller.ts`, `done-for-you-staff.service.spec.ts`, `service-jobs-admin.test.tsx` passed |
| Pricing Page & Public Pricing API | **PASS** | `pricing.controller.ts`, `pricing.controller.spec.ts`, `pricing-offers.test.tsx` passed |
| Checkout Return Pending State (No Redirect Trust) | **PASS** | `workspace-billing.tsx` and `order-detail.tsx` poll backend until webhook confirms |
| Backend Build & ESLint | **PASS** | `nest build` exit 0; `eslint` 0 errors |
| Frontend Build, TypeScript & ESLint | **PASS** | `next build` exit 0; `tsc --noEmit` exit 0; `next lint` 0 warnings/errors |
| Backend Unit Tests (`billing`, `done-for-you`, `protection`) | **PASS** | 15 suites, 141 tests passed |
| Frontend Unit Tests | **PASS** | 42 suites, 312 tests passed |
| Live Stripe Checkout / Webhook E2E | **NOT TESTED** | Pending Stripe Sandbox / CLI verification |
