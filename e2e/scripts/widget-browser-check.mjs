// Real-browser widget check against the RUNNING stack (API :3333 + worker).
// Usage: node scripts/widget-browser-check.mjs [baseUrl] [key]
import { chromium } from '@playwright/test';
import { existsSync } from 'node:fs';

const base = process.argv[2] ?? 'http://localhost:3333';
const key = process.argv[3] ?? 'wk_ALGTrTeMBqIqydezSNrPzuKQ';

function channel() {
  if (process.env.PLAYWRIGHT_CHANNEL) return process.env.PLAYWRIGHT_CHANNEL;
  const candidates = [
    ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'chrome'],
    ['C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe', 'chrome'],
    ['/mnt/c/Program Files/Google/Chrome/Application/chrome.exe', 'chrome'],
    ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'msedge'],
    ['C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe', 'msedge'],
    ['/mnt/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'msedge'],
    ['/mnt/c/Program Files/Microsoft/Edge/Application/msedge.exe', 'msedge'],
  ];
  for (const [p, c] of candidates) if (existsSync(p)) return c;
  return undefined;
}

const browser = await chromium.launch({ channel: channel(), headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const consoleErrors = [];
page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
page.on('pageerror', e => consoleErrors.push('PAGEERROR: ' + e.message));

const results = [];
async function ask(text, expectRe) {
  const before = await page.locator('.sa-msg-agent').count();
  await page.getByRole('textbox', { name: 'Message' }).fill(text);
  await page.getByRole('button', { name: 'Send message' }).click();
  // wait for a new agent bubble (up to 45s)
  const deadline = Date.now() + 45000;
  let reply = null;
  while (Date.now() < deadline) {
    await page.waitForTimeout(1500);
    const bubbles = page.locator('.sa-msg-agent');
    const n = await bubbles.count();
    if (n > before) {
      reply = (await bubbles.nth(n - 1).innerText()).trim();
      break;
    }
  }
  const status = await page.locator('.sa-status').innerText().catch(() => '');
  results.push({ q: text, reply, status });
  console.log(`\nQ: ${text}\nA: ${reply ?? '(NO REPLY)'}\nstatus: ${status}`);
}

await page.goto(`${base}/widget-demo?key=${key}`, { waitUntil: 'networkidle' });
await page.screenshot({ path: 'e2e/test-results/widget-demo-page.png', fullPage: true });
await page.getByLabel('Open support chat').click();
await page.waitForTimeout(1500);
await page.screenshot({ path: 'e2e/test-results/widget-open.png' });

await ask('hello');
await ask('how do I reset my password?');
await ask('I want a refund for my last payment');

await page.screenshot({ path: 'e2e/test-results/widget-final.png' });
console.log('\nCONSOLE ERRORS:', consoleErrors.length ? consoleErrors : 'none');
await browser.close();
const failed = results.filter(r => !r.reply);
console.log(failed.length ? `\nFAILED: ${failed.length} question(s) got no reply` : '\nALL QUESTIONS ANSWERED');
process.exit(failed.length ? 1 : 0);
