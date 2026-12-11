const { PrismaClient } = require('../backend/node_modules/@prisma/client');

(async () => {
  const p = new PrismaClient();
  try {
    const rows = await p.notification_preferences.findMany({ take: 2 });
    console.log('OK rows', rows.length, Object.keys(rows[0] || {}).join(','));
  } catch (e) {
    console.log('ERR', String(e.message).split('\n').slice(0, 8).join(' | '));
  } finally {
    await p.$disconnect();
  }
})();
