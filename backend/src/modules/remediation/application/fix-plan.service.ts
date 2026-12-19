import { check_type, Prisma } from '@prisma/client';
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { ScanRecheckService } from '../../scanner/application/scan-recheck.service';
import {
  mapPrismaFindingToDomain,
  mapPrismaScanCheckToDomain,
} from '../../public-scans/infrastructure/public-scan.prisma-mapper';
import { FixWizardGeneratorService } from './fix-wizard-generator.service';
import { WorkspaceAccessService } from '../../workspaces/application/workspace-access.service';
import { FixPlanDomain, FixPlanStepDomain } from '../domain/fix-wizard.types';
import {
  detectDnsProvider,
  DNS_PROVIDER_OPTIONS,
  DnsProviderId,
  getProviderLabel,
  isDnsProviderId,
  nameserversFromSummary,
} from './dns-provider-guides';

const PLAN_INCLUDE = {
  fix_plan_steps: {
    orderBy: { step_order: 'asc' },
    include: {
      scan_recheck_results: { orderBy: { checked_at: 'desc' }, take: 20 },
    },
  },
} satisfies Prisma.fix_plansInclude;

type FixPlanWithSteps = Prisma.fix_plansGetPayload<{
  include: typeof PLAN_INCLUDE;
}>;

@Injectable()
export class FixPlanService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly fixWizardGenerator: FixWizardGeneratorService,
    private readonly scanRecheckService: ScanRecheckService,
    private readonly workspaceAccess: WorkspaceAccessService,
  ) {}

  async createOrGetFixPlan(
    scanId: string,
    userId: string,
    providerOverride?: string,
  ) {
    const scan = await this.loadAuthorizedScan(scanId, userId);

    const existing = await this.prisma.fix_plans.findUnique({
      where: { scan_id: scan.id },
      include: {
        fix_plan_steps: {
          orderBy: { step_order: 'asc' },
          include: {
            scan_recheck_results: {
              orderBy: { checked_at: 'desc' },
              take: 20,
            },
          },
        },
      },
    });

    if (existing) {
      const { generated, provider } = this.generateForScan(
        scan,
        providerOverride,
      );
      return this.mapPlan(
        existing,
        scan.normalized_domain,
        generated.steps,
        provider,
      );
    }

    const { generated, provider } = this.generateForScan(
      scan,
      providerOverride,
    );

    let created: FixPlanWithSteps;
    try {
      created = await this.prisma.$transaction(async (tx) => {
        const plan = await tx.fix_plans.create({
          data: {
            scan_id: scan.id,
            user_id: userId,
            dns_host: null,
            platforms: [],
            headline: generated.headline,
          },
        });

        if (generated.steps.length > 0) {
          await tx.fix_plan_steps.createMany({
            data: generated.steps.map((s) => ({
              fix_plan_id: plan.id,
              step_order: s.stepOrder,
              check_type: s.checkType as check_type,
              title: s.title,
              location: s.location,
              timing: s.timing,
              record_text: s.recordText,
              unlocked: false,
            })),
          });
        }

        return tx.fix_plans.findUniqueOrThrow({
          where: { id: plan.id },
          include: {
            fix_plan_steps: {
              orderBy: { step_order: 'asc' },
              include: {
                scan_recheck_results: {
                  orderBy: { checked_at: 'desc' },
                  take: 20,
                },
              },
            },
          },
        });
      });
    } catch (error) {
      if (!(
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      )) {
        throw error;
      }
      // fix_plans.scan_id is unique: a concurrent call created the plan first.
      // The whole transaction rolled back, so return the winner's plan.
      const winner = await this.prisma.fix_plans.findUnique({
        where: { scan_id: scan.id },
        include: PLAN_INCLUDE,
      });
      if (!winner) throw error;
      created = winner;
    }

    return this.mapPlan(
      created,
      scan.normalized_domain,
      generated.steps,
      provider,
    );
  }

  async getFixPlan(scanId: string, userId: string, providerOverride?: string) {
    const scan = await this.loadAuthorizedScan(scanId, userId, 'view');
    const plan = await this.prisma.fix_plans.findUnique({
      where: { scan_id: scan.id },
      include: {
        fix_plan_steps: {
          orderBy: { step_order: 'asc' },
          include: {
            scan_recheck_results: {
              orderBy: { checked_at: 'desc' },
              take: 20,
            },
          },
        },
      },
    });
    if (!plan) {
      throw new NotFoundException('Fix plan not found for this scan.');
    }
    const { generated, provider } = this.generateForScan(
      scan,
      providerOverride,
    );
    return this.mapPlan(
      plan,
      scan.normalized_domain,
      generated.steps,
      provider,
    );
  }

  async updateStepProgress(
    scanId: string,
    stepId: string,
    userId: string,
    userConfirmed: boolean,
  ) {
    const scan = await this.loadAuthorizedScan(scanId, userId);
    const plan = await this.prisma.fix_plans.findUnique({
      where: { scan_id: scan.id },
    });
    if (!plan) {
      throw new NotFoundException('Fix plan not found for this scan.');
    }

    const updated = await this.prisma.fix_plan_steps.updateMany({
      where: { id: stepId, fix_plan_id: plan.id },
      data: { unlocked: userConfirmed },
    });
    if (updated.count === 0) {
      throw new NotFoundException('Fix step not found.');
    }

    return {
      stepId,
      userConfirmed,
      technicallyVerified: false,
      requiresRescan: true,
    };
  }

  async verifyStep(scanId: string, stepId: string, userId: string) {
    const scan = await this.loadAuthorizedScan(scanId, userId);
    const plan = await this.prisma.fix_plans.findUnique({
      where: { scan_id: scan.id },
      include: { fix_plan_steps: { where: { id: stepId } } },
    });
    const step = plan?.fix_plan_steps[0];
    if (!plan || !step) {
      throw new NotFoundException('Fix step not found.');
    }

    const checks = scan.scan_checks.map(mapPrismaScanCheckToDomain);
    const findings = scan.findings.map(mapPrismaFindingToDomain);
    const generated = this.fixWizardGenerator.generateFromScan({
      scanId: scan.id,
      domain: scan.normalized_domain,
      checks: checks.map((check) => ({
        checkType: check.checkType,
        status: check.status,
        observedValue: check.observedValue,
        summary: check.summary,
        recommendationCode: check.recommendationCode,
        evidence: check.evidenceSummary,
      })),
      findings: findings.map((finding) => ({
        checkType: finding.checkType,
        severity: finding.severity,
        title: finding.title,
        detail: finding.detail,
      })),
    });
    // Prefer the persisted check type. Plans created before it was stored fall
    // back to the generated step with the same step_order, then backfill it.
    let stepCheckType: string | null = step.check_type;
    if (!stepCheckType) {
      stepCheckType =
        generated.steps.find(
          (candidate) => candidate.stepOrder === step.step_order,
        )?.checkType ?? null;
      if (stepCheckType) {
        await this.prisma.fix_plan_steps.updateMany({
          where: { id: step.id, check_type: null },
          data: { check_type: stepCheckType as check_type },
        });
      }
    }
    if (!stepCheckType) {
      throw new BadRequestException(
        'This fix step has no check that can be verified automatically.',
      );
    }
    const check = checks.find(
      (candidate) => candidate.checkType === stepCheckType,
    );
    if (!check) {
      throw new BadRequestException(
        'This fix step was not part of the original scan.',
      );
    }
    if (!this.scanRecheckService.isSupportedCheckType(check.checkType)) {
      throw new BadRequestException(
        'This fix step does not support automated DNS verification.',
      );
    }

    const result = await this.scanRecheckService.recheckSingleCheck({
      scanId: scan.id,
      domain: scan.normalized_domain,
      checkType: check.checkType,
      rulesVersion: scan.rules_version ?? 'v1.1.1',
      previousScoreTotal: scan.score_total,
      actorUserId: userId,
      fixPlanStepId: step.id,
      previousChecks: checks.map((item) => ({
        checkType: item.checkType,
        category: item.category,
        status: item.status,
        observedValue: item.observedValue,
        expectedCondition: item.expectedCondition,
        recommendationCode: item.recommendationCode,
        errorReason: item.errorReason,
        evidenceSummary: item.evidenceSummary,
      })),
    });

    if (
      (result.outcome === 'FIXED' || result.outcome === 'ALREADY_OK') &&
      !step.unlocked
    ) {
      await this.prisma.fix_plan_steps.updateMany({
        where: { id: step.id, fix_plan_id: plan.id },
        data: { unlocked: true },
      });
    }

    return result;
  }

  /**
   * Fix pack for download (TXT/CSV/JSON). Needs only 'view' access and is
   * generated from the live scan data, so it matches what the wizard shows.
   */
  async getFixPackPlan(
    scanId: string,
    userId: string,
    providerOverride?: string,
  ): Promise<FixPlanDomain> {
    const scan = await this.loadAuthorizedScan(scanId, userId, 'view');
    return this.generateForScan(scan, providerOverride).generated;
  }

  private generateForScan(
    scan: Awaited<ReturnType<FixPlanService['loadAuthorizedScan']>>,
    providerOverride?: string,
  ) {
    const checks = scan.scan_checks.map(mapPrismaScanCheckToDomain);
    const findings = scan.findings.map(mapPrismaFindingToDomain);
    const detection = detectDnsProvider({
      storedProvider: scan.domains_scans_domain_idTodomains?.dns_provider,
      nameservers: nameserversFromSummary(scan.scan_results?.summary),
    });
    const overridden =
      isDnsProviderId(providerOverride) &&
      providerOverride !== detection.providerId;
    const selectedId: DnsProviderId = isDnsProviderId(providerOverride)
      ? providerOverride
      : detection.providerId;
    const generated = this.fixWizardGenerator.generateFromScan({
      scanId: scan.id,
      domain: scan.normalized_domain,
      providerId: selectedId,
      checks: checks.map((c) => ({
        checkType: c.checkType,
        status: c.status,
        observedValue: c.observedValue,
        summary: c.summary,
        recommendationCode: c.recommendationCode,
        evidence: c.evidenceSummary,
      })),
      findings: findings.map((f) => ({
        checkType: f.checkType,
        severity: f.severity,
        title: f.title,
        detail: f.detail,
      })),
    });
    const provider = {
      selected: selectedId,
      selectedLabel: getProviderLabel(selectedId),
      detected: detection.providerId,
      detectedLabel: detection.label,
      detectionSource: detection.source,
      detectionReason: detection.reason,
      overridden,
      options: DNS_PROVIDER_OPTIONS,
    };
    return { generated, provider };
  }

  private async loadAuthorizedScan(
    scanId: string,
    userId: string,
    level: 'view' | 'operate' = 'operate',
  ) {
    const scan = await this.prisma.scans.findUnique({
      where: { id: scanId },
      include: {
        scan_checks: { orderBy: { check_type: 'asc' } },
        findings: {
          orderBy: { created_at: 'asc' },
          include: { scan_checks: { select: { check_type: true } } },
        },
        scan_results: { select: { summary: true } },
        domains_scans_domain_idTodomains: {
          select: { dns_provider: true },
        },
      },
    });

    if (!scan?.user_id) {
      throw new NotFoundException('Authorised scan not found.');
    }

    await this.workspaceAccess.assertScanAccess(scan, userId, level);

    return scan;
  }

  private mapPlan(
    plan: {
      id: string;
      scan_id: string;
      dns_host: string | null;
      platforms: string[];
      headline: string | null;
      created_at: Date;
      fix_plan_steps: Array<{
        id: string;
        step_order: number;
        check_type?: string | null;
        title: string;
        location: string | null;
        timing: string | null;
        record_text: string | null;
        unlocked: boolean;
        scan_recheck_results: Array<{
          id: string;
          result_kind: string;
          current_status: string;
          outcome: string;
          summary: string | null;
          observed_value: string | null;
          previous_score: number | null;
          new_score: number | null;
          score_delta: number | null;
          checked_at: Date;
        }>;
      }>;
    },
    domain: string,
    generatedSteps: FixPlanStepDomain[] = [],
    provider: unknown = null,
  ) {
    return {
      dnsProvider: provider,
      id: plan.id,
      scanId: plan.scan_id,
      domain,
      dnsHost: plan.dns_host,
      platforms: plan.platforms,
      headline: plan.headline,
      createdAt: plan.created_at.toISOString(),
      steps: plan.fix_plan_steps.map((s) => {
        // Match by check type (stable); step order is only a fallback for
        // legacy rows that predate the persisted check_type.
        const generated =
          (s.check_type
            ? generatedSteps.find((item) => item.checkType === s.check_type)
            : undefined) ??
          generatedSteps.find((item) => item.stepOrder === s.step_order);
        const latestVerification = s.scan_recheck_results.find(
          (result) => result.result_kind === 'SINGLE_CHECK',
        );
        return {
          id: s.id,
          stepOrder: s.step_order,
          // Additive: lets the UI deep-link a report finding to its wizard step.
          checkType: s.check_type ?? generated?.checkType ?? null,
          title: s.title,
          location: s.location,
          timing: s.timing,
          recordText: generated?.recordText ?? s.record_text,
          recordType: generated?.recordType ?? null,
          host: generated?.host ?? null,
          currentValue: generated?.currentValue ?? null,
          recommendedValue: generated?.recommendedValue ?? null,
          ttl: generated?.ttl ?? null,
          copyValue:
            generated?.copyValue ?? generated?.recordText ?? s.record_text,
          instructions: generated?.instructions ?? [],
          providerInstructions: generated?.providerInstructions ?? [],
          prerequisites: generated?.prerequisites ?? [],
          risk: generated?.risk ?? null,
          expectedImpact: generated?.expectedImpact ?? null,
          verificationSteps: generated?.verificationSteps ?? [],
          userConfirmed: s.unlocked,
          technicallyVerified:
            s.unlocked &&
            (latestVerification?.outcome === 'FIXED' ||
              latestVerification?.outcome === 'ALREADY_OK'),
          requiresRescan: true,
          recheckHistory: s.scan_recheck_results
            .filter((result) => result.result_kind === 'SINGLE_CHECK')
            .map((result) => ({
              id: result.id,
              currentStatus: result.current_status,
              outcome: result.outcome,
              summary: result.summary,
              observedValue: result.observed_value,
              previousScore: result.previous_score,
              newScore: result.new_score,
              scoreDelta: result.score_delta,
              checkedAt: result.checked_at.toISOString(),
            })),
        };
      }),
    };
  }
}
