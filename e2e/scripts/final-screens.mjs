// Final-pass screenshots: public pages + widget, desktop & mobile.
import { chromium } from '@playwright/test';
import { existsSync } from 'node:fs';

const DASH = 'http://localhost:3000';
const API = 'http://localhost:3333';
const OUT = '../docs/screenshots';
const KEY = process.argv[2] ?? 'wk_ALGTrTeMBqIqydezSNrPzuKQ';

function channel() {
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
const shots = [
  ['landing', `${DASH}/`, 'full'],
  ['login', `${DASH}/login`, 'full'],
  ['invite-invalid', `${DASH}/invite/not-a-real-token`, 'full'],
  ['widget', `${API}/widget-demo?key=${KEY}`, 'viewport'],
];
for (const [name, url, mode] of shots) {
  for (const [label, viewport] of [['desktop', { width: 1440, height: 900 }], ['mobile', { width: 390, height: 844 }]]) {
    const ctx = await browser.newContext({ viewport });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    try {
      await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 });
      if (name === 'widget') {
        const launcher = page.locator('button.sa-launcher');
        if (await launcher.count()) { await launcher.click(); await page.waitForTimeout(800); }
      }
      await page.screenshot({ path: `${OUT}/final-${label}-${name}.png`, fullPage: mode === 'full' });
      /* global document */
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      console.log(`${label}-${name}: ok overflow=${overflow}px errors=${errors.length}${errors.length ? ' :: ' + errors[0] : ''}`);
    } catch (e) {
      console.log(`${label}-${name}: FAIL ${e.message}`);
    }
    await ctx.close();
  }
}
await browser.close();
