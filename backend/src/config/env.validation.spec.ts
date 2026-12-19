import { ConfigService } from '@nestjs/config';
import {
  NodeEnvironment,
  resolveShareLinkSecret,
  validateEnv,
} from './env.validation';

describe('validateEnv', () => {
  const validEnv = {
    NODE_ENV: 'development',
    API_PORT: '3000',
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/email_health_platform',
    REDIS_HOST: 'localhost',
    REDIS_PORT: '6379',
    REDIS_PASSWORD: '',
    CORS_ORIGINS: 'http://localhost:3001',
  };

  it('validates and coerces a valid environment configuration', () => {
    const result = validateEnv(validEnv);

    expect(result.NODE_ENV).toBe(NodeEnvironment.Development);
    expect(result.API_PORT).toBe(3000);
    expect(result.REDIS_PORT).toBe(6379);
    expect(result.DATABASE_URL).toBe(validEnv.DATABASE_URL);
  });

  it('throws a clear error when DATABASE_URL is missing', () => {
    const invalidEnv = { ...validEnv, DATABASE_URL: '' };

    expect(() => validateEnv(invalidEnv)).toThrow(
      /Environment configuration validation failed:.*DATABASE_URL/,
    );
  });

  it('throws a clear error when API_PORT is out of range', () => {
    const invalidEnv = { ...validEnv, API_PORT: '99999' };

    expect(() => validateEnv(invalidEnv)).toThrow(
      /Environment configuration validation failed:.*API_PORT/,
    );
  });

  it('throws a clear error when NODE_ENV is invalid', () => {
    const invalidEnv = { ...validEnv, NODE_ENV: 'staging' };

    expect(() => validateEnv(invalidEnv)).toThrow(
      /Environment configuration validation failed:.*NODE_ENV/,
    );
  });

  it('fails when CAPTCHA is enabled without an implemented provider', () => {
    expect(() => validateEnv({ ...validEnv, CAPTCHA_ENABLED: 'true' })).toThrow(
      'CAPTCHA_PROVIDER must be turnstile or hcaptcha',
    );
  });

  it('accepts CAPTCHA_ENABLED=false', () => {
    const result = validateEnv({ ...validEnv, CAPTCHA_ENABLED: 'false' });

    expect(result.CAPTCHA_ENABLED).toBe(false);
  });

  it('rejects production when CAPTCHA is disabled', () => {
    expect(() =>
      validateEnv({
        ...validEnv,
        NODE_ENV: 'production',
        IP_HASH_SECRET: 'a'.repeat(32),
        CAPTCHA_ENABLED: 'false',
        TRUST_PROXY: 'true',
        SMTP_HOST: 'smtp.example.com',
        APP_PUBLIC_URL: 'https://app.example.com',
        ARTIFACT_STORAGE_DIR: '/data/artifacts',
        API_PUBLIC_URL: 'https://api.example.com',
        CORS_ORIGINS: 'https://app.example.com',
      }),
    ).toThrow(/CAPTCHA_ENABLED must be true in production/);
  });

  it('accepts Stripe TEST credentials, treats empty values as unset, and rejects live keys in test mode', () => {
    expect(() =>
      validateEnv({ ...validEnv, STRIPE_TEST_SECRET_KEY: 'sk_test_abc123' }),
    ).not.toThrow();
    expect(() =>
      validateEnv({
        ...validEnv,
        STRIPE_TEST_SECRET_KEY: '',
        STRIPE_TEST_WEBHOOK_SECRET: '',
      }),
    ).not.toThrow();
    expect(() =>
      validateEnv({ ...validEnv, STRIPE_TEST_SECRET_KEY: 'sk_live_abc123' }),
    ).toThrow(/TEST key/);
    expect(() =>
      validateEnv({ ...validEnv, STRIPE_TEST_WEBHOOK_SECRET: 'nope' }),
    ).toThrow(/whsec_/);
    expect(() =>
      validateEnv({ ...validEnv, STRIPE_TEST_PROTECT_PRICE_ID: 'prod_1' }),
    ).toThrow(/price_/);
  });
});

describe('resolveShareLinkSecret', () => {
  const cfg = (values: Record<string, string>) => new ConfigService(values);

  it('falls back to IP_HASH_SECRET when no dedicated secret is set', () => {
    expect(
      resolveShareLinkSecret(cfg({ IP_HASH_SECRET: 'i'.repeat(40) })),
    ).toBe('i'.repeat(40));
  });

  it('uses SHARE_LINK_SECRET when set, independent of IP_HASH_SECRET', () => {
    const a = resolveShareLinkSecret(
      cfg({
        IP_HASH_SECRET: 'i'.repeat(40),
        SHARE_LINK_SECRET: 's'.repeat(40),
      }),
    );
    const b = resolveShareLinkSecret(
      cfg({
        IP_HASH_SECRET: 'j'.repeat(40),
        SHARE_LINK_SECRET: 's'.repeat(40),
      }),
    );
    expect(a).toBe('s'.repeat(40));
    expect(b).toBe(a);
  });

  it('rejects a short dedicated secret', () => {
    expect(() =>
      resolveShareLinkSecret(cfg({ SHARE_LINK_SECRET: 'short' })),
    ).toThrow(/at least 32/);
  });
});
