/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/unbound-method */
import { ConfigService } from '@nestjs/config';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { BasicRecommendationEngine } from '../../remediation/application/basic-recommendation.engine';
import { ScanClaimService } from '../../scans/application/scan-claim.service';
import { fakeAccess } from '../testing/fake-access';
import { WorkspaceBrandingService } from './workspace-branding.service';

const D1 = { id: 'd1', name: 'shop.example', workspace_id: 'ws-a' };

describe('Pro/Agency role enforcement regressions (4.2 / 4.4)', () => {
  const members = {
    owner: [{ workspaceId: 'ws-a', role: 'OWNER' as const }],
    admin: [{ workspaceId: 'ws-a', role: 'ADMIN' as const }],
    member: [{ workspaceId: 'ws-a', role: 'MEMBER' as const }],
    viewer: [{ workspaceId: 'ws-a', role: 'VIEWER' as const }],
    outsider: [{ workspaceId: 'ws-b', role: 'OWNER' as const }],
  };

  describe('workspace branding', () => {
    function build() {
      const { access } = fakeAccess(members, [D1]);
      const audits: unknown[] = [];
      let stored: Record<string, unknown> = {
        brand_company_name: null,
        brand_logo_url: null,
        brand_color: null,
        brand_report_footer: null,
      };
      const prisma = {
        workspaces: {
          findFirst: jest.fn(async () => stored),
          update: jest.fn(
            async ({ data }: { data: Record<string, unknown> }) => {
              stored = { ...stored, ...data };
              return stored;
            },
          ),
        },
        audit_logs: {
          create: jest.fn(async ({ data }: { data: unknown }) => {
            audits.push(data);
          }),
        },
        $transaction: jest.fn(async (ops: Promise<unknown>[]) =>
          Promise.all(ops),
        ),
      } as unknown as PrismaService;
      return {
        service: new WorkspaceBrandingService(prisma, access),
        audits,
        prisma,
      };
    }
    const input = {
      companyName: 'Acme',
      logoUrl: 'https://cdn.acme.com/l.png',
      brandColor: '#112233',
      reportFooter: 'Acme Ltd',
    };

    it.each(['member', 'viewer'])(
      '%s cannot edit branding but can read it',
      async (user) => {
        const { service, prisma } = build();
        await expect(service.update(user, 'ws-a', input)).rejects.toThrow(
          ForbiddenException,
        );
        expect(prisma.workspaces.update).not.toHaveBeenCalled();
        await expect(service.get(user, 'ws-a')).resolves.toBeDefined();
      },
    );
    it.each(['owner', 'admin'])(
      '%s can edit; change is audited with before/after',
      async (user) => {
        const { service, audits } = build();
        await service.update(user, 'ws-a', input);
        expect(await service.get(user, 'ws-a')).toMatchObject({
          companyName: 'Acme',
          brandColor: '#112233',
        });
        expect(audits[0]).toMatchObject({
          action: 'workspace.branding_updated',
          entity_id: 'ws-a',
        });
      },
    );
    it('is isolated per workspace', async () => {
      const { service } = build();
      await expect(service.get('outsider', 'ws-a')).rejects.toThrow(
        NotFoundException,
      );
      await expect(service.update('outsider', 'ws-a', input)).rejects.toThrow(
        NotFoundException,
      );
    });
    it('invalid branding is rejected before anything is written', async () => {
      const { service, prisma } = build();
      await expect(
        service.update('owner', 'ws-a', {
          ...input,
          logoUrl: 'javascript:alert(1)',
        }),
      ).rejects.toThrow();
      expect(prisma.workspaces.update).not.toHaveBeenCalled();
    });
  });

  describe('linking a scan to a workspace domain', () => {
    function build(scanOwner = 'viewer') {
      const { access } = fakeAccess(members, [D1]);
      const update = jest.fn();
      const tx = {
        scans: {
          findUnique: jest.fn().mockResolvedValue({
            id: 's1',
            user_id: scanOwner,
            normalized_domain: 'shop.example',
            domain_id: null,
          }),
          update,
        },
        domains: {
          findFirst: jest
            .fn()
            .mockResolvedValue({ id: 'd1', name: 'shop.example' }),
        },
      };
      const prisma = {
        $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
      } as unknown as PrismaService;
      const svc = new ScanClaimService(
        prisma,
        { get: jest.fn() } as unknown as ConfigService,
        new BasicRecommendationEngine(),
        access,
      );
      return { svc, update };
    }
    it('VIEWER cannot attach a scan to a workspace domain', async () => {
      const { svc, update } = build();
      await expect(
        svc.linkScanToManagedDomain('s1', 'd1', 'viewer'),
      ).rejects.toThrow(ForbiddenException);
      expect(update).not.toHaveBeenCalled();
    });
    it('MEMBER can link their own scan', async () => {
      const { svc, update } = build('member');
      await expect(
        svc.linkScanToManagedDomain('s1', 'd1', 'member'),
      ).resolves.toMatchObject({ linked: true });
      expect(update).toHaveBeenCalledTimes(1);
    });
  });
});
