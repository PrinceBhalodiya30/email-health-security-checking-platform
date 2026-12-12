/* eslint-disable @typescript-eslint/no-unsafe-assignment -- jest asymmetric matchers are typed any */
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  GoogleOAuthFailedError,
  InvalidMagicLinkError,
} from '../domain/auth.errors';
import { PrismaAuthRepository } from './prisma-auth.repository';

const config = {
  get: jest.fn((_k: string, d?: unknown) => d),
} as unknown as ConfigService;

const suspendedUser = {
  id: 'u1',
  email: 'seller@example.com',
  role: 'USER',
  status: 'SUSPENDED',
};

function build() {
  const tx = {
    magic_link_tokens: {
      findUnique: jest.fn().mockResolvedValue({
        id: 't1',
        email: 'seller@example.com',
        purpose: 'LOGIN',
        used_at: null,
        expires_at: new Date(Date.now() + 60_000),
      }),
      findFirst: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    users: {
      findFirst: jest.fn().mockResolvedValue(suspendedUser),
      create: jest.fn(),
      update: jest.fn(),
    },
    sessions: {
      create: jest.fn(),
      findFirst: jest.fn().mockResolvedValue(null),
    },
    audit_logs: { create: jest.fn() },
  };
  const prisma = {
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    sessions: { findFirst: jest.fn().mockResolvedValue(null) },
  };
  const repo = new PrismaAuthRepository(
    prisma as unknown as PrismaService,
    config,
  );
  return { repo, tx, prisma };
}

describe('user suspension is enforced on every auth path', () => {
  const magicInput = {
    tokenHash: 'hash',
    purpose: 'LOGIN',
    accessTokenHash: 'a',
    refreshTokenHash: 'r',
    userAgent: 'ua',
    ipHash: 'ip',
    sessionExpiresAt: new Date(Date.now() + 3600_000),
  } as never;

  it('rejects a magic-link / OTP sign-in with the generic invalid-link error and creates no session', async () => {
    const { repo, tx } = build();
    await expect(
      repo.consumeMagicLinkAndCreateSession(magicInput),
    ).rejects.toThrow(InvalidMagicLinkError);
    expect(tx.sessions.create).not.toHaveBeenCalled();
    expect(tx.users.update).not.toHaveBeenCalled();
  });

  it('rejects Google sign-in for a suspended account', async () => {
    const { repo, tx } = build();
    await expect(
      repo.loginWithGoogleOAuth({
        googleSub: 'g1',
        email: 'seller@example.com',
        name: 'Seller',
        accessTokenHash: 'a',
        refreshTokenHash: 'r',
        userAgent: 'ua',
        ipHash: 'ip',
        sessionExpiresAt: new Date(Date.now() + 3600_000),
      }),
    ).rejects.toThrow(GoogleOAuthFailedError);
    expect(tx.sessions.create).not.toHaveBeenCalled();
  });

  it('only resolves access tokens for ACTIVE users', async () => {
    const { repo, prisma } = build();
    await expect(
      repo.findActiveSessionByAccessTokenHash('h', false),
    ).resolves.toBeNull();
    expect(prisma.sessions.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          users: { deleted_at: null, status: 'ACTIVE' },
        }),
      }),
    );
  });

  it('refuses to rotate a refresh token for a suspended user', async () => {
    const { repo, tx } = build();
    const res = await repo.rotateRefreshToken({
      currentRefreshHash: 'r',
      newAccessHash: 'a2',
      newRefreshHash: 'r2',
      recordActivity: false,
    });
    expect(res).toBeNull();
    expect(tx.sessions.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          users: { deleted_at: null, status: 'ACTIVE' },
        }),
      }),
    );
  });
});
