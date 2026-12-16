import { resolveStripeConfig, resolveStripeMode } from './stripe-config';

const test = {
  STRIPE_TEST_SECRET_KEY: 'sk_test_abc',
  STRIPE_TEST_PUBLISHABLE_KEY: 'pk_test_abc',
  STRIPE_TEST_WEBHOOK_SECRET: 'whsec_abc',
  STRIPE_TEST_PROTECT_PRICE_ID: 'price_p',
  STRIPE_TEST_DONE_FOR_YOU_PRICE_ID: 'price_d',
};
const live = {
  STRIPE_LIVE_SECRET_KEY: 'sk_live_abc',
  STRIPE_LIVE_PUBLISHABLE_KEY: 'pk_live_abc',
  STRIPE_LIVE_WEBHOOK_SECRET: 'whsec_live',
  STRIPE_LIVE_PROTECT_PRICE_ID: 'price_lp',
  STRIPE_LIVE_DONE_FOR_YOU_PRICE_ID: 'price_ld',
};

describe('resolveStripeConfig', () => {
  it('defaults to test mode and returns null when nothing is configured', () => {
    expect(resolveStripeMode({})).toBe('test');
    expect(resolveStripeConfig({})).toBeNull();
  });

  it('resolves the TEST set by default and ignores the LIVE set', () => {
    const cfg = resolveStripeConfig({ ...test, ...live });
    expect(cfg).toMatchObject({
      mode: 'test',
      secretKey: 'sk_test_abc',
      webhookSecret: 'whsec_abc',
      protectPriceId: 'price_p',
      doneForYouPriceId: 'price_d',
    });
  });

  it('never falls back to LIVE credentials when TEST ones are missing', () => {
    expect(resolveStripeConfig({ ...live })).toBeNull();
  });

  it('never falls back to TEST credentials in live mode', () => {
    expect(
      resolveStripeConfig({
        ...test,
        STRIPE_MODE: 'live',
        STRIPE_LIVE_ENABLED: 'true',
      }),
    ).toBeNull();
  });

  it('refuses live mode unless STRIPE_LIVE_ENABLED=true', () => {
    expect(() => resolveStripeConfig({ ...live, STRIPE_MODE: 'live' })).toThrow(
      /STRIPE_LIVE_ENABLED/,
    );
    expect(
      resolveStripeConfig({
        ...live,
        STRIPE_MODE: 'live',
        STRIPE_LIVE_ENABLED: 'true',
      })?.mode,
    ).toBe('live');
  });

  it('rejects mismatched key modes', () => {
    expect(() =>
      resolveStripeConfig({ STRIPE_TEST_SECRET_KEY: 'sk_live_abc' }),
    ).toThrow(/TEST key/);
    expect(() =>
      resolveStripeConfig({
        ...test,
        STRIPE_TEST_PUBLISHABLE_KEY: 'pk_live_abc',
      }),
    ).toThrow(/publishable/);
    expect(() =>
      resolveStripeConfig({
        ...live,
        STRIPE_MODE: 'live',
        STRIPE_LIVE_ENABLED: 'true',
        STRIPE_LIVE_SECRET_KEY: 'sk_test_abc',
      }),
    ).toThrow(/LIVE key/);
  });

  it('rejects bad webhook secret, price ids, an unknown mode and legacy variables', () => {
    expect(() =>
      resolveStripeConfig({ ...test, STRIPE_TEST_WEBHOOK_SECRET: 'x' }),
    ).toThrow(/whsec_/);
    expect(() =>
      resolveStripeConfig({ ...test, STRIPE_TEST_PROTECT_PRICE_ID: 'prod_1' }),
    ).toThrow(/price_/);
    expect(() => resolveStripeConfig({ STRIPE_MODE: 'staging' })).toThrow(
      /STRIPE_MODE/,
    );
    expect(() =>
      resolveStripeConfig({ STRIPE_SECRET_KEY: 'sk_test_a' }),
    ).toThrow(/no longer used/);
  });

  it('rejects dependent values without a secret key', () => {
    expect(() =>
      resolveStripeConfig({ STRIPE_TEST_PROTECT_PRICE_ID: 'price_p' }),
    ).toThrow(/SECRET_KEY is required/);
  });
});
