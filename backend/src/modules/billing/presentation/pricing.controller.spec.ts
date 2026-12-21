import { ConfigService } from '@nestjs/config';
import type { PrismaService } from '../../../infrastructure/database/prisma.service';
import { PricingController } from './pricing.controller';

const config = {
  get: (_k: string, d: number) => d,
} as unknown as ConfigService;

const prismaWith = (
  rows: { code: string; max_domains: number | null }[],
): PrismaService =>
  ({
    plans: { findMany: () => Promise.resolve(rows) },
  }) as unknown as PrismaService;
const prisma = prismaWith([]);

describe('PricingController', () => {
  it('reports approved GBP prices and what is available', async () => {
    const out = await new PricingController(config, prisma, {
      mode: 'test',
      secretKey: 'sk_test_x',
      publishableKey: null,
      webhookSecret: null,
      protectPriceId: 'price_p',
      doneForYouPriceId: null,
    }).pricing();
    expect(out).toEqual({
      currency: 'GBP',
      free: { maxSavedDomains: 25 },
      protect: {
        unitAmountMinor: 900,
        interval: 'month',
        maxDomains: 25,
        available: true,
      },
      doneForYou: { amountMinor: 14900, available: false },
      mode: 'test',
    });
  });

  it('is all unavailable when Stripe is not configured and never leaks keys', async () => {
    const out = await new PricingController(config, prisma, null).pricing();
    expect(out.protect.available).toBe(false);
    expect(out.doneForYou.available).toBe(false);
    expect(out.mode).toBeNull();
    expect(JSON.stringify(out)).not.toMatch(/sk_|price_|whsec_/);
  });

  it('reads maxDomains from the plans table', async () => {
    const out = await new PricingController(
      config,
      prismaWith([
        { code: 'FREE', max_domains: 3 },
        { code: 'PROTECT', max_domains: 50 },
      ]),
      null,
    ).pricing();
    expect(out.free.maxSavedDomains).toBe(3);
    expect(out.protect.maxDomains).toBe(50);
  });
});
