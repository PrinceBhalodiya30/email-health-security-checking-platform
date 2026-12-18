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
import { CloudflareService } from '../application/cloudflare.service';
import { CloudflareFixController } from './cloudflare.controller';

describe('POST /domains/:domainId/cloudflare/apply confirm flag', () => {
  let app: INestApplication;
  const auth = { authenticateAccessToken: jest.fn() };
  const cf = { apply: jest.fn() };
  const id = '11111111-1111-4111-8111-111111111111';

  const post = (payload: object) =>
    request(app.getHttpServer())
      .post(`/domains/${id}/cloudflare/apply`)
      .set('Cookie', [
        `${ACCESS_COOKIE_NAME}=valid_token_12345678901234567890`,
        `${CSRF_COOKIE_NAME}=csrf_token_123`,
      ])
      .set('X-CSRF-Token', 'csrf_token_123')
      .send(payload);

  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      controllers: [CloudflareFixController],
      providers: [
        { provide: CloudflareService, useValue: cf },
        { provide: AuthService, useValue: auth },
        AuthGuard,
        CsrfGuard,
      ],
    }).compile();
    app = mod.createNestApplication();
    app.use(cookieParser());
    // Same options as src/api/main.ts
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    await app.init();
  });
  afterAll(() => app.close());
  beforeEach(() => {
    jest.clearAllMocks();
    auth.authenticateAccessToken.mockResolvedValue({
      sessionId: 's',
      activeOrganisationId: 'org-1',
      expiresAt: new Date(Date.now() + 3_600_000),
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
  });

  it('rejects the string "false" with 400 and never applies', async () => {
    await post({ action: 'SPF_USE_HOSTED', confirm: 'false' }).expect(400);
    expect(cf.apply).not.toHaveBeenCalled();
  });

  it('applies when confirm is the boolean true', async () => {
    cf.apply.mockResolvedValue({ ok: true });
    await post({ action: 'SPF_USE_HOSTED', confirm: true }).expect(200);
    expect(cf.apply).toHaveBeenCalledTimes(1);
  });
});
