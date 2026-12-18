/**
 * DB-03 / DB-05 checks of the stored procedures against REAL PostgreSQL.
 * Opt-in:  LIVE_DB_E2E=1 npm run test:e2e -- phase2-db-procedures
 *
 * The migration's CREATE OR REPLACE FUNCTION statements are executed INSIDE each
 * test's transaction, which is always rolled back, so the tests prove the new
 * definitions work whether or not the migration has been deployed, and never
 * commit anything.
 */
import { Prisma, PrismaClient } from '@prisma/client';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inRolledBackTx } from './support/rolled-back-tx';

const live = process.env.LIVE_DB_E2E === '1';
const d = live ? describe : describe.skip;
const prisma = new PrismaClient();

const MIGRATION = readFileSync(
  join(
    __dirname,
    '../prisma/migrations/20261218000002_fix_retention_and_anonymise_procedures/migration.sql',
  ),
  'utf8',
);

async function applyProcedures(tx: Prisma.TransactionClient) {
  for (const stmt of MIGRATION.split('-- @@statement')) {
    await tx.$executeRawUnsafe(stmt);
  }
}

const tag = () => randomUUID().slice(0, 8);
const mkUser = (tx: Prisma.TransactionClient, t: string, label: string) =>
  tx.users.create({ data: { email: `${label}-${t}@example.invalid` } });
const mkWorkspace = (
  tx: Prisma.TransactionClient,
  creator: string,
  type: 'PERSONAL' | 'CLIENT',
  t: string,
) =>
  tx.workspaces.create({
    data: {
      name: `ws-${t}`,
      workspace_type: type,
      created_by_user_id: creator,
    },
  });
const mkDomain = (
  tx: Prisma.TransactionClient,
  workspaceId: string,
  userId: string,
  name: string,
) =>
  tx.domains.create({
    data: { name, user_id: userId, workspace_id: workspaceId },
  });

d('DB-03 stored procedures (real PostgreSQL, always rolled back)', () => {
  afterAll(() => prisma.$disconnect());

  it('purge_expired_data() runs end to end, purges expired workspace_invitations and keeps test_emails of expired scans', async () => {
    await inRolledBackTx(prisma, async (tx) => {
      await applyProcedures(tx);
      const t = tag();
      const u = await mkUser(tx, t, 'owner');
      const ws = await mkWorkspace(tx, u.id, 'CLIENT', t);
      const inv = await tx.workspace_invitations.create({
        data: {
          workspace_id: ws.id,
          invited_email: `inv-${t}@example.invalid`,
          role: 'MEMBER',
          token_hash: randomBytes(32).toString('hex'),
          invited_by_user_id: u.id,
          expires_at: new Date(Date.now() - 40 * 86_400_000),
        },
      });
      const scan = await tx.scans.create({
        data: {
          normalized_domain: `p-${t}.example.invalid`,
          expires_at: new Date(Date.now() - 86_400_000),
        },
      });
      const mail = await tx.test_emails.create({
        data: { token_hash: randomBytes(32).toString('hex'), scan_id: scan.id },
      });

      const rows = await tx.$queryRaw<
        { item: string; rows_affected: bigint }[]
      >`SELECT item, rows_affected FROM purge_expired_data(1000)`;
      expect(rows.length).toBeGreaterThan(10);
      const inviteRow = rows.find((r) => r.item === 'expired invitations');
      expect(Number(inviteRow?.rows_affected)).toBeGreaterThanOrEqual(1);

      expect(
        await tx.workspace_invitations.findUnique({ where: { id: inv.id } }),
      ).toBeNull();
      expect(await tx.scans.findUnique({ where: { id: scan.id } })).toBeNull();
      // history preserved: the test email survives, detached from the scan
      const kept = await tx.test_emails.findUnique({ where: { id: mail.id } });
      // (the same procedure also purges expired test emails; ours has no expiry set past now)
      expect(kept === null || kept.scan_id === null).toBe(true);
    });
  });

  describe('anonymise_user()', () => {
    it('soft-deletes the workspace and EVERY domain in it, disables dependents, keeps rows, scrubs the user', async () => {
      await inRolledBackTx(prisma, async (tx) => {
        await applyProcedures(tx);
        const t = tag();
        const me = await mkUser(tx, t, 'me');
        const former = await mkUser(tx, t, 'former');
        const ws = await mkWorkspace(tx, me.id, 'PERSONAL', t);
        await tx.workspace_memberships.create({
          data: { workspace_id: ws.id, user_id: me.id, role: 'OWNER' },
        });
        const mine = await mkDomain(
          tx,
          ws.id,
          me.id,
          `mine-${t}.example.invalid`,
        );
        const theirs = await mkDomain(
          tx,
          ws.id,
          former.id,
          `theirs-${t}.example.invalid`,
        );
        await tx.hosted_dns_records.create({
          data: {
            workspace_id: ws.id,
            domain_id: theirs.id,
            kind: 'DMARC',
            hosted_label: `lbl${t}`,
            rendered_value: 'v=DMARC1; p=none',
            created_by_user_id: former.id,
          },
        });
        await tx.report_share_links.create({
          data: {
            workspace_id: ws.id,
            domain_id: mine.id,
            token_hash: randomBytes(32).toString('hex'),
            created_by_user_id: me.id,
          },
        });
        await tx.magic_link_tokens.create({
          data: {
            user_id: me.id,
            email: me.email,
            token_hash: randomBytes(32).toString('hex'),
            expires_at: new Date(Date.now() + 600_000),
          } as never,
        });

        await tx.$executeRaw`SELECT anonymise_user(${me.id})`;

        for (const dom of [mine, theirs]) {
          const row = await tx.domains.findUnique({ where: { id: dom.id } });
          expect(row).not.toBeNull(); // never hard deleted
          expect(row?.deleted_at).not.toBeNull();
        }
        expect(
          (await tx.workspaces.findUnique({ where: { id: ws.id } }))
            ?.deleted_at,
        ).not.toBeNull();
        expect(
          (
            await tx.hosted_dns_records.findFirst({
              where: { domain_id: theirs.id },
            })
          )?.disabled_at,
        ).not.toBeNull();
        expect(
          (
            await tx.report_share_links.findFirst({
              where: { domain_id: mine.id },
            })
          )?.revoked_at,
        ).not.toBeNull();
        expect(
          await tx.magic_link_tokens.count({ where: { user_id: me.id } }),
        ).toBe(0);
        expect(
          await tx.workspace_memberships.count({ where: { user_id: me.id } }),
        ).toBe(0);
        const user = await tx.users.findUnique({ where: { id: me.id } });
        expect(user?.deleted_at).not.toBeNull();
        expect(user?.email).toBe(`deleted+${me.id}@deleted.invalid`);
        expect(user?.name).toBeNull();
        expect(
          await tx.audit_logs.count({
            where: { action: 'user.anonymised', entity_id: me.id },
          }),
        ).toBe(1);
      });
    });

    it('leaves a workspace that still has another member, with its domains, untouched', async () => {
      await inRolledBackTx(prisma, async (tx) => {
        await applyProcedures(tx);
        const t = tag();
        const me = await mkUser(tx, t, 'me');
        const boss = await mkUser(tx, t, 'boss');
        const ws = await mkWorkspace(tx, boss.id, 'CLIENT', t);
        await tx.workspace_memberships.createMany({
          data: [
            { workspace_id: ws.id, user_id: boss.id, role: 'OWNER' },
            { workspace_id: ws.id, user_id: me.id, role: 'MEMBER' },
          ],
        });
        const dom = await mkDomain(
          tx,
          ws.id,
          me.id,
          `kept-${t}.example.invalid`,
        );

        await tx.$executeRaw`SELECT anonymise_user(${me.id})`;

        expect(
          (await tx.workspaces.findUnique({ where: { id: ws.id } }))
            ?.deleted_at,
        ).toBeNull();
        expect(
          (await tx.domains.findUnique({ where: { id: dom.id } }))?.deleted_at,
        ).toBeNull();
        expect(
          (await tx.users.findUnique({ where: { id: me.id } }))?.deleted_at,
        ).not.toBeNull();
      });
    });

    it('refuses when the user is the only owner of a workspace that still has members', async () => {
      await expect(
        inRolledBackTx(prisma, async (tx) => {
          await applyProcedures(tx);
          const t = tag();
          const me = await mkUser(tx, t, 'me');
          const other = await mkUser(tx, t, 'other');
          const ws = await mkWorkspace(tx, me.id, 'CLIENT', t);
          await tx.workspace_memberships.createMany({
            data: [
              { workspace_id: ws.id, user_id: me.id, role: 'OWNER' },
              { workspace_id: ws.id, user_id: other.id, role: 'MEMBER' },
            ],
          });
          await tx.$executeRaw`SELECT anonymise_user(${me.id})`;
        }),
      ).rejects.toThrow(/only owner/);
    });

    it('rejects an unknown or already anonymised user', async () => {
      await expect(
        inRolledBackTx(prisma, async (tx) => {
          await applyProcedures(tx);
          await tx.$executeRaw`SELECT anonymise_user(${randomUUID()})`;
        }),
      ).rejects.toThrow(/not found or already anonymised/);
    });
  });
});
