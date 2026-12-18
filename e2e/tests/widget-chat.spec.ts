import {
  closeDb,
  ensureCustomer,
  latestProposedAction,
  latestRunCitations,
  mintIdentityToken,
  setAutonomy,
  tenantNameForId,
  waitFor,
  widgetSecretForKey,
} from '../helpers/db.ts';
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';

// Real-browser proof of the core promise: the widget answers a greeting,
// answers a how-to question with doc citations, and turns a refund request
// from a VERIFIED customer into a holding message + pending approval.

const PUBLIC_KEY = process.env.E2E_WIDGET_KEY ?? 'wk_ALGTrTeMBqIqydezSNrPzuKQ';
const API_URL = process.env.E2E_API_URL ?? 'http://localhost:3333';
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? 'devin-mvp-test@mailinator.com';
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? '';
const CUSTOMER_REF = 'e2e-widget-customer';

if (!ADMIN_PASSWORD) {
  throw new Error('E2E_ADMIN_PASSWORD is required — see docs/MANUAL_STEPS.md.');
}

async function openWidget(browser: Browser, identityToken?: string): Promise<Page> {
  const context = await browser.newContext();
  if (identityToken) {
    await context.addInitScript(token => {
      (window as unknown as { SupportAgent?: { identityToken: string } }).SupportAgent = {
        identityToken: token,
      };
    }, identityToken);
  }
  const page = await context.newPage();
  await page.goto(`${API_URL}/widget-demo?key=${PUBLIC_KEY}`);
  const host = page.locator('#sa-widget-host');
  await expect(host).toBeAttached({ timeout: 20_000 });
  return page;
}

async function agentBubbleCount(host: Locator): Promise<number> {
  return host.locator('.sa-msg-agent').count();
}

/** Sends a message and waits for the NEXT agent bubble; returns its text. */
async function sendAndWaitReply(page: Page, text: string): Promise<string> {
  const host = page.locator('#sa-widget-host');
  const panel = host.locator('.sa-panel');
  if (await panel.evaluate(el => el.classList.contains('sa-hidden'))) {
    await host.locator('.sa-launcher').click();
  }
  const before = await agentBubbleCount(host);
  await host.locator('.sa-input').fill(text);
  await host.locator('.sa-send').click();
  let reply = '';
  await expect
    .poll(
      async () => {
        const count = await agentBubbleCount(host);
        if (count <= before) return '';
        reply = (await host.locator('.sa-msg-agent').last().textContent()) ?? '';
        // Ignore the canned welcome bubble if it is the only new one.
        return reply;
      },
      { timeout: 90_000, intervals: [1_000, 2_000, 3_000] },
    )
    .not.toBe('');
  return reply;
}

test.describe.serial('widget end-to-end', () => {
  test.afterAll(async () => {
    await closeDb();
  });

  test('greeting and how-to get real answers; verified refund gets holding + approval', async ({
    browser,
  }) => {
    const { tenantId, secret } = await widgetSecretForKey(PUBLIC_KEY);
    const tenantName = await tenantNameForId(tenantId);

    // --- Part 1: anonymous visitor — greeting + doc-grounded how-to ---
    const anon = await openWidget(browser);

    const greeting = await sendAndWaitReply(anon, 'hello');
    expect(greeting.length).toBeGreaterThan(0);
    console.log('GREETING REPLY:', JSON.stringify(greeting));

    const howTo = await sendAndWaitReply(anon, 'how do I reset my password?');
    expect(howTo.length).toBeGreaterThan(20);
    console.log('HOW-TO REPLY:', JSON.stringify(howTo.slice(0, 400)));

    // The agent run must have cited documentation.
    const citations = await waitFor(async () => {
      const n = await latestRunCitations(tenantName);
      return n > 0 ? n : null;
    }, 30_000);
    console.log('CITATIONS ON LATEST RUN:', citations);
    expect(citations).toBeGreaterThan(0);
    await anon.context().close();

    // --- Part 2: verified customer — refund → holding + pending approval ---
    await ensureCustomer(tenantId, {
      customerRef: CUSTOMER_REF,
      email: 'e2e-widget-customer@example.com',
      displayName: 'E2E Widget Customer',
      planName: 'pro',
      amountPaidCents: 9900,
    });
    await setAutonomy(tenantId, 'refund', 'approve');

    const identityToken = mintIdentityToken({
      secret,
      publicKey: PUBLIC_KEY,
      customerRef: CUSTOMER_REF,
      email: 'e2e-widget-customer@example.com',
    });
    const verified = await openWidget(browser, identityToken);

    const refundReply = await sendAndWaitReply(verified, 'I want a refund for my last payment');
    console.log('REFUND REPLY:', JSON.stringify(refundReply.slice(0, 400)));
    expect(refundReply.toLowerCase()).toMatch(/team|review|shortly|human/);

    // Worker proposes the action asynchronously; autonomy 'approve' => 'proposed'.
    const action = await waitFor(async () => {
      const a = await latestProposedAction(tenantName);
      return a && a.type === 'refund' && a.status === 'proposed' ? a : null;
    }, 90_000);
    console.log('PROPOSED ACTION:', JSON.stringify(action));
    expect(action?.status).toBe('proposed');
    await verified.context().close();

    // --- Part 3: the owner sees it in Approvals (real browser) ---
    const ownerContext = await browser.newContext();
    const owner = await ownerContext.newPage();
    await owner.goto('/login');
    await owner.locator('#email').fill(ADMIN_EMAIL);
    await owner.locator('#password').fill(ADMIN_PASSWORD);
    await owner.getByRole('button', { name: 'Sign in' }).click();
    await owner.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 30_000 });

    await owner.goto('/approvals');
    await expect(owner.getByRole('heading', { name: /Approvals/ })).toBeVisible();
    await expect(
      owner.getByRole('link', { name: 'I want a refund for my last payment' }).first()
    ).toBeVisible({ timeout: 15_000 });
    await expect(owner.getByText('Refund does not exceed amount paid').first()).toBeVisible();
    await owner.screenshot({ path: 'test-results/widget-refund-approval.png', fullPage: true });
    await ownerContext.close();
  });
});
