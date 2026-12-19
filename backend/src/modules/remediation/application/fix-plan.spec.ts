import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { ScanRecheckService } from '../../scanner/application/scan-recheck.service';
import { WorkspaceAccessService } from '../../workspaces/application/workspace-access.service';
import { FixPlanService } from './fix-plan.service';
import { FixWizardGeneratorService } from './fix-wizard-generator.service';

describe('Phase 8 FixPlanService Authorisation', () => {
  const recheckSingleCheck = jest.fn();
  const scanRecheckService = {
    recheckSingleCheck,
    isSupportedCheckType: jest.fn(),
  } as unknown as ScanRecheckService;

  it('enforces scan ownership on Fix Wizard requests', async () => {
    const prisma = {
      scans: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'scan-1',
          user_id: 'owner-user',
          normalized_domain: 'example.com',
          scan_checks: [],
          findings: [],
        }),
      },
    } as unknown as PrismaService;

    (
      scanRecheckService.isSupportedCheckType as unknown as jest.Mock
    ).mockReturnValue(true);
    recheckSingleCheck.mockResolvedValue({ outcome: 'FIXED' });
    const service = new FixPlanService(
      prisma,
      new FixWizardGeneratorService(),
      scanRecheckService,
      new WorkspaceAccessService(prisma),
    );

    await expect(
      service.createOrGetFixPlan('scan-1', 'outsider-user'),
    ).rejects.toThrow(ForbiddenException);

    (prisma.scans.findUnique as jest.Mock).mockResolvedValueOnce(null);
    await expect(service.getFixPlan('missing', 'user-1')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('allows DNS verification even before a fix step is marked applied', async () => {
    const prisma = {
      scans: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'scan-1',
          user_id: 'owner-user',
          normalized_domain: 'example.com',
          rules_version: 'v1.1.1',
          score_total: 59,
          scan_checks: [
            {
              id: 'chk-1',
              check_type: 'DMARC',
              category: 'SECURITY',
              status: 'FAIL',
              score: 0,
              max_score: 20,
              summary: 'No DMARC record found.',
              observed_value: null,
              expected_condition: 'Published DMARC policy',
              recommendation_code: 'ADD_DMARC_RECORD',
              error_reason: null,
              details: {},
            },
          ],
          findings: [],
        }),
      },
      fix_plans: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'plan-1',
          fix_plan_steps: [{ id: 'step-1', step_order: 1, unlocked: false }],
        }),
      },
      fix_plan_steps: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    } as unknown as PrismaService;
    (
      scanRecheckService.isSupportedCheckType as unknown as jest.Mock
    ).mockReturnValue(true);
    recheckSingleCheck.mockResolvedValue({ outcome: 'FIXED' });
    const service = new FixPlanService(
      prisma,
      new FixWizardGeneratorService(),
      scanRecheckService,
      new WorkspaceAccessService(prisma),
    );

    await expect(
      service.verifyStep('scan-1', 'step-1', 'owner-user'),
    ).resolves.toMatchObject({ outcome: 'FIXED' });
    expect(recheckSingleCheck).toHaveBeenCalledTimes(1);
    // eslint-disable-next-line @typescript-eslint/unbound-method
    expect(prisma.fix_plan_steps.updateMany).toHaveBeenCalledWith({
      where: { id: 'step-1', fix_plan_id: 'plan-1' },
      data: { unlocked: true },
    });
  });

  it('unlocks the step when the recheck is ALREADY_OK (check was already passing)', async () => {
    const prisma = {
      scans: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'scan-1',
          user_id: 'owner-user',
          normalized_domain: 'example.com',
          rules_version: 'v1.1.1',
          score_total: 59,
          scan_checks: [
            {
              id: 'chk-1',
              check_type: 'DMARC',
              category: 'SECURITY',
              status: 'FAIL',
              score: 0,
              max_score: 20,
              summary: 'No DMARC record found.',
              observed_value: null,
              expected_condition: 'Published DMARC policy',
              recommendation_code: 'ADD_DMARC_RECORD',
              error_reason: null,
              details: {},
            },
          ],
          findings: [],
        }),
      },
      fix_plans: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'plan-1',
          fix_plan_steps: [{ id: 'step-1', step_order: 1, unlocked: false }],
        }),
      },
      fix_plan_steps: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    } as unknown as PrismaService;
    (
      scanRecheckService.isSupportedCheckType as unknown as jest.Mock
    ).mockReturnValue(true);
    recheckSingleCheck.mockResolvedValue({ outcome: 'ALREADY_OK' });
    const service = new FixPlanService(
      prisma,
      new FixWizardGeneratorService(),
      scanRecheckService,
      new WorkspaceAccessService(prisma),
    );

    await expect(
      service.verifyStep('scan-1', 'step-1', 'owner-user'),
    ).resolves.toMatchObject({ outcome: 'ALREADY_OK' });
    expect(recheckSingleCheck).toHaveBeenCalled();
    const updateMany = jest.spyOn(prisma.fix_plan_steps, 'updateMany');
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'step-1', fix_plan_id: 'plan-1' },
      data: { unlocked: true },
    });
  });

  const buildVerifyPrisma = (step: Record<string, unknown>) =>
    ({
      scans: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'scan-1',
          user_id: 'owner-user',
          normalized_domain: 'example.com',
          rules_version: 'v1.1.1',
          score_total: 59,
          scan_checks: [
            {
              id: 'chk-1',
              check_type: 'DMARC',
              category: 'SECURITY',
              status: 'FAIL',
              score: 0,
              max_score: 20,
              summary: 'No DMARC record found.',
              observed_value: null,
              expected_condition: 'Published DMARC policy',
              recommendation_code: 'ADD_DMARC_RECORD',
              error_reason: null,
              details: {},
            },
          ],
          findings: [],
        }),
      },
      fix_plans: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'plan-1',
          fix_plan_steps: [{ id: 'step-1', unlocked: false, ...step }],
        }),
      },
      fix_plan_steps: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    }) as unknown as PrismaService;

  it('verifies by the persisted check_type, independent of step_order', async () => {
    const prisma = buildVerifyPrisma({ step_order: 99, check_type: 'DMARC' });
    (
      scanRecheckService.isSupportedCheckType as unknown as jest.Mock
    ).mockReturnValue(true);
    recheckSingleCheck.mockResolvedValue({ outcome: 'NOT_YET' });
    const service = new FixPlanService(
      prisma,
      new FixWizardGeneratorService(),
      scanRecheckService,
      new WorkspaceAccessService(prisma),
    );
    await expect(
      service.verifyStep('scan-1', 'step-1', 'owner-user'),
    ).resolves.toMatchObject({ outcome: 'NOT_YET' });
    expect(recheckSingleCheck).toHaveBeenLastCalledWith(
      expect.objectContaining({ checkType: 'DMARC' }),
    );
  });

  it('backfills check_type for legacy steps that have none', async () => {
    const prisma = buildVerifyPrisma({ step_order: 1, check_type: null });
    (
      scanRecheckService.isSupportedCheckType as unknown as jest.Mock
    ).mockReturnValue(true);
    recheckSingleCheck.mockResolvedValue({ outcome: 'NOT_YET' });
    const service = new FixPlanService(
      prisma,
      new FixWizardGeneratorService(),
      scanRecheckService,
      new WorkspaceAccessService(prisma),
    );
    await service.verifyStep('scan-1', 'step-1', 'owner-user');
    // eslint-disable-next-line @typescript-eslint/unbound-method
    expect(prisma.fix_plan_steps.updateMany).toHaveBeenCalledWith({
      where: { id: 'step-1', check_type: null },
      data: { check_type: 'DMARC' },
    });
  });

  it('pre-fills no MTA-STS/TLS-RPT value (prerequisite first) and never suggests a guessed CAA issuer', () => {
    const plan = new FixWizardGeneratorService().generateFromScan({
      scanId: 'scan-1',
      domain: 'example.com',
      checks: [
        {
          checkType: 'MTA_STS',
          status: 'FAIL',
          summary: 'missing',
          observedValue: null,
          recommendationCode: null,
          evidence: null,
        },
        {
          checkType: 'TLS_RPT',
          status: 'WARN',
          summary: 'missing',
          observedValue: null,
          recommendationCode: null,
          evidence: null,
        },
        {
          checkType: 'CAA',
          status: 'WARN',
          summary: 'missing',
          observedValue: null,
          recommendationCode: null,
          evidence: null,
        },
      ],
      findings: [],
    });
    const sts = plan.steps.find((x) => x.checkType === 'MTA_STS');
    expect(sts?.copyValue).toBeNull();
    expect(sts?.recommendedValue).toBeNull();
    expect(sts?.host).toBe('_mta-sts.example.com');
    expect(sts?.instructions.join(' ')).toMatch(/Prerequisite/);
    const rpt = plan.steps.find((x) => x.checkType === 'TLS_RPT');
    expect(rpt?.copyValue).toBeNull();
    expect(rpt?.recommendedValue).toBeNull();
    const caa = plan.steps.find((x) => x.checkType === 'CAA');
    expect(caa).toBeDefined();
    expect(caa?.recommendedValue ?? null).toBeNull();
  });

  it('derives CAA from the certificate issuer and MX from a single detected provider, never otherwise', () => {
    const gen = new FixWizardGeneratorService();
    const mk = (spfSenders: string[], issuer: string | null) =>
      gen.generateFromScan({
        scanId: 's',
        domain: 'shop.example',
        checks: [
          {
            checkType: 'SPF',
            status: 'PASS',
            summary: '',
            observedValue: null,
            recommendationCode: null,
            evidence: { detectedSenders: spfSenders },
          },
          {
            checkType: 'TLS_CERTIFICATE',
            status: 'PASS',
            summary: '',
            observedValue: null,
            recommendationCode: null,
            evidence: { website: { certificate: { issuer } } },
          },
          {
            checkType: 'CAA',
            status: 'WARN',
            summary: 'x',
            observedValue: null,
            recommendationCode: null,
            evidence: null,
          },
          {
            checkType: 'MX',
            status: 'FAIL',
            summary: 'x',
            observedValue: null,
            recommendationCode: null,
            evidence: null,
          },
        ],
        findings: [],
      });
    const known = mk(['Microsoft 365'], "Let's Encrypt");
    expect(
      known.steps.find((x) => x.checkType === 'CAA')?.recommendedValue,
    ).toBe('0 issue "letsencrypt.org"');
    expect(
      known.steps.find((x) => x.checkType === 'MX')?.recommendedValue,
    ).toBe('0 shop-example.mail.protection.outlook.com.');
    const unknown = mk(
      ['Google Workspace', 'Microsoft 365'],
      'Some Private CA',
    );
    expect(unknown.steps.find((x) => x.checkType === 'CAA')).toBeDefined();
    expect(
      unknown.steps.find((x) => x.checkType === 'CAA')?.recommendedValue ??
        null,
    ).toBeNull();
    expect(
      unknown.steps.find((x) => x.checkType === 'MX')?.recommendedValue ?? null,
    ).toBeNull();
  });

  it("exposes each step's checkType so the UI can deep-link a finding to its step", async () => {
    const prisma = {
      scans: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'scan-1',
          user_id: 'owner-user',
          normalized_domain: 'example.com',
          scan_checks: [],
          findings: [],
        }),
      },
      fix_plans: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'plan-1',
          scan_id: 'scan-1',
          dns_host: null,
          platforms: [],
          headline: null,
          created_at: new Date('2026-12-01T00:00:00Z'),
          fix_plan_steps: [
            {
              id: 'step-1',
              step_order: 1,
              check_type: 'SPF',
              title: 'Fix SPF',
              location: null,
              timing: null,
              record_text: null,
              unlocked: false,
              scan_recheck_results: [],
            },
            {
              id: 'step-2',
              step_order: 2,
              check_type: null,
              title: 'Legacy step',
              location: null,
              timing: null,
              record_text: null,
              unlocked: false,
              scan_recheck_results: [],
            },
          ],
        }),
      },
    } as unknown as PrismaService;
    const service = new FixPlanService(
      prisma,
      new FixWizardGeneratorService(),
      scanRecheckService,
      new WorkspaceAccessService(prisma),
    );
    const plan = await service.getFixPlan('scan-1', 'owner-user');
    expect(plan.steps[0]).toMatchObject({ id: 'step-1', checkType: 'SPF' });
    expect(plan.steps[1]).toMatchObject({ id: 'step-2', checkType: null });
  });
});
