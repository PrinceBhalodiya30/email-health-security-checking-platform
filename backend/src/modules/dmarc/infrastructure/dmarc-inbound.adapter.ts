import { createHmac, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface InboundDmarcAttachment {
  filename: string;
  contentType: string;
  contentBase64: string;
}

export interface NormalizedInboundDmarcMessage {
  recipient: string;
  sender?: string;
  attachments: InboundDmarcAttachment[];
}

export interface DmarcInboundProviderAdapter {
  readonly providerName: string;
  isConfigured(): boolean;
  verifyWebhookSignature(
    signatureHeader: string | undefined,
    rawBody: string,
  ): boolean;
  extractTokenFromRecipient(recipientAddress: string): string | null;
}

@Injectable()
export class DmarcInboundAdapter implements DmarcInboundProviderAdapter {
  constructor(private readonly configService: ConfigService) {}

  get providerName(): string {
    return (
      this.configService.get<string>('DMARC_INBOUND_PROVIDER', 'none').trim() ||
      'none'
    );
  }

  get reportingDomain(): string {
    return this.configService
      .get<string>('DMARC_REPORTING_DOMAIN', '')
      .trim()
      .toLowerCase();
  }

  isConfigured(): boolean {
    const secret = this.configService
      .get<string>('DMARC_INBOUND_WEBHOOK_SECRET', '')
      .trim();
    return (
      this.providerName !== 'none' &&
      this.reportingDomain.length > 0 &&
      secret.length > 0
    );
  }

  verifyWebhookSignature(
    signatureHeader: string | undefined,
    rawBody: string,
  ): boolean {
    if (!this.isConfigured() || !signatureHeader) {
      return false;
    }
    const secret = this.configService
      .get<string>('DMARC_INBOUND_WEBHOOK_SECRET', '')
      .trim();
    const expected = createHmac('sha256', secret)
      .update(rawBody, 'utf8')
      .digest('hex');
    const provided = signatureHeader.replace(/^sha256=/i, '').trim();
    const expectedBuf = Buffer.from(expected, 'utf8');
    const providedBuf = Buffer.from(provided, 'utf8');
    if (expectedBuf.length !== providedBuf.length) {
      return false;
    }
    return timingSafeEqual(expectedBuf, providedBuf);
  }

  extractTokenFromRecipient(recipientAddress: string): string | null {
    const domain = this.reportingDomain;
    if (!domain) {
      return null;
    }
    const normalized = recipientAddress.trim().toLowerCase();
    const atIndex = normalized.lastIndexOf('@');
    if (atIndex <= 0) {
      return null;
    }
    const localPart = normalized.slice(0, atIndex);
    const hostPart = normalized.slice(atIndex + 1);
    if (hostPart !== domain) {
      return null;
    }
    if (!localPart.startsWith('dmarc+')) {
      return null;
    }
    const token = localPart.slice('dmarc+'.length).trim();
    return /^[a-f0-9]{16,64}$/i.test(token) ? token : null;
  }
}
