import { createHash } from 'node:crypto';
import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { NotificationsService } from '../../notifications/application/notifications.service';
import { WorkspaceAccessService } from '../../workspaces/application/workspace-access.service';
import {
  CLOUDFLARE_ACTIONS,
  CloudflareAction,
  CloudflareService,
} from './cloudflare.service';

export const PROPOSAL_TTL_DAYS = 7;
const DAY_MS = 86_400_000;

type Row = Prisma.dns_fix_proposalsGetPayload<{
  include: {
    domain: { select: { name: true } };
    workspace: { select: { name: true } };
    requested_by: { select: { email: true } };
  };
}>;

function view(r: Row) {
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
    changes: r.plan,
    resultNote: r.result_note,
    expiresAt: r.expires_at,
    createdAt: r.created_at,
    decidedAt: r.decided_at,
    appliedAt: r.applied_at,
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
 * it. Staff never see the token and cannot apply anything themselves.
 */
@Injectable()
export class DnsFixProposalsService {
  private readonly logger = new Logger(DnsFixProposalsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: WorkspaceAccessService,
    private readonly cloudflare: CloudflareService,
    private readonly notifications: NotificationsService,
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

  async request(userId: string, domainId: string, note: string | undefined) {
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
    try {
      const row = await this.prisma.dns_fix_proposals.create({
        data: {
          workspace_id: workspaceId,
          domain_id: domainId,
          requested_by_user_id: userId,
          request_note: note?.trim() || null,
        },
        include,
      });
      await this.audit(userId, 'dns_fix.requested', row.id, {
        domainId,
        workspaceId,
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
    try {
      const result = await this.cloudflare.applyFor(
        workspaceId,
        row.domain_id,
        {
          action: row.action as CloudflareAction,
          service: row.service ?? undefined,
        },
        { userId, proposalId: id, proposedBy: row.proposed_by_user_id },
        row.plan,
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

  async adminList(status?: string) {
    await this.expireStale();
    const rows = await this.prisma.dns_fix_proposals.findMany({
      where: status ? { status: status as never } : {},
      orderBy: { created_at: 'desc' },
      take: 100,
      include,
    });
    return rows.map(view);
  }

  async adminPropose(
    staffId: string,
    id: string,
    input: { action: CloudflareAction; service?: string },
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
        plan: plan.changes,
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
    });
    await this.notifyApprovers(updated);
    return view(updated);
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

  private async notifyApprovers(row: Row) {
    const approvers = await this.prisma.workspace_memberships.findMany({
      where: {
        workspace_id: row.workspace_id,
        role: { in: ['OWNER', 'ADMIN'] },
      },
      select: { user_id: true },
    });
    for (const a of approvers) {
      try {
        const alert = await this.prisma.alerts.create({
          data: {
            user_id: a.user_id,
            domain_id: row.domain_id,
            category: 'MONITORING',
            type: 'DNS_FIX_PROPOSED',
            severity: 'MEDIUM',
            lifecycle_status: 'OPEN',
            title: `${row.domain.name}: a DNS fix is waiting for your approval`,
            body: 'Our team has proposed a DNS change for your domain. Nothing changes until you review and approve it.',
            recommended_action:
              'Open Cloudflare in the dashboard to review and approve or reject the change.',
            payload: { proposalId: row.id },
            dedupe_key: createHash('sha256')
              .update(
                `dns-fix:${row.id}:${a.user_id}:${row.updated_at.toISOString()}`,
              )
              .digest('hex'),
          },
        });
        await Promise.all([
          this.notifications.dispatchAlertNotifications(alert.id),
          this.notifications.dispatchWebhookNotifications(alert.id),
        ]);
      } catch (e) {
        this.logger.warn(
          `Could not notify approver: ${e instanceof Error ? e.message : 'unknown'}`,
        );
      }
    }
  }
}
