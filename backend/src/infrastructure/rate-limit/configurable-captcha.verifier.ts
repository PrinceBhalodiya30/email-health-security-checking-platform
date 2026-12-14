import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  CaptchaVerificationResult,
  CaptchaVerifier,
} from './captcha-verifier.interface';

// Turnstile tokens are at most 2048 characters; reject anything larger before calling out.
const MAX_TOKEN_LENGTH = 2048;

function reasonFromErrorCodes(codes: string[]): string {
  if (codes.includes('timeout-or-duplicate')) {
    return 'CAPTCHA challenge expired or was already used. Please try again.';
  }
  if (codes.includes('missing-input-response')) {
    return 'CAPTCHA challenge token is required';
  }
  return 'CAPTCHA verification failed';
}

@Injectable()
export class ConfigurableCaptchaVerifier implements CaptchaVerifier {
  private readonly logger = new Logger(ConfigurableCaptchaVerifier.name);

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

    if (token.length > MAX_TOKEN_LENGTH) {
      return { passed: false, reason: 'CAPTCHA verification failed' };
    }

    const provider = this.configService
      .get<string>('CAPTCHA_PROVIDER', '')
      .trim()
      .toLowerCase();
    const secret = this.configService
      .get<string>('CAPTCHA_SECRET_KEY', '')
      .trim();
    const endpoint =
      provider === 'turnstile'
        ? 'https://challenges.cloudflare.com/turnstile/v0/siteverify'
        : 'https://api.hcaptcha.com/siteverify';

    if (!secret) {
      this.logger.error('CAPTCHA is enabled but CAPTCHA_SECRET_KEY is empty');
      return {
        passed: false,
        reason: 'CAPTCHA verification provider is not configured',
      };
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
        this.logger.warn(`CAPTCHA provider returned HTTP ${response.status}`);
        return { passed: false, reason: 'CAPTCHA verification request failed' };
      }
      const payload = (await response.json()) as {
        success?: boolean;
        'error-codes'?: string[];
      };
      if (payload.success === true) {
        return { passed: true };
      }
      const codes = Array.isArray(payload['error-codes'])
        ? payload['error-codes']
        : [];
      // Never log the token or secret; provider error codes are safe.
      this.logger.warn(`CAPTCHA rejected (codes=${codes.join(',') || 'none'})`);
      return { passed: false, reason: reasonFromErrorCodes(codes) };
    } catch {
      this.logger.warn('CAPTCHA verification service unavailable');
      return {
        passed: false,
        reason: 'CAPTCHA verification service unavailable',
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
