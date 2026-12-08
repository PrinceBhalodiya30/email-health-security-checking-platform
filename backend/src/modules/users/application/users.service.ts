import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';

export interface UpdateUserProfileInput {
  name?: string;
  companyName?: string;
  marketingOptIn?: boolean;
}

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  getProfile(userId: string) {
    return this.prisma.users.findFirstOrThrow({
      where: { id: userId, deleted_at: null },
    });
  }

  updateProfile(userId: string, input: UpdateUserProfileInput) {
    return this.prisma.users.update({
      where: { id: userId },
      data: {
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(input.companyName !== undefined
          ? { company_name: input.companyName.trim() }
          : {}),
        ...(input.marketingOptIn !== undefined
          ? { marketing_opt_in: input.marketingOptIn }
          : {}),
      },
    });
  }

  listActiveSessions(userId: string) {
    return this.prisma.sessions.findMany({
      where: {
        user_id: userId,
        revoked_at: null,
        expires_at: { gt: new Date() },
      },
      orderBy: { created_at: 'desc' },
    });
  }

  async revokeSession(userId: string, sessionId: string): Promise<void> {
    const result = await this.prisma.sessions.updateMany({
      where: {
        id: sessionId,
        user_id: userId,
        revoked_at: null,
      },
      data: { revoked_at: new Date() },
    });

    if (result.count === 0) {
      throw new NotFoundException('Active session not found.');
    }
  }

  async revokeOtherSessions(
    userId: string,
    currentSessionId: string,
  ): Promise<{ revokedCount: number }> {
    const result = await this.prisma.sessions.updateMany({
      where: {
        user_id: userId,
        id: { not: currentSessionId },
        revoked_at: null,
      },
      data: { revoked_at: new Date() },
    });

    return { revokedCount: result.count };
  }
}
