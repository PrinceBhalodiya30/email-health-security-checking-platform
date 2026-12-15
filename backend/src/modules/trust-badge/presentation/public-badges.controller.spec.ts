/* eslint-disable @typescript-eslint/no-unsafe-argument */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { buildApiHelmetMiddleware } from '../../../api/main';
import { RateLimitService } from '../../../infrastructure/rate-limit/rate-limit.service';
import { TrustBadgeService } from '../application/trust-badge.service';
import { buildPublicBadgeView } from '../domain/trust-badge.logic';
import { PublicBadgesController } from './public-badges.controller';

const ID = 'AbCdEfGhIjKlMnOpQrStUvWx';

/** supertest does not populate res.body for image/svg+xml, so read the body as text. */
const asText = (
  res: NodeJS.ReadableStream,
  cb: (err: Error | null, body: string) => void,
) => {
  let data = '';
  res.on('data', (c: Buffer) => (data += c.toString()));
  res.on('end', () => cb(null, data));
};

describe('PublicBadgesController (HTTP)', () => {
  let app: INestApplication;
  const getPublicBadge = jest.fn();
  const consume = jest.fn();

  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      controllers: [PublicBadgesController],
      providers: [
        { provide: TrustBadgeService, useValue: { getPublicBadge } },
        { provide: RateLimitService, useValue: { consume } },
      ],
    }).compile();
    app = mod.createNestApplication();
    app.use(buildApiHelmetMiddleware('production'));
    app.setGlobalPrefix('api');
    await app.init();
  });
  afterAll(() => app.close());
  beforeEach(() => {
    getPublicBadge.mockReset();
    consume.mockReset().mockResolvedValue({ allowed: true });
  });

  const active = () =>
    buildPublicBadgeView('shop.example', {
      grade: 'A',
      score: 93,
      scannedAt: new Date(Date.now() - 86_400_000),
    });

  it('serves an embeddable SVG: cross-origin allowed, nosniff, cacheable', async () => {
    getPublicBadge.mockResolvedValue(active());
    const res = await request(app.getHttpServer())
      .get(`/api/public/badges/${ID}/badge.svg`)
      .buffer(true)
      .parse(asText as never)
      .expect(200);
    expect(res.headers['content-type']).toMatch(/image\/svg\+xml/);
    expect(res.headers['cross-origin-resource-policy']).toBe('cross-origin');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['cache-control']).toMatch(/max-age=300/);
    expect(res.headers.etag).toBeDefined();
    expect(res.body).toContain('shop.example');
    expect(res.body).toContain('93/100');
  });

  it('returns byte-identical neutral SVGs for every unavailable case', async () => {
    getPublicBadge.mockResolvedValue(null);
    const a = await request(app.getHttpServer())
      .get(`/api/public/badges/${ID}/badge.svg`)
      .buffer(true)
      .parse(asText as never)
      .expect(200);
    const b = await request(app.getHttpServer())
      .get('/api/public/badges/not-a-valid-id/badge.svg')
      .buffer(true)
      .parse(asText as never)
      .expect(200);
    expect(a.body).toBe(b.body);
    expect(a.body).toContain('Badge unavailable');
    expect(a.body).not.toContain('shop.example');
  });

  it('JSON exposes only the five public fields; unavailable is a plain 404', async () => {
    getPublicBadge.mockResolvedValue(active());
    const ok = await request(app.getHttpServer())
      .get(`/api/public/badges/${ID}/badge.json`)
      .expect(200);
    expect(Object.keys(ok.body).sort()).toEqual([
      'ageDays',
      'domain',
      'freshness',
      'grade',
      'scannedAt',
      'score',
    ]);
    getPublicBadge.mockResolvedValue(null);
    const nf = await request(app.getHttpServer())
      .get(`/api/public/badges/${ID}/badge.json`)
      .expect(404);
    const nf2 = await request(app.getHttpServer())
      .get('/api/public/badges/zzz/badge.json')
      .expect(404);
    expect(nf.body).toEqual(nf2.body);
  });

  it('rate limits', async () => {
    consume.mockResolvedValue({ allowed: false });
    await request(app.getHttpServer())
      .get(`/api/public/badges/${ID}/badge.svg`)
      .expect(429);
    expect(getPublicBadge).not.toHaveBeenCalled();
  });
});
