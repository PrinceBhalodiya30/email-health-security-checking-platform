// Authenticated browser checks for features 1.6, 1.7, 1.12 and 1.13.
// Requires the isolated QA stack: API :3100 (Redis DB 7), worker, SMTP capture sink (qa-audit/mail),
// frontend :3101, real PostgreSQL. No external email is sent and no DNS is changed.
//
// Run: PLAYWRIGHT_BASE_URL=http://localhost:3101 PLAYWRIGHT_API_URL=http://localhost:3100 \
//      node ./node_modules/@playwright/test/cli.js test p2-authenticated
//
// Evidence labels used in the assertions:
//   LIVE    = real API + worker + PostgreSQL + real public DNS for the scanned domain
//   MOCKED  = the browser route is intercepted (used ONLY for the FIXED display, because a real
//             FIXED needs a real DNS change on a domain we are not allowed to modify)
import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { DNS_HOST_STEPS } from '../../src/features/reports/utils/check-evidence-mapper';

const API = process.env.PLAYWRIGHT_API_URL ?? 'http://localhost:3100';
const WEB = process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:3101';
const MAIL_DIR = process.env.QA_MAIL_DIR ?? path.resolve(__dirname, '../../../qa-audit/mail');
const SCAN_DOMAIN = process.env.PW_SCAN_DOMAIN ?? 'progressiveparts.com';
const stamp = Date.now();

const TEN_PROVIDERS = [
  'GoDaddy',
  'Cloudflare',
  '123 Reg',
  'Namecheap',
  'Amazon Route 53',
  'Squarespace',
  'Wix',
  'Hostinger',
  'Fasthosts',
  'Shopify',
] as const;

interface CapturedMail {
  envelopeTo: string[];
  raw: string;
}

function qpDecode(input: string): string {
  const joined = input.replace(/=\r?\n/g, '');
  const bytes: number[] = [];
  for (let i = 0; i < joined.length; i += 1) {
    const hex = joined.slice(i + 1, i + 3);
    if (joined[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(hex)) {
      bytes.push(parseInt(hex, 16));
      i += 2;
    } else {
      bytes.push(...Buffer.from(joined[i], 'utf8'));
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

function mailsSince(after: number): CapturedMail[] {
  return fs
    .readdirSync(MAIL_DIR)
    .map((n) => ({ n, t: fs.statSync(path.join(MAIL_DIR, n)).mtimeMs }))
    .filter((f) => f.t >= after)
    .sort((a, b) => b.t - a.t)
    .map((f) => {
      const m = JSON.parse(fs.readFileSync(path.join(MAIL_DIR, f.n), 'utf8')) as {
        envelope?: { to?: string[] };
        raw?: string;
      };
      return { envelopeTo: (m.envelope?.to ?? []).map((t) => t.replace(/^<|>$/g, '')), raw: qpDecode(m.raw ?? '') };
    });
}

async function waitForMail(to: string, after: number): Promise<CapturedMail> {
  for (let i = 0; i < 40; i += 1) {
    const hit = mailsSince(after).find((m) =>
      m.envelopeTo.some((t) => t.toLowerCase().includes(to.toLowerCase())),
    );
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`no captured mail for ${to}`);
}

interface Session {
  ctx: BrowserContext;
  email: string;
  csrf: string;
}

async function signIn(browser: Browser, email: string): Promise<Session> {
  const ctx = await browser.newContext({ baseURL: WEB });
  const after = Date.now() - 1000;
  const r = await ctx.request.post(`${API}/api/auth/magic-link`, { data: { email } });
  expect(r.status()).toBe(202);
  const mail = await waitForMail(email, after);
  const otp = mail.raw.match(/one-time code:\s*(\d{6})/i)?.[1];
  expect(otp).toBeTruthy();
  const v = await ctx.request.post(`${API}/api/auth/verify`, { data: { email, otp } });
  expect(v.status()).toBe(200);
  return { ctx, email, csrf: ((await v.json()) as { csrfToken: string }).csrfToken };
}

const call = (s: Session, method: 'GET' | 'POST' | 'DELETE', url: string, data?: unknown) =>
  s.ctx.request.fetch(`${API}/api${url}`, {
    method,
    data,
    headers: { 'x-csrf-token': s.csrf },
  });

test.describe.configure({ mode: 'serial' });
test.setTimeout(180_000);

let owner: Session;
let other: Session;
let scanId = '';

test.beforeAll(async ({ browser }) => {
  owner = await signIn(browser, `qa-pw2-owner-${stamp}@example.com`);
  other = await signIn(browser, `qa-pw2-other-${stamp}@example.com`);

  // LIVE: real public scan through the real API, Redis/BullMQ queue and worker.
  const created = await owner.ctx.request.post(`${API}/api/public/scans`, {
    data: { domain: SCAN_DOMAIN },
  });
  expect([201, 202]).toContain(created.status());
  const { scanId: id, accessToken } = (await created.json()) as {
    scanId: string;
    accessToken: string;
  };
  scanId = id;
  let status = 'QUEUED';
  for (let i = 0; i < 90 && ['QUEUED', 'RUNNING'].includes(status); i += 1) {
    await new Promise((r) => setTimeout(r, 2000));
    const s = await owner.ctx.request.get(`${API}/api/public/scans/${scanId}`, {
      headers: { 'x-scan-token': accessToken },
    });
    status = ((await s.json()) as { status: string }).status;
  }
  expect(['COMPLETE', 'PARTIAL']).toContain(status);
  const claim = await call(owner, 'POST', `/scans/${scanId}/claim`, { capabilityToken: accessToken });
  expect(claim.status()).toBeLessThan(300);
});

test.afterAll(async () => {
  await owner?.ctx.close();
  await other?.ctx.close();
});

/** The Next dev server can answer 404 while it compiles a route for the first time; retry that only. */
async function gotoStable(page: Page, url: string, ready: () => ReturnType<Page['locator']>): Promise<void> {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await page.goto(url);
    try {
      await expect(ready()).toBeVisible({ timeout: 20_000 });
      return;
    } catch (error) {
      if (attempt === 3) throw error;
    }
  }
}

async function openFixes(page: Page): Promise<void> {
  await gotoStable(page, `/dashboard/scans/${scanId}`, () => page.getByLabel('DNS host:'));
  const expand = page.getByRole('button', { name: 'Expand all' });
  if (await expand.count()) await expand.click();
}

test('1.12 share control: create, view anonymously, ownership, revoke (LIVE)', async ({ browser }) => {
  const page = await owner.ctx.newPage();
  const control = page.getByTestId('share-report-control');
  await gotoStable(page, `/dashboard/scans/${scanId}`, () => control);
  await control.getByRole('button', { name: /Share link \(30 days\)/ }).click();

  const url = await page.locator('#share-link-url').inputValue();
  expect(url).toMatch(/\/shared\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  // The label states the expiry date: 30 days from today (en-GB date).
  const expected = new Date(Date.now() + 30 * 86_400_000).toLocaleDateString('en-GB');
  await expect(control.getByText(new RegExp(`expires ${expected.replace(/\//g, '\\/')}`))).toBeVisible();

  // Anonymous visitor (no cookies at all) can read the report, read-only.
  const anon = await browser.newContext({ baseURL: WEB });
  const anonPage = await anon.newPage();
  await anonPage.goto(url);
  await expect(anonPage.getByTestId('shared-report-banner')).toContainText('Shared read-only report');
  await expect(anonPage.getByRole('heading', { name: SCAN_DOMAIN })).toBeVisible();
  await expect(anonPage.getByRole('button', { name: 'Check again' })).toHaveCount(0);
  const body = await anonPage.content();
  expect(body).not.toContain(owner.email);

  // Another signed-in user cannot create or revoke links, and cannot open the owner's report.
  expect((await call(other, 'POST', `/scans/${scanId}/share-links`, { expiresInDays: 30 })).status()).toBe(403);
  expect((await call(other, 'DELETE', `/scans/${scanId}/share-links`)).status()).toBe(403);
  const otherPage = await other.ctx.newPage();
  await otherPage.goto(`/dashboard/scans/${scanId}`);
  await expect(otherPage.getByTestId('share-report-control')).toHaveCount(0);
  await otherPage.close();

  // A tampered token is "not valid" (404), distinct from "no longer available" (410).
  const tampered = `${url.slice(0, -3)}AAA`;
  await anonPage.goto(tampered);
  await expect(anonPage.getByTestId('shared-report-error')).toContainText('not valid');

  // Revoke from the UI: the previously valid link is now gone.
  await control.getByRole('button', { name: /Revoke all links for this report/ }).click();
  await expect(control.getByRole('status')).toContainText('revoked');
  await anonPage.goto(url);
  await expect(anonPage.getByTestId('shared-report-error')).toContainText('no longer available');

  // A new link created after the revocation works again.
  await control.getByRole('button', { name: /Share link \(30 days\)/ }).click();
  const fresh = await page.locator('#share-link-url').inputValue();
  expect(fresh).not.toBe(url);
  await anonPage.goto(fresh);
  await expect(anonPage.getByTestId('shared-report-banner')).toBeVisible();

  await anon.close();
  await page.close();
});

test('1.13 email fixes card: validation, delivery to the SMTP sink, To/Reply-To and every DNS value (LIVE, local sink only)', async () => {
  const page = await owner.ctx.newPage();
  const card = page.getByTestId('email-fixes-card');
  await gotoStable(page, `/dashboard/fix-wizard/${scanId}`, () => card);

  // Client-side validation: nothing is sent for an invalid address.
  const before = Date.now();
  await card.getByPlaceholder('developer@agency.com').fill('not-an-email');
  await card.getByRole('button', { name: 'Email fixes' }).click();
  await expect(card.getByRole('alert')).toContainText('valid email');
  await expect(page.getByTestId('email-fixes-success')).toHaveCount(0);

  // Server-side validation is enforced independently of the UI.
  expect(
    (await call(owner, 'POST', `/fix-plans/by-scan/${scanId}/email`, { developerEmail: 'nope' })).status(),
  ).toBe(400);
  expect(
    (
      await call(other, 'POST', `/fix-plans/by-scan/${scanId}/email`, {
        developerEmail: `dev-${stamp}@example.com`,
      })
    ).status(),
  ).toBe(403);

  // Valid send.
  const developer = `qa-dev-${stamp}@example.com`;
  await card.getByPlaceholder('developer@agency.com').fill(developer);
  await card.locator('textarea[name="note"]').fill('Please apply these this week.');
  await card.getByRole('button', { name: 'Email fixes' }).click();
  await expect(page.getByTestId('email-fixes-success')).toContainText(developer, { timeout: 30_000 });

  const mail = await waitForMail(developer, before);
  expect(mail.envelopeTo.map((t) => t.toLowerCase())).toContain(developer);
  expect(mail.raw).toMatch(new RegExp(`^Reply-To:.*${owner.email.replace(/[.+]/g, '\\$&')}`, 'im'));
  expect(mail.raw).toMatch(new RegExp(`^To:.*${developer.replace(/[.+]/g, '\\$&')}`, 'im'));
  expect(mail.raw).toContain('Please apply these this week.');

  // Every DNS value shown in the fix plan appears, exactly, in the email.
  const plan = (await (await call(owner, 'GET', `/fix-plans/by-scan/${scanId}`)).json()) as {
    steps: Array<{
      recordType: string | null;
      host: string | null;
      currentValue: string | null;
      recommendedValue: string | null;
      copyValue: string | null;
    }>;
  };
  const dnsSteps = plan.steps.filter((s) => s.recordType && (s.recommendedValue ?? s.copyValue));
  expect(dnsSteps.length).toBeGreaterThan(0);
  for (const step of dnsSteps) {
    expect(mail.raw).toContain(step.recordType as string);
    if (step.host) expect(mail.raw).toContain(step.host);
    if (step.currentValue) expect(mail.raw).toContain(step.currentValue);
    expect(mail.raw).toContain((step.recommendedValue ?? step.copyValue) as string);
  }
  await page.close();
});

test('1.7 all 10 DNS provider instruction panels show their own instructions (LIVE report, UI)', async () => {
  const page = await owner.ctx.newPage();
  await openFixes(page);
  const select = page.getByLabel('DNS host:');
  const seen = new Set<string>();
  for (const provider of TEN_PROVIDERS) {
    await select.selectOption(provider);
    const steps = DNS_HOST_STEPS[provider];
    expect(steps, `${provider} must have dedicated steps`).toBeTruthy();
    const snippet = steps.slice(0, 40);
    await expect(page.getByText(snippet, { exact: false }).first()).toBeVisible();
    // The panel names the provider in its title and shows no other provider's steps.
    await expect(page.getByText(`record in ${provider}`, { exact: false }).first()).toBeVisible();
    for (const otherProvider of TEN_PROVIDERS) {
      if (otherProvider === provider) continue;
      await expect(
        page.getByText(DNS_HOST_STEPS[otherProvider].slice(0, 40), { exact: false }),
      ).toHaveCount(0);
    }
    seen.add(steps);
  }
  expect(seen.size).toBe(10);
  await page.close();
});

test('1.6 per-fix recheck: real NOT_YET persists; FIXED + score change is displayed (LIVE + MOCKED display)', async () => {
  const page = await owner.ctx.newPage();
  await openFixes(page);
  const dmarcFix = page.locator('article').filter({ hasText: 'DMARC' }).first();
  await expect(dmarcFix).toBeVisible();

  // LIVE: the real recheck hits real DNS; DMARC is still unfixed -> "Not yet fixed." with an unchanged score.
  await dmarcFix.getByRole('button', { name: 'Check again' }).click();
  await expect(dmarcFix.getByRole('status')).toContainText('Not yet fixed.', { timeout: 30_000 });
  await expect(dmarcFix.getByRole('status')).toContainText(/Score: \d+ → \d+\/100/);
  await expect(dmarcFix.getByText('Not yet', { exact: true })).toBeVisible();

  // The outcome was stored: it is restored after a full reload.
  await page.reload();
  await expect(page.getByLabel('DNS host:')).toBeVisible({ timeout: 30_000 });
  const expand = page.getByRole('button', { name: 'Expand all' });
  if (await expand.count()) await expand.click();
  await expect(
    page.locator('article').filter({ hasText: 'DMARC' }).first().getByText('Not yet', { exact: true }),
  ).toBeVisible();

  // MOCKED API (display only): a FIXED result with a +8 score change is rendered as such.
  const cors = {
    'access-control-allow-origin': WEB,
    'access-control-allow-credentials': 'true',
    'access-control-allow-headers': 'content-type,x-csrf-token,x-scan-token',
    'access-control-allow-methods': 'POST,OPTIONS',
  };
  await page.route('**/recheck-check', async (route) => {
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: cors });
      return;
    }
    await route.fulfill({
      status: 200,
      headers: { ...cors, 'content-type': 'application/json' },
      body: JSON.stringify({
        checkType: 'DMARC',
        previousStatus: 'WARN',
        currentStatus: 'PASS',
        outcome: 'FIXED',
        previousScore: 70,
        newScore: 78,
        scoreDelta: 8,
        newGrade: 'C',
        summary: 'DMARC policy is p=reject.',
        observedValue: 'v=DMARC1; p=reject',
        evidence: {},
        dnsRecords: [],
        checkedAt: new Date().toISOString(),
      }),
    });
  });
  const fix = page.locator('article').filter({ hasText: 'DMARC' }).first();
  await fix.getByRole('button', { name: 'Check again' }).click();
  await expect(fix.getByRole('status')).toContainText('Fixed!');
  await expect(fix.getByRole('status')).toContainText('Score: 70 → 78/100, +8');
  await expect(fix.getByText('Fixed', { exact: true })).toBeVisible();
  await page.close();
});

test('1.6 ALREADY_OK recheck: badge, banner and wording are distinct from Fixed (LIVE page + MOCKED API response)', async () => {
  const page = await owner.ctx.newPage();
  await openFixes(page);
  const cors = {
    'access-control-allow-origin': WEB,
    'access-control-allow-credentials': 'true',
    'access-control-allow-headers': 'content-type,x-csrf-token,x-scan-token',
    'access-control-allow-methods': 'POST,OPTIONS',
  };
  await page.route('**/recheck-check', async (route) => {
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: cors });
      return;
    }
    await route.fulfill({
      status: 200,
      headers: { ...cors, 'content-type': 'application/json' },
      body: JSON.stringify({
        checkType: 'DMARC',
        previousStatus: 'PASS',
        currentStatus: 'PASS',
        outcome: 'ALREADY_OK',
        previousScore: 78,
        newScore: 78,
        scoreDelta: 0,
        newGrade: 'C',
        summary: 'DMARC policy is p=reject.',
        observedValue: 'v=DMARC1; p=reject',
        evidence: {},
        dnsRecords: [],
        checkedAt: new Date().toISOString(),
      }),
    });
  });
  const fix = page.locator('article').filter({ hasText: 'DMARC' }).first();
  await fix.getByRole('button', { name: 'Check again' }).click();
  await expect(fix.getByRole('status')).toContainText('Already passing.');
  await expect(fix.getByRole('status')).not.toContainText('Fixed!');
  await expect(fix.getByText('Already OK', { exact: true })).toBeVisible();
  await page.close();
});
