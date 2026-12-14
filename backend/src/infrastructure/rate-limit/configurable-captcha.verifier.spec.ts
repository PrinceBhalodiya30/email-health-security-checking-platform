/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-base-to-string -- test doubles for fetch/Express */
import { ConfigService } from '@nestjs/config';
import { ConfigurableCaptchaVerifier } from './configurable-captcha.verifier';

describe('ConfigurableCaptchaVerifier', () => {
  it('passes while CAPTCHA is disabled', async () => {
    const config = new ConfigService({ CAPTCHA_ENABLED: false });
    const verifier = new ConfigurableCaptchaVerifier(config);
    await expect(verifier.verify(undefined, '127.0.0.1')).resolves.toEqual({
      passed: true,
    });
  });

  it('requires a token when CAPTCHA is enabled', async () => {
    const config = new ConfigService({
      CAPTCHA_ENABLED: true,
      CAPTCHA_PROVIDER: 'turnstile',
      CAPTCHA_SECRET_KEY: 'test-secret',
    });
    const verifier = new ConfigurableCaptchaVerifier(config);
    await expect(verifier.verify(undefined, '127.0.0.1')).resolves.toEqual({
      passed: false,
      reason: 'CAPTCHA challenge token is required',
    });
  });
});

describe('ConfigurableCaptchaVerifier (Turnstile siteverify)', () => {
  const enabled = new ConfigService({
    CAPTCHA_ENABLED: true,
    CAPTCHA_PROVIDER: 'turnstile',
    CAPTCHA_SECRET_KEY: 'test-secret',
  });
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  function mockFetch(body: unknown, ok = true) {
    const fn = jest.fn().mockResolvedValue({
      ok,
      status: ok ? 200 : 500,
      json: async () => body,
    });
    global.fetch = fn;
    return fn;
  }

  it('accepts a token Cloudflare marks successful and posts secret server-side only', async () => {
    const fn = mockFetch({ success: true });
    const verifier = new ConfigurableCaptchaVerifier(enabled);
    await expect(verifier.verify('good-token', '1.2.3.4')).resolves.toEqual({
      passed: true,
    });
    const [url, init] = fn.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      'https://challenges.cloudflare.com/turnstile/v0/siteverify',
    );
    expect(String(init.body)).toContain('secret=test-secret');
    expect(String(init.body)).toContain('response=good-token');
  });

  it('rejects an invalid token', async () => {
    mockFetch({ success: false, 'error-codes': ['invalid-input-response'] });
    const verifier = new ConfigurableCaptchaVerifier(enabled);
    await expect(verifier.verify('bad', '1.2.3.4')).resolves.toEqual({
      passed: false,
      reason: 'CAPTCHA verification failed',
    });
  });

  it('rejects expired or reused tokens with a clear reason', async () => {
    mockFetch({ success: false, 'error-codes': ['timeout-or-duplicate'] });
    const verifier = new ConfigurableCaptchaVerifier(enabled);
    const result = await verifier.verify('old', '1.2.3.4');
    expect(result.passed).toBe(false);
    expect(result.reason).toMatch(/expired or was already used/);
  });

  it('rejects a blank token without calling the provider', async () => {
    const fn = mockFetch({ success: true });
    const verifier = new ConfigurableCaptchaVerifier(enabled);
    await expect(verifier.verify('   ', '1.2.3.4')).resolves.toMatchObject({
      passed: false,
    });
    expect(fn).not.toHaveBeenCalled();
  });

  it('rejects oversized tokens without calling the provider', async () => {
    const fn = mockFetch({ success: true });
    const verifier = new ConfigurableCaptchaVerifier(enabled);
    await expect(
      verifier.verify('x'.repeat(3000), '1.2.3.4'),
    ).resolves.toMatchObject({ passed: false });
    expect(fn).not.toHaveBeenCalled();
  });

  it('fails closed when the provider is down or errors', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('network'));
    const verifier = new ConfigurableCaptchaVerifier(enabled);
    await expect(verifier.verify('t', '1.2.3.4')).resolves.toMatchObject({
      passed: false,
    });
    mockFetch({}, false);
    await expect(verifier.verify('t', '1.2.3.4')).resolves.toMatchObject({
      passed: false,
    });
  });

  it('fails closed when the secret is not configured', async () => {
    const verifier = new ConfigurableCaptchaVerifier(
      new ConfigService({
        CAPTCHA_ENABLED: true,
        CAPTCHA_PROVIDER: 'turnstile',
      }),
    );
    await expect(verifier.verify('t', '1.2.3.4')).resolves.toMatchObject({
      passed: false,
    });
  });
});
