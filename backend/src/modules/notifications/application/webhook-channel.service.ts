import {
  BadRequestException,
  Injectable,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import * as https from 'node:https';
import { SsrfGuardService } from '../../../infrastructure/security/ssrf-guard.service';

export type WebhookChannel = 'SLACK' | 'TEAMS';

@Injectable()
export class WebhookChannelService {
  constructor(
    private readonly configService: ConfigService,
    @Optional()
    private readonly ssrfGuard?: SsrfGuardService,
  ) {}

  encryptWebhookUrl(url: string): string {
    const key = this.getEncryptionKey();
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([
      cipher.update(url, 'utf8'),
      cipher.final(),
    ]);
    const authTag = cipher.getAuthTag();
    return `${iv.toString('base64url')}.${authTag.toString('base64url')}.${ciphertext.toString('base64url')}`;
  }

  decryptWebhookUrl(encrypted: string): string {
    const key = this.getEncryptionKey();
    const [ivText, authTagText, ciphertextText] = encrypted.split('.');
    if (!ivText || !authTagText || !ciphertextText) {
      throw new ServiceUnavailableException(
        'Stored webhook configuration is invalid.',
      );
    }
    try {
      const decipher = createDecipheriv(
        'aes-256-gcm',
        key,
        Buffer.from(ivText, 'base64url'),
      );
      decipher.setAuthTag(Buffer.from(authTagText, 'base64url'));
      const plaintext = Buffer.concat([
        decipher.update(Buffer.from(ciphertextText, 'base64url')),
        decipher.final(),
      ]);
      return plaintext.toString('utf8');
    } catch {
      throw new ServiceUnavailableException(
        'Stored webhook configuration could not be decrypted.',
      );
    }
  }

  async send(channel: WebhookChannel, encryptedUrl: string, text: string) {
    const url = this.decryptWebhookUrl(encryptedUrl);
    const parsed = new URL(url);
    const pinnedAddress = await this.resolveValidatedAddress(parsed);
    const body =
      channel === 'SLACK'
        ? JSON.stringify({ text })
        : JSON.stringify({
            '@type': 'MessageCard',
            '@context': 'https://schema.org/extensions',
            summary: 'DomainPulse security alert',
            title: 'DomainPulse security alert',
            text,
          });

    await new Promise<void>((resolve, reject) => {
      const request = https.request(
        {
          protocol: parsed.protocol,
          hostname: pinnedAddress,
          servername: parsed.hostname,
          port: parsed.port || undefined,
          path: `${parsed.pathname}${parsed.search}`,
          method: 'POST',
          headers: {
            host: parsed.host,
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(body),
          },
          timeout: 10_000,
        },
        (response) => {
          response.resume();
          if (
            response.statusCode &&
            response.statusCode >= 300 &&
            response.statusCode < 400
          ) {
            reject(
              new Error(
                `Webhook redirects are not permitted (HTTP ${response.statusCode})`,
              ),
            );
            return;
          }
          if (
            response.statusCode &&
            response.statusCode >= 200 &&
            response.statusCode < 300
          ) {
            resolve();
          } else {
            reject(
              new Error(
                `Webhook returned HTTP ${response.statusCode ?? 'unknown'}`,
              ),
            );
          }
        },
      );
      request.on('timeout', () =>
        request.destroy(new Error('Webhook timeout')),
      );
      request.on('error', reject);
      request.write(body);
      request.end();
    });
  }

  async validateWebhookUrl(rawUrl: string): Promise<void> {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new BadRequestException('Webhook URL is invalid.');
    }
    if (parsed.protocol !== 'https:') {
      throw new BadRequestException('Webhook URL must use HTTPS.');
    }
    if (parsed.username || parsed.password) {
      throw new BadRequestException(
        'Webhook URL must not contain credentials.',
      );
    }

    const hostname = parsed.hostname.toLowerCase();
    if (
      hostname === 'localhost' ||
      hostname.endsWith('.localhost') ||
      hostname.endsWith('.local') ||
      hostname.endsWith('.internal')
    ) {
      throw new BadRequestException('Webhook destination is not permitted.');
    }

    await this.resolveValidatedAddress(parsed);
  }

  private async resolveValidatedAddress(
    parsed: URL,
  ): Promise<string> {
    if (this.ssrfGuard) {
      const resolved =
        await this.ssrfGuard.resolveAndValidatePublicHost(parsed.hostname);
      return resolved.addresses[0].address;
    }

    let resolved: Array<{ address: string; family: number }>;
    try {
      resolved = await lookup(parsed.hostname, { all: true, verbatim: true });
    } catch {
      throw new BadRequestException('Webhook destination DNS lookup failed.');
    }
    if (resolved.length === 0) {
      throw new BadRequestException('Webhook destination did not resolve.');
    }
    if (
      resolved.some((address) =>
        this.isPrivateOrReservedAddress(address.address),
      )
    ) {
      throw new BadRequestException('Webhook destination is not permitted.');
    }
    return resolved[0].address;
  }

  private getEncryptionKey(): Buffer {
    const secret = this.configService.get<string>(
      'NOTIFICATION_WEBHOOK_ENCRYPTION_KEY',
      '',
    );
    if (!secret) {
      throw new ServiceUnavailableException(
        'Webhook encryption is not configured.',
      );
    }
    const raw = Buffer.from(secret, 'base64');
    if (raw.length !== 32) {
      throw new ServiceUnavailableException(
        'Webhook encryption key must be 32 bytes encoded as base64.',
      );
    }
    return raw;
  }

  private isPrivateOrReservedAddress(address: string): boolean {
    const normalized = address.toLowerCase();
    return (
      normalized === '::1' ||
      normalized.startsWith('fe80:') ||
      normalized.startsWith('fc') ||
      normalized.startsWith('fd') ||
      /^(10|127)\./.test(normalized) ||
      /^169\.254\./.test(normalized) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(normalized) ||
      /^192\.168\./.test(normalized) ||
      /^0\./.test(normalized)
    );
  }
}
