# Sendora – Billing & Payment Fix Implementation Report

**Date:** 2026-12-16  
**Scope:** Implementation of P1 and P2 fixes from the Billing & Payment Audit, plus read-only inspection and SQL proposal for P3 database metadata.

---

## 1. Fixed Issues

### P1-01: Duplicate Protect Subscriptions
- **Root Cause:** `SubscriptionsService.startCheckout` checked `e.subscription && e.tier === 'PROTECT'`. Non-terminal statuses that map to `tier === 'FREE'` (`INCOMPLETE`, `UNPAID`, `PAUSED`, and grace-expired `PAST_DUE`) bypassed the guard.
- **Correction:** Updated `SubscriptionsService.startCheckout` (`backend/src/modules/billing/application/subscriptions.service.ts:101-110`) to reject checkout whenever `e.subscription` exists and its status is not terminal (`CANCELED`, `INCOMPLETE_EXPIRED`).
- **Regression Tests:** Added parameterized tests in `backend/src/modules/billing/application/subscriptions.service.spec.ts` verifying `ConflictException` for `INCOMPLETE`, `UNPAID`, `PAUSED`, and `PAST_DUE`, and verifying `CANCELED` and `INCOMPLETE_EXPIRED` still allow a new checkout.

### P1-02: Done for You Checkout Idempotency
- **Root Cause:** `DoneForYouOrdersService.startCheckout` expired `order.provider_checkout_id` and then called `createOneTimeCheckout`, whose idempotency key (`dfy-checkout-${orderId}-${minuteBucket}`) did not vary when replacing an expired session within the same 60-second window.
- **Correction:** Added optional `attemptKey?: string` to `PaymentProviderPort.createOneTimeCheckout` (`backend/src/modules/billing/application/payment-provider.port.ts:29-35`), passed `order.provider_checkout_id` from `DoneForYouOrdersService.startCheckout` (`backend/src/modules/done-for-you/application/done-for-you-orders.service.ts:494-503`), and included `input.attemptKey ?? 'initial'` in `StripePaymentProvider.createOneTimeCheckout` (`backend/src/modules/billing/infrastructure/stripe/stripe-payment.provider.ts:232`).
- **Regression Tests:** Added tests in `backend/src/modules/billing/infrastructure/stripe/stripe-payment.provider.spec.ts` and `backend/src/modules/done-for-you/application/done-for-you-orders.service.spec.ts`.

### P2-01: Subscription Refund Attribution
- **Root Cause:** `StripeWebhookService.syncChargeRefunds` looked up subscriptions by `provider_customer_id` via `findFirst` without `orderBy` and without checking `charge.invoice`.
- **Correction:** Updated `syncChargeRefunds` (`backend/src/modules/billing/application/stripe-webhook.service.ts:258-307`) to expand `invoice` on `charges.retrieve` (and retrieve the invoice if returned as an ID), match `subscriptions` by `provider_subscription_id` first, and fall back to `provider_customer_id` ordered by `created_at: 'desc'`.
- **Regression Tests:** Added tests in `backend/src/modules/billing/application/stripe-webhook-events.spec.ts` for invoice-based attribution and newest-first customer fallback.

### P2-02: Done for You Refund Lifecycle
- **Root Cause:** Full refunds updated `orders.status` to `REFUNDED` without cancelling non-`DONE` `service_jobs` rows, and `OrderDetailView` only excluded `COMPLETED` and `CANCELLED` when rendering `HandoverForm`.
- **Correction:**
  - `backend/src/modules/billing/application/stripe-webhook.service.ts:343-358`: On full refund (`charge.amount_refunded >= charge.amount`), cancels `service_jobs` where `status` is `notIn: ['DONE', 'CANCELED']`, preserving completed (`DONE`) jobs.
  - `frontend/src/features/done-for-you/components/order-detail.tsx:177-182`: Excluded `REFUNDED` and `PARTIALLY_REFUNDED` from rendering `HandoverForm`.
- **Regression Tests:** Added backend tests in `backend/src/modules/billing/application/stripe-webhook-events.spec.ts` and frontend tests in `frontend/tests/unit/billing-money-and-history.test.tsx`.

### P2-03: Payment History Workspace Switching
- **Root Cause:** `PaymentHistory` stored `cursors` and `pages` in `useState` without resetting when `workspaceId` changed.
- **Correction:** Scoped pagination state to `workspaceId` in `frontend/src/features/billing/components/payment-history.tsx:53-68` so switching workspaces immediately drops previous workspace pages and cursors with zero stale render frames.
- **Regression Tests:** Added workspace-switching pagination test in `frontend/tests/unit/billing-money-and-history.test.tsx`.

---

## 2. Changed Files

- `backend/src/modules/billing/application/subscriptions.service.ts`
- `backend/src/modules/billing/application/subscriptions.service.spec.ts`
- `backend/src/modules/billing/application/payment-provider.port.ts`
- `backend/src/modules/billing/infrastructure/stripe/stripe-payment.provider.ts`
- `backend/src/modules/billing/infrastructure/stripe/stripe-payment.provider.spec.ts`
- `backend/src/modules/done-for-you/application/done-for-you-orders.service.ts`
- `backend/src/modules/done-for-you/application/done-for-you-orders.service.spec.ts`
- `backend/src/modules/billing/application/stripe-webhook.service.ts`
- `backend/src/modules/billing/application/stripe-webhook-events.spec.ts`
- `frontend/src/features/done-for-you/components/order-detail.tsx`
- `frontend/src/features/billing/components/payment-history.tsx`
- `frontend/tests/unit/billing-money-and-history.test.tsx`

---

## 3. Verification Results

| Check | Result | Details |
|---|---|---|
| Backend unit tests (`billing`, `done-for-you`, `protection`) | **PASS** | 15 suites, 141 tests passed |
| Backend build (`npm.cmd run build`) | **PASS** | Exit code 0 |
| Backend ESLint (`npm.cmd run lint`) | **PASS** | 0 errors (21 pre-existing warnings outside billing) |
| Frontend unit tests (`npm.cmd test`) | **PASS** | 42 suites, 312 tests passed |
| Frontend TypeScript (`tsc.cmd --noEmit`) | **PASS** | Exit code 0 |
| Frontend ESLint (`npm.cmd run lint`) | **PASS** | 0 warnings, 0 errors |
| Frontend production build (`npm.cmd run build`) | **PASS** | 42 routes built, exit code 0 |
| `graphify update .` | **PASS** | Knowledge graph updated |

**Remaining Failures:** None in automated checks.

---

## 4. P3 Database Update Proposal (Awaiting Explicit Approval)

Read-only inspection of `products` in `email_health_platform`:
- `DONE_FOR_YOU` (`id: 33c9b4c7-fa47-4985-bcf1-69f564160a21`, `type: ONE_OFF`): `price_minor: null`, `currency: 'GBP'`, `active: false`
- `PROTECT_PER_DOMAIN` (`id: 9a98775e-2c68-4c6d-921a-bbb7b7305da3`, `type: SUBSCRIPTION`): `price_minor: null`, `currency: 'GBP'`, `active: false`

Proposed SQL (NOT executed):

```sql
BEGIN;

UPDATE products
SET
  price_minor = 900,
  currency = 'GBP',
  active = true,
  updated_at = NOW()
WHERE code = 'PROTECT_PER_DOMAIN'
  AND type = 'SUBSCRIPTION';

UPDATE products
SET
  price_minor = 14900,
  currency = 'GBP',
  active = true,
  updated_at = NOW()
WHERE code = 'DONE_FOR_YOU'
  AND type = 'ONE_OFF';

COMMIT;
```

---

## 5. Outstanding Stripe Sandbox Tests

The following end-to-end flows require live Stripe Test Mode credentials + Stripe CLI webhook forwarding (`stripe listen --forward-to localhost:3000/api/webhooks/stripe`) and were not executed:
1. Protect subscription checkout → `checkout.session.completed` + `invoice.paid` → entitlement activation.
2. Protect quantity update & cancellation / reactivation in Stripe Test Mode.
3. Done for You checkout → immediate retry after cancel → `checkout.session.completed` → `service_jobs` creation.
4. Full and partial refunds in Stripe Test Mode → `charge.refunded` / `refund.updated` → order, payment ledger, and service-job state sync.
