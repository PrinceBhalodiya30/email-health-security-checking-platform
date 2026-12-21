import {
  CanActivate,
  ExecutionContext,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AllExceptionsFilter } from '../../../common/filters/all-exceptions.filter';
import { RateLimitService } from '../../../infrastructure/rate-limit/rate-limit.service';
import { QueueHealthService } from '../../../infrastructure/queue/queue-health.service';
import { AdminService } from '../../admin/application/admin.service';
import { AdminController } from '../../admin/presentation/admin.controller';
import { DomainsService } from '../../domains/application/domains.service';
import { DomainVerificationService } from '../../domains/application/domain-verification.service';
import { DomainsController } from '../../domains/presentation/domains.controller';
import { CreatePublicScanUseCase } from '../../public-scans/application/create-public-scan.use-case';
import { GetPublicScanReportUseCase } from '../../public-scans/application/get-public-scan-report.use-case';
import { GetPublicScanStatusUseCase } from '../../public-scans/application/get-public-scan-status.use-case';
import { RevokePublicScanAccessUseCase } from '../../public-scans/application/revoke-public-scan-access.use-case';
import { ScanAccessDeniedError } from '../../public-scans/domain/public-scan.errors';
import { PublicScansController } from '../../public-scans/presentation/public-scans.controller';
import { ScanClaimService } from '../../scans/application/scan-claim.service';
import { ScansController } from '../../scans/presentation/scans.controller';
import { AuthService } from '../application/auth.service';
import { AuthController } from './auth.controller';
import { AuthenticatedRequest, AuthGuard } from './guards/auth.guard';
import { CsrfGuard } from './guards/csrf.guard';
import { PlatformRoleGuard } from './guards/platform-role.guard';

const VALID_UUID = '11111111-1111-4111-8111-111111111111';

class AllowAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    req.authUser = {
      userId: VALID_UUID,
      email: 'admin@example.com',
      platformRole: 'ADMIN',
      sessionId: VALID_UUID,
    };
    return true;
  }
}

describe('Item 6: UUID route parameter validation & OAuth callback DTO', () => {
  async function createTestApp(rateLimitOverride?: {
    allowed: boolean;
    retryAfterSeconds: number;
  }) {
    const consumeMock = jest
      .fn()
      .mockResolvedValue(
        rateLimitOverride ?? { allowed: true, retryAfterSeconds: 0 },
      );
    const moduleRef = await Test.createTestingModule({
      controllers: [
        DomainsController,
        ScansController,
        AdminController,
        PublicScansController,
        AuthController,
      ],
      providers: [
        {
          provide: DomainsService,
          useValue: {
            getDomain: jest
              .fn()
              .mockRejectedValue(new NotFoundException('Domain not found')),
          },
        },
        { provide: DomainVerificationService, useValue: {} },
        {
          provide: ScanClaimService,
          useValue: {
            getAuthenticatedScanReport: jest
              .fn()
              .mockRejectedValue(new NotFoundException('Scan not found')),
          },
        },
        {
          provide: AdminService,
          useValue: {
            getUserDetail: jest
              .fn()
              .mockRejectedValue(new NotFoundException('User not found')),
          },
        },
        { provide: QueueHealthService, useValue: {} },
        { provide: CreatePublicScanUseCase, useValue: {} },
        {
          provide: GetPublicScanStatusUseCase,
          useValue: {
            execute: jest
              .fn()
              .mockRejectedValue(
                new ScanAccessDeniedError('Invalid scan token'),
              ),
          },
        },
        { provide: GetPublicScanReportUseCase, useValue: {} },
        { provide: RevokePublicScanAccessUseCase, useValue: {} },
        { provide: AuthService, useValue: {} },
        {
          provide: RateLimitService,
          useValue: {
            consume: consumeMock,
          },
        },
        {
          provide: ConfigService,
          useValue: { get: jest.fn((_k: string, d?: unknown) => d) },
        },
      ],
    })
      .overrideGuard(AuthGuard)
      .useClass(AllowAuthGuard)
      .overrideGuard(CsrfGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(PlatformRoleGuard)
      .useValue({ canActivate: () => true })
      .compile();

    const app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    await app.init();
    return app;
  }

  it('returns 400 in standard error format for malformed UUIDs and 404 for missing valid UUIDs', async () => {
    const app = await createTestApp();
    const server = app.getHttpServer() as Parameters<typeof request>[0];
    try {
      const badDomain = await request(server)
        .get('/api/domains/not-a-uuid')
        .expect(400);
      expect(badDomain.body).toMatchObject({
        statusCode: 400,
        error: 'Bad Request',
        path: '/api/domains/not-a-uuid',
      });

      await request(server).get('/api/scans/not-a-uuid/report').expect(400);

      await request(server).get('/api/admin/users/not-a-uuid').expect(400);

      await request(server).get(`/api/domains/${VALID_UUID}`).expect(404);
    } finally {
      await app.close();
    }
  });

  it('keeps public scan capability-token 403 behaviour unchanged for valid UUIDs', async () => {
    const app = await createTestApp();
    const server = app.getHttpServer() as Parameters<typeof request>[0];
    try {
      await request(server)
        .get('/api/public/scans/not-a-uuid')
        .set('x-scan-token', 'wrong')
        .expect(400);

      const res = await request(server)
        .get(`/api/public/scans/${VALID_UUID}`)
        .set('x-scan-token', 'wrong-token')
        .expect(403);
      expect((res.body as { statusCode: number }).statusCode).toBe(403);
    } finally {
      await app.close();
    }
  });

  it('rejects overlong OAuth state query parameter with 400 and accepts standard Google callback params', async () => {
    const app = await createTestApp();
    const server = app.getHttpServer() as Parameters<typeof request>[0];
    try {
      await request(server)
        .get('/api/auth/google/callback')
        .query({ code: 'abc', state: 's'.repeat(300) })
        .expect(400);

      // Standard Google callback includes iss, scope, authuser, hd, prompt;
      // ValidationPipe must allow them (AuthService mock will fail after validation, not 400)
      const res = await request(server).get('/api/auth/google/callback').query({
        state: 'valid-state',
        iss: 'https://accounts.google.com',
        code: '4/0AUn6Hd8p8Zu',
        scope: 'email profile openid',
        authuser: '0',
        hd: 'example.com',
        prompt: 'none',
      });
      expect(res.status).not.toBe(400);
    } finally {
      await app.close();
    }
  });

  it('returns 429 with Retry-After when Google OAuth rate limit is exceeded', async () => {
    const app = await createTestApp({ allowed: false, retryAfterSeconds: 42 });
    const server = app.getHttpServer() as Parameters<typeof request>[0];
    try {
      const startRes = await request(server)
        .get('/api/auth/google')
        .expect(429);
      expect(startRes.headers['retry-after']).toBe('42');

      const callbackRes = await request(server)
        .get('/api/auth/google/callback')
        .query({ code: 'abc', state: 'valid-state' })
        .expect(429);
      expect(callbackRes.headers['retry-after']).toBe('42');
    } finally {
      await app.close();
    }
  });
});
