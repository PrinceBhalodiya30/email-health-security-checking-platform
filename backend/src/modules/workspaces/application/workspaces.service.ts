import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Logger,
  Optional,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { disableDeletedScopeDependents } from '../../domains/application/domain-deletion-cleanup';
import { InjectQueue } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  NOTIFICATION_JOBS,
  NOTIFICATIONS_QUEUE,
} from '../../../infrastructure/queue/queue.constants';
import { SendWorkspaceInvitationPayload } from '../../../infrastructure/queue/queue.types';
import { ensurePersonalWorkspaceInTx } from './personal-workspace';
import { DisposableEmailService } from '../../auth/application/disposable-email.service';
import { EmailNormalisationService } from '../../auth/application/email-normalisation.service';
import { InvalidEmailError } from '../../auth/domain/auth.errors';
import {
  WorkspaceAccessService,
  WorkspaceRole,
} from './workspace-access.service';
import { withAuditContext } from '../../../common/audit/with-audit-context';
import { buildJobPayload } from '../../../infrastructure/queue/job-payload';

@Injectable()
export class WorkspacesService {
  private readonly logger = new Logger(WorkspacesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: WorkspaceAccessService,
    private readonly configService: ConfigService,
    @InjectQueue(NOTIFICATIONS_QUEUE)
    private readonly notificationsQueue: Queue<SendWorkspaceInvitationPayload>,
    @Optional()
    private readonly emailNormalisation?: EmailNormalisationService,
    @Optional()
    private readonly disposableEmail?: DisposableEmailService,
  ) {}

  async ensureAndList(userId: string) {
    // Every user keeps a PERSONAL workspace, even one who first arrived as an
    // invited VIEWER, so they can always switch back to manage their own data.
    await this.access.ensurePersonalWorkspace(userId, { activate: false });
    const memberships = await this.prisma.workspace_memberships.findMany({
      where: {
        user_id: userId,
        workspace: { deleted_at: null },
      },
      include: { workspace: true },
      orderBy: [
        { workspace: { workspace_type: 'asc' } },
        { workspace: { name: 'asc' } },
      ],
    });
    const activeWorkspaceId = await this.access.getActiveWorkspaceId(userId);
    return {
      activeWorkspaceId,
      workspaces: memberships.map((membership) => ({
        id: membership.workspace.id,
        name: membership.workspace.name,
        workspaceType: membership.workspace.workspace_type,
        role: membership.role,
        isActive: membership.workspace.id === activeWorkspaceId,
      })),
    };
  }

  async createWorkspace(userId: string, name: string) {
    const trimmed = name.trim();
    if (!trimmed) throw new ConflictException('Workspace name is required.');

    // Free users are capped on client workspaces so they cannot bypass the
    // per-workspace saved-domain limit by creating unlimited workspaces.
    const freeMaxClientWorkspaces = this.configService.get<number>(
      'FREE_MAX_CLIENT_WORKSPACES',
      1,
    );

    const workspace = await this.prisma.$transaction(async (tx) => {
      const lockKey = `workspace-limit:${userId}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;

      const [existingClientCount, activeProtectSub] = await Promise.all([
        tx.workspaces.count({
          where: {
            created_by_user_id: userId,
            workspace_type: 'CLIENT',
            deleted_at: null,
          },
        }),
        tx.subscriptions.findFirst({
          where: {
            workspaces: {
              deleted_at: null,
              members: { some: { user_id: userId, role: 'OWNER' } },
            },
            status: { in: ['ACTIVE', 'TRIALING', 'PAST_DUE'] },
          },
          select: { id: true },
        }),
      ]);

      if (!activeProtectSub && existingClientCount >= freeMaxClientWorkspaces) {
        throw new ConflictException(
          `Free workspaces can create up to ${freeMaxClientWorkspaces} additional client workspace${freeMaxClientWorkspaces === 1 ? '' : 's'}. Upgrade to Protect to add more.`,
        );
      }

      return tx.workspaces.create({
        data: {
          name: trimmed,
          workspace_type: 'CLIENT',
          created_by_user_id: userId,
          members: {
            create: {
              user_id: userId,
              role: 'OWNER',
            },
          },
        },
      });
    });

    // Deliberately not activated: creating a client must not silently switch
    // the workspace the user is working in. They switch via the workspace menu.
    return this.getWorkspace(userId, workspace.id);
  }

  async getWorkspace(userId: string, workspaceId: string) {
    const membership = await this.access.assertMembership(userId, workspaceId);
    const workspace = await this.prisma.workspaces.findFirst({
      where: { id: workspaceId, deleted_at: null },
      include: {
        _count: {
          select: {
            members: true,
            invitations: true,
            domains: { where: { deleted_at: null } },
          },
        },
      },
    });
    if (!workspace) throw new NotFoundException('Workspace not found.');
    return {
      id: workspace.id,
      name: workspace.name,
      workspaceType: workspace.workspace_type,
      role: membership.role,
      createdAt: workspace.created_at,
      memberCount: workspace._count.members,
      invitationCount: workspace._count.invitations,
      domainCount: workspace._count.domains,
    };
  }

  async updateWorkspace(userId: string, workspaceId: string, name: string) {
    const membership = await this.access.assertMembership(userId, workspaceId);
    this.access.assertRoles(membership, ['OWNER']);
    const workspace = await this.prisma.workspaces.update({
      where: { id: workspaceId },
      data: { name: name.trim(), updated_at: new Date() },
    });
    return { id: workspace.id, name: workspace.name };
  }

  async deleteWorkspace(userId: string, workspaceId: string) {
    const membership = await this.access.assertMembership(userId, workspaceId);
    this.access.assertRoles(membership, ['OWNER']);
    const workspace = await this.prisma.workspaces.findFirst({
      where: { id: workspaceId, deleted_at: null },
      select: { id: true, workspace_type: true },
    });
    if (!workspace) throw new NotFoundException('Workspace not found.');
    if (workspace.workspace_type === 'PERSONAL') {
      throw new ConflictException('The personal workspace cannot be deleted.');
    }
    const now = new Date();
    const removedDomains = await this.prisma.$transaction(async (tx) => {
      await tx.workspaces.update({
        where: { id: workspaceId },
        data: { deleted_at: now, updated_at: now },
      });
      await tx.users.updateMany({
        where: { active_workspace_id: workspaceId },
        data: { active_workspace_id: null },
      });
      // Stop background work for the deleted client: pause its monitors and
      // soft-delete its domains exactly like removing a domain does, so the
      // scheduler, look-alike, hosted-DNS and summary jobs (which all skip
      // deleted domains) stop touching them. Rows are kept for audit history.
      await tx.monitoring_domains.updateMany({
        where: {
          domains_monitoring_domains_domain_idTodomains: {
            workspace_id: workspaceId,
          },
        },
        data: { active: false, status: 'PAUSED', updated_at: now },
      });
      const domains = await tx.domains.updateMany({
        where: { workspace_id: workspaceId, deleted_at: null },
        data: { deleted_at: now },
      });
      await disableDeletedScopeDependents(tx, { workspaceId }, now);
      await tx.audit_logs.create({
        data: withAuditContext({
          actor_user_id: userId,
          action: 'workspace.deleted',
          entity_type: 'workspace',
          entity_id: workspaceId,
          after: { domainsRemoved: domains.count },
        }),
      });
      return domains.count;
    });
    this.logger.log(
      `Workspace deleted workspaceId=${workspaceId} domainsRemoved=${removedDomains}`,
    );
    return { deleted: true, workspaceId };
  }

  async activateWorkspace(userId: string, workspaceId: string) {
    await this.access.assertMembership(userId, workspaceId);
    await this.prisma.users.update({
      where: { id: userId },
      data: { active_workspace_id: workspaceId },
    });
    return { activeWorkspaceId: workspaceId };
  }

  async getOverview(userId: string, workspaceId: string) {
    await this.access.assertMembership(userId, workspaceId);
    const domains = await this.prisma.domains.findMany({
      where: { workspace_id: workspaceId, deleted_at: null },
      select: {
        id: true,
        name: true,
        current_score: true,
        current_grade: true,
        verified_at: true,
        scans_scans_domain_idTodomains: {
          orderBy: { created_at: 'desc' },
          take: 1,
          select: {
            score_total: true,
            findings: {
              where: { severity: { in: ['HIGH', 'CRITICAL'] } },
              select: { id: true },
            },
          },
        },
      },
    });
    const domainIds = domains.map((domain) => domain.id);
    const openAlerts = await this.prisma.alerts.count({
      where: {
        domain_id: { in: domainIds },
        lifecycle_status: 'OPEN',
      },
    });
    const urgentFindings = domains.reduce(
      (total, domain) =>
        total +
        (domain.scans_scans_domain_idTodomains[0]?.findings.length ?? 0),
      0,
    );
    // Prefer the stored domain score; fall back to the latest linked scan.
    const scores = domains
      .map(
        (domain) =>
          domain.current_score ??
          domain.scans_scans_domain_idTodomains[0]?.score_total ??
          null,
      )
      .filter((score): score is number => typeof score === 'number');
    const averageHealthScore =
      scores.length === 0
        ? null
        : Math.round(
            scores.reduce((sum, score) => sum + score, 0) / scores.length,
          );
    return {
      domainCount: domains.length,
      averageHealthScore,
      urgentFixes: urgentFindings,
      unreadAlerts: openAlerts,
      domains: domains.map((domain) => ({
        id: domain.id,
        name: domain.name,
        healthScore:
          domain.current_score ??
          domain.scans_scans_domain_idTodomains[0]?.score_total ??
          null,
        grade: domain.current_grade,
        isVerified: domain.verified_at !== null,
      })),
    };
  }

  async listMembers(userId: string, workspaceId: string) {
    const membership = await this.access.assertMembership(userId, workspaceId);
    this.access.assertRoles(membership, ['OWNER', 'ADMIN']);
    const members = await this.prisma.workspace_memberships.findMany({
      where: { workspace_id: workspaceId },
      include: { users: { select: { id: true, email: true, name: true } } },
      orderBy: [{ role: 'asc' }, { joined_at: 'asc' }],
    });
    return members.map((member) => ({
      id: member.users.id,
      email: member.users.email,
      name: member.users.name,
      role: member.role,
      joinedAt: member.joined_at,
    }));
  }

  async updateMemberRole(
    userId: string,
    workspaceId: string,
    memberUserId: string,
    role: WorkspaceRole,
  ) {
    const actor = await this.access.assertMembership(userId, workspaceId);
    this.access.assertRoles(actor, ['OWNER', 'ADMIN']);
    const target = await this.prisma.workspace_memberships.findFirst({
      where: { workspace_id: workspaceId, user_id: memberUserId },
    });
    if (!target) throw new NotFoundException('Workspace member not found.');
    if (target.role === 'OWNER') {
      throw new ConflictException('The workspace OWNER cannot be demoted.');
    }
    if (target.role === 'ADMIN' && actor.role !== 'OWNER') {
      throw new ConflictException(
        'Only an OWNER can demote or change an ADMIN role.',
      );
    }
    if (actor.role === 'ADMIN' && role === 'ADMIN') {
      throw new ConflictException('ADMIN users cannot assign the ADMIN role.');
    }
    if (actor.role === 'ADMIN' && role === 'OWNER') {
      throw new ConflictException('Only an OWNER can assign the OWNER role.');
    }
    if (role === 'OWNER' && actor.role !== 'OWNER') {
      throw new ConflictException('Only an OWNER can assign the OWNER role.');
    }
    const updated = await this.prisma.workspace_memberships.update({
      where: { id: target.id },
      data: { role, updated_at: new Date() },
    });
    return { userId: memberUserId, role: updated.role };
  }

  async removeMember(
    userId: string,
    workspaceId: string,
    memberUserId: string,
  ) {
    const actor = await this.access.assertMembership(userId, workspaceId);
    this.access.assertRoles(actor, ['OWNER', 'ADMIN']);
    if (memberUserId === userId) {
      throw new ConflictException(
        'Use workspace transfer or leave-workspace flow.',
      );
    }
    const target = await this.prisma.workspace_memberships.findFirst({
      where: { workspace_id: workspaceId, user_id: memberUserId },
    });
    if (!target) throw new NotFoundException('Workspace member not found.');
    if (target.role === 'OWNER') {
      throw new ConflictException('The workspace OWNER cannot be removed.');
    }
    if (actor.role === 'ADMIN' && target.role === 'ADMIN') {
      throw new ConflictException('ADMIN users cannot remove another ADMIN.');
    }
    await this.prisma.workspace_memberships.delete({
      where: { id: target.id },
    });
    return { removed: true, userId: memberUserId };
  }

  private async validateInviteEmail(email: string): Promise<string> {
    let normalizedEmail: string;
    let domain: string;
    if (this.emailNormalisation) {
      try {
        const parsed = this.emailNormalisation.normalise(email);
        normalizedEmail = parsed.email;
        domain = parsed.domain;
      } catch (error) {
        if (error instanceof InvalidEmailError) {
          throw new BadRequestException('Please enter a valid email address.');
        }
        throw error;
      }
    } else {
      normalizedEmail = email.trim().toLowerCase();
      domain = normalizedEmail.split('@')[1] ?? '';
    }
    if (this.disposableEmail && domain) {
      const check = await this.disposableEmail.checkDomain(domain);
      if (check.isDisposable) {
        throw new BadRequestException(
          'Disposable or temporary email addresses cannot be invited.',
        );
      }
    }
    return normalizedEmail;
  }

  async createInvitation(
    userId: string,
    workspaceId: string,
    email: string,
    role: 'ADMIN' | 'MEMBER' | 'VIEWER',
  ) {
    const actor = await this.access.assertMembership(userId, workspaceId);
    this.access.assertRoles(actor, ['OWNER', 'ADMIN']);
    if (actor.role === 'ADMIN' && role === 'ADMIN') {
      throw new ConflictException('ADMIN users cannot invite another ADMIN.');
    }
    const normalizedEmail = await this.validateInviteEmail(email);
    const inviteLockKey = `ws_invite:${workspaceId}:${normalizedEmail}`;
    const now = new Date();
    const rawToken = randomBytes(32).toString('base64url');
    const tokenHash = createHash('sha256')
      .update(rawToken, 'utf8')
      .digest('hex');
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    let invitation: Awaited<
      ReturnType<PrismaService['workspace_invitations']['create']>
    >;
    try {
      invitation = await this.prisma.$transaction(async (tx) => {
        // expire-stale -> duplicate check -> create must be atomic: without the lock two
        // concurrent invites for one address both pass the duplicate check. Lock is
        // transaction-scoped (released on commit/rollback) and keyed on workspace+email.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${inviteLockKey}))`;
        const existingMember = await tx.workspace_memberships.findFirst({
          where: {
            workspace_id: workspaceId,
            users: { email: normalizedEmail },
          },
          select: { id: true },
        });
        if (existingMember) {
          throw new ConflictException(
            'This person is already a member of the workspace.',
          );
        }
        // A pending invitation past its 7 days is dead; mark it so it does not
        // block a fresh invite to the same address.
        await tx.workspace_invitations.updateMany({
          where: {
            workspace_id: workspaceId,
            invited_email: normalizedEmail,
            status: 'PENDING',
            expires_at: { lte: now },
          },
          data: { status: 'EXPIRED', updated_at: now },
        });
        const duplicate = await tx.workspace_invitations.findFirst({
          where: {
            workspace_id: workspaceId,
            invited_email: normalizedEmail,
            status: 'PENDING',
          },
        });
        if (duplicate) {
          throw new ConflictException(
            'An active invitation already exists for this email.',
          );
        }
        return tx.workspace_invitations.create({
          data: {
            workspace_id: workspaceId,
            invited_email: normalizedEmail,
            role,
            token_hash: tokenHash,
            status: 'PENDING',
            invited_by_user_id: userId,
            expires_at: expiresAt,
          },
        });
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'An active invitation already exists for this email.',
        );
      }
      throw error;
    }
    const appUrl = this.configService
      .get<string>('APP_PUBLIC_URL', 'http://localhost:3001')
      .replace(/\/$/, '');
    try {
      await this.notificationsQueue.add(
        NOTIFICATION_JOBS.SEND_WORKSPACE_INVITATION,
        buildJobPayload({
          invitationId: invitation.id,
          workspaceId,
          email: normalizedEmail,
          role,
          inviteUrl: `${appUrl}/invite?token=${encodeURIComponent(rawToken)}`,
          idempotencyKey: `workspace-invite:${invitation.id}`,
        }),
        { jobId: `workspace-invite-${invitation.id}` },
      );
    } catch (err) {
      await this.prisma.workspace_invitations
        .delete({ where: { id: invitation.id } })
        .catch(() => undefined);
      throw err;
    }
    this.logger.log(`Workspace invitation queued workspaceId=${workspaceId}`);
    return {
      id: invitation.id,
      email: invitation.invited_email,
      role: invitation.role,
      status: invitation.status,
      expiresAt: invitation.expires_at,
      createdAt: invitation.created_at,
    };
  }

  async listInvitations(userId: string, workspaceId: string) {
    const actor = await this.access.assertMembership(userId, workspaceId);
    this.access.assertRoles(actor, ['OWNER', 'ADMIN']);
    const invitations = await this.prisma.workspace_invitations.findMany({
      where: { workspace_id: workspaceId },
      orderBy: { created_at: 'desc' },
      take: 100,
    });
    return invitations.map((invitation) => ({
      id: invitation.id,
      email: invitation.invited_email,
      role: invitation.role,
      status:
        invitation.status === 'PENDING' &&
        invitation.expires_at.getTime() <= Date.now()
          ? 'EXPIRED'
          : invitation.status,
      expiresAt: invitation.expires_at,
      acceptedAt: invitation.accepted_at,
      revokedAt: invitation.revoked_at,
      createdAt: invitation.created_at,
    }));
  }

  async revokeInvitation(
    userId: string,
    workspaceId: string,
    invitationId: string,
  ) {
    const actor = await this.access.assertMembership(userId, workspaceId);
    this.access.assertRoles(actor, ['OWNER', 'ADMIN']);
    const invitation = await this.prisma.workspace_invitations.findFirst({
      where: { id: invitationId, workspace_id: workspaceId },
    });
    if (!invitation) throw new NotFoundException('Invitation not found.');
    if (invitation.status !== 'PENDING') {
      throw new ConflictException('Only pending invitations can be revoked.');
    }
    await this.prisma.workspace_invitations.update({
      where: { id: invitation.id },
      data: {
        status: 'REVOKED',
        revoked_at: new Date(),
        updated_at: new Date(),
      },
    });
    return { revoked: true, invitationId: invitation.id };
  }

  private maskEmail(email: string): string {
    const [local = '', domain = ''] = email.split('@');
    if (!local || !domain) return '***';
    if (local.length <= 2) return `${local[0]}***@${domain}`;
    return `${local.slice(0, 2)}***@${domain}`;
  }

  async previewInvitation(rawToken: string) {
    if (!rawToken) throw new NotFoundException('Invitation not found.');
    const tokenHash = createHash('sha256')
      .update(rawToken, 'utf8')
      .digest('hex');
    const invitation = await this.prisma.workspace_invitations.findUnique({
      where: { token_hash: tokenHash },
      include: { workspace: { select: { name: true, deleted_at: true } } },
    });
    if (!invitation || invitation.workspace.deleted_at) {
      throw new NotFoundException('Invitation not found.');
    }
    const isExpired =
      invitation.status === 'PENDING' &&
      invitation.expires_at.getTime() <= Date.now();
    return {
      workspaceName: invitation.workspace.name,
      role: invitation.role,
      invitedEmailHint: this.maskEmail(invitation.invited_email),
      status: isExpired ? 'EXPIRED' : invitation.status,
    };
  }

  async acceptInvitation(userId: string, rawToken: string) {
    if (!rawToken) throw new NotFoundException('Invitation not found.');
    const tokenHash = createHash('sha256')
      .update(rawToken, 'utf8')
      .digest('hex');
    const now = new Date();

    const result = await this.prisma.$transaction(async (tx) => {
      const invitation = await tx.workspace_invitations.findUnique({
        where: { token_hash: tokenHash },
        include: { workspace: true },
      });
      if (!invitation) throw new NotFoundException('Invitation not found.');
      if (invitation.workspace.deleted_at) {
        throw new NotFoundException('Invitation not found.');
      }

      const user = await tx.users.findUnique({
        where: { id: userId },
        select: { id: true, email: true },
      });
      if (!user) throw new NotFoundException('Authenticated user not found.');
      if (user.email.toLowerCase() !== invitation.invited_email.toLowerCase()) {
        throw new ConflictException(
          'This invitation was sent to a different email address.',
        );
      }

      // Single use: once accepted the link is dead, even for the same user.
      if (invitation.status === 'ACCEPTED') {
        throw new ConflictException(
          'This invitation link has already been used.',
        );
      }

      if (invitation.status !== 'PENDING') {
        throw new ConflictException('This invitation is no longer pending.');
      }
      if (invitation.expires_at.getTime() <= now.getTime()) {
        await tx.workspace_invitations.update({
          where: { id: invitation.id },
          data: { status: 'EXPIRED', updated_at: now },
        });
        return { kind: 'expired' as const };
      }

      const accepted = await tx.workspace_invitations.updateMany({
        where: { id: invitation.id, status: 'PENDING' },
        data: {
          status: 'ACCEPTED',
          accepted_by_user_id: user.id,
          accepted_at: now,
          updated_at: now,
        },
      });
      if (accepted.count !== 1) {
        throw new ConflictException('This invitation is no longer pending.');
      }

      // An invitation may add a member or raise an existing member's role, but
      // it must never lower it (e.g. an OWNER accepting a VIEWER invite).
      const ROLE_RANK: Record<string, number> = {
        VIEWER: 1,
        MEMBER: 2,
        ADMIN: 3,
        OWNER: 4,
      };
      const current = await tx.workspace_memberships.findUnique({
        where: {
          workspace_id_user_id: {
            workspace_id: invitation.workspace_id,
            user_id: user.id,
          },
        },
      });
      if (!current) {
        await tx.workspace_memberships.create({
          data: {
            workspace_id: invitation.workspace_id,
            user_id: user.id,
            role: invitation.role,
          },
        });
      } else if (
        (ROLE_RANK[invitation.role] ?? 0) > (ROLE_RANK[current.role] ?? 0)
      ) {
        await tx.workspace_memberships.update({
          where: { id: current.id },
          data: { role: invitation.role, updated_at: now },
        });
      }
      // The invitee must keep (or get) their own PERSONAL workspace so they are
      // never limited to read-only access to the workspace they were invited to.
      await ensurePersonalWorkspaceInTx(tx, user.id, { activate: false });
      // The invited workspace stays active for the immediate redirect; login and
      // the workspace switcher let the user return to their personal workspace.
      await tx.users.update({
        where: { id: user.id },
        data: { active_workspace_id: invitation.workspace_id },
      });
      return {
        kind: 'accepted' as const,
        value: {
          workspaceId: invitation.workspace_id,
          workspaceName: invitation.workspace.name,
          role: invitation.role,
        },
      };
    });
    if (result.kind === 'expired') {
      throw new ConflictException('This invitation has expired.');
    }
    return result.value;
  }
}
