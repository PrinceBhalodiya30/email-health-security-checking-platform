import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  DNS_RESOLVER,
  DnsResolver,
} from '../../../infrastructure/dns/dns-resolver.interface';
import { sha256Hex } from '../../auth/domain/auth.types';
import { NotificationsService } from '../../notifications/application/notifications.service';
import { isDnsNotFoundError } from '../../scanner/infrastructure/checkers/checker.constants';
import {
  buildObservedVerificationHashes,
  VERIFICATION_TXT_SUBDOMAIN,
} from './domain-verification.service';
import { withAuditContext } from '../../../common/audit/with-audit-context';

@Injectable()
export class DomainVerificationMaintenanceService {
  private readonly logger = new Logger(
    DomainVerificationMaintenanceService.name,
  );

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    @Inject(DNS_RESOLVER)
    private readonly dnsResolver: DnsResolver,
    @Optional()
    private readonly notificationsService?: NotificationsService,
  ) {}

  async recheckVerifiedDomains(batchSize = 25): Promise<{
    checked: number;
    stillVerified: number;
    temporaryErrors: number;
    suspended: number;
  }> {
    const now = new Date();
    const recheckCutoff = new Date(now.getTime() - 12 * 3600 * 1000);
    const failureThreshold = this.configService.get<number>(
      'VERIFICATION_FAILURE_THRESHOLD',
      3,
    );
    const graceHours = this.configService.get<number>(
      'VERIFICATION_GRACE_HOURS',
      72,
    );

    const domains = await this.prisma.domains.findMany({
      where: {
        deleted_at: null,
        verified_at: { not: null },
        OR: [
          { last_verification_checked_at: null },
          { last_verification_checked_at: { lt: recheckCutoff } },
        ],
      },
      include: {
        domain_verifications: {
          where: { verified_at: { not: null } },
          orderBy: { verified_at: 'desc' },
          take: 3,
        },
      },
      take: batchSize,
      orderBy: { last_verification_checked_at: 'asc' },
    });

    let stillVerified = 0;
    let temporaryErrors = 0;
    let suspended = 0;

    for (const domain of domains) {
      if (domain.domain_verifications.length === 0) {
        continue;
      }

      const txtName = `${VERIFICATION_TXT_SUBDOMAIN}.${domain.name}`;
      let txtRows: string[][];
      try {
        txtRows = await this.dnsResolver.resolveTxt(txtName);
      } catch (error) {
        if (!isDnsNotFoundError(error)) {
          // Transient resolver timeout: do not penalize or revoke
          temporaryErrors += 1;
          await this.prisma.domains.update({
            where: { id: domain.id },
            data: { last_verification_checked_at: now },
          });
          continue;
        }
        txtRows = [];
      }

      const observedHashes = buildObservedVerificationHashes(txtRows);

      const matched = domain.domain_verifications.some((v) =>
        observedHashes.has(v.token_hash),
      );

      if (matched) {
        stillVerified += 1;
        await this.prisma.domains.update({
          where: { id: domain.id },
          data: {
            verification_status: 'VERIFIED',
            verification_failure_count: 0,
            verification_grace_until: null,
            last_verification_checked_at: now,
          },
        });
        continue;
      }

      const newFailureCount = (domain.verification_failure_count ?? 0) + 1;
      const graceUntil =
        domain.verification_grace_until ??
        (newFailureCount >= failureThreshold
          ? new Date(now.getTime() + graceHours * 3600 * 1000)
          : null);

      const graceExpired =
        newFailureCount >= failureThreshold &&
        graceUntil !== null &&
        now >= graceUntil;

      if (graceExpired) {
        suspended += 1;
        await this.prisma.$transaction(async (tx) => {
          await tx.domains.update({
            where: { id: domain.id },
            data: {
              verified_at: null,
              verification_status: 'FAILED',
              verification_failure_count: newFailureCount,
              last_verification_checked_at: now,
            },
          });

          await tx.monitoring_domains.updateMany({
            where: { domain_id: domain.id, active: true },
            data: {
              active: false,
              status: 'SUSPENDED',
              suspended_at: now,
              suspended_reason:
                'DNS ownership verification TXT record was not found after grace period.',
            },
          });

          await tx.audit_logs.create({
            data: withAuditContext({
              actor_user_id: domain.user_id,
              action: 'domain.verification_lost_suspended',
              entity_type: 'domain',
              entity_id: domain.id,
              after: {
                domain: domain.name,
                failureCount: newFailureCount,
              },
            }),
          });
        });

        await this.notifyVerificationLost(
          domain.id,
          domain.user_id,
          domain.name,
          true,
        );
      } else {
        await this.prisma.domains.update({
          where: { id: domain.id },
          data: {
            verification_failure_count: newFailureCount,
            verification_grace_until: graceUntil,
            last_verification_checked_at: now,
          },
        });

        if (newFailureCount === failureThreshold) {
          await this.notifyVerificationLost(
            domain.id,
            domain.user_id,
            domain.name,
            false,
          );
        }
      }
    }

    this.logger.log(
      `Verification recheck checked=${domains.length} verified=${stillVerified} tempErrors=${temporaryErrors} suspended=${suspended}`,
    );

    return {
      checked: domains.length,
      stillVerified,
      temporaryErrors,
      suspended,
    };
  }

  private async notifyVerificationLost(
    domainId: string,
    userId: string | null,
    domainName: string,
    suspended: boolean,
  ): Promise<void> {
    if (!this.prisma.alerts || !userId) {
      return;
    }

    const dedupeKey = sha256Hex(
      `verification_lost:${domainId}:${suspended ? 'suspended' : 'grace'}`,
    );
    const existing = await this.prisma.alerts.findUnique({
      where: { dedupe_key: dedupeKey },
    });
    if (existing) {
      return;
    }

    const alert = await this.prisma.alerts.create({
      data: {
        user_id: userId,
        domain_id: domainId,
        category: 'VERIFICATION',
        type: 'VERIFICATION_LOST',
        severity: suspended ? 'HIGH' : 'MEDIUM',
        lifecycle_status: 'OPEN',
        title: suspended
          ? `Monitoring suspended for ${domainName}: DNS verification lost`
          : `DNS verification TXT record missing for ${domainName}`,
        body: suspended
          ? `The _emailhealth-verify TXT record for ${domainName} could not be verified after the grace period. Continuous monitoring has been safely suspended while preserving all historical data.`
          : `The _emailhealth-verify TXT record for ${domainName} was not found during periodic verification. Please restore the TXT record or re-verify ownership to avoid monitoring suspension.`,
        recommended_action: `Restore the _emailhealth-verify.${domainName} DNS TXT record or generate a new verification challenge and re-verify.`,
        dedupe_key: dedupeKey,
      },
    });

    if (this.notificationsService) {
      await this.notificationsService.dispatchAlertNotifications(alert.id);
    }
  }
}
