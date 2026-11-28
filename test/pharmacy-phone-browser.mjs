// Mobile keyboard check for the local pharmacy phone screens. Not part of npm test.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateRelayConfig } from '../relay/config.mjs';
import { createRelayApp } from '../relay/server.mjs';
import { RelayStore } from '../relay/store.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const chrome = process.env.CHROME_PATH || chromium.executablePath();
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-browser-'));
const port = 27973;
const origin = `http://127.0.0.1:${port}`;
const config = validateRelayConfig({
  stateDir: root, publicOrigin: origin, host: '127.0.0.1', port, allowPharmacyPhoneScreens: true,
}, { allowLocalOrigin: true });
const store = new RelayStore(config.databaseFile);
const { app, stop } = createRelayApp({ config, store });
const server = await new Promise((resolve, reject) => {
  const instance = app.listen(port, '127.0.0.1', () => resolve(instance));
  instance.on('error', reject);
});
const failures = [];
const check = (ok, message) => { if (!ok) failures.push(message); };
const browser = await chromium.launch({ executablePath: chrome, headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const posts = [];
  page.on('request', (request) => {
    if (request.method() === 'POST') posts.push(request.url());
  });
  await page.goto(`${origin}/connexion.html`);
  await page.waitForSelector('#phone-continue:not([hidden])');
  check((await page.locator('#phone-unavailable').innerText()).includes('Aucun appel'), 'sign-in says no call');
  check(await page.locator('a[href="/register.html"]').isVisible(), 'sign-in offers signup');
  check(await page.locator('a[href="/staff.html"]').isVisible(), 'sign-in keeps the staff link');
  const box = await page.locator('#phone-continue').boundingBox();
  check(box.height >= 44 && box.width >= 44, 'continue control is at least 44px');
  await page.locator('#pharmacy-phone').focus();
  await page.keyboard.type('514555');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#phone-result:not([hidden])');
  check((await page.locator('#phone-result').innerText()).includes('10 chiffres'), 'short phone is refused');
  await page.locator('#pharmacy-phone').fill('514-111-1111');
  await page.locator('#phone-continue').click();
  check((await page.locator('#phone-result').innerText()).includes('10 chiffres'), 'founder number is refused');
  await page.locator('#pharmacy-phone').fill('514-555-0100');
  await page.keyboard.press('Enter');
  const kept = await page.locator('#phone-result').innerText();
  check(kept.includes('Aucun appel') && kept.includes('vient plus tard'), 'valid sign-in sends nothing');
  await page.goto(`${origin}/register.html`);
  await page.waitForSelector('#signup-screen:not([hidden])');
  check(await page.locator('#registration-closed').isHidden(), 'local signup replaces the closed notice');
  check(await page.locator('#register-form').isHidden(), 'the claim form stays closed');
  check((await page.locator('h1').innerText()) === 'Inscrire ma pharmacie', 'signup is distinct from sign-in');
  await page.locator('#signup-phone').fill('5145550102');
  await page.locator('#signup-continue').click();
  const signed = await page.locator('#signup-result').innerText();
  check(signed.includes('Aucun compte') && signed.includes('vient plus tard'), 'signup opens no account');
  check(posts.length === 0, 'no request was sent');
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
console.log('pharmacy phone screen passed');
