import {
  INestApplication,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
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
import { DmarcService } from '../application/dmarc.service';
import { DmarcController } from './dmarc.controller';

describe('DmarcController authorization and routing', () => {
  let app: INestApplication;
  const auth = { authenticateAccessToken: jest.fn() };
  const service = {
    getAnalytics: jest.fn(),
    getSetupHelper: jest.fn(),
    listSenders: jest.fn(),
    getReadiness: jest.fn(),
    updateSenderDecision: jest.fn(),
  };
  const id = '11111111-1111-4111-8111-111111111111';

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [DmarcController],
      providers: [
        { provide: DmarcService, useValue: service },
        { provide: AuthService, useValue: auth },
        AuthGuard,
        CsrfGuard,
      ],
    }).compile();
    app = moduleRef.createNestApplication();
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

  const signedIn = () =>
    auth.authenticateAccessToken.mockResolvedValue({
      sessionId: 's1',
      activeOrganisationId: 'org-1',
      expiresAt: new Date(Date.now() + 3600_000),
      user: {
        id: 'user-1',
        email: 'a@example.com',
        name: 'A',
        companyName: null,
        role: 'USER',
        defaultOrganisationId: 'org-1',
        emailVerifiedAt: new Date(),
        lastLoginAt: new Date(),
      },
    });
  const authed = (req: request.Test) =>
    req
      .set('Cookie', [
        `${ACCESS_COOKIE_NAME}=valid_token_12345678901234567890`,
        `${CSRF_COOKIE_NAME}=csrf_token_123`,
      ])
      .set('X-CSRF-Token', 'csrf_token_123');

  const reads = ['analytics', 'senders', 'readiness', 'setup'];
  it.each(reads)('returns 401 for unauthenticated GET /%s', async (path) => {
    auth.authenticateAccessToken.mockResolvedValue(null);
    const res = await request(app.getHttpServer()).get(
      `/domains/${id}/dmarc/${path}`,
    );
    expect(res.status).toBe(401);
    expect(service.getAnalytics).not.toHaveBeenCalled();
  });

  it('returns 401 for an unauthenticated sender decision', async () => {
    auth.authenticateAccessToken.mockResolvedValue(null);
    const res = await request(app.getHttpServer())
      .patch(`/domains/${id}/dmarc/senders/${id}/status`)
      .send({ status: 'BLOCKED' });
    expect(res.status).toBe(401);
  });

  it('passes the signed-in user id and days to analytics', async () => {
    signedIn();
    service.getAnalytics.mockResolvedValue({ points: [] });
    const res = await authed(
      request(app.getHttpServer()).get(`/domains/${id}/dmarc/analytics?days=7`),
    );
    expect(res.status).toBe(200);
    expect(service.getAnalytics).toHaveBeenCalledWith(id, 'user-1', 7);
  });

  it('rejects a non-numeric days value and a non-UUID domain id', async () => {
    signedIn();
    expect(
      (
        await authed(
          request(app.getHttpServer()).get(
            `/domains/${id}/dmarc/analytics?days=abc`,
          ),
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await authed(
          request(app.getHttpServer()).get(
            '/domains/not-a-uuid/dmarc/analytics',
          ),
        )
      ).status,
    ).toBe(400);
  });

  it("does not leak another user's domain: a 404 from the service is returned as 404", async () => {
    signedIn();
    service.getAnalytics.mockRejectedValue(
      new NotFoundException('Managed domain not found.'),
    );
    const res = await authed(
      request(app.getHttpServer()).get(`/domains/${id}/dmarc/analytics`),
    );
    expect(res.status).toBe(404);
  });

  it('rejects an unknown sender decision status and unknown body fields', async () => {
    signedIn();
    const bad = await authed(
      request(app.getHttpServer())
        .patch(`/domains/${id}/dmarc/senders/${id}/status`)
        .send({ status: 'HACKED' }),
    );
    expect(bad.status).toBe(400);
    const extra = await authed(
      request(app.getHttpServer())
        .patch(`/domains/${id}/dmarc/senders/${id}/status`)
        .send({ status: 'BLOCKED', userId: 'x' }),
    );
    expect(extra.status).toBe(400);
    expect(service.updateSenderDecision).not.toHaveBeenCalled();
  });

  it('requires the CSRF token on state-changing sender decisions', async () => {
    signedIn();
    const res = await request(app.getHttpServer())
      .patch(`/domains/${id}/dmarc/senders/${id}/status`)
      .set('Cookie', [`${ACCESS_COOKIE_NAME}=valid_token_12345678901234567890`])
      .send({ status: 'BLOCKED' });
    expect(res.status).toBe(403);
  });
});
