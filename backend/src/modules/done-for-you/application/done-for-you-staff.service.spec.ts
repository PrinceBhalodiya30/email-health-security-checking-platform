import { ConflictException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { DoneForYouJobsService } from './done-for-you-jobs.service';
import { DoneForYouStaffService } from './done-for-you-staff.service';

/** Order metadata where the customer approved exactly these fixes. */
function approvedMeta(fixes: string[], extra: Record<string, unknown> = {}) {
  return {
    fixesApproval: {
      approvedAt: '2026-01-01T00:00:00Z',
      approvedByUserId: 'u1',
      fixesSnapshot: fixes,
    },
    ...extra,
  };
}

function orderWith(metadata: Record<string, unknown> | null) {
  return { id: 'ord-1', status: 'PAID', domain_name: 'shop.example', metadata };
}

function build(
  job: Record<string, unknown> | null,
  over: {
    scan?: unknown;
    plan?: unknown;
    staff?: unknown;
    dns?: unknown[];
  } = {},
) {
  const jobRow = job && {
    id: 'job-1',
    order_id: 'ord-1',
    domain_id: 'dom-1',
    status: 'QUEUED',
    started_at: null,
    before_scan_id: 'scan-b',
    after_scan_id: null,
    dns_fix_proposals: [],
    cloudflare_dns_changes: [],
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
    // The before-scan (scan-b) is older than the after-scan, as a real before/after pair is.
    completed_at: new Date(id === 'scan-b' ? '2026-01-01' : '2026-01-02'),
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
    dns_records: {
      findMany: jest.fn().mockResolvedValue([
        {
          scan_id: 'scan-b',
          query_name: 'shop.example',
          record_type: 'TXT',
          rcode: 'NOERROR',
          answers: [],
        },
        {
          scan_id: 'scan-a',
          query_name: 'shop.example',
          record_type: 'TXT',
          rcode: 'NOERROR',
          answers: ['v=spf1 -all'],
        },
      ]),
    },
    scan_checks: {
      findMany: jest.fn().mockResolvedValue([
        { check_type: 'SPF', status: 'PASS', summary: 'ok' },
        { check_type: 'DMARC', status: 'WARN', summary: 'p=none' },
      ]),
    },
    orders: { update: jest.fn().mockResolvedValue({}) },
    cloudflare_dns_changes: {
      findMany: jest.fn().mockResolvedValue(over.dns ?? []),
    },
    $executeRaw: jest.fn().mockResolvedValue(1),
    $queryRaw: jest.fn().mockResolvedValue([]),
    audit_logs: { create: jest.fn().mockResolvedValue({}) },
    $transaction: jest
      .fn()
      .mockImplementation((fn: (tx: unknown) => Promise<unknown>) =>
        fn(prisma),
      ),
  };
  const jobs = {
    enqueueStatusEmail: jest.fn().mockResolvedValue(true),
    recordWaiting: jest.fn().mockResolvedValue(undefined),
    scheduleFollowUp: jest.fn().mockResolvedValue(true),
  };
  const service = new DoneForYouStaffService(
    prisma as unknown as PrismaService,
    jobs as unknown as DoneForYouJobsService,
  );
  jest.spyOn(service, 'getJob').mockResolvedValue({} as never);
  return { service, prisma, jobs };
}

/** Values written with setMetadataKey: the key and its JSON, from the tagged-template call. */
function writtenKeys(prisma: { $executeRaw: jest.Mock }) {
  const out: Record<string, unknown> = {};
  for (const call of prisma.$executeRaw.mock.calls as unknown[][]) {
    const [, key, json] = call as [unknown, string, string, string];
    out[key] = JSON.parse(json);
  }
  return out;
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
    const audit = prisma.audit_logs.create.mock.calls[0] as [
      { data: { after: { changes: Record<string, unknown> } } },
    ];
    expect(audit[0].data.after.changes.status).toEqual({
      before: 'QUEUED',
      after: 'IN_PROGRESS',
    });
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

  it('queues a customer email when a job starts waiting on the customer, and nothing for other moves', async () => {
    const waiting = build({ status: 'IN_PROGRESS' });
    await waiting.service.updateJob('a', 'job-1', {
      status: 'AWAITING_CUSTOMER',
    });
    expect(waiting.jobs.enqueueStatusEmail).toHaveBeenCalledWith(
      'ord-1',
      'AWAITING_CUSTOMER',
      expect.any(String),
      expect.any(Date),
    );
    expect(waiting.jobs.scheduleFollowUp).not.toHaveBeenCalled();

    const started = build({});
    await started.service.updateJob('a', 'job-1', { status: 'IN_PROGRESS' });
    expect(started.jobs.enqueueStatusEmail).toHaveBeenCalledWith(
      'ord-1',
      'IN_PROGRESS',
      expect.any(String),
      expect.any(Date),
    );

    const noChange = build({ status: 'IN_PROGRESS' });
    await noChange.service.updateJob('a', 'job-1', { internalNotes: 'x' });
    expect(noChange.jobs.enqueueStatusEmail).not.toHaveBeenCalled();
  });

  it('does not notify when the update is rejected', async () => {
    const { service, jobs } = build({ status: 'IN_PROGRESS' });
    await expect(
      service.updateJob('a', 'job-1', { status: 'DONE' }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(jobs.enqueueStatusEmail).not.toHaveBeenCalled();
    expect(jobs.scheduleFollowUp).not.toHaveBeenCalled();
  });

  it('on DONE emails the customer and schedules exactly one follow-up scan', async () => {
    const { service, jobs } = build({
      status: 'IN_PROGRESS',
      after_scan_id: 'scan-a',
      orders: orderWith(approvedMeta(['Publish SPF'])),
    });
    await service.updateJob('a', 'job-1', {
      status: 'DONE',
      agreedFixes: ['Publish SPF'],
    });
    expect(jobs.enqueueStatusEmail).toHaveBeenCalledWith(
      'ord-1',
      'DONE',
      expect.any(String),
      expect.any(Date),
    );
    expect(jobs.scheduleFollowUp).toHaveBeenCalledTimes(1);
    expect(jobs.scheduleFollowUp).toHaveBeenCalledWith(
      'job-1',
      'ord-1',
      expect.any(Date),
    );
  });

  it('completing with both scans freezes a completion report on the order', async () => {
    const { service, prisma } = build({
      status: 'IN_PROGRESS',
      after_scan_id: 'scan-a',
      orders: orderWith(approvedMeta(['Publish SPF', 'Enable DMARC'])),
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
    // Only the changed keys are written, never the whole metadata document.
    expect(prisma.orders.update).not.toHaveBeenCalled();
    const report = writtenKeys(prisma).completionReport as {
      scoreChange: number;
      agreedFixes: string[];
    };
    expect(report.scoreChange).toBe(50);
    expect(report.agreedFixes).toEqual(['Publish SPF', 'Enable DMARC']);
  });

  it('freezes DNS, outstanding and platform evidence into the completion report', async () => {
    const { service, prisma } = build({
      status: 'IN_PROGRESS',
      after_scan_id: 'scan-a',
      orders: {
        id: 'ord-1',
        status: 'PAID',
        domain_name: 'shop.example',
        metadata: approvedMeta(['Publish SPF'], {
          scope: { platforms: ['KLAVIYO', 'SHOPIFY'], authorisation: {} },
        }),
      },
    });
    await service.updateJob('a', 'job-1', {
      status: 'DONE',
      agreedFixes: ['Publish SPF'],
      platformEvidence: [{ platform: 'KLAVIYO', note: 'DKIM verified' }],
      platformEvidenceWaiver: 'Shopify has no sender settings to change',
    });
    const r = writtenKeys(prisma).completionReport as {
      dnsEvidence: { changes: { name: string; change: string }[] };
      outstanding: { items: { checkType: string; status: string }[] };
      platformEvidence: { platform: string; note: string | null }[];
    };
    expect(r.dnsEvidence.changes).toEqual([
      expect.objectContaining({ name: 'shop.example', change: 'ADDED' }),
    ]);
    expect(r.outstanding.items).toEqual([
      expect.objectContaining({ checkType: 'DMARC', status: 'WARNING' }),
    ]);
    expect(r.platformEvidence).toEqual([
      expect.objectContaining({ platform: 'KLAVIYO', note: 'DKIM verified' }),
      expect.objectContaining({ platform: 'SHOPIFY', note: null }),
    ]);
  });

  it('refuses to complete without agreed fixes recorded', async () => {
    const { service, prisma } = build({
      status: 'IN_PROGRESS',
      after_scan_id: 'scan-a',
    });
    await expect(
      service.updateJob('a', 'job-1', { status: 'DONE' }),
    ).rejects.toThrow('fixes agreed with the customer');
    expect(prisma.service_jobs.update).not.toHaveBeenCalled();
  });

  it('refuses an after-scan that is not newer than the before-scan', async () => {
    const { service, prisma } = build({
      status: 'IN_PROGRESS',
      before_scan_id: 'scan-a',
      after_scan_id: 'scan-b',
    });
    await expect(
      service.updateJob('a', 'job-1', {
        status: 'DONE',
        agreedFixes: ['Publish SPF'],
      }),
    ).rejects.toThrow('later than the before-scan');
    expect(prisma.service_jobs.update).not.toHaveBeenCalled();
  });

  it('refuses an after-scan taken before the work started', async () => {
    const { service } = build({
      status: 'IN_PROGRESS',
      started_at: new Date('2026-02-01'),
      after_scan_id: 'scan-a',
    });
    await expect(
      service.updateJob('a', 'job-1', {
        status: 'DONE',
        agreedFixes: ['Publish SPF'],
      }),
    ).rejects.toThrow('after the work started');
  });

  describe('reopenJob', () => {
    it('re-opens a DONE job, clears the report and audits the reason', async () => {
      const { service, prisma } = build({
        status: 'DONE',
        completed_at: new Date('2026-01-03'),
      });
      await service.reopenJob('admin-1', 'job-1', 'Completed by mistake');
      const upd = prisma.service_jobs.update.mock.calls[0] as [
        { data: { status: string; completed_at: null } },
      ];
      expect(upd[0].data).toEqual({
        status: 'IN_PROGRESS',
        completed_at: null,
      });
      expect(writtenKeys(prisma).completionReport).toBeNull();
      expect(prisma.audit_logs.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ action: 'done_for_you.job_reopened' }),
      });
    });

    it('refuses jobs that are not DONE and refunded orders', async () => {
      await expect(
        build({ status: 'IN_PROGRESS' }).service.reopenJob(
          'a',
          'job-1',
          'reason here ok',
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      await expect(
        build({
          status: 'DONE',
          orders: {
            id: 'o',
            status: 'REFUNDED',
            domain_name: 'd',
            metadata: null,
          },
        }).service.reopenJob('a', 'job-1', 'reason here ok'),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('completion gate', () => {
    const base = {
      status: 'IN_PROGRESS',
      after_scan_id: 'scan-a',
    };
    it('409s when the customer has not approved the agreed fixes', async () => {
      const { service, prisma } = build({
        ...base,
        orders: orderWith({}),
      });
      await expect(
        service.updateJob('a', 'job-1', {
          status: 'DONE',
          agreedFixes: ['x'],
        }),
      ).rejects.toThrow('not approved');
      expect(prisma.service_jobs.update).not.toHaveBeenCalled();
    });

    it('409s when staff changed the fixes after the customer approved', async () => {
      const { service } = build({
        ...base,
        orders: orderWith(approvedMeta(['Publish SPF'])),
      });
      await expect(
        service.updateJob('a', 'job-1', {
          status: 'DONE',
          agreedFixes: ['Publish SPF', 'Something new'],
        }),
      ).rejects.toThrow('not approved');
    });

    it('409s while a DNS change is pending or failed', async () => {
      const { service } = build(
        { ...base, orders: orderWith(approvedMeta(['x'])) },
        {
          dns: [{ status: 'FAILED', verified_at: null, completed_at: null }],
        },
      );
      await expect(
        service.updateJob('a', 'job-1', {
          status: 'DONE',
          agreedFixes: ['x'],
        }),
      ).rejects.toThrow('DNS change');
    });

    it('freezes the verified DNS edits (exact before/after) into the completion report', async () => {
      const { service, prisma } = build(
        { ...base, orders: orderWith(approvedMeta(['x'])) },
        {
          dns: [
            {
              status: 'VERIFIED',
              verified_at: new Date('2026-01-01T12:00:00Z'),
              completed_at: new Date('2026-01-01T12:00:00Z'),
              created_at: new Date('2026-01-01T11:59:00Z'),
              action: 'SPF_ADD_SERVICE',
              service: 'KLAVIYO',
              changes: [
                {
                  op: 'update',
                  type: 'TXT',
                  name: 'shop.example',
                  before: 'v=spf1 -all',
                  after: 'v=spf1 include:x -all',
                },
                { op: 'noop', type: 'TXT', name: 'ignored' },
              ],
            },
            // A pending change would have blocked completion, so only verified ones are reported.
          ],
        },
      );
      await service.updateJob('a', 'job-1', {
        status: 'DONE',
        agreedFixes: ['x'],
      });
      const report = writtenKeys(prisma).completionReport as {
        appliedChanges: { action: string; records: { before: string }[] }[];
      };
      expect(report.appliedChanges).toHaveLength(1);
      expect(report.appliedChanges[0].action).toBe('SPF_ADD_SERVICE');
      expect(report.appliedChanges[0].records).toEqual([
        expect.objectContaining({ before: 'v=spf1 -all' }),
      ]);
    });

    it('409s when the after-scan predates the last verified DNS change', async () => {
      const { service } = build(
        { ...base, orders: orderWith(approvedMeta(['x'])) },
        {
          dns: [
            {
              status: 'VERIFIED',
              verified_at: new Date('2026-01-05'),
              completed_at: new Date('2026-01-05'),
            },
          ],
        },
      );
      await expect(
        service.updateJob('a', 'job-1', {
          status: 'DONE',
          agreedFixes: ['x'],
        }),
      ).rejects.toThrow('after the last verified DNS change');
    });

    it('409s without platform evidence, and an audited waiver lets it through', async () => {
      const orders = orderWith(
        approvedMeta(['x'], {
          scope: { platforms: ['KLAVIYO'], authorisation: {} },
        }),
      );
      await expect(
        build({ ...base, orders }).service.updateJob('a', 'job-1', {
          status: 'DONE',
          agreedFixes: ['x'],
        }),
      ).rejects.toThrow('KLAVIYO');
      const ok = build({ ...base, orders });
      await ok.service.updateJob('a', 'job-1', {
        status: 'DONE',
        agreedFixes: ['x'],
        platformEvidenceWaiver: 'Customer handled it themselves',
      });
      const actions = ok.prisma.audit_logs.create.mock.calls.map(
        (c: unknown[]) => (c[0] as { data: { action: string } }).data.action,
      );
      expect(actions).toContain('done_for_you.platform_evidence_waived');
    });
  });

  it('shows DNS proposals and changes linked to the job', async () => {
    const { service } = build({
      created_at: new Date('2026-12-17T00:00:00Z'),
      dns_fix_proposals: [
        {
          id: 'p1',
          status: 'APPLIED',
          action: 'SPF_ADD_SERVICE',
          service: 'KLAVIYO',
          created_at: new Date('2026-12-18T00:00:00Z'),
          applied_at: new Date('2026-12-18T01:00:00Z'),
        },
      ],
      cloudflare_dns_changes: [
        {
          id: 'c1',
          status: 'VERIFIED',
          action: 'SPF_ADD_SERVICE',
          service: 'KLAVIYO',
          changes: [{}, {}],
          created_at: new Date('2026-12-18T01:00:00Z'),
          verified_at: new Date('2026-12-18T01:05:00Z'),
          reverted_at: null,
        },
      ],
    });
    (service.getJob as unknown as jest.SpyInstance).mockRestore();
    const view = await service.getJob('job-1');
    expect(view.dnsActivity.proposals).toEqual([
      expect.objectContaining({
        id: 'p1',
        status: 'APPLIED',
        service: 'KLAVIYO',
      }),
    ]);
    expect(view.dnsActivity.changes).toEqual([
      expect.objectContaining({ id: 'c1', recordCount: 2, revertedAt: null }),
    ]);
  });
});
