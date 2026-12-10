import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { InvalidMagicLinkError } from '../domain/auth.errors';
import {
  ActiveSessionRecord,
  AuthAuditInput,
  AuthenticatedUserProfileRecord,
  AuthRepositoryPort,
  AuthUserRecord,
  ConsumeMagicLinkInput,
  CreateMagicLinkTokenInput,
  GoogleOAuthLoginInput,
  RotateRefreshInput,
} from '../domain/auth.repository.port';
import { MagicLinkPurpose, PlatformRole } from '../domain/auth.types';

function mapUserRow(row: {
  id: string;
  email: string;
  name: string | null;
  company_name: string | null;
  role: string;
  email_verified_at: Date | null;
  last_login_at: Date | null;
}): AuthUserRecord {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    companyName: row.company_name,
    role: row.role as PlatformRole,
    emailVerifiedAt: row.email_verified_at,
    lastLoginAt: row.last_login_at,
  };
}

@Injectable()
export class PrismaAuthRepository implements AuthRepositoryPort {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly configService?: ConfigService,
  ) { }

  private isAllowlistedAdminEmail(email: string): boolean {
    const raw = this.configService?.get<string>('ADMIN_EMAILS', '') ?? '';
    const allowlist = raw
      .split(',')
      .map((item) => item.trim().toLowerCase())
      .filter((item) => item.length > 0);
    return allowlist.includes(email.trim().toLowerCase());
  }

  private async ensurePersonalWorkspace(
    tx: Prisma.TransactionClient,
    user: {
      id: string;
      name: string | null;
      email: string;
      active_workspace_id: string | null;
    },
  ): Promise<void> {
    if (user.active_workspace_id) return;

    const existingMembership = await tx.workspace_memberships.findFirst({
      where: {
        user_id: user.id,
        workspace: { deleted_at: null },
      },
      select: { workspace_id: true },
    });
    if (existingMembership) {
      await tx.users.update({
        where: { id: user.id },
        data: { active_workspace_id: existingMembership.workspace_id },
      });
      return;
    }

    const pendingInvite = await tx.workspace_invitations.findFirst({
      where: {
        invited_email: user.email.trim().toLowerCase(),
        status: 'PENDING',
        expires_at: { gt: new Date() },
      },
      select: { id: true },
    });
    if (pendingInvite) return;

    const workspace = await tx.workspaces.create({
      data: {
        name: user.name?.trim() || 'Personal workspace',
        workspace_type: 'PERSONAL',
        created_by_user_id: user.id,
        members: {
          create: {
            user_id: user.id,
            role: 'OWNER',
          },
        },
      },
    });
    await tx.users.update({
      where: { id: user.id },
      data: { active_workspace_id: workspace.id },
    });
  }

  async findUserIdByEmail(email: string): Promise<string | null> {
    const user = await this.prisma.users.findFirst({
      where: { email, deleted_at: null },
      select: { id: true },
    });
    return user?.id ?? null;
  }

  async findUserProfileById(
    userId: string,
  ): Promise<AuthenticatedUserProfileRecord> {
    const row = await this.prisma.users.findUniqueOrThrow({
      where: { id: userId },
    });

    return mapUserRow(row);
  }

  async createMagicLinkToken(input: CreateMagicLinkTokenInput): Promise<void> {
    await this.prisma.magic_link_tokens.create({
      data: {
        user_id: input.userId,
        email: input.email,
        token_hash: input.tokenHash,
        otp_hash: input.otpHash,
        purpose: input.purpose,
        expires_at: input.expiresAt,
        ip_hash: input.ipHash,
      },
    });
  }

  async consumeMagicLinkAndCreateSession(
    input: ConsumeMagicLinkInput,
  ): Promise<ActiveSessionRecord> {
    const now = new Date();

    return this.prisma.$transaction(async (tx) => {
      const tokenRow = input.tokenHash
        ? await tx.magic_link_tokens.findUnique({
          where: { token_hash: input.tokenHash },
        })
        : await tx.magic_link_tokens.findFirst({
          where: {
            email: input.email,
            otp_hash: input.otpHash,
            purpose: input.purpose,
            used_at: null,
            expires_at: { gt: now },
          },
          orderBy: { created_at: 'desc' },
        });

      if (
        tokenRow?.purpose !== input.purpose ||
        tokenRow.used_at !== null ||
        tokenRow.expires_at.getTime() <= now.getTime()
      ) {
        throw new InvalidMagicLinkError();
      }

      // Atomic one-time consumption to prevent concurrent replay/race conditions
      const consumed = await tx.magic_link_tokens.updateMany({
        where: {
          id: tokenRow.id,
          used_at: null,
          expires_at: { gt: now },
          purpose: input.purpose,
        },
        data: { used_at: now },
      });

      if (consumed.count !== 1) {
        throw new InvalidMagicLinkError();
      }

      let user = await tx.users.findFirst({
        where: { email: tokenRow.email, deleted_at: null },
      });

      const shouldBeAdmin = this.isAllowlistedAdminEmail(tokenRow.email);

      if (!user) {
        user = await tx.users.create({
          data: {
            email: tokenRow.email,
            ...(shouldBeAdmin ? { role: 'ADMIN' } : {}),
            email_verified_at: now,
            last_login_at: now,
          },
        });
      } else {
        user = await tx.users.update({
          where: { id: user.id },
          data: {
            email_verified_at: user.email_verified_at ?? now,
            last_login_at: now,
          },
        });
      }

      await this.ensurePersonalWorkspace(tx, user);

      const session = await tx.sessions.create({
        data: {
          user_id: user.id,
          token_hash: input.accessTokenHash,
          refresh_token_hash: input.refreshTokenHash,
          user_agent: input.userAgent,
          ip_hash: input.ipHash,
          expires_at: input.sessionExpiresAt,
          last_seen_at: now,
        },
      });

      await tx.audit_logs.create({
        data: {
          actor_user_id: user.id,
          actor_ip_hash: input.ipHash,
          action: 'auth.magic_link_verified',
          entity_type: 'session',
          entity_id: session.id,
        },
      });

      return {
        sessionId: session.id,
        user: mapUserRow(user),
        expiresAt: session.expires_at,
      };
    });
  }

  async loginWithGoogleOAuth(
    input: GoogleOAuthLoginInput,
  ): Promise<ActiveSessionRecord> {
    const now = new Date();

    return this.prisma.$transaction(async (tx) => {
      let user = await tx.users.findFirst({
        where: {
          deleted_at: null,
          OR: [{ google_sub: input.googleSub }, { email: input.email }],
        },
      });

      const shouldBeAdmin = this.isAllowlistedAdminEmail(input.email);

      if (!user) {
        await tx.users.create({
          data: {
            email: input.email,
            name: input.name,
            google_sub: input.googleSub,
            ...(shouldBeAdmin ? { role: 'ADMIN' } : {}),
            email_verified_at: now,
            last_login_at: now,
          },
        });
        user = await tx.users.findFirstOrThrow({
          where: { email: input.email, deleted_at: null },
        });
      } else {
        user = await tx.users.update({
          where: { id: user.id },
          data: {
            google_sub: user.google_sub ?? input.googleSub,
            name: user.name ?? input.name,
            email_verified_at: user.email_verified_at ?? now,
            last_login_at: now,
          },
        });
      }

      await this.ensurePersonalWorkspace(tx, user);

      const session = await tx.sessions.create({
        data: {
          user_id: user.id,
          token_hash: input.accessTokenHash,
          refresh_token_hash: input.refreshTokenHash,
          user_agent: input.userAgent,
          ip_hash: input.ipHash,
          expires_at: input.sessionExpiresAt,
          last_seen_at: now,
        },
      });

      await tx.audit_logs.create({
        data: {
          actor_user_id: user.id,
          actor_ip_hash: input.ipHash,
          action: 'auth.google_oauth_verified',
          entity_type: 'session',
          entity_id: session.id,
        },
      });

      return {
        sessionId: session.id,
        user: mapUserRow(user),
        expiresAt: session.expires_at,
      };
    });
  }

  async rotateRefreshToken(
    input: RotateRefreshInput,
  ): Promise<ActiveSessionRecord | 'REUSE_DETECTED' | null> {
    const now = new Date();

    return this.prisma.$transaction(async (tx) => {
      const current = await tx.sessions.findFirst({
        where: {
          refresh_token_hash: input.currentRefreshHash,
          revoked_at: null,
          expires_at: { gt: now },
        },
        include: { users: true },
      });

      if (!current) {
        const reused = await tx.sessions.findFirst({
          where: { previous_refresh_token_hash: input.currentRefreshHash },
        });
        if (reused) {
          await tx.sessions.updateMany({
            where: { id: reused.id, revoked_at: null },
            data: { revoked_at: now },
          });
          await tx.audit_logs.create({
            data: {
              actor_user_id: reused.user_id,
              action: 'auth.refresh_token_reuse_detected',
              entity_type: 'session',
              entity_id: reused.id,
            },
          });
          return 'REUSE_DETECTED';
        }
        return null;
      }

      if (current.users.deleted_at !== null) {
        return null;
      }

      const rotated = await tx.sessions.updateMany({
        where: {
          id: current.id,
          refresh_token_hash: input.currentRefreshHash,
          revoked_at: null,
        },
        data: {
          token_hash: input.newAccessHash,
          previous_refresh_token_hash: input.currentRefreshHash,
          refresh_token_hash: input.newRefreshHash,
          last_seen_at: now,
        },
      });

      if (rotated.count !== 1) {
        return 'REUSE_DETECTED';
      }

      return {
        sessionId: current.id,
        user: mapUserRow(current.users),
        expiresAt: current.expires_at,
      };
    });
  }

  async findActiveSessionByAccessTokenHash(
    accessTokenHash: string,
    minIssuedAt?: Date,
  ): Promise<ActiveSessionRecord | null> {
    const now = new Date();
    const row = await this.prisma.sessions.findFirst({
      where: {
        token_hash: accessTokenHash,
        revoked_at: null,
        expires_at: { gt: now },
        users: { deleted_at: null },
        ...(minIssuedAt
          ? {
            OR: [
              { last_seen_at: { gt: minIssuedAt } },
              { last_seen_at: null, created_at: { gt: minIssuedAt } },
            ],
          }
          : {}),
      },
      include: { users: true },
    });

    if (!row) {
      return null;
    }

    return {
      sessionId: row.id,
      user: mapUserRow(row.users),
      expiresAt: row.expires_at,
    };
  }

  async revokeSessionById(
    sessionId: string,
    actorUserId: string,
  ): Promise<void> {
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.sessions.updateMany({
        where: { id: sessionId, user_id: actorUserId, revoked_at: null },
        data: { revoked_at: now },
      });
      await tx.audit_logs.create({
        data: {
          actor_user_id: actorUserId,
          action: 'auth.logout',
          entity_type: 'session',
          entity_id: sessionId,
        },
      });
    });
  }

  async softDeleteUserAccount(userId: string): Promise<void> {
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.users.updateMany({
        where: { id: userId, deleted_at: null },
        data: {
          deleted_at: now,
          email: `deleted+${userId}@deleted.invalid`,
          name: null,
          company_name: null,
          google_sub: null,
          updated_at: now,
        },
      });
      await tx.sessions.updateMany({
        where: { user_id: userId, revoked_at: null },
        data: { revoked_at: now },
      });
      await tx.audit_logs.create({
        data: {
          actor_user_id: userId,
          action: 'auth.account_deleted',
          entity_type: 'user',
          entity_id: userId,
        },
      });
    });
  }

  async recordAuditEvent(input: AuthAuditInput): Promise<void> {
    await this.prisma.audit_logs.create({
      data: {
        actor_user_id: input.actorUserId ?? null,
        actor_ip_hash: input.actorIpHash ?? null,
        action: input.action,
        entity_type: input.entityType,
        entity_id: input.entityId ?? null,
        before: (input.before ?? undefined) as
          Prisma.InputJsonValue | undefined,
        after: (input.after ?? undefined) as Prisma.InputJsonValue | undefined,
      },
    });
  }

  async findLatestActiveMagicLinkIdByEmail(
    email: string,
    purpose: MagicLinkPurpose,
  ): Promise<string | null> {
    const row = await this.prisma.magic_link_tokens.findFirst({
      where: {
        email,
        purpose,
        used_at: null,
        expires_at: { gt: new Date() },
      },
      orderBy: { created_at: 'desc' },
      select: { id: true },
    });
    return row?.id ?? null;
  }

  async invalidateMagicLinkTokenById(tokenId: string): Promise<void> {
    await this.prisma.magic_link_tokens.updateMany({
      where: { id: tokenId, used_at: null },
      data: { used_at: new Date() },
    });
  }
}
