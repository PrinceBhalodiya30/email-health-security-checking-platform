import { getQueueToken } from '@nestjs/bullmq';
import { ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { ApiModule } from '../src/api/api.module';
import { PrismaService } from '../src/infrastructure/database/prisma.service';
import {
  DIAGNOSTICS_QUEUE,
  PUBLIC_SCANS_QUEUE,
} from '../src/infrastructure/queue/queue.constants';
import { RedisService } from '../src/infrastructure/redis/redis.service';
import {
  CreateAnonymousScanInput,
  PUBLIC_SCAN_REPOSITORY,
  PublicScanRepositoryPort,
} from '../src/modules/public-scans/domain/public-scan.repository.port';
import { PublicScanRecord } from '../src/modules/public-scans/domain/public-scan.entity';

describe('API Process (e2e)', () => {
  let app: NestExpressApplication;
  const originalEnv = process.env;
  const inMemoryScans = new Map<string, PublicScanRecord>();
  const queueAddMock = jest.fn(
    (_name: string, _data: unknown, opts?: { jobId?: string }) =>
      Promise.resolve({
        id: opts?.jobId ?? 'mock-job-id',
      }),
  );
  const publicScanQueueAddMock = jest.fn(() =>
    Promise.resolve({ id: 'public-scan:1' }),
  );
  const queueGetJobCountsMock = jest.fn(() =>
    Promise.resolve({
      waiting: 1,
      active: 0,
      completed: 0,
      failed: 0,
      delayed: 0,
    }),
  );
  const queueGetFailedMock = jest.fn(() => Promise.resolve([]));

  const inMemoryScanRepo: PublicScanRepositoryPort = {
    findQueuedScansOlderThan: jest.fn().mockResolvedValue([]),
    createAnonymousScan: jest.fn((input: CreateAnonymousScanInput) => {
      const record: PublicScanRecord = {
        id: '00000000-0000-4000-8000-000000000001',
        userId: null,
        normalizedDomain: input.normalizedDomain,
        status: 'QUEUED',
        scoreTotal: null,
        scoreDelivery: null,
        scoreSecurity: null,
        grade: null,
        rulesVersion: null,
        failureReason: null,
        accessTokenHash: input.accessTokenHash,
        accessRevokedAt: null,
        correlationId: input.correlationId,
        startedAt: null,
        completedAt: null,
        createdAt: new Date(),
        expiresAt: input.expiresAt,
      };
      inMemoryScans.set(record.id, record);
      return Promise.resolve(record);
    }),
    findById: jest.fn((scanId: string) =>
      Promise.resolve(inMemoryScans.get(scanId) ?? null),
    ),
    findWithReportById: jest.fn((scanId: string) => {
      const scan = inMemoryScans.get(scanId);
      return Promise.resolve(
        scan ? { scan, checks: [], findings: [], summary: null } : null,
      );
    }),
    revokeAccessToken: jest.fn((scanId: string) => {
      const scan = inMemoryScans.get(scanId);
      if (scan) {
        scan.accessRevokedAt = new Date();
      }
      return Promise.resolve();
    }),
    countActiveAnonymousScansByIpHash: jest.fn(() => Promise.resolve(0)),
    markFailed: jest.fn(() => Promise.resolve()),
    markRunning: jest.fn(() => Promise.resolve(new Date())),
    markPartialOrchestrationComplete: jest.fn(() => Promise.resolve(true)),
    recoverStaleScans: jest.fn(() => Promise.resolve(0)),
    deleteExpiredAnonymousScans: jest.fn(() => Promise.resolve(0)),
  };

  beforeAll(async () => {
    process.env = {
      ...originalEnv,
      NODE_ENV: 'test',
      API_PORT: '3000',
      DATABASE_URL:
        'postgresql://user:pass@localhost:5432/email_health_platform',
      REDIS_HOST: 'localhost',
      REDIS_PORT: '6379',
      CORS_ORIGINS: 'http://localhost:3001',
    };

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [ApiModule],
    })
      .overrideProvider(PrismaService)
      .useValue({ onModuleInit: jest.fn(), onModuleDestroy: jest.fn() })
      .overrideProvider(RedisService)
      .useValue({
        ping: jest.fn().mockResolvedValue(false),
        getClient: jest.fn(),
        onModuleDestroy: jest.fn(),
      })
      .overrideProvider(getQueueToken(DIAGNOSTICS_QUEUE))
      .useValue({
        add: queueAddMock,
        getJobCounts: queueGetJobCountsMock,
        getFailed: queueGetFailedMock,
        close: jest.fn(),
      })
      .overrideProvider(getQueueToken(PUBLIC_SCANS_QUEUE))
      .useValue({
        add: publicScanQueueAddMock,
        close: jest.fn(),
      })
      .overrideProvider(PUBLIC_SCAN_REPOSITORY)
      .useValue(inMemoryScanRepo)
      .compile();

    app = moduleFixture.createNestApplication<NestExpressApplication>();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );

    const swaggerConfig = new DocumentBuilder()
      .setTitle('Email Health & Security Platform API')
      .setVersion('1.0.0')
      .build();
    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('api/docs', app, document);

    await app.init();
  });

  afterAll(async () => {
    await app.close();
    process.env = originalEnv;
  });

  it('GET /api/health returns 200 with health payload', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/health')
      .expect(200);

    const body = response.body as Record<string, unknown>;
    expect(body.status).toBe('ok');
    expect(body.service).toBe('email-health-api');
    expect(body.environment).toBe('test');
    expect(typeof body.timestamp).toBe('string');
    expect(typeof body.uptimeSeconds).toBe('number');
  });

  it('GET /api/docs-json serves the OpenAPI specification', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/docs-json')
      .expect(200);

    const body = response.body as {
      info?: { title?: string };
      paths?: Record<string, unknown>;
    };
    expect(body.info?.title).toBe('Email Health & Security Platform API');
    expect(body.paths).toHaveProperty('/api/health');
  });

  it('returns consistent error envelope for unknown routes', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/does-not-exist')
      .expect(404);

    const body = response.body as Record<string, unknown>;
    expect(body.statusCode).toBe(404);
    expect(body.path).toBe('/api/does-not-exist');
    expect(typeof body.timestamp).toBe('string');
  });

  it('POST /api/diagnostics/ping requires platform-admin authentication', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/diagnostics/ping')
      .send({ message: 'test-ping', idempotencyKey: 'e2e-ping-1' })
      .expect(401);

    expect(response.status).toBe(401);
    expect(queueAddMock).not.toHaveBeenCalled();
  });

  it('GET /api/diagnostics/queue-health requires platform-admin authentication', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/diagnostics/queue-health')
      .expect(401);

    expect(response.status).toBe(401);
  });

  it('POST /api/public/scans rejects invalid URLs and IP literals with 400', async () => {
    await request(app.getHttpServer())
      .post('/api/public/scans')
      .send({ domain: 'https://example.com/login' })
      .expect(400);

    await request(app.getHttpServer())
      .post('/api/public/scans')
      .send({ domain: '127.0.0.1' })
      .expect(400);
  });

  it('POST /api/public/scans creates anonymous scan, requires capability token for status/report, and protects private fields', async () => {
    const createRes = await request(app.getHttpServer())
      .post('/api/public/scans')
      .send({ domain: '  Example.COM. ' })
      .expect(202);

    const created = createRes.body as {
      scanId: string;
      domain: string;
      status: string;
      accessToken: string;
    };
    expect(created.domain).toBe('example.com');
    expect(created.status).toBe('QUEUED');
    expect(created.accessToken).toMatch(/^[0-9a-f]{64}$/);
    expect(publicScanQueueAddMock).toHaveBeenCalledTimes(1);

    // Scan ID alone must NOT grant access
    await request(app.getHttpServer())
      .get(`/api/public/scans/${created.scanId}`)
      .expect(403);
    await request(app.getHttpServer())
      .get(`/api/public/scans/${created.scanId}/report`)
      .expect(403);

    // Valid capability returns public-safe status
    const statusRes = await request(app.getHttpServer())
      .get(`/api/public/scans/${created.scanId}`)
      .set('x-scan-token', created.accessToken)
      .expect(200);

    const statusBody = statusRes.body as Record<string, unknown>;
    expect(statusBody.scanId).toBe(created.scanId);
    expect(statusBody.domain).toBe('example.com');
    expect(statusBody.status).toBe('QUEUED');
    expect(statusBody.organisationId).toBeUndefined();
    expect(statusBody.userId).toBeUndefined();
    expect(statusBody.accessTokenHash).toBeUndefined();

    // Report is 409 while QUEUED
    await request(app.getHttpServer())
      .get(`/api/public/scans/${created.scanId}/report`)
      .set('x-scan-token', created.accessToken)
      .expect(409);

    // Simulate worker completing Phase 4 orchestration
    const stored = inMemoryScans.get(created.scanId);
    if (stored) {
      stored.status = 'PARTIAL';
      stored.completedAt = new Date();
      stored.failureReason =
        'DNS and security checks are not yet enabled (pending Phase 5 scanner)';
    }

    const reportRes = await request(app.getHttpServer())
      .get(`/api/public/scans/${created.scanId}/report`)
      .set('x-scan-token', created.accessToken)
      .expect(200);

    const reportBody = reportRes.body as Record<string, unknown>;
    expect(reportBody.scanId).toBe(created.scanId);
    expect(reportBody.status).toBe('PARTIAL');
    expect(reportBody.organisationId).toBeUndefined();
    expect(reportBody.accessTokenHash).toBeUndefined();

    // Revoke capability token and verify subsequent access is denied (403)
    await request(app.getHttpServer())
      .post(`/api/public/scans/${created.scanId}/revoke`)
      .set('x-scan-token', created.accessToken)
      .expect(200);

    await request(app.getHttpServer())
      .get(`/api/public/scans/${created.scanId}/report`)
      .set('x-scan-token', created.accessToken)
      .expect(403);
  });
});
