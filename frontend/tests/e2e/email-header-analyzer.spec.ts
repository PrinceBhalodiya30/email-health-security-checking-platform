import { expect, test } from '@playwright/test';

const HEADERS = [
  'Authentication-Results: mx.example; spf=pass smtp.mailfrom=shop.example; dkim=none; dmarc=pass header.from=shop.example',
  'Received: from a by b; Tue, 1 Jan 2030 10:00:00 +0000',
  'From: a@shop.example',
].join('\n');

test('analyses headers in the browser with zero network requests', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/tools/email-header-analyzer');
  await page.waitForLoadState('networkidle'); // let hydration finish before measuring
  const requests: string[] = [];
  // Data can only leave the page through these resource types (fonts/scripts are static assets).
  const LEAKING = new Set(['fetch', 'xhr', 'websocket', 'ping', 'eventsource', 'other']);
  page.on('request', (r) => {
    if (r.url().startsWith('data:') || r.url().startsWith('blob:')) return;
    if (LEAKING.has(r.resourceType()) || r.method() !== 'GET') requests.push(`${r.method()} ${r.resourceType()} ${r.url()}`);
  });
  await page.getByLabel(/raw email headers/i).fill(HEADERS);
  await page.getByRole('button', { name: /analyse headers/i }).click();
  await expect(page.getByTestId('header-results')).toBeVisible();
  await expect(page.getByText(/Reported results, not verified results/i)).toBeVisible();
  await page.getByRole('button', { name: /copy report/i }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: /download \.txt/i }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('email-header-analysis.txt');
  expect(requests).toEqual([]);
});
