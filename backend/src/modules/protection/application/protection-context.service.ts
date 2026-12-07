import { ForbiddenException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { AuthenticatedContext, OrgRole } from '../../auth/domain/auth.types';

@Injectable()
export class ProtectionContextService {
  constructor(private readonly prisma: PrismaService) {}

  async resolveOrganisationId(
    ctx: AuthenticatedContext,
    requiredRoles?: OrgRole[],
  ): Promise<string> {
    let orgId = ctx.activeOrganisationId;

    if (!orgId) {
      const user = await this.prisma.users.findUnique({
        where: { id: ctx.userId },
        select: { default_organisation_id: true },
      });
      orgId = user?.default_organisation_id ?? null;
    }

    if (!orgId) {
      const firstMembership = await this.prisma.organisation_members.findFirst({
        where: {
          user_id: ctx.userId,
          organisations: { deleted_at: null },
        },
        orderBy: { created_at: 'asc' },
        select: { organisation_id: true },
      });
      orgId = firstMembership?.organisation_id ?? null;
    }

    if (!orgId) {
      throw new ForbiddenException(
        'No active organisation found for this account.',
      );
    }

    const membership = await this.prisma.organisation_members.findFirst({
      where: {
        organisation_id: orgId,
        user_id: ctx.userId,
        organisations: { deleted_at: null },
      },
      select: { role: true },
    });

    if (!membership) {
      throw new ForbiddenException(
        'You do not have access to this organisation.',
      );
    }

    if (
      requiredRoles &&
      requiredRoles.length > 0 &&
      !requiredRoles.includes(membership.role)
    ) {
      throw new ForbiddenException(
        'Insufficient organisation role for this operation.',
      );
    }

    return orgId;
  }
}
