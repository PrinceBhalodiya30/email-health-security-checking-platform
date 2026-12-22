import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { EntitlementsService } from '../../billing/application/entitlements.service';
import { WorkspaceAccessService } from '../../workspaces/application/workspace-access.service';
import {
  analyzeEmailHeaders,
  type EmailHeaderPair,
  parseRawHeaders,
} from '../domain/email-header-analyzer';
import type {
  CreateEmailTestDto,
  ListEmailTestsQueryDto,
  PostmarkEmailTestInboundDto,
} from '../presentation/dto/email-testing.dto';

const TEST_ADDRESS_PREFIX = 'test-';
const TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
const RETENTION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function secretsMatch(provided: string, expected: string): boolean {
  const a = createHash('sha256').update(provided, 'utf8').digest();
  const b = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(a, b);
}

function extractTokenFromCandidate(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().toLowerCase();
  const localPart = trimmed.includes('@') ? trimmed.split('@')[0] : trimmed;
  // Support both test-<hex>@domain and <prefix>+test-<hex>@domain (Postmark MailboxHash).
  const plusIdx = localPart.indexOf('+');
  const target = plusIdx >= 0 ? localPart.slice(plusIdx + 1) : localPart;
  const match = /^test-([a-f0-9]{16,64})$/i.exec(target);
  return match ? `test-${match[1].toLowerCase()}` : null;
}

export function isEmailTestInboundPayload(body: Record<string, unknown>): boolean {
  const candidates: unknown[] = [
    body.MailboxHash,
    body.OriginalRecipient,
    body.To,
  ];
  if (Array.isArray(body.ToFull)) {
    for (const entry of body.ToFull) {
      if (entry && typeof entry === 'object') {
        const rec = entry as Record<string, unknown>;
        candidates.push(rec.MailboxHash, rec.Email);
      }
    }
  }
  return candidates.some(
    (c) => typeof c === 'string' && extractTokenFromCandidate(c) !== null,
  );
}

@Injectable()
export class EmailTestingService {
  private readonly logger = new Logger(EmailTestingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly workspaceAccess: WorkspaceAccessService,
    private readonly config: ConfigService,
    // Required for injection: Real Email Testing is a Protect-only capability.
    private readonly entitlements: EntitlementsService,
  ) {}

  private inboundDomain(): string | null {
    const raw =
      this.config.get<string>('EMAIL_TEST_INBOUND_DOMAIN') ??
      this.config.get<string>('DMARC_INBOUND_DOMAIN') ??
      '';
    const cleaned = raw.trim().toLowerCase();
    return cleaned || null;
  }

  private inboundPrefix(): string | null {
    const raw =
      this.config.get<string>('EMAIL_TEST_INBOUND_ADDRESS_PREFIX') ??
      this.config.get<string>('DMARC_INBOUND_ADDRESS_PREFIX') ??
      '';
    const cleaned = raw.trim();
    return cleaned || null;
  }

  private webhookSecret(): string | null {
    const raw =
      this.config.get<string>('EMAIL_TEST_INBOUND_WEBHOOK_SECRET') ??
      this.config.get<string>('DMARC_INBOUND_WEBHOOK_SECRET') ??
      '';
    const cleaned = raw.trim();
    return cleaned || null;
  }

  private buildTestAddress(token: string): string | null {
    const domain = this.inboundDomain();
    if (!domain) return null;
    const prefix = this.inboundPrefix();
    return prefix ? `${prefix}+${token}@${domain}` : `${token}@${domain}`;
  }

  private verifyWebhookAuth(
    authHeader: string | undefined,
    secretHeader: string | undefined,
  ): void {
    const expected = this.webhookSecret();
    if (!expected) {
      throw new UnauthorizedException('Email test inbound webhook is not configured.');
    }
    if (secretHeader && secretsMatch(secretHeader.trim(), expected)) {
      return;
    }
    if (authHeader?.startsWith('Basic ')) {
      try {
        const decoded = Buffer.from(authHeader.slice(6).trim(), 'base64').toString('utf8');
        const colon = decoded.indexOf(':');
        const pass = colon >= 0 ? decoded.slice(colon + 1) : decoded;
        if (pass && secretsMatch(pass, expected)) {
          return;
        }
      } catch {
        // fall through to 401
      }
    }
    throw new UnauthorizedException('Invalid inbound webhook credentials.');
  }

  async createTest(
    userId: string,
    workspaceId: string,
    dto: CreateEmailTestDto,
  ) {
    const membership = await this.workspaceAccess.assertMembership(
      userId,
      workspaceId,
    );
    this.workspaceAccess.assertCanOperate(membership);
    // Real email testing is Protect-only; past results remain readable on Free.
    this.entitlements.assertAllowed(
      await this.entitlements.canEnableMonitoring(workspaceId),
    );

    if (dto.domainId) {
      const domain = await this.prisma.domains.findFirst({
        where: {
          id: dto.domainId,
          workspace_id: workspaceId,
          deleted_at: null,
        },
        select: { id: true },
      });
      if (!domain) {
        throw new NotFoundException('Domain not found in this workspace.');
      }
    }

    const token = `${TEST_ADDRESS_PREFIX}${randomBytes(12).toString('hex')}`;
    const tokenHash = sha256Hex(token);
    const now = Date.now();
    const tokenExpiresAt = new Date(now + TOKEN_TTL_MS);
    const expiresAt = new Date(now + RETENTION_TTL_MS);

    const row = await this.prisma.test_emails.create({
      data: {
        user_id: userId,
        domain_id: dto.domainId ?? null,
        token_hash: tokenHash,
        status: 'WAITING',
        placement: 'UNKNOWN',
        token_expires_at: tokenExpiresAt,
        expires_at: expiresAt,
      },
      select: {
        id: true,
        domain_id: true,
        status: true,
        placement: true,
        token_expires_at: true,
        created_at: true,
      },
    });

    const testAddress = this.buildTestAddress(token);
    return {
      id: row.id,
      domainId: row.domain_id,
      status: row.status,
      placement: row.placement,
      testAddress,
      inboundConfigured: Boolean(testAddress && this.webhookSecret()),
      expiresAt: row.token_expires_at.toISOString(),
      createdAt: row.created_at.toISOString(),
    };
  }

  async listTests(
    userId: string,
    workspaceId: string,
    query: ListEmailTestsQueryDto,
  ) {
    const membership = await this.workspaceAccess.assertMembership(
      userId,
      workspaceId,
    );
    this.workspaceAccess.assertCanView(membership);

    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const where: Prisma.test_emailsWhereInput = {
      ...(query.domainId
        ? {
            domain_id: query.domainId,
            domains: { workspace_id: workspaceId, deleted_at: null },
          }
        : {
            OR: [
              { domains: { workspace_id: workspaceId, deleted_at: null } },
              { domain_id: null, user_id: userId },
            ],
          }),
    };

    const [rows, total] = await Promise.all([
      this.prisma.test_emails.findMany({
        where,
        orderBy: { created_at: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true,
          domain_id: true,
          from_address: true,
          subject: true,
          status: true,
          placement: true,
          received_at: true,
          token_expires_at: true,
          created_at: true,
          domains: { select: { name: true } },
          email_headers: {
            select: {
              spf_auth: true,
              dkim_auth: true,
              dmarc_auth: true,
              parsed: true,
            },
          },
        },
      }),
      this.prisma.test_emails.count({ where }),
    ]);

    return {
      items: rows.map((r) => {
        const parsed =
          r.email_headers?.parsed && typeof r.email_headers.parsed === 'object'
            ? (r.email_headers.parsed as Record<string, unknown>)
            : null;
        return {
          id: r.id,
          domainId: r.domain_id,
          domainName: r.domains?.name ?? null,
          fromAddress: r.from_address,
          subject: r.subject,
          status: r.status,
          placement: r.placement,
          spfAuth: r.email_headers?.spf_auth ?? null,
          dkimAuth: r.email_headers?.dkim_auth ?? null,
          dmarcAuth: r.email_headers?.dmarc_auth ?? null,
          score: typeof parsed?.score === 'number' ? parsed.score : null,
          summary: typeof parsed?.summary === 'string' ? parsed.summary : null,
          receivedAt: r.received_at?.toISOString() ?? null,
          expiresAt: r.token_expires_at.toISOString(),
          createdAt: r.created_at.toISOString(),
        };
      }),
      total,
      page,
      limit,
    };
  }

  async getTest(userId: string, workspaceId: string, testId: string) {
    const membership = await this.workspaceAccess.assertMembership(
      userId,
      workspaceId,
    );
    this.workspaceAccess.assertCanView(membership);

    const row = await this.prisma.test_emails.findFirst({
      where: {
        id: testId,
        OR: [
          { domains: { workspace_id: workspaceId, deleted_at: null } },
          { domain_id: null, user_id: userId },
        ],
      },
      include: {
        domains: { select: { name: true } },
        email_headers: true,
      },
    });
    if (!row) {
      throw new NotFoundException('Email test not found.');
    }

    const parsed =
      row.email_headers?.parsed && typeof row.email_headers.parsed === 'object'
        ? (row.email_headers.parsed as Record<string, unknown>)
        : null;

    return {
      id: row.id,
      domainId: row.domain_id,
      domainName: row.domains?.name ?? null,
      fromAddress: row.from_address,
      subject: row.subject,
      status: row.status,
      placement: row.placement,
      receivedAt: row.received_at?.toISOString() ?? null,
      expiresAt: row.token_expires_at.toISOString(),
      createdAt: row.created_at.toISOString(),
      headers: row.email_headers
        ? {
            spfAuth: row.email_headers.spf_auth,
            dkimAuth: row.email_headers.dkim_auth,
            dmarcAuth: row.email_headers.dmarc_auth,
            spfDomain: row.email_headers.spf_domain,
            dkimDomain: row.email_headers.dkim_domain,
            dkimSelector: row.email_headers.dkim_selector,
            returnPath: row.email_headers.return_path,
            fromDomain: row.email_headers.from_domain,
            sendingIp: row.email_headers.sending_ip,
            dmarcAlignment: row.email_headers.dmarc_alignment,
            receivedChain: row.email_headers.received_chain,
            rawPurgedAt: row.email_headers.raw_purged_at?.toISOString() ?? null,
            score: typeof parsed?.score === 'number' ? parsed.score : null,
            summary: typeof parsed?.summary === 'string' ? parsed.summary : null,
            checks: Array.isArray(parsed?.checks) ? parsed.checks : [],
          }
        : null,
    };
  }

  async deleteTest(userId: string, workspaceId: string, testId: string) {
    const membership = await this.workspaceAccess.assertMembership(
      userId,
      workspaceId,
    );
    this.workspaceAccess.assertCanOperate(membership);

    const existing = await this.prisma.test_emails.findFirst({
      where: {
        id: testId,
        OR: [
          { domains: { workspace_id: workspaceId, deleted_at: null } },
          { domain_id: null, user_id: userId },
        ],
      },
      select: { id: true },
    });
    if (!existing) {
      throw new NotFoundException('Email test not found.');
    }
    await this.prisma.test_emails.delete({ where: { id: existing.id } });
    return { deleted: true as const, id: existing.id };
  }

  private resolveInboundToken(body: PostmarkEmailTestInboundDto): string | null {
    const candidates: Array<string | undefined | null> = [
      body.MailboxHash,
      body.OriginalRecipient,
      body.To,
      ...(body.ToFull?.flatMap((r) => [r.MailboxHash, r.Email]) ?? []),
    ];
    for (const c of candidates) {
      const token = extractTokenFromCandidate(c);
      if (token) return token;
    }
    return null;
  }

  async ingestPostmarkInbound(
    body: PostmarkEmailTestInboundDto,
    authHeader: string | undefined,
    secretHeader: string | undefined,
  ) {
    this.verifyWebhookAuth(authHeader, secretHeader);

    const token = this.resolveInboundToken(body);
    if (!token) {
      throw new BadRequestException('No valid email test token found in recipient.');
    }

    const test = await this.prisma.test_emails.findUnique({
      where: { token_hash: sha256Hex(token) },
      include: {
        email_headers: { select: { id: true } },
        domains: { select: { name: true } },
      },
    });
    if (!test) {
      return { status: 'IGNORED_UNKNOWN_TOKEN' as const };
    }
    if (test.email_headers) {
      return { status: 'ALREADY_RECEIVED' as const, testId: test.id };
    }
    if (test.token_expires_at.getTime() < Date.now()) {
      await this.prisma.test_emails.update({
        where: { id: test.id },
        data: { status: 'EXPIRED', updated_at: new Date() },
      });
      return { status: 'EXPIRED' as const, testId: test.id };
    }

    let headerPairs: EmailHeaderPair[] = [];
    if (body.Headers && body.Headers.length > 0) {
      headerPairs = body.Headers.map((h) => ({ name: h.Name, value: h.Value }));
    } else if (body.RawHeaders) {
      headerPairs = parseRawHeaders(body.RawHeaders);
    }

    const analysis = analyzeEmailHeaders(
      headerPairs,
      body.From ?? null,
      test.domains?.name ?? null,
    );
    const rawHeadersText =
      body.RawHeaders ??
      headerPairs.map((h) => `${h.name}: ${h.value}`).join('\n');
    const now = new Date();

    await this.prisma.$transaction(async (tx) => {
      await tx.email_headers.create({
        data: {
          test_email_id: test.id,
          raw: rawHeadersText.slice(0, 200_000),
          parsed: {
            score: analysis.score,
            summary: analysis.summary,
            checks: analysis.checks,
            replyToDomain: analysis.replyToDomain,
            hasListUnsubscribe: analysis.hasListUnsubscribe,
            spamScore: analysis.spamScore,
            spamStatus: analysis.spamStatus,
          } as unknown as Prisma.InputJsonValue,
          spf_auth: analysis.spfAuth,
          dkim_auth: analysis.dkimAuth,
          dmarc_auth: analysis.dmarcAuth,
          spf_domain: analysis.spfDomain,
          dkim_domain: analysis.dkimDomain,
          dkim_selector: analysis.dkimSelector,
          return_path: analysis.returnPath,
          from_domain: analysis.fromDomain,
          dmarc_alignment:
            analysis.dmarcAlignment as unknown as Prisma.InputJsonValue,
          received_chain:
            analysis.receivedChain as unknown as Prisma.InputJsonValue,
          sending_ip: analysis.sendingIp,
        },
      });
      await tx.test_emails.update({
        where: { id: test.id },
        data: {
          status: 'RECEIVED',
          from_address: analysis.fromAddress ?? body.From ?? null,
          subject: body.Subject?.slice(0, 500) ?? null,
          received_at: now,
          updated_at: now,
        },
      });
    });

    this.logger.log(
      `Email test received testId=${test.id} spf=${analysis.spfAuth ?? 'none'} dkim=${analysis.dkimAuth ?? 'none'} dmarc=${analysis.dmarcAuth ?? 'none'} score=${analysis.score}`,
    );
    return { status: 'RECEIVED' as const, testId: test.id, score: analysis.score };
  }
}
