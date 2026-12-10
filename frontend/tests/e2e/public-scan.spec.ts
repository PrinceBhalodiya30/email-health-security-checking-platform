import { expect, test } from '@playwright/test';

test('landing page renders DomainPulse scanner and validates bare domains', async ({
  page,
}) => {
  await page.goto('/');

  await expect(
    page.getByRole('heading', {
      name: /Check Your Store's Email Security/i,
    }),
  ).toBeVisible();

  await page.locator('#store-domain-input').fill('https://invalid-url.com');
  await page
    .locator('#hero-scanner')
    .getByRole('button', { name: /Scan Domain/i })
    .click();

  await expect(
    page.locator('#hero-scanner').getByRole('alert'),
  ).toContainText(
    /Enter a bare domain only/i,
  );
});

test('authenticates through a real Mailpit magic-link OTP', async ({
  page,
  request,
}) => {
  const email = `p1-e2e-${Date.now()}@example.com`;

  await page.goto('/login');
  await page
    .getByLabel(/Work or Store Email Address/i)
    .fill(email);
  await page.getByRole('button', { name: /Continue with Email/i }).click();
  await expect(
    page.getByText(
      /If your email address is eligible, a sign-in link and code have been sent/i,
    ),
  ).toBeVisible();

  await expect
    .poll(async () => {
      const inbox = await request.get('http://127.0.0.1:8025/api/v1/messages');
      const body = (await inbox.json()) as {
        messages: Array<{ ID: string; To: Array<{ Address: string }> }>;
      };
      return body.messages.find(
        (message) => message.To?.[0]?.Address === email,
      )?.ID ?? null;
    })
    .not.toBeNull();

  const inbox = await request.get('http://127.0.0.1:8025/api/v1/messages');
  const inboxBody = (await inbox.json()) as {
    messages: Array<{ ID: string; To: Array<{ Address: string }> }>;
  };
  const message = inboxBody.messages.find(
    (item) => item.To?.[0]?.Address === email,
  );
  if (!message) throw new Error('Magic-link email was not found in Mailpit.');

  const messageResponse = await request.get(
    `http://127.0.0.1:8025/api/v1/message/${message.ID}`,
  );
  const messageBody = (await messageResponse.json()) as { Text: string };
  const otpMatch = /one-time code:\s*(\d{6})/.exec(messageBody.Text);
  if (!otpMatch) throw new Error('Magic-link OTP was not found.');

  await page
    .getByLabel(/6-Digit Verification Code/i)
    .fill(otpMatch[1]);
  await page
    .getByRole('button', { name: /Verify Code & Sign In/i })
    .click();

  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(
    page.getByRole('heading', { name: /Workspace Overview/i }),
  ).toBeVisible();
});
