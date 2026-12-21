import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  DNS_RESOLVER,
  DnsLookupError,
  DnsResolver,
} from '../../../infrastructure/dns/dns-resolver.interface';
import { NotificationsService } from '../../notifications/application/notifications.service';
import { HostedDnsService } from './hosted-dns.service';

export type ConnectionStatus = 'CONNECTED' | 'MISSING' | 'MISPOINTED' | 'ERROR';

const norm = (v: string) => v.trim().toLowerCase().replace(/\.$/, '');
const sha = (v: string) => createHash('sha256').update(v).digest('hex');

type RecordWithDomain = Prisma.hosted_dns_recordsGetPayload<{
  include: { domain: { select: { name: true } } };
}>;

/** Daily check that customers' DNS still points at DomainPulse (4.10). */
@Injectable()
export class HostedConnectionService {
  private readonly logger = new Logger(HostedConnectionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly hosted: HostedDnsService,
    private readonly notifications: NotificationsService,
    @Inject(DNS_RESOLVER) private readonly resolver: DnsResolver,
  ) {}

  async probe(
    record: Pick<RecordWithDomain, 'kind' | 'hosted_label'> & {
      domain: { name: string };
    },
  ): Promise<{ status: ConnectionStatus; observed: string | null }> {
    const expected = this.hosted.hostFor(record.hosted_label, record.kind);
    const name = record.domain.name;
    try {
      return record.kind === 'DMARC'
        ? await this.probeDmarc(name, expected)
        : await this.probeSpf(name, expected);
    } catch (e) {
      if (
        e instanceof DnsLookupError &&
        ['NXDOMAIN', 'NODATA'].includes(e.code)
      ) {
        return { status: 'MISSING', observed: null };
      }
      // Timeouts/SERVFAIL are inconclusive: never raise an outage on them.
      return { status: 'ERROR', observed: null };
    }
  }

  private async probeDmarc(
    name: string,
    expected: string,
  ): Promise<{ status: ConnectionStatus; observed: string | null }> {
    try {
      const cnames = await this.resolver.resolveCname(`_dmarc.${name}`);
      if (cnames.some((c) => norm(c) === norm(expected))) {
        return { status: 'CONNECTED', observed: expected };
      }
      return { status: 'MISPOINTED', observed: norm(cnames[0] ?? '') };
    } catch (e) {
      if (
        !(e instanceof DnsLookupError) ||
        !['NXDOMAIN', 'NODATA'].includes(e.code)
      ) {
        throw e;
      }
      // No CNAME. A plain TXT DMARC record means they bypassed hosting.
      const txt = await this.resolver
        .resolveTxt(`_dmarc.${name}`)
        .catch(() => [] as string[][]);
      const hasDirect = txt.some((t) => /^v=DMARC1/i.test(t.join('')));
      return hasDirect
        ? { status: 'MISPOINTED', observed: 'direct TXT record' }
        : { status: 'MISSING', observed: null };
    }
  }

  private async probeSpf(
    name: string,
    expected: string,
  ): Promise<{ status: ConnectionStatus; observed: string | null }> {
    const txt = await this.resolver.resolveTxt(name);
    const spf = txt
      .map((t) => t.join(''))
      .filter((t) => /^v=spf1(\s|$)/i.test(t));
    if (
      spf.some((t) => t.toLowerCase().includes(`redirect=${norm(expected)}`))
    ) {
      return { status: 'CONNECTED', observed: expected };
    }
    return spf.length
      ? { status: 'MISPOINTED', observed: spf[0].slice(0, 200) }
      : { status: 'MISSING', observed: null };
  }

  /** Live "Check now" for one hosted record. Same probe and alert rules as the daily job. */
  async checkNow(userId: string, domainId: string, kind: 'DMARC' | 'SPF') {
    const row = await this.hosted.recordForCheck(userId, domainId, kind);
    const checkedAt = new Date();
    const result = await this.checkRecord(row, checkedAt);
    return { status: result.status, checkedAt: checkedAt.toISOString() };
  }

  async checkRecord(record: RecordWithDomain, now: Date = new Date()) {
    const result = await this.probe(record);
    const lastConnected = await this.prisma.hosted_connection_checks.findFirst({
      where: { hosted_record_id: record.id, status: 'CONNECTED' },
      orderBy: { checked_at: 'desc' },
      select: { id: true },
    });
    await this.prisma.hosted_connection_checks.create({
      data: {
        hosted_record_id: record.id,
        status: result.status,
        observed_target: result.observed,
        checked_at: now,
      },
    });
    const lost = result.status === 'MISSING' || result.status === 'MISPOINTED';
    // Only a record that WAS connected can be "lost"; first-time setup gaps are
    // not an outage. One alert per outage: keyed by the last good check.
    if (lost && lastConnected) {
      await this.raiseLostAlert(record, result.status, lastConnected.id);
    }
    return result;
  }

  private async raiseLostAlert(
    record: RecordWithDomain,
    status: ConnectionStatus,
    lastConnectedCheckId: string,
  ) {
    const what = record.kind === 'DMARC' ? 'DMARC' : 'SPF';
    try {
      const alert = await this.prisma.alerts.create({
        data: {
          user_id: record.created_by_user_id,
          domain_id: record.domain_id,
          category: 'MONITORING',
          type: 'HOSTED_CONNECTION_LOST',
          severity: 'CRITICAL',
          lifecycle_status: 'OPEN',
          title: `${record.domain.name}: hosted ${what} is no longer connected`,
          body:
            status === 'MISSING'
              ? `The DNS record that points ${record.domain.name} to your Sendora hosted ${what} record has been removed.`
              : `The DNS record for ${record.domain.name} no longer points to your Sendora hosted ${what} record.`,
          recommended_action: `Re-add the ${what === 'DMARC' ? 'CNAME' : 'SPF redirect'} record shown on the hosted DNS page, otherwise your ${what} policy is not being applied.`,
          payload: { hostedRecordId: record.id, kind: record.kind, status },
          dedupe_key: sha(`hosted-lost:${record.id}:${lastConnectedCheckId}`),
        },
      });
      await this.notifications.dispatchAlertNotifications(alert.id);
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        return; // already alerted for this outage
      }
      throw e;
    }
  }

  async checkAll(): Promise<{ checked: number; lost: number }> {
    const records = await this.prisma.hosted_dns_records.findMany({
      where: { disabled_at: null, domain: { deleted_at: null } },
      include: { domain: { select: { name: true } } },
    });
    const results = await Promise.all(
      records.map(async (record) => {
        try {
          const r = await this.checkRecord(record);
          return r.status === 'MISSING' || r.status === 'MISPOINTED' ? 1 : 0;
        } catch (e) {
          this.logger.warn(
            `Hosted connection check failed record=${record.id}: ${e instanceof Error ? e.message : 'unknown'}`,
          );
          return 0;
        }
      }),
    );
    const lost = results.reduce<number>((sum, n) => sum + n, 0);
    return { checked: records.length, lost };
  }
}
