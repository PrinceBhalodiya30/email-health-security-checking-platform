const { login } = require('./lib');

(async () => {
  const emails = [
    'qa-p1-owner@example.com',
    'qa-p1-admin@example.com',
    'qa-p1-member@example.com',
    'qa-p1-viewer@example.com',
    'qa-p1-outsider@example.com',
  ];
  for (const email of emails) {
    try {
      const s = await login(email);
      console.log(`OK ${email} user=${s.userId} role=${s.platformRole}`);
    } catch (e) {
      console.log(`FAIL ${email}: ${e.message}`);
    }
  }
})();
