/**
 * Live API integration checks against an ISOLATED stack (API :3100, worker, Redis DB 7, scratch Postgres,
 * SMTP capture sink in qa-audit/mail). Refuses to run unless DATABASE_URL targets the scratch database.
 * Run: set -a; . <stack.env>; set +a; node test/live/scratch-integration.live.cjs
 * Fixtures (memberships, verified flag, platform role) are written to the scratch DB only.
 */
const fs = require('node:fs');
const path = require('node:path');
const { PrismaClient } = require('@prisma/client');

if (!/sendora_e2e_scratch/.test(process.env.DATABASE_URL || '')) {
  console.error('ABORT: DATABASE_URL is not the scratch database.');
  process.exit(2);
}
const API = process.env.LIVE_API || 'http://127.0.0.1:3100';
const MAIL_DIR = path.resolve(__dirname, '../../../qa-audit/mail');
const prisma = new PrismaClient();
const stamp = Date.now();
const results = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  -> ${detail}`}`);
}

async function otpFor(email, after) {
  for (let i = 0; i < 40; i++) {
    const files = fs.readdirSync(MAIL_DIR).map((n) => ({ n, t: fs.statSync(path.join(MAIL_DIR, n)).mtimeMs }))
      .filter((f) => f.t >= after).sort((a, b) => b.t - a.t);
    for (const f of files) {
      const raw = JSON.parse(fs.readFileSync(path.join(MAIL_DIR, f.n), 'utf8')).raw || '';
      const dec = raw.replace(/=\r\n/g, '').replace(/=3D/g, '=');
      const m = dec.toLowerCase().includes(email.toLowerCase()) && dec.match(/one-time code:\s*(\d{6})/i);
      if (m) return m[1];
    }
    await sleep(500);
  }
  throw new Error(`no OTP mail for ${email}`);
}

async function login(email) {
  const after = Date.now() - 1000;
  const r = await fetch(`${API}/api/auth/magic-link`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email }) });
  if (r.status !== 202) throw new Error(`magic-link ${r.status}`);
  const otp = await otpFor(email, after);
  const v = await fetch(`${API}/api/auth/verify`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, otp }) });
  if (v.status !== 200) throw new Error(`verify ${v.status}`);
  const cookie = v.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const { csrfToken } = await v.json();
  return { email, cookie, csrf: csrfToken };
}

async function call(s, method, url, body) {
  const headers = { 'content-type': 'application/json' };
  if (s) { headers.cookie = s.cookie; headers['x-csrf-token'] = s.csrf; }
  const r = await fetch(`${API}/api${url}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let json = null; try { json = await r.json(); } catch { /* empty */ }
  return { status: r.status, json };
}

(async () => {
  const A = await login(`e2e-owner-a-${stamp}@example.com`);
  const B = await login(`e2e-owner-b-${stamp}@example.com`);
  const C = await login(`e2e-member-${stamp}@example.com`);
  const D = await login(`e2e-admin-${stamp}@example.com`);
  check('magic-link + OTP login for 4 users', true);

  const wsOf = async (s) => (await call(s, 'GET', '/workspaces')).json.workspaces.find((w) => w.workspaceType === 'PERSONAL');
  const wsA = await wsOf(A); const wsB = await wsOf(B);
  check('each user gets a personal workspace with role OWNER', wsA?.role === 'OWNER' && wsB?.role === 'OWNER' && wsA.id !== wsB.id);

  const noAuth = await call(null, 'GET', `/workspaces/${wsA.id}/billing/entitlements`);
  check('unauthenticated billing request -> 401', noAuth.status === 401, noAuth.status);

  const ent = await call(A, 'GET', `/workspaces/${wsA.id}/billing/entitlements`);
  check('Free workspace entitlements: tier FREE, 25 domains, no recurring features',
    ent.status === 200 && ent.json.tier === 'FREE' && ent.json.maxSavedDomains === 25 &&
    !ent.json.scheduledMonitoring && !ent.json.continuousDmarc && !ent.json.lookalikeMonitoring && ent.json.manualScans === true,
    JSON.stringify(ent.json));

  const dom = await call(A, 'POST', '/domains', { domain: `e2e-${stamp}.example.com` });
  check('owner can save a domain', dom.status === 201 || dom.status === 200, `${dom.status} ${JSON.stringify(dom.json)}`);
  const domainId = dom.json?.id;

  const unver = await call(A, 'POST', `/domains/${domainId}/monitoring/enable`);
  check('enable monitoring on unverified domain is refused (4xx)', unver.status >= 400 && unver.status < 500, unver.status);

  await prisma.domains.update({ where: { id: domainId }, data: { verified_at: new Date(), verification_status: 'VERIFIED' } });
  const enable = await call(A, 'POST', `/domains/${domainId}/monitoring/enable`);
  check('Free user blocked from scheduled monitoring (402)', enable.status === 402, `${enable.status} ${JSON.stringify(enable.json)}`);
  check('402 body carries machine-readable code PROTECT_REQUIRED (exception-filter fix)', enable.json?.code === 'PROTECT_REQUIRED', JSON.stringify(enable.json));
  const run = await call(A, 'POST', `/domains/${domainId}/monitoring/run-now`);
  check('manual monitoring run also needs Protect (4xx, not 2xx)', run.status >= 400 && run.status < 500, run.status);

  const co = await call(A, 'POST', `/workspaces/${wsA.id}/billing/checkout`, { quantity: 1 });
  check('checkout without a provider -> 503 PAYMENT_PROVIDER_NOT_CONFIGURED (no fake success)', co.status === 503 && co.json?.code === 'PAYMENT_PROVIDER_NOT_CONFIGURED', `${co.status} ${JSON.stringify(co.json)}`);
  const bad = await call(A, 'POST', `/workspaces/${wsA.id}/billing/checkout`, { quantity: 0 });
  check('checkout validates quantity (400 for 0)', bad.status === 400, bad.status);

  // Workspace isolation: user B against A's data
  const iso1 = await call(B, 'GET', `/workspaces/${wsA.id}/billing/entitlements`);
  const iso2 = await call(B, 'GET', `/workspaces/${wsA.id}/billing`);
  const iso3 = await call(B, 'POST', `/workspaces/${wsA.id}/billing/checkout`, { quantity: 1 });
  const iso4 = await call(B, 'GET', `/domains/${domainId}/monitoring`);
  const iso5 = await call(B, 'POST', `/domains/${domainId}/monitoring/enable`);
  const bList = await call(B, 'GET', '/domains?page=1&limit=25');
  check('other workspace: entitlements/billing/checkout denied (403/404)', [iso1, iso2, iso3].every((r) => r.status === 403 || r.status === 404), [iso1, iso2, iso3].map((r) => r.status));
  check("other user cannot read/enable A's domain monitoring (403/404)", [iso4, iso5].every((r) => r.status === 403 || r.status === 404), [iso4.status, iso5.status]);
  check("other user's domain list does not include A's domain", !JSON.stringify(bList.json).includes(`e2e-${stamp}.example.com`));

  // Roles inside workspace A
  const cUser = await prisma.users.findFirst({ where: { email: C.email } });
  const setRole = (role) => prisma.workspace_memberships.upsert({
    where: { workspace_id_user_id: { workspace_id: wsA.id, user_id: cUser.id } },
    create: { workspace_id: wsA.id, user_id: cUser.id, role }, update: { role },
  });
  const matrix = {};
  for (const role of ['MEMBER', 'VIEWER', 'ADMIN']) {
    await setRole(role);
    matrix[role] = {
      entitlements: (await call(C, 'GET', `/workspaces/${wsA.id}/billing/entitlements`)).status,
      summary: (await call(C, 'GET', `/workspaces/${wsA.id}/billing`)).status,
      checkout: (await call(C, 'POST', `/workspaces/${wsA.id}/billing/checkout`, { quantity: 1 })).status,
      cancel: (await call(C, 'POST', `/workspaces/${wsA.id}/billing/cancel`)).status,
    };
  }
  console.log('role matrix', JSON.stringify(matrix));
  check('MEMBER/VIEWER: entitlements 200, billing summary 403, checkout 403', ['MEMBER', 'VIEWER'].every((r) => matrix[r].entitlements === 200 && matrix[r].summary === 403 && matrix[r].checkout === 403));
  check('ADMIN: billing summary 200 but checkout/cancel denied (403)', matrix.ADMIN.summary === 200 && matrix.ADMIN.checkout === 403 && matrix.ADMIN.cancel === 403);

  // Platform admin
  await prisma.users.update({ where: { email: D.email }, data: { role: 'ADMIN' } });
  const adminOk = await call(D, 'GET', '/admin/users?page=1&limit=5');
  const adminNo = await call(A, 'GET', '/admin/users?page=1&limit=5');
  check('platform ADMIN can use admin API (200); normal user gets 403', adminOk.status === 200 && adminNo.status === 403, `${adminOk.status}/${adminNo.status}`);

  // Free manual scan of a public domain via public scan API, then claimed history
  const scan = await call(null, 'POST', '/public/scans', { domain: 'example.com' });
  check('public manual scan accepted', scan.status === 201 || scan.status === 202, `${scan.status} ${JSON.stringify(scan.json)}`);

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  await prisma.$disconnect();
  process.exit(failed.length ? 1 : 0);
})().catch(async (e) => { console.error('ERROR', e.message); await prisma.$disconnect(); process.exit(1); });
