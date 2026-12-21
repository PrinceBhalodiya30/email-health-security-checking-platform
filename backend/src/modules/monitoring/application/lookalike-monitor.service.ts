import { createHash } from 'node:crypto';
import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  DNS_RESOLVER,
  DnsLookupError,
  DnsResolver,
} from '../../../infrastructure/dns/dns-resolver.interface';
import {
  MONITORING_JOBS,
  MONITORING_QUEUE,
} from '../../../infrastructure/queue/queue.constants';
import { NotificationsService } from '../../notifications/application/notifications.service';
import { EntitlementsService } from '../../billing/application/entitlements.service';
import {
  LookalikeVariant,
  generateLookalikeVariants,
} from './lookalike-generator';
import { withAuditContext } from '../../../common/audit/with-audit-context';
import {
  entitledSubscriptionWhere,
  resolveGraceDays,
} from './entitled-subscription-filter';

export const LOOKALIKE_SCAN_ACTION = 'lookalike.weekly_scan';
const WEEK_MS = 7 * 24 * 3_600_000;
/** Re-run window slightly under a week so a daily tick never skips a due domain. */
const DUE_AFTER_MS = WEEK_MS - 12 * 3_600_000;
const PROBE_CONCURRENCY = 10;
/** Pages read per tick while looking for entitled due domains (bounds the cost of non-entitled piles). */
const MAX_DUE_PAGES = 20;

export interface LookalikeProbe extends LookalikeVariant {
  hasMx: boolean;
  hasWeb: boolean;
}

function isNotFound(e: unknown): boolean {
  return (
    e instanceof DnsLookupError &&
    (e.code === 'NXDOMAIN' || e.code === 'NODATA')
  );
}

@Injectable()
export class LookalikeMonitorService {
  private readonly logger = new Logger(LookalikeMonitorService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(DNS_RESOLVER) private readonly resolver: DnsResolver,
    private readonly notifications: NotificationsService,
    @Optional()
    @InjectQueue(MONITORING_QUEUE)
    private readonly queue?: Queue,
    // Required for injection: ongoing lookalike monitoring is a paid (Protect) capability.
    private readonly entitlements?: EntitlementsService,
    @Optional() private readonly configService?: ConfigService,
  ) {}

  /**
   * Daily tick: queue one job per domain that has not been swept for ~7 days.
   *
   * All state lives on monitoring_domains.last_lookalike_scan_at (no audit_logs
   * reads). Due, grace-aware-entitled monitors are selected in SQL, oldest sweep
   * first (never-swept first), so with a batch of N per tick every entitled
   * domain is reached within ceil(domains / N) daily ticks; the old unordered
   * take:200 could starve the same domains forever. The exact entitlement
   * check still runs in memory; rejected rows are skipped via notIn paging.
   */
  async enqueueDue(batchSize = 50, now: Date = new Date()): Promise<number> {
    if (!this.queue) return 0;
    const dueBefore = new Date(now.getTime() - DUE_AFTER_MS);
    const graceDays = resolveGraceDays(this.configService);
    const weekKey = Math.floor(now.getTime() / WEEK_MS);
    const pageSize = batchSize * 4;
    const skipped = new Set<string>();
    const picked: Array<{ id: string; domain_id: string }> = [];

    for (let page = 0; page < MAX_DUE_PAGES; page += 1) {
      const candidates = await this.prisma.monitoring_domains.findMany({
        where: {
          status: 'ACTIVE',
          active: true,
          OR: [
            { last_lookalike_scan_at: null },
            { last_lookalike_scan_at: { lt: dueBefore } },
          ],
          subscriptions: entitledSubscriptionWhere(now, graceDays),
          domains_monitoring_domains_domain_idTodomains: {
            deleted_at: null,
            verification_status: 'VERIFIED',
          },
          ...(skipped.size > 0 || picked.length > 0
            ? { id: { notIn: [...skipped, ...picked.map((p) => p.id)] } }
            : {}),
        },
        select: {
          id: true,
          domain_id: true,
          name: true,
          user_id: true,
          workspace_id: true,
          subscription_id: true,
        },
        orderBy: [{ last_lookalike_scan_at: { sort: 'asc', nulls: 'first' } }],
        take: pageSize,
      });
      if (candidates.length === 0) break;
      const entitled = this.entitlements
        ? await this.entitlements.filterEntitledMonitors(
            candidates,
            'lookalikeMonitoring',
            now,
          )
        : candidates;
      const entitledIds = new Set(entitled.map((m) => m.id));
      for (const c of candidates) if (!entitledIds.has(c.id)) skipped.add(c.id);
      picked.push(...entitled.map((m) => ({ id: m.id, domain_id: m.domain_id })));
      if (picked.length >= batchSize || candidates.length < pageSize) break;
    }

    let queued = 0;
    const seenDomains = new Set<string>();
    for (const m of picked) {
      if (queued >= batchSize) break;
      if (seenDomains.has(m.domain_id)) continue;
      seenDomains.add(m.domain_id);
      const jobId = `lookalike-${m.domain_id}-${weekKey}`;
      // A finished job with this id (e.g. a retried-out failure from earlier
      // this week) would make add() a silent no-op; clear it first.
      await this.clearFinishedJob(jobId);
      await this.queue.add(
        MONITORING_JOBS.LOOKALIKE_WEEKLY_DOMAIN,
        {
          correlationId: jobId,
          idempotencyKey: `lookalike:${m.domain_id}:${weekKey}`,
          requestedAt: now.toISOString(),
          domainId: m.domain_id,
        },
        { jobId },
      );
      queued += 1;
    }
    return queued;
  }

  private async clearFinishedJob(jobId: string): Promise<void> {
    if (typeof this.queue?.getJob !== 'function') return;
    try {
      const existing = await this.queue.getJob(jobId);
      if (!existing) return;
      const state = await existing.getState();
      if (state === 'completed' || state === 'failed') await existing.remove();
    } catch (error) {
      this.logger.warn(
        `Could not clear finished look-alike job ${jobId}: ${error instanceof Error ? error.message : 'unknown'}`,
      );
    }
  }

  async probe(variant: LookalikeVariant): Promise<LookalikeProbe | null> {
    const [mx, a, aaaa] = await Promise.all([
      this.resolver.resolveMx(variant.candidate).catch((e: unknown) => {
        if (isNotFound(e)) return [];
        throw e;
      }),
      this.resolver.resolveA(variant.candidate).catch((e: unknown) => {
        if (isNotFound(e)) return [];
        throw e;
      }),
      this.resolver.resolveAaaa(variant.candidate).catch((e: unknown) => {
        if (isNotFound(e)) return [];
        throw e;
      }),
    ]);
    const hasMx = mx.length > 0;
    const hasWeb = a.length + aaaa.length > 0;
    return hasMx || hasWeb ? { ...variant, hasMx, hasWeb } : null;
  }

  async scanDomain(domainId: string, now: Date = new Date()) {
    const domain = await this.prisma.domains.findFirst({
      where: {
        id: domainId,
        deleted_at: null,
        verification_status: 'VERIFIED',
      },
      select: { id: true, name: true, user_id: true, workspace_id: true },
    });
    if (!domain)
      return {
        outcome: 'skipped_domain_unavailable' as const,
        found: 0,
        newCount: 0,
      };

    // Queued jobs re-check the entitlement: cancellation must stop ongoing lookalike monitoring.
    const monitor = await this.prisma.monitoring_domains.findFirst({
      where: { domain_id: domainId, active: true },
      select: {
        id: true,
        workspace_id: true,
        subscription_id: true,
        last_lookalike_scan_at: true,
      },
    });
    if (this.entitlements) {
      const entitled = monitor
        ? await this.entitlements.filterEntitledMonitors(
            [monitor],
            'lookalikeMonitoring',
            now,
          )
        : [];
      if (entitled.length === 0) {
        return {
          outcome: 'skipped_not_entitled' as const,
          found: 0,
          newCount: 0,
        };
      }
    }
    // First completed sweep of a domain is its baseline: recorded, not alerted.
    const isBaseline = !monitor?.last_lookalike_scan_at;

    const variants = generateLookalikeVariants(domain.name);
    const active: LookalikeProbe[] = [];
    let probeErrors = 0;
    for (let i = 0; i < variants.length; i += PROBE_CONCURRENCY) {
      const results = await Promise.all(
        variants.slice(i, i + PROBE_CONCURRENCY).map((v) =>
          this.probe(v).catch(() => {
            probeErrors += 1;
            return null;
          }),
        ),
      );
      for (const r of results) if (r) active.push(r);
    }
    // A sweep where most lookups failed proves nothing; retry rather than
    // record "nothing found".
    if (probeErrors > variants.length / 2) {
      throw new Error(
        `Look-alike sweep unreliable: ${probeErrors}/${variants.length} lookups failed`,
      );
    }

    const existing = await this.prisma.lookalike_domains.findMany({
      where: {
        domain_id: domainId,
        candidate_domain: { in: active.map((a) => a.candidate) },
      },
    });
    const known = new Map(
      existing.map((e) => [e.candidate_domain.toLowerCase(), e]),
    );
    const fresh: LookalikeProbe[] = [];
    for (const item of active) {
      const row = known.get(item.candidate);
      if (row) {
        await this.prisma.lookalike_domains.update({
          where: { id: row.id },
          data: {
            last_seen_at: now,
            has_mx: item.hasMx,
            has_web: item.hasWeb,
            updated_at: now,
          },
        });
      } else {
        fresh.push(item);
        await this.prisma.lookalike_domains.create({
          data: {
            domain_id: domainId,
            candidate_domain: item.candidate,
            kind: item.kind,
            has_mx: item.hasMx,
            has_web: item.hasWeb,
            status: 'NEW',
            first_seen_at: now,
            last_seen_at: now,
            // Baseline rows are stamped as already handled so they can never
            // be picked up as alert candidates later.
            alert_sent_at: isBaseline ? now : null,
          },
        });
      }
    }

    // Alert candidates are selected by alert_sent_at IS NULL, not by "created in
    // this run". Rows are written first and the alert second, so if the alert
    // step fails and the job retries, the retry finds the same still-unalerted
    // rows (they now count as known, never as fresh) and alerts for them. Rows
    // keep alert_sent_at once handled, and OWNED/DISMISSED rows are excluded,
    // so nothing repeats.
    let alerted = 0;
    if (domain.user_id) {
      const pending = await this.prisma.lookalike_domains.findMany({
        where: { domain_id: domainId, status: 'NEW', alert_sent_at: null },
      });
      if (pending.length > 0) {
        alerted = await this.alertNew(
          domain.id,
          domain.name,
          domain.user_id,
          pending.map((p) => ({
            candidate: p.candidate_domain,
            kind: p.kind,
            hasMx: Boolean(p.has_mx),
            hasWeb: Boolean(p.has_web),
          })),
          now,
        );
      }
    }
    // Sweep state lives on the monitor row; the audit entry is only a trail.
    if (monitor) {
      await this.prisma.monitoring_domains.update({
        where: { id: monitor.id },
        data: { last_lookalike_scan_at: now },
      });
    }
    await this.prisma.audit_logs.create({
      data: withAuditContext({
        action: LOOKALIKE_SCAN_ACTION,
        entity_type: 'domain',
        entity_id: domainId,
        after: {
          checked: variants.length,
          active: active.length,
          new: fresh.length,
          alerted,
          baseline: isBaseline,
        },
      }),
    });
    return {
      outcome: 'completed' as const,
      found: active.length,
      newCount: fresh.length,
    };
  }

  private async alertNew(
    domainId: string,
    domainName: string,
    userId: string,
    fresh: Array<{
      candidate: string;
      kind: string;
      hasMx: boolean;
      hasWeb: boolean;
    }>,
    now: Date,
  ): Promise<number> {
    const sorted = [...fresh].sort((a, b) => Number(b.hasMx) - Number(a.hasMx));
    const listed = sorted
      .slice(0, 10)
      .map(
        (s) =>
          `${s.candidate} (${s.kind}${s.hasMx ? ', can receive email' : ''})`,
      );
    const key = createHash('sha256')
      .update(
        `lookalike-weekly:${domainId}:${sorted
          .map((s) => s.candidate)
          .sort()
          .join(',')}`,
      )
      .digest('hex');
    const markAlerted = () =>
      this.prisma.lookalike_domains.updateMany({
        where: {
          domain_id: domainId,
          candidate_domain: { in: sorted.map((s) => s.candidate) },
          alert_sent_at: null,
        },
        data: { alert_sent_at: now },
      });
    try {
      const alert = await this.prisma.alerts.create({
        data: {
          user_id: userId,
          domain_id: domainId,
          category: 'MONITORING',
          type: 'LOOKALIKE_DOMAIN',
          severity: sorted.some((s) => s.hasMx) ? 'HIGH' : 'MEDIUM',
          lifecycle_status: 'OPEN',
          title: `${domainName}: ${sorted.length} new look-alike domain${sorted.length === 1 ? '' : 's'} found`,
          body: `New look-alike domains with active DNS: ${listed.join('; ')}${sorted.length > 10 ? ` and ${sorted.length - 10} more` : ''}.`,
          recommended_action:
            'Mark domains you own as "mine" and ignore harmless ones. Investigate or report the rest.',
          payload: {
            count: sorted.length,
            candidates: sorted.slice(0, 50),
          } as unknown as Prisma.InputJsonValue,
          dedupe_key: key,
        },
      });
      await markAlerted();
      await this.notifications.dispatchAlertNotifications(alert.id);
      return 1;
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        // The same digest alert already exists (an earlier attempt created it
        // and then failed before stamping the rows): stamp them now so the
        // candidates stop being re-selected.
        await markAlerted();
        return 0;
      }
      throw e;
    }
  }
}
