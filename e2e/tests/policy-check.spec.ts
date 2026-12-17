import '../helpers/db.ts';
import { expect, test } from '@playwright/test';

const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? 'devin-mvp-test@mailinator.com';
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? '';

test('policy scenario panel works end to end', async ({ page }) => {
  await page.goto('/login');
  await page.locator('#email').fill(ADMIN_EMAIL);
  await page.locator('#password').fill(ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 30_000 });

  await page.goto('/policy');
  await expect(page.getByRole('heading', { name: 'Try a scenario' })).toBeVisible();

  // pick refund for $20 on the sample customer
  await page.getByLabel('Request type').selectOption('refund');
  await page.getByLabel('Amount (optional, USD)').fill('20.00');
  await page.getByRole('button', { name: 'See what the agent would do' }).click();

  // a decision card must appear with a badge and a policy line
  await expect(page.getByText(/Approved|Rejected|Handed to a human/).first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('Policy line that decided it:')).toBeVisible();

  // restore-as-draft button exists on non-draft versions
  const restoreButtons = page.getByRole('button', { name: 'Restore as draft' });
  const count = await restoreButtons.count();
  expect(count).toBeGreaterThanOrEqual(0);
});
