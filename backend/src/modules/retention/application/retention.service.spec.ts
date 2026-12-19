import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  OPERATIONAL_AUDIT_ACTIONS,
  PROTECTED_AUDIT_ACTIONS,
} from '../../../common/audit/audit-retention-tiers';
import { RetentionService } from './retention.service';

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-12-12T00:00:00.000Z');

type Model = {
  findMany: jest.Mock;
  deleteMany: jest.Mock;
  updateMany: jest.Mock;
  create: jest.Mock;
};

function model(pages: number[] = []): Model {
  // pages = successive findMany result sizes; afterwards empty.
  const findMany = jest.fn();
  pages.forEach((size, index) =>
    findMany.mockResolvedValueOnce(
      Array.from({ length: size }, (_, i) => ({ id: `r${index}-${i}` })),
    ),
  );
  findMany.mockResolvedValue([]);
  return {
    findMany,
    create: jest.fn().mockResolvedValue({}),
    deleteMany: jest.fn((args: { where: { id: { in: string[] } } }) =>
      Promise.resolve({ count: args.where.id.in.length }),
    ),
    updateMany: jest.fn((args: { where: { id: { in: string[] } } }) =>
      Promise.resolve({ count: args.where.id.in.length }),
    ),
  };
}

interface FindArgs {
  take: number;
  where: Record<string, unknown> & { OR?: unknown[] };
}
function firstFind(m: Model): FindArgs {
  return (m.findMany.mock.calls as unknown[][])[0][0] as FindArgs;
}

function build(
  env: Record<string, number> = {},
  overrides: Partial<Record<string, Model>> = {},
) {
  const tables = [
    'sessions',
    'magic_link_tokens',
    'blocklist_cache',
    'rdap_cache',
    'workspace_invitations',
    'email_headers',
    'notification_logs',
    'monitoring_history',
    'scan_recheck_results',
    'audit_logs',
  ];
  const prisma: Record<string, Model> = {};
  for (const t of tables) prisma[t] = overrides[t] ?? model();
  // Interactive transactions run the callback against the same fakes plus a
  // recorded $executeRaw, so tests can assert the audit-purge flag is set.
  const executeRaw = jest.fn().mockResolvedValue(1);
  (prisma as Record<string, unknown>).$transaction = jest.fn(
    (cb: (tx: unknown) => Promise<unknown>) =>
      cb({ ...prisma, $executeRaw: executeRaw }),
  );
  const config = {
    get: (key: string, fallback?: unknown) => env[key] ?? fallback,
  } as unknown as ConfigService;
  const service = new RetentionService(
    prisma as unknown as PrismaService,
    config,
  );
  return { service, prisma, executeRaw };
}

describe('RetentionService', () => {
  it('deletes in batches until a short page, never exceeding the batch size', async () => {
    const sessions = model([3, 3, 1]);
    const { service } = build({ RETENTION_PURGE_BATCH_SIZE: 3 }, { sessions });
    const counts = await service.purge(NOW);

    expect(counts.sessions).toBe(7);
    expect(sessions.findMany).toHaveBeenCalledTimes(3);
    for (const call of sessions.findMany.mock.calls) {
      expect((call as FindArgs[])[0].take).toBe(3);
    }
    expect(sessions.deleteMany).toHaveBeenCalledTimes(3);
  });

  it('stops after the batch cap so one run cannot loop forever', async () => {
    const sessions = model();
    sessions.findMany.mockResolvedValue([{ id: 'x' }]);
    const { service } = build({ RETENTION_PURGE_BATCH_SIZE: 1 }, { sessions });
    await service.purge(NOW);
    expect(sessions.findMany).toHaveBeenCalledTimes(200);
  });

  it('uses the payload batch size as a ceiling over the env value', () => {
    const { service } = build({ RETENTION_PURGE_BATCH_SIZE: 1000 });
    expect(service.getSettings(200).batchSize).toBe(200);
    expect(service.getSettings(5000).batchSize).toBe(1000);
  });

  it('applies the configured cut-off dates per table', async () => {
    const { service, prisma } = build();
    await service.purge(NOW);

    const where = (t: string) => firstFind(prisma[t]).where;
    const sessionsCutoff = new Date(NOW.getTime() - 30 * DAY);
    expect(where('sessions').OR).toEqual([
      { expires_at: { lt: sessionsCutoff } },
      { revoked_at: { lt: sessionsCutoff } },
    ]);
    const magicCutoff = new Date(NOW.getTime() - 1 * DAY);
    expect(where('magic_link_tokens').OR).toEqual([
      { used_at: { lt: magicCutoff } },
      { expires_at: { lt: magicCutoff } },
    ]);
    expect(where('blocklist_cache')).toEqual({ expires_at: { lt: NOW } });
    expect(where('rdap_cache')).toEqual({ expires_at: { lt: NOW } });
    expect(where('notification_logs')).toEqual({
      created_at: { lt: new Date(NOW.getTime() - 180 * DAY) },
    });
    expect(where('monitoring_history')).toEqual({
      created_at: { lt: new Date(NOW.getTime() - 400 * DAY) },
    });
    expect(where('scan_recheck_results')).toEqual({
      checked_at: { lt: new Date(NOW.getTime() - 400 * DAY) },
    });
    const inviteCutoff = new Date(NOW.getTime() - 30 * DAY);
    expect(where('workspace_invitations').OR).toEqual([
      {
        status: { in: ['ACCEPTED', 'REVOKED', 'EXPIRED'] },
        updated_at: { lt: inviteCutoff },
      },
      { expires_at: { lt: inviteCutoff } },
    ]);
  });

  it('blanks raw test-email content instead of deleting the row', async () => {
    const emailHeaders = model([2]);
    const { service } = build({}, { email_headers: emailHeaders });
    const counts = await service.purge(NOW);

    expect(counts.email_headers_raw).toBe(2);
    expect(emailHeaders.deleteMany).not.toHaveBeenCalled();
    expect(emailHeaders.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['r0-0', 'r0-1'] } },
      data: { raw: null, raw_purged_at: NOW },
    });
    const filter = firstFind(emailHeaders).where;
    expect(filter).toMatchObject({ raw: { not: null }, raw_purged_at: null });
  });

  it('does not touch audit_logs unless a max age is configured', async () => {
    const { service, prisma } = build();
    const counts = await service.purge(NOW);
    expect(prisma.audit_logs.findMany).not.toHaveBeenCalled();
    expect(counts.audit_logs).toBeUndefined();
  });

  it('never purges protected audit rows (revocations, billing) when audit purging is on', async () => {
    const audit = model([2]);
    const { service } = build(
      { RETENTION_AUDIT_LOGS_DAYS: 730 },
      { audit_logs: audit },
    );
    const counts = await service.purge(NOW);

    expect(counts.audit_logs).toBe(2);
    for (const call of audit.findMany.mock.calls) {
      const where = (call as FindArgs[])[0].where as {
        action: { in?: string[]; notIn?: string[] };
      };
      expect(where.action.in ?? []).not.toContain('scan.share_links_revoked');
      if (where.action.notIn) {
        expect(where.action.notIn).toEqual(
          expect.arrayContaining([
            'scan.share_links_revoked',
            'billing.quantity_changed',
            'audit.purged',
          ]),
        );
      }
    }
    expect(PROTECTED_AUDIT_ACTIONS).toContain('scan.share_links_revoked');
    expect(PROTECTED_AUDIT_ACTIONS).toContain('billing.reactivated');
  });

  it('applies separate cutoffs to the operational and security tiers', async () => {
    const audit = model();
    const { service } = build(
      {
        RETENTION_AUDIT_OPERATIONAL_DAYS: 365,
        RETENTION_AUDIT_SECURITY_DAYS: 730,
      },
      { audit_logs: audit },
    );
    await service.purge(NOW);
    const wheres = audit.findMany.mock.calls.map(
      (c) => (c as FindArgs[])[0].where as Record<string, unknown>,
    );
    expect(wheres).toHaveLength(2);
    expect(wheres[0].created_at).toEqual({
      lt: new Date(NOW.getTime() - 365 * DAY),
    });
    expect(wheres[0].action).toEqual({ in: [...OPERATIONAL_AUDIT_ACTIONS] });
    expect(wheres[1].created_at).toEqual({
      lt: new Date(NOW.getTime() - 730 * DAY),
    });
    expect(wheres[1].action).toEqual({
      notIn: [...PROTECTED_AUDIT_ACTIONS, ...OPERATIONAL_AUDIT_ACTIONS],
    });
  });

  it('purges only the tier that is configured', async () => {
    const audit = model();
    const { service } = build(
      { RETENTION_AUDIT_OPERATIONAL_DAYS: 365 },
      { audit_logs: audit },
    );
    await service.purge(NOW);
    expect(audit.findMany).toHaveBeenCalledTimes(1);
  });

  it('records one audit.purged row when rows were deleted, none otherwise', async () => {
    const some = model([2]);
    await build(
      { RETENTION_AUDIT_OPERATIONAL_DAYS: 365 },
      { audit_logs: some },
    ).service.purge(NOW);
    expect(some.create).toHaveBeenCalledTimes(1);
    const row = (
      some.create.mock.calls[0] as [{ data: Record<string, unknown> }]
    )[0].data;
    expect(row.action).toBe('audit.purged');

    const none = model();
    await build(
      { RETENTION_AUDIT_OPERATIONAL_DAYS: 365 },
      { audit_logs: none },
    ).service.purge(NOW);
    expect(none.create).not.toHaveBeenCalled();
  });

  it('sets the transaction-local audit purge flag in the same tx as the delete (DB-04)', async () => {
    const audit = model([2]);
    const { service, prisma, executeRaw } = build(
      { RETENTION_AUDIT_LOGS_DAYS: 730 },
      { audit_logs: audit },
    );
    await service.purge(NOW);
    expect(
      (prisma as unknown as { $transaction: jest.Mock }).$transaction,
    ).toHaveBeenCalledTimes(1);
    expect(executeRaw).toHaveBeenCalledTimes(1);
    const sql = (executeRaw.mock.calls as string[][][])[0][0].join('');
    expect(sql).toContain("set_config('app.allow_audit_purge', 'on', true)");
    // flag is set before the delete runs
    expect(executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      audit.deleteMany.mock.invocationCallOrder[0],
    );
  });

  it('never opens the audit purge window when audit retention is off', async () => {
    const { service, prisma } = build();
    await service.purge(NOW);
    expect(
      (prisma as unknown as { $transaction: jest.Mock }).$transaction,
    ).not.toHaveBeenCalled();
  });

  it('is idempotent: a second run with nothing left deletes nothing', async () => {
    const { service, prisma } = build();
    const counts = await service.purge(NOW);
    expect(Object.values(counts).every((c) => c === 0)).toBe(true);
    expect(prisma.sessions.deleteMany).not.toHaveBeenCalled();
  });
});
