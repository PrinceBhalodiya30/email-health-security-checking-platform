# Sendora – Bug Fix Report (updated 2026-12-16)

## Fixed
| # | Issue | Fix | Evidence |
|---|---|---|---|
| 1 | API error responses dropped the machine-readable `code`, so clients could not tell `PROTECT_REQUIRED` / `PAYMENT_GRACE_EXPIRED` / `NO_PROTECTED_CAPACITY` / `DMARC_UPLOAD_LIMIT` apart | `all-exceptions.filter.ts` now forwards `code` only when it is a short UPPER_SNAKE token; other payload fields are still dropped | 3 new unit tests; live check: 402 body contains `code: PROTECT_REQUIRED`, 503 contains `PAYMENT_PROVIDER_NOT_CONFIGURED` |
| 2 | Lint: unused `hasMxRecords` in `blocklists.checker.ts` | Removed the dead variable (it was assigned but never read; behaviour unchanged) | lint 0 errors; checker tests pass |
| 3 | 12 Prettier errors (cloudflare, remediation, scanner spec files) | `eslint --fix` (formatting only) | lint 0 errors; 1255 tests pass |
| 4 | "API health not responding" | Not a defect: transient watch-mode restart + wrong readiness path | `/api/health` and `/api/ready` return 200 |

## Found, NOT fixed (needs approval – database data change)
| # | Severity | Issue |
|---|---|---|
| 5 | **High** | Live `plans` rows keep legacy `features` (`daily_checks`, `lookalike_watch`, `alerts`). Migration `20261216000003` only updates plans whose features are `'{}'`, so it was a no-op. The live PROTECT plan has no `scheduledMonitoring`, `continuousDmarc` or `lookalikeMonitoring` flag. Entitlements fail closed, so **a paying Protect workspace would receive no monitoring**. Proposed fix: a reviewed data migration `UPDATE plans SET features = features || {...}` (merge, never overwrite) for FREE and PROTECT. Verified the equivalent change on the scratch DB only |
| 6 | Medium | Repo cannot rebuild the live schema from `Email_Health_Security_Platform.sql` + migrations (see integration report §2). Disaster recovery from repo alone would fail; recovery depends on backups. Recommend committing a schema baseline dump |
| 7 | Info | Exposed dev DB password – see production checklist |

## Modified files (this pass)
- backend/src/common/filters/all-exceptions.filter.ts, all-exceptions.filter.spec.ts
- backend/src/modules/scanner/infrastructure/checkers/blocklists.checker.ts
- Formatting only: cloudflare.service.ts, cloudflare.service.spec.ts, cloudflare.controller.ts, fix-email.spec.ts, fix-plan.spec.ts, fix-wizard-generator.service.ts, checkers.spec.ts
- Created: backend/test/live/scratch-integration.live.cjs
- Earlier frontend work (pricing, billing UI, protection panel) as reported previously.


---
## Update (Stripe phase)
- **Applied to the dev database (approved):** migration `20261216000005_merge_plan_feature_flags` via `prisma migrate deploy`. It merges the entitlement flags into plans without overwriting existing keys (`defaults || existing`), idempotent. Before: PROTECT had only `alerts, daily_checks, lookalike_watch`. After: `scheduledMonitoring`, `continuousDmarc`, `lookalikeMonitoring` are true for PROTECT and false for FREE. The previous values were saved to a local scratch file for rollback; `down.sql` is provided. The dev `users` row count was unchanged (1). Bug #5 is now **fixed**.
- Port change: `createSubscriptionCheckout` now receives `purchaserUserId` (recorded in Stripe metadata, later checked by the DB trigger as OWNER).
- Modified/created (backend): `billing.module.ts`, `billing-api.module.ts`, `payment-provider.port.ts`, `subscriptions.service.ts`, `config/env.validation.ts` (+spec), `api/main.ts` (raw body for the webhook path), `.env.example`, `package.json`/lock (`stripe`), new: `application/stripe-webhook.service.ts` (+spec), `presentation/stripe-webhook.controller.ts`, `infrastructure/stripe/*` (client token, mapping, provider and specs), `prisma/migrations/20261216000005_merge_plan_feature_flags/`, `test/live/stripe-webhook.live.cjs`.
- Modified (frontend): `use-billing.ts`, `workspace-billing.tsx`, `tests/unit/workspace-billing.test.tsx`.
- **Still open:** refunds not handled; Stripe sandbox flow not verified; Done for You phase not started.
