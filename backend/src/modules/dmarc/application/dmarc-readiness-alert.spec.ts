import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import { DnsResolver } from '../../../infrastructure/dns/dns-resolver.interface';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { StoragePort } from '../../../infrastructure/storage/storage.port';
import { EntitlementsService } from '../../billing/application/entitlements.service';
import { WorkspaceAlertsService } from '../../notifications/application/workspace-alerts.service';
import { DmarcReportParserService } from './dmarc-report-parser.service';
import { DmarcService } from './dmarc.service';

const rec = {
  provider_hint: 'Klaviyo',
  source_ip: '198.51.100.10',
  message_count: 100,
  dmarc_pass: true,
  spf_result: 'PASS',
  dkim_result: 'PASS',
  spf_domain: null,
  dkim_domains: [],
};

function build(
  opts: { previous?: string | null; entitled?: boolean; throws?: boolean } = {},
) {
  const prisma = {
    domains: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'dom-1',
        name: 'seller.example',
        workspace_id: 'ws-1',
      }),
    },
    dmarc_reports: {
      findMany: jest.fn().mockResolvedValue([
        {
          begin_date: new Date('2026-12-01T00:00:00Z'),
          end_date: new Date('2026-12-08T00:00:00Z'),
        },
      ]),
    },
    dmarc_report_records: { findMany: jest.fn().mockResolvedValue([rec]) },
    dmarc_senders: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: 's1',
          provider_key: 'provider:klaviyo',
          provider_name: 'Klaviyo',
          classification: 'IDENTIFIED',
          total_messages: 100,
          passing_messages: 100,
          failing_messages: 0,
          dmarc_pass_count: 100,
          dmarc_sender_decisions: { status: 'APPROVED' },
        },
      ]),
    },
    dmarc_readiness_snapshots: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          opts.previous === undefined
            ? null
            : opts.previous === null
              ? null
              : { status: opts.previous },
        ),
      create: jest.fn().mockResolvedValue({ id: 'snap-9' }),
    },
  };
  const alerts = {
    notifyAdmins: opts.throws
      ? jest.fn().mockRejectedValue(new Error('boom'))
      : jest.fn().mockResolvedValue(undefined),
  };
  const entitlements = {
    getWorkspaceIdForDomain: jest.fn().mockResolvedValue('ws-1'),
    canProcessContinuousDmarc: jest
      .fn()
      .mockResolvedValue({ allowed: opts.entitled ?? true }),
  };
  const service = new DmarcService(
    prisma as unknown as PrismaService,
    new DmarcReportParserService(),
    {} as unknown as Queue,
    {} as unknown as StoragePort,
    {
      resolveTxt: jest.fn().mockResolvedValue([['v=DMARC1; p=none']]),
      resolvePtr: jest.fn().mockResolvedValue([]),
    } as unknown as DnsResolver,
    { get: (_k: string, d: unknown) => d } as unknown as ConfigService,
    undefined,
    entitlements as unknown as EntitlementsService,
    alerts as unknown as WorkspaceAlertsService,
  );
  const run = (persist: boolean) =>
    (
      service as unknown as {
        recalculateReadiness: (
          id: string,
          o: { persistSnapshot: boolean },
        ) => Promise<{ status: string }>;
      }
    ).recalculateReadiness('dom-1', { persistSnapshot: persist });
  return { run, alerts, prisma };
}

describe('DMARC readiness alert', () => {
  it('raises one LOW alert when a Protect domain becomes ready', async () => {
    const t = build({ previous: 'ACTION_REQUIRED' });
    const res = await t.run(true);
    expect(res.status).toBe('READY_FOR_QUARANTINE');
    expect(t.alerts.notifyAdmins).toHaveBeenCalledTimes(1);
    expect(t.alerts.notifyAdmins).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: 'ws-1',
        domainId: 'dom-1',
        type: 'DMARC_READY_TO_ENFORCE',
        severity: 'LOW',
        dedupeSeed: 'dom-1:snap-9',
      }),
    );
  });

  it('alerts when there was no earlier snapshot', async () => {
    const t = build({ previous: null });
    await t.run(true);
    expect(t.alerts.notifyAdmins).toHaveBeenCalledTimes(1);
  });

  it('does not alert again when it was already ready', async () => {
    const t = build({ previous: 'READY_FOR_QUARANTINE' });
    await t.run(true);
    expect(t.alerts.notifyAdmins).not.toHaveBeenCalled();
  });

  it('does not alert without a Protect entitlement', async () => {
    const t = build({ previous: 'ACTION_REQUIRED', entitled: false });
    await t.run(true);
    expect(t.alerts.notifyAdmins).not.toHaveBeenCalled();
  });

  it('does not alert on a read-only readiness request', async () => {
    const t = build({ previous: 'ACTION_REQUIRED' });
    await t.run(false);
    expect(t.alerts.notifyAdmins).not.toHaveBeenCalled();
    expect(t.prisma.dmarc_readiness_snapshots.create).not.toHaveBeenCalled();
  });

  it('does not alert (or fail) when the previous snapshot cannot be read', async () => {
    const t = build();
    t.prisma.dmarc_readiness_snapshots.findFirst.mockRejectedValue(
      new Error('db'),
    );
    await expect(t.run(true)).resolves.toBeDefined();
    expect(t.alerts.notifyAdmins).not.toHaveBeenCalled();
  });

  it('never fails report processing when the alert raiser throws', async () => {
    const t = build({ previous: 'ACTION_REQUIRED', throws: true });
    await expect(t.run(true)).resolves.toBeDefined();
    expect(t.prisma.dmarc_readiness_snapshots.create).toHaveBeenCalledTimes(1);
  });
});
