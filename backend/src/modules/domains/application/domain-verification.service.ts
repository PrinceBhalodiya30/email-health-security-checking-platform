import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { resolveIpHashSecret } from '../../../config/env.validation';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  DNS_RESOLVER,
  DnsResolver,
} from '../../../infrastructure/dns/dns-resolver.interface';
import { RateLimitService } from '../../../infrastructure/rate-limit/rate-limit.service';
import {
  generateOpaqueToken,
  hashIp,
  sha256Hex,
} from '../../auth/domain/auth.types';
import { isDnsNotFoundError } from '../../scanner/infrastructure/checkers/checker.constants';
import { detectProviderForDomain } from './dns-provider-detection';
import { WorkspaceAccessService } from '../../workspaces/application/workspace-access.service';
import {
  buildVerificationInstructions,
  DNS_PROVIDER_OPTIONS,
  getProviderLabel,
  isDnsProviderId,
} from '../../remediation/application/dns-provider-guides';
import { withAuditContext } from '../../../common/audit/with-audit-context';

export const VERIFICATION_TXT_SUBDOMAIN = '_emailhealth-verify';
export const VERIFICATION_TXT_PREFIX = 'emailhealth-verify=';
export const VERIFICATION_TXT_ALT_PREFIX = 'emailhealth-verification=';

/**
 * Joins split DNS TXT chunks, strips optional outer quotes/whitespace, and
 * extracts the token from records formatted as `emailhealth-verify=<token>`
 * (or `emailhealth-verification=<token>`). Bare tokens without the prefix are
 * ignored.
 */
export function extractVerificationTokens(txtRows: string[][]): string[] {
  return txtRows
    .map((chunks) =>
      chunks
        .join('')
        .trim()
        .replace(/^"(.*)"$/, '$1')
        .trim(),
    )
    .map((record) => {
      const lower = record.toLowerCase();
      if (lower.startsWith(VERIFICATION_TXT_PREFIX)) {
        return record.slice(VERIFICATION_TXT_PREFIX.length).trim();
      }
      if (lower.startsWith(VERIFICATION_TXT_ALT_PREFIX)) {
        return record.slice(VERIFICATION_TXT_ALT_PREFIX.length).trim();
      }
      return '';
    })
    .filter((token) => token.length > 0);
}

/**
 * Builds SHA-256 hashes for observed verification TXT records.
 * Hashes the canonical `emailhealth-verify=<token>` value as well as the
 * bare `<token>` for backward compatibility with existing challenges.
 */
export function buildObservedVerificationHashes(
  txtRows: string[][],
): Set<string> {
  const hashes = new Set<string>();
  for (const token of extractVerificationTokens(txtRows)) {
    hashes.add(sha256Hex(`${VERIFICATION_TXT_PREFIX}${token}`));
    hashes.add(sha256Hex(token));
  }
  return hashes;
}

export type DomainVerificationLifecycleStatus =
  'PENDING' | 'VERIFIED' | 'EXPIRED' | 'FAILED' | 'TEMPORARILY_UNAVAILABLE';

export interface VerificationChallengeResult {
  verificationId: string;
  domainId: string;
  domain: string;
  recordType: 'TXT';
  txtName: string;
  txtValue: string;
  expiresAt: string;
}

export interface VerificationStatusResult {
  domainId: string;
  domain: string;
  verificationStatus: DomainVerificationLifecycleStatus;
  method: string;
  txtName: string;
  verifiedAt: string | null;
  lastCheckedAt: string | null;
  failureCount: number;
  graceUntil: string | null;
  hasActiveChallenge: boolean;
  challengeExpiresAt: string | null;
}

export interface VerifyOwnershipResult {
  verified: boolean;
  status: 'VERIFIED' | 'RECORD_NOT_FOUND' | 'MISMATCH' | 'DNS_ERROR';
  verificationStatus: DomainVerificationLifecycleStatus;
  method: 'DNS_TXT';
  txtName: string;
  verifiedAt: string | null;
  message: string;
}

@Injectable()
export class DomainVerificationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rateLimitService: RateLimitService,
    private readonly configService: ConfigService,
    @Inject(DNS_RESOLVER)
    private readonly dnsResolver: DnsResolver,
    // Required for injection: a module that forgot WorkspacesModule must fail at
    // boot, not silently run without workspace/role checks.
    private readonly workspaceAccess?: WorkspaceAccessService,
  ) {}

  async issueChallenge(
    domainId: string,
    userId: string,
    domainOverride?: { id: string; name: string },
  ): Promise<VerificationChallengeResult> {
    const domain =
      domainOverride ?? (await this.assertDomain(domainId, userId, true));

    const rate = await this.rateLimitService.consume(
      `ratelimit:domain_verify_issue:${domainId}`,
      10,
      3600,
    );
    if (!rate.allowed) {
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message:
            'Too many verification challenges requested for this domain. Please wait.',
          retryAfterSeconds: rate.retryAfterSeconds,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const ttlHours = this.configService.get<number>(
      'DOMAIN_VERIFICATION_TTL_HOURS',
      48,
    );
    const rawToken = generateOpaqueToken(32);
    const txtValue = `${VERIFICATION_TXT_PREFIX}${rawToken}`;
    const tokenHash = sha256Hex(txtValue);
    const expiresAt = new Date(Date.now() + ttlHours * 3600 * 1000);

    const record = await this.prisma.domain_verifications.create({
      data: {
        domain_id: domain.id,
        method: 'DNS_TXT',
        token_hash: tokenHash,
        expires_at: expiresAt,
      },
    });

    await this.prisma.audit_logs.create({
      data: withAuditContext({
        actor_user_id: userId,
        action: 'domain.verification_challenge_issued',
        entity_type: 'domain',
        entity_id: domain.id,
      }),
    });

    return {
      verificationId: record.id,
      domainId: domain.id,
      domain: domain.name,
      recordType: 'TXT',
      txtName: `${VERIFICATION_TXT_SUBDOMAIN}.${domain.name}`,
      txtValue,
      expiresAt: record.expires_at.toISOString(),
    };
  }

  async regenerateChallenge(
    domainId: string,
    userId: string,
  ): Promise<VerificationChallengeResult> {
    const domain = await this.assertDomain(domainId, userId, true);
    const now = new Date();
    await this.prisma.domain_verifications.updateMany({
      where: {
        domain_id: domainId,
        verified_at: null,
        revoked_at: null,
      },
      data: { revoked_at: now },
    });

    const challenge = await this.issueChallenge(domainId, userId, {
      id: domain.id,
      name: domain.name,
    });

    await this.prisma.audit_logs.create({
      data: withAuditContext({
        actor_user_id: userId,
        action: 'domain.verification_challenge_regenerated',
        entity_type: 'domain',
        entity_id: domainId,
      }),
    });

    return challenge;
  }

  async getVerificationStatus(
    domainId: string,
    userId: string,
  ): Promise<VerificationStatusResult> {
    const domain = await this.assertDomain(domainId, userId, false);

    const now = new Date();
    const activeChallenge = await this.prisma.domain_verifications.findFirst({
      where: {
        domain_id: domain.id,
        method: 'DNS_TXT',
        verified_at: null,
        revoked_at: null,
        expires_at: { gt: now },
      },
      orderBy: { created_at: 'desc' },
    });

    let verificationStatus: DomainVerificationLifecycleStatus =
      domain.verification_status ??
      (domain.verified_at ? 'VERIFIED' : 'PENDING');

    if (!domain.verified_at && !activeChallenge) {
      const latestChallenge = await this.prisma.domain_verifications.findFirst({
        where: { domain_id: domain.id, method: 'DNS_TXT', revoked_at: null },
        orderBy: { created_at: 'desc' },
      });
      if (latestChallenge && latestChallenge.expires_at <= now) {
        verificationStatus = 'EXPIRED';
      }
    }

    return {
      domainId: domain.id,
      domain: domain.name,
      verificationStatus,
      method: domain.verification_method ?? 'DNS_TXT',
      txtName: `${VERIFICATION_TXT_SUBDOMAIN}.${domain.name}`,
      verifiedAt: domain.verified_at?.toISOString() ?? null,
      lastCheckedAt: domain.last_verification_checked_at?.toISOString() ?? null,
      failureCount: domain.verification_failure_count ?? 0,
      graceUntil: domain.verification_grace_until?.toISOString() ?? null,
      hasActiveChallenge: Boolean(activeChallenge),
      challengeExpiresAt: activeChallenge?.expires_at.toISOString() ?? null,
    };
  }

  /**
   * Provider-aware, plain-English steps for publishing the ownership record.
   * The provider is detected from the saved provider name or the nameservers of
   * the latest scan; `providerOverride` lets the user correct a wrong guess.
   */
  async getDnsGuidance(
    domainId: string,
    userId: string,
    providerOverride?: string,
  ) {
    if (providerOverride !== undefined && !isDnsProviderId(providerOverride)) {
      throw new BadRequestException('Unknown DNS provider.');
    }
    const domain = await this.assertDomain(domainId, userId, false);
    const detection = await detectProviderForDomain(this.prisma, domain);
    const selected = providerOverride ?? detection.providerId;
    const txtName = `${VERIFICATION_TXT_SUBDOMAIN}.${domain.name}`;
    return {
      domainId: domain.id,
      detected: detection.providerId,
      detectedLabel: detection.label,
      detectionSource: detection.source,
      selected,
      selectedLabel: getProviderLabel(selected),
      options: DNS_PROVIDER_OPTIONS,
      steps: buildVerificationInstructions(selected, {
        host: txtName,
        domain: domain.name,
      }),
    };
  }

  async verifyOwnership(
    domainId: string,
    userId: string,
    clientIp: string,
  ): Promise<VerifyOwnershipResult> {
    const domain = await this.assertDomain(domainId, userId, true);

    const rate = await this.rateLimitService.consume(
      `ratelimit:domain_verify_check:${domainId}`,
      12,
      900,
    );
    if (!rate.allowed) {
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message:
            'Too many verification attempts. Wait a few minutes for DNS propagation and try again.',
          retryAfterSeconds: rate.retryAfterSeconds,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const now = new Date();
    const activeChallenges = await this.prisma.domain_verifications.findMany({
      where: {
        domain_id: domain.id,
        method: 'DNS_TXT',
        verified_at: null,
        revoked_at: null,
        expires_at: { gt: now },
      },
      orderBy: { created_at: 'desc' },
    });

    if (activeChallenges.length === 0) {
      throw new BadRequestException(
        'No active verification challenge exists for this domain. Generate a new challenge first.',
      );
    }

    const txtName = `${VERIFICATION_TXT_SUBDOMAIN}.${domain.name}`;
    let txtRows: string[][];
    try {
      txtRows = await this.dnsResolver.resolveTxt(txtName);
    } catch (error) {
      if (isDnsNotFoundError(error)) {
        return {
          verified: false,
          status: 'RECORD_NOT_FOUND',
          verificationStatus: 'PENDING',
          method: 'DNS_TXT',
          txtName,
          verifiedAt: domain.verified_at?.toISOString() ?? null,
          message:
            'Verification TXT record not found yet. DNS propagation can take several minutes.',
        };
      }
      return {
        verified: false,
        status: 'DNS_ERROR',
        verificationStatus: 'TEMPORARILY_UNAVAILABLE',
        method: 'DNS_TXT',
        txtName,
        verifiedAt: domain.verified_at?.toISOString() ?? null,
        message:
          'DNS lookup failed due to a temporary resolver error. Please retry shortly.',
      };
    }

    const observedTokens = extractVerificationTokens(txtRows);

    if (observedTokens.length === 0) {
      return {
        verified: false,
        status: 'RECORD_NOT_FOUND',
        verificationStatus: 'PENDING',
        method: 'DNS_TXT',
        txtName,
        verifiedAt: domain.verified_at?.toISOString() ?? null,
        message: `TXT record exists at ${txtName}, but no ${VERIFICATION_TXT_PREFIX} value was found.`,
      };
    }

    const observedHashes = buildObservedVerificationHashes(txtRows);
    const matched = activeChallenges.find((c) =>
      observedHashes.has(c.token_hash),
    );

    if (!matched) {
      return {
        verified: false,
        status: 'MISMATCH',
        verificationStatus: 'FAILED',
        method: 'DNS_TXT',
        txtName,
        verifiedAt: domain.verified_at?.toISOString() ?? null,
        message:
          'Observed TXT record does not match any active verification challenge for this domain.',
      };
    }

    const ipSecret = resolveIpHashSecret(this.configService);
    const ipHash = hashIp(clientIp, ipSecret);

    const verifiedAt = await this.prisma.$transaction(async (tx) => {
      // Serialise verification per domain name and re-check ownership inside
      // the transaction. The pre-check in addDomain() is not enough: two
      // accounts can hold unverified rows for the same name and verify them
      // concurrently, and both would otherwise end up VERIFIED.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`domain-verify:${domain.name}`}))`;
      const verifiedElsewhere = await tx.domains.findFirst({
        where: {
          name: domain.name,
          id: { not: domain.id },
          deleted_at: null,
          verified_at: { not: null },
        },
        select: { id: true },
      });
      if (verifiedElsewhere) {
        throw new ConflictException(
          `Domain ${domain.name} cannot be verified for this account. If you own it, contact support to resolve the ownership claim.`,
        );
      }

      const updatedChallenge = await tx.domain_verifications.updateMany({
        where: {
          id: matched.id,
          domain_id: domain.id,
          verified_at: null,
          expires_at: { gt: now },
        },
        data: { verified_at: now },
      });

      if (updatedChallenge.count !== 1) {
        throw new BadRequestException(
          'Verification challenge was already consumed or expired.',
        );
      }

      const updatedDomain = await tx.domains.update({
        where: { id: domain.id },
        data: {
          verified_at: domain.verified_at ?? now,
          verification_status: 'VERIFIED',
          verification_method: 'DNS_TXT',
          verification_failure_count: 0,
          verification_grace_until: null,
          last_verification_checked_at: now,
        },
      });

      await tx.audit_logs.create({
        data: withAuditContext({
          actor_user_id: userId,
          actor_ip_hash: ipHash,
          action: 'domain.ownership_verified',
          entity_type: 'domain',
          entity_id: domain.id,
          after: {
            txtName,
            verificationId: matched.id,
          },
        }),
      });

      return updatedDomain.verified_at ?? now;
    });

    return {
      verified: true,
      status: 'VERIFIED',
      verificationStatus: 'VERIFIED',
      method: 'DNS_TXT',
      txtName,
      verifiedAt: verifiedAt.toISOString(),
      message: 'Domain ownership verified via live DNS TXT lookup.',
    };
  }

  async assertDomainVerified(domainId: string, userId: string): Promise<void> {
    const domain = await this.assertDomain(domainId, userId, true);

    if (!domain.verified_at) {
      throw new ForbiddenException(
        'Domain ownership must be verified via DNS TXT before enabling this feature.',
      );
    }
  }

  private async assertDomain(
    domainId: string,
    userId: string,
    requireWrite: boolean,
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
      });
      if (!domain) {
        throw new NotFoundException('Managed domain not found.');
      }
      return domain;
    }

    const domain = await this.prisma.domains.findFirst({
      where: {
        id: domainId,
        user_id: userId,
        deleted_at: null,
      },
    });
    if (!domain) {
      throw new NotFoundException('Managed domain not found.');
    }
    return domain;
  }
}
