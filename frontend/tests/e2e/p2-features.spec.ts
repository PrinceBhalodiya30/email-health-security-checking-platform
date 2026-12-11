// Public P2 browser checks (1.14 generators, 1.16 FAQ, 1.12 shared-link error states).
// Requires API :3100 and frontend :3101 built with NEXT_PUBLIC_API_BASE_URL=http://localhost:3100/api.
// Run: PLAYWRIGHT_BASE_URL=http://localhost:3101 npx playwright test p2-features
import { expect, test } from '@playwright/test';

test('FAQ: every question opens to a non-empty answer', async ({ page }) => {
  await page.goto('/');
  const buttons = page.locator('button[aria-expanded][aria-controls^="faq"]');
  // Wait for hydration/first compile before counting (the dev server renders this lazily).
  await expect(buttons.first()).toBeAttached({ timeout: 30_000 });
  const count = await buttons.count();
  expect(count).toBeGreaterThanOrEqual(10);
  for (let i = 0; i < count; i++) {
    const b = buttons.nth(i);
    if ((await b.getAttribute('aria-expanded')) !== 'true') await b.click();
    const panelId = await b.getAttribute('aria-controls');
    const panel = panelId ? page.locator(`[id="${panelId}"]`) : b.locator('xpath=following-sibling::*[1]');
    await expect(panel).toBeVisible();
    expect(((await panel.innerText()) ?? '').trim().length).toBeGreaterThan(40);
  }
});

test('generators: SPF record with real lookup count', async ({ page }) => {
  await page.goto('/tools/record-generators');
  await page.getByLabel(/include domains/i).fill('_spf.google.com\nspf.protection.outlook.com');
  await page.getByRole('button', { name: /Generate SPF record/i }).click();
  await expect(page.getByTestId('record-value')).toContainText('v=spf1');
  await expect(page.getByTestId('record-value')).toContainText('include:_spf.google.com');
  await expect(page.getByTestId('lookup-summary')).toBeVisible();
});

test('generators: DMARC, MTA-STS and TLS-RPT tabs produce records', async ({ page }) => {
  await page.goto('/tools/record-generators');
  await page.getByRole('tab', { name: /DMARC/i }).click();
  await page.getByLabel(/Aggregate report address/i).fill('dmarc@example.com');
  await page.getByRole('button', { name: /Generate DMARC record/i }).click();
  await expect(page.getByTestId('record-value')).toContainText('v=DMARC1');

  await page.getByRole('tab', { name: /MTA-STS/i }).click();
  await page.getByLabel(/Your domain/i).fill('example.com');
  await page.getByLabel(/Your mail servers/i).fill('aspmx.l.google.com');
  await page.getByRole('button', { name: /Generate MTA-STS files/i }).click();
  await expect(page.getByTestId('policy-content')).toContainText('mx: aspmx.l.google.com');

  await page.getByRole('tab', { name: /TLS-RPT/i }).click();
  await page.getByLabel(/Your domain/i).fill('example.com');
  await page.getByLabel(/Report destinations/i).fill('tls@example.com');
  await page.getByRole('button', { name: /Generate TLS-RPT record/i }).click();
  await expect(page.getByTestId('record-value')).toContainText('v=TLSRPTv1');
});

test('shared link: an invalid token shows a clear error, not a report', async ({ page }) => {
  await page.goto('/shared/not-a-real-token');
  await expect(page.getByText(/not valid|expired|revoked/i).first()).toBeVisible();
});
