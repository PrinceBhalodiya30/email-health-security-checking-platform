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

/**
 * Delivery failure with a retry hint. Permanent failures (revoked/mistyped
 * webhook, 4xx, unconfirmed delivery) are not retried; transient ones
 * (timeouts, network errors, 408/429/5xx) are.
 */
export class WebhookDeliveryError extends Error {
  constructor(
    message: string,
    readonly permanent: boolean,
  ) {
    super(message);
    this.name = 'WebhookDeliveryError';
  }
}

export function isPermanentHttpFailure(status: number): boolean {
  return status >= 300 && status < 500 && status !== 408 && status !== 429;
}

/**
 * Only genuine incoming-webhook hosts are accepted, so a customer-supplied URL
 * can never be used to make the platform call an arbitrary server (SSRF).
 * Exact hosts or a dot-prefixed suffix (".webhook.office.com") are allowed.
 */
const ALLOWED_WEBHOOK_HOSTS: Record<
  WebhookChannel,
  { exact: string[]; suffixes: string[] }
> = {
  SLACK: { exact: ['hooks.slack.com'], suffixes: [] },
  TEAMS: {
    exact: ['outlook.office.com', 'outlook.office365.com'],
    // Office 365 connectors and Power Automate/Workflows webhooks.
    suffixes: [
      '.webhook.office.com',
      '.logic.azure.com',
      '.api.powerplatform.com',
    ],
  },
};

/**
 * A 2xx status alone is NOT proof of delivery: Microsoft's legacy Teams
 * endpoint answers HTTP 200 with an empty body (plus X-ProxyError* headers)
 * for webhooks that do not exist. Delivery is confirmed only by the provider's
 * documented success response: Slack replies "ok", legacy Teams connectors
 * reply "1", and Power Automate workflow URLs acknowledge with a 2xx.
 */
export function isConfirmedWebhookDelivery(
  channel: WebhookChannel,
  hostname: string,
  status: number,
  body: string,
): boolean {
  if (status < 200 || status >= 300) {
    return false;
  }
  const text = body.trim();
  if (channel === 'SLACK') {
    return status === 200 && text === 'ok';
  }
  const host = hostname.toLowerCase();
  const isWorkflow =
    host.endsWith('.logic.azure.com') ||
    host.endsWith('.api.powerplatform.com');
  return isWorkflow || (status === 200 && text === '1');
}

export function isAllowedWebhookHost(
  channel: WebhookChannel,
  hostname: string,
): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  const allowed = ALLOWED_WEBHOOK_HOSTS[channel];
  return (
    allowed.exact.includes(host) ||
    allowed.suffixes.some(
      (suffix) => host.endsWith(suffix) && host.length > suffix.length,
    )
  );
}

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
    // Re-checked at send time: stored URLs predate the allow-list.
    this.assertAllowedDestination(channel, parsed);
    const pinnedAddress = await this.resolveValidatedAddress(parsed);
    const body =
      channel === 'SLACK'
        ? JSON.stringify({ text })
        : JSON.stringify({
            '@type': 'MessageCard',
            '@context': 'https://schema.org/extensions',
            summary: 'Sendora security alert',
            title: 'Sendora security alert',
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
          const status = response.statusCode ?? 0;
          if (status >= 300 && status < 400) {
            response.resume();
            reject(
              new WebhookDeliveryError(
                `Webhook redirects are not permitted (HTTP ${status})`,
                true,
              ),
            );
            return;
          }
          const chunks: Buffer[] = [];
          let size = 0;
          response.on('data', (chunk: Buffer) => {
            // Only the small confirmation body matters; never buffer more.
            if (size < 2_048) {
              chunks.push(chunk);
              size += chunk.length;
            }
          });
          response.on('error', reject);
          response.on('end', () => {
            const body = Buffer.concat(chunks).toString('utf8');
            if (
              isConfirmedWebhookDelivery(channel, parsed.hostname, status, body)
            ) {
              resolve();
            } else if (status >= 200 && status < 300) {
              reject(
                new WebhookDeliveryError(
                  `${channel === 'SLACK' ? 'Slack' : 'Microsoft Teams'} did not confirm delivery (HTTP ${status} without the expected confirmation response)`,
                  true,
                ),
              );
            } else {
              reject(
                new WebhookDeliveryError(
                  `Webhook returned HTTP ${status || 'unknown'}`,
                  isPermanentHttpFailure(status),
                ),
              );
            }
          });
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

  async validateWebhookUrl(
    rawUrl: string,
    channel: WebhookChannel,
  ): Promise<void> {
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

    this.assertAllowedDestination(channel, parsed);
    await this.resolveValidatedAddress(parsed);
  }

  private assertAllowedDestination(channel: WebhookChannel, parsed: URL): void {
    if (parsed.protocol !== 'https:') {
      throw new BadRequestException('Webhook URL must use HTTPS.');
    }
    if (parsed.port && parsed.port !== '443') {
      throw new BadRequestException('Webhook destination is not permitted.');
    }
    if (!isAllowedWebhookHost(channel, parsed.hostname)) {
      throw new BadRequestException(
        channel === 'SLACK'
          ? 'Webhook destination is not permitted. Use a Slack incoming webhook URL (hooks.slack.com).'
          : 'Webhook destination is not permitted. Use a Microsoft Teams webhook URL (webhook.office.com or a Power Automate workflow URL).',
      );
    }
  }

  private async resolveValidatedAddress(parsed: URL): Promise<string> {
    if (this.ssrfGuard) {
      const resolved = await this.ssrfGuard.resolveAndValidatePublicHost(
        parsed.hostname,
      );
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
      normalized.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(normalized) ||
      normalized.startsWith('192.168.') ||
      normalized.startsWith('0.')
    );
  }
}
