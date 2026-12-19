/**
 * Service-level thresholds for paid Done for You jobs (pure). The customer is promised 2 to 3
 * business days of working time, so staff are alerted when a job sits untouched or runs long.
 * Calendar days are used (weekends included) so the alert is conservative, never early.
 */
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** A paid job nobody has started. */
export const SLA_QUEUED_HOURS = 24;
/** An in-progress job past the promised window (3 business days is at most 5 calendar days). */
export const SLA_IN_PROGRESS_DAYS = 5;
/** An unpaid checkout older than this is abandoned (the Stripe session expires after 24h). */
export const ABANDONED_ORDER_DAYS = 3;

export type SlaBreach = 'NOT_STARTED' | 'OVER_PROMISED_TIME';

export function evaluateSla(
  job: {
    status: string;
    created_at: Date;
    started_at: Date | null;
  },
  now: Date,
): SlaBreach | null {
  if (job.status === 'QUEUED') {
    return now.getTime() - job.created_at.getTime() >=
      SLA_QUEUED_HOURS * HOUR_MS
      ? 'NOT_STARTED'
      : null;
  }
  if (job.status === 'IN_PROGRESS' && job.started_at) {
    return now.getTime() - job.started_at.getTime() >=
      SLA_IN_PROGRESS_DAYS * DAY_MS
      ? 'OVER_PROMISED_TIME'
      : null;
  }
  return null;
}
