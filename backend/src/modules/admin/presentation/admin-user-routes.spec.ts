import {
  CanActivate,
  ConflictException,
  ExecutionContext,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AllExceptionsFilter } from '../../../common/filters/all-exceptions.filter';
import {
  AuthenticatedRequest,
  AuthGuard,
} from '../../auth/presentation/guards/auth.guard';
import { CsrfGuard } from '../../auth/presentation/guards/csrf.guard';
import { PlatformRoleGuard } from '../../auth/presentation/guards/platform-role.guard';
import { AdminOperationsService } from '../application/admin-operations.service';
import { AdminService } from '../application/admin.service';
import { AdminOperationsController } from './admin-operations.controller';

const ADMIN = '11111111-1111-4111-8111-111111111111';
const TARGET = '22222222-2222-4222-8222-222222222222';

class AsAdmin implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    req.authUser = {
      userId: ADMIN,
      email: 'admin@example.com',
      platformRole: 'ADMIN',
      sessionId: ADMIN,
    };
    return true;
  }
}

describe('admin user routes over HTTP (validation, wiring, error mapping)', () => {
  let app: INestApplication;
  const adminService = {
    deleteUser: jest.fn(),
    suspendUser: jest.fn(),
    reactivateUser: jest.fn(),
    getUserActivity: jest.fn(),
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminOperationsController],
      providers: [
        { provide: AdminService, useValue: adminService },
        { provide: AdminOperationsService, useValue: {} },
      ],
    })
      .overrideGuard(AuthGuard)
      .useClass(AsAdmin)
      .overrideGuard(CsrfGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(PlatformRoleGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
  });

  afterAll(async () => app.close());
  beforeEach(() => jest.clearAllMocks());

  const http = () =>
    request(app.getHttpServer() as Parameters<typeof request>[0]);

  it('DELETE rejects a missing reason / confirmation and unknown fields before reaching the service', async () => {
    await http().delete(`/api/admin/users/${TARGET}`).send({}).expect(400);
    await http()
      .delete(`/api/admin/users/${TARGET}`)
      .send({ reason: 'ok', confirmEmail: 'a@example.com' }) // reason too short
      .expect(400);
    await http()
      .delete(`/api/admin/users/${TARGET}`)
      .send({
        reason: 'cleanup now',
        confirmEmail: 'a@example.com',
        force: true,
      })
      .expect(400);
    await http().delete('/api/admin/users/not-a-uuid').send({}).expect(400);
    expect(adminService.deleteUser).not.toHaveBeenCalled();
  });

  it('DELETE passes the actor, target and trimmed body to the service', async () => {
    adminService.deleteUser.mockResolvedValue({
      userId: TARGET,
      deleted: true,
    });
    const res = await http()
      .delete(`/api/admin/users/${TARGET}`)
      .send({ reason: '  cleanup now ', confirmEmail: ' a@example.com ' })
      .expect(200);
    expect(res.body).toEqual({ userId: TARGET, deleted: true });
    expect(adminService.deleteUser).toHaveBeenCalledWith(
      TARGET,
      ADMIN,
      expect.objectContaining({
        reason: 'cleanup now',
        confirmEmail: 'a@example.com',
      }),
      expect.anything(),
    );
  });

  it('maps a last-admin refusal to a 409 in the standard error format', async () => {
    adminService.deleteUser.mockRejectedValue(
      new ConflictException('You are the last platform admin.'),
    );
    const res = await http()
      .delete(`/api/admin/users/${TARGET}`)
      .send({ reason: 'cleanup now', confirmEmail: 'a@example.com' })
      .expect(409);
    expect(res.body).toMatchObject({ statusCode: 409 });
  });

  it('suspend requires a reason; reactivate reason is optional', async () => {
    await http()
      .post(`/api/admin/users/${TARGET}/suspend`)
      .send({})
      .expect(400);
    adminService.suspendUser.mockResolvedValue({
      userId: TARGET,
      status: 'SUSPENDED',
    });
    await http()
      .post(`/api/admin/users/${TARGET}/suspend`)
      .send({ reason: 'abuse report' })
      .expect(200);
    expect(adminService.suspendUser).toHaveBeenCalledWith(
      TARGET,
      ADMIN,
      'abuse report',
      expect.anything(),
    );
    adminService.reactivateUser.mockResolvedValue({
      userId: TARGET,
      status: 'ACTIVE',
    });
    await http()
      .post(`/api/admin/users/${TARGET}/reactivate`)
      .send({})
      .expect(200);
    expect(adminService.reactivateUser).toHaveBeenCalledWith(
      TARGET,
      ADMIN,
      undefined,
      expect.anything(),
    );
  });

  it('activity validates and bounds pagination', async () => {
    adminService.getUserActivity.mockResolvedValue({ items: [] });
    await http()
      .get(`/api/admin/users/${TARGET}/activity?page=2&limit=10`)
      .expect(200);
    expect(adminService.getUserActivity).toHaveBeenCalledWith(TARGET, 2, 10);
    await http()
      .get(`/api/admin/users/${TARGET}/activity?limit=1000`)
      .expect(400);
    await http().get(`/api/admin/users/${TARGET}/activity?page=0`).expect(400);
  });
});
