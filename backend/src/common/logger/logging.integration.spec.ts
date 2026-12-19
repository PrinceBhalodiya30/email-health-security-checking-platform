import {
  Controller,
  Get,
  Logger as NestLogger,
  Module,
  Query,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Writable } from 'node:stream';
import { Logger, LoggerModule } from 'nestjs-pino';
import request from 'supertest';
import { requestContextMiddleware } from '../context/request-context.middleware';
import { buildLoggerOptions } from './logging.config';

@Controller('probe')
class ProbeController {
  private readonly log = new NestLogger('ProbeController');

  @Get()
  get(@Query() _query: Record<string, string>) {
    void _query;
    this.log.log('plain nest logger line');
    this.log.warn(
      'upstream failed postgresql://user:hunter2@db:5432/x Bearer abc.def.ghi sk_live_ABC123',
    );
    this.log.log({ accessToken: 'SECRETTOKEN', plan: 'PROTECT' });
    return { ok: true };
  }
}

describe('pino logging (integration)', () => {
  let app: NestExpressApplication;
  const lines: Array<Record<string, unknown>> = [];
  const raw: string[] = [];

  beforeAll(async () => {
    const stream = new Writable({
      write(chunk: Buffer, _enc, cb) {
        for (const l of chunk.toString().split('\n').filter(Boolean)) {
          raw.push(l);
          lines.push(JSON.parse(l) as Record<string, unknown>);
        }
        cb();
      },
    });
    const options = buildLoggerOptions({
      process: 'api',
      nodeEnv: 'production',
      level: 'debug',
      hashIp: (ip) => `hash(${ip})`,
    });
    @Module({
      imports: [LoggerModule.forRoot({ pinoHttp: { ...options, stream } })],
      controllers: [ProbeController],
    })
    class TestModule {}

    app = await NestFactory.create<NestExpressApplication>(TestModule, {
      bufferLogs: true,
      logger: false,
    });
    app.useLogger(app.get(Logger));
    app.use(requestContextMiddleware);
    await app.init();
    // bufferLogs holds Nest Logger output until listen(); supertest never listens.
    app.flushLogs();
  });

  afterAll(() => app.close());
  beforeEach(() => {
    lines.length = 0;
    raw.length = 0;
  });

  it('tags plain Nest logger lines and the access log with the request id; echoes the header', async () => {
    const res = await request(app.getHttpServer())
      .get('/probe?token=MAGICSECRET')
      .set('x-request-id', 'req-abc-1')
      .set('Authorization', 'Bearer SUPERSECRET')
      .set('Cookie', 'ehp_access=COOKIESECRET');
    expect(res.headers['x-request-id']).toBe('req-abc-1');
    const plain = lines.find((l) => l.message === 'plain nest logger line');
    expect(plain).toMatchObject({
      requestId: 'req-abc-1',
      correlationId: 'req-abc-1',
      context: 'ProbeController',
      level: 'INFO',
      process: 'api',
    });
    expect(typeof plain?.timestamp).toBe('string');

    const access = lines.find((l) =>
      String(l.message).startsWith('GET /probe'),
    );
    expect(access).toMatchObject({ requestId: 'req-abc-1', level: 'INFO' });
    expect(access?.message).toBe('GET /probe 200');
  });

  it('emits each access-log key once and includes route and ipHash', async () => {
    await request(app.getHttpServer()).get('/probe');
    const line = raw.find((l) => l.includes('"GET /probe 200"')) ?? '';
    for (const key of ['route', 'ipHash', 'requestId', 'req']) {
      expect(line.split(`"${key}":`).length - 1).toBe(1);
    }
    expect(line).toContain('"route":"/probe"');
    expect(line).toContain('"ipHash":"hash(');
  });

  it('renders structured object logs (worker job events) with message, fields and a scrubbed err', () => {
    new NestLogger('RetentionProcessor').error({
      message: 'Job failed permanently',
      event: 'job_failed',
      queue: 'retention',
      jobId: 'j9',
      correlationId: 'req-77',
      err: new Error('cannot reach postgresql://app:hunter2@db:5432/x'),
    });
    const line = lines.find((l) => l.message === 'Job failed permanently');
    expect(line).toMatchObject({
      level: 'ERROR',
      context: 'RetentionProcessor',
      event: 'job_failed',
      queue: 'retention',
      jobId: 'j9',
      correlationId: 'req-77',
    });
    expect(JSON.stringify(line)).not.toContain('hunter2');
    expect((line?.err as { message?: string }).message).toContain('[Redacted]');
  });

  it('never writes secrets from headers, query strings or message text', async () => {
    await request(app.getHttpServer())
      .get('/probe?token=MAGICSECRET')
      .set('Authorization', 'Bearer SUPERSECRET')
      .set('Cookie', 'ehp_access=COOKIESECRET');
    const all = JSON.stringify(lines);
    for (const secret of [
      'MAGICSECRET',
      'SUPERSECRET',
      'COOKIESECRET',
      'hunter2',
      'sk_live_ABC123',
      'SECRETTOKEN',
    ]) {
      expect(all).not.toContain(secret);
    }
    expect(all).toContain('PROTECT');
  });
});
