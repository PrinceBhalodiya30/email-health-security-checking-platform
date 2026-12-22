import { Injectable, Optional } from '@nestjs/common';
import { eraseUserAccount } from '../../users/application/account-erasure';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  GoogleOAuthFailedError,
  InvalidMagicLinkError,
} from '../domain/auth.errors';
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
import { selectLoginWorkspaceInTx } from '../../workspaces/application/personal-workspace';
import { withAuditContext } from '../../../common/audit/with-audit-context';

const ADMIN_MAX_SESSION_MS = 12 * 60 * 60 * 1000;
const ADMIN_IDLE_TIMEOUT_MS = 60 * 60 * 1000;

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
  ) {}

  private isAllowlistedAdminEmail(email: string): boolean {
    const raw = this.configService?.get<string>('ADMIN_EMAILS', '') ?? '';
    const allowlist = raw
      .split(',')
      .map((item) => item.trim().toLowerCase())
      .filter((item) => item.length > 0);
    return allowlist.includes(email.trim().toLowerCase());
  }

  private getSessionExpiry(
    role: string,
    createdAt: Date,
    requestedExpiry: Date,
  ): Date {
    if (role !== 'ADMIN') {
      return requestedExpiry;
    }

    const adminExpiry = new Date(createdAt.getTime() + ADMIN_MAX_SESSION_MS);
    return adminExpiry.getTime() < requestedExpiry.getTime()
      ? adminExpiry
      : requestedExpiry;
  }

  /** Called on every sign-in; see selectLoginWorkspaceInTx. */
  private async ensurePersonalWorkspace(
    tx: Prisma.TransactionClient,
    user: { id: string; active_workspace_id: string | null },
  ): Promise<void> {
    await selectLoginWorkspaceInTx(tx, user);
  }

  async findUserIdByEmail(email: string): Promise<string | null> {
    const user = await this.prisma.users.findFirst({
      where: { email, deleted_at: null },
      select: { id: true },
    });
    return user?.id ?? null;
  }

  async isUserSuspendedByEmail(email: string): Promise<boolean> {
    const user = await this.prisma.users.findFirst({
      where: { email, deleted_at: null },
      select: { status: true },
    });
    return user?.status === 'SUSPENDED';
  }

  async findUserProfileById(
    userId: string,
  ): Promise<AuthenticatedUserProfileRecord> {
    const row = await this.prisma.users.findUniqueOrThrow({
      where: { id: userId },
    });

    return mapUserRow(row);
  }

  /**
   * Issues a new magic-link/OTP token. All earlier unused, unexpired tokens
   * for the same email and purpose are expired in the same transaction so only
   * the most recently issued code/link can ever be redeemed (BE-07).
   */
  async createMagicLinkToken(input: CreateMagicLinkTokenInput): Promise<void> {
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.magic_link_tokens.updateMany({
        where: {
          email: input.email,
          purpose: input.purpose,
          used_at: null,
          expires_at: { gt: now },
        },
        data: { used_at: now },
      }),
      this.prisma.magic_link_tokens.create({
        data: {
          user_id: input.userId,
          email: input.email,
          token_hash: input.tokenHash,
          otp_hash: input.otpHash,
          purpose: input.purpose,
          expires_at: input.expiresAt,
          ip_hash: input.ipHash,
        },
      }),
    ]);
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

      // Suspended accounts cannot sign in. The same generic error as an
      // invalid/expired link is used so the state is never revealed.
      if (user?.status === 'SUSPENDED') {
        throw new InvalidMagicLinkError();
      }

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
          expires_at: this.getSessionExpiry(
            user.role,
            now,
            input.sessionExpiresAt,
          ),
          last_seen_at: now,
        },
      });

      await tx.audit_logs.create({
        data: withAuditContext({
          actor_user_id: user.id,
          actor_ip_hash: input.ipHash,
          action: 'auth.magic_link_verified',
          entity_type: 'session',
          entity_id: session.id,
        }),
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

      if (user?.status === 'SUSPENDED') {
        throw new GoogleOAuthFailedError();
      }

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
          expires_at: this.getSessionExpiry(
            user.role,
            now,
            input.sessionExpiresAt,
          ),
          last_seen_at: now,
        },
      });

      await tx.audit_logs.create({
        data: withAuditContext({
          actor_user_id: user.id,
          actor_ip_hash: input.ipHash,
          action: 'auth.google_oauth_verified',
          entity_type: 'session',
          entity_id: session.id,
        }),
      });

      return {
        sessionId: session.id,
        user: mapUserRow(user),
        expiresAt: session.expires_at,
      };
    });
  }

  private getAdminExpiryState(
    role: string,
    createdAt: Date,
    expiresAt: Date,
    lastSeenAt: Date | null,
    now: Date,
  ) {
    const isAdmin = role === 'ADMIN';
    const sessionExpiresAt = this.getSessionExpiry(role, createdAt, expiresAt);
    const idleCutoff = new Date(now.getTime() - ADMIN_IDLE_TIMEOUT_MS);
    const effectiveLastSeen = lastSeenAt ?? createdAt;
    const idleExpired =
      isAdmin && effectiveLastSeen.getTime() <= idleCutoff.getTime();
    const lifetimeExpired =
      isAdmin && sessionExpiresAt.getTime() <= now.getTime();
    return { isAdmin, sessionExpiresAt, idleCutoff, idleExpired, lifetimeExpired };
  }

  private async revokeExpiredAdminSession(
    db: Prisma.TransactionClient | PrismaService,
    params: {
      id: string;
      userId: string;
      tokenWhere: Record<string, unknown>;
      lastSeenAt: Date | null;
      idleCutoff: Date;
      idleExpired: boolean;
      sessionExpiresAt: Date;
      currentExpiresAt: Date;
      now: Date;
    },
  ): Promise<void> {
    let idleWhere: Record<string, unknown> = {};
    if (params.idleExpired) {
      idleWhere = params.lastSeenAt
        ? { last_seen_at: { lte: params.idleCutoff } }
        : { last_seen_at: null, created_at: { lte: params.idleCutoff } };
    }
    const revoked = await db.sessions.updateMany({
      where: {
        id: params.id,
        ...params.tokenWhere,
        revoked_at: null,
        ...idleWhere,
      },
      data: {
        revoked_at: params.now,
        ...(params.sessionExpiresAt.getTime() <
        params.currentExpiresAt.getTime()
          ? { expires_at: params.sessionExpiresAt }
          : {}),
      },
    });
    if (revoked.count === 1) {
      await db.audit_logs.create({
        data: withAuditContext({
          actor_user_id: params.userId,
          action: params.idleExpired
            ? 'auth.admin_session_idle_timeout'
            : 'auth.admin_session_max_lifetime',
          entity_type: 'session',
          entity_id: params.id,
        }),
      });
    }
  }

  private async handleMissingRefreshSession(
    tx: Prisma.TransactionClient,
    currentRefreshHash: string,
    now: Date,
  ): Promise<'REUSE_DETECTED' | null> {
    const reused = await tx.sessions.findFirst({
      where: { previous_refresh_token_hash: currentRefreshHash },
    });
    if (!reused) return null;
    await tx.sessions.updateMany({
      where: { id: reused.id, revoked_at: null },
      data: { revoked_at: now },
    });
    await tx.audit_logs.create({
      data: withAuditContext({
        actor_user_id: reused.user_id,
        action: 'auth.refresh_token_reuse_detected',
        entity_type: 'session',
        entity_id: reused.id,
      }),
    });
    return 'REUSE_DETECTED';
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
          users: { deleted_at: null, status: 'ACTIVE' },
        },
        include: { users: true },
      });

      if (!current) {
        return this.handleMissingRefreshSession(
          tx,
          input.currentRefreshHash,
          now,
        );
      }

      if (current.users.deleted_at !== null) {
        return null;
      }

      const {
        isAdmin,
        sessionExpiresAt,
        idleCutoff,
        idleExpired,
        lifetimeExpired,
      } = this.getAdminExpiryState(
        current.users.role,
        current.created_at,
        current.expires_at,
        current.last_seen_at,
        now,
      );

      if (idleExpired || lifetimeExpired) {
        await this.revokeExpiredAdminSession(tx, {
          id: current.id,
          userId: current.user_id,
          tokenWhere: { refresh_token_hash: input.currentRefreshHash },
          lastSeenAt: current.last_seen_at,
          idleCutoff,
          idleExpired,
          sessionExpiresAt,
          currentExpiresAt: current.expires_at,
          now,
        });
        return null;
      }

      const rotated = await tx.sessions.updateMany({
        where: {
          id: current.id,
          refresh_token_hash: input.currentRefreshHash,
          revoked_at: null,
          expires_at: { gt: now },
          ...(isAdmin
            ? {
                OR: [
                  { last_seen_at: { gt: idleCutoff } },
                  { last_seen_at: null, created_at: { gt: idleCutoff } },
                ],
              }
            : {}),
        },
        data: {
          token_hash: input.newAccessHash,
          previous_refresh_token_hash: input.currentRefreshHash,
          refresh_token_hash: input.newRefreshHash,
          ...(input.recordActivity ? { last_seen_at: now } : {}),
          expires_at: sessionExpiresAt,
        },
      });

      if (rotated.count !== 1) {
        return 'REUSE_DETECTED';
      }

      return {
        sessionId: current.id,
        user: mapUserRow(current.users),
        expiresAt: sessionExpiresAt,
      };
    });
  }

  async findActiveSessionByAccessTokenHash(
    accessTokenHash: string,
    recordActivity: boolean,
  ): Promise<ActiveSessionRecord | null> {
    const now = new Date();
    const row = await this.prisma.sessions.findFirst({
      where: {
        token_hash: accessTokenHash,
        revoked_at: null,
        expires_at: { gt: now },
        users: { deleted_at: null, status: 'ACTIVE' },
      },
      include: { users: true },
    });

    if (!row) {
      return null;
    }

    if (row.users.role === 'ADMIN') {
      const { sessionExpiresAt, idleCutoff, idleExpired, lifetimeExpired } =
        this.getAdminExpiryState(
          row.users.role,
          row.created_at,
          row.expires_at,
          row.last_seen_at,
          now,
        );

      if (idleExpired || lifetimeExpired) {
        await this.revokeExpiredAdminSession(this.prisma, {
          id: row.id,
          userId: row.user_id,
          tokenWhere: { token_hash: accessTokenHash },
          lastSeenAt: row.last_seen_at,
          idleCutoff,
          idleExpired,
          sessionExpiresAt,
          currentExpiresAt: row.expires_at,
          now,
        });
        return null;
      }

      if (recordActivity) {
        await this.prisma.sessions.updateMany({
          where: {
            id: row.id,
            token_hash: accessTokenHash,
            revoked_at: null,
            OR: [{ last_seen_at: null }, { last_seen_at: { lt: now } }],
          },
          data: { last_seen_at: now },
        });
      }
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
        data: withAuditContext({
          actor_user_id: actorUserId,
          action: 'auth.logout',
          entity_type: 'session',
          entity_id: sessionId,
        }),
      });
    });
  }

  async softDeleteUserAccount(userId: string): Promise<void> {
    await this.prisma.$transaction((tx) => eraseUserAccount(tx, userId));
  }

  async recordAuditEvent(input: AuthAuditInput): Promise<void> {
    await this.prisma.audit_logs.create({
      data: withAuditContext({
        actor_user_id: input.actorUserId ?? null,
        actor_ip_hash: input.actorIpHash ?? null,
        action: input.action,
        entity_type: input.entityType,
        entity_id: input.entityId ?? null,
        before: (input.before ?? undefined) as
          Prisma.InputJsonValue | undefined,
        after: (input.after ?? undefined) as Prisma.InputJsonValue | undefined,
      }),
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
