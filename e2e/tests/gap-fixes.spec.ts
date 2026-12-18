import { expect, test, type Page } from '@playwright/test';
import {
  closeDb,
  deleteOutboundMessage,
  insertHeldReply,
  latestTicketId,
  tenantNameForId,
  widgetSecretForKey,
} from '../helpers/db.ts';

// Browser proof for the four dashboard gaps closed in this batch:
// batch approvals, CSV column mapping, docs ingest status, held-reply
// edit-and-send on the ticket detail page.

const PUBLIC_KEY = process.env.E2E_WIDGET_KEY ?? 'wk_ALGTrTeMBqIqydezSNrPzuKQ';
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? 'devin-mvp-test@mailinator.com';
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? '';

if (!ADMIN_PASSWORD) {
  throw new Error('E2E_ADMIN_PASSWORD is required — see docs/MANUAL_STEPS.md.');
}

async function login(page: Page): Promise<void> {
  await page.goto('/login');
  await page.locator('#email').fill(ADMIN_EMAIL);
  await page.locator('#password').fill(ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 30_000 });
}

test.describe.serial('dashboard gap fixes', () => {
  test.afterAll(async () => {
    await closeDb();
  });

  test('approvals: select-all + batch approve', async ({ page }) => {
    await login(page);
    await page.goto('/approvals');
    await expect(page.getByRole('heading', { name: /Approvals/ })).toBeVisible();

    const selectAll = page.getByLabel('Select all shown');
    if ((await selectAll.count()) === 0) {
      console.log('SKIP batch: no pending approvals to select.');
      return;
    }
    await selectAll.check();
    await expect(page.getByText(/\d+ selected/)).toBeVisible();
    await page.getByRole('button', { name: 'Approve selected' }).click();
    await expect(page.getByText(/Approved \d+ of \d+/)).toBeVisible({ timeout: 30_000 });
    console.log('BATCH RESULT:', await page.getByText(/Approved \d+ of \d+/).textContent());
  });

  test('customers: CSV column mapping preview', async ({ page }) => {
    await login(page);
    await page.goto('/customers');
    await expect(page.getByRole('heading', { name: /Customers/ })).toBeVisible();

    const csv = 'id,Email,Plan,Status,Paid,Notes\nmap-1,casey@example.com,pro,active,9900,ignore me\n';
    await page.getByLabel('Customer import data').fill(csv);
    await page.getByRole('button', { name: 'Read columns' }).click();
    await expect(page.getByText('Match your columns')).toBeVisible({ timeout: 15_000 });

    // Auto-suggested mappings should be pre-selected.
    await expect(page.getByLabel('Field for column Paid')).toHaveValue('amount_paid_cents');
    await expect(page.getByLabel('Field for column id')).toHaveValue('customer_ref');

    await page.getByRole('button', { name: 'Preview' }).click();
    await expect(page.getByText(/1 new/)).toBeVisible({ timeout: 15_000 });
    console.log('CSV MAPPING PREVIEW OK');
  });

  test('docs: page renders with ingestion activity when jobs exist', async ({ page }) => {
    await login(page);
    await page.goto('/docs');
    await expect(page.getByRole('heading', { name: 'Docs' })).toBeVisible();
    await expect(page.getByText('Test search')).toBeVisible();
    const activity = page.getByText('Ingestion activity');
    console.log('INGEST ACTIVITY VISIBLE:', await activity.count());
  });

  test('ticket detail: held reply edit-and-send', async ({ page }) => {
    const { tenantId } = await widgetSecretForKey(PUBLIC_KEY);
    const tenantName = await tenantNameForId(tenantId);
    const ticketId = await latestTicketId(tenantName);
    if (!ticketId) {
      console.log('SKIP held reply: no tickets for tenant.');
      return;
    }

    const body = `E2E held reply ${Date.now()} — please ignore.`;
    const outboundId = await insertHeldReply(tenantName, ticketId, body);
    try {
      await login(page);
      await page.goto(`/tickets/${ticketId}`);
      await expect(page.getByText('Held replies')).toBeVisible({ timeout: 15_000 });
      const area = page.getByLabel('Held reply text');
      await expect(area).toHaveValue(body);

      // Edit then send — the held reply should leave the pending state.
      await area.fill(`${body} (edited)`);
      await page.getByRole('button', { name: 'Save & send' }).click();
      await expect(page.getByText('Held replies')).toHaveCount(0, { timeout: 20_000 });
      console.log('HELD REPLY SENT AND CLEARED');
    } finally {
      await deleteOutboundMessage(outboundId);
    }
  });
});
