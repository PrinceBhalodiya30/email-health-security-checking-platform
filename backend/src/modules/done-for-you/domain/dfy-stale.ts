/**
 * Stale-job policy (pure). A job waiting on the customer (AWAITING_ACCESS / AWAITING_CUSTOMER)
 * gets a first reminder after 5 days, a second after 10 and is closed after 30 days.
 */
export const STALE_REMINDER_1_DAYS = 5;
export const STALE_REMINDER_2_DAYS = 10;
export const STALE_CLOSE_DAYS = 30;

export type StaleAction = 'REMINDER_1' | 'REMINDER_2' | 'CLOSE';

export const WAITING_STATUSES = [
  'AWAITING_ACCESS',
  'AWAITING_CUSTOMER',
] as const;

export function isWaitingStatus(status: string): boolean {
  return (WAITING_STATUSES as readonly string[]).includes(status);
}

const DAY_MS = 24 * 3_600_000;

/** The most overdue action for a job that has waited since `since`; null when none is due. */
export function evaluateStale(
  status: string,
  since: Date,
  now: Date,
): StaleAction | null {
  if (!isWaitingStatus(status)) return null;
  const days = (now.getTime() - since.getTime()) / DAY_MS;
  if (days >= STALE_CLOSE_DAYS) return 'CLOSE';
  if (days >= STALE_REMINDER_2_DAYS) return 'REMINDER_2';
  if (days >= STALE_REMINDER_1_DAYS) return 'REMINDER_1';
  return null;
}

/** When the wait began: the recorded timestamp, else the job's last update (older jobs). */
export function waitingSince(
  meta: Record<string, unknown>,
  status: string,
  fallback: Date,
): Date {
  const w = meta.waiting;
  if (w && typeof w === 'object' && !Array.isArray(w)) {
    const rec = w as Record<string, unknown>;
    if (rec.status === status && typeof rec.since === 'string') {
      const d = new Date(rec.since);
      if (!Number.isNaN(d.getTime())) return d;
    }
  }
  return fallback;
}
