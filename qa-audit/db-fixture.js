// QA-only DB fixture helper for Playwright runs (local dev DB). Usage: node db-fixture.js <cmd> ...
const { PrismaClient } = require('../backend/node_modules/@prisma/client');
const p = new PrismaClient();
(async () => {
  const [cmd, a, b] = process.argv.slice(2);
  if (cmd === 'verify-domain') {
    await p.domains.update({ where: { id: a }, data: { verified_at: new Date(), verification_status: 'VERIFIED' } });
    console.log('ok');
  } else if (cmd === 'assign-scan') { // scanId, email
    const u = await p.users.findFirst({ where: { email: b } });
    await p.scans.update({ where: { id: a }, data: { user_id: u.id } });
    console.log('ok');
  } else if (cmd === 'release-example') {
    const us = await p.users.findMany({ where: { email: { startsWith: 'qa-' } }, select: { id: true } });
    await p.domains.updateMany({ where: { user_id: { in: us.map((x) => x.id) }, name: 'example.com', deleted_at: null }, data: { deleted_at: new Date(), verified_at: null } });
    console.log('ok');
  }
  await p.$disconnect();
})().catch((e) => { console.error(e.message); process.exit(1); });
