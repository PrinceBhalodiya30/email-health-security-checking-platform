import {
  Controller,
  Get,
  HttpException,
  Logger as NestLogger,
  Module,
  Post,
  Body,
} from '@nestjs/common';
import { APP_FILTER, NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Job, UnrecoverableError } from 'bullmq';
import * as express from 'express';
import { Writable } from 'node:stream';
import { Logger, LoggerModule } from 'nestjs-pino';
import request from 'supertest';
import { AllExceptionsFilter } from '../filters/all-exceptions.filter';
import { requestContextMiddleware } from '../context/request-context.middleware';
import { InstrumentedWorkerHost } from '../../infrastructure/queue/instrumented-worker-host';
import { buildLoggerOptions } from './logging.config';

/**
 * GOLDEN REDACTION TEST.
 *
 * Every sentinel below is a secret of a shape the platform claims to protect.
 * They are pushed through each place that can reach the logs: HTTP headers,
 * query strings, bodies, structured log objects, plain log messages, thrown
 * errors (with cause and enumerable props, as HTTP SDKs produce), the global
 * exception filter, and BullMQ worker events. The captured stdout AND the HTTP
 * responses must contain none of them.
 *
 * If you add a new kind of secret to the product, add a sentinel here.
 */
const S = {
  bearer: 'SENT_BEARER_TOKEN_1',
  cookie: 'SENT_COOKIE_VALUE_2',
  csrf: 'SENT_CSRF_VALUE_3',
  stripeSig: 'SENT_STRIPE_SIG_4',
  query: 'SENT_QUERY_TOKEN_5',
  password: 'SENT_PASSWORD_6',
  accessToken: 'SENT_ACCESS_TOKEN_7',
  refreshToken: 'SENT_REFRESH_TOKEN_8',
  apiKey: 'SENT_API_KEY_9',
  clientSecret: 'SENT_CLIENT_SECRET_10',
  magicLink: 'SENT_MAGIC_LINK_11',
  pgPass: 'SENT_PG_PASS_12',
  redisPass: 'SENT_REDIS_PASS_13',
  stripeKey: 'SENT14STRIPEKEY',
  webhook: 'SENT15WEBHOOKSECRET',
  deepNested: 'SENT_DEEP_NESTED_16',
  causeSecret: 'SENT_CAUSE_17',
  sdkHeader: 'SENT_SDK_HEADER_18',
  sdkBody: 'SENT_SDK_BODY_19',
  payloadToken: 'SENT_PAYLOAD_TOKEN_20',
  payloadEmail: 'sent-recipient-21@example.com',
  jwt: 'eyJSENTHEADER22.eyJSENTPAYLOAD22.SENTSIGNATURE22',
  setCookie: 'SENT_SET_COOKIE_23',
  snakeClient: 'SENT_SNAKE_CLIENT_24',
  snakeAccess: 'SENT_SNAKE_ACCESS_25',
  snakeApi: 'SENT_SNAKE_API_26',
  inviteToken: 'SENT_INVITE_TOKEN_27',
} as const;

/** An error shaped like those thrown by HTTP/SDK clients (Axios, Stripe, ...). */
function sdkError(): Error {
  const e = new Error(
    `upstream failed postgresql://app:${S.pgPass}@db:5432/x Bearer ${S.bearer} key sk_live_${S.stripeKey}`,
    { cause: new Error(`inner redis://:${S.redisPass}@cache:6379 ${S.jwt}`) },
  );
  Object.assign(e, {
    config: {
      headers: { Authorization: `Bearer ${S.sdkHeader}` },
      data: JSON.stringify({ client_secret: S.sdkBody }),
      url: `https://api.example.com/v1?token=${S.query}`,
    },
    response: { data: { access_token: S.snakeAccess } },
  });
  return e;
}

@Controller('leak')
class LeakController {
  private readonly log = new NestLogger('LeakController');

  @Get('plain')
  plain() {
    this.log.log(`signed in via https://x.test/auth?token=${S.query}&next=/`);
    this.log.warn(`cookie header was ehp_access=${S.cookie}; Path=/`);
    this.log.log(`whsec_${S.webhook} and ${S.jwt}`);
    return { ok: true };
  }

  @Get('structured')
  structured() {
    this.log.log({
      message: 'structured',
      password: S.password,
      accessToken: S.accessToken,
      refreshToken: S.refreshToken,
      apiKey: S.apiKey,
      clientSecret: S.clientSecret,
      magicLink: S.magicLink,
      client_secret: S.snakeClient,
      access_token: S.snakeAccess,
      api_key: S.snakeApi,
      invite_url: `https://x.test/invite?token=${S.inviteToken}`,
      level1: { level2: { level3: { level4: { password: S.deepNested } } } },
      list: [{ refresh_token: S.refreshToken }],
    });
    return { ok: true };
  }

  @Post('body')
  body(@Body() body: Record<string, unknown>) {
    this.log.log({ message: 'got body', keys: Object.keys(body) });
    return { ok: true };
  }

  @Get('throw-error')
  throwError(): never {
    throw sdkError();
  }

  @Get('throw-http-500')
  throwHttp500(): never {
    throw new HttpException(
      `internal postgresql://u:${S.pgPass}@h/x Bearer ${S.bearer}`,
      500,
    );
  }

  @Get('logged-error')
  loggedError() {
    this.log.error(sdkError());
    this.log.error(
      'handler failed',
      `Error: x\n    at https://h/p?token=${S.query}\n    at postgresql://u:${S.pgPass}@h/x`,
    );
    return { ok: true };
  }
}

class Probe extends InstrumentedWorkerHost {
  protected runJob(): Promise<unknown> {
    return Promise.resolve(undefined);
  }
}

function sensitiveJob(attemptsMade: number): Job {
  return {
    id: 'job-1',
    name: 'send-alert',
    queueName: 'notifications',
    attemptsMade,
    opts: { attempts: 3 },
    data: {
      correlationId: 'req-golden',
      idempotencyKey: 'k',
      email: S.payloadEmail,
      token: S.payloadToken,
      inviteUrl: `https://x.test/invite?token=${S.inviteToken}`,
      textBody: `Use ${S.magicLink}`,
    },
  } as unknown as Job;
}

describe('golden redaction: no sentinel secret reaches output', () => {
  let app: NestExpressApplication;
  const raw: string[] = [];
  const bodies: string[] = [];

  beforeAll(async () => {
    const stream = new Writable({
      write(chunk: Buffer, _enc, cb) {
        raw.push(...chunk.toString().split('\n').filter(Boolean));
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
      controllers: [LeakController],
      providers: [{ provide: APP_FILTER, useClass: AllExceptionsFilter }],
    })
    class GoldenModule {}

    app = await NestFactory.create<NestExpressApplication>(GoldenModule, {
      bufferLogs: true,
    });
    app.useLogger(app.get(Logger));
    app.use(requestContextMiddleware);
    app.use(express.json());
    await app.init();
    app.flushLogs();
  });

  afterAll(() => app.close());

  const hit = (path: string, method: 'get' | 'post' = 'get') =>
    request(app.getHttpServer())
      [method](`${path}?token=${S.query}`)
      .set('Authorization', `Bearer ${S.bearer}`)
      .set('Cookie', `ehp_access=${S.cookie}; ehp_refresh=${S.refreshToken}`)
      .set('x-csrf-token', S.csrf)
      .set('stripe-signature', `t=1,v1=${S.stripeSig}`)
      .send(
        method === 'post'
          ? {
              password: S.password,
              token: S.payloadToken,
              nested: { apiKey: S.apiKey },
            }
          : undefined,
      )
      .then((res) => {
        bodies.push(JSON.stringify(res.body), JSON.stringify(res.headers));
        return res;
      });

  it('drives every channel', async () => {
    await hit('/leak/plain');
    await hit('/leak/structured');
    await hit('/leak/body', 'post');
    await hit('/leak/throw-error');
    await hit('/leak/throw-http-500');
    await hit('/leak/logged-error');

    const host = new Probe();
    host.logJobCompleted(sensitiveJob(0));
    host.logJobFailed(sensitiveJob(1), sdkError());
    host.logJobFailed(sensitiveJob(3), sdkError());
    host.logJobFailed(
      sensitiveJob(1),
      new UnrecoverableError(`bad redis://:${S.redisPass}@c/0`),
    );
    host.logJobFailed(undefined, sdkError());

    // The test is only meaningful if the channels actually logged something.
    expect(raw.length).toBeGreaterThan(10);
    expect(raw.some((l) => l.includes('Job failed permanently'))).toBe(true);
    expect(
      raw.some((l) => l.includes('"structured"') || l.includes('structured')),
    ).toBe(true);
  });

  it.each(Object.entries(S))('does not leak %s', (_name, secret) => {
    const leaking = [...raw, ...bodies]
      .filter((line) => line.includes(secret))
      .map((line) => {
        const i = line.indexOf(secret);
        return line.slice(Math.max(0, i - 200), i + 120);
      });
    expect(leaking).toEqual([]);
  });
});
