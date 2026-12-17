import { INestApplication } from '@nestjs/common';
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
import { AdminService } from '../application/admin.service';
import { AdminOperationsService } from '../application/admin-operations.service';
import { AdminOperationsController } from './admin-operations.controller';
import { AdminController } from './admin.controller';
import { AdminBillingController } from './admin-billing.controller';
import { AdminBillingService } from '../application/admin-billing.service';

describe('AdminController authorization boundary (401 / 403)', () => {
  let app: INestApplication;
  const authServiceMock = {
    authenticateAccessToken: jest.fn(),
  };
  const adminServiceMock = {
    getOverview: jest.fn(),
    listUsers: jest.fn(),
    getUserDetail: jest.fn(),
    revokeUserSessions: jest.fn(),
    updateUserRole: jest.fn(),
    listScans: jest.fn(),
    getScanDetail: jest.fn(),
    listAuditLogs: jest.fn(),
    getMonitoringOperations: jest.fn(),
    getAbuseOverview: jest.fn(),
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [
        AdminController,
        AdminOperationsController,
        AdminBillingController,
      ],
      providers: [
        { provide: AdminService, useValue: adminServiceMock },
        { provide: AdminOperationsService, useValue: {} },
        { provide: AdminBillingService, useValue: {} },
        { provide: AuthService, useValue: authServiceMock },
        AuthGuard,
        CsrfGuard,
        PlatformRoleGuard,
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  const sampleUuid = '11111111-1111-4111-8111-111111111111';
  const routes: Array<{
    method: 'get' | 'post' | 'patch' | 'delete';
    path: string;
    body?: Record<string, unknown>;
  }> = [
    { method: 'get', path: '/admin/overview' },
    { method: 'get', path: '/admin/billing/overview' },
    { method: 'get', path: '/admin/billing/subscriptions' },
    { method: 'get', path: '/admin/billing/payments' },
    { method: 'get', path: '/admin/billing/orders' },
    { method: 'get', path: '/admin/users' },
    { method: 'get', path: `/admin/users/${sampleUuid}` },
    {
      method: 'post',
      path: `/admin/users/${sampleUuid}/revoke-sessions`,
      body: { reason: 'test' },
    },
    {
      method: 'patch',
      path: `/admin/users/${sampleUuid}/role`,
      body: { role: 'ADMIN' },
    },
    { method: 'get', path: '/admin/scans' },
    { method: 'get', path: `/admin/scans/${sampleUuid}` },
    { method: 'get', path: '/admin/audit-logs' },
    { method: 'get', path: '/admin/system/queues' },
    { method: 'get', path: '/admin/monitoring' },
    { method: 'get', path: '/admin/abuse' },
    { method: 'get', path: `/admin/users/${sampleUuid}/activity` },
    {
      method: 'delete',
      path: `/admin/users/${sampleUuid}`,
      body: { reason: 'abuse report', confirmEmail: 'a@example.com' },
    },
    {
      method: 'post',
      path: `/admin/users/${sampleUuid}/suspend`,
      body: { reason: 'abuse report' },
    },
    { method: 'post', path: `/admin/users/${sampleUuid}/reactivate`, body: {} },
    { method: 'get', path: '/admin/domains' },
    { method: 'get', path: `/admin/domains/${sampleUuid}` },
    {
      method: 'delete',
      path: `/admin/domains/${sampleUuid}`,
      body: { reason: 'abuse report', confirmDomain: 'example.com' },
    },
    {
      method: 'post',
      path: `/admin/domains/${sampleUuid}/suspend-monitoring`,
      body: { reason: 'abuse report' },
    },
    {
      method: 'post',
      path: `/admin/domains/${sampleUuid}/resume-monitoring`,
      body: { reason: 'appeal accepted' },
    },
    {
      method: 'post',
      path: `/admin/domains/${sampleUuid}/revoke-verification`,
      body: { reason: 'abuse report' },
    },
    { method: 'post', path: `/admin/scans/${sampleUuid}/retry`, body: {} },
    { method: 'get', path: '/admin/system/queue-performance' },
    { method: 'post', path: '/admin/system/queues/monitoring/jobs/1/retry' },
    { method: 'get', path: '/admin/system/health' },
    { method: 'get', path: '/admin/notifications/logs' },
    { method: 'post', path: `/admin/notifications/logs/${sampleUuid}/retry` },
    { method: 'get', path: '/admin/dmarc/stats' },
    { method: 'get', path: '/admin/dmarc/imports' },
    { method: 'post', path: `/admin/dmarc/imports/${sampleUuid}/retry` },
    {
      method: 'post',
      path: '/admin/dmarc/reprocess',
      body: { reason: 'refresh sender identification' },
    },
  ];

  it.each(routes)(
    'returns 401 for unauthenticated $method $path',
    async ({ method, path, body }) => {
      authServiceMock.authenticateAccessToken.mockResolvedValue(null);
      const req = request(app.getHttpServer())[method](path);
      if (body) req.send(body);
      const res = await req;
      expect(res.status).toBe(401);
    },
  );

  it.each(routes)(
    'returns 403 for non-admin USER on $method $path',
    async ({ method, path, body }) => {
      authServiceMock.authenticateAccessToken.mockResolvedValue({
        sessionId: 'sess-user',
        activeOrganisationId: 'org-1',
        expiresAt: new Date(Date.now() + 3600_000),
        user: {
          id: 'user-1',
          email: 'seller@example.com',
          name: 'Seller',
          companyName: null,
          role: 'USER',
          defaultOrganisationId: 'org-1',
          emailVerifiedAt: new Date(),
          lastLoginAt: new Date(),
        },
      });

      const req = request(app.getHttpServer())
        [method](path)
        .set('Cookie', [
          `${ACCESS_COOKIE_NAME}=valid_token_12345678901234567890`,
          `${CSRF_COOKIE_NAME}=csrf_token_123`,
        ])
        .set('X-CSRF-Token', 'csrf_token_123');

      if (body) req.send(body);
      const res = await req;
      expect(res.status).toBe(403);
    },
  );
});
