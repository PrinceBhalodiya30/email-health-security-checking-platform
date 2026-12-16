# Sendora – Billing & Payment Correction Plan

**Audit Date:** 2026-12-16  
**Note:** This is a recommended plan only. No edits have been applied.

---

## Recommended Fix Order

### Step 1: Fix Backend Subscription & Checkout Integrity (P1)
1. **P1-01 — Block duplicate Protect subscriptions in `SubscriptionsService.startCheckout`**
   - **File:** `backend/src/modules/billing/application/subscriptions.service.ts`
   - **Change:** Reject checkout if `e.subscription && !['CANCELED', 'INCOMPLETE_EXPIRED'].includes(e.subscription.status)` (covers `INCOMPLETE`, `TRIALING`, `ACTIVE`, `PAST_DUE`, `UNPAID`, `PAUSED`).
   - **Tests:** Add unit test cases in `backend/src/modules/billing/application/subscriptions.service.spec.ts` for `INCOMPLETE`, `UNPAID`, `PAUSED`, and grace-expired `PAST_DUE`.

2. **P1-02 — Fix Done for You Checkout Session idempotency key on retry**
   - **Files:** `backend/src/modules/billing/application/payment-provider.port.ts`, `backend/src/modules/billing/infrastructure/stripe/stripe-payment.provider.ts`, `backend/src/modules/done-for-you/application/done-for-you-orders.service.ts`
   - **Change:** Pass an attempt-scoped idempotency token (e.g., `previousSessionId ?? 'initial'` or a per-checkout-attempt UUID) into `createOneTimeCheckout` so expiring a session and creating a replacement within the same minute never replays the expired session.
   - **Tests:** Update/add unit tests in `stripe-payment.provider.spec.ts` and `done-for-you-orders.service.spec.ts`.

### Step 2: Fix Refund Attribution & Service-Job Lifecycle Sync (P2)
3. **P2-01 — Attribute subscription refunds via `charge.invoice` first**
   - **File:** `backend/src/modules/billing/application/stripe-webhook.service.ts`
   - **Change:** Expand `invoice` when retrieving the charge in `syncChargeRefunds`; match `subscriptions` by `provider_subscription_id` from `invoice.subscription` / `invoice.parent.subscription_details.subscription`, falling back to `provider_customer_id` ordered by `created_at: 'desc'`.
   - **Tests:** Add unit test in `stripe-webhook-events.spec.ts` covering a customer with multiple historical subscriptions.

4. **P2-02 — Cancel non-completed `service_jobs` on full refund & hide `HandoverForm`**
   - **Files:** `backend/src/modules/billing/application/stripe-webhook.service.ts`, `frontend/src/features/done-for-you/components/order-detail.tsx`
   - **Change:** In `syncChargeRefunds`, when `charge.amount_refunded >= charge.amount`, update `service_jobs` (`where: { order_id: order.id, status: { not: 'DONE' } }`, `data: { status: 'CANCELED' }`). In `order-detail.tsx`, include `'REFUNDED'` in the `HandoverForm` exclusion list.
   - **Tests:** Add unit test in `stripe-webhook-events.spec.ts` and frontend unit test for `OrderDetailView`.

### Step 3: Fix Frontend Workspace-Switch Pagination State (P2)
5. **P2-03 — Reset `PaymentHistory` pagination on workspace switch**
   - **File:** `frontend/src/features/billing/components/payment-history.tsx`
   - **Change:** Reset `cursors` and `pages` when `workspaceId` changes (or extract inner table keyed by `workspaceId`).
   - **Tests:** Add unit test in `frontend/tests/unit/billing-money-and-history.test.tsx`.

### Step 4: Database Metadata Alignment (P3 – Requires Approval)
6. **P3-01 — Align `products` table metadata in `email_health_platform`**
   - **Target:** PostgreSQL `products` table (`PROTECT_PER_DOMAIN`, `DONE_FOR_YOU`).
   - **Approval Required:** Per `AGENTS.md` Section 4, obtain explicit user approval before running any `UPDATE` on `products` (`active = true`, `price_minor = 900` / `14900`).

---

## Verification Plan After Fixes
1. `cd backend && npm.cmd run build && npm.cmd run lint`
2. `cd backend && node ./node_modules/jest/bin/jest.js src/modules/billing src/modules/done-for-you src/modules/protection`
3. `cd frontend && .\node_modules\.bin\tsc.cmd --noEmit && npm.cmd run lint && npm.cmd run build && npm.cmd test`
4. Manual Stripe test-mode webhook verification (using Stripe CLI `stripe listen --forward-to localhost:3000/api/webhooks/stripe`) in a non-destructive test run once approved.
