import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { mapLogicalStatusToDb } from '../domain/scanner.types';
import {
  PersistScanExecutionInput,
  ScannerRepositoryPort,
} from '../domain/scanner-repository.port';

@Injectable()
export class PrismaScannerRepository implements ScannerRepositoryPort {
  constructor(private readonly prisma: PrismaService) {}

  async persistScanExecution(
    input: PersistScanExecutionInput,
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const scoreMap = new Map(
        input.scores.perCheckScores.map((s) => [s.checkType, s]),
      );

      // Atomic fencing check + terminal scan status update
      const updated = await tx.scans.updateMany({
        where: {
          id: input.scanId,
          status: 'RUNNING',
          started_at: input.expectedStartedAt,
        },
        data: {
          status: input.scores.finalScanStatus,
          score_total: input.scores.scoreTotal,
          score_delivery: input.scores.scoreDelivery,
          score_security: input.scores.scoreSecurity,
          grade: input.scores.grade,
          rules_version: input.scores.rulesVersion,
          failure_reason:
            input.scores.limitations.length > 0
              ? input.scores.limitations.slice(0, 3).join(' | ')
              : null,
          completed_at: new Date(),
        },
      });

      if (updated.count === 0) {
        return false;
      }

      // Idempotent replacement in case of retry after partial failure
      await tx.findings.deleteMany({ where: { scan_id: input.scanId } });
      await tx.scan_checks.deleteMany({ where: { scan_id: input.scanId } });
      await tx.dns_records.deleteMany({ where: { scan_id: input.scanId } });

      const createdChecks = await tx.scan_checks.createManyAndReturn({
        select: { id: true, check_type: true },
        data: input.checks.map((check) => {
          const scoreEntry = scoreMap.get(check.checkType);
          return {
            scan_id: input.scanId,
            check_type: check.checkType,
            category: check.category,
            status: mapLogicalStatusToDb(check.logicalStatus),
            score: scoreEntry?.score ?? null,
            max_score: scoreEntry?.maxScore ?? null,
            summary: check.explanation,
            details: {
              logicalStatus: check.logicalStatus,
              observedValue: check.observedValue,
              expectedCondition: check.expectedCondition,
              source: check.source,
              observedAt: check.observedAt.toISOString(),
              checkerVersion: check.checkerVersion,
              recommendationCode: check.recommendationCode,
              errorReason: check.errorReason,
              includedInScore: scoreEntry?.includedInScore ?? null,
              scoreReason: scoreEntry?.scoreReason ?? null,
              evidence: check.evidence,
            } as unknown as Prisma.InputJsonValue,
          };
        }),
      });
      const checkIdByType = new Map<string, string>(
        createdChecks.map((c) => [c.check_type, c.id]),
      );

      if (input.findings.length > 0) {
        await tx.findings.createMany({
          data: input.findings.map((f) => ({
            scan_id: input.scanId,
            scan_check_id: checkIdByType.get(f.checkType) ?? null,
            severity: f.severity,
            title: f.title,
            detail: f.detail,
            evidence: f.evidence as unknown as Prisma.InputJsonValue,
          })),
        });
      }

      const dnsRows = input.checks.flatMap((c) => c.dnsRecords);
      if (dnsRows.length > 0) {
        await tx.dns_records.createMany({
          data: dnsRows.map((r) => ({
            scan_id: input.scanId,
            domain_id: input.domainId,
            query_name: r.queryName,
            record_type: r.recordType,
            rcode: r.rcode,
            answers: r.answers as unknown as Prisma.InputJsonValue,
            ttl: r.ttl ?? null,
            dnssec_validated: r.dnssecValidated ?? null,
            queried_at: r.queriedAt,
          })),
        });
      }

      const summaryPayload = {
        rulesVersion: input.scores.rulesVersion,
        calculatedAt: input.scores.calculatedAt.toISOString(),
        assessedCount: input.scores.assessedCount,
        totalChecksCount: input.scores.totalChecksCount,
        assessmentCoveragePercent: input.scores.assessmentCoveragePercent,
        notAssessedCount: input.scores.notAssessedCount,
        errorCount: input.scores.errorCount,
        limitations: input.scores.limitations,
        ...(input.domainBasics ? { domainBasics: input.domainBasics } : {}),
      } as unknown as Prisma.InputJsonValue;

      await tx.scan_results.upsert({
        where: { scan_id: input.scanId },
        create: {
          scan_id: input.scanId,
          summary: summaryPayload,
          detected_providers: input.detectedProviders,
        },
        update: {
          summary: summaryPayload,
          detected_providers: input.detectedProviders,
        },
      });

      return true;
    });
  }
}
