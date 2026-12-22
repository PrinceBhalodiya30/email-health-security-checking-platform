import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  STORAGE_PORT,
  StoragePort,
} from '../../../infrastructure/storage/storage.port';
import {
  isSupportedUpload,
  safeExtension,
  UploadedReportFile,
} from '../domain/dmarc-upload';
import { DmarcDomainRepository } from '../infrastructure/dmarc-domain.repository';
import {
  DmarcImportRepository,
  isUniqueConstraintViolation,
  NewDmarcImport,
} from '../infrastructure/dmarc-import.repository';
import { DmarcReportingAddressRepository } from '../infrastructure/dmarc-reporting-address.repository';
import { DmarcAccessService } from './dmarc-access.service';
import { DmarcJobQueueService } from './dmarc-job-queue.service';
import { DmarcSettings } from './dmarc-settings';

export interface PostmarkInboundPayload {
  OriginalRecipient?: string;
  ToFull?: Array<{ Email?: string }>;
  RawEmail?: string;
  Attachments?: Array<{
    Name?: string;
    Content?: string;
    ContentType?: string;
  }>;
}

/** Receives report files (manual upload and the inbound email webhooks), stores them and queues processing. */
@Injectable()
export class DmarcIngestService {
  private readonly logger = new Logger(DmarcIngestService.name);

  constructor(
    private readonly domains: DmarcDomainRepository,
    private readonly imports: DmarcImportRepository,
    private readonly reportingAddresses: DmarcReportingAddressRepository,
    private readonly access: DmarcAccessService,
    private readonly settings: DmarcSettings,
    private readonly jobQueue: DmarcJobQueueService,
    @Inject(STORAGE_PORT)
    private readonly storage: StoragePort,
  ) {}

  async uploadReport(
    domainId: string,
    userId: string,
    file: UploadedReportFile,
  ) {
    await this.access.assertDomain(domainId, userId, true);
    return this.ingestReport(domainId, userId, file, 'MANUAL_UPLOAD');
  }

  /** Constant-time check of the shared inbound secret. Throws when inbound is not configured or the secret is wrong. */
  private assertInboundSecret(secret: string): void {
    const configuredSecret = this.settings.inboundWebhookSecret();
    if (!configuredSecret || !this.settings.inboundDomain()) {
      throw new UnauthorizedException(
        'Automatic inbound DMARC receiving is not configured.',
      );
    }
    // Compare SHA-256 digests: fixed length, so neither the comparison time nor
    // an early length check reveals anything about the configured secret.
    const given = createHash('sha256').update(secret, 'utf8').digest();
    const expected = createHash('sha256')
      .update(configuredSecret, 'utf8')
      .digest();
    if (!timingSafeEqual(given, expected)) {
      throw new UnauthorizedException('Invalid inbound DMARC webhook secret.');
    }
  }

  async uploadInboundReport(
    domainId: string,
    secret: string,
    file: UploadedReportFile,
  ) {
    this.assertInboundSecret(secret);
    const domain = await this.domains.findActive(domainId);
    if (!domain?.user_id) {
      throw new NotFoundException('Managed domain not found.');
    }
    return this.ingestReport(domainId, domain.user_id, file, 'INBOUND_EMAIL');
  }

  /** Resolves an inbound recipient to the owning domain, or throws 404. */
  private async resolveInboundTarget(
    recipient: string,
  ): Promise<{ id: string; user_id: string }> {
    const inboundDomain = this.settings.inboundDomain();
    const rcpt = recipient.trim().toLowerCase();
    if (
      rcpt.length > 254 ||
      !/^[a-z0-9._+-]{1,128}@[a-z0-9.-]+$/.test(rcpt) ||
      !inboundDomain ||
      !rcpt.endsWith(`@${inboundDomain}`)
    ) {
      throw new NotFoundException('Unknown reporting address.');
    }
    const address = await this.reportingAddresses.findByAddress(rcpt);
    const domain = address
      ? await this.domains.findActive(address.domain_id)
      : null;
    if (!domain?.user_id) {
      throw new NotFoundException('Unknown reporting address.');
    }
    return { id: domain.id, user_id: domain.user_id };
  }

  /**
   * Raw-MIME intake used by the Cloudflare Email Worker (or any MTA bridge).
   * The recipient is the SMTP envelope RCPT TO; it must be a reporting address
   * we generated under DMARC_INBOUND_DOMAIN. The raw message is stored as .eml
   * and processed asynchronously by the existing import pipeline. The same
   * bytes delivered twice (sender retry, Worker retry) resolve to DUPLICATE.
   */
  async uploadInboundEmail(
    secret: string,
    recipient: string,
    file: UploadedReportFile,
  ) {
    this.assertInboundSecret(secret);
    const domain = await this.resolveInboundTarget(recipient);
    // A raw RFC 5322 message must start with a header field, not binary/XML.
    const head = file.buffer.subarray(0, 4096).toString('latin1');
    if (!/^(From |[!-9;-~]+:[ \t])/.test(head)) {
      throw new BadRequestException('The body is not a raw email message.');
    }
    return this.ingestReport(
      domain.id,
      domain.user_id,
      {
        ...file,
        originalname: 'inbound.eml',
        mimetype: 'message/rfc822',
      },
      'INBOUND_EMAIL',
    );
  }

  /**
   * Postmark inbound webhook adapter. Postmark delivers parsed JSON: the report
   * normally arrives as a base64 attachment (XML/GZIP/ZIP). If the server is
   * configured to include the raw message, RawEmail is used as a fallback.
   * Both paths reuse the same hash-based duplicate detection and queue.
   */
  async uploadPostmarkInbound(secret: string, payload: PostmarkInboundPayload) {
    this.assertInboundSecret(secret);
    const recipient =
      payload.OriginalRecipient ?? payload.ToFull?.[0]?.Email ?? '';
    const domain = await this.resolveInboundTarget(recipient);

    const attachments = Array.isArray(payload.Attachments)
      ? payload.Attachments
      : [];
    const attachment = attachments.find(
      (a) =>
        a !== null &&
        typeof a === 'object' &&
        typeof a.Content === 'string' &&
        typeof a.Name === 'string' &&
        /\.(xml|gz|zip)$/i.test(a.Name),
    );
    if (attachment) {
      const buffer = Buffer.from(attachment.Content as string, 'base64');
      return this.ingestReport(
        domain.id,
        domain.user_id,
        {
          originalname: (attachment.Name as string).slice(0, 255),
          mimetype: attachment.ContentType ?? 'application/octet-stream',
          size: buffer.byteLength,
          buffer,
        },
        'INBOUND_EMAIL',
      );
    }
    if (typeof payload.RawEmail === 'string' && payload.RawEmail.length > 0) {
      const buffer = Buffer.from(payload.RawEmail, 'utf8');
      return this.ingestReport(
        domain.id,
        domain.user_id,
        {
          originalname: 'inbound.eml',
          mimetype: 'message/rfc822',
          size: buffer.byteLength,
          buffer,
        },
        'INBOUND_EMAIL',
      );
    }
    throw new BadRequestException(
      'The inbound message has no DMARC report attachment.',
    );
  }

  /** Validates, de-duplicates, stores and queues one report file. Shared by every intake path. */
  async ingestReport(
    domainId: string,
    userId: string,
    file: UploadedReportFile,
    source: 'MANUAL_UPLOAD' | 'INBOUND_EMAIL',
  ) {
    // Automatic inbound receiving is continuous processing: Protect only. The sender gets a normal
    // acknowledgement (so it does not retry forever) but nothing is stored or processed.
    if (
      source === 'INBOUND_EMAIL' &&
      !(await this.access.isContinuousDmarcEntitled(domainId))
    ) {
      this.logger.log(
        `Inbound DMARC report ignored domain=${domainId}: workspace has no Protect entitlement`,
      );
      return {
        importId: null,
        status: 'IGNORED_NOT_ENTITLED' as const,
        duplicate: false,
        receivedAt: new Date(),
      };
    }
    if (!file?.buffer || file.size <= 0 || file.buffer.byteLength <= 0) {
      throw new BadRequestException('A non-empty report file is required.');
    }
    if (
      file.size > 10 * 1024 * 1024 ||
      file.buffer.byteLength > 10 * 1024 * 1024
    ) {
      throw new BadRequestException(
        'The uploaded report exceeds the 10 MB limit.',
      );
    }
    if (!isSupportedUpload(file)) {
      throw new BadRequestException(
        'Unsupported report format. Upload XML, GZIP, ZIP or EML.',
      );
    }
    const sha256 = createHash('sha256').update(file.buffer).digest('hex');
    const existing = await this.imports.findByHash(domainId, sha256);
    if (existing) {
      return {
        importId: existing.id,
        status: 'DUPLICATE',
        duplicate: true,
        receivedAt: existing.received_at,
      };
    }

    if (source === 'MANUAL_UPLOAD') {
      const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const recent = await this.imports.countManualSince(domainId, since);
      if (recent >= this.settings.manualUploadDailyLimit()) {
        throw this.uploadLimitError();
      }
    }

    const id = randomUUID();
    const extension = safeExtension(file.originalname);
    const storageKey = `dmarc/user-${userId}/domain-${domainId}/${id}.${extension}`;
    const metadata = await this.storage.putObject({
      storageKey,
      content: file.buffer,
      contentType: file.mimetype || 'application/octet-stream',
    });
    let created: { id: string; received_at: Date };
    try {
      const data: NewDmarcImport = {
        id,
        domain_id: domainId,
        user_id: userId,
        source,
        original_name: file.originalname.slice(0, 255),
        mime_type: file.mimetype || 'application/octet-stream',
        size_bytes: BigInt(metadata.sizeBytes),
        sha256,
        storage_key: metadata.storageKey,
        status: 'QUEUED' as const,
      };
      if (source === 'MANUAL_UPLOAD') {
        // Re-checks the daily cap under a per-domain advisory lock so concurrent
        // manual uploads cannot both pass the count-then-insert check above.
        const result = await this.imports.createManualUnderDailyLimit(
          data,
          domainId,
          this.settings.manualUploadDailyLimit(),
        );
        if (result.limitReached) throw this.uploadLimitError();
        created = result.created;
      } else {
        created = await this.imports.create(data);
      }
    } catch (error) {
      // The object was written before the row; never leave it orphaned.
      await this.storage
        .deleteObject(metadata.storageKey)
        .catch((cleanupError: unknown) =>
          this.logger.warn(
            `Could not remove orphaned DMARC upload (${cleanupError instanceof Error ? cleanupError.message : 'unknown error'})`,
          ),
        );
      if (isUniqueConstraintViolation(error)) {
        // Concurrent upload of the same file for this domain won the race.
        const winner = await this.imports.findWinnerByHash(domainId, sha256);
        return {
          importId: winner?.id ?? null,
          status: 'DUPLICATE',
          duplicate: true,
          receivedAt: winner?.received_at ?? null,
        };
      }
      throw error;
    }
    try {
      await this.jobQueue.enqueueImport({
        importId: created.id,
        domainId,
        userId,
      });
    } catch (error) {
      // The import row is durable and QUEUED; the recovery sweep re-enqueues
      // it, so a queue outage must not turn a stored upload into a 500.
      this.logger.warn(
        `DMARC import ${created.id} stored but not enqueued; recovery sweep will retry (${error instanceof Error ? error.message : 'unknown error'})`,
      );
    }
    return {
      importId: created.id,
      status: 'QUEUED',
      duplicate: false,
      receivedAt: created.received_at,
    };
  }

  private uploadLimitError(): HttpException {
    return new HttpException(
      {
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        error: 'Too Many Requests',
        message: `Manual DMARC uploads are limited to ${this.settings.manualUploadDailyLimit()} per domain per day.`,
        code: 'DMARC_UPLOAD_LIMIT',
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
