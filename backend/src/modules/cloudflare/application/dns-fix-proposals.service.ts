import { plainToInstance } from 'class-transformer';
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { FixParams } from './cloudflare-fix.logic';
import { AdminDnsFixListView } from '../presentation/admin-dns-fix.view';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { WorkspaceAccessService } from '../../workspaces/application/workspace-access.service';
import { CloudflareAlertsService } from './cloudflare-alerts.service';
import { openServiceJobIdForDomain } from './service-job-link';
import {
  CLOUDFLARE_ACTIONS,
  CloudflareAction,
  CloudflareService,
} from './cloudflare.service';

export const PROPOSAL_TTL_DAYS = 7;
/** Version of the consent wording shown to the customer; bump when the text changes. */
export const ADMIN_APPLY_CONSENT_VERSION = 'v1';
const DAY_MS = 86_400_000;
const ADMIN_PAGE_SIZE_DEFAULT = 20;
const ADMIN_PAGE_SIZE_MAX = 50;
const RECORD_PREVIEW_CHARS = 200;

/**
 * `plan` holds the exact ops that were proposed. Older rows store the bare
 * array; newer ones wrap it with the validated parameters so the same fix can
 * be re-planned at approval time.
 */
export function readPlan(plan: Prisma.JsonValue | null): {
  changes: unknown;
  params: FixParams | undefined;
} {
  if (plan && typeof plan === 'object' && !Array.isArray(plan)) {
    const p = plan as { changes?: unknown; params?: unknown };
    return {
      changes: p.changes ?? null,
      params: p.params && typeof p.params === 'object' ? p.params : undefined,
    };
  }
  return { changes: plan, params: undefined };
}

export interface AdminListInput {
  status?: string;
  q?: string;
  page?: number;
  pageSize?: number;
}

const shorten = (v: string) =>
  v.length > RECORD_PREVIEW_CHARS ? `${v.slice(0, RECORD_PREVIEW_CHARS)}…` : v;

const stringAnswers = (answers: Prisma.JsonValue): string[] =>
  Array.isArray(answers)
    ? answers.filter((a): a is string => typeof a === 'string')
    : [];

type Row = Prisma.dns_fix_proposalsGetPayload<{
  include: {
    domain: { select: { name: true } };
    workspace: { select: { name: true } };
    requested_by: { select: { email: true } };
  };
}>;

function view(r: Row) {
  const { changes, params } = readPlan(r.plan);
  return {
    id: r.id,
    workspaceId: r.workspace_id,
    workspaceName: r.workspace.name,
    domainId: r.domain_id,
    domain: r.domain.name,
    status: r.status,
    requestNote: r.request_note,
    requestedBy: r.requested_by.email,
    action: r.action,
    service: r.service,
    params: params ?? null,
    changes,
    resultNote: r.result_note,
    expiresAt: r.expires_at,
    createdAt: r.created_at,
    decidedAt: r.decided_at,
    appliedAt: r.applied_at,
    adminApplyAuthorized: r.admin_apply_authorized_at !== null,
    adminApplyAuthorizedAt: r.admin_apply_authorized_at,
    // Only adminApply sets applied_by_user_id; a customer approval never does.
    appliedByStaff: r.applied_by_user_id !== null,
  };
}

const include = {
  domain: { select: { name: true } },
  workspace: { select: { name: true } },
  requested_by: { select: { email: true } },
} as const;

/**
 * Staff-assisted DNS fixes. The customer asks for help, staff propose an exact
 * change, and the change is applied ONLY when a workspace owner/admin approves
 * it. Staff never see the token. Staff can apply a fix themselves ONLY when
 * the customer explicitly authorised direct apply on the request (see adminApply).
 */
@Injectable()
export class DnsFixProposalsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: WorkspaceAccessService,
    private readonly cloudflare: CloudflareService,
    private readonly alerts: CloudflareAlertsService,
  ) {}

  private async audit(
    userId: string,
    action: string,
    id: string,
    after: Record<string, unknown>,
  ) {
    await this.prisma.audit_logs.create({
      data: {
        actor_user_id: userId,
        action,
        entity_type: 'dns_fix_proposal',
        entity_id: id,
        after: after as Prisma.InputJsonValue,
      },
    });
  }

  private async expireStale(workspaceId?: string): Promise<void> {
    await this.prisma.dns_fix_proposals.updateMany({
      where: {
        status: 'PROPOSED',
        expires_at: { lt: new Date() },
        ...(workspaceId ? { workspace_id: workspaceId } : {}),
      },
      data: {
        status: 'EXPIRED',
        result_note: 'Not approved in time.',
        updated_at: new Date(),
      },
    });
  }

  // ---- customer side ---------------------------------------------------

  async request(
    userId: string,
    domainId: string,
    note: string | undefined,
    allowAdminApply = false,
  ) {
    const workspaceId = await this.access.getWorkspaceIdForDomain(
      userId,
      domainId,
    );
    if (!workspaceId) throw new NotFoundException('Domain not found.');
    const membership = await this.access.assertMembership(userId, workspaceId);
    this.access.assertCanOperate(membership);
    const domain = await this.prisma.domains.findFirst({
      where: { id: domainId, workspace_id: workspaceId, deleted_at: null },
      select: { id: true, verification_status: true },
    });
    if (!domain) throw new NotFoundException('Domain not found.');
    if (domain.verification_status !== 'VERIFIED') {
      throw new ConflictException('Verify ownership of this domain first.');
    }
    await this.expireStale(workspaceId);
    const serviceJobId = await openServiceJobIdForDomain(this.prisma, domainId);
    try {
      const row = await this.prisma.dns_fix_proposals.create({
        data: {
          workspace_id: workspaceId,
          domain_id: domainId,
          service_job_id: serviceJobId,
          requested_by_user_id: userId,
          request_note: note?.trim() || null,
          ...(allowAdminApply
            ? {
                admin_apply_authorized_at: new Date(),
                admin_apply_authorized_by_user_id: userId,
                admin_apply_consent_version: ADMIN_APPLY_CONSENT_VERSION,
              }
            : {}),
        },
        include,
      });
      await this.audit(userId, 'dns_fix.requested', row.id, {
        domainId,
        workspaceId,
        adminApplyAuthorized: allowAdminApply,
        consentVersion: allowAdminApply ? ADMIN_APPLY_CONSENT_VERSION : null,
      });
      return view(row);
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        throw new ConflictException(
          'There is already an open help request for this domain.',
        );
      }
      throw e;
    }
  }

  async list(userId: string, workspaceId: string) {
    const membership = await this.access.assertMembership(userId, workspaceId);
    this.access.assertCanView(membership);
    await this.expireStale(workspaceId);
    const rows = await this.prisma.dns_fix_proposals.findMany({
      where: { workspace_id: workspaceId },
      orderBy: { created_at: 'desc' },
      take: 50,
      include,
    });
    return rows.map(view);
  }

  private async loadForCustomer(
    userId: string,
    workspaceId: string,
    id: string,
  ) {
    const membership = await this.access.assertMembership(userId, workspaceId);
    this.access.assertCanAdmin(membership);
    await this.expireStale(workspaceId);
    const row = await this.prisma.dns_fix_proposals.findFirst({
      where: { id, workspace_id: workspaceId },
      include,
    });
    if (!row) throw new NotFoundException('Proposal not found.');
    return row;
  }

  async approve(userId: string, workspaceId: string, id: string) {
    const row = await this.loadForCustomer(userId, workspaceId, id);
    if (row.status !== 'PROPOSED' || !row.action || !row.proposed_by_user_id) {
      throw new ConflictException('This proposal can no longer be approved.');
    }
    // Claim atomically so a double click cannot apply the change twice.
    const claim = await this.prisma.dns_fix_proposals.updateMany({
      where: { id, status: 'PROPOSED', decided_at: null },
      data: {
        decided_at: new Date(),
        decided_by_user_id: userId,
        updated_at: new Date(),
      },
    });
    if (claim.count !== 1) {
      throw new ConflictException('This proposal is already being processed.');
    }
    const stored = readPlan(row.plan);
    try {
      const result = await this.cloudflare.applyFor(
        workspaceId,
        row.domain_id,
        {
          action: row.action as CloudflareAction,
          service: row.service ?? undefined,
          params: stored.params,
        },
        { userId, proposalId: id, proposedBy: row.proposed_by_user_id },
        stored.changes,
      );
      const done = await this.prisma.dns_fix_proposals.update({
        where: { id },
        data: {
          status: 'APPLIED',
          applied_at: new Date(),
          result_note:
            result.status === 'VERIFICATION_PENDING'
              ? 'Applied in Cloudflare; confirmation is still pending. Check the DNS history.'
              : null,
          updated_at: new Date(),
        },
        include,
      });
      await this.audit(userId, 'dns_fix.approved_and_applied', id, {
        applied: result.applied,
      });
      return view(done);
    } catch (e) {
      const stale = e instanceof ConflictException;
      const message =
        e instanceof Error ? e.message : 'Could not apply the change.';
      await this.prisma.dns_fix_proposals.update({
        where: { id },
        data: {
          status: stale ? 'EXPIRED' : 'FAILED',
          result_note: message.slice(0, 500),
          updated_at: new Date(),
        },
      });
      await this.audit(userId, 'dns_fix.apply_failed', id, {
        stale,
        message: message.slice(0, 200),
      });
      throw e;
    }
  }

  async reject(userId: string, workspaceId: string, id: string) {
    const row = await this.loadForCustomer(userId, workspaceId, id);
    if (row.status !== 'PROPOSED' && row.status !== 'REQUESTED') {
      throw new ConflictException('This proposal is already closed.');
    }
    const updated = await this.prisma.dns_fix_proposals.update({
      where: { id },
      data: {
        status: 'REJECTED',
        decided_at: new Date(),
        decided_by_user_id: userId,
        updated_at: new Date(),
      },
      include,
    });
    await this.audit(userId, 'dns_fix.rejected', id, { workspaceId });
    return view(updated);
  }

  // ---- platform staff side --------------------------------------------

  /**
   * Triage list for platform staff: filtered, searchable, paginated, and each
   * request carries what staff need to diagnose it without opening anything
   * else. Never includes tokens or any Cloudflare secret.
   */
  async adminList(input: AdminListInput = {}): Promise<AdminDnsFixListView> {
    await this.expireStale();
    const page = Math.max(1, Math.floor(input.page ?? 1));
    const pageSize = Math.min(
      ADMIN_PAGE_SIZE_MAX,
      Math.max(1, Math.floor(input.pageSize ?? ADMIN_PAGE_SIZE_DEFAULT)),
    );
    const q = input.q?.trim();
    const search: Prisma.dns_fix_proposalsWhereInput = q
      ? {
          OR: [
            { domain: { name: { contains: q, mode: 'insensitive' } } },
            { workspace: { name: { contains: q, mode: 'insensitive' } } },
          ],
        }
      : {};
    const where: Prisma.dns_fix_proposalsWhereInput = {
      ...search,
      ...(input.status ? { status: input.status as never } : {}),
    };
    const [total, rows, grouped] = await Promise.all([
      this.prisma.dns_fix_proposals.count({ where }),
      this.prisma.dns_fix_proposals.findMany({
        where,
        orderBy: { created_at: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include,
      }),
      this.prisma.dns_fix_proposals.groupBy({
        by: ['status'],
        where: search,
        _count: { _all: true },
      }),
    ]);
    const context = await this.diagnostics(rows);
    const counts: Record<string, number> = {};
    for (const g of grouped) counts[g.status] = g._count._all;
    return plainToInstance(
      AdminDnsFixListView,
      {
        items: rows.map((r) => ({
          ...view(r),
          ...context.get(r.id),
        })),
        total,
        page,
        pageSize,
        counts,
      },
      { excludeExtraneousValues: true },
    );
  }

  /** Domain verification, Cloudflare state and the latest scan, per request. */
  private async diagnostics(rows: Row[]) {
    const out = new Map<
      string,
      {
        domainVerified: boolean;
        cloudflare: {
          connected: boolean;
          connectionCount: number;
          connectionLabel: string | null;
          zoneBound: boolean;
          zoneName: string | null;
        };
        scan: {
          score: number | null;
          grade: string | null;
          scannedAt: Date | null;
          checks: Array<{
            type: 'SPF' | 'DKIM' | 'DMARC';
            status: string | null;
            summary: string | null;
            records: string[];
          }>;
        } | null;
      }
    >();
    if (rows.length === 0) return out;
    const domainIds = [...new Set(rows.map((r) => r.domain_id))];
    const workspaceIds = [...new Set(rows.map((r) => r.workspace_id))];
    const [domains, zones, connections] = await Promise.all([
      this.prisma.domains.findMany({
        where: { id: { in: domainIds } },
        select: {
          id: true,
          name: true,
          verification_status: true,
          last_scan_id: true,
        },
      }),
      this.prisma.cloudflare_domain_zones.findMany({
        where: { domain_id: { in: domainIds } },
        select: { domain_id: true, zone_name: true, connection_id: true },
      }),
      this.prisma.cloudflare_connections.findMany({
        where: {
          workspace_id: { in: workspaceIds },
          status: 'ACTIVE',
          revoked_at: null,
        },
        select: { id: true, workspace_id: true, label: true },
      }),
    ]);
    const scanIds = domains
      .map((d) => d.last_scan_id)
      .filter((v): v is string => Boolean(v));
    const [scans, checks, records] = scanIds.length
      ? await Promise.all([
          this.prisma.scans.findMany({
            where: { id: { in: scanIds } },
            select: {
              id: true,
              score_total: true,
              grade: true,
              created_at: true,
            },
          }),
          this.prisma.scan_checks.findMany({
            where: {
              scan_id: { in: scanIds },
              check_type: { in: ['SPF', 'DKIM', 'DMARC'] },
            },
            select: {
              scan_id: true,
              check_type: true,
              status: true,
              summary: true,
            },
          }),
          this.prisma.dns_records.findMany({
            where: {
              scan_id: { in: scanIds },
              record_type: { in: ['TXT', 'CNAME'] },
              OR: domains.flatMap((d) => [
                {
                  query_name: {
                    in: [
                      d.name.toLowerCase(),
                      `_dmarc.${d.name.toLowerCase()}`,
                    ],
                  },
                },
                {
                  query_name: {
                    endsWith: `._domainkey.${d.name.toLowerCase()}`,
                  },
                },
              ]),
            },
            select: {
              scan_id: true,
              query_name: true,
              record_type: true,
              answers: true,
            },
          }),
        ])
      : [[], [], []];
    for (const r of rows) {
      const d = domains.find((x) => x.id === r.domain_id);
      const zone = zones.find((z) => z.domain_id === r.domain_id);
      const wsConns = connections.filter(
        (c) => c.workspace_id === r.workspace_id,
      );
      const conn = wsConns.find((c) => c.id === zone?.connection_id) ?? null;
      const scan = scans.find((s) => s.id === d?.last_scan_id) ?? null;
      const name = d?.name.toLowerCase() ?? '';
      const scanRecords = records.filter((x) => x.scan_id === scan?.id);
      const spf = scanRecords
        .filter((x) => x.query_name === name && x.record_type === 'TXT')
        .flatMap((x) => stringAnswers(x.answers))
        .filter((a) => /^v=spf1/i.test(a));
      const dmarc = scanRecords
        .filter((x) => x.query_name === `_dmarc.${name}`)
        .flatMap((x) => stringAnswers(x.answers))
        .filter((a) => /^v=dmarc1/i.test(a));
      const dkim = scanRecords
        .filter((x) => x.query_name.endsWith(`._domainkey.${name}`))
        .flatMap((x) =>
          stringAnswers(x.answers).map(
            (a) => `${x.query_name.split('._domainkey.')[0]}: ${a}`,
          ),
        );
      const byType = {
        SPF: spf,
        DKIM: dkim,
        DMARC: dmarc,
      } as const;
      out.set(r.id, {
        domainVerified: d?.verification_status === 'VERIFIED',
        cloudflare: {
          connected: wsConns.length > 0,
          connectionCount: wsConns.length,
          connectionLabel: conn?.label ?? null,
          zoneBound: Boolean(zone),
          zoneName: zone?.zone_name ?? null,
        },
        scan: scan
          ? {
              score: scan.score_total,
              grade: scan.grade,
              scannedAt: scan.created_at,
              checks: (['SPF', 'DKIM', 'DMARC'] as const).map((type) => {
                const c = checks.find(
                  (x) => x.scan_id === scan.id && x.check_type === type,
                );
                return {
                  type,
                  status: c?.status ?? null,
                  summary: c?.summary ?? null,
                  records: byType[type].slice(0, 5).map(shorten),
                };
              }),
            }
          : null,
      });
    }
    return out;
  }

  /**
   * Exact before/after for a would-be proposal. Read-only: nothing is saved,
   * no customer is notified, and no token or secret is returned.
   */
  async adminPreview(
    id: string,
    input: { action: CloudflareAction; service?: string; params?: FixParams },
  ) {
    if (!CLOUDFLARE_ACTIONS.includes(input.action)) {
      throw new UnprocessableEntityException('Unsupported fix action.');
    }
    const row = await this.prisma.dns_fix_proposals.findUnique({
      where: { id },
      include,
    });
    if (!row) throw new NotFoundException('Request not found.');
    if (row.status !== 'REQUESTED' && row.status !== 'PROPOSED') {
      throw new ConflictException('This request is closed.');
    }
    if (!(await this.cloudflare.isConnected(row.workspace_id))) {
      throw new ConflictException(
        'This customer has not connected Cloudflare. Handle it manually and close the request.',
      );
    }
    const plan = await this.cloudflare.planFor(
      row.workspace_id,
      row.domain_id,
      input,
    );
    return {
      zone: plan.zone,
      blocked: plan.blocked,
      params: plan.params,
      changes: plan.changes,
    };
  }

  async adminPropose(
    staffId: string,
    id: string,
    input: { action: CloudflareAction; service?: string; params?: FixParams },
  ) {
    if (!CLOUDFLARE_ACTIONS.includes(input.action)) {
      throw new UnprocessableEntityException('Unsupported fix action.');
    }
    await this.expireStale();
    const row = await this.prisma.dns_fix_proposals.findUnique({
      where: { id },
      include,
    });
    if (!row) throw new NotFoundException('Request not found.');
    if (row.status !== 'REQUESTED' && row.status !== 'PROPOSED') {
      throw new ConflictException(
        'This request is closed. The customer must open a new one.',
      );
    }
    if (!(await this.cloudflare.isConnected(row.workspace_id))) {
      throw new ConflictException(
        'This customer has not connected Cloudflare. Handle it manually and close the request.',
      );
    }
    const plan = await this.cloudflare.planFor(
      row.workspace_id,
      row.domain_id,
      input,
    );
    if (plan.blocked) throw new UnprocessableEntityException(plan.blocked);
    if (plan.changes.every((c) => c.op === 'noop')) {
      throw new ConflictException('Nothing needs to change for this fix.');
    }
    const expiresAt = new Date(Date.now() + PROPOSAL_TTL_DAYS * DAY_MS);
    const updated = await this.prisma.dns_fix_proposals.update({
      where: { id },
      data: {
        status: 'PROPOSED',
        action: input.action,
        service: input.service ?? null,
        plan: {
          params: plan.params ?? null,
          changes: plan.changes,
        } as unknown as Prisma.InputJsonValue,
        proposed_by_user_id: staffId,
        expires_at: expiresAt,
        decided_at: null,
        decided_by_user_id: null,
        updated_at: new Date(),
      },
      include,
    });
    await this.audit(staffId, 'dns_fix.proposed', id, {
      action: input.action,
      service: input.service ?? null,
      workspaceId: row.workspace_id,
      revised: row.status === 'PROPOSED',
    });
    await this.alerts.notifyAdmins({
      workspaceId: updated.workspace_id,
      domainId: updated.domain_id,
      type: 'DNS_FIX_PROPOSED',
      severity: 'MEDIUM',
      title: `${updated.domain.name}: a DNS fix is waiting for your approval`,
      body: 'Our team has proposed a DNS change for your domain. Nothing changes until you review and approve it.',
      recommendedAction:
        'Open Cloudflare in the dashboard to review and approve or reject the change.',
      payload: { proposalId: updated.id },
      dedupeSeed: `${updated.id}:${updated.updated_at.toISOString()}`,
    });
    return view(updated);
  }

  /**
   * Applies a fix directly, without a second customer click. Allowed only when
   * the customer explicitly authorised it on this request. The previewed
   * `changes` must still match live DNS, so staff never apply a diff they did
   * not see. The token is decrypted only inside CloudflareService.
   */
  async adminApply(
    staffId: string,
    id: string,
    input: {
      action: CloudflareAction;
      service?: string;
      params?: FixParams;
    },
    expectedChanges: unknown,
  ) {
    if (!CLOUDFLARE_ACTIONS.includes(input.action)) {
      throw new UnprocessableEntityException('Unsupported fix action.');
    }
    if (!Array.isArray(expectedChanges) || expectedChanges.length === 0) {
      throw new UnprocessableEntityException(
        'Preview the change first, then apply exactly what you previewed.',
      );
    }
    await this.expireStale();
    const row = await this.prisma.dns_fix_proposals.findUnique({
      where: { id },
      include,
    });
    if (!row) throw new NotFoundException('Request not found.');
    if (row.status !== 'REQUESTED' && row.status !== 'PROPOSED') {
      throw new ConflictException('This request is closed.');
    }
    if (!row.admin_apply_authorized_at) {
      throw new ForbiddenException(
        'The customer has not authorised direct apply for this request. Propose the fix instead.',
      );
    }
    if (!(await this.cloudflare.isConnected(row.workspace_id))) {
      throw new ConflictException(
        'This customer has not connected Cloudflare. Handle it manually and close the request.',
      );
    }
    const domain = await this.prisma.domains.findFirst({
      where: { id: row.domain_id, deleted_at: null },
      select: { verification_status: true },
    });
    if (domain?.verification_status !== 'VERIFIED') {
      throw new ConflictException('This domain is no longer verified.');
    }
    // Claim atomically so concurrent clicks cannot apply twice.
    const claim = await this.prisma.dns_fix_proposals.updateMany({
      where: {
        id,
        status: { in: ['REQUESTED', 'PROPOSED'] },
        decided_at: null,
        admin_apply_authorized_at: { not: null },
      },
      data: {
        decided_at: new Date(),
        decided_by_user_id: staffId,
        applied_by_user_id: staffId,
        updated_at: new Date(),
      },
    });
    if (claim.count !== 1) {
      throw new ConflictException('This request is already being processed.');
    }
    try {
      const result = await this.cloudflare.applyFor(
        row.workspace_id,
        row.domain_id,
        input,
        { userId: staffId, proposalId: id, proposedBy: staffId },
        expectedChanges,
      );
      if (result.status === 'UNCHANGED') {
        throw new ConflictException('Nothing needs to change for this fix.');
      }
      const done = await this.prisma.dns_fix_proposals.update({
        where: { id },
        data: {
          status: 'APPLIED',
          action: input.action,
          service: input.service ?? null,
          plan: {
            params: input.params ?? null,
            changes: result.changes,
          } as unknown as Prisma.InputJsonValue,
          proposed_by_user_id: row.proposed_by_user_id ?? staffId,
          applied_at: new Date(),
          result_note:
            result.status === 'VERIFICATION_PENDING'
              ? 'Applied in Cloudflare; confirmation is still pending. Check the DNS history.'
              : null,
          updated_at: new Date(),
        },
        include,
      });
      await this.audit(staffId, 'dns_fix.admin_applied', id, {
        workspaceId: row.workspace_id,
        action: input.action,
        service: input.service ?? null,
        applied: result.applied,
        verification: result.status,
        changes: result.changes,
        consentVersion: row.admin_apply_consent_version,
      });
      await this.alerts.notifyAdmins({
        workspaceId: done.workspace_id,
        domainId: done.domain_id,
        type: 'DNS_FIX_APPLIED',
        severity: 'LOW',
        title: `${done.domain.name}: our team applied a DNS fix`,
        body: `Under your authorisation, we changed ${result.applied} DNS record${result.applied === 1 ? '' : 's'} in your Cloudflare zone. Verification: ${result.status === 'VERIFICATION_PENDING' ? 'still pending' : 'confirmed'}.`,
        recommendedAction:
          'Open Cloudflare in the dashboard to review the exact change. You can roll it back from there.',
        payload: { proposalId: done.id },
        dedupeSeed: `${done.id}:applied`,
      });
      return view(done);
    } catch (e) {
      const stale = e instanceof ConflictException;
      const message =
        e instanceof Error ? e.message : 'Could not apply the change.';
      await this.prisma.dns_fix_proposals.update({
        where: { id },
        data: {
          status: stale ? 'EXPIRED' : 'FAILED',
          result_note: message.slice(0, 500),
          updated_at: new Date(),
        },
      });
      await this.audit(staffId, 'dns_fix.admin_apply_failed', id, {
        stale,
        message: message.slice(0, 200),
      });
      throw e;
    }
  }

  async adminClose(staffId: string, id: string, note: string | undefined) {
    const row = await this.prisma.dns_fix_proposals.findUnique({
      where: { id },
    });
    if (!row) throw new NotFoundException('Request not found.');
    if (row.status !== 'REQUESTED' && row.status !== 'PROPOSED') {
      throw new ConflictException('This request is already closed.');
    }
    const updated = await this.prisma.dns_fix_proposals.update({
      where: { id },
      data: {
        status: 'CLOSED',
        result_note: note?.trim() || null,
        updated_at: new Date(),
      },
      include,
    });
    await this.audit(staffId, 'dns_fix.closed', id, {
      workspaceId: row.workspace_id,
    });
    return view(updated);
  }
}
