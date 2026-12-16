# Sendora – Billing & Payment Error Inventory

**Audit Date:** 2026-12-16  
**Severity Scale:**
- **P0:** Critical security, financial integrity, or data-loss issue.
- **P1:** Major billing functionality broken.
- **P2:** Incomplete functionality or integration issue.
- **P3:** Minor UI, formatting, or maintainability issue.

---

## Summary Counts

| Severity | Total | Fixed | Pending Approval |
|---|---|---|---|
| P0 | 0 | 0 | 0 |
| P1 | 2 | 2 | 0 |
| P2 | 3 | 3 | 0 |
| P3 | 1 | 0 | 1 |
| **Total** | **6** | **5** | **1** |

---

## Detailed Findings

### [P1-01] `SubscriptionsService.startCheckout` allows duplicate subscriptions when an existing subscription is `INCOMPLETE`, `UNPAID`, `PAUSED`, or grace-expired `PAST_DUE`
- **Status:** **FIXED** (verified by `subscriptions.service.spec.ts`)
- **Severity:** **P1**
- **Location:** `backend/src/modules/billing/application/subscriptions.service.ts:101-106`
- **Root Cause:** `startCheckout` checks `if (e.subscription && e.tier === 'PROTECT')`. Because `computeWorkspaceEntitlements` sets `tier = 'FREE'` for `INCOMPLETE`, `UNPAID`, `PAUSED`, and grace-expired `PAST_DUE` subscriptions, the guard does not block starting a new Checkout Session.
- **Affected Functionality:** One-Protect-subscription-per-workspace invariant; customer billing integrity if a second Stripe subscription is created via API while an unpaid/past-due subscription exists.
- **Expected Behaviour:** `startCheckout` should reject checkout (with `409 ConflictException`) whenever the workspace has any subscription in `LIVE_STATUSES` (`TRIALING`, `ACTIVE`, `PAST_DUE`, `UNPAID`, `PAUSED`, `INCOMPLETE`), directing the owner to Customer Portal or payment-method update instead of creating a second subscription.
- **Recommended Correction:** Check `e.subscription && !['CANCELED', 'INCOMPLETE_EXPIRED'].includes(e.subscription.status)` (or query `LIVE_STATUSES` + `INCOMPLETE`) in `SubscriptionsService.startCheckout`.
- **Dependencies / Migrations:** None.

---

### [P1-02] Done for You `createOneTimeCheckout` idempotency key returns an already-expired Checkout Session on retry within 60 seconds
- **Status:** **FIXED** (verified by `stripe-payment.provider.spec.ts` and `done-for-you-orders.service.spec.ts`)
- **Severity:** **P1**
- **Location:** `backend/src/modules/billing/infrastructure/stripe/stripe-payment.provider.ts:231` and `backend/src/modules/done-for-you/application/done-for-you-orders.service.ts:489-500`
- **Root Cause:** `DoneForYouOrdersService.startCheckout` expires the order's previous `provider_checkout_id` and then immediately calls `provider.createOneTimeCheckout`. `StripePaymentProvider.createOneTimeCheckout` uses `idempotencyKey: dfy-checkout-${input.orderId}-${Math.floor(Date.now() / 60_000)}`. If the owner creates/resumes checkout twice within the same 60-second bucket, Stripe returns the cached session that was just expired.
- **Affected Functionality:** Done for You checkout retry / resume flow (`POST /workspaces/:workspaceId/done-for-you/orders/:orderId/checkout` and duplicate `POST .../orders`).
- **Expected Behaviour:** Expiring an old session and requesting a new session must always produce a fresh, open Stripe Checkout Session URL.
- **Recommended Correction:** Either include a per-attempt nonce/counter (or `previousSessionId` / timestamp) when intentionally replacing an expired session, or pass an explicit idempotency key from `DoneForYouOrdersService.startCheckout` (e.g., keyed off `order.id` + `order.provider_checkout_id ?? 'initial'` + minute bucket, or a fresh UUID per new session attempt after expiring the old one).
- **Dependencies / Migrations:** None.

---

### [P2-01] Subscription refund attribution in `syncChargeRefunds` can link a refund to the wrong subscription
- **Status:** **FIXED** (verified by `stripe-webhook-events.spec.ts`)
- **Severity:** **P2**
- **Location:** `backend/src/modules/billing/application/stripe-webhook.service.ts:279-285`
- **Root Cause:** When a refund is not matched to a Done for You order, `syncChargeRefunds` looks up the subscription via `this.prisma.subscriptions.findFirst({ where: { provider: 'STRIPE', provider_customer_id: customer }, select: { id: true } })` without `orderBy: { created_at: 'desc' }` and without resolving the subscription from `charge.invoice` (via `stripe.invoices.retrieve`).
- **Affected Functionality:** Payment/refund ledger accuracy (`payments.subscription_id`) for workspaces that have had more than one Protect subscription over their lifetime.
- **Expected Behaviour:** A subscription refund should be attributed to the exact subscription that generated the refunded charge's invoice (or, as a fallback, the latest subscription for that customer).
- **Recommended Correction:** If `charge.invoice` is present, retrieve the invoice (or expand `invoice` on `charges.retrieve`) and match `subscriptions` by `provider_subscription_id`; fall back to `provider_customer_id` ordered by `created_at: 'desc'`.
- **Dependencies / Migrations:** None.

---

### [P2-02] Refunding a Done for You order does not cancel its `service_jobs` row, and `OrderDetailView` still shows `HandoverForm`
- **Status:** **FIXED** (verified by `stripe-webhook-events.spec.ts` and `billing-money-and-history.test.tsx`)
- **Severity:** **P2**
- **Location:** `backend/src/modules/billing/application/stripe-webhook.service.ts:320-330` and `frontend/src/features/done-for-you/components/order-detail.tsx:177`
- **Root Cause:** `syncChargeRefunds` sets `orders.status` to `'REFUNDED'` or `'PARTIALLY_REFUNDED'` without updating `service_jobs.status` when fully refunded. Additionally, `order-detail.tsx:177` checks `!["COMPLETED", "CANCELLED"].includes(o.status)`, omitting `"REFUNDED"`.
- **Affected Functionality:** Done for You order lifecycle, admin service-job queue, and customer order detail UI after a full refund.
- **Expected Behaviour:** When `orders.status` becomes `'REFUNDED'`, any non-`DONE` `service_jobs` row for that order should be marked `'CANCELED'` (unless already `DONE`), and `OrderDetailView` should hide `HandoverForm` when `o.status === 'REFUNDED'`.
- **Recommended Correction:** Update `service_jobs` (`status: 'CANCELED'` where `status !== 'DONE'`) inside `syncChargeRefunds` when `charge.amount_refunded >= charge.amount`, and add `"REFUNDED"` to the exclusion list in `order-detail.tsx:177`.
- **Dependencies / Migrations:** None.

---

### [P2-03] `PaymentHistory` retains previous workspace's paginated rows when switching workspaces
- **Status:** **FIXED** (verified by `billing-money-and-history.test.tsx`)
- **Severity:** **P2**
- **Location:** `frontend/src/features/billing/components/payment-history.tsx:53-54`
- **Root Cause:** `PaymentHistory` stores `cursors` and `pages` in component-local `useState` without resetting them when `workspaceId` changes.
- **Affected Functionality:** Workspace isolation in the Payment History UI (`/dashboard/billing/payments`) after loading more than one page and switching active workspaces.
- **Expected Behaviour:** Switching workspaces must reset pagination state (`cursors` and `pages`) so only the active workspace's payments are displayed.
- **Recommended Correction:** Reset `cursors` and `pages` in a `useEffect` keyed on `workspaceId` (or key the inner list component by `workspaceId`).
- **Dependencies / Migrations:** None.

---

### [P3-01] `products` rows in PostgreSQL have `active: false` and `price_minor: null`
- **Status:** **PENDING USER APPROVAL** (SQL proposal prepared in `sendora-billing-fix-implementation-report.md`)
- **Severity:** **P3**
- **Location:** PostgreSQL table `products` (`code IN ('PROTECT_PER_DOMAIN', 'DONE_FOR_YOU')`)
- **Root Cause:** Seeded `products` rows in `email_health_platform` were left with `active = false` and `price_minor = null`, while live prices are configured via `STRIPE_TEST_*_PRICE_ID` and `BILLING_*_MINOR` env vars.
- **Affected Functionality:** Database catalog consistency (no immediate runtime failure because `SubscriptionsService` and `DoneForYouOrdersService` do not filter by `active: true`).
- **Expected Behaviour:** `products` rows should reflect `active = true` and the approved `price_minor` (`900` / `14900` GBP) for consistency with `plans` and `PricingController`.
- **Recommended Correction:** Propose a reviewed SQL update (with user approval per `AGENTS.md` database rules) to set `active = true` and `price_minor = 900` / `14900` on `PROTECT_PER_DOMAIN` / `DONE_FOR_YOU`.
- **Dependencies / Migrations:** Requires explicit user approval before modifying live DB rows.
