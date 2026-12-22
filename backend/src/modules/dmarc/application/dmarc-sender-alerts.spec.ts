import { createDmarcServices } from './dmarc-services.factory';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import { DnsResolver } from '../../../infrastructure/dns/dns-resolver.interface';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { StoragePort } from '../../../infrastructure/storage/storage.port';
import { EntitlementsService } from '../../billing/application/entitlements.service';
import { WorkspaceAlertsService } from '../../notifications/application/workspace-alerts.service';
import { DmarcReportParserService } from './dmarc-report-parser.service';

type Rec = {
  provider_hint: string | null;
  source_ip: string;
  message_count: number;
  dmarc_pass: boolean;
  disposition: 'NONE' | 'QUARANTINE' | 'REJECT';
};

const rec = (over: Partial<Rec>): Rec & Record<string, unknown> => ({
  provider_hint: 'Klaviyo',
  source_ip: '198.51.100.10',
  message_count: 20,
  dmarc_pass: false,
  disposition: 'NONE',
  reverse_dns: null,
  spf_result: 'FAIL',
  dkim_result: 'FAIL',
  spf_domain: null,
  dkim_domains: [],
  spf_aligned: false,
  dkim_aligned: false,
  ...over,
});

function build(opts: {
  records: Array<Rec & Record<string, unknown>>;
  sender?: {
    passing_messages: number;
    status?: 'APPROVED' | 'BLOCKED' | 'IGNORED' | 'UNREVIEWED';
  } | null;
  entitled?: boolean;
  endDate?: Date;
}) {
  const prisma = {
    dmarc_reports: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'rep-1',
        begin_date: new Date('2026-12-17T00:00:00Z'),
        end_date: opts.endDate ?? new Date(),
      }),
    },
    domains: {
      findUnique: jest.fn().mockResolvedValue({ workspace_id: 'ws-1' }),
    },
    dmarc_report_records: {
      findMany: jest.fn().mockResolvedValue(opts.records),
    },
    dmarc_senders: {
      findMany: jest
        .fn()
        .mockImplementation(
          ({ where }: { where: { provider_key: { in: string[] } } }) =>
            Promise.resolve(
              opts.sender
                ? [
                    {
                      provider_key: where.provider_key.in[0],
                      passing_messages: opts.sender.passing_messages,
                      dmarc_sender_decisions: opts.sender.status
                        ? { status: opts.sender.status }
                        : null,
                    },
                  ]
                : [],
            ),
        ),
    },
  };
  const alerts = { notifyAdmins: jest.fn().mockResolvedValue(undefined) };
  const entitlements = {
    getWorkspaceIdForDomain: jest.fn().mockResolvedValue('ws-1'),
    canProcessContinuousDmarc: jest
      .fn()
      .mockResolvedValue({ allowed: opts.entitled ?? true }),
  };
  const services = createDmarcServices({
    prisma: prisma as unknown as PrismaService,
    parser: new DmarcReportParserService(),
    queue: {} as unknown as Queue,
    storage: {} as unknown as StoragePort,
    dns: {} as unknown as DnsResolver,
    config: { get: (_k: string, d: unknown) => d } as unknown as ConfigService,
    entitlements: entitlements as unknown as EntitlementsService,
    workspaceAlerts: alerts as unknown as WorkspaceAlertsService,
  });
  const run = () =>
    services.alerts.raiseSenderAlerts('dom-1', 'seller.example', 'imp-1');
  return { run, alerts, prisma };
}

const types = (alerts: { notifyAdmins: jest.Mock }) =>
  alerts.notifyAdmins.mock.calls.map(
    (c: unknown[]) => (c[0] as { type: string }).type,
  );

describe('DMARC sender-level alerts', () => {
  it('raises SENDER_FAILING for a previously passing sender now failing', async () => {
    const t = build({
      records: [rec({})],
      sender: { passing_messages: 500, status: undefined },
    });
    await t.run();
    expect(types(t.alerts)).toEqual(['SENDER_FAILING']);
    const input = (
      t.alerts.notifyAdmins.mock.calls[0] as [{ dedupeSeed: string }]
    )[0];
    expect(input.dedupeSeed).toContain('SENDER_FAILING:dom-1:');
    expect(input.dedupeSeed).toContain('2026-12-17T00:00:00.000Z');
  });

  it('uses the same deterministic dedupe seed when the report is processed again', async () => {
    const end = new Date();
    const a = build({
      records: [rec({})],
      sender: { passing_messages: 500 },
      endDate: end,
    });
    const b = build({
      records: [rec({})],
      sender: { passing_messages: 500 },
      endDate: end,
    });
    await a.run();
    await b.run();
    expect(a.alerts.notifyAdmins.mock.calls[0]).toEqual(
      b.alerts.notifyAdmins.mock.calls[0],
    );
  });

  it('raises SPOOFING_ATTEMPT for an unknown source above the failing threshold', async () => {
    const t = build({
      records: [rec({ provider_hint: null, message_count: 30 })],
      sender: null,
    });
    await t.run();
    expect(types(t.alerts)).toEqual(['SPOOFING_ATTEMPT']);
  });

  it('raises SPOOFING_ATTEMPT for a BLOCKED sender and not SENDER_FAILING', async () => {
    const t = build({
      records: [rec({ message_count: 12 })],
      sender: { passing_messages: 900, status: 'BLOCKED' },
    });
    await t.run();
    expect(types(t.alerts)).toEqual(['SPOOFING_ATTEMPT']);
  });

  it('stays quiet below thresholds and for IGNORED senders', async () => {
    const small = build({
      records: [rec({ message_count: 3 })],
      sender: { passing_messages: 500 },
    });
    await small.run();
    expect(small.alerts.notifyAdmins).not.toHaveBeenCalled();
    const ignored = build({
      records: [rec({ message_count: 50 })],
      sender: { passing_messages: 0, status: 'IGNORED' },
    });
    await ignored.run();
    expect(ignored.alerts.notifyAdmins).not.toHaveBeenCalled();
  });

  it('raises DELIVERY_FAILURE only from receiver-applied quarantine/reject on a trusted sender', async () => {
    const t = build({
      records: [rec({ message_count: 20, disposition: 'REJECT' })],
      sender: { passing_messages: 500, status: 'APPROVED' },
    });
    await t.run();
    expect(types(t.alerts).sort()).toEqual([
      'DELIVERY_FAILURE',
      'SENDER_FAILING',
    ]);
    const none = build({
      records: [rec({ message_count: 20, disposition: 'NONE' })],
      sender: { passing_messages: 500, status: 'APPROVED' },
    });
    await none.run();
    expect(types(none.alerts)).toEqual(['SENDER_FAILING']);
  });

  it('does nothing without continuous-DMARC (Protect/grace) entitlement', async () => {
    const t = build({
      records: [rec({ provider_hint: null, message_count: 30 })],
      sender: null,
      entitled: false,
    });
    await t.run();
    expect(t.alerts.notifyAdmins).not.toHaveBeenCalled();
  });

  it('ignores reports whose window is older than the live-alert age limit', async () => {
    const t = build({
      records: [rec({ provider_hint: null, message_count: 30 })],
      sender: null,
      endDate: new Date(Date.now() - 30 * 86_400_000),
    });
    await t.run();
    expect(t.alerts.notifyAdmins).not.toHaveBeenCalled();
  });

  it('never throws when alert creation fails', async () => {
    const t = build({
      records: [rec({ provider_hint: null, message_count: 30 })],
      sender: null,
    });
    t.alerts.notifyAdmins.mockRejectedValue(new Error('boom'));
    await expect(t.run()).resolves.toBeUndefined();
  });
});
