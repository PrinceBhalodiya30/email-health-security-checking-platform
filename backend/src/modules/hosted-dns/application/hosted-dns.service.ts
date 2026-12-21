import { randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  DNS_RESOLVER,
  DnsResolver,
} from '../../../infrastructure/dns/dns-resolver.interface';
import { WorkspaceAccessService } from '../../workspaces/application/workspace-access.service';
import { dmarcEnforcementBlock } from '../../cloudflare/domain/dmarc-enforcement-gate';
import { HostedKind, HostedZoneProvider } from '../domain/dns-wire';
import { SpfError, buildHostedSpf } from '../domain/spf-builder';
import { withAuditContext } from '../../../common/audit/with-audit-context';

export const DMARC_POLICIES = ['none', 'quarantine', 'reject'] as const;
export type DmarcPolicy = (typeof DMARC_POLICIES)[number];

const SERVE_CACHE_MS = 5_000;

export function renderDmarc(policy: DmarcPolicy, rua: string | null): string {
  return `v=DMARC1; p=${policy}${rua ? `; rua=mailto:${rua}` : ''}`;
}

type HostedRow = Prisma.hosted_dns_recordsGetPayload<object>;

/**
 * A hosted record may only be served / refreshed while it is enabled AND its
 * domain and workspace are live. Defence in depth on top of the disable-on-delete
 * cleanup, so a missed delete path can never expose a TXT record.
 */
export const SERVABLE_SCOPE = {
  disabled_at: null,
  domain: { deleted_at: null },
  workspace: { deleted_at: null },
} as const;

@Injectable()
export class HostedDnsService implements HostedZoneProvider {
  private readonly logger = new Logger(HostedDnsService.name);
  private readonly cache = new Map<
    string,
    { at: number; value: string | null }
  >();

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: WorkspaceAccessService,
    private readonly config: ConfigService,
    @Inject(DNS_RESOLVER) private readonly resolver: DnsResolver,
  ) {}

  get zone(): string {
    return (
      this.config.get<string>(
        'HOSTED_DNS_ZONE',
        'hosted.domainpulse.example',
      ) ?? 'hosted.domainpulse.example'
    )
      .toLowerCase()
      .replace(/\.$/, '');
  }

  hostFor(label: string, kind: HostedKind): string {
    return `${label}._${kind === 'DMARC' ? 'dmarc' : 'spf'}.${this.zone}`;
  }

  // ---- DNS server side ------------------------------------------------

  /** Live: reads the database (5s cache) so edits are served almost at once. */
  async findTxt(label: string, kind: HostedKind): Promise<string | null> {
    const key = `${kind}:${label}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < SERVE_CACHE_MS) return hit.value;
    const row = await this.prisma.hosted_dns_records.findFirst({
      where: { hosted_label: label, kind, ...SERVABLE_SCOPE },
      select: { rendered_value: true },
    });
    const value = row?.rendered_value ?? null;
    if (this.cache.size > 5000) this.cache.clear();
    this.cache.set(key, { at: Date.now(), value });
    return value;
  }

  // ---- authorisation --------------------------------------------------

  private async authoriseDomain(
    userId: string,
    domainId: string,
    level: 'view' | 'operate',
  ) {
    const workspaceId = await this.access.getWorkspaceIdForDomain(
      userId,
      domainId,
    );
    if (!workspaceId) throw new NotFoundException('Domain not found.');
    const membership = await this.access.assertMembership(userId, workspaceId);
    if (level === 'operate') this.access.assertCanOperate(membership);
    else this.access.assertCanView(membership);
    const domain = await this.prisma.domains.findFirst({
      where: { id: domainId, workspace_id: workspaceId, deleted_at: null },
      select: { id: true, name: true, verification_status: true },
    });
    if (!domain) throw new NotFoundException('Domain not found.');
    if (level === 'operate' && domain.verification_status !== 'VERIFIED') {
      throw new ConflictException(
        'Verify ownership of this domain before using hosted DNS.',
      );
    }
    return { workspaceId, domain };
  }

  private view(row: HostedRow, domainName: string) {
    const host = this.hostFor(row.hosted_label, row.kind);
    return {
      id: row.id,
      kind: row.kind,
      policy: row.dmarc_policy,
      rua: row.dmarc_rua,
      services: row.spf_services as string[],
      ipRanges: row.spf_ip_ranges as string[],
      linkedRecordIds: row.spf_linked_record_ids as string[],
      renderedValue: row.rendered_value,
      lookupCount: row.lookup_count,
      version: row.version,
      active: row.disabled_at === null,
      hostedHost: host,
      setup:
        row.kind === 'DMARC'
          ? { type: 'CNAME', host: `_dmarc.${domainName}`, value: host }
          : { type: 'TXT', host: domainName, value: `v=spf1 redirect=${host}` },
    };
  }

  async list(userId: string, domainId: string) {
    const { domain } = await this.authoriseDomain(userId, domainId, 'view');
    const rows = await this.prisma.hosted_dns_records.findMany({
      where: { domain_id: domainId },
      include: { checks: { orderBy: { checked_at: 'desc' }, take: 1 } },
    });
    return rows.map((r) => ({
      ...this.view(r, domain.name),
      connection: r.checks[0]
        ? { status: r.checks[0].status, checkedAt: r.checks[0].checked_at }
        : null,
    }));
  }

  // ---- DMARC ----------------------------------------------------------

  async upsertDmarc(
    userId: string,
    domainId: string,
    input: { policy: DmarcPolicy; rua?: string | null },
  ) {
    if (!DMARC_POLICIES.includes(input.policy)) {
      throw new BadRequestException(
        'Policy must be none, quarantine or reject.',
      );
    }
    const { workspaceId, domain } = await this.authoriseDomain(
      userId,
      domainId,
      'operate',
    );
    const readiness =
      input.policy === 'none'
        ? null
        : await this.prisma.dmarc_readiness_snapshots.findFirst({
            where: { domain_id: domainId },
            orderBy: { computed_at: 'desc' },
            select: { status: true, computed_at: true },
          });
    const block = dmarcEnforcementBlock(
      input.policy,
      readiness
        ? { status: readiness.status, computedAt: readiness.computed_at }
        : null,
    );
    if (block) throw new UnprocessableEntityException(block);
    let rua = input.rua?.trim() || null;
    if (!rua) {
      const reporting = await this.prisma.dmarc_reporting_addresses.findFirst({
        where: { domain_id: domainId, active: true },
        select: { reporting_address: true },
      });
      rua = reporting?.reporting_address ?? null;
    }
    const value = renderDmarc(input.policy, rua);
    const existing = await this.prisma.hosted_dns_records.findUnique({
      where: { domain_id_kind: { domain_id: domainId, kind: 'DMARC' } },
    });
    const row = existing
      ? await this.prisma.hosted_dns_records.update({
          where: { id: existing.id },
          data: {
            dmarc_policy: input.policy,
            dmarc_rua: rua,
            rendered_value: value,
            version: { increment: 1 },
            disabled_at: null,
            updated_at: new Date(),
          },
        })
      : await this.prisma.hosted_dns_records.create({
          data: {
            workspace_id: workspaceId,
            domain_id: domainId,
            kind: 'DMARC',
            hosted_label: randomBytes(10).toString('hex'),
            dmarc_policy: input.policy,
            dmarc_rua: rua,
            rendered_value: value,
            created_by_user_id: userId,
          },
        });
    this.cache.clear();
    await this.audit(
      userId,
      existing ? 'hosted_dmarc.updated' : 'hosted_dmarc.created',
      row.id,
      {
        domainId,
        policy: input.policy,
        previousPolicy: existing?.dmarc_policy ?? null,
      },
    );
    return this.view(row, domain.name);
  }

  // ---- SPF ------------------------------------------------------------

  private async resolveLinked(
    workspaceId: string,
    selfId: string | null,
    ids: string[],
  ) {
    if (ids.length === 0) return [];
    const rows = await this.prisma.hosted_dns_records.findMany({
      where: {
        id: { in: ids },
        workspace_id: workspaceId,
        kind: 'SPF',
        disabled_at: null,
      },
    });
    if (rows.length !== new Set(ids).size) {
      throw new NotFoundException(
        'A linked SPF record was not found in this workspace.',
      );
    }
    if (selfId) await this.assertNoCycle(selfId, rows);
    return rows.map((r) => ({
      host: this.hostFor(r.hosted_label, 'SPF'),
      ownLookups: r.lookup_count - 1,
    }));
  }

  private async assertNoCycle(
    selfId: string,
    direct: HostedRow[],
  ): Promise<void> {
    const seen = new Set<string>();
    const stack = [...direct];
    while (stack.length) {
      const current = stack.pop() as HostedRow;
      if (current.id === selfId) {
        throw new UnprocessableEntityException(
          'Linked SPF records cannot form a loop.',
        );
      }
      if (seen.has(current.id)) continue;
      seen.add(current.id);
      const next = current.spf_linked_record_ids as string[];
      if (next.length) {
        stack.push(
          ...(await this.prisma.hosted_dns_records.findMany({
            where: { id: { in: next } },
          })),
        );
      }
    }
  }

  private mapSpfError(e: unknown): never {
    if (e instanceof SpfError)
      throw new UnprocessableEntityException(e.message);
    throw e;
  }

  async upsertSpf(
    userId: string,
    domainId: string,
    input: {
      services: string[];
      ipRanges: string[];
      linkedRecordIds: string[];
    },
  ) {
    const { workspaceId, domain } = await this.authoriseDomain(
      userId,
      domainId,
      'operate',
    );
    const existing = await this.prisma.hosted_dns_records.findUnique({
      where: { domain_id_kind: { domain_id: domainId, kind: 'SPF' } },
    });
    const linked = await this.resolveLinked(
      workspaceId,
      existing?.id ?? null,
      input.linkedRecordIds,
    );
    let built;
    try {
      built = await buildHostedSpf(this.resolver, {
        services: input.services,
        ipRanges: input.ipRanges,
        linked,
      });
    } catch (e) {
      this.mapSpfError(e);
    }
    const data = {
      spf_services: input.services as unknown as Prisma.InputJsonValue,
      spf_ip_ranges: input.ipRanges as unknown as Prisma.InputJsonValue,
      spf_linked_record_ids:
        input.linkedRecordIds as unknown as Prisma.InputJsonValue,
      rendered_value: built.value,
      lookup_count: built.lookupCount,
      last_refreshed_at: new Date(),
    };
    const row = existing
      ? await this.prisma.hosted_dns_records.update({
          where: { id: existing.id },
          data: {
            ...data,
            version: { increment: 1 },
            disabled_at: null,
            updated_at: new Date(),
          },
        })
      : await this.prisma.hosted_dns_records.create({
          data: {
            ...data,
            workspace_id: workspaceId,
            domain_id: domainId,
            kind: 'SPF',
            hosted_label: randomBytes(10).toString('hex'),
            created_by_user_id: userId,
          },
        });
    this.cache.clear();
    await this.audit(
      userId,
      existing ? 'hosted_spf.updated' : 'hosted_spf.created',
      row.id,
      {
        domainId,
        lookupCount: built.lookupCount,
        flattened: built.flattened,
      },
    );
    return { ...this.view(row, domain.name), flattened: built.flattened };
  }

  /** The active hosted record a user may re-check right now (operators only). */
  async recordForCheck(userId: string, domainId: string, kind: HostedKind) {
    await this.authoriseDomain(userId, domainId, 'operate');
    const row = await this.prisma.hosted_dns_records.findUnique({
      where: { domain_id_kind: { domain_id: domainId, kind } },
      include: { domain: { select: { name: true } } },
    });
    if (!row || row.disabled_at) {
      throw new NotFoundException('Hosted record not found.');
    }
    return row;
  }

  async disable(userId: string, domainId: string, kind: HostedKind) {
    await this.authoriseDomain(userId, domainId, 'operate');
    const row = await this.prisma.hosted_dns_records.findUnique({
      where: { domain_id_kind: { domain_id: domainId, kind } },
    });
    if (!row) throw new NotFoundException('Hosted record not found.');
    if (!row.disabled_at) {
      await this.prisma.hosted_dns_records.update({
        where: { id: row.id },
        data: { disabled_at: new Date(), updated_at: new Date() },
      });
      this.cache.clear();
      await this.audit(
        userId,
        `hosted_${kind.toLowerCase()}.disabled`,
        row.id,
        { domainId },
      );
    }
    return { id: row.id, active: false };
  }

  /**
   * Daily job: rebuild every active hosted SPF record so provider IP/include
   * changes are picked up and the 10-lookup budget is re-verified. A record
   * whose providers cannot be read right now keeps serving its last good value.
   */
  async refreshSpfRecords(): Promise<{
    refreshed: number;
    changed: number;
    failed: number;
  }> {
    const rows = await this.prisma.hosted_dns_records.findMany({
      where: { kind: 'SPF', ...SERVABLE_SCOPE },
    });
    // Leaves first so linked parents see up-to-date child lookup counts.
    rows.sort(
      (a, b) =>
        (a.spf_linked_record_ids as string[]).length -
        (b.spf_linked_record_ids as string[]).length,
    );
    let changed = 0;
    let failed = 0;
    for (const row of rows) {
      try {
        const linked = await this.resolveLinked(
          row.workspace_id,
          null,
          row.spf_linked_record_ids as string[],
        );
        const built = await buildHostedSpf(this.resolver, {
          services: row.spf_services as string[],
          ipRanges: row.spf_ip_ranges as string[],
          linked,
        });
        const differs =
          built.value !== row.rendered_value ||
          built.lookupCount !== row.lookup_count;
        await this.prisma.hosted_dns_records.update({
          where: { id: row.id },
          data: {
            last_refreshed_at: new Date(),
            ...(differs
              ? {
                  rendered_value: built.value,
                  lookup_count: built.lookupCount,
                  version: { increment: 1 },
                  updated_at: new Date(),
                }
              : {}),
          },
        });
        if (differs) changed += 1;
      } catch (e) {
        failed += 1;
        this.logger.warn(
          `Hosted SPF refresh skipped record=${row.id}: ${e instanceof Error ? e.message : 'unknown'}`,
        );
      }
    }
    this.cache.clear();
    return { refreshed: rows.length - failed, changed, failed };
  }

  private async audit(
    userId: string,
    action: string,
    entityId: string,
    after: Record<string, unknown>,
  ) {
    await this.prisma.audit_logs.create({
      data: withAuditContext({
        actor_user_id: userId,
        action,
        entity_type: 'hosted_dns_record',
        entity_id: entityId,
        after: after as Prisma.InputJsonValue,
      }),
    });
  }
}
