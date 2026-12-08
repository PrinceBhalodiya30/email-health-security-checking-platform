import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { RateLimitService } from '../../../infrastructure/rate-limit/rate-limit.service';
import { sha256Hex } from '../domain/auth.types';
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

describe('Item 2: Server-side 15-minute access token TTL without schema change', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-03T12:00:00.000Z'));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  function setupWithStatefulRepo() {
    const config = makeConfig();
    const issuedAt = new Date();
    const sessionRow = {
      id: 'sess-1',
      user_id: 'user-1',
      token_hash: sha256Hex('initial_access_token_12345678901234567890'),
      refresh_token_hash: sha256Hex(
        'initial_refresh_token_12345678901234567890',
      ),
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
        role: 'USER' as const,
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
          if (Array.isArray(where.OR)) {
            const firstBranch = where.OR[0] as {
              last_seen_at?: { gt?: Date };
            };
            const minIssuedAt = firstBranch.last_seen_at?.gt;
            const effectiveIssuedAt =
              sessionRow.last_seen_at ?? sessionRow.created_at;
            if (
              minIssuedAt &&
              effectiveIssuedAt.getTime() <= minIssuedAt.getTime()
            ) {
              return Promise.resolve(null);
            }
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
            if (args.where.user_id && args.where.user_id !== sessionRow.user_id) {
              return Promise.resolve({ count: 0 });
            }
            if (
              args.where.revoked_at === null &&
              sessionRow.revoked_at !== null
            ) {
              return Promise.resolve({ count: 0 });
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
        updateMany: jest.fn(
          (args: { data: Record<string, unknown> }) => {
            Object.assign(sessionRow.users, args.data);
            return Promise.resolve({ count: 1 });
          },
        ),
      },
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

    return { service, sessionRow };
  }

  it('accepts access token just before 15m (14m59s) and rejects just after 15m (15m01s)', async () => {
    const { service } = setupWithStatefulRepo();
    const rawAccess = 'initial_access_token_12345678901234567890';

    jest.advanceTimersByTime(14 * 60 * 1000 + 59 * 1000);
    const before = await service.authenticateAccessToken(rawAccess);
    expect(before?.sessionId).toBe('sess-1');

    jest.advanceTimersByTime(2 * 1000);
    const after = await service.authenticateAccessToken(rawAccess);
    expect(after).toBeNull();
  });

  it('allows refresh within 30 days after access token expires and issues a working new access token', async () => {
    const { service } = setupWithStatefulRepo();
    const oldAccess = 'initial_access_token_12345678901234567890';
    const oldRefresh = 'initial_refresh_token_12345678901234567890';

    jest.advanceTimersByTime(20 * 60 * 1000);
    expect(await service.authenticateAccessToken(oldAccess)).toBeNull();

    const refreshed = await service.refreshSession(oldRefresh);
    expect(refreshed.credentials.accessToken).not.toBe(oldAccess);

    const active = await service.authenticateAccessToken(
      refreshed.credentials.accessToken,
    );
    expect(active?.sessionId).toBe('sess-1');
  });

  it('rejects a revoked session immediately even before 15 minutes', async () => {
    const { service } = setupWithStatefulRepo();
    const rawAccess = 'initial_access_token_12345678901234567890';

    await service.logout('sess-1', 'user-1');
    expect(await service.authenticateAccessToken(rawAccess)).toBeNull();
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

  it('soft-deletes account, anonymizes email, and revokes active sessions', async () => {
    const { service, sessionRow } = setupWithStatefulRepo();
    const rawAccess = 'initial_access_token_12345678901234567890';

    await service.deleteAccount('user-1');

    expect(sessionRow.users.deleted_at).toBeInstanceOf(Date);
    expect(sessionRow.users.email).toBe('deleted+user-1@deleted.invalid');
    expect(sessionRow.revoked_at).toBeInstanceOf(Date);
    expect(await service.authenticateAccessToken(rawAccess)).toBeNull();
  });
});
