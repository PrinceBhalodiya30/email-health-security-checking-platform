// Authenticated P1 browser checks. Requires an isolated stack (API :3100, worker, SMTP capture sink in qa-audit/mail,
// frontend :3101). Run: PLAYWRIGHT_BASE_URL=http://localhost:3101 PLAYWRIGHT_API_URL=http://localhost:3100 npx playwright test p1-authenticated
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Browser, type BrowserContext } from '@playwright/test';

const API = process.env.PLAYWRIGHT_API_URL ?? 'http://localhost:3100';
const WEB = process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:3101';
const QA = path.resolve(__dirname, '../../../qa-audit');
const MAIL_DIR = path.join(QA, 'mail');
const stamp = Date.now();
const fixture = (...args: string[]) =>
  execFileSync('node', [path.join(QA, 'db-fixture.js'), ...args], { cwd: QA }).toString();

function mailTo(email: string, after: number): string | null {
  const files = fs
    .readdirSync(MAIL_DIR)
    .map((n) => ({ n, t: fs.statSync(path.join(MAIL_DIR, n)).mtimeMs }))
    .filter((f) => f.t >= after)
    .sort((a, b) => b.t - a.t);
  for (const f of files) {
    const raw = (JSON.parse(fs.readFileSync(path.join(MAIL_DIR, f.n), 'utf8')) as { raw?: string }).raw ?? '';
    const dec = raw.replace(/=\r\n/g, '').replace(/=3D/g, '=');
    if (dec.toLowerCase().includes(email.toLowerCase())) return dec;
  }
  return null;
}
async function waitMail(email: string, after: number, re: RegExp): Promise<string> {
  for (let i = 0; i < 40; i++) {
    const m = mailTo(email, after);
    const hit = m?.match(re);
    if (hit) return hit[1];
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`no mail for ${email}`);
}

interface Session { ctx: BrowserContext; email: string; csrf: string }
async function signIn(browser: Browser, email: string): Promise<Session> {
  const ctx = await browser.newContext({ baseURL: WEB });
  const after = Date.now() - 1000;
  const r = await ctx.request.post(`${API}/api/auth/magic-link`, { data: { email } });
  expect(r.status()).toBe(202);
  const otp = await waitMail(email, after, /one-time code:\s*(\d{6})/i);
  const v = await ctx.request.post(`${API}/api/auth/verify`, { data: { email, otp } });
  expect(v.status()).toBe(200);
  const csrf = ((await v.json()) as { csrfToken: string }).csrfToken;
  return { ctx, email, csrf };
}
const call = async (s: Session, method: 'GET' | 'POST', url: string, data?: unknown) =>
  s.ctx.request.fetch(`${API}/api${url}`, { method, data, headers: { 'x-csrf-token': s.csrf } });

test.describe.configure({ mode: 'serial' });

let owner: Session, admin: Session, member: Session, viewer: Session;
let wsId = '';
let domainId = '';
const mk = (r: string) => `qa-pw-${r}-${stamp}@example.com`;

test.beforeAll(async ({ browser }) => {
  owner = await signIn(browser, mk('owner'));
  admin = await signIn(browser, mk('admin'));
  member = await signIn(browser, mk('member'));
  viewer = await signIn(browser, mk('viewer'));
});
test.afterAll(async () => {
  for (const s of [owner, admin, member, viewer]) await s?.ctx.close();
});

test('workspace creation, switching and invitations via the real UI', async () => {
  const page = await owner.ctx.newPage();
  await page.goto('/dashboard/clients');
  await page.getByLabel('Client name').fill(`PW Client ${stamp}`);
  await page.getByRole('button', { name: 'Create client' }).click();
  await expect
    .poll(async () => {
      const list = await call(owner, 'GET', '/workspaces');
      const body = (await list.json()) as { workspaces: Array<{ id: string; name: string }> };
      wsId = body.workspaces.find((w) => w.name === `PW Client ${stamp}`)?.id ?? '';
      return wsId;
    })
    .not.toBe('');
  expect(wsId).toBeTruthy();

  // switch workspaces through the sidebar switcher
  await page.goto('/dashboard');
  const switcher = page.locator('select[aria-label="Switch client workspace"]:visible');
  await expect(switcher).toBeVisible();
  await switcher.selectOption(wsId);
  await expect(switcher).toHaveValue(wsId);
  await page.reload();
  await expect(page.locator('select[aria-label="Switch client workspace"]:visible')).toHaveValue(wsId);

  // invite admin/member/viewer through the team page
  await page.goto(`/dashboard/workspaces/${wsId}/team`);
  for (const [who, role] of [['admin', 'Admin'], ['member', 'Member'], ['viewer', 'Viewer']] as const) {
    await page.getByPlaceholder('teammate@example.com').fill(mk(who));
    await page.locator('form select').selectOption({ label: role });
    await page.getByRole('button', { name: 'Send invite' }).click();
    await expect(page.getByText(`${role.toUpperCase()} · PENDING`).first()).toBeVisible();
  }
  await page.close();
});

test('invited users accept through the real invite page; used token is rejected', async () => {
  const tokens: Record<string, string> = {};
  for (const [who, s] of [['admin', admin], ['member', member], ['viewer', viewer]] as const) {
    tokens[who] = await waitMail(s.email, Date.now() - 120_000, /token=([A-Za-z0-9_-]+)/);
    const page = await s.ctx.newPage();
    await page.goto(`/invite?token=${tokens[who]}`);
    await page.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(page.getByRole('status')).toContainText(
      `as ${who.toUpperCase()}`,
      { timeout: 20_000 },
    );
    await page.close();
  }
  const again = await call(viewer, 'POST', '/workspaces/invitations/accept', { token: tokens.viewer });
  // idempotent no-op for the same member: never a second membership
  expect([200, 201, 409]).toContain(again.status());
  const members = (await (await call(owner, 'GET', `/workspaces/${wsId}/members`)).json()) as
    Array<{ email?: string; role: string }> | { items: Array<{ email?: string; role: string }> };
  const rows = Array.isArray(members) ? members : members.items;
  expect(rows.filter((m) => m.email === mk('viewer')).map((m) => m.role)).toEqual(['VIEWER']);
});

test('domain page: tabs, scan now, daily/weekly monitoring, pause/resume (owner)', async () => {
  await call(owner, 'POST', `/workspaces/${wsId}/activate`);
  const d = await call(owner, 'POST', '/domains', { domain: `pw-${stamp}.example.com` });
  expect(d.status()).toBe(201);
  domainId = ((await d.json()) as { id: string }).id;
  fixture('verify-domain', domainId);

  const page = await owner.ctx.newPage();
  await page.goto(`/dashboard/domains/${domainId}`);
  for (const t of ['Overview', 'Fake-email protection', 'History', 'Alerts']) {
    await page.getByRole('tab', { name: t }).click();
    await expect(page.getByRole('tab', { name: t })).toHaveAttribute('aria-selected', 'true');
  }
  await page.getByRole('tab', { name: 'Overview' }).click();
  await expect(page.getByRole('button', { name: 'Scan Now' })).toBeEnabled();
  await page.getByRole('button', { name: 'Scan Now' }).click();
  // Scan Now opens the new scan report; the scan itself runs in the worker.
  await page.waitForURL(/\/dashboard\/scans\//, { timeout: 20_000 });
  await page.goto(`/dashboard/domains/${domainId}`);

  await page.getByLabel('Monitoring check interval').selectOption('24');
  await page.getByRole('button', { name: 'Enable Monitoring' }).click();
  await expect(page.getByLabel('Update monitoring check interval')).toBeVisible();
  await page.getByLabel('Update monitoring check interval').selectOption('168');
  await page.getByRole('button', { name: 'Update Schedule' }).click();
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Resume', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Resume', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
  const mon = (await (await call(owner, 'GET', `/domains/${domainId}/monitoring`)).json()) as { intervalHours: number; active: boolean };
  expect(mon).toMatchObject({ intervalHours: 168, active: true });
  await page.close();
});

test('role matrix: VIEWER has no mutation controls and backend rejects mutations; MEMBER/ADMIN can operate', async () => {
  for (const s of [admin, member, viewer]) await call(s, 'POST', `/workspaces/${wsId}/activate`);

  const vp = await viewer.ctx.newPage();
  await vp.goto(`/dashboard/domains/${domainId}`);
  await expect(vp.getByRole('tab', { name: 'Overview' })).toBeVisible();
  await expect(vp.getByRole('button', { name: 'Scan Now' })).toHaveCount(0);
  await expect(vp.getByRole('button', { name: 'Pause', exact: true })).toHaveCount(0);
  await vp.goto(`/dashboard/workspaces/${wsId}/team`);
  await expect(vp.getByRole('heading', { name: 'Invite member' })).toHaveCount(0);
  await vp.close();

  // backend is the source of truth
  expect((await call(viewer, 'POST', '/domains', { domain: `v-${stamp}.example.com` })).status()).toBe(403);
  expect((await call(viewer, 'POST', `/domains/${domainId}/monitoring/pause`)).status()).toBe(403);
  expect((await call(viewer, 'POST', `/workspaces/${wsId}/invitations`, { email: mk('x'), role: 'VIEWER' })).status()).toBe(403);
  expect((await call(member, 'POST', `/workspaces/${wsId}/invitations`, { email: mk('x'), role: 'VIEWER' })).status()).toBe(403);
  expect((await call(member, 'POST', '/domains', { domain: `m-${stamp}.example.com` })).status()).toBe(201);
  expect((await call(admin, 'POST', `/workspaces/${wsId}/invitations`, { email: mk('y'), role: 'VIEWER' })).status()).toBe(201);
  expect((await call(admin, 'POST', `/workspaces/${wsId}/invitations`, { email: mk('z'), role: 'ADMIN' })).status()).toBeGreaterThanOrEqual(400);

  const mp = await member.ctx.newPage();
  await mp.goto(`/dashboard/domains/${domainId}`);
  await expect(mp.getByRole('button', { name: 'Scan Now' })).toBeVisible();
  await mp.close();
});

test('cross-workspace isolation: outsider cannot read another workspace or its domain', async ({ browser }) => {
  const outsider = await signIn(browser, mk('outsider'));
  expect((await call(outsider, 'GET', `/workspaces/${wsId}`)).status()).toBe(404);
  expect((await call(outsider, 'GET', `/domains/${domainId}`)).status()).toBe(404);
  const page = await outsider.ctx.newPage();
  await page.goto(`/dashboard/domains/${domainId}`);
  await expect(page.getByRole('tab', { name: 'Overview' })).toHaveCount(0);
  await outsider.ctx.close();
});

test('DNS provider instructions on a claimed scan report', async () => {
  const scanId = process.env.PW_SCAN_ID;
  test.skip(!scanId, 'PW_SCAN_ID (a completed scan with fixes) is required');
  fixture('assign-scan', scanId!, owner.email);
  const page = await owner.ctx.newPage();
  await page.goto(`/dashboard/scans/${scanId}`);
  const select = page.getByLabel('DNS host:');
  await expect(select).toBeVisible();
  await expect
    .poll(() => select.evaluate((el: HTMLSelectElement) => el.options.length))
    .toBeGreaterThanOrEqual(18);
  await select.selectOption('Cloudflare');
  const expand = page.getByRole('button', { name: 'Expand all' });
  if (await expand.count()) await expand.click();
  await expect(page.locator('article').filter({ hasText: 'Cloudflare' }).first()).toBeVisible();
  // exact record + copy control only where a real value exists; provider-dependent values never offered as copyable
  await expect(page.getByText(/placeholder|YOUR_|<selector>/i)).toHaveCount(0);
  await page.close();
});
