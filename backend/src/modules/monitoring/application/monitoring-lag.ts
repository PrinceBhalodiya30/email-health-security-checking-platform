import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { graceCutoff } from './entitled-subscription-filter';

export interface MonitoringOverdueLag {
  /** Entitled monitors whose next_scan_at is already in the past. */
  dueCount: number;
  /** Lag in seconds of the oldest due monitor (0 when nothing is due). */
  maxLagSeconds: number;
  /** Due monitors more than 2x their own scan interval overdue. */
  badlyOverdueCount: number;
}

/**
 * Scheduler health metric: how far behind is scheduled monitoring? Only
 * monitors that SHOULD be scanned (entitled, verified, active) are counted, so
 * deliberately skipped expired-grace monitors never raise a false alarm.
 * A healthy system has maxLag around one tick (15 min); `badlyOverdueCount > 0`
 * means a monitor is more than two intervals late, i.e. the tick cannot keep up.
 */
export async function getMonitoringOverdueLag(
  prisma: Pick<PrismaService, '$queryRaw'>,
  graceDays: number,
  now: Date = new Date(),
): Promise<MonitoringOverdueLag> {
  const cutoff = graceCutoff(now, graceDays);
  const rows = await prisma.$queryRaw<
    Array<{
      due_count: number;
      max_lag_seconds: number | null;
      badly_overdue: number;
    }>
  >(Prisma.sql`
    SELECT COUNT(*)::int AS due_count,
           COALESCE(MAX(EXTRACT(EPOCH FROM (${now}::timestamptz - m.next_scan_at))), 0)::float8 AS max_lag_seconds,
           (COUNT(*) FILTER (
              WHERE ${now}::timestamptz - m.next_scan_at
                    > (m.interval_hours * 2) * INTERVAL '1 hour'))::int AS badly_overdue
      FROM monitoring_domains m
      JOIN subscriptions s ON s.id = m.subscription_id
      JOIN domains d ON d.id = m.domain_id
     WHERE m.active = true
       AND m.status IN ('ACTIVE', 'PENDING_INITIAL_SCAN', 'FAILED')
       AND m.next_scan_at IS NOT NULL
       AND m.next_scan_at <= ${now}::timestamptz
       AND d.deleted_at IS NULL
       AND d.verified_at IS NOT NULL
       AND (
             (s.status IN ('ACTIVE', 'TRIALING') AND s.current_period_end IS NULL)
          OR (s.status IN ('ACTIVE', 'TRIALING')
              AND s.current_period_end >= ${cutoff}::timestamptz)
          OR (s.status = 'PAST_DUE'
              AND COALESCE(s.past_due_since, s.current_period_end) >= ${cutoff}::timestamptz)
       )
  `);
  const row = rows[0];
  return {
    dueCount: Number(row?.due_count ?? 0),
    maxLagSeconds: Number(row?.max_lag_seconds ?? 0),
    badlyOverdueCount: Number(row?.badly_overdue ?? 0),
  };
}
