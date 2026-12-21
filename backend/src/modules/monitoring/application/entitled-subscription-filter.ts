import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { DEFAULT_PAYMENT_GRACE_DAYS } from '../../billing/domain/entitlements';

const DAY_MS = 24 * 60 * 60 * 1000;

export function resolveGraceDays(config?: ConfigService): number {
  const value = Number(
    config?.get<number>(
      'BILLING_PAYMENT_GRACE_DAYS',
      DEFAULT_PAYMENT_GRACE_DAYS,
    ) ?? DEFAULT_PAYMENT_GRACE_DAYS,
  );
  return Number.isFinite(value) && value >= 0
    ? value
    : DEFAULT_PAYMENT_GRACE_DAYS;
}

/** Oldest `current_period_end` that still grants recurring access at `now`. */
export function graceCutoff(now: Date, graceDays: number): Date {
  return new Date(now.getTime() - graceDays * DAY_MS);
}

/**
 * SQL pre-filter that mirrors `evaluateRecurringAccess` (billing/domain/entitlements.ts):
 *  - ACTIVE/TRIALING: entitled until `current_period_end + grace` (no end date = entitled);
 *  - PAST_DUE: entitled only inside the grace window measured from
 *    `past_due_since` (legacy rows without it fall back to `current_period_end`;
 *    no anchor at all fails closed);
 *  - every other status: never entitled.
 * Doing this in SQL means expired-grace and lapsed monitors never occupy the
 * head of a due-queue. The in-memory EntitlementsService check stays the
 * authority (it also verifies the monitor belongs to the workspace's CURRENT
 * subscription); this filter must stay a superset of it, never stricter.
 */
export function entitledSubscriptionWhere(
  now: Date,
  graceDays: number,
): Prisma.subscriptionsWhereInput {
  const cutoff = graceCutoff(now, graceDays);
  return {
    OR: [
      {
        status: { in: ['ACTIVE', 'TRIALING'] },
        current_period_end: null,
      },
      {
        status: { in: ['ACTIVE', 'TRIALING'] },
        current_period_end: { gte: cutoff },
      },
      { status: 'PAST_DUE', past_due_since: { gte: cutoff } },
      {
        status: 'PAST_DUE',
        past_due_since: null,
        current_period_end: { gte: cutoff },
      },
    ],
  };
}
