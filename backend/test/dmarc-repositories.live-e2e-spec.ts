/**
 * DMARC repositories + services against REAL PostgreSQL.
 * Opt-in:  LIVE_DB_E2E=1 npm run test:e2e -- dmarc-repositories
 *
 * Why this exists: the unit specs run the DMARC services over a mocked Prisma, so
 * they cannot prove the repository queries, the advisory-lock transactions, the
 * raw SQL analytics, or the inet/citext/enum column handling actually work.
 *
 * Isolation: every test runs inside ONE interactive transaction that is ALWAYS
 * rolled back (a sentinel error), so nothing is ever committed. The repositories
 * call `prisma.$transaction(...)` themselves, which cannot nest on an interactive
 * transaction client, so they are handed a thin wrapper whose `$transaction` is a
 * SAVEPOINT / ROLLBACK TO SAVEPOINT inside the outer transaction. That keeps the
 * atomicity semantics real (a failed inner transaction rolls back its own writes
 * and leaves the outer one usable) while still committing nothing.
 *
 * Redis, storage and DNS are in-memory fakes; nothing is enqueued anywhere.
 */
import { HttpException } from '@nestjs/common';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { randomBytes, randomUUID } from 'node:crypto';
import { createDmarcServices } from '../src/modules/dmarc/application/dmarc-services.factory';
import { DmarcReportParserService } from '../src/modules/dmarc/application/dmarc-report-parser.service';
import { DmarcReportRepository } from '../src/modules/dmarc/infrastructure/dmarc-report.repository';
import { PrismaService } from '../src/infrastructure/database/prisma.service';
import { DnsResolver } from '../src/infrastructure/dns/dns-resolver.interface';
import { StoragePort } from '../src/infrastructure/storage/storage.port';

const live = process.env.LIVE_DB_E2E === '1';
const d = live ? describe : describe.skip;

class Rollback extends Error {}
const prisma = new PrismaClient();

async function inRolledBackTx(
  fn: (tx: Prisma.TransactionClient) => Promise<void>,
): Promise<void> {
  try {
    await prisma.$transaction(
      async (tx) => {
        await fn(tx);
        throw new Rollback();
      },
      { timeout: 60_000, maxWait: 10_000 },
    );
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
}

/** PrismaService stand-in over an open transaction; `$transaction` becomes a savepoint. */
function prismaOver(tx: Prisma.TransactionClient): PrismaService {
  let n = 0;
  const transaction = async <T>(
    fn: (client: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> => {
    const savepoint = `live_sp_${n++}`;
    await tx.$executeRawUnsafe(`SAVEPOINT ${savepoint}`);
    try {
      const result = await fn(tx);
      await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${savepoint}`);
      return result;
    } catch (error) {
      await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${savepoint}`);
      throw error;
    }
  };
  return new Proxy(tx, {
    get: (target, prop) => {
      if (prop === '$transaction') return transaction;
      const value = Reflect.get(target, prop) as unknown;
      return typeof value === 'function'
        ? (value as (...a: unknown[]) => unknown).bind(target)
        : value;
    },
  }) as unknown as PrismaService;
}

const DAY = 86_400;

interface ReportSpec {
  domain: string;
  reportId: string;
  /** Unix seconds. */
  begin: number;
  end: number;
  /** Changes the bytes (so the file hash differs) without changing the report. */
  salt?: string;
}

/** One passing record (klaviyo, 12 msgs) and one failing record from an unknown IP (5 msgs). */
function buildXml(spec: ReportSpec): string {
  return `<?xml version="1.0"?>
<feedback>${spec.salt ? `<!-- ${spec.salt} -->` : ''}
  <report_metadata>
    <org_name>Live Test Aggregator</org_name>
    <report_id>${spec.reportId}</report_id>
    <date_range><begin>${spec.begin}</begin><end>${spec.end}</end></date_range>
  </report_metadata>
  <policy_published><domain>${spec.domain}</domain><adkim>r</adkim><aspf>r</aspf><p>none</p><pct>100</pct></policy_published>
  <record>
    <row><source_ip>192.0.2.10</source_ip><count>12</count>
      <policy_evaluated><disposition>none</disposition><dkim>pass</dkim><spf>pass</spf></policy_evaluated>
    </row>
    <identifiers><header_from>${spec.domain}</header_from><envelope_from>bounce.klaviyo.com</envelope_from></identifiers>
    <auth_results>
      <dkim><domain>klaviyo.com</domain><result>pass</result></dkim>
      <spf><domain>klaviyo.com</domain><result>pass</result></spf>
    </auth_results>
  </record>
  <record>
    <row><source_ip>198.51.100.7</source_ip><count>5</count>
      <policy_evaluated><disposition>none</disposition><dkim>fail</dkim><spf>fail</spf></policy_evaluated>
    </row>
    <identifiers><header_from>${spec.domain}</header_from><envelope_from>unknown.example</envelope_from></identifiers>
    <auth_results>
      <dkim><domain>unknown.example</domain><result>fail</result></dkim>
      <spf><domain>unknown.example</domain><result>fail</result></spf>
    </auth_results>
  </record>
</feedback>`;
}

function fakeStorage() {
  const objects = new Map<string, Buffer>();
  const port: StoragePort = {
    putObject: jest.fn((input) => {
      objects.set(input.storageKey, Buffer.from(input.content));
      return Promise.resolve({
        storageKey: input.storageKey,
        sizeBytes: input.content.byteLength,
      } as never);
    }),
    getObject: jest.fn((key: string) =>
      Promise.resolve(objects.get(key) ?? null),
    ),
    deleteObject: jest.fn((key: string) => {
      objects.delete(key);
      return Promise.resolve();
    }),
  };
  return { port, objects };
}

async function harness(
  tx: Prisma.TransactionClient,
  config: Record<string, unknown> = {},
) {
  const tag = randomUUID().slice(0, 8);
  const user = await tx.users.create({
    data: { email: `dmarc-live-${tag}@example.invalid` },
  });
  const ws = await tx.workspaces.create({
    data: { name: `dmarc-live-${tag}`, created_by_user_id: user.id },
  });
  const domain = await tx.domains.create({
    data: {
      name: `live-${tag}.example.invalid`,
      user_id: user.id,
      workspace_id: ws.id,
    },
  });

  const storage = fakeStorage();
  const queue = {
    add: jest.fn().mockResolvedValue({}),
    getJob: jest.fn().mockResolvedValue(undefined),
    getJobs: jest.fn().mockResolvedValue([]),
  };
  const dns = {
    resolveTxt: jest.fn().mockResolvedValue([['v=DMARC1; p=none']]),
  } as unknown as DnsResolver;
  const db = prismaOver(tx);
  const services = createDmarcServices({
    prisma: db,
    parser: new DmarcReportParserService(),
    queue: queue as never,
    storage: storage.port,
    dns,
    config: {
      get: (key: string, fallback?: unknown) => config[key] ?? fallback,
    } as never,
  });

  const now = Math.floor(Date.now() / 1000);
  const dayStart = now - (now % DAY) - 2 * DAY;
  let seq = 0;

  /** Stores the file and inserts a QUEUED manual-upload import row for it. */
  async function seedImport(
    xml: string,
    over: Partial<Prisma.dmarc_report_importsUncheckedCreateInput> = {},
  ) {
    const key = `live/${tag}/${seq++}.xml`;
    storage.objects.set(key, Buffer.from(xml));
    return tx.dmarc_report_imports.create({
      data: {
        domain_id: domain.id,
        user_id: user.id,
        source: 'MANUAL_UPLOAD',
        original_name: 'report.xml',
        mime_type: 'application/xml',
        size_bytes: BigInt(Buffer.byteLength(xml)),
        sha256: randomBytes(32).toString('hex'),
        storage_key: key,
        status: 'QUEUED',
        ...over,
      },
    });
  }

  const spec = (over: Partial<ReportSpec> = {}): ReportSpec => ({
    domain: domain.name,
    reportId: `live-${tag}`,
    begin: dayStart,
    end: dayStart + DAY,
    ...over,
  });

  return {
    tx,
    db,
    tag,
    user,
    ws,
    domain,
    storage,
    queue,
    dns,
    services,
    seedImport,
    spec,
  };
}

d('DMARC repositories (real PostgreSQL, always rolled back)', () => {
  afterAll(() => prisma.$disconnect());

  it('processes a report end to end: report, inet records, sender aggregates, readiness snapshot', async () => {
    await inRolledBackTx(async (tx) => {
      const h = await harness(tx);
      const imp = await h.seedImport(buildXml(h.spec()));

      const result = await h.services.processing.processImport(imp.id);
      expect(result).toEqual({ outcome: 'PROCESSED' });

      const row = await tx.dmarc_report_imports.findUniqueOrThrow({
        where: { id: imp.id },
      });
      expect(row.status).toBe('PROCESSED');
      expect(row.processed_at).not.toBeNull();

      const report = await tx.dmarc_reports.findUniqueOrThrow({
        where: { import_id: imp.id },
        include: { dmarc_report_records: true },
      });
      expect(report.dmarc_report_records).toHaveLength(2);
      const ips = await tx.$queryRaw<Array<{ ip: string }>>`
        SELECT host(source_ip) AS ip FROM dmarc_report_records
        WHERE report_id = ${report.id} ORDER BY message_count DESC`;
      expect(ips.map((r) => r.ip)).toEqual(['192.0.2.10', '198.51.100.7']);

      const senders = await tx.dmarc_senders.findMany({
        where: { domain_id: h.domain.id },
      });
      expect(senders.length).toBeGreaterThanOrEqual(2);
      expect(senders.reduce((s, r) => s + r.total_messages, 0)).toBe(17);
      expect(senders.reduce((s, r) => s + r.failing_messages, 0)).toBe(5);

      const snapshots = await tx.dmarc_readiness_snapshots.findMany({
        where: { domain_id: h.domain.id },
      });
      expect(snapshots).toHaveLength(1);
      // One day of data is below the 7-day coverage requirement.
      expect(snapshots[0].status).toBe('INSUFFICIENT_DATA');

      // Processing again is idempotent.
      expect(await h.services.processing.processImport(imp.id)).toEqual({
        outcome: 'ALREADY_PROCESSED',
      });
      expect(
        await tx.dmarc_reports.count({ where: { domain_id: h.domain.id } }),
      ).toBe(1);
    });
  });

  it('runs the raw-SQL analytics (stats, time series, analytics) over real data', async () => {
    await inRolledBackTx(async (tx) => {
      const h = await harness(tx);
      const imp = await h.seedImport(buildXml(h.spec()));
      await h.services.processing.processImport(imp.id);

      const stats = await h.services.analytics.getStats(
        h.domain.id,
        h.user.id,
        30,
      );
      expect(stats).toMatchObject({
        reports: 1,
        totalMessages: 17,
        dmarcPassMessages: 12,
        dmarcFailMessages: 5,
        spfPassMessages: 12,
        dkimPassMessages: 12,
      });
      expect(stats.dmarcPassRate).toBe(70.6);

      const series = await h.services.analytics.getTimeSeries(
        h.domain.id,
        h.user.id,
        30,
      );
      expect(series.points).toHaveLength(1);
      expect(series.points[0]).toMatchObject({
        totalMessages: 17,
        dmarcFailMessages: 5,
      });

      const analytics = await h.services.analytics.getAnalytics(
        h.domain.id,
        h.user.id,
        7,
      );
      expect(analytics.totals).toMatchObject({
        totalMessages: 17,
        dmarcPassMessages: 12,
      });
      expect(analytics.points).toHaveLength(7); // zero-filled axis
      expect(analytics.failingSources.length).toBeGreaterThanOrEqual(1);
      expect(analytics.failingSources[0].failingMessages).toBe(5);
    });
  });

  it('marks a second import of the same report DUPLICATE and links it to the first', async () => {
    await inRolledBackTx(async (tx) => {
      const h = await harness(tx);
      const first = await h.seedImport(buildXml(h.spec()));
      await h.services.processing.processImport(first.id);

      // Different file bytes, same report identity (id + window).
      const second = await h.seedImport(buildXml(h.spec({ salt: 'resend' })));
      const result = await h.services.processing.processImport(second.id);
      expect(result).toEqual({ outcome: 'DUPLICATE' });

      const row = await tx.dmarc_report_imports.findUniqueOrThrow({
        where: { id: second.id },
      });
      expect(row.status).toBe('DUPLICATE');
      expect(row.duplicate_of_id).toBe(first.id);
      expect(
        await tx.dmarc_reports.count({ where: { domain_id: h.domain.id } }),
      ).toBe(1);
    });
  });

  it('persistParsed reports a unique violation as false, rolls back only its savepoint, and leaves the transaction usable', async () => {
    await inRolledBackTx(async (tx) => {
      const h = await harness(tx);
      const first = await h.seedImport(buildXml(h.spec()));
      await h.services.processing.processImport(first.id);

      const second = await h.seedImport(buildXml(h.spec({ salt: 'again' })));
      const parsed = new DmarcReportParserService().parseXml(
        Buffer.from(buildXml(h.spec({ salt: 'again' }))),
      );
      const repo = new DmarcReportRepository(h.db);
      const stored = await repo.persistParsed(
        second.id,
        h.domain.id,
        parsed,
        new Map(),
      );
      expect(stored).toBe(false);

      // The failed insert did not poison the outer transaction...
      expect(
        await tx.dmarc_reports.count({ where: { domain_id: h.domain.id } }),
      ).toBe(1);
      // ...and left no partial rows for the losing import.
      expect(await repo.findByImportId(second.id)).toBeNull();
    });
  });

  it('reprocess replaces a report atomically, and keeps the existing data when the file can no longer be parsed', async () => {
    await inRolledBackTx(async (tx) => {
      const h = await harness(tx);
      const imp = await h.seedImport(buildXml(h.spec()));
      await h.services.processing.processImport(imp.id);
      const counts = async () => ({
        reports: await tx.dmarc_reports.count({
          where: { domain_id: h.domain.id },
        }),
        records: await tx.dmarc_report_records.count({
          where: { domain_id: h.domain.id },
        }),
      });
      expect(await counts()).toEqual({ reports: 1, records: 2 });

      const aged = () =>
        tx.dmarc_report_imports.update({
          where: { id: imp.id },
          data: { processed_at: new Date(Date.now() - 3_600_000) },
        });

      await aged();
      const ok = await h.services.reprocess.reprocessDomain({
        domainId: h.domain.id,
        requestedBefore: new Date(),
        batchNumber: 0,
      });
      expect(ok).toMatchObject({
        outcome: 'REPROCESSED',
        reprocessed: 1,
        remaining: 0,
      });
      expect(await counts()).toEqual({ reports: 1, records: 2 });

      // The stored file is now unparseable: the old data must survive.
      h.storage.objects.set(imp.storage_key, Buffer.from('this is not xml'));
      await aged();
      const bad = await h.services.reprocess.reprocessDomain({
        domainId: h.domain.id,
        requestedBefore: new Date(),
        batchNumber: 0,
      });
      expect(bad.reprocessed).toBe(0);
      expect(await counts()).toEqual({ reports: 1, records: 2 });
    });
  });

  it('keeps a sender decision across re-aggregation and drops senders with no remaining records', async () => {
    await inRolledBackTx(async (tx) => {
      const h = await harness(tx);
      const imp = await h.seedImport(buildXml(h.spec()));
      await h.services.processing.processImport(imp.id);

      const listed = await h.services.senders.listSenders(
        h.domain.id,
        h.user.id,
      );
      const failing = listed.find((s) => s.failingMessages > 0);
      expect(failing).toBeDefined();

      const snapshotsBefore = await tx.dmarc_readiness_snapshots.count({
        where: { domain_id: h.domain.id },
      });
      await h.services.senders.updateSenderDecision(
        h.domain.id,
        failing!.id,
        h.user.id,
        'BLOCKED',
        'not ours',
      );
      expect(
        await tx.dmarc_readiness_snapshots.count({
          where: { domain_id: h.domain.id },
        }),
      ).toBe(snapshotsBefore + 1);

      await h.services.senders.aggregateSenders(h.domain.id);
      const after = (
        await h.services.senders.listSenders(h.domain.id, h.user.id)
      ).find((s) => s.id === failing!.id);
      expect(after).toMatchObject({
        status: 'BLOCKED',
        countsAsLegitimate: false,
      });

      // Retention removes the records: the senders and their decisions go too.
      await tx.dmarc_report_records.deleteMany({
        where: { domain_id: h.domain.id },
      });
      await h.services.senders.aggregateSenders(h.domain.id);
      expect(
        await tx.dmarc_senders.count({ where: { domain_id: h.domain.id } }),
      ).toBe(0);
      expect(
        await tx.dmarc_sender_decisions.count({
          where: { domain_id: h.domain.id },
        }),
      ).toBe(0);
    });
  });

  it('manual upload: stores and queues, de-duplicates by hash, and enforces the per-domain daily cap under the advisory lock', async () => {
    await inRolledBackTx(async (tx) => {
      const h = await harness(tx, { DMARC_MANUAL_UPLOAD_DAILY_LIMIT: 2 });
      const file = (salt: string) => {
        const buffer = Buffer.from(buildXml(h.spec({ salt })));
        return {
          originalname: `${salt}.xml`,
          mimetype: 'application/xml',
          size: buffer.byteLength,
          buffer,
        };
      };
      const upload = (salt: string) =>
        h.services.ingest.ingestReport(
          h.domain.id,
          h.user.id,
          file(salt),
          'MANUAL_UPLOAD',
        );

      const first = await upload('a');
      expect(first).toMatchObject({ status: 'QUEUED', duplicate: false });
      expect(h.queue.add).toHaveBeenCalledTimes(1);

      const again = await upload('a');
      expect(again).toMatchObject({
        status: 'DUPLICATE',
        duplicate: true,
        importId: first.importId,
      });

      const second = await upload('b'); // goes through the locked transaction
      expect(second.status).toBe('QUEUED');

      await expect(upload('c')).rejects.toMatchObject({
        status: 429,
      } as Partial<HttpException>);
      expect(
        await tx.dmarc_report_imports.count({
          where: { domain_id: h.domain.id },
        }),
      ).toBe(2);
      // The row stores the object key it was written under.
      const stored = await tx.dmarc_report_imports.findUniqueOrThrow({
        where: { id: first.importId! },
      });
      expect(h.storage.objects.has(stored.storage_key)).toBe(true);
    });
  });

  it('generates a stable inbound reporting address, and a read-only caller never creates one', async () => {
    await inRolledBackTx(async (tx) => {
      const h = await harness(tx, {
        DMARC_INBOUND_DOMAIN: 'reports.example.invalid',
        DMARC_INBOUND_ADDRESS_PREFIX: 'pre',
      });
      const readOnly = await h.services.setup.getReportingAddress(
        h.domain.id,
        h.user.id,
        false,
      );
      expect(readOnly.reportingAddress).toBeNull();
      expect(
        await tx.dmarc_reporting_addresses.count({
          where: { domain_id: h.domain.id },
        }),
      ).toBe(0);

      const created = await h.services.setup.getReportingAddress(
        h.domain.id,
        h.user.id,
        true,
      );
      expect(created.reportingAddress).toMatch(
        /^pre\+dmarc-[0-9a-f]{18}@reports\.example\.invalid$/,
      );
      const again = await h.services.setup.getReportingAddress(
        h.domain.id,
        h.user.id,
        true,
      );
      expect(again.reportingAddress).toBe(created.reportingAddress);
      expect(
        await tx.dmarc_reporting_addresses.count({
          where: { domain_id: h.domain.id },
        }),
      ).toBe(1);
    });
  });

  it('retry moves only a FAILED import back to QUEUED, once', async () => {
    await inRolledBackTx(async (tx) => {
      const h = await harness(tx);
      const imp = await h.seedImport(buildXml(h.spec()), {
        status: 'FAILED',
        error_code: 'PROCESSING_FAILED',
        error_detail: 'boom',
        processed_at: new Date(),
      });

      const res = await h.services.processing.retryFailedImport(imp.id);
      expect(res).toEqual({
        importId: imp.id,
        status: 'QUEUED',
        enqueued: true,
      });
      const row = await tx.dmarc_report_imports.findUniqueOrThrow({
        where: { id: imp.id },
      });
      expect(row).toMatchObject({
        status: 'QUEUED',
        error_code: null,
        error_detail: null,
        processed_at: null,
      });
      expect(h.queue.add).toHaveBeenCalledTimes(1);

      await expect(
        h.services.processing.retryFailedImport(imp.id),
      ).rejects.toBeInstanceOf(ConflictException);
      await expect(
        h.services.processing.retryFailedImport(randomUUID()),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  it('retention purge deletes expired imports (cascading their reports) and rebuilds the sender aggregates they fed', async () => {
    await inRolledBackTx(async (tx) => {
      const h = await harness(tx);
      const imp = await h.seedImport(buildXml(h.spec()));
      await h.services.processing.processImport(imp.id);
      expect(
        await tx.dmarc_senders.count({ where: { domain_id: h.domain.id } }),
      ).toBeGreaterThan(0);

      await tx.dmarc_report_imports.update({
        where: { id: imp.id },
        data: { expires_at: new Date(Date.now() - 1000) },
      });
      const purged = await h.services.processing.purgeExpiredImports(5000);
      expect(purged.deletedCount).toBeGreaterThanOrEqual(1);

      expect(
        await tx.dmarc_report_imports.findUnique({ where: { id: imp.id } }),
      ).toBeNull();
      expect(
        await tx.dmarc_reports.count({ where: { domain_id: h.domain.id } }),
      ).toBe(0);
      expect(
        await tx.dmarc_senders.count({ where: { domain_id: h.domain.id } }),
      ).toBe(0);
      // eslint-disable-next-line @typescript-eslint/unbound-method -- jest mock assertion
      expect(h.storage.port.deleteObject).toHaveBeenCalledWith(imp.storage_key);
    });
  });

  it('rolls everything back: no test user survives the run', async () => {
    const leftovers = await prisma.users.count({
      where: { email: { startsWith: 'dmarc-live-' } },
    });
    expect(leftovers).toBe(0);
  });
});
