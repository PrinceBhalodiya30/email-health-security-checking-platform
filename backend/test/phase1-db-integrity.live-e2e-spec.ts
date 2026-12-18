/**
 * Phase 1 database-integrity checks against REAL PostgreSQL (DB-02, DB-04).
 * Opt-in:  LIVE_DB_E2E=1 npm run test:e2e -- phase1-db-integrity
 *
 * Isolation: every test runs inside one interactive transaction that is ALWAYS
 * rolled back (a sentinel error), so nothing is ever committed to the database.
 */
import { Prisma, PrismaClient } from '@prisma/client';
import { randomBytes, randomUUID } from 'node:crypto';
import { disableDeletedScopeDependents } from '../src/modules/domains/application/domain-deletion-cleanup';
import { SERVABLE_SCOPE } from '../src/modules/hosted-dns/application/hosted-dns.service';

const live = process.env.LIVE_DB_E2E === '1';
const d = live ? describe : describe.skip;

class Rollback extends Error {}
const prisma = new PrismaClient();

async function inRolledBackTx(
  fn: (tx: Prisma.TransactionClient) => Promise<void>,
): Promise<void> {
  try {
    await prisma.$transaction(async (tx) => {
      await fn(tx);
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
}

async function seedWorkspaceDomain(tx: Prisma.TransactionClient) {
  const tag = randomUUID().slice(0, 8);
  const user = await tx.users.create({
    data: { email: `p1-${tag}@example.invalid` },
  });
  const ws = await tx.workspaces.create({
    data: { name: `p1-${tag}`, created_by_user_id: user.id },
  });
  const dom = await tx.domains.create({
    data: {
      name: `p1-${tag}.example.invalid`,
      user_id: user.id,
      workspace_id: ws.id,
    },
  });
  return { tag, user, ws, dom };
}

d('Phase 1 DB integrity (real PostgreSQL, always rolled back)', () => {
  afterAll(() => prisma.$disconnect());

  it('DB-04: deleting a scan keeps its test_emails row (scan_id -> NULL) and cascades sending_sources', async () => {
    await inRolledBackTx(async (tx) => {
      const tag = randomUUID().slice(0, 8);
      const scan = await tx.scans.create({
        data: {
          normalized_domain: `fk-${tag}.example.invalid`,
          expires_at: new Date(Date.now() - 86_400_000),
        },
      });
      const mail = await tx.test_emails.create({
        data: { token_hash: randomBytes(32).toString('hex'), scan_id: scan.id },
      });
      await tx.sending_sources.create({
        data: {
          scan_id: scan.id,
          test_email_id: mail.id,
          display_name: 'x',
          detection_method: 'TEST',
          overall_status: 'PASS',
        } as never,
      });

      await tx.scans.delete({ where: { id: scan.id } });

      const kept = await tx.test_emails.findUnique({ where: { id: mail.id } });
      expect(kept).not.toBeNull();
      expect(kept?.scan_id).toBeNull();
      expect(
        await tx.sending_sources.count({ where: { scan_id: scan.id } }),
      ).toBe(0);
    });
  });

  it('DB-04: audit_logs delete is blocked by the trigger without the purge flag', async () => {
    await expect(
      inRolledBackTx(async (tx) => {
        const row = await tx.audit_logs.create({
          data: { action: 'p1.test', entity_type: 'test' },
        });
        await tx.audit_logs.deleteMany({ where: { id: row.id } });
      }),
    ).rejects.toThrow(/append-only/);
  });

  it('DB-04: audit_logs delete succeeds only with the transaction-local purge flag, which does not leak', async () => {
    await inRolledBackTx(async (tx) => {
      const row = await tx.audit_logs.create({
        data: { action: 'p1.test', entity_type: 'test' },
      });
      await tx.$executeRaw`SELECT set_config('app.allow_audit_purge', 'on', true)`;
      const res = await tx.audit_logs.deleteMany({ where: { id: row.id } });
      expect(res.count).toBe(1);
    });
    // After the transaction the flag must be gone on any connection.
    const [{ v }] = await prisma.$queryRaw<{ v: string | null }[]>`
      SELECT coalesce(current_setting('app.allow_audit_purge', true), '') AS v`;
    expect(v).not.toBe('on');
  });

  it('DB-02: soft-deleting a domain disables hosted DNS + share links and stops it being served', async () => {
    await inRolledBackTx(async (tx) => {
      const { user, ws, dom, tag } = await seedWorkspaceDomain(tx);
      const label = `lbl${tag}`;
      await tx.hosted_dns_records.create({
        data: {
          workspace_id: ws.id,
          domain_id: dom.id,
          kind: 'DMARC',
          hosted_label: label,
          rendered_value: 'v=DMARC1; p=none',
          created_by_user_id: user.id,
        },
      });
      await tx.report_share_links.create({
        data: {
          workspace_id: ws.id,
          domain_id: dom.id,
          token_hash: `t-${tag}`,
          created_by_user_id: user.id,
        },
      });
      const serve = () =>
        tx.hosted_dns_records.findFirst({
          where: { hosted_label: label, kind: 'DMARC', ...SERVABLE_SCOPE },
        });
      expect(await serve()).not.toBeNull();

      const now = new Date();
      await tx.domains.update({
        where: { id: dom.id },
        data: { deleted_at: now },
      });
      // Filter alone already stops serving, even before the cleanup runs.
      expect(await serve()).toBeNull();

      await disableDeletedScopeDependents(tx, { domainIds: [dom.id] }, now);
      const rec = await tx.hosted_dns_records.findFirst({
        where: { hosted_label: label },
      });
      expect(rec?.disabled_at).not.toBeNull(); // row preserved, just disabled
      const link = await tx.report_share_links.findFirst({
        where: { domain_id: dom.id },
      });
      expect(link?.revoked_at).not.toBeNull();
    });
  });

  it('DB-02: soft-deleting a workspace stops serving its records and revokes its Cloudflare connections', async () => {
    await inRolledBackTx(async (tx) => {
      const { user, ws, dom, tag } = await seedWorkspaceDomain(tx);
      const label = `lbw${tag}`;
      await tx.hosted_dns_records.create({
        data: {
          workspace_id: ws.id,
          domain_id: dom.id,
          kind: 'SPF',
          hosted_label: label,
          rendered_value: 'v=spf1 -all',
          created_by_user_id: user.id,
        },
      });
      await tx.cloudflare_connections.create({
        data: {
          workspace_id: ws.id,
          created_by_user_id: user.id,
          token_ciphertext: 'x',
          token_iv: 'x',
          token_tag: 'x',
        },
      });
      const now = new Date();
      // Workspace deleted, domain row deliberately left live: still not served.
      await tx.workspaces.update({
        where: { id: ws.id },
        data: { deleted_at: now },
      });
      expect(
        await tx.hosted_dns_records.findFirst({
          where: { hosted_label: label, kind: 'SPF', ...SERVABLE_SCOPE },
        }),
      ).toBeNull();

      await disableDeletedScopeDependents(tx, { workspaceId: ws.id }, now);
      const conn = await tx.cloudflare_connections.findFirst({
        where: { workspace_id: ws.id },
      });
      expect(conn?.status).toBe('REVOKED');
      expect(conn?.revoked_at).not.toBeNull();
    });
  });
});
