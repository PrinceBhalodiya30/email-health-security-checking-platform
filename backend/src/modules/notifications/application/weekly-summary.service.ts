import { Inject, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  EMAIL_PROVIDER,
  EmailProvider,
} from '../../../infrastructure/email/email-provider.interface';

const DAY_MS = 24 * 3_600_000;
/** A QUEUED claim older than this is treated as a crashed attempt and may be retried. */
const STALE_CLAIM_MS = 60 * 60_000;
const SUMMARY_TEMPLATE = 'notification.weekly-summary';
const SUMMARY_SUBJECT = 'Sendora weekly security summary';

export interface WeeklySummaryDomain {
  name: string;
  score: number | null;
  grade: string | null;
  /** Score change over the last 7 days; null when no earlier scan exists. */
  scoreDelta: number | null;
  unreadAlerts: number;
  /** Only present when DMARC aggregate records exist for the period. */
  dmarc: { totalMessages: number; passRate: number } | null;
}

function formatScoreDelta(scoreDelta: number | null): string {
  if (scoreDelta === null) return 'no earlier scan to compare';
  if (scoreDelta === 0) return 'no change this week';
  const sign = scoreDelta > 0 ? '+' : '';
  return `${sign}${scoreDelta} this week`;
}

export function buildWeeklySummaryText(domains: WeeklySummaryDomain[]): string {
  const lines: string[] = [SUMMARY_SUBJECT, ''];
  if (domains.length === 0) {
    lines.push('No domains are currently managed in your account.');
    return lines.join('\n');
  }
  for (const domain of domains) {
    const score =
      domain.score === null ? 'not yet scored' : `${domain.score}/100`;
    const delta = formatScoreDelta(domain.scoreDelta);
    const dmarc = domain.dmarc
      ? `DMARC: ${domain.dmarc.totalMessages} messages, ${domain.dmarc.passRate}% pass`
      : 'DMARC: no aggregate report data for this period';
    const alertSuffix = domain.unreadAlerts === 1 ? '' : 's';
    lines.push(
      `- ${domain.name}: score ${score} (grade ${domain.grade ?? 'n/a'}), ${delta}; ` +
        `${domain.unreadAlerts} unread alert${alertSuffix}; ${dmarc}`,
    );
  }
  const unreadTotal = domains.reduce((sum, d) => sum + d.unreadAlerts, 0);
  lines.push(
    '',
    `Total unread alerts: ${unreadTotal}`,
    '',
    'You can turn this summary off in Notification settings.',
  );
  return lines.join('\n');
}

/** Monday 00:00 UTC of the ISO week containing `now`. */
export function isoWeekStart(now: Date): Date {
  const d = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  const dayFromMonday = (d.getUTCDay() + 6) % 7;
  return new Date(d.getTime() - dayFromMonday * DAY_MS);
}

/**
 * Weekly summary email.
 * Product decision: the summary stays a FREE feature (no entitlement flag exists for it
 * and the plan docs do not list it as Protect-only); it only reports data the user can
 * already see.
 *  Runs only in the worker. Idempotent: a recipient who
 * already has a summary logged inside the dedupe window is skipped, so a
 * scheduler re-registration or retry never produces a second email.
 */
@Injectable()
export class WeeklySummaryService {
  private readonly logger = new Logger(WeeklySummaryService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(EMAIL_PROVIDER)
    private readonly emailProvider: EmailProvider,
  ) {}

  /** Walks every opted-in user in pages so no one is skipped past the page size. */
  async sendAll(pageSize = 100): Promise<number> {
    let sent = 0;
    let cursor: string | undefined;
    for (;;) {
      const page = await this.prisma.notification_preferences.findMany({
        where: {
          weekly_summary: true,
          email_enabled: true,
          users: { deleted_at: null },
        },
        orderBy: { user_id: 'asc' },
        take: pageSize,
        ...(cursor ? { cursor: { user_id: cursor }, skip: 1 } : {}),
        select: { user_id: true, users: { select: { id: true, email: true } } },
      });
      if (page.length === 0) {
        break;
      }
      const lastRow = page.at(-1);
      if (lastRow) {
        cursor = lastRow.user_id;
      }
      sent += await this.sendPage(page.map((p) => p.users));
      if (page.length < pageSize) {
        break;
      }
    }
    return sent;
  }

  private async sendPage(
    users: Array<{ id: string; email: string }>,
  ): Promise<number> {
    const results = await Promise.all(
      users.map(async (user) => {
        const logId = await this.claimWeeklySlot(user);
        return logId ? this.sendToUser(user, logId) : false;
      }),
    );
    return results.filter(Boolean).length;
  }

  /**
   * Race-safe, deterministic once-per-user-per-ISO-week claim. A transaction-scoped
   * advisory lock keyed on user + ISO week serialises concurrent workers; inside it we
   * either skip (a QUEUED/SENT/DELIVERED row already exists this week) or take the claim
   * by creating a QUEUED row / re-queueing this week's FAILED (or stale QUEUED) row, so a
   * failed delivery is retried within the same week without ever creating a second email.
   * The email itself is sent after the lock is released.
   */
  private async claimWeeklySlot(user: {
    id: string;
    email: string;
  }): Promise<string | null> {
    const weekStart = isoWeekStart(new Date());
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`weekly-summary:${user.id}:${weekStart.toISOString()}`}))`;
      const rows = await tx.notification_logs.findMany({
        where: {
          user_id: user.id,
          template: SUMMARY_TEMPLATE,
          created_at: { gte: weekStart },
        },
        orderBy: { created_at: 'desc' },
        select: { id: true, status: true, updated_at: true },
      });
      const staleBefore = Date.now() - STALE_CLAIM_MS;
      if (
        rows.some(
          (r) =>
            r.status === 'SENT' ||
            r.status === 'DELIVERED' ||
            (r.status === 'QUEUED' && r.updated_at.getTime() > staleBefore),
        )
      ) {
        return null;
      }
      const retry = rows.find(
        (r) => r.status === 'FAILED' || r.status === 'QUEUED',
      );
      if (retry) {
        await tx.notification_logs.update({
          where: { id: retry.id },
          data: { status: 'QUEUED', error: null, email: user.email },
        });
        return retry.id;
      }
      const created = await tx.notification_logs.create({
        data: {
          user_id: user.id,
          alert_id: null,
          channel: 'EMAIL',
          email: user.email,
          template: SUMMARY_TEMPLATE,
          subject: SUMMARY_SUBJECT,
          status: 'QUEUED',
        },
      });
      return created.id;
    });
  }

  async collectDomains(userId: string): Promise<WeeklySummaryDomain[]> {
    const since = new Date(Date.now() - 7 * DAY_MS);
    const domains = await this.prisma.domains.findMany({
      where: { user_id: userId, deleted_at: null },
      orderBy: { name: 'asc' },
      take: 25,
      select: {
        id: true,
        name: true,
        current_score: true,
        current_grade: true,
        alerts: {
          where: { lifecycle_status: 'OPEN' },
          select: { id: true },
        },
      },
    });
    if (domains.length === 0) {
      return [];
    }
    const ids = domains.map((d) => d.id);

    const dmarcRows = await this.prisma.dmarc_report_records.groupBy({
      by: ['domain_id', 'dmarc_pass'],
      where: { domain_id: { in: ids }, created_at: { gte: since } },
      _sum: { message_count: true },
    });

    return Promise.all(
      domains.map(async (domain) => {
        const baseline =
          (await this.prisma.scans.findFirst({
            where: {
              domain_id: domain.id,
              status: { in: ['COMPLETE', 'PARTIAL'] },
              score_total: { not: null },
              created_at: { lt: since },
            },
            orderBy: { created_at: 'desc' },
            select: { score_total: true },
          })) ??
          (await this.prisma.scans.findFirst({
            where: {
              domain_id: domain.id,
              status: { in: ['COMPLETE', 'PARTIAL'] },
              score_total: { not: null },
              created_at: { gte: since },
            },
            orderBy: { created_at: 'asc' },
            select: { score_total: true },
          }));
        // domains.current_* is not maintained by scheduled monitoring runs, so
        // the latest completed scan is the source of truth (same as dashboard).
        const latest = await this.prisma.scans.findFirst({
          where: {
            domain_id: domain.id,
            status: { in: ['COMPLETE', 'PARTIAL'] },
            score_total: { not: null },
          },
          orderBy: { created_at: 'desc' },
          select: { score_total: true, grade: true },
        });
        const score = latest?.score_total ?? domain.current_score;
        const grade = latest?.grade ?? domain.current_grade;
        const rows = dmarcRows.filter((r) => r.domain_id === domain.id);
        const total = rows.reduce((s, r) => s + (r._sum.message_count ?? 0), 0);
        const passed = rows
          .filter((r) => r.dmarc_pass)
          .reduce((s, r) => s + (r._sum.message_count ?? 0), 0);
        return {
          name: domain.name,
          score,
          grade,
          scoreDelta:
            baseline?.score_total != null && score !== null
              ? score - baseline.score_total
              : null,
          unreadAlerts: domain.alerts.length,
          dmarc:
            total > 0
              ? {
                  totalMessages: total,
                  passRate: Math.round((passed / total) * 1000) / 10,
                }
              : null,
        };
      }),
    );
  }

  private async sendToUser(
    user: { id: string; email: string },
    logId: string,
  ): Promise<boolean> {
    const log = { id: logId };
    try {
      const textBody = buildWeeklySummaryText(
        await this.collectDomains(user.id),
      );
      const delivery = await this.emailProvider.sendEmail({
        to: user.email,
        subject: SUMMARY_SUBJECT,
        textBody,
        correlationId: log.id,
        idempotencyKey: `notify-${log.id}`,
      });
      if (!delivery.accepted || delivery.status === 'NOT_CONFIGURED') {
        await this.prisma.notification_logs.update({
          where: { id: log.id },
          data: {
            status: 'FAILED',
            error:
              delivery.status === 'NOT_CONFIGURED'
                ? 'Email provider is NOT_CONFIGURED'
                : 'Email delivery failed',
          },
        });
        return false;
      }
      await this.prisma.notification_logs.update({
        where: { id: log.id },
        data: {
          status: 'SENT',
          provider_message_id: delivery.providerMessageId,
          sent_at: new Date(),
          error: null,
        },
      });
      return true;
    } catch (error) {
      this.logger.warn(
        `Weekly summary failed for log=${log.id}: ${error instanceof Error ? error.message : 'unknown'}`,
      );
      await this.prisma.notification_logs.update({
        where: { id: log.id },
        data: {
          status: 'FAILED',
          error:
            error instanceof Error
              ? error.message
              : 'Weekly summary delivery failed',
        },
      });
      return false;
    }
  }
}
