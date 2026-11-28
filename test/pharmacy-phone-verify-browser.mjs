// Local browser check for fictional phone matching. Not part of npm test.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateRelayConfig } from '../relay/config.mjs';
import { createRelayApp } from '../relay/server.mjs';
import { RelayStore } from '../relay/store.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const chrome = process.env.CHROME_PATH || chromium.executablePath();
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-verify-browser-'));
const port = 27974;
const origin = `http://127.0.0.1:${port}`;
const config = validateRelayConfig({
  stateDir: root,
  publicOrigin: origin,
  host: '127.0.0.1',
  port,
  allowPharmacyPhoneScreens: true,
  allowPharmacyPhoneVerify: true,
}, { allowLocalOrigin: true });
const store = new RelayStore(config.databaseFile);
const { app, stop } = createRelayApp({ config, store, voiceProvider: null });
const server = await new Promise((resolve, reject) => {
  const instance = app.listen(port, '127.0.0.1', () => resolve(instance));
  instance.on('error', reject);
});
const failures = [];
const check = (ok, message) => { if (!ok) failures.push(message); };
const browser = await chromium.launch({ executablePath: chrome, headless: true });
const ADDRESS = '100 Rue Fictive, Montréal, QC H2X 1A1';
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const posts = [];
  page.on('request', (request) => {
    if (request.method() === 'POST') posts.push(new URL(request.url()).pathname);
  });
  await page.goto(`${origin}/connexion.html`);
  await page.waitForSelector('#phone-continue:not([hidden])');
  await page.waitForSelector('#phone-location:not([hidden])');
  check((await page.locator('#phone-unavailable').innerText()).includes('Aucun appel'), 'sign-in says no call');
  check(await page.locator('a[href="/staff.html"]').isVisible(), 'staff link stays');
  await page.locator('#pharmacy-phone').fill('514-111-1111');
  await page.locator('#pharmacy-branch').fill('fx-qc-nord');
  await page.locator('#pharmacy-address').fill(ADDRESS);
  await page.locator('#phone-continue').click();
  await page.waitForSelector('#phone-result:not([hidden])');
  check((await page.locator('#phone-result').innerText()).includes('10 chiffres'), 'founder number is refused');
  check(posts.length === 0, 'founder number sends nothing');
  await page.locator('#pharmacy-phone').fill('5145550102');
  await page.locator('#phone-continue').click();
  await page.waitForFunction(() => document.querySelector('#phone-result')?.textContent?.includes('revue manuelle'));
  check((await page.locator('#phone-result').innerText()).includes('Aucun compte'), 'wrong branch opens no account');
  await page.locator('#pharmacy-phone').fill('514-555-0100');
  await page.locator('#phone-continue').click();
  await page.waitForFunction(() => document.querySelector('#phone-result')?.textContent?.includes('succursale fictive'));
  const matched = await page.locator('#phone-result').innerText();
  check(matched.includes('Aucun appel') && matched.includes('Aucun compte'), 'a match places no call and opens no account');
  check(posts.every((pathName) => pathName === '/relay/v1/pharmacy-phone/match'), 'only the fictional match is posted');
  check(posts.length === 2, 'the two evidence checks were posted');
  await page.goto(`${origin}/register.html`);
  await page.waitForSelector('#signup-screen:not([hidden])');
  await page.waitForSelector('#signup-location:not([hidden])');
  check(await page.locator('#register-form').isHidden(), 'the claim form stays closed');
  check(await page.locator('#r-voice').isHidden() || await page.locator('#register-form').isHidden(), 'voice stays inside the closed form');
  await page.locator('#signup-phone').fill('5145550100');
  await page.locator('#signup-branch').fill('fx-qc-nord');
  await page.locator('#signup-address').fill(ADDRESS);
  await page.locator('#signup-continue').click();
  await page.waitForFunction(() => document.querySelector('#signup-result')?.textContent?.includes('Aucun compte'));
  check((await page.locator('#signup-result').innerText()).includes('succursale fictive'), 'signup match opens no account');
  check(posts.every((pathName) => pathName === '/relay/v1/pharmacy-phone/match'), 'signup does not call a provider');
  await page.close();
} finally {
  await browser.close();
  await new Promise((resolve) => { stop(); server.close(() => { store.close(); resolve(); }); });
  fs.rmSync(root, { recursive: true, force: true });
}
if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
console.log('pharmacy phone verify passed');
