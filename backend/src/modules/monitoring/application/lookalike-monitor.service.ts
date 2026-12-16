import { createHash } from 'node:crypto';
import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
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

export const LOOKALIKE_SCAN_ACTION = 'lookalike.weekly_scan';
const WEEK_MS = 7 * 24 * 3_600_000;
/** Re-run window slightly under a week so a daily tick never skips a due domain. */
const DUE_AFTER_MS = WEEK_MS - 12 * 3_600_000;
const PROBE_CONCURRENCY = 10;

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
  ) {}

  /** Daily tick: queue one job per domain that has not been swept for ~7 days. */
  async enqueueDue(batchSize = 50, now: Date = new Date()): Promise<number> {
    if (!this.queue) return 0;
    const candidates = await this.prisma.monitoring_domains.findMany({
      where: {
        status: 'ACTIVE',
        active: true,
        subscriptions: { status: { in: ['ACTIVE', 'TRIALING', 'PAST_DUE'] } },
        domains_monitoring_domains_domain_idTodomains: {
          deleted_at: null,
          verification_status: 'VERIFIED',
        },
      },
      select: {
        domain_id: true,
        name: true,
        user_id: true,
        workspace_id: true,
        subscription_id: true,
      },
      take: batchSize * 4,
    });
    const monitors = this.entitlements
      ? await this.entitlements.filterEntitledMonitors(
          candidates,
          'lookalikeMonitoring',
          now,
        )
      : candidates;
    let queued = 0;
    const weekKey = Math.floor(now.getTime() / WEEK_MS);
    for (const m of monitors) {
      if (queued >= batchSize) break;
      const last = await this.prisma.audit_logs.findFirst({
        where: {
          action: LOOKALIKE_SCAN_ACTION,
          entity_type: 'domain',
          entity_id: m.domain_id,
        },
        orderBy: { created_at: 'desc' },
        select: { created_at: true },
      });
      if (last && now.getTime() - last.created_at.getTime() < DUE_AFTER_MS)
        continue;
      await this.queue.add(
        MONITORING_JOBS.LOOKALIKE_WEEKLY_DOMAIN,
        {
          correlationId: `lookalike-${m.domain_id}-${weekKey}`,
          idempotencyKey: `lookalike:${m.domain_id}:${weekKey}`,
          requestedAt: now.toISOString(),
          domainId: m.domain_id,
        },
        { jobId: `lookalike-${m.domain_id}-${weekKey}` },
      );
      queued += 1;
    }
    return queued;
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
    if (this.entitlements) {
      const monitor = await this.prisma.monitoring_domains.findFirst({
        where: { domain_id: domainId, active: true },
        select: { workspace_id: true, subscription_id: true },
      });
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

    const previousSweep = await this.prisma.audit_logs.findFirst({
      where: {
        action: LOOKALIKE_SCAN_ACTION,
        entity_type: 'domain',
        entity_id: domainId,
      },
      select: { id: true },
    });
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
          },
        });
      }
    }

    // First sweep is the baseline: record, do not alert. After that, one digest
    // for genuinely new candidates; rows keep alert_sent_at so nothing repeats,
    // and OWNED/DISMISSED rows already exist so they are never re-alerted.
    let alerted = 0;
    if (previousSweep && fresh.length > 0 && domain.user_id) {
      alerted = await this.alertNew(
        domain.id,
        domain.name,
        domain.user_id,
        fresh,
        now,
      );
    }
    await this.prisma.audit_logs.create({
      data: {
        action: LOOKALIKE_SCAN_ACTION,
        entity_type: 'domain',
        entity_id: domainId,
        after: {
          checked: variants.length,
          active: active.length,
          new: fresh.length,
          alerted,
        },
      },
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
    fresh: LookalikeProbe[],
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
      await this.prisma.lookalike_domains.updateMany({
        where: {
          domain_id: domainId,
          candidate_domain: { in: sorted.map((s) => s.candidate) },
        },
        data: { alert_sent_at: now },
      });
      await Promise.all([
        this.notifications.dispatchAlertNotifications(alert.id),
        this.notifications.dispatchWebhookNotifications(alert.id),
      ]);
      return 1;
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      )
        return 0;
      throw e;
    }
  }
}
