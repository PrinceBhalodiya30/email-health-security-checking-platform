import { ConfigService } from '@nestjs/config';
import { PricingController } from './pricing.controller';

const config = {
  get: (_k: string, d: number) => d,
} as unknown as ConfigService;

describe('PricingController', () => {
  it('reports approved GBP prices and what is available', () => {
    const out = new PricingController(config, {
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

  it('is all unavailable when Stripe is not configured and never leaks keys', () => {
    const out = new PricingController(config, null).pricing();
    expect(out.protect.available).toBe(false);
    expect(out.doneForYou.available).toBe(false);
    expect(out.mode).toBeNull();
    expect(JSON.stringify(out)).not.toMatch(/sk_|price_|whsec_/);
  });
});
