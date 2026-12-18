import { expect, test, type Browser, type Page } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  closeDb,
  createEmbedTenant,
  deleteTenant,
  latestProposedAction,
  latestRunCitations,
  mintIdentityToken,
  waitFor,
  type EmbedTenant,
} from '../helpers/db.ts';

// Real-browser proof that the PUBLIC widget works end to end:
//   1. seed a complete live workspace directly in the target database
//      (tenant + owner membership + widget channel + active policy + customer)
//   2. ingest real docs with live embeddings via `pnpm docs:ingest`
//   3. read the embed snippet verbatim from the Channels page
//   4. serve a page from a DIFFERENT origin containing that snippet
//   5. chat as a visitor: greeting, cited how-to, verified refund →
//      holding message + pending approval
//
// To run against the local Docker database instead of Supabase, point
// DATABASE_URL at it before invoking playwright (the API, worker and
// dashboard all inherit it):
//   $env:DATABASE_URL = '<value of TEST_DATABASE_URL from .env>'
//   pnpm test:e2e tests/widget-embed.spec.ts

const API_URL = process.env.E2E_API_URL ?? 'http://localhost:3333';
const ORIGIN = 'http://localhost:4173';
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? 'devin-mvp-test@mailinator.com';
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? '';
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

const execFileAsync = promisify(execFile);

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

/** Reads the Supabase auth user id out of the session cookie's access token. */
async function authUserId(page: Page): Promise<string> {
  const cookies = await page.context().cookies();
  const parts = cookies
    .filter(c => /^sb-.*-auth-token(\.\d+)?$/.test(c.name))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(c => c.value);
  if (parts.length === 0) throw new Error('authUserId: no Supabase session cookie found');
  let raw = decodeURIComponent(parts.join(''));
  if (raw.startsWith('base64-')) {
    raw = Buffer.from(raw.slice('base64-'.length), 'base64url').toString('utf8');
  }
  const session = JSON.parse(raw) as { access_token?: string };
  const token = session.access_token;
  if (!token) throw new Error('authUserId: session cookie has no access_token');
  const payload = JSON.parse(
    Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'),
  ) as { sub?: string };
  if (!payload.sub) throw new Error('authUserId: access token has no sub claim');
  return payload.sub;
}

/** Copies a minimal doc set into a temp dir for `docs:ingest --path`. */
function makeDocDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'embed-docs-'));
  for (const name of ['password-reset.md', 'refunds.md', 'billing.md']) {
    cpSync(join(REPO_ROOT, 'sample-docs', name), join(dir, name));
  }
  return dir;
}

async function ingestDocs(tenantId: string, docDir: string): Promise<void> {
  // Runs the real ingestion path (chunk + live Gemini embeddings) against
  // whatever DATABASE_URL the playwright process was started with.
  // tsx is invoked through node directly: spawning pnpm.cmd/.cmd shims
  // fails with EINVAL on Windows (Node >= 20.12 blocks .cmd without shell).
  const require = createRequire(join(REPO_ROOT, 'packages', 'db', 'package.json'));
  const tsxCli = join(dirname(require.resolve('tsx/package.json')), 'dist', 'cli.mjs');
  await execFileAsync(
    process.execPath,
    [tsxCli, 'src/docs-ingest-cli.ts',
      '--tenant', tenantId, '--path', docDir, '--live'],
    { cwd: join(REPO_ROOT, 'packages', 'db'), timeout: 180_000, maxBuffer: 4 * 1024 * 1024 },
  );
}

function startEmbedServer(): Promise<{ server: Server; url: string; setSnippet: (html: string) => void }> {
  let snippetHtml = '<!doctype html><title>loading</title>';
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html><head><meta charset="utf-8"><title>Embed test</title></head><body>${snippetHtml}</body></html>`);
  });
  return new Promise(resolvePromise => {
    server.listen(4173, '127.0.0.1', () => {
      resolvePromise({
        server,
        url: ORIGIN,
        setSnippet: (html: string) => {
          snippetHtml = html;
        },
      });
    });
  });
}

async function openEmbedWidget(browser: Browser, originUrl: string, identityToken?: string): Promise<Page> {
  const context = await browser.newContext();
  if (identityToken) {
    await context.addInitScript(token => {
      (window as unknown as { SupportAgent?: { identityToken: string } }).SupportAgent = {
        identityToken: token,
      };
    }, identityToken);
  }
  const page = await context.newPage();
  await page.goto(originUrl);
  const host = page.locator('#sa-widget-host');
  await expect(host).toBeAttached({ timeout: 20_000 });
  return page;
}

async function agentBubbleCount(host: ReturnType<Page['locator']>): Promise<number> {
  return host.locator('.sa-msg-agent').count();
}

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
        return reply;
      },
      { timeout: 90_000, intervals: [1_000, 2_000, 3_000] },
    )
    .not.toBe('');
  return reply;
}

test.describe.serial('public widget embed', () => {
  test.setTimeout(8 * 60 * 1000);
  test.afterAll(async () => {
    await closeDb();
  });

  test('embed snippet on a foreign origin gets greeting, cited answer and refund approval', async ({
    browser,
  }) => {
    // --- Seed a complete live workspace in the target database ---
    const owner = await browser.newPage();
    await login(owner);
    const userId = await authUserId(owner);

    const embedServer = await startEmbedServer();
    let tenant: EmbedTenant | null = null;
    let docDir: string | null = null;
    try {
      tenant = await createEmbedTenant({
        name: 'E2E Embed',
        ownerUserId: userId,
        ownerEmail: ADMIN_EMAIL,
        allowedOrigins: [ORIGIN],
      });

      docDir = makeDocDir();
      await ingestDocs(tenant.tenantId, docDir);
      console.log('DOCS INGESTED for tenant', tenant.tenantId);

      // --- Read the embed snippet verbatim from the Channels page ---
      await owner.context().addCookies([
        { name: 'sa_tenant', value: tenant.tenantId, url: 'http://localhost:3000' },
      ]);
      await owner.goto('/channels');
      await expect(owner.getByRole('heading', { name: 'Channels' })).toBeVisible({ timeout: 30_000 });
      const snippetEl = owner.locator('pre').filter({ hasText: 'widget.js' }).first();
      await expect(snippetEl).toBeVisible({ timeout: 15_000 });
      const snippet = ((await snippetEl.textContent()) ?? '').trim();
      console.log('SNIPPET FROM CHANNELS PAGE:', snippet);
      expect(snippet).toContain(`/widget.js" data-key="${tenant.publicKey}"`);
      expect(snippet).toContain(`${API_URL}/widget.js`);

      // --- Serve a page from a different origin with that exact snippet ---
      embedServer.setSnippet(snippet);

      const anon = await openEmbedWidget(browser, embedServer.url);
      const greeting = await sendAndWaitReply(anon, 'hello');
      console.log('EMBED GREETING:', JSON.stringify(greeting));
      expect(greeting.length).toBeGreaterThan(0);

      const howTo = await sendAndWaitReply(anon, 'how do I reset my password?');
      console.log('EMBED HOW-TO:', JSON.stringify(howTo.slice(0, 400)));
      expect(howTo.length).toBeGreaterThan(20);

      const citations = await waitFor(async () => {
        const n = await latestRunCitations(tenant!.tenantName);
        return n > 0 ? n : null;
      }, 30_000);
      console.log('EMBED CITATIONS:', citations);
      expect(citations).toBeGreaterThan(0);
      await anon.context().close();

      // --- Verified customer refund → holding message + pending approval ---
      const identityToken = mintIdentityToken({
        secret: tenant.widgetSecret,
        publicKey: tenant.publicKey,
        customerRef: 'embed-verified',
        email: 'embed-verified@example.com',
      });
      const verified = await openEmbedWidget(browser, embedServer.url, identityToken);
      const refundReply = await sendAndWaitReply(verified, 'I want a refund for my last payment');
      console.log('EMBED REFUND REPLY:', JSON.stringify(refundReply.slice(0, 400)));
      expect(refundReply.toLowerCase()).toMatch(/team|review|shortly|human/);

      const action = await waitFor(async () => {
        const a = await latestProposedAction(tenant!.tenantName);
        return a && a.type === 'refund' && a.status === 'proposed' ? a : null;
      }, 90_000);
      console.log('EMBED PROPOSED ACTION:', JSON.stringify(action));
      expect(action?.status).toBe('proposed');
      await verified.context().close();
    } finally {
      if (tenant) await deleteTenant(tenant.tenantId).catch(() => {});
      if (docDir) rmSync(docDir, { recursive: true, force: true });
      embedServer.server.close();
      await owner.context().close();
    }
  });
});
