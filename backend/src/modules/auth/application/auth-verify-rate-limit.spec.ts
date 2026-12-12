import { HttpException, HttpStatus } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Request, Response } from 'express';
import { RateLimitService } from '../../../infrastructure/rate-limit/rate-limit.service';
import { RedisService } from '../../../infrastructure/redis/redis.service';
import { InvalidMagicLinkError } from '../domain/auth.errors';
import { AuthRepositoryPort } from '../domain/auth.repository.port';
import { sha256Hex } from '../domain/auth.types';
import { AuthController } from '../presentation/auth.controller';
import { AuthService } from './auth.service';
import { DisposableEmailService } from './disposable-email.service';
import { EmailNormalisationService } from './email-normalisation.service';

function makeConfig(overrides: Record<string, unknown> = {}): ConfigService {
  const values: Record<string, unknown> = {
    NODE_ENV: 'test',
    IP_HASH_SECRET: 'test-secret-for-verify-rate-limit',
    AUTH_MAGIC_LINK_TTL_MINUTES: 15,
    AUTH_REFRESH_TOKEN_TTL_DAYS: 30,
    AUTH_VERIFY_RATE_LIMIT_PER_IP: 30,
    AUTH_VERIFY_RATE_LIMIT_PER_EMAIL: 10,
    AUTH_VERIFY_MAX_FAILED_ATTEMPTS_PER_CODE: 5,
    ...overrides,
  };
  return {
    get: jest.fn((key: string, def?: unknown) =>
      key in values ? values[key] : def,
    ),
  } as unknown as ConfigService;
}

function makeInMemoryRateLimiter(config: ConfigService): RateLimitService {
  const redis = {
    ping: jest.fn().mockResolvedValue(false),
  } as unknown as RedisService;
  return new RateLimitService(redis, config);
}

describe('Item 1: AuthService & AuthController verify rate limiting and OTP lockout', () => {
  function setupHarness(configOverrides: Record<string, unknown> = {}) {
    const config = makeConfig(configOverrides);
    const rateLimitService = makeInMemoryRateLimiter(config);

    const activeChallenge = {
      id: 'challenge-1',
      email: 'seller@example.com',
      otpHash: sha256Hex('654321'),
      invalidated: false,
    };

    const repo: AuthRepositoryPort = {
      findUserIdByEmail: jest.fn().mockResolvedValue('user-1'),
      findUserProfileById: jest.fn(),
      createMagicLinkToken: jest.fn().mockResolvedValue(undefined),
      consumeMagicLinkAndCreateSession: jest.fn((input) => {
        if (
          input.email === activeChallenge.email &&
          input.otpHash === activeChallenge.otpHash &&
          !activeChallenge.invalidated
        ) {
          activeChallenge.invalidated = true;
          return Promise.resolve({
            sessionId: 'sess-1',
            activeOrganisationId: 'org-1',
            expiresAt: new Date(Date.now() + 86_400_000),
            user: {
              id: 'user-1',
              email: activeChallenge.email,
              name: 'Seller',
              companyName: null,
              role: 'USER',
              defaultOrganisationId: 'org-1',
              emailVerifiedAt: new Date(),
              lastLoginAt: new Date(),
            },
          });
        }
        return Promise.reject(new InvalidMagicLinkError());
      }),
      loginWithGoogleOAuth: jest.fn(),
      rotateRefreshToken: jest.fn(),
      findActiveSessionByAccessTokenHash: jest.fn(),
      revokeSessionById: jest.fn(),
      recordAuditEvent: jest.fn().mockResolvedValue(undefined),
      findLatestActiveMagicLinkIdByEmail: jest.fn((email) =>
        Promise.resolve(
          email === activeChallenge.email && !activeChallenge.invalidated
            ? activeChallenge.id
            : null,
        ),
      ),
      invalidateMagicLinkTokenById: jest.fn((id) => {
        if (id === activeChallenge.id) {
          activeChallenge.invalidated = true;
        }
        return Promise.resolve();
      }),
    };

    const service = new AuthService(
      new EmailNormalisationService(),
      new DisposableEmailService(config),
      rateLimitService,
      config,
      {
        verify: jest.fn().mockResolvedValue({ passed: true }),
      },
      { sendEmail: jest.fn() },
      repo,
    );

    const controller = new AuthController(service, config, rateLimitService);

    return { service, controller, activeChallenge };
  }

  it('invalidates the challenge after 5 wrong OTP attempts so the 6th correct attempt fails', async () => {
    const { service, activeChallenge } = setupHarness();

    for (let i = 0; i < 5; i += 1) {
      await expect(
        service.verifyMagicLink({
          email: 'seller@example.com',
          otp: '000000',
          clientIp: '10.0.0.1',
          userAgent: null,
        }),
      ).rejects.toThrow(InvalidMagicLinkError);
    }

    expect(activeChallenge.invalidated).toBe(true);

    await expect(
      service.verifyMagicLink({
        email: 'seller@example.com',
        otp: '654321',
        clientIp: '10.0.0.1',
        userAgent: null,
      }),
    ).rejects.toThrow(InvalidMagicLinkError);
  });

  it('allows a valid OTP after 1 wrong attempt', async () => {
    const { service } = setupHarness();

    await expect(
      service.verifyMagicLink({
        email: 'seller@example.com',
        otp: '111111',
        clientIp: '10.0.0.2',
        userAgent: null,
      }),
    ).rejects.toThrow(InvalidMagicLinkError);

    const res = await service.verifyMagicLink({
      email: 'seller@example.com',
      otp: '654321',
      clientIp: '10.0.0.2',
      userAgent: null,
    });
    expect(res.session.user.email).toBe('seller@example.com');
  });

  it('returns the exact same error message for unknown email vs wrong code', async () => {
    const { service } = setupHarness();

    let unknownErr: Error | undefined;
    let wrongCodeErr: Error | undefined;

    try {
      await service.verifyMagicLink({
        email: 'nobody@example.com',
        otp: '123456',
        clientIp: '10.0.0.3',
        userAgent: null,
      });
    } catch (e) {
      unknownErr = e as Error;
    }

    try {
      await service.verifyMagicLink({
        email: 'seller@example.com',
        otp: '123456',
        clientIp: '10.0.0.4',
        userAgent: null,
      });
    } catch (e) {
      wrongCodeErr = e as Error;
    }

    expect(unknownErr).toBeInstanceOf(InvalidMagicLinkError);
    expect(wrongCodeErr).toBeInstanceOf(InvalidMagicLinkError);
    expect(unknownErr?.message).toBe(wrongCodeErr?.message);
  });

  it('returns HTTP 429 with Retry-After header after 30 IP verify attempts', async () => {
    const { controller } = setupHarness();
    const setHeader = jest.fn();
    const res = {
      setHeader,
      cookie: jest.fn(),
    } as unknown as Response;
    const req = {
      ip: '203.0.113.99',
      socket: { remoteAddress: '203.0.113.99' },
      headers: {},
    } as unknown as Request;

    for (let i = 0; i < 30; i += 1) {
      await expect(
        controller.verifyMagicLink(
          { email: `unknown${i}@example.com`, otp: '000000' },
          req,
          res,
        ),
      ).rejects.toThrow();
    }

    let caught: unknown;
    try {
      await controller.verifyMagicLink(
        { email: 'unknown30@example.com', otp: '000000' },
        req,
        res,
      );
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(HttpException);
    expect((caught as HttpException).getStatus()).toBe(
      HttpStatus.TOO_MANY_REQUESTS,
    );
    expect(setHeader).toHaveBeenCalledWith(
      'Retry-After',
      expect.stringMatching(/^\d+$/),
    );
  });

  it('resets rate limits after the 15-minute window expires', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-03T12:00:00Z'));
    try {
      const { service } = setupHarness({ AUTH_VERIFY_RATE_LIMIT_PER_IP: 2 });

      await expect(
        service.verifyMagicLink({
          email: 'nobody@example.com',
          otp: '000000',
          clientIp: '10.0.0.5',
          userAgent: null,
        }),
      ).rejects.toThrow(InvalidMagicLinkError);
      await expect(
        service.verifyMagicLink({
          email: 'nobody@example.com',
          otp: '000000',
          clientIp: '10.0.0.5',
          userAgent: null,
        }),
      ).rejects.toThrow(InvalidMagicLinkError);

      await expect(
        service.verifyMagicLink({
          email: 'nobody@example.com',
          otp: '000000',
          clientIp: '10.0.0.5',
          userAgent: null,
        }),
      ).rejects.toMatchObject({ name: 'AuthRateLimitError' });

      jest.advanceTimersByTime(15 * 60 * 1000 + 1000);

      await expect(
        service.verifyMagicLink({
          email: 'nobody@example.com',
          otp: '000000',
          clientIp: '10.0.0.5',
          userAgent: null,
        }),
      ).rejects.toThrow(InvalidMagicLinkError);
    } finally {
      jest.useRealTimers();
    }
  });
});
