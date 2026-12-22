import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import express from 'express';
import type { Server } from 'node:http';
import request from 'supertest';
import { RateLimitService } from '../../../infrastructure/rate-limit/rate-limit.service';
import { DmarcService } from '../application/dmarc.service';
import { DmarcInboundController } from './dmarc.controller';

const basic = (secret: string) =>
  `Basic ${Buffer.from(`postmark:${secret}`).toString('base64')}`;

describe('DmarcInboundController (BE-03)', () => {
  let app: INestApplication;
  const server = () => app.getHttpServer() as Server;
  const service = {
    uploadPostmarkInbound: jest.fn().mockResolvedValue({ importId: 'i1' }),
    uploadInboundEmail: jest.fn().mockResolvedValue({ importId: 'i2' }),
    uploadInboundReport: jest.fn().mockResolvedValue({ importId: 'i3' }),
  };
  const rateLimit = { consume: jest.fn() };
  const allow = () =>
    rateLimit.consume.mockResolvedValue({
      allowed: true,
      current: 1,
      limit: 120,
      retryAfterSeconds: 0,
    });
  const D = '11111111-1111-4111-8111-111111111111';

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [DmarcInboundController],
      providers: [
        { provide: DmarcService, useValue: service },
        { provide: RateLimitService, useValue: rateLimit },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ bodyParser: false });
    app.use('/dmarc-inbound/postmark', express.json({ limit: '15mb' }));
    app.use(express.json());
    // Same options as backend/src/api/main.ts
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
    allow();
    service.uploadPostmarkInbound.mockResolvedValue({ importId: 'i1' });
  });

  const post = (body: unknown, auth = basic('s3cret')) =>
    request(server())
      .post('/dmarc-inbound/postmark')
      .set('Authorization', auth)
      .send(body as object);

  it('accepts a realistic Postmark payload with many extra fields and strips them', async () => {
    const res = await post({
      From: 'noreply@dmarc.google.com',
      Subject: 'Report domain: shop.example',
      MessageID: 'abc',
      Headers: [{ Name: 'X', Value: 'y' }],
      OriginalRecipient: 'abc@dmarc-in.example',
      ToFull: [{ Email: 'abc@dmarc-in.example', Name: '' }],
      Attachments: [
        {
          Name: 'r.xml.gz',
          Content: 'QUJD',
          ContentType: 'application/gzip',
          ContentLength: 3,
        },
      ],
    });
    expect(res.status).toBe(200);
    const payload = (
      service.uploadPostmarkInbound.mock.calls[0] as [
        string,
        { Attachments: Array<Record<string, unknown>> },
      ]
    )[1];
    expect(payload).not.toHaveProperty('From');
    expect(payload.Attachments[0]).toEqual({
      Name: 'r.xml.gz',
      Content: 'QUJD',
      ContentType: 'application/gzip',
    });
  });

  it.each([
    ['Attachments is a string', { Attachments: 'oops' }],
    ['Attachments is an object', { Attachments: { Name: 'a' } }],
    ['Attachments holds non-objects', { Attachments: [1, 'x'] }],
    [
      'attachment Name is a number',
      { Attachments: [{ Name: 5, Content: 'QQ==' }] },
    ],
    [
      'attachment Content is an object',
      { Attachments: [{ Name: 'a.xml', Content: {} }] },
    ],
    [
      'too many attachments',
      {
        Attachments: Array.from({ length: 21 }, () => ({
          Name: 'a.xml',
          Content: 'QQ==',
        })),
      },
    ],
    ['RawEmail is a number', { RawEmail: 12 }],
    ['OriginalRecipient is an array', { OriginalRecipient: ['a'] }],
    ['ToFull is not an array', { ToFull: 'x' }],
  ])('returns 400 (never 500) when %s', async (_n, body) => {
    const res = await post(body);
    expect(res.status).toBe(400);
    expect(service.uploadPostmarkInbound).not.toHaveBeenCalled();
  });

  it.each([null, [], 'str', 5])(
    'returns 400 for a non-object JSON body (%p)',
    async (b) => {
      const res = await post(JSON.stringify(b));
      expect([400]).toContain(res.status);
    },
  );

  it('returns 401 without or with malformed credentials', async () => {
    const none = await request(server())
      .post('/dmarc-inbound/postmark')
      .send({});
    expect(none.status).toBe(401);
    const bad = await post({}, 'Basic !!!');
    expect(bad.status).toBe(401);
    expect(service.uploadPostmarkInbound).not.toHaveBeenCalled();
  });

  it('passes the Basic-auth password to the service as the secret', async () => {
    await post({ OriginalRecipient: 'a@b.c' }, basic('pa:ss'));
    expect((service.uploadPostmarkInbound.mock.calls[0] as [string])[0]).toBe(
      'pa:ss',
    );
  });

  describe('rate limiting on every shared-secret inbound endpoint', () => {
    const limited = () =>
      rateLimit.consume.mockResolvedValue({
        allowed: false,
        current: 121,
        limit: 120,
        retryAfterSeconds: 42,
      });

    it.each([
      [
        'postmark',
        (r: request.Test) => r.set('Authorization', basic('s3cret')).send({}),
      ],
      [
        'email',
        (r: request.Test) =>
          r
            .set('x-domainpulse-inbound-secret', 's')
            .set('x-domainpulse-envelope-to', 'a@b.c')
            .attach('file', Buffer.from('x'), 'm.eml'),
      ],
      [
        D,
        (r: request.Test) =>
          r
            .set('x-domainpulse-inbound-secret', 's')
            .attach('file', Buffer.from('x'), 'r.xml'),
      ],
    ])(
      'POST /dmarc-inbound/%s -> 429 + Retry-After, service untouched',
      async (path, decorate) => {
        limited();
        const res = await decorate(
          request(server()).post(`/dmarc-inbound/${path}`),
        );
        expect(res.status).toBe(429);
        expect(res.headers['retry-after']).toBe('42');
        expect(service.uploadPostmarkInbound).not.toHaveBeenCalled();
        expect(service.uploadInboundEmail).not.toHaveBeenCalled();
        expect(service.uploadInboundReport).not.toHaveBeenCalled();
      },
    );

    it('buckets by route template, not by :domainId value', async () => {
      await request(server())
        .post(`/dmarc-inbound/${D}`)
        .set('x-domainpulse-inbound-secret', 's')
        .attach('file', Buffer.from('x'), 'r.xml');
      const key = (rateLimit.consume.mock.calls[0] as [string])[0];
      expect(key).toContain(':id');
      expect(key).not.toContain(D);
    });
  });

  it('still validates the other inbound endpoints (missing secret -> 400)', async () => {
    const res = await request(server())
      .post('/dmarc-inbound/email')
      .attach('file', Buffer.from('x'), 'm.eml');
    expect(res.status).toBe(400);
  });
});
