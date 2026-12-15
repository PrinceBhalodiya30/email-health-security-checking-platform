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
});
