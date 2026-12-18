import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { AuthService } from '../../auth/application/auth.service';
import {
  ACCESS_COOKIE_NAME,
  AuthGuard,
  CSRF_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
} from '../../auth/presentation/guards/auth.guard';
import { CsrfGuard } from '../../auth/presentation/guards/csrf.guard';
import { DataExportService } from '../application/data-export.service';
import { UsersService } from '../application/users.service';
import { UsersController } from './users.controller';

describe('DELETE /users/me', () => {
  let app: INestApplication;
  const auth = { authenticateAccessToken: jest.fn() };
  const users = { deleteAccount: jest.fn() };

  const del = (payload: object) =>
    request(app.getHttpServer())
      .delete('/users/me')
      .set('Cookie', [
        `${ACCESS_COOKIE_NAME}=valid_token_12345678901234567890`,
        `${CSRF_COOKIE_NAME}=csrf_token_123`,
      ])
      .set('X-CSRF-Token', 'csrf_token_123')
      .send(payload);

  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      controllers: [UsersController],
      providers: [
        { provide: UsersService, useValue: users },
        { provide: DataExportService, useValue: {} },
        { provide: AuthService, useValue: auth },
        {
          provide: ConfigService,
          useValue: {
            get: (_k: string, d?: unknown) => d,
          },
        },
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

  it('rejects the string "false" with 400 and never deletes', async () => {
    await del({ confirm: 'false' }).expect(400);
    expect(users.deleteAccount).not.toHaveBeenCalled();
  });

  it('deletes with confirm=true and clears all session cookies', async () => {
    users.deleteAccount.mockResolvedValue({ deleted: true, deletedAt: 'x' });
    const res = await del({ confirm: true }).expect(200);
    expect(users.deleteAccount).toHaveBeenCalledWith('user-1', true);
    const cookies = (res.headers['set-cookie'] as unknown as string[]).join(
      '\n',
    );
    for (const name of [
      ACCESS_COOKIE_NAME,
      REFRESH_COOKIE_NAME,
      CSRF_COOKIE_NAME,
    ]) {
      expect(cookies).toContain(`${name}=;`);
    }
  });
});
