import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  CaptchaVerificationResult,
  CaptchaVerifier,
} from './captcha-verifier.interface';

@Injectable()
export class ConfigurableCaptchaVerifier implements CaptchaVerifier {
  constructor(private readonly configService: ConfigService) {}

  async verify(
    token: string | undefined,
    clientIp: string,
  ): Promise<CaptchaVerificationResult> {
    const enabled = this.configService.get<boolean>('CAPTCHA_ENABLED', false);
    if (!enabled) {
      return { passed: true };
    }

    if (!token || token.trim().length === 0) {
      return {
        passed: false,
        reason: 'CAPTCHA challenge token is required',
      };
    }

    const provider =
      this.configService.get<string>('CAPTCHA_PROVIDER', '').trim().toLowerCase();
    const secret =
      this.configService.get<string>('CAPTCHA_SECRET_KEY', '').trim();
    const endpoint =
      provider === 'turnstile'
        ? 'https://challenges.cloudflare.com/turnstile/v0/siteverify'
        : 'https://api.hcaptcha.com/siteverify';

    if (!secret) {
      return { passed: false, reason: 'CAPTCHA verification provider is not configured' };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5_000);
    try {
      const body = new URLSearchParams({
        secret,
        response: token,
        remoteip: clientIp,
      });
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body,
        signal: controller.signal,
      });
      if (!response.ok) {
        return { passed: false, reason: 'CAPTCHA verification request failed' };
      }
      const payload = (await response.json()) as { success?: boolean };
      return payload.success
        ? { passed: true }
        : { passed: false, reason: 'CAPTCHA verification failed' };
    } catch {
      return { passed: false, reason: 'CAPTCHA verification service unavailable' };
    } finally {
      clearTimeout(timer);
    }
  }
}
