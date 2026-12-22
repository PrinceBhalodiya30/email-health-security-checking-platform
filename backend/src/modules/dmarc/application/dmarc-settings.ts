import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DMARC_READINESS_MIN_MESSAGES_DEFAULT } from '../domain/dmarc.constants';

/** Typed reads of the DMARC_* environment settings, shared by the DMARC services. */
@Injectable()
export class DmarcSettings {
  constructor(@Optional() private readonly config?: ConfigService) {}

  /** Free manual uploads per domain per rolling 24h (DMARC_MANUAL_UPLOAD_DAILY_LIMIT, default 20). */
  manualUploadDailyLimit(): number {
    const value = Number(
      this.config?.get<number>('DMARC_MANUAL_UPLOAD_DAILY_LIMIT', 20),
    );
    return Number.isInteger(value) && value >= 1 ? value : 20;
  }

  /** Configurable via DMARC_READINESS_MIN_MESSAGES (default 100). */
  minReadinessMessages(): number {
    const value = Number(
      this.config?.get<number>(
        'DMARC_READINESS_MIN_MESSAGES',
        DMARC_READINESS_MIN_MESSAGES_DEFAULT,
      ),
    );
    return Number.isInteger(value) && value >= 1
      ? value
      : DMARC_READINESS_MIN_MESSAGES_DEFAULT;
  }

  inboundAddressPrefix(): string | null {
    const raw =
      this.config?.get<string>('DMARC_INBOUND_ADDRESS_PREFIX', '') ?? '';
    const trimmed = raw.trim().toLowerCase();
    return /^[a-z0-9._-]{1,64}$/.test(trimmed) ? trimmed : null;
  }

  inboundDomain(): string | null {
    const raw = this.config?.get<string>('DMARC_INBOUND_DOMAIN', '') ?? '';
    const trimmed = raw.trim().toLowerCase();
    return trimmed.length > 0 ? trimmed : null;
  }

  inboundWebhookSecret(): string {
    return this.config?.get<string>('DMARC_INBOUND_WEBHOOK_SECRET', '') ?? '';
  }

  /** Stored reports re-parsed per reprocess job (DMARC_REPROCESS_BATCH_SIZE, default 100, max 500). */
  reprocessBatchSize(): number {
    return Math.max(
      1,
      Math.min(
        Number(this.config?.get<number>('DMARC_REPROCESS_BATCH_SIZE', 100)) ||
          100,
        500,
      ),
    );
  }
}
