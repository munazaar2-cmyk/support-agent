import { expect, test, type Browser, type Page } from '@playwright/test';
import { confirmAuthEmail } from '../helpers/db.ts';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

// Credentials come from the environment — never commit passwords.
// E2E_ADMIN_EMAIL / E2E_ADMIN_PASSWORD: a platform-admin account that
// already exists in Supabase Auth (see docs/MANUAL_STEPS.md).
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? 'devin-mvp-test@mailinator.com';
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? '';
const API_URL = 'http://localhost:3333';

const stamp = Date.now();
const INVITEE_EMAIL = `e2e-${stamp}@mailinator.com`;
// Generated per run — the invitee account is disposable.
const INVITEE_PASSWORD = `E2e-${stamp}x!`;
const COMPANY = `E2E Widgets ${stamp}`;

if (!ADMIN_PASSWORD) {
  throw new Error('E2E_ADMIN_PASSWORD is required — see docs/MANUAL_STEPS.md.');
}

const FIXTURE_DOC = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../fixtures/help-doc.md',
);

async function newPage(browser: Browser): Promise<{ context: Awaited<ReturnType<Browser['newContext']>>; page: Page }> {
  const context = await browser.newContext({ baseURL: 'http://localhost:3000' });
  const page = await context.newPage();
  return { context, page };
}

async function login(page: Page, email: string, password: string): Promise<void> {
  await page.goto('/login');
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 30_000 });
}

test.describe.serial('invite-only onboarding', () => {
  test('landing → request access → approve → invite → onboarding → launch → widget', async ({
    browser,
  }) => {
    test.setTimeout(6 * 60 * 1000);

    // ---------- 1. Public landing page ----------
    const visitor = await newPage(browser);
    await visitor.page.goto('/');
    await expect(
      visitor.page.getByRole('heading', {
        name: /AI support that knows your product/,
      }),
    ).toBeVisible();
    await expect(visitor.page.locator('body')).toContainText('Request access');
    // No pricing anywhere on the public page.
    await expect(visitor.page.locator('body')).not.toContainText('$');
    await expect(visitor.page.locator('body')).not.toContainText(/\bpricing\b/i);

    // ---------- 2. Request access ----------
    await visitor.page.locator('#ra-name').fill('E2E Invitee');
    await visitor.page.locator('#ra-email').fill(INVITEE_EMAIL);
    await visitor.page.locator('#ra-company').fill(COMPANY);
    await visitor.page.locator('#ra-website').fill('https://e2e-widgets.example.com');
    await visitor.page.locator('#ra-tool').fill('Shared inbox');
    await visitor.page.locator('#ra-message').fill('E2E test request — please ignore.');
    await visitor.page.getByRole('button', { name: 'Request access' }).click();
    await expect(visitor.page.getByText('Request received.')).toBeVisible();

    // Duplicate submission shows the same success message (no enumeration).
    await visitor.page.goto('/');
    await visitor.page.locator('#ra-name').fill('E2E Invitee');
    await visitor.page.locator('#ra-email').fill(INVITEE_EMAIL);
    await visitor.page.locator('#ra-company').fill(COMPANY);
    await visitor.page.getByRole('button', { name: 'Request access' }).click();
    await expect(visitor.page.getByText('Request received.')).toBeVisible();

    // ---------- 3. Platform admin approves ----------
    const admin = await newPage(browser);
    await login(admin.page, ADMIN_EMAIL, ADMIN_PASSWORD);
    await admin.page.goto('/access-requests');
    const row = admin.page.locator('li', { hasText: INVITEE_EMAIL });
    await expect(row).toBeVisible({ timeout: 30_000 });
    await row.getByRole('button', { name: 'Approve' }).click();
    const inviteUrl = await row.locator('p.font-mono').innerText();
    expect(inviteUrl).toMatch(/\/invite\/.+/);

    // A tenant owner (non-platform-admin) must not see Access requests.
    // (The admin is also an owner of their own tenant — the gate is the
    // platform_admins flag, covered by unit tests; skip UI negative here.)

    // ---------- 4. Invite acceptance ----------
    const invitee = await newPage(browser);
    await invitee.page.goto(inviteUrl);
    await expect(invitee.page.getByText(COMPANY)).toBeVisible();
    await invitee.page.locator('#invite-password').fill(INVITEE_PASSWORD);
    await invitee.page.getByRole('button', { name: /accept|create|continue/i }).click();
    // With Supabase email confirmation on, signUp returns no session, so the
    // app bounces /onboarding → /login. The client-side redirect passes
    // through /onboarding transiently, so wait for a stable terminal page
    // instead of matching the URL once.
    const loginEmail = invitee.page.locator('#email');
    const onboardingReady = invitee.page.getByText('Set up your workspace');
    await expect(loginEmail.or(onboardingReady)).toBeVisible({ timeout: 30_000 });
    if (await loginEmail.isVisible()) {
      // Confirm the email the way SMTP delivery would, then sign in.
      await confirmAuthEmail(INVITEE_EMAIL);
      await login(invitee.page, INVITEE_EMAIL, INVITEE_PASSWORD);
    }
    // ---------- 5. Onboarding wizard ----------
    await invitee.page.goto('/onboarding');
    await expect(invitee.page.getByRole('heading', { name: 'Company details' })).toBeVisible();

    // Step 1 — company name.
    await invitee.page.getByLabel('Workspace name').fill(COMPANY);
    await invitee.page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(invitee.page.getByText('Saved.')).toBeVisible();
    await invitee.page.getByRole('button', { name: 'Next' }).click();

    // Step 2 — upload a doc (synchronous ingest + embedding).
    await expect(invitee.page.getByRole('heading', { name: 'Connect your docs' })).toBeVisible();
    await invitee.page.locator('input[type="file"][name="files"]').setInputFiles(FIXTURE_DOC);
    await invitee.page.getByRole('button', { name: 'Upload', exact: true }).click();
    await expect(invitee.page.getByText('Files ingested.')).toBeVisible({ timeout: 120_000 });
    await invitee.page.getByRole('button', { name: 'Next' }).click();

    // Step 3 — policy test panel.
    await expect(invitee.page.getByRole('heading', { name: 'Your support policy' })).toBeVisible();
    await invitee.page.getByRole('button', { name: 'Test policy' }).click();
    await expect(invitee.page.locator('pre').last()).toContainText(/"(decision|outcome|allowed)"/i, {
      timeout: 30_000,
    });
    await invitee.page.getByRole('button', { name: 'Next' }).click();

    // Step 4 — customers CSV (optional but exercised).
    await expect(invitee.page.getByRole('heading', { name: 'Customers (optional)' })).toBeVisible();
    await invitee.page
      .getByLabel('Customers CSV')
      .fill('customer_ref,email,display_name,plan_name,subscription_status,amount_paid_cents\n' +
        'cust_1,ada@example.com,Ada,pro,active,9900');
    await invitee.page.getByRole('button', { name: 'Import', exact: true }).click();
    await expect(invitee.page.locator('pre')).toContainText(/import/i, { timeout: 30_000 });
    await invitee.page.getByRole('button', { name: 'Next' }).click();

    // Step 5 — extra docs: skip.
    await invitee.page.getByRole('button', { name: 'Next' }).click();

    // Step 6 — test chat with the real agent (live model).
    await expect(invitee.page.getByRole('heading', { name: 'Test chat' })).toBeVisible();
    await invitee.page.getByLabel('Test message').fill('How do I reset my password?');
    await invitee.page.getByRole('button', { name: 'Send', exact: true }).click();
    const agentBubble = invitee.page
      .locator('div.max-h-80')
      .locator('span.bg-card')
      .last();
    await expect(agentBubble).toBeVisible({ timeout: 120_000 });
    await expect(agentBubble).not.toContainText('Test chat failed');
    const agentReply = await agentBubble.innerText();
    expect(agentReply.trim().length).toBeGreaterThan(10);
    await invitee.page.getByRole('button', { name: 'Next' }).click();

    // Step 7 — channels: grab the widget public key from the snippet.
    await expect(invitee.page.getByRole('heading', { name: 'Channels' })).toBeVisible();
    const snippet = await invitee.page.locator('pre').innerText();
    const keyMatch = snippet.match(/data-key="(wk_[A-Za-z0-9]+)"/);
    expect(keyMatch, 'widget snippet should contain a wk_ public key').not.toBeNull();
    const widgetKey = keyMatch![1]!;
    await invitee.page.getByRole('button', { name: 'Next' }).click();

    // Step 8 — launch.
    await expect(invitee.page.getByRole('heading', { name: 'Launch' })).toBeVisible();
    await invitee.page.getByRole('button', { name: 'Launch', exact: true }).click();
    await expect(invitee.page.getByText(/workspace is live/i)).toBeVisible({ timeout: 30_000 });

    // ---------- 6. Allow the API origin, then widget answers ----------
    await invitee.page.goto('/channels');
    const originsBox = invitee.page.locator('textarea').first();
    await originsBox.fill(API_URL);
    await invitee.page.getByRole('button', { name: 'Save origins' }).click();
    await expect(invitee.page.getByText('Saved.')).toBeVisible({ timeout: 30_000 });

    const widgetPage = await invitee.context.newPage();
    await widgetPage.goto(`${API_URL}/widget-demo?key=${widgetKey}`);
    await widgetPage.locator('button.sa-launcher').click();
    await widgetPage.locator('input.sa-input').fill('How do I reset my password?');
    await widgetPage.locator('button.sa-send').click();

    // The worker picks up the run_ticket job, the agent answers from the
    // uploaded doc, and the reply auto-sends back to the widget.
    // The widget shows a canned greeting bubble on open, so wait for the
    // agent reply itself (a second .sa-msg-agent matching the answer).
    const widgetReply = widgetPage
      .locator('.sa-msg-agent')
      .filter({ hasText: /password|reset|settings/i })
      .last();
    await expect(widgetReply).toBeVisible({ timeout: 180_000 });
    const replyText = await widgetReply.innerText();
    expect(replyText.trim().length).toBeGreaterThan(10);

    await visitor.context.close();
    await admin.context.close();
    await invitee.context.close();
  });
});
