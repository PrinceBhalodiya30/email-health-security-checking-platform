import { ConflictException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { DoneForYouStaffService } from './done-for-you-staff.service';

function build(
  job: Record<string, unknown> | null,
  over: { scan?: unknown; plan?: unknown; staff?: unknown } = {},
) {
  const jobRow = job && {
    id: 'job-1',
    order_id: 'ord-1',
    domain_id: 'dom-1',
    status: 'QUEUED',
    started_at: null,
    before_scan_id: 'scan-b',
    after_scan_id: null,
    fix_plan_id: null,
    customer_notes: null,
    orders: {
      id: 'ord-1',
      status: 'PAID',
      domain_name: 'shop.example',
      metadata: null,
    },
    ...job,
  };
  const scanRow = (id: string, score: number) => ({
    id,
    score_total: score,
    grade: 'B',
    completed_at: new Date('2026-01-01'),
  });
  const prisma = {
    service_jobs: {
      findUnique: jest.fn().mockResolvedValue(jobRow),
      update: jest.fn().mockResolvedValue({}),
    },
    scans: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          over.scan === undefined ? scanRow('scan-a', 90) : over.scan,
        ),
      findUniqueOrThrow: jest
        .fn()
        .mockImplementation(({ where }: { where: { id: string } }) =>
          Promise.resolve(scanRow(where.id, where.id === 'scan-b' ? 40 : 90)),
        ),
    },
    fix_plans: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          over.plan === undefined ? { id: 'plan-1' } : over.plan,
        ),
    },
    fix_plan_steps: {
      findMany: jest.fn().mockResolvedValue([{ title: 'Publish SPF' }]),
    },
    users: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          over.staff === undefined ? { id: 'staff-1' } : over.staff,
        ),
    },
    orders: { update: jest.fn().mockResolvedValue({}) },
    audit_logs: { create: jest.fn().mockResolvedValue({}) },
    $transaction: jest
      .fn()
      .mockImplementation((fn: (tx: unknown) => Promise<unknown>) =>
        fn(prisma),
      ),
  };
  const service = new DoneForYouStaffService(
    prisma as unknown as PrismaService,
  );
  jest.spyOn(service, 'getJob').mockResolvedValue({} as never);
  return { service, prisma };
}

describe('DoneForYouStaffService.updateJob', () => {
  it('404s for an unknown job', async () => {
    await expect(
      build(null).service.updateJob('a', 'job-1', {}),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('starts work: QUEUED -> IN_PROGRESS stamps started_at and writes an audit row', async () => {
    const { service, prisma } = build({});
    await service.updateJob('admin-1', 'job-1', { status: 'IN_PROGRESS' });
    const arg = prisma.service_jobs.update.mock.calls[0] as [
      { data: { status: string; started_at: Date } },
    ];
    expect(arg[0].data.status).toBe('IN_PROGRESS');
    expect(arg[0].data.started_at).toBeInstanceOf(Date);
    expect(prisma.audit_logs.create).toHaveBeenCalledTimes(1);
  });

  it('rejects illegal transitions and any edit of a closed job', async () => {
    await expect(
      build({}).service.updateJob('a', 'job-1', { status: 'DONE' }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      build({ status: 'DONE' }).service.updateJob('a', 'job-1', {
        internalNotes: 'x',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('a refunded order can only be cancelled', async () => {
    const orders = {
      id: 'o',
      status: 'REFUNDED',
      domain_name: 'd',
      metadata: null,
    };
    await expect(
      build({ status: 'IN_PROGRESS', orders }).service.updateJob('a', 'job-1', {
        status: 'AWAITING_CUSTOMER',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      build({ status: 'IN_PROGRESS', orders }).service.updateJob('a', 'job-1', {
        status: 'CANCELED',
      }),
    ).resolves.toBeDefined();
  });

  it('after/before scans must be completed scans of the job domain and differ', async () => {
    await expect(
      build({}, { scan: null }).service.updateJob('a', 'job-1', {
        afterScanId: 'scan-x',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      build({}).service.updateJob('a', 'job-1', { afterScanId: 'scan-b' }),
    ).rejects.toBeInstanceOf(ConflictException);
    const { prisma } = build({});
    const scans = prisma.scans.findFirst;
    await build({}).service.updateJob('a', 'job-1', { afterScanId: 'scan-a' });
    expect(scans).not.toHaveBeenCalled(); // different mock instance; scoping asserted below
    const b = build({});
    await b.service.updateJob('a', 'job-1', { afterScanId: 'scan-a' });
    const call = b.prisma.scans.findFirst.mock.calls[0] as [
      { where: { domain_id: string; status: { in: string[] } } },
    ];
    expect(call[0].where.domain_id).toBe('dom-1');
    expect(call[0].where.status.in).toEqual(['COMPLETE', 'PARTIAL']);
  });

  it('a fix plan from another domain is refused; only admins can be assigned', async () => {
    await expect(
      build({}, { plan: null }).service.updateJob('a', 'job-1', {
        fixPlanId: 'p',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      build({}, { staff: null }).service.updateJob('a', 'job-1', {
        assignedToUserId: 'u',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('cannot complete without both scans', async () => {
    await expect(
      build({ status: 'IN_PROGRESS' }).service.updateJob('a', 'job-1', {
        status: 'DONE',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('completing with both scans freezes a completion report on the order', async () => {
    const { service, prisma } = build({
      status: 'IN_PROGRESS',
      after_scan_id: 'scan-a',
    });
    await service.updateJob('a', 'job-1', {
      status: 'DONE',
      agreedFixes: ['Publish SPF', 'Enable DMARC'],
    });
    const upd = prisma.service_jobs.update.mock.calls[0] as [
      { data: { status: string; completed_at: Date } },
    ];
    expect(upd[0].data.status).toBe('DONE');
    expect(upd[0].data.completed_at).toBeInstanceOf(Date);
    const ord = prisma.orders.update.mock.calls[0] as [
      {
        data: {
          metadata: {
            completionReport: { scoreChange: number; agreedFixes: string[] };
          };
        };
      },
    ];
    expect(ord[0].data.metadata.completionReport.scoreChange).toBe(50);
    expect(ord[0].data.metadata.completionReport.agreedFixes).toEqual([
      'Publish SPF',
      'Enable DMARC',
    ]);
  });
});
