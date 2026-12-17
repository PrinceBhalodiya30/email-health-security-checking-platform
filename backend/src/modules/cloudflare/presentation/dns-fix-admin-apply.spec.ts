import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { AuthService } from '../../auth/application/auth.service';
import {
  ACCESS_COOKIE_NAME,
  AuthGuard,
  CSRF_COOKIE_NAME,
} from '../../auth/presentation/guards/auth.guard';
import { CsrfGuard } from '../../auth/presentation/guards/csrf.guard';
import { PlatformRoleGuard } from '../../auth/presentation/guards/platform-role.guard';
import { DnsFixProposalsService } from '../application/dns-fix-proposals.service';
import { DnsFixAdminController } from './dns-fix-proposals.controller';

describe('POST /admin/dns-fixes/:id/apply', () => {
  let app: INestApplication;
  const auth = { authenticateAccessToken: jest.fn() };
  const svc = { adminApply: jest.fn() };
  const id = '11111111-1111-4111-8111-111111111111';
  const body = {
    action: 'SPF_USE_HOSTED',
    expectedChanges: [{ op: 'update', type: 'TXT' }],
  };
  const session = (role: 'USER' | 'ADMIN') => ({
    sessionId: 's',
    activeOrganisationId: 'org-1',
    expiresAt: new Date(Date.now() + 3_600_000),
    user: {
      id: 'user-1',
      email: 'a@example.com',
      name: 'A',
      companyName: null,
      role,
      defaultOrganisationId: 'org-1',
      emailVerifiedAt: new Date(),
      lastLoginAt: new Date(),
    },
  });
  const post = (payload: object = body) =>
    request(app.getHttpServer())
      .post(`/admin/dns-fixes/${id}/apply`)
      .set('Cookie', [
        `${ACCESS_COOKIE_NAME}=valid_token_12345678901234567890`,
        `${CSRF_COOKIE_NAME}=csrf_token_123`,
      ])
      .set('X-CSRF-Token', 'csrf_token_123')
      .send(payload);

  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      controllers: [DnsFixAdminController],
      providers: [
        { provide: DnsFixProposalsService, useValue: svc },
        { provide: AuthService, useValue: auth },
        AuthGuard,
        CsrfGuard,
        PlatformRoleGuard,
      ],
    }).compile();
    app = mod.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
  });
  afterAll(() => app.close());
  beforeEach(() => jest.clearAllMocks());

  it('401 when unauthenticated', async () => {
    auth.authenticateAccessToken.mockResolvedValue(null);
    await request(app.getHttpServer())
      .post(`/admin/dns-fixes/${id}/apply`)
      .send(body)
      .expect(401);
  });

  it('403 for a non-admin user, and the service is never called', async () => {
    auth.authenticateAccessToken.mockResolvedValue(session('USER'));
    await post().expect(403);
    expect(svc.adminApply).not.toHaveBeenCalled();
  });

  it('a platform admin reaches the service with their own id and the previewed diff', async () => {
    auth.authenticateAccessToken.mockResolvedValue(session('ADMIN'));
    svc.adminApply.mockResolvedValue({ id, status: 'APPLIED' });
    const res = await post().expect(200);
    expect((res.body as { status: string }).status).toBe('APPLIED');
    expect(svc.adminApply).toHaveBeenCalledWith(
      'user-1',
      id,
      expect.objectContaining({ action: 'SPF_USE_HOSTED' }),
      body.expectedChanges,
    );
  });

  it('400 when the previewed diff is missing', async () => {
    auth.authenticateAccessToken.mockResolvedValue(session('ADMIN'));
    await post({ action: 'SPF_USE_HOSTED' }).expect(400);
    expect(svc.adminApply).not.toHaveBeenCalled();
  });
});
