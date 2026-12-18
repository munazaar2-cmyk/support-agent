import '../helpers/db.ts';
import { expect, test } from '@playwright/test';

const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? 'devin-mvp-test@mailinator.com';
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? '';

test('widget appearance settings apply to the live widget', async ({ page, browser }) => {
  await page.goto('/login');
  await page.locator('#email').fill(ADMIN_EMAIL);
  await page.locator('#password').fill(ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 30_000 });

  await page.goto('/channels');
  await page.getByLabel('Chat title').fill('Acme Help Desk');
  await page.getByLabel('Theme color hex').fill('#0f766e');
  await page.getByLabel('Welcome message').fill('Welcome to Acme support — how can we help?');
  await page.getByRole('button', { name: 'Save appearance' }).click();
  await expect(page.getByText('Saved.')).toBeVisible({ timeout: 15_000 });

  // The live widget on the demo page must pick up the branding.
  const widgetPage = await browser.newPage();
  await widgetPage.goto('http://localhost:3333/widget-demo?key=wk_ALGTrTeMBqIqydezSNrPzuKQ');
  const host = widgetPage.locator('#sa-widget-host');
  await expect(host).toBeAttached({ timeout: 15_000 });
  // open the chat
  await host.locator('.sa-launcher').click();
  await expect(host.locator('.sa-header-title')).toHaveText('Acme Help Desk', { timeout: 15_000 });
  await expect(host.locator('.sa-msg-agent').first()).toContainText('Welcome to Acme support');
  const primary = await host.evaluate(el => (el as HTMLElement).style.getPropertyValue('--sa-primary'));
  expect(primary.toLowerCase()).toBe('#0f766e');
  await widgetPage.close();
});
