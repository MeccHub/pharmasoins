// Mobile keyboard check for the fictional pharmacy dashboard. Not part of npm test.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateRelayConfig } from '../relay/config.mjs';
import { createRelayApp } from '../relay/server.mjs';
import { RelayStore } from '../relay/store.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const chrome = process.env.CHROME_PATH || chromium.executablePath();
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-browser-'));
const port = 27975;
const origin = `http://127.0.0.1:${port}`;
const config = validateRelayConfig({
  stateDir: root, publicOrigin: origin, host: '127.0.0.1', port,
  allowPatientHandoff: true, allowPharmacyDashboard: true,
}, { allowLocalOrigin: true });
const store = new RelayStore(config.databaseFile);
const { app, stop } = createRelayApp({ config, store });
const server = await new Promise((resolve, reject) => {
  const instance = app.listen(port, '127.0.0.1', () => resolve(instance));
  instance.on('error', reject);
});
const failures = [];
const check = (ok, message) => { if (!ok) failures.push(message); };
const created = await (await fetch(`${origin}/relay/v1/handoff/requests`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    name: 'Personne Fictive', reason: 'symptoms', contact: 'phone', phone: '5145550101', consent: true,
  }),
})).json();
const replaced = await (await fetch(`${origin}/relay/v1/handoff/replace`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ ref: created.ref, proof: created.patientProof }),
})).json();
const browser = await chromium.launch({ executablePath: chrome, headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const posts = [];
  page.on('request', (request) => {
    if (request.method() === 'POST') posts.push(new URL(request.url()).pathname);
  });
  await page.goto(`${origin}/tableau.html`);
  check((await page.locator('#dashboard-closed').innerText()).includes('n’est pas encore disponible'), 'closed sentence is in the page');
  await page.waitForSelector('#dashboard-app:not([hidden])');
  check(await page.locator('#dashboard-closed').isHidden(), 'loopback opens the dashboard');
  await page.locator('#staff-id').fill('fx-staff-nord');
  await page.locator('#staff-continue').focus();
  const box = await page.locator('#staff-continue').boundingBox();
  check(box.height >= 44 && box.width >= 44, 'continue control is at least 44px');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#dashboard-work:not([hidden])');
  await page.locator('#nav-cases').focus();
  await page.keyboard.press('Tab');
  check((await page.evaluate(() => document.activeElement?.id)) === 'nav-add', 'tab reaches add request');
  await page.locator('#nav-add').click();
  await page.locator('#claim-ref').fill(replaced.ref);
  await page.locator('#accept-terms').click();
  await page.waitForFunction(() => document.querySelector('#dashboard-result')?.textContent?.includes('conditions'));
  await page.locator('#attach-request').click();
  await page.waitForFunction(() => document.querySelector('#case-list')?.textContent?.includes('Personne Fictive'));
  const line = await page.locator('#case-list').innerText();
  check(line.includes('Reçue par la pharmacie'), 'the attached consultation shows the received line');
  check(line.includes('Ouvrir le formulaire'), 'the next action is shown');
  await page.getByRole('button', { name: 'Ouvrir' }).click();
  await page.waitForSelector('#case-detail:not([hidden])');
  check((await page.locator('#case-reason').innerText()).includes('Symptômes ou condition commune'), 'detail shows the reason');
  check((await page.locator('#case-phone').innerText()).includes('5145550101'), 'detail shows the phone');
  check((await page.locator('#case-contact').innerText()).includes('Téléphone'), 'detail shows how to reach the patient');
  await page.locator('#case-state').selectOption('callback');
  await page.locator('#save-state').click();
  await page.waitForFunction(() => document.querySelector('#case-line')?.textContent?.includes('Rappel planifié'));
  await page.locator('#show-closed').click();
  await page.locator('#nav-settings').click();
  await page.locator('#display-note').fill('Rappels le matin');
  await page.locator('#save-settings').click();
  await page.waitForFunction(() => document.querySelector('#dashboard-result')?.textContent?.includes('paramètres'));
  check(posts.every((pathName) => pathName.startsWith('/relay/v1/handoff/')), 'dashboard posts stay on the handoff routes');
  check(posts.some((pathName) => pathName === '/relay/v1/pharmacy-phone/match') === false, 'phone match is not used');
  const other = await browser.newContext();
  const rival = await other.newPage({ viewport: { width: 390, height: 844 } });
  await rival.goto(`${origin}/tableau.html`);
  await rival.waitForSelector('#dashboard-app:not([hidden])');
  await rival.locator('#staff-id').fill('fx-staff-sud');
  await rival.locator('#staff-continue').click();
  await rival.waitForSelector('#dashboard-work:not([hidden])');
  check((await rival.locator('#case-list').innerText()) === '', 'another pharmacy does not see the consultation');
  await rival.locator('#nav-add').click();
  await rival.locator('#claim-ref').fill(replaced.ref);
  await rival.locator('#accept-terms').click();
  await rival.locator('#attach-request').click();
  await rival.waitForFunction(() => document.querySelector('#dashboard-result')?.textContent?.includes('déjà liée'));
  const member = await browser.newContext();
  const staff = await member.newPage({ viewport: { width: 390, height: 844 } });
  await staff.goto(`${origin}/tableau.html`);
  await staff.waitForSelector('#dashboard-app:not([hidden])');
  await staff.locator('#staff-id').fill('fx-staff-nord-membre');
  await staff.locator('#staff-continue').click();
  await staff.waitForSelector('#dashboard-work:not([hidden])');
  await staff.locator('#nav-settings').click();
  check(await staff.locator('#save-settings').isHidden(), 'a member does not get the settings control');
  await page.close();
  await rival.close();
  await staff.close();
} finally {
  await browser.close();
  await new Promise((resolve) => { stop(); server.close(() => { store.close(); resolve(); }); });
  fs.rmSync(root, { recursive: true, force: true });
}
if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
console.log('pharmacy dashboard passed');
