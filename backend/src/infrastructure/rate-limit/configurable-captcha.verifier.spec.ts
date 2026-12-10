import { ConfigService } from '@nestjs/config';
import { ConfigurableCaptchaVerifier } from './configurable-captcha.verifier';

describe('ConfigurableCaptchaVerifier', () => {
  it('passes while CAPTCHA is disabled', async () => {
    const config = new ConfigService({ CAPTCHA_ENABLED: false });
    const verifier = new ConfigurableCaptchaVerifier(config);
    await expect(verifier.verify(undefined, '127.0.0.1')).resolves.toEqual({ passed: true });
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
