import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';

export type WorkspaceRole = 'OWNER' | 'ADMIN' | 'MEMBER' | 'VIEWER';

@Injectable()
export class WorkspaceAccessService {
  constructor(private readonly prisma: PrismaService) {}

  async getMembership(userId: string, workspaceId: string) {
    const membership = await this.prisma.workspace_memberships.findFirst({
      where: {
        workspace_id: workspaceId,
        user_id: userId,
        workspace: { deleted_at: null },
      },
      include: { workspace: true },
    });
    return membership;
  }

  async assertMembership(userId: string, workspaceId: string) {
    const membership = await this.getMembership(userId, workspaceId);
    if (!membership) {
      throw new NotFoundException('Workspace not found.');
    }
    return membership;
  }

  assertRoles(
    membership: { role: WorkspaceRole },
    allowedRoles: WorkspaceRole[],
  ): void {
    if (!allowedRoles.includes(membership.role)) {
      throw new ForbiddenException(
        'Your workspace role cannot perform this operation.',
      );
    }
  }

  assertCanView(membership: { role: WorkspaceRole }): void {
    this.assertRoles(membership, ['OWNER', 'ADMIN', 'MEMBER', 'VIEWER']);
  }

  assertCanOperate(membership: { role: WorkspaceRole }): void {
    this.assertRoles(membership, ['OWNER', 'ADMIN', 'MEMBER']);
  }

  assertCanAdmin(membership: { role: WorkspaceRole }): void {
    this.assertRoles(membership, ['OWNER', 'ADMIN']);
  }

  assertCanDelete(membership: { role: WorkspaceRole }): void {
    this.assertRoles(membership, ['OWNER', 'ADMIN']);
  }

  /**
   * Authorises access to a claimed scan. A scan linked to a managed domain is
   * governed by the caller's membership (and role) in that domain's workspace,
   * regardless of which teammate started it. An unlinked scan stays private to
   * the user who claimed it.
   */
  async assertScanAccess(
    scan: { user_id: string | null; domain_id: string | null },
    userId: string,
    level: 'view' | 'operate' | 'admin' = 'view',
  ): Promise<void> {
    if (scan.domain_id) {
      const domain = await this.prisma.domains.findFirst({
        where: { id: scan.domain_id, deleted_at: null },
        select: { workspace_id: true },
      });
      if (domain?.workspace_id) {
        const membership = await this.getMembership(
          userId,
          domain.workspace_id,
        );
        if (membership) {
          if (level === 'operate') this.assertCanOperate(membership);
          else if (level === 'admin') this.assertCanAdmin(membership);
          else this.assertCanView(membership);
          return;
        }
        throw new ForbiddenException('You do not have access to this scan.');
      }
    }
    if (scan.user_id !== userId) {
      throw new ForbiddenException('You do not have access to this scan.');
    }
  }

  /**
   * Workspace that owns a managed domain, when the caller is a member of it.
   * Lets deep links work even if another workspace is currently active; falls
   * back to the active workspace (which then yields "not found") otherwise.
   */
  async getWorkspaceIdForDomain(
    userId: string,
    domainId: string,
  ): Promise<string | null> {
    const domain = await this.prisma.domains.findFirst({
      where: { id: domainId, deleted_at: null },
      select: { workspace_id: true },
    });
    if (domain?.workspace_id) {
      const membership = await this.getMembership(userId, domain.workspace_id);
      if (membership) return domain.workspace_id;
    }
    return this.getActiveWorkspaceId(userId);
  }

  async getActiveWorkspaceId(userId: string): Promise<string | null> {
    const user = await this.prisma.users.findUnique({
      where: { id: userId },
      select: { active_workspace_id: true },
    });
    if (user?.active_workspace_id) {
      const membership = await this.getMembership(
        userId,
        user.active_workspace_id,
      );
      if (membership) return membership.workspace_id;
    }

    const first = await this.prisma.workspace_memberships.findFirst({
      where: {
        user_id: userId,
        workspace: { deleted_at: null },
      },
      orderBy: { joined_at: 'asc' },
      select: { workspace_id: true },
    });
    if (!first) return null;

    await this.prisma.users.update({
      where: { id: userId },
      data: { active_workspace_id: first.workspace_id },
    });
    return first.workspace_id;
  }

  async ensurePersonalWorkspace(userId: string) {
    const existing = await this.prisma.workspace_memberships.findFirst({
      where: {
        user_id: userId,
        role: 'OWNER',
        workspace: { workspace_type: 'PERSONAL', deleted_at: null },
      },
      select: { workspace_id: true },
    });
    if (existing) return existing.workspace_id;

    const user = await this.prisma.users.findUnique({
      where: { id: userId },
      select: { name: true, email: true },
    });
    if (!user) throw new NotFoundException('User not found.');

    const workspace = await this.prisma.workspaces.create({
      data: {
        name: user.name?.trim() || 'Personal workspace',
        workspace_type: 'PERSONAL',
        created_by_user_id: userId,
        members: {
          create: {
            user_id: userId,
            role: 'OWNER',
          },
        },
      },
    });
    await this.prisma.users.update({
      where: { id: userId },
      data: { active_workspace_id: workspace.id },
    });
    await this.prisma.domains.updateMany({
      where: { user_id: userId, workspace_id: null },
      data: { workspace_id: workspace.id },
    });
    return workspace.id;
  }
}
