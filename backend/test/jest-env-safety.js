// Jest setup: automated tests must never reach a real SMTP relay (e.g. the Brevo
// credentials in a developer's backend/.env). dotenv never overrides variables that
// are already set, so pinning them here wins over .env. Opt out only deliberately.
if (String(process.env.ALLOW_EXTERNAL_SMTP_IN_TESTS).toLowerCase() !== 'true') {
  process.env.SMTP_HOST = '127.0.0.1';
  process.env.SMTP_PORT = '2525';
  process.env.SMTP_SECURE = 'false';
  process.env.SMTP_USER = '';
  process.env.SMTP_PASS = '';
}
