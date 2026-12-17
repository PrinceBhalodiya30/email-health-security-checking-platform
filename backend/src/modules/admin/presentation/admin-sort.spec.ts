import {
  CanActivate,
  ExecutionContext,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import {
  AuthenticatedRequest,
  AuthGuard,
} from '../../auth/presentation/guards/auth.guard';
import { CsrfGuard } from '../../auth/presentation/guards/csrf.guard';
import { PlatformRoleGuard } from '../../auth/presentation/guards/platform-role.guard';
import { AdminOperationsService } from '../application/admin-operations.service';
import { AdminService } from '../application/admin.service';
import { AdminOperationsController } from './admin-operations.controller';
import { AdminController } from './admin.controller';

class AsAdmin implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    req.authUser = {
      userId: '11111111-1111-4111-8111-111111111111',
      email: 'admin@example.com',
      platformRole: 'ADMIN',
      sessionId: '11111111-1111-4111-8111-111111111111',
    };
    return true;
  }
}

describe('admin list sorting (query validation + whitelist)', () => {
  let app: INestApplication;
  const adminService = { listUsers: jest.fn(), listScans: jest.fn() };
  const ops = { listDomains: jest.fn() };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminController, AdminOperationsController],
      providers: [
        { provide: AdminService, useValue: adminService },
        { provide: AdminOperationsService, useValue: ops },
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

  it('passes a whitelisted user sort and order to the service', async () => {
    adminService.listUsers.mockResolvedValue({ items: [], total: 0 });
    await http().get('/api/admin/users?sort=email&order=asc').expect(200);
    expect(adminService.listUsers).toHaveBeenCalledWith(
      1,
      20,
      undefined,
      undefined,
      { sort: 'email', order: 'asc' },
    );
  });

  it('passes a valid accountStatus filter to the service', async () => {
    adminService.listUsers.mockResolvedValue({ items: [], total: 0 });
    await http().get('/api/admin/users?accountStatus=SUSPENDED').expect(200);
    expect(adminService.listUsers).toHaveBeenCalledWith(
      1,
      20,
      undefined,
      undefined,
      expect.objectContaining({ accountStatus: 'SUSPENDED' }),
    );
  });

  it('rejects an unknown accountStatus', async () => {
    await http().get('/api/admin/users?accountStatus=BANNED').expect(400);
  });

  it('drops a sort column that is not whitelisted for the endpoint', async () => {
    adminService.listScans.mockResolvedValue({ items: [], total: 0 });
    await http().get('/api/admin/scans?sort=password_hash').expect(200);
    expect(adminService.listScans).toHaveBeenCalledWith(
      1,
      20,
      undefined,
      undefined,
      undefined,
      { sort: undefined, order: undefined },
    );
  });

  it('rejects an invalid sort order and malformed sort values', async () => {
    await http().get('/api/admin/users?order=sideways').expect(400);
    await http().get('/api/admin/users?sort=a;drop').expect(400);
  });

  it('rejects an unknown domain sort column', async () => {
    await http().get('/api/admin/domains?sort=owner_email').expect(400);
  });
});
