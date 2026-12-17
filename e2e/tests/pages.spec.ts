import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { latestTicketId } from '../helpers/db.ts';

// Per-page smoke tests: each dashboard page must load for a signed-in owner
// and render its main heading, at desktop and mobile widths. Screenshots are
// written to docs/screenshots/ for visual review (git-ignored).

const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? 'devin-mvp-test@mailinator.com';
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? '';
const TENANT_NAME = process.env.E2E_TENANT_NAME ?? 'Development tenant';

if (!ADMIN_PASSWORD) {
  throw new Error('E2E_ADMIN_PASSWORD is required — see docs/MANUAL_STEPS.md.');
}

const SHOTS = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../docs/screenshots',
);
mkdirSync(SHOTS, { recursive: true });

async function login(page: Page): Promise<void> {
  await page.goto('/login');
  await page.locator('#email').fill(ADMIN_EMAIL);
  await page.locator('#password').fill(ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 30_000 });
}

const PAGES: { name: string; path: string; heading: RegExp }[] = [
  { name: 'home', path: '/overview', heading: /Welcome back/ },
  { name: 'approvals', path: '/approvals', heading: /Approvals/ },
  { name: 'tickets', path: '/tickets', heading: /Tickets/ },
  { name: 'docs', path: '/docs', heading: /Docs/ },
  { name: 'policy', path: '/policy', heading: /Policy/ },
  { name: 'customers', path: '/customers', heading: /Customers/ },
  { name: 'autonomy', path: '/autonomy', heading: /Autonomy/ },
  { name: 'channels', path: '/channels', heading: /Channels/ },
  { name: 'api-keys', path: '/api-keys', heading: /API and MCP|API keys/ },
  { name: 'audit', path: '/actions', heading: /Action log/ },
  { name: 'settings', path: '/settings', heading: /Settings/ },
  { name: 'access-requests', path: '/access-requests', heading: /Access requests/ },
  { name: 'onboarding', path: '/onboarding', heading: /Set up your workspace/ },
];

test.describe.serial('dashboard pages', () => {
  test('every page loads and screenshots at desktop + mobile', async ({ browser }) => {
    test.setTimeout(10 * 60 * 1000);

    const ticketId = await latestTicketId(TENANT_NAME);
    const pages = ticketId
      ? [...PAGES, { name: 'ticket-detail', path: `/tickets/${ticketId}`, heading: /.*/ }]
      : PAGES;

    // Desktop pass.
    const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const dPage = await desktop.newPage();
    await login(dPage);
    for (const p of pages) {
      await dPage.goto(p.path);
      await expect(dPage.locator('h1, h2').first()).toBeVisible({ timeout: 30_000 });
      if (p.heading.source !== '.*') {
        await expect(dPage.locator('body')).toContainText(p.heading);
      }
      await dPage.screenshot({ path: resolve(SHOTS, `${p.name}-desktop.png`), fullPage: true });
    }
    await desktop.close();

    // Mobile pass (360px — the spec's minimum width).
    const mobile = await browser.newContext({
      viewport: { width: 360, height: 800 },
      isMobile: true,
      hasTouch: true,
    });
    const mPage = await mobile.newPage();
    await login(mPage);
    for (const p of pages) {
      await mPage.goto(p.path);
      await expect(mPage.locator('h1, h2').first()).toBeVisible({ timeout: 30_000 });
      // No horizontal overflow at 360px.
      const overflow = await mPage.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `${p.name} overflows horizontally at 360px`).toBeLessThanOrEqual(1);
      await mPage.screenshot({ path: resolve(SHOTS, `${p.name}-mobile.png`), fullPage: true });
    }
    await mobile.close();
  });
});
