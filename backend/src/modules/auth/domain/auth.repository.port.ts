import { MagicLinkPurpose, PlatformRole } from './auth.types';

export const AUTH_REPOSITORY = Symbol('AUTH_REPOSITORY');

export interface CreateMagicLinkTokenInput {
  userId: string | null;
  email: string;
  tokenHash: string;
  otpHash: string;
  purpose: MagicLinkPurpose;
  expiresAt: Date;
  ipHash: string | null;
}

export interface ConsumeMagicLinkInput {
  tokenHash?: string;
  email?: string;
  otpHash?: string;
  purpose: MagicLinkPurpose;
  accessTokenHash: string;
  refreshTokenHash: string;
  sessionExpiresAt: Date;
  userAgent: string | null;
  ipHash: string | null;
}

export interface GoogleOAuthLoginInput {
  email: string;
  googleSub: string;
  name: string | null;
  accessTokenHash: string;
  refreshTokenHash: string;
  sessionExpiresAt: Date;
  userAgent: string | null;
  ipHash: string | null;
}

export interface RotateRefreshInput {
  currentRefreshHash: string;
  newAccessHash: string;
  newRefreshHash: string;
  recordActivity: boolean;
}

export interface AuthUserRecord {
  id: string;
  email: string;
  name: string | null;
  companyName: string | null;
  role: PlatformRole;
  emailVerifiedAt: Date | null;
  lastLoginAt: Date | null;
}

export type AuthenticatedUserProfileRecord = AuthUserRecord;

export interface ActiveSessionRecord {
  sessionId: string;
  user: AuthUserRecord;
  expiresAt: Date;
}

export interface AuthAuditInput {
  actorUserId?: string | null;
  actorIpHash?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
}

export interface AuthRepositoryPort {
  findUserIdByEmail(email: string): Promise<string | null>;
  isUserSuspendedByEmail?(email: string): Promise<boolean>;
  findUserProfileById(userId: string): Promise<AuthenticatedUserProfileRecord>;
  createMagicLinkToken(input: CreateMagicLinkTokenInput): Promise<void>;
  consumeMagicLinkAndCreateSession(
    input: ConsumeMagicLinkInput,
  ): Promise<ActiveSessionRecord>;
  loginWithGoogleOAuth(
    input: GoogleOAuthLoginInput,
  ): Promise<ActiveSessionRecord>;
  rotateRefreshToken(
    input: RotateRefreshInput,
  ): Promise<ActiveSessionRecord | 'REUSE_DETECTED' | null>;
  findActiveSessionByAccessTokenHash(
    accessTokenHash: string,
    recordActivity: boolean,
  ): Promise<ActiveSessionRecord | null>;
  revokeSessionById(sessionId: string, actorUserId: string): Promise<void>;
  softDeleteUserAccount?(userId: string): Promise<void>;
  recordAuditEvent(input: AuthAuditInput): Promise<void>;
  findLatestActiveMagicLinkIdByEmail?(
    email: string,
    purpose: MagicLinkPurpose,
  ): Promise<string | null>;
  invalidateMagicLinkTokenById?(tokenId: string): Promise<void>;
}
