import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { FixPlanService } from './fix-plan.service';
import { FixWizardGeneratorService } from './fix-wizard-generator.service';

describe('Phase 8 FixPlanService Authorisation', () => {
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

    const service = new FixPlanService(prisma, new FixWizardGeneratorService());

    await expect(
      service.createOrGetFixPlan('scan-1', 'outsider-user'),
    ).rejects.toThrow(ForbiddenException);

    (prisma.scans.findUnique as jest.Mock).mockResolvedValueOnce(null);
    await expect(service.getFixPlan('missing', 'user-1')).rejects.toThrow(
      NotFoundException,
    );
  });
});
