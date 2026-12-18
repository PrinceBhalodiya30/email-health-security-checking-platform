import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { RateLimitService } from '../../../infrastructure/rate-limit/rate-limit.service';
import { generateAccessToken, sha256Hex } from '../domain/auth.types';
import { PrismaAuthRepository } from '../infrastructure/prisma-auth.repository';
import { AuthService } from './auth.service';
import { DisposableEmailService } from './disposable-email.service';
import { EmailNormalisationService } from './email-normalisation.service';

function makeConfig(overrides: Record<string, unknown> = {}): ConfigService {
  const values: Record<string, unknown> = {
    NODE_ENV: 'test',
    IP_HASH_SECRET: 'test-secret',
    AUTH_MAGIC_LINK_TTL_MINUTES: 15,
    AUTH_ACCESS_TOKEN_TTL_MINUTES: 15,
    AUTH_REFRESH_TOKEN_TTL_DAYS: 30,
    ...overrides,
  };
  return {
    get: jest.fn((key: string, def?: unknown) =>
      key in values ? values[key] : def,
    ),
  } as unknown as ConfigService;
}

describe('Auth session lifetime and access token TTL', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-03T12:00:00.000Z'));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  function setupWithStatefulRepo(role: 'USER' | 'ADMIN' = 'USER') {
    const config = makeConfig();
    const issuedAt = new Date();
    const rawAccessToken = generateAccessToken(issuedAt.getTime());
    const rawRefreshToken = 'initial_refresh_token_12345678901234567890';
    const sessionRow = {
      id: 'sess-1',
      user_id: 'user-1',
      token_hash: sha256Hex(rawAccessToken),
      refresh_token_hash: sha256Hex(rawRefreshToken),
      previous_refresh_token_hash: null as string | null,
      active_organisation_id: 'org-1',
      expires_at: new Date(issuedAt.getTime() + 30 * 24 * 3600 * 1000),
      last_seen_at: issuedAt as Date | null,
      created_at: issuedAt,
      revoked_at: null as Date | null,
      users: {
        id: 'user-1',
        email: 'seller@example.com',
        name: 'Seller',
        company_name: null,
        role,
        default_organisation_id: 'org-1',
        email_verified_at: issuedAt,
        last_login_at: issuedAt,
        deleted_at: null as Date | null,
      },
    };

    const prismaMock = {
      $transaction: jest.fn((cb: (tx: unknown) => Promise<unknown>) =>
        cb(prismaMock),
      ),
      sessions: {
        findFirst: jest.fn((args: { where: Record<string, unknown> }) => {
          const where = args.where;
          const now = new Date();
          if (sessionRow.revoked_at !== null) return Promise.resolve(null);
          if (sessionRow.expires_at.getTime() <= now.getTime()) {
            return Promise.resolve(null);
          }
          if (sessionRow.users.deleted_at !== null) {
            return Promise.resolve(null);
          }

          if (
            typeof where.token_hash === 'string' &&
            where.token_hash !== sessionRow.token_hash
          ) {
            return Promise.resolve(null);
          }
          if (
            typeof where.refresh_token_hash === 'string' &&
            where.refresh_token_hash !== sessionRow.refresh_token_hash
          ) {
            return Promise.resolve(null);
          }
          return Promise.resolve(sessionRow);
        }),
        updateMany: jest.fn(
          (args: {
            where: Record<string, unknown>;
            data: Record<string, unknown>;
          }) => {
            if (args.where.id && args.where.id !== sessionRow.id) {
              return Promise.resolve({ count: 0 });
            }
            if (
              args.where.user_id &&
              args.where.user_id !== sessionRow.user_id
            ) {
              return Promise.resolve({ count: 0 });
            }
            if (
              args.where.revoked_at === null &&
              sessionRow.revoked_at !== null
            ) {
              return Promise.resolve({ count: 0 });
            }
            if (
              typeof args.where.token_hash === 'string' &&
              args.where.token_hash !== sessionRow.token_hash
            ) {
              return Promise.resolve({ count: 0 });
            }
            if (
              typeof args.where.refresh_token_hash === 'string' &&
              args.where.refresh_token_hash !== sessionRow.refresh_token_hash
            ) {
              return Promise.resolve({ count: 0 });
            }
            if (
              typeof args.where.expires_at === 'object' &&
              args.where.expires_at !== null &&
              'gt' in args.where.expires_at &&
              sessionRow.expires_at.getTime() <=
                (args.where.expires_at.gt as Date).getTime()
            ) {
              return Promise.resolve({ count: 0 });
            }
            if (
              typeof args.where.last_seen_at === 'object' &&
              args.where.last_seen_at !== null
            ) {
              const condition = args.where.last_seen_at as {
                gt?: Date;
                lt?: Date;
                lte?: Date;
              };
              const lastSeenAt = sessionRow.last_seen_at;
              if (
                (condition.gt &&
                  (!lastSeenAt ||
                    lastSeenAt.getTime() <= condition.gt.getTime())) ||
                (condition.lt &&
                  (!lastSeenAt ||
                    lastSeenAt.getTime() >= condition.lt.getTime())) ||
                (condition.lte &&
                  (!lastSeenAt ||
                    lastSeenAt.getTime() > condition.lte.getTime()))
              ) {
                return Promise.resolve({ count: 0 });
              }
            }
            if (Array.isArray(args.where.OR)) {
              const matches = args.where.OR.some((branch: unknown) => {
                const condition = branch as {
                  last_seen_at?: { gt?: Date; lt?: Date };
                  created_at?: { gt?: Date };
                };
                if (condition.last_seen_at?.gt) {
                  return (
                    sessionRow.last_seen_at !== null &&
                    sessionRow.last_seen_at.getTime() >
                      condition.last_seen_at.gt.getTime()
                  );
                }
                if (condition.last_seen_at?.lt) {
                  return (
                    sessionRow.last_seen_at !== null &&
                    sessionRow.last_seen_at.getTime() <
                      condition.last_seen_at.lt.getTime()
                  );
                }
                if (
                  condition.last_seen_at === null &&
                  condition.created_at?.gt
                ) {
                  return (
                    sessionRow.last_seen_at === null &&
                    sessionRow.created_at.getTime() >
                      condition.created_at.gt.getTime()
                  );
                }
                return false;
              });
              if (!matches) return Promise.resolve({ count: 0 });
            }
            Object.assign(sessionRow, args.data);
            return Promise.resolve({ count: 1 });
          },
        ),
      },
      audit_logs: {
        create: jest.fn().mockResolvedValue(undefined),
      },
      users: {
        updateMany: jest.fn((args: { data: Record<string, unknown> }) => {
          Object.assign(sessionRow.users, args.data);
          return Promise.resolve({ count: 1 });
        }),
        findFirst: jest.fn(() =>
          Promise.resolve(
            sessionRow.users.deleted_at === null
              ? {
                  id: sessionRow.users.id,
                  email: sessionRow.users.email,
                  role: sessionRow.users.role,
                }
              : null,
          ),
        ),
        count: jest.fn().mockResolvedValue(1),
        update: jest.fn((args: { data: Record<string, unknown> }) => {
          Object.assign(sessionRow.users, args.data);
          return Promise.resolve(sessionRow.users);
        }),
      },
      // Collaborators used by the shared account-erasure routine; the account
      // owns nothing else, so these are empty.
      $executeRaw: jest.fn().mockResolvedValue(1),
      workspace_memberships: {
        findMany: jest.fn().mockResolvedValue([]),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      workspaces: {
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      domains: {
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      monitoring_domains: { updateMany: jest.fn().mockResolvedValue({}) },
      workspace_invitations: { updateMany: jest.fn().mockResolvedValue({}) },
      notification_preferences: { deleteMany: jest.fn().mockResolvedValue({}) },
      magic_link_tokens: { deleteMany: jest.fn().mockResolvedValue({}) },
      notification_logs: { updateMany: jest.fn().mockResolvedValue({}) },
      test_emails: { updateMany: jest.fn().mockResolvedValue({}) },
      email_headers: { updateMany: jest.fn().mockResolvedValue({}) },
    } as unknown as PrismaService;

    const repo = new PrismaAuthRepository(prismaMock, config);
    const service = new AuthService(
      new EmailNormalisationService(),
      new DisposableEmailService(config),
      {
        consume: jest.fn().mockResolvedValue({ allowed: true }),
      } as unknown as RateLimitService,
      config,
      { verify: jest.fn() },
      { sendEmail: jest.fn() },
      repo,
    );

    return { service, sessionRow, rawAccessToken, rawRefreshToken };
  }

  it('accepts access token just before 15m (14m59s) and rejects just after 15m (15m01s)', async () => {
    const { service, rawAccessToken } = setupWithStatefulRepo();

    jest.advanceTimersByTime(14 * 60 * 1000 + 59 * 1000);
    const before = await service.authenticateAccessToken(rawAccessToken);
    expect(before?.sessionId).toBe('sess-1');

    jest.advanceTimersByTime(2 * 1000);
    const after = await service.authenticateAccessToken(rawAccessToken);
    expect(after).toBeNull();
  });

  it('allows refresh within 30 days after access token expires and issues a working new access token', async () => {
    const { service, rawAccessToken, rawRefreshToken } =
      setupWithStatefulRepo();

    jest.advanceTimersByTime(20 * 60 * 1000);
    expect(await service.authenticateAccessToken(rawAccessToken)).toBeNull();

    const refreshed = await service.refreshSession(rawRefreshToken);
    expect(refreshed.credentials.accessToken).not.toBe(rawAccessToken);

    const active = await service.authenticateAccessToken(
      refreshed.credentials.accessToken,
    );
    expect(active?.sessionId).toBe('sess-1');
  });

  it('rejects a revoked session immediately even before 15 minutes', async () => {
    const { service, rawAccessToken } = setupWithStatefulRepo();

    await service.logout('sess-1', 'user-1');
    expect(await service.authenticateAccessToken(rawAccessToken)).toBeNull();
  });

  it('enforces an absolute 30-day session cap without extending expiry on refresh', async () => {
    const { service, sessionRow } = setupWithStatefulRepo();
    const initialExpiresAt = sessionRow.expires_at.getTime();
    let currentRefresh = 'initial_refresh_token_12345678901234567890';

    // Refresh after 20 days of use
    jest.advanceTimersByTime(20 * 24 * 3600 * 1000);
    const refreshed = await service.refreshSession(currentRefresh);
    expect(refreshed.session.expiresAt.getTime()).toBe(initialExpiresAt);
    expect(sessionRow.expires_at.getTime()).toBe(initialExpiresAt);
    currentRefresh = refreshed.credentials.refreshToken;

    // 10 more days + 1 second passes (30 days + 1s total since login): refresh must fail
    jest.advanceTimersByTime(10 * 24 * 3600 * 1000 + 1000);
    await expect(service.refreshSession(currentRefresh)).rejects.toThrow(
      'Refresh session expired or revoked.',
    );
  });

  it('caps admin sessions at 12 hours and revokes them at the absolute deadline', async () => {
    const { service, sessionRow, rawRefreshToken } =
      setupWithStatefulRepo('ADMIN');

    jest.advanceTimersByTime(20 * 60 * 1000);
    const refreshed = await service.refreshSession(rawRefreshToken);
    const expectedAdminExpiry =
      sessionRow.created_at.getTime() + 12 * 60 * 60 * 1000;
    expect(refreshed.session.expiresAt.getTime()).toBe(expectedAdminExpiry);
    expect(sessionRow.expires_at.getTime()).toBe(expectedAdminExpiry);

    jest.advanceTimersByTime(12 * 60 * 60 * 1000);
    await expect(
      service.refreshSession(refreshed.credentials.refreshToken),
    ).rejects.toThrow('Refresh session expired or revoked.');
  });

  it('revokes an admin session after 60 minutes without authenticated activity', async () => {
    const { service, sessionRow, rawRefreshToken } =
      setupWithStatefulRepo('ADMIN');

    jest.advanceTimersByTime(59 * 60 * 1000);
    const backgroundAccessToken = generateAccessToken(Date.now());
    sessionRow.token_hash = sha256Hex(backgroundAccessToken);
    expect(
      await service.authenticateAccessToken(backgroundAccessToken),
    ).toMatchObject({ sessionId: 'sess-1' });
    expect(sessionRow.last_seen_at?.getTime()).toBe(
      sessionRow.created_at.getTime(),
    );

    jest.advanceTimersByTime(60 * 1000);
    await expect(service.refreshSession(rawRefreshToken)).rejects.toThrow(
      'Refresh session expired or revoked.',
    );
    expect(sessionRow.revoked_at).toBeInstanceOf(Date);
  });

  it('uses protected admin activity for idle tracking without extending the access-token TTL', async () => {
    const { service, sessionRow, rawRefreshToken } =
      setupWithStatefulRepo('ADMIN');

    jest.advanceTimersByTime(59 * 60 * 1000);
    const activeAccessToken = generateAccessToken(Date.now());
    sessionRow.token_hash = sha256Hex(activeAccessToken);
    const lastSeenBeforeRequest = sessionRow.last_seen_at?.getTime();

    expect(
      await service.authenticateAccessToken(activeAccessToken, true),
    ).toMatchObject({ sessionId: 'sess-1' });
    expect(sessionRow.last_seen_at?.getTime()).toBeGreaterThan(
      lastSeenBeforeRequest ?? 0,
    );

    jest.advanceTimersByTime(14 * 60 * 1000 + 59 * 1000);
    expect(
      await service.authenticateAccessToken(activeAccessToken, true),
    ).toMatchObject({ sessionId: 'sess-1' });
    jest.advanceTimersByTime(2 * 1000);
    expect(await service.authenticateAccessToken(activeAccessToken)).toBeNull();

    jest.advanceTimersByTime(43 * 60 * 1000 + 59 * 1000);
    const refreshed = await service.refreshSession(rawRefreshToken);
    expect(refreshed.session.expiresAt.getTime()).toBe(
      sessionRow.created_at.getTime() + 12 * 60 * 60 * 1000,
    );
  });

  it('soft-deletes account, anonymizes email, and revokes active sessions', async () => {
    const { service, sessionRow, rawAccessToken } = setupWithStatefulRepo();

    await service.deleteAccount('user-1');

    expect(sessionRow.users.deleted_at).toBeInstanceOf(Date);
    expect(sessionRow.users.email).toBe('deleted+user-1@deleted.invalid');
    expect(sessionRow.revoked_at).toBeInstanceOf(Date);
    expect(await service.authenticateAccessToken(rawAccessToken)).toBeNull();
  });
});
