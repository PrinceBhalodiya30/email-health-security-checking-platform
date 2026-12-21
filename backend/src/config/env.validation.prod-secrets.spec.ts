import { Logger } from '@nestjs/common';
import {
  DEV_IP_HASH_SECRET_DEFAULT,
  NodeEnvironment,
  validateEnv,
} from './env.validation';

describe('Item 5: Production default secret validation', () => {
  const baseEnv = {
    API_PORT: '3000',
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/email_health_platform',
    REDIS_HOST: 'localhost',
    REDIS_PORT: '6379',
  };

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('fails in production when IP_HASH_SECRET is missing', () => {
    expect(() =>
      validateEnv({ ...baseEnv, NODE_ENV: NodeEnvironment.Production }),
    ).toThrow(/IP_HASH_SECRET must be set to a non-default random value/);
  });

  it('fails in production when IP_HASH_SECRET equals the development default', () => {
    let caught: Error | undefined;
    try {
      validateEnv({
        ...baseEnv,
        NODE_ENV: NodeEnvironment.Production,
        IP_HASH_SECRET: DEV_IP_HASH_SECRET_DEFAULT,
      });
    } catch (e) {
      caught = e as Error;
    }

    expect(caught).toBeDefined();
    expect(caught?.message).toContain('IP_HASH_SECRET');
    expect(caught?.message).not.toContain(DEV_IP_HASH_SECRET_DEFAULT);
  });

  it('fails in production when IP_HASH_SECRET is shorter than 32 characters', () => {
    expect(() =>
      validateEnv({
        ...baseEnv,
        NODE_ENV: NodeEnvironment.Production,
        IP_HASH_SECRET: 'too-short-secret-value',
      }),
    ).toThrow(/IP_HASH_SECRET.*at least 32 characters/);
  });

  it('passes in production when IP_HASH_SECRET is a non-default 32+ character value', () => {
    const result = validateEnv({
      ...baseEnv,
      NODE_ENV: NodeEnvironment.Production,
      IP_HASH_SECRET: 'a'.repeat(32),
      TRUST_PROXY: 'true',
      SMTP_HOST: 'smtp.example.com',
      APP_PUBLIC_URL: 'https://app.example.com',
      SMTP_FROM: 'Sendora <no-reply@mail.example.com>',
      SCAN_MX_PROBE_EHLO_HOSTNAME: 'scanner.example.com',
      API_PUBLIC_URL: 'https://api.example.com',
      AUTH_COOKIE_DOMAIN: '.example.com',
      CORS_ORIGINS: 'https://app.example.com',
      ARTIFACT_STORAGE_DIR: '/data/artifacts',
      CAPTCHA_ENABLED: 'true',
      CAPTCHA_PROVIDER: 'turnstile',
      CAPTCHA_SITE_KEY: 'site-key',
      CAPTCHA_SECRET_KEY: 'secret-key',
    });

    expect(result.NODE_ENV).toBe(NodeEnvironment.Production);
    expect(result.IP_HASH_SECRET).toBe('a'.repeat(32));
  });

  it('passes in development with default IP_HASH_SECRET and logs a warning naming the variable', () => {
    const warnSpy = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);

    const result = validateEnv({
      ...baseEnv,
      NODE_ENV: NodeEnvironment.Development,
    });

    expect(result.IP_HASH_SECRET).toBe(DEV_IP_HASH_SECRET_DEFAULT);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('IP_HASH_SECRET'),
    );
  });
});

describe('Production deployment settings', () => {
  const prodBase = {
    API_PORT: '3000',
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/email_health_platform',
    REDIS_HOST: 'localhost',
    REDIS_PORT: '6379',
    NODE_ENV: NodeEnvironment.Production,
    IP_HASH_SECRET: 'x'.repeat(40),
  };
  const validProd = {
    ...prodBase,
    CAPTCHA_ENABLED: 'true',
    CAPTCHA_PROVIDER: 'turnstile',
    CAPTCHA_SITE_KEY: 'site-key',
    CAPTCHA_SECRET_KEY: 'secret-key',
    TRUST_PROXY: 'true',
    SMTP_HOST: 'smtp.example.com',
    APP_PUBLIC_URL: 'https://app.example.com',
    SMTP_FROM: 'Sendora <no-reply@mail.example.com>',
    SCAN_MX_PROBE_EHLO_HOSTNAME: 'scanner.example.com',
    API_PUBLIC_URL: 'https://api.example.com',
    AUTH_COOKIE_DOMAIN: '.example.com',
    CORS_ORIGINS: 'https://app.example.com',
    ARTIFACT_STORAGE_DIR: '/data/artifacts',
  };

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('boots with a complete production configuration', () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    expect(() => validateEnv(validProd)).not.toThrow();
  });

  it('reports every missing production setting in one message without leaking values', () => {
    let message = '';
    try {
      validateEnv(prodBase);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toContain('TRUST_PROXY');
    expect(message).toContain('email provider');
    expect(message).toContain('APP_PUBLIC_URL');
    expect(message).toContain('CORS_ORIGINS');
    expect(message).toContain('ARTIFACT_STORAGE_DIR');
    expect(message).not.toContain('x'.repeat(40));
  });

  it('requires one absolute shared ARTIFACT_STORAGE_DIR so the API and worker see the same DMARC files', () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const without: Record<string, unknown> = { ...validProd };
    delete without.ARTIFACT_STORAGE_DIR;
    expect(() => validateEnv(without)).toThrow(/ARTIFACT_STORAGE_DIR/);
    expect(() =>
      validateEnv({ ...validProd, ARTIFACT_STORAGE_DIR: './storage' }),
    ).toThrow(/ARTIFACT_STORAGE_DIR/);
    expect(() =>
      validateEnv({
        ...validProd,
        ARTIFACT_STORAGE_DIR: 'D:\\data\\artifacts',
      }),
    ).not.toThrow();
  });

  it('accepts an explicit TRUST_PROXY=false but rejects it being unset', () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    expect(() =>
      validateEnv({ ...validProd, TRUST_PROXY: 'false' }),
    ).not.toThrow();
    const withoutProxy = { ...validProd, TRUST_PROXY: undefined };
    expect(() => validateEnv(withoutProxy)).toThrow(/TRUST_PROXY/);
  });

  it('requires a token for Postmark and a secret when DMARC inbound is enabled', () => {
    expect(() =>
      validateEnv({
        ...validProd,
        SMTP_HOST: undefined,
        EMAIL_PROVIDER: 'postmark',
      }),
    ).toThrow(/POSTMARK_SERVER_TOKEN/);
    expect(() =>
      validateEnv({ ...validProd, DMARC_INBOUND_DOMAIN: 'dmarc.example.com' }),
    ).toThrow(/DMARC_INBOUND_WEBHOOK_SECRET/);
  });

  it('rejects localhost/http public URLs', () => {
    expect(() =>
      validateEnv({ ...validProd, APP_PUBLIC_URL: 'http://localhost:3001' }),
    ).toThrow(/APP_PUBLIC_URL/);
  });

  it('requires AUTH_COOKIE_DOMAIN when the app and API are different origins', () => {
    expect(() =>
      validateEnv({ ...validProd, AUTH_COOKIE_DOMAIN: undefined }),
    ).toThrow(/AUTH_COOKIE_DOMAIN/);
    expect(() =>
      validateEnv({
        ...validProd,
        AUTH_COOKIE_DOMAIN: undefined,
        API_PUBLIC_URL: 'https://app.example.com',
      }),
    ).not.toThrow();
  });

  it('keeps development permissive', () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    expect(() =>
      validateEnv({ ...prodBase, NODE_ENV: NodeEnvironment.Development }),
    ).not.toThrow();
  });
});
