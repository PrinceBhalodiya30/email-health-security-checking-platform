import {
  WorkspaceAlertInput,
  WorkspaceAlertsService,
} from '../../notifications/application/workspace-alerts.service';
import {
  readinessAlertCopy,
  shouldAlertReadiness,
  type ReadinessStatus,
} from '../domain/dmarc-readiness-alert';
import { InjectQueue } from '@nestjs/bullmq';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import { Prisma } from '@prisma/client';
import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { isIP } from 'node:net';
import { isDnsNotFoundError } from '../../scanner/infrastructure/checkers/checker.constants';
import { validateDmarcRecordStrict } from '../domain/dmarc-record-validation';
import { evaluateDmarcLiveStatus } from '../domain/dmarc-live-status';
import { detectProviderForDomain } from '../../domains/application/dns-provider-detection';
import {
  buildVerificationInstructions,
  DNS_PROVIDER_OPTIONS,
  getProviderLabel,
  isDnsProviderId,
} from '../../remediation/application/dns-provider-guides';

type SqlCount = bigint | number | null;
import {
  recommendSenderAction,
  resolveSenderIdentity,
  SenderConfidence,
} from '../domain/sender-identification';
import {
  DNS_RESOLVER,
  DnsResolver,
} from '../../../infrastructure/dns/dns-resolver.interface';
import {
  STORAGE_PORT,
  StoragePort,
} from '../../../infrastructure/storage/storage.port';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  DMARC_REPORT_JOBS,
  DMARC_REPORTS_QUEUE,
} from '../../../infrastructure/queue/queue.constants';
import {
  DmarcReportParserService,
  UnsafeDmarcReportError,
} from './dmarc-report-parser.service';
import { registrableDomain } from '../../../common/domain/registrable-domain';
import { WorkspaceAccessService } from '../../workspaces/application/workspace-access.service';
import { EntitlementsService } from '../../billing/application/entitlements.service';
import { buildJobPayload } from '../../../infrastructure/queue/job-payload';

const MAX_PTR_LOOKUPS_PER_IMPORT = 10;
const PTR_TIMEOUT_MS = 2000;

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts[0] === 10 || parts[0] === 127 || parts[0] === 0) return true;
  if (parts[0] === 169 && parts[1] === 254) return true;
  if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
  if (parts[0] === 192 && parts[1] === 168) return true;
  return parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127;
}

function isPrivateIpv6(ip: string): boolean {
  const lower = ip.toLowerCase();
  return (
    lower === '::1' ||
    lower === '::' ||
    lower.startsWith('fc') ||
    lower.startsWith('fd') ||
    lower.startsWith('fe80:')
  );
}

function isPrivateOrReservedIp(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) return isPrivateIpv4(ip);
  if (version === 6) return isPrivateIpv6(ip);
  return true;
}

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

export interface UploadedReportFile {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

/** Readiness only considers sender traffic from reports ending within this window. */
export const DMARC_READINESS_RECENT_DAYS = 30;
export const DMARC_READINESS_MIN_COVERAGE_DAYS = 7;
export const DMARC_READINESS_MIN_MESSAGES_DEFAULT = 100;

/** Sender-level alert thresholds (messages within ONE aggregate report window). */
export const DMARC_SENDER_FAILING_MIN_MESSAGES = 5;
export const DMARC_SENDER_FAILING_MIN_RATIO = 0.5;
export const DMARC_SPOOFING_MIN_FAILING_MESSAGES = 10;
export const DMARC_DELIVERY_FAILURE_MIN_MESSAGES = 5;
/** Reports whose window ended longer ago than this are history, not a live alert. */
export const DMARC_ALERT_MAX_REPORT_AGE_DAYS = 14;
const DMARC_ALERT_MAX_SENDERS_PER_REPORT = 5;

@Injectable()
export class DmarcService {
  private readonly logger = new Logger(DmarcService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly parser: DmarcReportParserService,
    @InjectQueue(DMARC_REPORTS_QUEUE)
    private readonly queue: Queue,
    @Inject(STORAGE_PORT)
    private readonly storage: StoragePort,
    @Inject(DNS_RESOLVER)
    private readonly dnsResolver: DnsResolver,
    @Optional()
    private readonly configService?: ConfigService,
    // Required for injection: a module that forgot WorkspacesModule must fail at
    // boot, not silently run without workspace/role checks.
    private readonly workspaceAccess?: WorkspaceAccessService,
    // Required for injection: continuous DMARC processing is a paid (Protect) capability.
    private readonly entitlements?: EntitlementsService,
    // Optional so a failure to wire alerts can never block DMARC processing.
    private readonly workspaceAlerts?: WorkspaceAlertsService,
  ) {}

  /** Free manual uploads per domain per rolling 24h (DMARC_MANUAL_UPLOAD_DAILY_LIMIT, default 20). */
  private manualUploadDailyLimit(): number {
    const value = Number(
      this.configService?.get<number>('DMARC_MANUAL_UPLOAD_DAILY_LIMIT', 20),
    );
    return Number.isInteger(value) && value >= 1 ? value : 20;
  }

  /**
   * Protect only. Failures are logged and swallowed: an alert problem must never fail report
   * processing. Dedupe is per snapshot, so a domain that drops back and becomes ready again can
   * alert again.
   */
  private async raiseReadinessAlert(
    domainId: string,
    domainName: string | null,
    snapshotId: string,
    status: 'READY_FOR_QUARANTINE' | 'READY_FOR_REJECT',
    counts: { passing: number; failing: number; unknown: number },
  ): Promise<void> {
    if (!this.workspaceAlerts || !domainName) return;
    try {
      if (!(await this.isContinuousDmarcEntitled(domainId))) return;
      const domain = await this.prisma.domains.findUnique({
        where: { id: domainId },
        select: { workspace_id: true },
      });
      if (!domain) return;
      const copy = readinessAlertCopy(domainName, status, counts);
      await this.workspaceAlerts.notifyAdmins({
        workspaceId: domain.workspace_id,
        domainId,
        type: 'DMARC_READY_TO_ENFORCE',
        severity: 'LOW',
        title: copy.title,
        body: copy.body,
        recommendedAction: copy.recommendedAction,
        payload: { status, snapshotId, ...counts },
        dedupeSeed: `${domainId}:${snapshotId}`,
      });
    } catch (error) {
      this.logger.warn(
        `Could not raise DMARC readiness alert domain=${domainId}: ${error instanceof Error ? error.message : 'unknown'}`,
      );
    }
  }

  /**
   * Sender-level DMARC alerts for ONE just-processed aggregate report. Protect only
   * (continuous DMARC entitlement, which already honours the 7-day grace period).
   * Never fails report processing. Dedupe seeds are deterministic
   * (type + domain + sender key + report window) so re-processing a report or
   * retrying an import can never raise the same alert twice.
   *
   * - SENDER_FAILING: a sender the owner already trusts (APPROVED, or it had DMARC-passing
   *   mail in earlier reports) now has mostly failing mail in this report.
   * - SPOOFING_ATTEMPT: a BLOCKED sender, or a sender never seen passing and not approved,
   *   sent at least DMARC_SPOOFING_MIN_FAILING_MESSAGES failing messages, mostly failing.
   * - DELIVERY_FAILURE: for a trusted sender, receivers report applying a QUARANTINE/REJECT
   *   disposition to >= DMARC_DELIVERY_FAILURE_MIN_MESSAGES of its messages. This is derived
   *   only from the report's policy_evaluated disposition. DMARC aggregate reports contain no
   *   bounce or delivery-confirmation data, so it states what receivers say they did with
   *   the mail, not that delivery was verified.
   */
  private async raiseSenderAlerts(
    domainId: string,
    domainName: string,
    importId: string,
  ): Promise<void> {
    if (!this.workspaceAlerts) return;
    try {
      const report = await this.prisma.dmarc_reports.findUnique({
        where: { import_id: importId },
        select: { id: true, begin_date: true, end_date: true },
      });
      if (!report) return;
      const ageMs = Date.now() - report.end_date.getTime();
      if (ageMs > DMARC_ALERT_MAX_REPORT_AGE_DAYS * 86_400_000) return;
      if (!(await this.isContinuousDmarcEntitled(domainId))) return;
      const domain = await this.prisma.domains.findUnique({
        where: { id: domainId },
        select: { workspace_id: true },
      });
      if (!domain) return;

      const records = await this.prisma.dmarc_report_records.findMany({
        where: { report_id: report.id },
        select: {
          provider_hint: true,
          source_ip: true,
          reverse_dns: true,
          message_count: true,
          dmarc_pass: true,
          spf_result: true,
          dkim_result: true,
          spf_domain: true,
          dkim_domains: true,
          spf_aligned: true,
          dkim_aligned: true,
          disposition: true,
        },
      });
      const grouped = this.groupSenderRecords(records);
      const failingKeys = [...grouped.entries()]
        .filter(([, g]) => g.failing > 0)
        .sort((a, b) => b[1].failing - a[1].failing)
        .slice(0, 25);
      if (failingKeys.length === 0) return;
      const senderRows = await this.prisma.dmarc_senders.findMany({
        where: {
          domain_id: domainId,
          provider_key: { in: failingKeys.map(([key]) => key) },
        },
        select: {
          provider_key: true,
          passing_messages: true,
          dmarc_sender_decisions: { select: { status: true } },
        },
      });
      const byKey = new Map(senderRows.map((r) => [r.provider_key, r]));
      const window = `${report.begin_date.toISOString()}/${report.end_date.toISOString()}`;
      let raised = 0;
      for (const [key, g] of failingKeys) {
        if (raised >= DMARC_ALERT_MAX_SENDERS_PER_REPORT) break;
        const row = byKey.get(key);
        const status = row?.dmarc_sender_decisions?.status;
        if (status === 'IGNORED') continue;
        const priorPassing = Math.max(
          0,
          (row?.passing_messages ?? 0) - g.passing,
        );
        const failRatio = g.total > 0 ? g.failing / g.total : 0;
        const known =
          status !== 'BLOCKED' && (status === 'APPROVED' || priorPassing > 0);
        const base = {
          workspaceId: domain.workspace_id,
          domainId,
          payload: {
            senderKey: key,
            senderName: g.name,
            reportWindow: window,
            totalMessages: g.total,
            failingMessages: g.failing,
            decision: status ?? 'UNREVIEWED',
          },
        };
        const alerts: WorkspaceAlertInput[] = [];
        if (!known) {
          if (
            g.failing >= DMARC_SPOOFING_MIN_FAILING_MESSAGES &&
            (status === 'BLOCKED' ||
              failRatio >= DMARC_SENDER_FAILING_MIN_RATIO)
          ) {
            alerts.push({
              ...base,
              type: 'SPOOFING_ATTEMPT',
              severity: 'HIGH',
              title: `Possible spoofing of ${domainName}`,
              body: `${g.failing} message(s) from ${g.name} claiming to be ${domainName} failed DMARC in the report window ${window}. This source is ${status === 'BLOCKED' ? 'one you blocked' : 'not an approved sender'}.`,
              recommendedAction:
                'Review this source in the DMARC sender list. If it is not yours, move towards a quarantine or reject policy.',
              dedupeSeed: `SPOOFING_ATTEMPT:${domainId}:${key}:${window}`,
            });
          }
        } else {
          if (
            g.failing >= DMARC_SENDER_FAILING_MIN_MESSAGES &&
            failRatio >= DMARC_SENDER_FAILING_MIN_RATIO
          ) {
            alerts.push({
              ...base,
              type: 'SENDER_FAILING',
              severity: 'MEDIUM',
              title: `${g.name} is failing DMARC for ${domainName}`,
              body: `${g.failing} of ${g.total} message(s) from ${g.name}, a sender that previously passed, failed DMARC in the report window ${window}.`,
              recommendedAction:
                'Check that SPF and DKIM for this sender are still set up and aligned with your domain.',
              dedupeSeed: `SENDER_FAILING:${domainId}:${key}:${window}`,
            });
          }
          const enforced = g.dispositions.QUARANTINE + g.dispositions.REJECT;
          if (enforced >= DMARC_DELIVERY_FAILURE_MIN_MESSAGES) {
            alerts.push({
              ...base,
              type: 'DELIVERY_FAILURE',
              severity: 'HIGH',
              title: `Mail from ${g.name} is being quarantined or rejected`,
              body: `Receivers report applying a quarantine or reject action to ${enforced} message(s) from ${g.name} for ${domainName} in the report window ${window}. This is what receivers say they did according to the DMARC report; it is not a bounce confirmation.`,
              recommendedAction:
                'Fix authentication for this sender so legitimate mail is not filtered.',
              payload: { ...base.payload, enforcedMessages: enforced },
              dedupeSeed: `DELIVERY_FAILURE:${domainId}:${key}:${window}`,
            });
          }
        }
        for (const alert of alerts) {
          await this.workspaceAlerts.notifyAdmins(alert);
        }
        if (alerts.length > 0) raised += 1;
      }
    } catch (error) {
      this.logger.warn(
        `Could not raise DMARC sender alerts domain=${domainId}: ${error instanceof Error ? error.message : 'unknown'}`,
      );
    }
  }

  private async isContinuousDmarcEntitled(domainId: string): Promise<boolean> {
    if (!this.entitlements) return false; // fail closed: paid feature
    const workspaceId =
      await this.entitlements.getWorkspaceIdForDomain(domainId);
    if (!workspaceId) return false;
    return (
      await this.entitlements.canProcessContinuousDmarc(workspaceId, domainId)
    ).allowed;
  }

  private getInboundAddressPrefix(): string | null {
    const raw =
      this.configService?.get<string>('DMARC_INBOUND_ADDRESS_PREFIX', '') ?? '';
    const trimmed = raw.trim().toLowerCase();
    return /^[a-z0-9._-]{1,64}$/.test(trimmed) ? trimmed : null;
  }

  /** Configurable via DMARC_READINESS_MIN_MESSAGES (default 100). */
  private minReadinessMessages(): number {
    const value = Number(
      this.configService?.get<number>(
        'DMARC_READINESS_MIN_MESSAGES',
        DMARC_READINESS_MIN_MESSAGES_DEFAULT,
      ),
    );
    return Number.isInteger(value) && value >= 1
      ? value
      : DMARC_READINESS_MIN_MESSAGES_DEFAULT;
  }

  private getInboundDomain(): string | null {
    const raw =
      this.configService?.get<string>('DMARC_INBOUND_DOMAIN', '') ?? '';
    const trimmed = raw.trim().toLowerCase();
    return trimmed.length > 0 ? trimmed : null;
  }

  async getReportingAddress(
    domainId: string,
    userId: string,
    requireWrite = false,
  ) {
    const domain = await this.assertDomain(domainId, userId, requireWrite);
    const inboundDomain = this.getInboundDomain();
    if (!inboundDomain) {
      return {
        inboundConfigured: false,
        reportingAddress: null,
        localPart: null,
        domain: domain.name,
        instructions:
          'Automatic inbound DMARC email receiving is not configured in this environment. Upload XML, GZIP, ZIP, or EML aggregate reports manually below.',
      };
    }

    let address = await this.prisma.dmarc_reporting_addresses.findUnique({
      where: { domain_id: domainId },
    });
    if (!requireWrite && !address) {
      return {
        inboundConfigured: true,
        reportingAddress: null,
        localPart: null,
        domain: domain.name,
        instructions:
          'Automatic inbound receiving is configured, but no reporting address has been generated. A workspace operator must generate the reporting address.',
      };
    }
    // Shared providers (e.g. Postmark) give one mailbox hash for the whole
    // server; per-domain routing is then done with a "+token" sub-address.
    const prefix = this.getInboundAddressPrefix();
    const prefixPart = prefix ? `${prefix}+` : '';
    const buildAddress = (token: string) =>
      `${prefixPart}${token}@${inboundDomain}`;
    if (
      requireWrite &&
      address?.reporting_address !== buildAddress(address?.local_part ?? '')
    ) {
      const localPart =
        address?.local_part ?? `dmarc-${randomBytes(9).toString('hex')}`;
      const reportingAddress = buildAddress(localPart);
      address = address
        ? await this.prisma.dmarc_reporting_addresses.update({
            where: { id: address.id },
            data: {
              reporting_address: reportingAddress,
              updated_at: new Date(),
            },
          })
        : await this.prisma.dmarc_reporting_addresses.create({
            data: {
              domain_id: domainId,
              user_id: userId,
              local_part: localPart,
              reporting_address: reportingAddress,
            },
          });
    }
    if (!address) {
      throw new BadRequestException(
        'The DMARC reporting address could not be resolved.',
      );
    }
    return {
      inboundConfigured: true,
      reportingAddress: address.reporting_address,
      localPart: address.local_part,
      domain: domain.name,
      instructions: `Add mailto:${address.reporting_address} to the rua= tag at _dmarc.${domain.name}. Preserve existing rua destinations and other DMARC tags.`,
    };
  }

  async uploadReport(
    domainId: string,
    userId: string,
    file: UploadedReportFile,
  ) {
    await this.assertDomain(domainId, userId, true);
    return this.uploadReportInternal(domainId, userId, file, 'MANUAL_UPLOAD');
  }

  /** Constant-time check of the shared inbound secret. Throws when inbound is not configured or the secret is wrong. */
  private assertInboundSecret(secret: string): void {
    const configuredSecret =
      this.configService?.get<string>('DMARC_INBOUND_WEBHOOK_SECRET', '') ?? '';
    if (!configuredSecret || !this.getInboundDomain()) {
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
    const domain = await this.prisma.domains.findFirst({
      where: { id: domainId, deleted_at: null },
      select: { id: true, user_id: true, name: true },
    });
    if (!domain?.user_id) {
      throw new NotFoundException('Managed domain not found.');
    }
    return this.uploadReportInternal(
      domainId,
      domain.user_id,
      file,
      'INBOUND_EMAIL',
    );
  }

  /**
   * Raw-MIME intake used by the Cloudflare Email Worker (or any MTA bridge).
   * The recipient is the SMTP envelope RCPT TO; it must be a reporting address
   * we generated under DMARC_INBOUND_DOMAIN. The raw message is stored as .eml
   * and processed asynchronously by the existing import pipeline. The same
   * bytes delivered twice (sender retry, Worker retry) resolve to DUPLICATE.
   */
  /** Resolves an inbound recipient to the owning domain, or throws 404. */
  private async resolveInboundTarget(
    recipient: string,
  ): Promise<{ id: string; user_id: string }> {
    const inboundDomain = this.getInboundDomain();
    const rcpt = recipient.trim().toLowerCase();
    if (
      rcpt.length > 254 ||
      !/^[a-z0-9._+-]{1,128}@[a-z0-9.-]+$/.test(rcpt) ||
      !inboundDomain ||
      !rcpt.endsWith(`@${inboundDomain}`)
    ) {
      throw new NotFoundException('Unknown reporting address.');
    }
    const address = await this.prisma.dmarc_reporting_addresses.findFirst({
      where: { reporting_address: rcpt },
      select: { domain_id: true },
    });
    const domain = address
      ? await this.prisma.domains.findFirst({
          where: { id: address.domain_id, deleted_at: null },
          select: { id: true, user_id: true },
        })
      : null;
    if (!domain?.user_id) {
      throw new NotFoundException('Unknown reporting address.');
    }
    return { id: domain.id, user_id: domain.user_id };
  }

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
    return this.uploadReportInternal(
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
      return this.uploadReportInternal(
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
      return this.uploadReportInternal(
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

  private async uploadReportInternal(
    domainId: string,
    userId: string,
    file: UploadedReportFile,
    source: 'MANUAL_UPLOAD' | 'INBOUND_EMAIL',
  ) {
    // Automatic inbound receiving is continuous processing: Protect only. The sender gets a normal
    // acknowledgement (so it does not retry forever) but nothing is stored or processed.
    if (
      source === 'INBOUND_EMAIL' &&
      !(await this.isContinuousDmarcEntitled(domainId))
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
    if (!this.isSupportedUpload(file)) {
      throw new BadRequestException(
        'Unsupported report format. Upload XML, GZIP, ZIP or EML.',
      );
    }
    const sha256 = createHash('sha256').update(file.buffer).digest('hex');
    const existing = await this.prisma.dmarc_report_imports.findFirst({
      where: { domain_id: domainId, sha256 },
      select: {
        id: true,
        status: true,
        error_code: true,
        error_detail: true,
        received_at: true,
        processed_at: true,
      },
    });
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
      const recent = await this.prisma.dmarc_report_imports.count({
        where: {
          domain_id: domainId,
          source: 'MANUAL_UPLOAD',
          received_at: { gte: since },
        },
      });
      if (recent >= this.manualUploadDailyLimit()) {
        throw this.uploadLimitError();
      }
    }

    const id = randomUUID();
    const extension = this.safeExtension(file.originalname);
    const storageKey = `dmarc/user-${userId}/domain-${domainId}/${id}.${extension}`;
    const metadata = await this.storage.putObject({
      storageKey,
      content: file.buffer,
      contentType: file.mimetype || 'application/octet-stream',
    });
    let created: { id: string; received_at: Date };
    try {
      // Re-check the daily cap under a per-domain advisory lock so concurrent
      // manual uploads cannot both pass the count-then-insert check above.
      const data = {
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
      created =
        source === 'MANUAL_UPLOAD'
          ? await this.prisma.$transaction(async (tx) => {
              await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'dmarc_upload:' + domainId}))`;
              const recentLocked = await tx.dmarc_report_imports.count({
                where: {
                  domain_id: domainId,
                  source: 'MANUAL_UPLOAD',
                  received_at: {
                    gte: new Date(Date.now() - 24 * 60 * 60 * 1000),
                  },
                },
              });
              if (recentLocked >= this.manualUploadDailyLimit()) {
                throw this.uploadLimitError();
              }
              return tx.dmarc_report_imports.create({ data });
            })
          : await this.prisma.dmarc_report_imports.create({ data });
    } catch (error) {
      // The object was written before the row; never leave it orphaned.
      await this.storage
        .deleteObject(metadata.storageKey)
        .catch((cleanupError: unknown) =>
          this.logger.warn(
            `Could not remove orphaned DMARC upload (${cleanupError instanceof Error ? cleanupError.message : 'unknown error'})`,
          ),
        );
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        // Concurrent upload of the same file for this domain won the race.
        const winner = await this.prisma.dmarc_report_imports.findFirst({
          where: { domain_id: domainId, sha256 },
          select: { id: true, received_at: true },
        });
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
      await this.enqueueImport({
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
        message: `Manual DMARC uploads are limited to ${this.manualUploadDailyLimit()} per domain per day.`,
        code: 'DMARC_UPLOAD_LIMIT',
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  /**
   * Adds the processing job for an import. The jobId is deterministic, so a
   * duplicate add is a no-op. `replaceFinished` (used by the recovery sweep)
   * first removes a retained completed/failed job with the same id, because
   * BullMQ silently ignores an add whose id is still stored in Redis.
   * Bounded so a Redis outage fails fast instead of hanging the caller.
   */
  private async enqueueImport(
    input: { importId: string; domainId: string; userId: string },
    options: { replaceFinished?: boolean; timeoutMs?: number } = {},
  ): Promise<'ENQUEUED' | 'ALREADY_QUEUED'> {
    const jobId = `dmarc-import-${input.importId}`;
    const timeoutMs = options.timeoutMs ?? 5_000;
    let timer: NodeJS.Timeout | undefined;
    const work = async (): Promise<'ENQUEUED' | 'ALREADY_QUEUED'> => {
      if (options.replaceFinished) {
        const existing = await this.queue.getJob(jobId);
        if (existing) {
          const state = await existing.getState();
          if (state === 'completed' || state === 'failed') {
            await existing.remove();
          } else {
            return 'ALREADY_QUEUED';
          }
        }
      }
      await this.queue.add(
        DMARC_REPORT_JOBS.PROCESS_IMPORT,
        buildJobPayload({
          idempotencyKey: `dmarc-import:${input.importId}`,
          importId: input.importId,
          domainId: input.domainId,
          userId: input.userId,
        }),
        {
          jobId,
          removeOnComplete: { count: 500 },
          removeOnFail: { count: 1000 },
        },
      );
      return 'ENQUEUED';
    };
    try {
      return await Promise.race([
        work(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('Queue unavailable (enqueue timed out)')),
            timeoutMs,
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Admin retry of a FAILED import (e.g. a transient parse/storage error).
   * Atomically moves FAILED -> QUEUED (so a double click cannot enqueue
   * twice), then replaces any retained failed BullMQ job with the same id.
   * If the queue is down the row stays QUEUED and the recovery sweep picks it
   * up, so nothing is lost.
   */
  async retryFailedImport(
    importId: string,
  ): Promise<{ importId: string; status: 'QUEUED'; enqueued: boolean }> {
    const row = await this.prisma.dmarc_report_imports.findUnique({
      where: { id: importId },
      select: { id: true, status: true, domain_id: true, user_id: true },
    });
    if (!row) {
      throw new NotFoundException('DMARC import not found.');
    }
    if (row.status !== 'FAILED') {
      throw new ConflictException(
        `Only FAILED imports can be retried; this one is ${row.status}.`,
      );
    }
    const claimed = await this.prisma.dmarc_report_imports.updateMany({
      where: { id: row.id, status: 'FAILED' },
      data: {
        status: 'QUEUED',
        error_code: null,
        error_detail: null,
        processed_at: null,
        processing_started_at: null,
      },
    });
    if (claimed.count === 0) {
      throw new ConflictException('Import is already being retried.');
    }
    try {
      await this.enqueueImport(
        { importId: row.id, domainId: row.domain_id, userId: row.user_id },
        { replaceFinished: true },
      );
      return { importId: row.id, status: 'QUEUED', enqueued: true };
    } catch {
      return { importId: row.id, status: 'QUEUED', enqueued: false };
    }
  }

  /**
   * Recovery sweep (worker, every 5 min). Imports left QUEUED/RECEIVED (Redis
   * was down or the process died between insert and enqueue) or PROCESSING (the
   * worker died mid-import) for longer than `minAgeMinutes` are re-enqueued.
   * Imports older than `maxAgeHours` are marked FAILED/STUCK_TIMEOUT so they
   * never stay pending forever. Safe to run concurrently: the jobId is
   * deterministic and processImport is idempotent.
   */
  async recoverStuckImports(input: {
    batchSize: number;
    minAgeMinutes: number;
    maxAgeHours: number;
  }): Promise<{ requeued: number; expired: number; failedToEnqueue: number }> {
    const now = Date.now();
    const minCutoff = new Date(now - input.minAgeMinutes * 60_000);
    const maxCutoff = new Date(now - input.maxAgeHours * 3_600_000);
    const stuck = await this.prisma.dmarc_report_imports.findMany({
      where: {
        // Pending rows age from receipt; PROCESSING rows age from the moment a
        // worker picked them up (falling back to receipt for rows that predate
        // the column), so a slow but healthy import is not re-enqueued.
        OR: [
          {
            status: { in: ['RECEIVED', 'QUEUED'] },
            received_at: { lt: minCutoff },
          },
          {
            status: 'PROCESSING',
            OR: [
              { processing_started_at: { lt: minCutoff } },
              {
                processing_started_at: null,
                received_at: { lt: minCutoff },
              },
            ],
          },
        ],
      },
      orderBy: { received_at: 'asc' },
      take: Math.max(1, Math.min(input.batchSize, 500)),
      select: {
        id: true,
        domain_id: true,
        user_id: true,
        status: true,
        received_at: true,
        processing_started_at: true,
      },
    });
    const outcomes = await Promise.all(
      stuck.map((item) => this.recoverSingleStuckImport(item, maxCutoff)),
    );
    const requeued = outcomes.filter((o) => o === 'requeued').length;
    const expired = outcomes.filter((o) => o === 'expired').length;
    const failedToEnqueue = outcomes.filter((o) => o === 'failed').length;
    if (requeued + expired + failedToEnqueue > 0) {
      this.logger.log(
        `DMARC recovery sweep requeued=${requeued} expired=${expired} failedToEnqueue=${failedToEnqueue}`,
      );
    }
    return { requeued, expired, failedToEnqueue };
  }

  private async recoverSingleStuckImport(
    item: {
      id: string;
      domain_id: string;
      user_id: string;
      status: string;
      received_at: Date;
      processing_started_at: Date | null;
    },
    maxCutoff: Date,
  ): Promise<'expired' | 'requeued' | 'failed' | 'noop'> {
    const pendingSince =
      item.status === 'PROCESSING'
        ? (item.processing_started_at ?? item.received_at)
        : item.received_at;
    if (pendingSince < maxCutoff) {
      await this.prisma.dmarc_report_imports.update({
        where: { id: item.id },
        data: {
          status: 'FAILED',
          error_code: 'STUCK_TIMEOUT',
          error_detail:
            'The report was not processed in time. Upload it again to retry.',
          processed_at: new Date(),
        },
      });
      return 'expired';
    }
    try {
      const outcome = await this.enqueueImport(
        { importId: item.id, domainId: item.domain_id, userId: item.user_id },
        { replaceFinished: true },
      );
      if (outcome !== 'ENQUEUED') return 'noop';
      if (item.status !== 'QUEUED') {
        await this.prisma.dmarc_report_imports.update({
          where: { id: item.id },
          data: { status: 'QUEUED', processing_started_at: null },
        });
      }
      return 'requeued';
    } catch (error) {
      this.logger.warn(
        `DMARC recovery could not enqueue importId=${item.id} (${error instanceof Error ? error.message : 'unknown error'})`,
      );
      return 'failed';
    }
  }

  async listImports(domainId: string, userId: string) {
    await this.assertDomain(domainId, userId);
    const imports = await this.prisma.dmarc_report_imports.findMany({
      where: { domain_id: domainId },
      orderBy: { received_at: 'desc' },
      take: 100,
      select: {
        id: true,
        status: true,
        original_name: true,
        source: true,
        error_code: true,
        error_detail: true,
        received_at: true,
        processed_at: true,
      },
    });
    return imports.map((item) => ({
      id: item.id,
      status: item.status,
      originalName: item.original_name,
      source: item.source,
      errorCode: item.error_code,
      errorDetail: item.error_detail,
      receivedAt: item.received_at,
      processedAt: item.processed_at,
    }));
  }

  async listReports(domainId: string, userId: string) {
    await this.assertDomain(domainId, userId);
    const reports = await this.prisma.dmarc_reports.findMany({
      where: { domain_id: domainId },
      orderBy: { begin_date: 'desc' },
      take: 100,
      include: { dmarc_report_records: true },
    });
    return reports.map((report) => ({
      id: report.id,
      orgName: report.org_name,
      reportId: report.report_id,
      beginDate: report.begin_date,
      endDate: report.end_date,
      publishedPolicy: report.published_policy,
      records: report.dmarc_report_records.map((record) => ({
        sourceIp: record.source_ip,
        messageCount: record.message_count,
        disposition: record.disposition,
        spfDomain: record.spf_domain,
        spfResult: record.spf_result,
        spfAligned: record.spf_aligned,
        dkimDomains: record.dkim_domains,
        dkimResult: record.dkim_result,
        dkimAligned: record.dkim_aligned,
        dmarcPass: record.dmarc_pass,
        providerHint: record.provider_hint,
      })),
    }));
  }

  /**
   * `finalAttempt` is false while the queue still has retries left for this
   * job. A transient failure then returns the import to QUEUED instead of
   * FAILED, so the UI never shows a failure for something that is about to be
   * retried. The default (true) is the terminal behaviour.
   */
  async processImport(
    importId: string,
    options: { finalAttempt?: boolean } = {},
  ) {
    const finalAttempt = options.finalAttempt ?? true;
    const importRow = await this.prisma.dmarc_report_imports.findUnique({
      where: { id: importId },
    });
    if (!importRow) return { outcome: 'NOT_FOUND' };
    if (importRow.status === 'PROCESSED' || importRow.status === 'DUPLICATE')
      return { outcome: 'ALREADY_PROCESSED' };

    // Queued inbound imports re-check the entitlement: cancellation stops continuous processing.
    // The stored report stays (retention applies); only the recurring processing is withheld.
    if (
      importRow.source === 'INBOUND_EMAIL' &&
      !(await this.isContinuousDmarcEntitled(importRow.domain_id))
    ) {
      await this.prisma.dmarc_report_imports.update({
        where: { id: importId },
        data: {
          status: 'FAILED',
          error_code: 'NOT_ENTITLED',
          error_detail: 'Continuous DMARC processing requires Protect.',
        },
      });
      return { outcome: 'SKIPPED_NOT_ENTITLED', permanent: true };
    }

    await this.prisma.dmarc_report_imports.update({
      where: { id: importId },
      data: { status: 'PROCESSING', processing_started_at: new Date() },
    });
    try {
      return await this.executeImportPipeline(importRow);
    } catch (error) {
      const unsafe = error instanceof UnsafeDmarcReportError;
      if (!unsafe && !finalAttempt) {
        await this.prisma.dmarc_report_imports.update({
          where: { id: importId },
          data: { status: 'QUEUED', processing_started_at: null },
        });
        this.logger.warn(
          `DMARC report processing hit a transient error; retry pending importId=${importId}`,
        );
        throw error;
      }
      const message =
        error instanceof Error ? error.message : 'DMARC report parsing failed.';
      await this.prisma.dmarc_report_imports.update({
        where: { id: importId },
        data: {
          status: 'FAILED',
          error_code: unsafe ? 'INVALID_REPORT' : 'PROCESSING_FAILED',
          error_detail: unsafe ? message : 'DMARC report processing failed.',
        },
      });
      this.logger.error(
        `DMARC report processing failed importId=${importId} code=${unsafe ? 'INVALID_REPORT' : 'PROCESSING_FAILED'}`,
      );
      if (unsafe) return { outcome: 'FAILED', permanent: true };
      throw error;
    }
  }

  /** Reads the stored raw report, parses it safely and checks it belongs to the managed domain. */
  private async loadParsedReport(
    importRow: { original_name: string; storage_key: string },
    domainName: string,
  ) {
    const raw = await this.storage.getObject(importRow.storage_key);
    if (!raw)
      throw new UnsafeDmarcReportError('Stored report content is unavailable.');

    const extracted = await this.parser.extractXmlBuffer(
      raw,
      importRow.original_name,
    );
    const parsed = this.parser.parseXml(extracted.xmlBuffer);

    const allMatchDomain =
      this.recordMatchesDomain(parsed.headerFromDomain, domainName) &&
      parsed.records.every((record) =>
        this.recordMatchesDomain(record.headerFrom, domainName),
      );
    if (!allMatchDomain) {
      throw new UnsafeDmarcReportError(
        'The report contains records for a domain that does not match this managed domain.',
      );
    }
    return parsed;
  }

  private async executeImportPipeline(importRow: {
    id: string;
    domain_id: string;
    original_name: string;
    storage_key: string;
  }) {
    const domain = await this.prisma.domains.findUnique({
      where: { id: importRow.domain_id },
      select: { id: true, name: true },
    });
    if (!domain)
      throw new BadRequestException('Managed domain no longer exists.');
    const parsed = await this.loadParsedReport(importRow, domain.name);

    // A previous attempt may have committed this import's report and then
    // failed in a later step (sender aggregation, readiness). That report is
    // not a duplicate of anything: resume after the persist step.
    const ownReport = await this.prisma.dmarc_reports.findUnique({
      where: { import_id: importRow.id },
      select: { id: true },
    });

    if (!ownReport) {
      const duplicateReport = await this.findDuplicateReport(
        domain.id,
        parsed,
        importRow.id,
      );
      if (duplicateReport) {
        await this.markImportDuplicate(importRow.id, duplicateReport.import_id);
        return { outcome: 'DUPLICATE' };
      }

      const ptrMap = await this.lookupReverseDnsForRecords(
        parsed.records.map((r) => r.sourceIp),
      );

      const persisted = await this.persistParsedReport(
        importRow.id,
        domain.id,
        parsed,
        ptrMap,
      );
      if (!persisted) {
        await this.markImportDuplicate(importRow.id, null);
        return { outcome: 'DUPLICATE' };
      }
    }

    await this.aggregateSenders(domain.id);
    await this.recalculateReadiness(domain.id, { persistSnapshot: true });
    await this.raiseSenderAlerts(domain.id, domain.name, importRow.id);
    await this.prisma.dmarc_report_imports.update({
      where: { id: importRow.id },
      data: {
        status: 'PROCESSED',
        processed_at: new Date(),
        error_code: null,
        error_detail: null,
      },
    });
    this.logger.log(
      `DMARC report processed importId=${importRow.id} domainId=${domain.id}`,
    );
    return { outcome: 'PROCESSED' };
  }

  async listSenders(domainId: string, userId: string) {
    await this.assertDomain(domainId, userId);
    const senders = await this.prisma.dmarc_senders.findMany({
      where: { domain_id: domainId },
      include: { dmarc_sender_decisions: true },
      orderBy: [{ failing_messages: 'desc' }, { total_messages: 'desc' }],
    });
    const records = await this.prisma.dmarc_report_records.findMany({
      where: { domain_id: domainId },
      select: {
        provider_hint: true,
        source_ip: true,
        reverse_dns: true,
        message_count: true,
        dmarc_pass: true,
        spf_result: true,
        dkim_result: true,
        spf_domain: true,
        dkim_domains: true,
        spf_aligned: true,
        dkim_aligned: true,
        disposition: true,
        dmarc_reports: { select: { end_date: true } },
      },
    });
    const detail = this.groupSenderRecords(records);
    return senders.map((sender) => {
      const status = sender.dmarc_sender_decisions?.status ?? 'UNREVIEWED';
      const group = sender.provider_key
        ? detail.get(sender.provider_key)
        : undefined;
      const stats = {
        total: group?.total ?? sender.total_messages,
        failing: group?.failing ?? sender.failing_messages,
        spfAligned: group?.spfAligned ?? 0,
        dkimAligned: group?.dkimAligned ?? 0,
      };
      return {
        id: sender.id,
        providerName: sender.provider_name,
        sourceIps: sender.source_ips,
        reverseDns: group ? [...group.hostnames].slice(0, 5) : [],
        messageCount: sender.total_messages,
        passingMessages: sender.passing_messages,
        failingMessages: sender.failing_messages,
        classification: sender.classification,
        spfPassCount: sender.spf_pass_count,
        dkimPassCount: sender.dkim_pass_count,
        dmarcPassCount: sender.dmarc_pass_count,
        spfAlignedCount: stats.spfAligned,
        dkimAlignedCount: stats.dkimAligned,
        receiverDecisions: group?.dispositions ?? {
          NONE: 0,
          QUARANTINE: 0,
          REJECT: 0,
        },
        evidence: sender.evidence,
        status,
        // Blocked (spoofing) senders must never be counted as legitimate.
        countsAsLegitimate: status !== 'BLOCKED',
        recommendation: recommendSenderAction({
          name: sender.provider_name,
          confidence: this.confidenceFor(sender.classification),
          status,
          totalMessages: stats.total,
          failingMessages: stats.failing,
          spfAlignedMessages: stats.spfAligned,
          dkimAlignedMessages: stats.dkimAligned,
        }),
        lastSeenAt: group?.lastSeen ?? sender.last_seen_at,
      };
    });
  }

  private confidenceFor(classification: string): SenderConfidence {
    if (classification === 'IDENTIFIED') return 'VERIFIED';
    return classification === 'UNVERIFIED' ? 'UNVERIFIED' : 'UNKNOWN';
  }

  async updateSenderDecision(
    domainId: string,
    senderId: string,
    userId: string,
    status: 'APPROVED' | 'BLOCKED' | 'IGNORED' | 'UNREVIEWED',
    reason?: string,
  ) {
    await this.assertDomain(domainId, userId, true);
    const sender = await this.prisma.dmarc_senders.findFirst({
      where: { id: senderId, domain_id: domainId },
    });
    if (!sender) throw new NotFoundException('Sender not found.');
    await this.prisma.dmarc_sender_decisions.upsert({
      where: { sender_id: senderId },
      create: {
        domain_id: domainId,
        sender_id: senderId,
        user_id: userId,
        status,
        reason: reason ?? null,
      },
      update: { status, reason: reason ?? null, updated_at: new Date() },
    });
    await this.recalculateReadiness(domainId, { persistSnapshot: true });
    return { senderId, status };
  }

  async getReadiness(domainId: string, userId: string) {
    await this.assertDomain(domainId, userId);
    return this.recalculateReadiness(domainId, { persistSnapshot: false });
  }

  private clampDays(days: number | undefined): number {
    const value = Number.isFinite(days) ? Math.trunc(days as number) : 30;
    return Math.min(Math.max(value, 1), 120);
  }

  /**
   * Domain-level aggregate statistics over reports that ended in the last
   * `days` days (default 30, max 120 = retention). Counts are in messages, not
   * report rows. Read-only; any workspace member (incl. VIEWER) may call it.
   */
  async getStats(domainId: string, userId: string, days?: number) {
    await this.assertDomain(domainId, userId);
    const windowDays = this.clampDays(days);
    const since = new Date(Date.now() - windowDays * 86_400_000);
    const rows = await this.prisma.$queryRaw<
      Array<{
        total: SqlCount;
        passing: SqlCount;
        spf_pass: SqlCount;
        dkim_pass: SqlCount;
        quarantined: SqlCount;
        rejected: SqlCount;
        reports: SqlCount;
      }>
    >(Prisma.sql`
      SELECT
        COALESCE(SUM(rec.message_count), 0) AS total,
        COALESCE(SUM(rec.message_count) FILTER (WHERE rec.dmarc_pass), 0) AS passing,
        COALESCE(SUM(rec.message_count) FILTER (WHERE rec.spf_result = 'PASS'), 0) AS spf_pass,
        COALESCE(SUM(rec.message_count) FILTER (WHERE rec.dkim_result = 'PASS'), 0) AS dkim_pass,
        COALESCE(SUM(rec.message_count) FILTER (WHERE rec.disposition = 'QUARANTINE'), 0) AS quarantined,
        COALESCE(SUM(rec.message_count) FILTER (WHERE rec.disposition = 'REJECT'), 0) AS rejected,
        COUNT(DISTINCT rep.id) AS reports
      FROM dmarc_report_records rec
      JOIN dmarc_reports rep ON rep.id = rec.report_id
      WHERE rec.domain_id = ${domainId} AND rep.end_date >= ${since}
    `);
    const row = rows[0];
    const total = Number(row?.total ?? 0);
    const passing = Number(row?.passing ?? 0);
    return {
      windowDays,
      since: since.toISOString(),
      reports: Number(row?.reports ?? 0),
      totalMessages: total,
      dmarcPassMessages: passing,
      dmarcFailMessages: total - passing,
      // null (not 0) when there is no data: "no data" is not "0% passing".
      dmarcPassRate:
        total > 0 ? Math.round((passing / total) * 1000) / 10 : null,
      spfPassMessages: Number(row?.spf_pass ?? 0),
      dkimPassMessages: Number(row?.dkim_pass ?? 0),
      quarantinedMessages: Number(row?.quarantined ?? 0),
      rejectedMessages: Number(row?.rejected ?? 0),
    };
  }

  /**
   * Daily DMARC volume/pass series (UTC days, attributed to the report's begin
   * date) for charts. Days without reports are omitted, not zero-filled.
   */
  async getTimeSeries(domainId: string, userId: string, days?: number) {
    await this.assertDomain(domainId, userId);
    const windowDays = this.clampDays(days);
    const since = new Date(Date.now() - windowDays * 86_400_000);
    const rows = await this.prisma.$queryRaw<
      Array<{
        day: Date;
        total: SqlCount;
        passing: SqlCount;
      }>
    >(Prisma.sql`
      SELECT
        date_trunc('day', rep.begin_date AT TIME ZONE 'UTC') AS day,
        COALESCE(SUM(rec.message_count), 0) AS total,
        COALESCE(SUM(rec.message_count) FILTER (WHERE rec.dmarc_pass), 0) AS passing
      FROM dmarc_report_records rec
      JOIN dmarc_reports rep ON rep.id = rec.report_id
      WHERE rec.domain_id = ${domainId} AND rep.end_date >= ${since}
      GROUP BY 1
      ORDER BY 1 ASC
    `);
    return {
      windowDays,
      points: rows.map((row) => {
        const total = Number(row.total ?? 0);
        const passing = Number(row.passing ?? 0);
        return {
          date: new Date(row.day).toISOString().slice(0, 10),
          totalMessages: total,
          dmarcPassMessages: passing,
          dmarcFailMessages: total - passing,
          dmarcPassRate:
            total > 0 ? Math.round((passing / total) * 1000) / 10 : null,
        };
      }),
    };
  }

  /**
   * Chart + table data for the analytics tab (feature 3.6). Windows are
   * restricted to 7, 30 or 90 days. Every UTC day in the window is returned
   * (zero-filled) so the chart axis is continuous; each day carries the failing
   * sources behind it for hover/click details.
   */
  async getAnalytics(domainId: string, userId: string, days?: number) {
    await this.assertDomain(domainId, userId);
    const windowDays = days ?? 30;
    if (![7, 30, 90].includes(windowDays)) {
      throw new BadRequestException('days must be 7, 30 or 90.');
    }
    const now = new Date();
    const todayUtc = Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate(),
    );
    const startUtc = todayUtc - (windowDays - 1) * 86_400_000;
    const since = new Date(startUtc);

    const rows = await this.prisma.$queryRaw<
      Array<{
        day: Date;
        source_ip: string;
        provider_hint: string | null;
        reverse_dns: string | null;
        spf_result: string;
        dkim_result: string;
        dmarc_pass: boolean;
        disposition: string;
        messages: SqlCount;
      }>
    >(Prisma.sql`
      SELECT
        date_trunc('day', rep.begin_date AT TIME ZONE 'UTC') AS day,
        host(rec.source_ip) AS source_ip,
        rec.provider_hint,
        rec.reverse_dns,
        rec.spf_result::text AS spf_result,
        rec.dkim_result::text AS dkim_result,
        rec.dmarc_pass,
        rec.disposition::text AS disposition,
        COALESCE(SUM(rec.message_count), 0) AS messages
      FROM dmarc_report_records rec
      JOIN dmarc_reports rep ON rep.id = rec.report_id
      WHERE rec.domain_id = ${domainId} AND rep.end_date >= ${since}
      GROUP BY 1, 2, 3, 4, 5, 6, 7, 8
    `);
    const decisions = await this.prisma.dmarc_senders.findMany({
      where: { domain_id: domainId },
      select: {
        provider_key: true,
        dmarc_sender_decisions: { select: { status: true } },
      },
    });
    const statusByKey = new Map<string, string>();
    for (const item of decisions) {
      if (item.provider_key) {
        statusByKey.set(
          item.provider_key,
          item.dmarc_sender_decisions?.status ?? 'UNREVIEWED',
        );
      }
    }

    type Bucket = {
      name: string;
      confidence: SenderConfidence;
      status: string;
      ips: Set<string>;
      hostnames: Set<string>;
      messages: number;
      failing: number;
      dispositions: { NONE: number; QUARANTINE: number; REJECT: number };
    };
    const sources = new Map<string, Bucket>();
    const dayMap = new Map<
      string,
      {
        total: number;
        pass: number;
        fail: number;
        unknown: number;
        blocked: number;
        failing: Map<string, number>;
      }
    >();
    for (let t = startUtc; t <= todayUtc; t += 86_400_000) {
      dayMap.set(new Date(t).toISOString().slice(0, 10), {
        total: 0,
        pass: 0,
        fail: 0,
        unknown: 0,
        blocked: 0,
        failing: new Map(),
      });
    }

    for (const row of rows) {
      this.accumulateAnalyticsRow(row, statusByKey, sources, dayMap);
    }

    const toSource = (bucket: Bucket) => ({
      name: bucket.name,
      classification: this.classificationFor(bucket.confidence),
      status: bucket.status,
      sourceIps: [...bucket.ips],
      reverseDns: [...bucket.hostnames],
      messages: bucket.messages,
      failingMessages: bucket.failing,
      receiverDecisions: bucket.dispositions,
    });
    const all = [...sources.values()];
    let total = 0;
    let pass = 0;
    const points = [...dayMap.entries()].map(([date, d]) => {
      total += d.total;
      pass += d.pass;
      return {
        date,
        totalMessages: d.total,
        dmarcPassMessages: d.pass,
        dmarcFailMessages: d.fail,
        unknownSenderMessages: d.unknown,
        blockedSenderMessages: d.blocked,
        dmarcPassRate:
          d.total > 0 ? Math.round((d.pass / d.total) * 1000) / 10 : null,
        topFailingSources: [...d.failing.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 5)
          .map(([name, messages]) => ({ name, messages })),
      };
    });
    return {
      windowDays,
      since: since.toISOString(),
      totals: {
        totalMessages: total,
        dmarcPassMessages: pass,
        dmarcFailMessages: total - pass,
        dmarcPassRate:
          total > 0 ? Math.round((pass / total) * 1000) / 10 : null,
      },
      points,
      failingSources: all
        .filter((b) => b.failing > 0)
        .sort((a, b) => b.failing - a.failing)
        .slice(0, 10)
        .map(toSource),
      unknownSenders: all
        .filter((b) => b.confidence === 'UNKNOWN' && b.status !== 'APPROVED')
        .sort((a, b) => b.messages - a.messages)
        .slice(0, 10)
        .map(toSource),
    };
  }

  /**
   * Live "is it set up?" check for the guided setup. Reads public DNS right now and reports
   * a stable state code plus when the first and latest daily summaries arrived.
   */
  async getLiveStatus(domainId: string, userId: string) {
    const domain = await this.assertDomain(domainId, userId);
    const address = await this.prisma.dmarc_reporting_addresses.findUnique({
      where: { domain_id: domainId },
      select: { reporting_address: true, active: true },
    });
    const reportingAddress = address?.active ? address.reporting_address : null;
    let record: string | null = null;
    let lookupFailed = false;
    try {
      record = await this.fetchCurrentDmarcRecord(domain.name);
    } catch {
      lookupFailed = true;
    }
    const live = evaluateDmarcLiveStatus({
      record,
      reportingAddress,
      lookupFailed,
    });
    const reports = await this.prisma.dmarc_report_imports.aggregate({
      where: { domain_id: domainId, status: 'PROCESSED' },
      _min: { received_at: true },
      _max: { received_at: true },
      _count: { _all: true },
    });
    return {
      domainId,
      state: live.state,
      currentPolicy: live.currentPolicy,
      includesReportingAddress: live.includesReportingAddress,
      reportingAddressExpected: reportingAddress !== null,
      reportsProcessed: reports._count._all,
      firstReportReceivedAt: reports._min.received_at?.toISOString() ?? null,
      lastReportReceivedAt: reports._max.received_at?.toISOString() ?? null,
      checkedAt: new Date().toISOString(),
    };
  }

  async getSetupHelper(
    domainId: string,
    userId: string,
    providerOverride?: string,
  ) {
    if (providerOverride !== undefined && !isDnsProviderId(providerOverride)) {
      throw new BadRequestException('Unknown DNS provider.');
    }
    const domain = await this.assertDomain(domainId, userId);
    // A GET must not write for read-only roles: only operators may generate
    // or refresh the reporting address; a VIEWER just sees the current state.
    const canWrite = await this.assertDomain(domainId, userId, true).then(
      () => true,
      (error: unknown) => {
        if (error instanceof ForbiddenException) return false;
        throw error;
      },
    );
    // Generating an inbound reporting address only makes sense with continuous processing (Protect);
    // on Free, inbound reports are ignored, so do not create an address that would never be used.
    const mayGenerateAddress =
      canWrite && (await this.isContinuousDmarcEntitled(domainId));
    const address = await this.getReportingAddress(
      domainId,
      userId,
      mayGenerateAddress,
    );
    const currentRecord = await this.fetchCurrentDmarcRecord(domain.name);
    const targetRua = address.reportingAddress
      ? `mailto:${address.reportingAddress}`
      : null;

    let { newRecord, malformedRecord, warning } =
      this.buildReplacementDmarcRecord(currentRecord, targetRua);
    let validation = validateDmarcRecordStrict(newRecord, targetRua);
    if (!validation.valid && currentRecord && !malformedRecord) {
      // The existing record passed the loose check but carries values we would
      // not republish (e.g. pct=abc). Offer a clean record instead.
      const fallback = this.buildReplacementDmarcRecord(null, targetRua);
      newRecord = fallback.newRecord;
      malformedRecord = true;
      warning = `Existing DMARC record has invalid values (${validation.errors.join(' ')}). Replaced with a clean record.`;
      validation = validateDmarcRecordStrict(newRecord, targetRua);
    }
    const authorization = await this.checkReportAuthorization(
      domain.name,
      address.reportingAddress,
    );

    const stored = await this.prisma.domains.findUnique({
      where: { id: domain.id },
      select: { dns_provider: true },
    });
    const detection = await detectProviderForDomain(this.prisma, {
      id: domain.id,
      dns_provider: stored?.dns_provider ?? null,
    });
    const selected = providerOverride ?? detection.providerId;
    const host = `_dmarc.${domain.name}`;
    return {
      guidance: {
        detected: detection.providerId,
        detectedLabel: detection.label,
        detectionSource: detection.source,
        selected,
        selectedLabel: getProviderLabel(selected),
        options: DNS_PROVIDER_OPTIONS,
        steps: buildVerificationInstructions(selected, {
          host,
          domain: domain.name,
          replaceExisting: currentRecord !== null,
        }),
      },
      inboundConfigured: address.inboundConfigured,
      recordType: 'TXT',
      host,
      reportingAddress: address.reportingAddress,
      currentRecord,
      newRecord,
      malformedRecord,
      warning,
      validation,
      // The UI only enables "Copy" when the generated record is valid.
      copyAllowed: validation.valid,
      reportingAddressIncluded: targetRua !== null && validation.valid,
      externalReportAuthorization: authorization,
      instructions: address.inboundConfigured
        ? 'Publish the replacement TXT record with your DNS provider. Sendora does not publish DNS changes automatically.'
        : 'Automatic inbound DMARC receiving is not configured. Preserve or publish a valid DMARC record below and upload aggregate reports manually.',
    };
  }

  /**
   * RFC 7489 section 7.1: when rua points at a different domain, receivers
   * look for `<your-domain>._report._dmarc.<reporting-domain>` TXT "v=DMARC1"
   * before sending reports. The operator publishes it (a wildcard works); we
   * report whether it resolves so missing reports are explainable.
   */
  private async checkReportAuthorization(
    domainName: string,
    reportingAddress: string | null,
  ): Promise<{ required: boolean; verified: boolean | null }> {
    const reportingDomain = reportingAddress?.split('@')[1]?.toLowerCase();
    if (!reportingDomain) return { required: false, verified: null };
    const mine = registrableDomain(domainName);
    if (mine && mine === registrableDomain(reportingDomain)) {
      return { required: false, verified: null };
    }
    try {
      const rows = await this.dnsResolver.resolveTxt(
        `${domainName}._report._dmarc.${reportingDomain}`,
      );
      return {
        required: true,
        verified: rows.some((row) =>
          /^v\s*=\s*dmarc1/i.test(row.join('').trim()),
        ),
      };
    } catch (error) {
      return {
        required: true,
        verified: isDnsNotFoundError(error) ? false : null,
      };
    }
  }

  private async fetchCurrentDmarcRecord(
    domainName: string,
  ): Promise<string | null> {
    try {
      const rows = await this.dnsResolver.resolveTxt(`_dmarc.${domainName}`);
      return (
        rows
          .map((row) => row.join(''))
          .find((record) => /^v\s*=\s*dmarc1/i.test(record.trim())) ?? null
      );
    } catch (error) {
      if (!isDnsNotFoundError(error)) throw error;
      return null;
    }
  }

  private buildReplacementDmarcRecord(
    currentRecord: string | null,
    targetRua: string | null,
  ): { newRecord: string; malformedRecord: boolean; warning: string | null } {
    const fallbackRecord = targetRua
      ? `v=DMARC1; p=none; rua=${targetRua}`
      : 'v=DMARC1; p=none';

    if (!currentRecord) {
      return {
        newRecord: fallbackRecord,
        malformedRecord: false,
        warning: null,
      };
    }

    const trimmed = currentRecord.trim();
    const validation = this.validateDmarcRecord(trimmed);
    if (!validation.valid) {
      return {
        newRecord: fallbackRecord,
        malformedRecord: true,
        warning: validation.warning,
      };
    }

    return {
      newRecord: targetRua
        ? this.appendRuaToValidRecord(trimmed, targetRua)
        : trimmed,
      malformedRecord: false,
      warning: null,
    };
  }

  /**
   * Admin: queue a reprocess of already-processed reports (one job per domain)
   * so they are re-parsed with the current identification rules. Domains that
   * already have a reprocess job waiting or running are skipped.
   */
  async requestReprocess(
    domainId?: string,
  ): Promise<{ domains: number; enqueued: number; alreadyQueued: number }> {
    const groups = await this.prisma.dmarc_report_imports.groupBy({
      by: ['domain_id'],
      where: {
        status: 'PROCESSED',
        ...(domainId ? { domain_id: domainId } : {}),
      },
      orderBy: { domain_id: 'asc' },
      take: 500,
    });
    const inFlight = new Set<string>();
    const jobs = await this.queue.getJobs(
      ['active', 'waiting', 'delayed', 'prioritized'],
      0,
      999,
    );
    for (const job of jobs) {
      const data = job?.data as { domainId?: string } | undefined;
      if (job?.name === DMARC_REPORT_JOBS.REPROCESS_DOMAIN && data?.domainId) {
        inFlight.add(data.domainId);
      }
    }
    const requestedBefore = new Date().toISOString();
    const toEnqueue = groups.filter((g) => !inFlight.has(g.domain_id));
    const alreadyQueued = groups.length - toEnqueue.length;
    await Promise.all(
      toEnqueue.map((g) =>
        this.enqueueReprocess(g.domain_id, requestedBefore, 0),
      ),
    );
    const enqueued = toEnqueue.length;
    return { domains: groups.length, enqueued, alreadyQueued };
  }

  private accumulateAnalyticsRow(
    row: {
      day: Date;
      source_ip: string;
      provider_hint: string | null;
      reverse_dns: string | null;
      spf_result: string;
      dkim_result: string;
      dmarc_pass: boolean;
      disposition: string;
      messages: SqlCount;
    },
    statusByKey: Map<string, string>,
    sources: Map<
      string,
      {
        name: string;
        confidence: SenderConfidence;
        status: string;
        ips: Set<string>;
        hostnames: Set<string>;
        messages: number;
        failing: number;
        dispositions: { NONE: number; QUARANTINE: number; REJECT: number };
      }
    >,
    dayMap: Map<
      string,
      {
        total: number;
        pass: number;
        fail: number;
        unknown: number;
        blocked: number;
        failing: Map<string, number>;
      }
    >,
  ) {
    const messages = Number(row.messages ?? 0);
    const identity = resolveSenderIdentity(row);
    const status = statusByKey.get(identity.key) ?? 'UNREVIEWED';
    const bucket = sources.get(identity.key) ?? {
      name: identity.name,
      confidence: identity.confidence,
      status,
      ips: new Set<string>(),
      hostnames: new Set<string>(),
      messages: 0,
      failing: 0,
      dispositions: { NONE: 0, QUARANTINE: 0, REJECT: 0 },
    };
    bucket.messages += messages;
    if (!row.dmarc_pass) bucket.failing += messages;
    if (bucket.ips.size < 5) bucket.ips.add(row.source_ip);
    if (row.reverse_dns && bucket.hostnames.size < 3) {
      bucket.hostnames.add(row.reverse_dns);
    }
    if (
      row.disposition === 'NONE' ||
      row.disposition === 'QUARANTINE' ||
      row.disposition === 'REJECT'
    ) {
      bucket.dispositions[row.disposition] += messages;
    }
    sources.set(identity.key, bucket);

    const dayKey = new Date(row.day).toISOString().slice(0, 10);
    const day = dayMap.get(dayKey);
    if (!day) return;
    day.total += messages;
    if (row.dmarc_pass) {
      day.pass += messages;
    } else {
      day.fail += messages;
      const label =
        identity.confidence === 'UNKNOWN'
          ? `${identity.name} (${row.source_ip})`
          : identity.name;
      day.failing.set(label, (day.failing.get(label) ?? 0) + messages);
    }
    if (status === 'BLOCKED') day.blocked += messages;
    else if (identity.confidence === 'UNKNOWN' && status !== 'APPROVED') {
      day.unknown += messages;
    }
  }

  private async enqueueReprocess(
    domainId: string,
    requestedBefore: string,
    batchNumber: number,
  ) {
    await this.queue.add(
      DMARC_REPORT_JOBS.REPROCESS_DOMAIN,
      buildJobPayload({
        idempotencyKey: `dmarc-reprocess:${domainId}:${requestedBefore}:${batchNumber}`,
        domainId,
        requestedBefore,
        batchNumber,
      }),
      {
        jobId: `dmarc-reprocess-${domainId}-${new Date(requestedBefore).getTime()}-${batchNumber}`,
        removeOnComplete: { count: 200 },
        removeOnFail: { count: 200 },
        attempts: 1,
      },
    );
  }

  /**
   * Re-parses up to DMARC_REPROCESS_BATCH_SIZE stored reports of one domain
   * with the current parser and identification rules.
   *
   * - Each report is replaced atomically; a report that can no longer be
   *   parsed (or whose file is gone) keeps its existing data.
   * - Imports are selected by processed_at < requestedBefore and stamped with
   *   processed_at = now afterwards, so a run is resumable and never loops.
   * - Sender aggregates and the readiness snapshot are rebuilt once at the end.
   *   Sender decisions follow their sender: if re-identification removes a
   *   sender key, its decision goes with it (reported as droppedDecisions).
   */
  async reprocessDomain(input: {
    domainId: string;
    requestedBefore: Date;
    batchNumber: number;
  }): Promise<{
    outcome: 'REPROCESSED' | 'NO_DOMAIN' | 'NOTHING_TO_DO';
    reprocessed: number;
    failedKept: number;
    transientErrors: number;
    droppedDecisions: number;
    remaining: number;
  }> {
    const empty = {
      reprocessed: 0,
      failedKept: 0,
      transientErrors: 0,
      droppedDecisions: 0,
      remaining: 0,
    };
    const domain = await this.prisma.domains.findFirst({
      where: { id: input.domainId, deleted_at: null },
      select: { id: true, name: true },
    });
    if (!domain) return { outcome: 'NO_DOMAIN', ...empty };

    const batchSize = Math.max(
      1,
      Math.min(
        Number(
          this.configService?.get<number>('DMARC_REPROCESS_BATCH_SIZE', 100),
        ) || 100,
        500,
      ),
    );
    const pending = {
      domain_id: domain.id,
      status: 'PROCESSED' as const,
      processed_at: { lt: input.requestedBefore },
    };
    const imports = await this.prisma.dmarc_report_imports.findMany({
      where: pending,
      orderBy: { processed_at: 'asc' },
      take: batchSize,
      select: { id: true, original_name: true, storage_key: true },
    });
    if (imports.length === 0)
      return { outcome: 'NOTHING_TO_DO' as const, ...empty };

    const decisionsBefore = await this.prisma.dmarc_sender_decisions.count({
      where: { domain_id: domain.id },
    });
    const reprocessOutcomes = await Promise.all(
      imports.map((item) =>
        this.reprocessSingleImport(item, domain.name, domain.id),
      ),
    );
    const reprocessed = reprocessOutcomes.filter(
      (o) => o === 'reprocessed',
    ).length;
    const failedKept = reprocessOutcomes.filter(
      (o) => o === 'failedKept',
    ).length;
    const transientErrors = reprocessOutcomes.filter(
      (o) => o === 'transient',
    ).length;

    let droppedDecisions = 0;
    if (reprocessed > 0) {
      await this.aggregateSenders(domain.id);
      await this.recalculateReadiness(domain.id, { persistSnapshot: true });
      const decisionsAfter = await this.prisma.dmarc_sender_decisions.count({
        where: { domain_id: domain.id },
      });
      droppedDecisions = Math.max(0, decisionsBefore - decisionsAfter);
    }
    const remaining = await this.prisma.dmarc_report_imports.count({
      where: pending,
    });
    // Chain the next batch only when this one made progress (never loops on
    // reports that fail transiently every time).
    if (remaining > 0 && reprocessed + failedKept > 0) {
      await this.enqueueReprocess(
        domain.id,
        input.requestedBefore.toISOString(),
        input.batchNumber + 1,
      );
    }
    return {
      outcome: 'REPROCESSED',
      reprocessed,
      failedKept,
      transientErrors,
      droppedDecisions,
      remaining,
    };
  }

  async purgeExpiredImports(
    batchSize = 500,
  ): Promise<{ deletedCount: number }> {
    const expired = await this.prisma.dmarc_report_imports.findMany({
      where: { expires_at: { lt: new Date() } },
      select: { id: true, storage_key: true, domain_id: true },
      take: Math.max(1, Math.min(batchSize, 5000)),
    });
    if (expired.length === 0) return { deletedCount: 0 };

    // Only rows whose stored object was actually deleted are removed from the
    // database; a failed storage delete keeps the row so the next purge retries
    // it instead of orphaning the stored report.
    const settled = await Promise.allSettled(
      expired.map((item) => this.storage.deleteObject(item.storage_key)),
    );
    const deletable = expired.filter(
      (_, i) => settled[i].status === 'fulfilled',
    );
    const failedCount = expired.length - deletable.length;
    if (failedCount > 0) {
      this.logger.warn(
        `DMARC purge: ${failedCount} stored report(s) could not be deleted; their rows are kept for retry`,
      );
    }
    if (deletable.length === 0) return { deletedCount: 0 };
    await this.prisma.dmarc_report_imports.deleteMany({
      where: { id: { in: deletable.map((item) => item.id) } },
    });
    // Sender aggregates are derived from report records. Cascade-deleted
    // records must not leave stale per-sender totals (or whole senders) behind.
    const affectedDomains = [
      ...new Set(deletable.map((item) => item.domain_id)),
    ];
    await Promise.all(
      affectedDomains.map((domainId) => this.aggregateSenders(domainId)),
    );
    return { deletedCount: deletable.length };
  }

  private async reprocessSingleImport(
    item: { id: string; original_name: string; storage_key: string },
    domainName: string,
    domainId: string,
  ): Promise<'reprocessed' | 'failedKept' | 'transient'> {
    let outcome: 'reprocessed' | 'failedKept' = 'failedKept';
    try {
      const parsed = await this.loadParsedReport(item, domainName);
      const ptrMap = await this.lookupReverseDnsForRecords(
        parsed.records.map((r) => r.sourceIp),
      );
      const replaced = await this.persistParsedReport(
        item.id,
        domainId,
        parsed,
        ptrMap,
        { replaceExisting: true },
      );
      if (replaced) outcome = 'reprocessed';
    } catch (error) {
      if (!(error instanceof UnsafeDmarcReportError)) {
        this.logger.warn(
          `DMARC reprocess skipped importId=${item.id} (transient error)`,
        );
        return 'transient'; // left untouched; picked up by a later run
      }
    }
    await this.prisma.dmarc_report_imports.update({
      where: { id: item.id },
      data: { processed_at: new Date() },
    });
    return outcome;
  }

  private classificationFor(
    confidence: SenderConfidence,
  ): 'IDENTIFIED' | 'UNVERIFIED' | 'UNKNOWN' {
    if (confidence === 'VERIFIED') return 'IDENTIFIED';
    return confidence === 'UNVERIFIED' ? 'UNVERIFIED' : 'UNKNOWN';
  }

  /**
   * Rebuilds the per-domain sender aggregates from the raw records.
   *
   * Concurrency: the worker runs imports with concurrency 2, so two jobs for
   * the same domain can aggregate at once. Totals are recomputed from the
   * records (not incremented), so the only hazard is a stale read overwriting a
   * fresher write and delete/upsert interleaving. We therefore run the
   * read + delete + upserts in ONE transaction guarded by a transaction-scoped
   * advisory lock keyed on the domain: concurrent aggregations for the same
   * domain serialise (the second re-reads after the first commits), different
   * domains do not block each other, and the lock is released automatically on
   * commit/rollback. No schema change or new constraint is required.
   */
  private async aggregateSenders(domainId: string) {
    await this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'dmarc_senders:' + domainId}))`;
        await this.aggregateSendersLocked(tx, domainId);
      },
      { timeout: 60_000 },
    );
  }

  private async aggregateSendersLocked(
    tx: Prisma.TransactionClient,
    domainId: string,
  ) {
    const records = await tx.dmarc_report_records.findMany({
      where: { domain_id: domainId },
      select: {
        provider_hint: true,
        source_ip: true,
        reverse_dns: true,
        message_count: true,
        dmarc_pass: true,
        spf_result: true,
        dkim_result: true,
        spf_domain: true,
        dkim_domains: true,
        spf_aligned: true,
        dkim_aligned: true,
        disposition: true,
        dmarc_reports: { select: { end_date: true } },
      },
    });
    const grouped = this.groupSenderRecords(records);
    // Senders with no remaining supporting records (e.g. after the 120-day
    // retention purge) are removed together with their decisions.
    await tx.dmarc_senders.deleteMany({
      where: {
        domain_id: domainId,
        provider_key: { notIn: [...grouped.keys()] },
      },
    });
    // Sequential: statements on one transaction connection cannot overlap.
    for (const [key, value] of grouped.entries()) {
      await tx.dmarc_senders.upsert({
        where: {
          domain_id_provider_key: { domain_id: domainId, provider_key: key },
        },
        create: {
          domain_id: domainId,
          provider_key: key,
          provider_name: value.name,
          source_ips: [...value.ips],
          classification: this.classificationFor(value.confidence),
          total_messages: value.total,
          passing_messages: value.passing,
          failing_messages: value.failing,
          spf_pass_count: value.spf,
          dkim_pass_count: value.dkim,
          dmarc_pass_count: value.dmarc,
          evidence: { sources: [...value.evidence] },
        },
        update: {
          provider_name: value.name,
          source_ips: [...value.ips],
          classification: this.classificationFor(value.confidence),
          total_messages: value.total,
          passing_messages: value.passing,
          failing_messages: value.failing,
          spf_pass_count: value.spf,
          dkim_pass_count: value.dkim,
          dmarc_pass_count: value.dmarc,
          evidence: { sources: [...value.evidence] },
          last_seen_at: value.lastSeen ?? new Date(),
        },
      });
    }
  }

  private groupSenderRecords(
    records: Array<{
      provider_hint: string | null;
      source_ip: string;
      message_count: number;
      dmarc_pass: boolean;
      spf_result: string;
      dkim_result: string;
      spf_domain: string | null;
      dkim_domains: unknown;
      reverse_dns?: string | null;
      spf_aligned?: boolean;
      dkim_aligned?: boolean;
      disposition?: string;
      dmarc_reports?: { end_date: Date } | null;
    }>,
  ) {
    const grouped = new Map<
      string,
      {
        name: string;
        confidence: SenderConfidence;
        ips: Set<string>;
        hostnames: Set<string>;
        evidence: Set<string>;
        total: number;
        passing: number;
        failing: number;
        spf: number;
        dkim: number;
        dmarc: number;
        spfAligned: number;
        dkimAligned: number;
        dispositions: { NONE: number; QUARANTINE: number; REJECT: number };
        lastSeen: Date | null;
      }
    >();
    for (const record of records) {
      const identity = resolveSenderIdentity(record);
      const current = grouped.get(identity.key) ?? {
        name: identity.name,
        confidence: identity.confidence,
        ips: new Set<string>(),
        hostnames: new Set<string>(),
        evidence: new Set<string>(),
        total: 0,
        passing: 0,
        failing: 0,
        spf: 0,
        dkim: 0,
        dmarc: 0,
        spfAligned: 0,
        dkimAligned: 0,
        dispositions: { NONE: 0, QUARANTINE: 0, REJECT: 0 },
        lastSeen: null as Date | null,
      };
      this.applyRecordToSenderGroup(current, record);
      grouped.set(identity.key, current);
    }
    return grouped;
  }

  private applyRecordToSenderGroup(
    current: {
      ips: Set<string>;
      hostnames: Set<string>;
      evidence: Set<string>;
      total: number;
      passing: number;
      failing: number;
      spf: number;
      dkim: number;
      dmarc: number;
      spfAligned: number;
      dkimAligned: number;
      dispositions: { NONE: number; QUARANTINE: number; REJECT: number };
      lastSeen: Date | null;
    },
    record: {
      source_ip: string;
      message_count: number;
      dmarc_pass: boolean;
      spf_result: string;
      dkim_result: string;
      spf_domain: string | null;
      dkim_domains: unknown;
      reverse_dns?: string | null;
      spf_aligned?: boolean;
      dkim_aligned?: boolean;
      disposition?: string;
      dmarc_reports?: { end_date: Date } | null;
    },
  ) {
    current.ips.add(record.source_ip);
    if (record.reverse_dns) current.hostnames.add(record.reverse_dns);
    current.total += record.message_count;
    if (record.dmarc_pass) {
      current.passing += record.message_count;
      current.dmarc += record.message_count;
    } else {
      current.failing += record.message_count;
    }
    if (record.spf_result === 'PASS') current.spf += record.message_count;
    if (record.dkim_result === 'PASS') current.dkim += record.message_count;
    if (record.spf_aligned) current.spfAligned += record.message_count;
    if (record.dkim_aligned) current.dkimAligned += record.message_count;
    if (
      record.disposition === 'NONE' ||
      record.disposition === 'QUARANTINE' ||
      record.disposition === 'REJECT'
    ) {
      current.dispositions[record.disposition] += record.message_count;
    }
    const seen = record.dmarc_reports?.end_date ?? null;
    if (seen && (!current.lastSeen || seen > current.lastSeen)) {
      current.lastSeen = seen;
    }
    if (record.spf_domain) current.evidence.add(`SPF: ${record.spf_domain}`);
    const dkimDomains = Array.isArray(record.dkim_domains)
      ? (record.dkim_domains as string[])
      : [];
    for (const d of dkimDomains) {
      current.evidence.add(`DKIM: ${d}`);
    }
  }

  private async recalculateReadiness(
    domainId: string,
    options: { persistSnapshot?: boolean } = {},
  ) {
    const reports = await this.prisma.dmarc_reports.findMany({
      where: { domain_id: domainId },
      select: { begin_date: true, end_date: true },
      orderBy: { begin_date: 'asc' },
    });
    const allSenders = await this.prisma.dmarc_senders.findMany({
      where: { domain_id: domainId },
      include: { dmarc_sender_decisions: true },
    });
    const domain = await this.prisma.domains.findUnique({
      where: { id: domainId },
      select: { name: true },
    });
    const currentPolicy = await this.fetchCurrentDmarcPolicy(
      domain?.name ?? null,
      domainId,
    );
    const { coverageStart, coverageEnd, coverageDays } =
      this.computeCoverageWindow(reports);

    // Readiness is judged on RECENT traffic only. All-time sender totals would
    // let one failure from months ago block enforcement until retention purges
    // it. Senders with no records in the window are "outdated": they are not
    // counted and cannot block.
    const recentCutoff = new Date(
      Date.now() - DMARC_READINESS_RECENT_DAYS * 86_400_000,
    );
    const recentRecords = await this.prisma.dmarc_report_records.findMany({
      where: {
        domain_id: domainId,
        dmarc_reports: { end_date: { gte: recentCutoff } },
      },
      select: {
        provider_hint: true,
        source_ip: true,
        message_count: true,
        dmarc_pass: true,
        spf_result: true,
        dkim_result: true,
        spf_domain: true,
        dkim_domains: true,
        reverse_dns: true,
        spf_aligned: true,
        dkim_aligned: true,
        disposition: true,
      },
    });
    const recentBySender = this.groupSenderRecords(recentRecords);
    const senders = allSenders.flatMap((sender) => {
      const recent = sender.provider_key
        ? recentBySender.get(sender.provider_key)
        : undefined;
      if (!recent) return [];
      return [
        {
          ...sender,
          total_messages: recent.total,
          passing_messages: recent.passing,
          failing_messages: recent.failing,
          dmarc_pass_count: recent.dmarc,
          recommendation: recommendSenderAction({
            name: sender.provider_name,
            confidence: recent.confidence,
            status: sender.dmarc_sender_decisions?.status ?? 'UNREVIEWED',
            totalMessages: recent.total,
            failingMessages: recent.failing,
            spfAlignedMessages: recent.spfAligned,
            dkimAlignedMessages: recent.dkimAligned,
          }),
        },
      ];
    });
    const outdatedSenders = allSenders.length - senders.length;

    const nonBlockedSenders = senders.filter(
      (s) => s.dmarc_sender_decisions?.status !== 'BLOCKED',
    );
    const blockedCount = senders.length - nonBlockedSenders.length;

    const passing = nonBlockedSenders.filter(
      (sender) =>
        sender.failing_messages === 0 &&
        sender.passing_messages > 0 &&
        sender.dmarc_pass_count > 0,
    ).length;
    const failingNonBlocked = nonBlockedSenders.filter(
      (sender) => sender.failing_messages > 0 || sender.dmarc_pass_count === 0,
    );
    const unknownNonBlocked = nonBlockedSenders.filter(
      (sender) =>
        sender.classification === 'UNKNOWN' ||
        sender.classification === 'UNVERIFIED',
    );
    // Informational only: an undecided sender that authenticates cleanly must
    // not hold up enforcement. Failing senders are already blockers above.
    const unresolvedDecisions = senders.filter(
      (sender) =>
        !sender.dmarc_sender_decisions ||
        sender.dmarc_sender_decisions.status === 'UNREVIEWED',
    );
    const ignoredUnauthenticated = nonBlockedSenders.filter(
      (sender) =>
        sender.dmarc_sender_decisions?.status === 'IGNORED' &&
        (sender.failing_messages > 0 ||
          sender.dmarc_pass_count === 0 ||
          sender.classification === 'UNKNOWN'),
    );

    const actionableSenders = this.buildActionableSenders(
      failingNonBlocked,
      ignoredUnauthenticated,
    );

    const minMessages = this.minReadinessMessages();
    const status = this.resolveReadinessStatus({
      coverageDays,
      meaningfulMessageCount: senders.reduce(
        (sum, sender) => sum + (sender.total_messages ?? 0),
        0,
      ),
      nonBlockedCount: nonBlockedSenders.length,
      hasBlockers: actionableSenders.length > 0,
      currentPolicy,
    });
    const recommendedNextPolicy = this.resolveRecommendedNextPolicy(
      status,
      currentPolicy,
    );

    const identifiedSenders = nonBlockedSenders.filter(
      (s) => s.classification === 'IDENTIFIED',
    ).length;

    const requirements = [
      {
        key: 'coverage',
        label: `At least ${DMARC_READINESS_MIN_COVERAGE_DAYS} days of report data`,
        met: coverageDays >= DMARC_READINESS_MIN_COVERAGE_DAYS,
        detail: `${coverageDays} day(s) of reports received.`,
      },
      {
        key: 'volume',
        label: `At least ${minMessages} messages reported in the last ${DMARC_READINESS_RECENT_DAYS} days`,
        met:
          senders.reduce(
            (sum, sender) => sum + (sender.total_messages ?? 0),
            0,
          ) >= minMessages,
        detail: null as string | null,
      },
      {
        key: 'senders',
        label: 'Every legitimate sender passes DMARC',
        met: actionableSenders.length === 0 && nonBlockedSenders.length > 0,
        detail:
          actionableSenders.length > 0
            ? `${actionableSenders.length} sender(s) need fixing first.`
            : null,
      },
    ];
    const nextSteps = this.buildNextSteps(
      status,
      currentPolicy,
      recommendedNextPolicy,
      actionableSenders.length,
    );

    const details = {
      requirements,
      nextSteps,
      coverageDays,
      fixSendersFirst: actionableSenders.length,
      blockedSenders: blockedCount,
      unresolvedDecisions: unresolvedDecisions.length,
      outdatedSenders,
      recentWindowDays: DMARC_READINESS_RECENT_DAYS,
      ignoredUnauthenticatedSenders: ignoredUnauthenticated.length,
      recommendedNextPolicy,
      actionableSenders,
    };

    if (options.persistSnapshot) {
      // A failed lookup must not block the snapshot: it only means no alert this time.
      let previous: { status: ReadinessStatus } | null | undefined;
      try {
        previous = await this.prisma.dmarc_readiness_snapshots.findFirst({
          where: { domain_id: domainId },
          orderBy: { computed_at: 'desc' },
          select: { status: true },
        });
      } catch {
        previous = undefined;
      }
      const snapshot = await this.prisma.dmarc_readiness_snapshots.create({
        data: {
          domain_id: domainId,
          status,
          coverage_start: coverageStart,
          coverage_end: coverageEnd,
          identified_senders: identifiedSenders,
          passing_senders: passing,
          failing_senders: failingNonBlocked.length,
          unknown_senders: unknownNonBlocked.length,
          details,
        },
      });
      if (
        previous !== undefined &&
        shouldAlertReadiness(previous?.status ?? null, status, currentPolicy)
      ) {
        await this.raiseReadinessAlert(
          domainId,
          domain?.name ?? null,
          snapshot.id,
          status as 'READY_FOR_QUARANTINE' | 'READY_FOR_REJECT',
          {
            passing,
            failing: failingNonBlocked.length,
            unknown: unknownNonBlocked.length,
          },
        );
      }
    }

    return {
      status,
      currentPolicy,
      coverageStart,
      coverageEnd,
      coverageDays,
      identifiedSenders,
      passingSenders: passing,
      failingSenders: failingNonBlocked.length,
      unknownSenders: unknownNonBlocked.length,
      fixSendersFirst: actionableSenders.length,
      blockedSenders: blockedCount,
      unresolvedDecisions: unresolvedDecisions.length,
      outdatedSenders,
      recentWindowDays: DMARC_READINESS_RECENT_DAYS,
      recommendedNextPolicy,
      requirements,
      nextSteps,
      actionableSenders,
    };
  }

  private buildNextSteps(
    status: string,
    currentPolicy: string,
    next: 'quarantine' | 'reject' | null,
    blockerCount: number,
  ): string[] {
    switch (status) {
      case 'INSUFFICIENT_DATA':
        return currentPolicy === 'unknown'
          ? [
              'We could not read your DMARC record. Retry once DNS is reachable.',
            ]
          : [
              `Keep p=${currentPolicy} and keep collecting reports; at least ${DMARC_READINESS_MIN_COVERAGE_DAYS} days of data are needed before moving to enforcement.`,
            ];
      case 'ACTION_REQUIRED':
        return [
          `Fix ${blockerCount} failing sender(s) (or mark real spoofing as "Not mine") before moving from p=${currentPolicy} to p=${next ?? 'quarantine'}.`,
          'Re-check after the next day of reports arrives.',
        ];
      case 'READY_FOR_QUARANTINE':
        return [
          'All legitimate senders pass. Move to p=quarantine (consider pct=25 first, then raise to 100).',
          'Watch reports for a week before moving to p=reject.',
        ];
      default:
        return [
          'All legitimate senders pass. You can move to p=reject once quarantine has run cleanly.',
        ];
    }
  }

  private async fetchCurrentDmarcPolicy(
    domainName: string | null,
    domainId: string,
  ): Promise<string> {
    if (!domainName) return 'none';
    try {
      const rows = await this.dnsResolver.resolveTxt(`_dmarc.${domainName}`);
      const record = rows
        .map((row) => row.join(''))
        .find((item) => /^v\s*=\s*dmarc1/i.test(item.trim()));
      return record
        ? (this.parseDmarcTags(record).p?.toLowerCase() ?? 'none')
        : 'none';
    } catch (error) {
      if (!isDnsNotFoundError(error)) {
        this.logger.warn(
          `Could not retrieve DMARC policy for readiness domainId=${domainId}`,
        );
        return 'unknown';
      }
      return 'none';
    }
  }

  private computeCoverageWindow(
    reports: Array<{ begin_date: Date; end_date: Date }>,
  ): {
    coverageStart: Date | null;
    coverageEnd: Date | null;
    coverageDays: number;
  } {
    const coverageStart = reports[0]?.begin_date ?? null;
    const coverageEnd = reports.at(-1)?.end_date ?? null;
    const distinctUtcDays = new Set<string>();
    for (const report of reports) {
      const startDay = Date.UTC(
        report.begin_date.getUTCFullYear(),
        report.begin_date.getUTCMonth(),
        report.begin_date.getUTCDate(),
      );
      const endDate = new Date(
        Math.max(startDay, report.end_date.getTime() - 1),
      );
      const endDay = Date.UTC(
        endDate.getUTCFullYear(),
        endDate.getUTCMonth(),
        endDate.getUTCDate(),
      );
      for (let day = startDay; day <= endDay; day += 86_400_000) {
        distinctUtcDays.add(new Date(day).toISOString().slice(0, 10));
      }
    }
    return { coverageStart, coverageEnd, coverageDays: distinctUtcDays.size };
  }

  private buildActionableSenders(
    failingNonBlocked: Array<{
      id: string;
      provider_name: string;
      failing_messages: number;
      recommendation?: string;
      dmarc_sender_decisions: { status: string } | null;
    }>,
    ignoredUnauthenticated: Array<{
      id: string;
      provider_name: string;
      failing_messages: number;
      recommendation?: string;
    }>,
  ) {
    const actionableMap = new Map<
      string,
      {
        id: string;
        providerName: string;
        status: string;
        failingMessages: number;
        reason: string;
        recommendation: string | null;
      }
    >();
    for (const s of failingNonBlocked) {
      actionableMap.set(s.id, {
        id: s.id,
        providerName: s.provider_name,
        status: s.dmarc_sender_decisions?.status ?? 'UNREVIEWED',
        failingMessages: s.failing_messages,
        reason:
          s.failing_messages > 0
            ? `${s.failing_messages} failing message(s) — fix SPF/DKIM alignment or mark as spoofing (BLOCKED).`
            : 'No DMARC-passing messages observed yet.',
        recommendation: s.recommendation ?? null,
      });
    }
    for (const s of ignoredUnauthenticated) {
      actionableMap.set(s.id, {
        id: s.id,
        providerName: s.provider_name,
        status: 'IGNORED',
        failingMessages: s.failing_messages,
        reason:
          'Ignored sender is not passing DMARC authentication; resolve or block before enforcing.',
        recommendation: s.recommendation ?? null,
      });
    }
    return [...actionableMap.values()];
  }

  private resolveReadinessStatus(input: {
    coverageDays: number;
    meaningfulMessageCount: number;
    nonBlockedCount: number;
    hasBlockers: boolean;
    currentPolicy: string;
  }):
    | 'INSUFFICIENT_DATA'
    | 'ACTION_REQUIRED'
    | 'READY_FOR_QUARANTINE'
    | 'READY_FOR_REJECT' {
    if (input.currentPolicy === 'unknown') {
      return 'INSUFFICIENT_DATA';
    }
    if (
      input.coverageDays < DMARC_READINESS_MIN_COVERAGE_DAYS ||
      input.meaningfulMessageCount < this.minReadinessMessages() ||
      input.nonBlockedCount === 0
    ) {
      return 'INSUFFICIENT_DATA';
    }
    if (input.hasBlockers) {
      return 'ACTION_REQUIRED';
    }
    if (
      input.currentPolicy === 'reject' ||
      input.currentPolicy === 'quarantine'
    ) {
      return 'READY_FOR_REJECT';
    }
    return 'READY_FOR_QUARANTINE';
  }

  private resolveRecommendedNextPolicy(
    status:
      | 'INSUFFICIENT_DATA'
      | 'ACTION_REQUIRED'
      | 'READY_FOR_QUARANTINE'
      | 'READY_FOR_REJECT',
    currentPolicy: string,
  ): 'quarantine' | 'reject' | null {
    if (currentPolicy === 'unknown') return null;
    if (status === 'READY_FOR_REJECT') return 'reject';
    if (status === 'READY_FOR_QUARANTINE') return 'quarantine';
    return currentPolicy === 'none' ? 'quarantine' : 'reject';
  }

  private async findDuplicateReport(
    domainId: string,
    parsed: {
      xmlSha256: string;
      reportId: string;
      beginDate: Date;
      endDate: Date;
    },
    excludeImportId: string,
  ) {
    return this.prisma.dmarc_reports.findFirst({
      where: {
        domain_id: domainId,
        import_id: { not: excludeImportId },
        OR: [
          { report_xml_sha256: parsed.xmlSha256 },
          {
            report_id: parsed.reportId,
            begin_date: parsed.beginDate,
            end_date: parsed.endDate,
          },
        ],
      },
      select: { id: true, import_id: true },
    });
  }

  private async markImportDuplicate(
    importId: string,
    duplicateOfId: string | null,
  ) {
    await this.prisma.dmarc_report_imports.update({
      where: { id: importId },
      data: {
        status: 'DUPLICATE',
        ...(duplicateOfId ? { duplicate_of_id: duplicateOfId } : {}),
        processed_at: new Date(),
        error_code: null,
        error_detail: null,
      },
    });
  }

  private async persistParsedReport(
    importId: string,
    domainId: string,
    parsed: Awaited<ReturnType<DmarcReportParserService['parseXml']>>,
    ptrMap: Map<string, string | null>,
    options: { replaceExisting?: boolean } = {},
  ): Promise<boolean> {
    try {
      await this.prisma.$transaction(async (tx) => {
        // Reprocessing swaps the old report for the re-parsed one atomically:
        // if anything below fails the transaction rolls back and the existing
        // data is left exactly as it was.
        if (options.replaceExisting) {
          await tx.dmarc_reports.deleteMany({ where: { import_id: importId } });
        }
        const report = await tx.dmarc_reports.create({
          data: {
            import_id: importId,
            domain_id: domainId,
            org_name: parsed.orgName,
            report_id: parsed.reportId,
            begin_date: parsed.beginDate,
            end_date: parsed.endDate,
            published_policy: parsed.publishedPolicy as Prisma.JsonObject,
            header_from_domain: parsed.headerFromDomain,
            report_xml_sha256: parsed.xmlSha256,
          },
        });
        await tx.dmarc_report_records.createMany({
          data: parsed.records.map((record) => {
            const ptr = ptrMap.get(record.sourceIp) ?? null;
            // Only the parser's authenticated-identifier hint is stored as the
            // provider. PTR is kept in reverse_dns and can only yield an
            // "unverified" label at grouping time (the IP owner controls PTR).
            const providerHint = record.providerHint;
            return {
              report_id: report.id,
              domain_id: domainId,
              source_ip: record.sourceIp,
              message_count: record.messageCount,
              disposition: record.disposition,
              spf_domain: record.spfDomain,
              spf_result: record.spfResult,
              spf_aligned: record.spfAligned,
              dkim_domains: record.dkimDomains,
              dkim_result: record.dkimResult,
              dkim_aligned: record.dkimAligned,
              dmarc_pass: record.dmarcPass,
              envelope_from: record.envelopeFrom,
              header_from: record.headerFrom,
              reverse_dns: ptr,
              provider_hint: providerHint,
            };
          }),
        });
      });
      return true;
    } catch (txError) {
      if (
        txError instanceof Prisma.PrismaClientKnownRequestError &&
        txError.code === 'P2002'
      ) {
        return false;
      }
      throw txError;
    }
  }

  private appendRuaToValidRecord(trimmed: string, targetRua: string): string {
    const parts = trimmed
      .split(';')
      .map((p) => p.trim())
      .filter(Boolean);
    let ruaUpdated = false;
    const rebuilt = parts.map((part) => {
      const eqIdx = part.indexOf('=');
      if (eqIdx <= 0) return part;
      if (part.slice(0, eqIdx).trim().toLowerCase() !== 'rua') return part;
      ruaUpdated = true;
      const existing = part
        .slice(eqIdx + 1)
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
      const alreadyPresent = existing.some(
        (item) => item.toLowerCase() === targetRua.toLowerCase(),
      );
      if (!alreadyPresent) existing.push(targetRua);
      return `rua=${existing.join(',')}`;
    });
    if (!ruaUpdated) rebuilt.push(`rua=${targetRua}`);
    return rebuilt.join('; ');
  }

  private async lookupReverseDnsForRecords(
    sourceIps: string[],
  ): Promise<Map<string, string | null>> {
    const result = new Map<string, string | null>();
    if (!this.dnsResolver.resolvePtr) return result;

    const uniquePublicIps = [...new Set(sourceIps)]
      .filter((ip) => !isPrivateOrReservedIp(ip))
      .slice(0, MAX_PTR_LOOKUPS_PER_IMPORT);

    await Promise.all(
      uniquePublicIps.map(async (ip) => {
        try {
          const ptrs = await this.dnsResolver.resolvePtr!(ip, PTR_TIMEOUT_MS);
          result.set(ip, ptrs[0]?.replace(/\.$/, '').toLowerCase() ?? null);
        } catch {
          result.set(ip, null);
        }
      }),
    );

    return result;
  }

  private validateDmarcRecord(record: string): {
    valid: boolean;
    warning: string | null;
  } {
    const parts = record
      .split(';')
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length === 0 || !/^v\s*=\s*dmarc1$/i.test(parts[0])) {
      return {
        valid: false,
        warning:
          'Existing DMARC record is malformed (must start with v=DMARC1). Replaced with a clean record.',
      };
    }
    const seen = new Set<string>();
    let policy: string | null = null;
    for (const part of parts) {
      const eq = part.indexOf('=');
      if (eq <= 0) {
        return {
          valid: false,
          warning:
            'Existing DMARC record has invalid tag syntax. Replaced with a clean record.',
        };
      }
      const key = part.slice(0, eq).trim().toLowerCase();
      const val = part.slice(eq + 1).trim();
      if (seen.has(key)) {
        return {
          valid: false,
          warning: `Existing DMARC record has duplicate "${key}=" tag. Replaced with a clean record.`,
        };
      }
      seen.add(key);
      if (key === 'p') {
        policy = val.toLowerCase();
      }
    }
    if (!policy || !['none', 'quarantine', 'reject'].includes(policy)) {
      return {
        valid: false,
        warning:
          'Existing DMARC record is missing a valid policy (p=none|quarantine|reject). Replaced with a clean record.',
      };
    }
    return { valid: true, warning: null };
  }

  private isSupportedUpload(file: UploadedReportFile): boolean {
    const ext = file.originalname.toLowerCase();
    if (/\.(xml|gz|zip|eml)$/.test(ext)) return true;
    const head = file.buffer.subarray(0, 1024);
    if (head.subarray(0, 2).equals(Buffer.from([0x1f, 0x8b]))) return true;
    if (head.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])))
      return true;
    const text = head.toString('utf8');
    return text.includes('<feedback') || text.startsWith('From ');
  }

  private recordMatchesDomain(
    headerFrom: string,
    managedDomain: string,
  ): boolean {
    const lowerHeader = headerFrom.toLowerCase();
    const lowerManaged = managedDomain.toLowerCase();
    if (lowerHeader === lowerManaged) return true;
    // Sub/parent-domain matches only count when the shorter name is a real
    // registrable domain, never a bare public suffix such as "co.uk" or "com".
    if (
      lowerHeader.endsWith(`.${lowerManaged}`) &&
      registrableDomain(lowerManaged)
    )
      return true;
    if (
      lowerManaged.endsWith(`.${lowerHeader}`) &&
      registrableDomain(lowerHeader)
    )
      return true;
    const headerRoot = registrableDomain(lowerHeader);
    const managedRoot = registrableDomain(lowerManaged);
    return Boolean(headerRoot && managedRoot && headerRoot === managedRoot);
  }

  private parseDmarcTags(record: string): Record<string, string> {
    const tags: Record<string, string> = {};
    for (const part of record.split(';')) {
      const index = part.indexOf('=');
      if (index > 0) {
        tags[part.slice(0, index).trim().toLowerCase()] = part
          .slice(index + 1)
          .trim();
      }
    }
    return tags;
  }

  private safeExtension(fileName: string): string {
    const match = /\.([a-z0-9]{1,8})$/i.exec(fileName);
    const extension = match?.[1]?.toLowerCase();
    return ['xml', 'gz', 'zip', 'eml'].includes(extension ?? '')
      ? extension!
      : 'bin';
  }

  private async assertDomain(
    domainId: string,
    userId: string,
    requireWrite = false,
  ) {
    if (this.workspaceAccess) {
      const workspaceId = await this.workspaceAccess.getWorkspaceIdForDomain(
        userId,
        domainId,
      );
      if (!workspaceId) {
        throw new NotFoundException('Managed domain not found.');
      }
      const membership = await this.workspaceAccess.assertMembership(
        userId,
        workspaceId,
      );
      if (requireWrite) {
        this.workspaceAccess.assertCanOperate(membership);
      }
      const domain = await this.prisma.domains.findFirst({
        where: {
          id: domainId,
          workspace_id: workspaceId,
          deleted_at: null,
        },
        select: { id: true, name: true, workspace_id: true },
      });
      if (!domain) {
        throw new NotFoundException('Managed domain not found.');
      }
      return domain;
    }

    const domain = await this.prisma.domains.findFirst({
      where: { id: domainId, user_id: userId, deleted_at: null },
      select: { id: true, name: true },
    });
    if (!domain) throw new NotFoundException('Managed domain not found.');
    return domain;
  }
}
