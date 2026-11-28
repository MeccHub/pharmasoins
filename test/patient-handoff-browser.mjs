// Mobile scan of the patient handoff. Not part of npm test.
// Requires playwright-core, installed in the browser CI job.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateRelayConfig } from '../relay/config.mjs';
import { createRelayApp } from '../relay/server.mjs';
import { RelayStore } from '../relay/store.mjs';
import { termsVersion } from '../cloudflare/worker/terms.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const chrome = process.env.CHROME_PATH || chromium.executablePath();
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'handoff-browser-'));
const port = 27971;
const origin = `http://127.0.0.1:${port}`;
const config = validateRelayConfig({
  stateDir: root, publicOrigin: origin, host: '127.0.0.1', port, allowPatientHandoff: true,
}, { allowLocalOrigin: true });
const store = new RelayStore(config.databaseFile);
const { app, stop } = createRelayApp({ config, store });
const server = await new Promise((resolve, reject) => {
  const instance = app.listen(port, '127.0.0.1', () => resolve(instance));
  instance.on('error', reject);
});
store.upsertPharmacy({
  id: 'pharmacie-a', name: 'Pharmacie A', address: '1 rue Fictive', city: 'Montréal',
  phone: '5145550100', active: true, verifiedAt: '2026-11-01T00:00:00Z',
});
const failures = [];
const check = (ok, message) => { if (!ok) failures.push(message); };
async function tabTo(page, id) {
  await page.evaluate(() => { document.activeElement?.blur?.(); });
  for (let step = 0; step < 12; step += 1) {
    if (await page.evaluate((target) => document.activeElement?.id === target, id)) return true;
    await page.keyboard.press('Tab');
  }
  return page.evaluate((target) => document.activeElement?.id === target, id);
}
const post = (pathname, payload, cookie) => fetch(`${origin}${pathname}`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
  body: JSON.stringify(payload),
});
const browser = await chromium.launch({ executablePath: chrome, headless: true });
try {
  const created = await (await post('/relay/v1/handoff/requests', {
    name: 'Personne Fictive', reason: 'symptoms', contact: 'phone', phone: '5145550101', consent: true,
  })).json();
  const attached = await (await post('/relay/v1/handoff/requests', {
    name: 'Personne Fictive', reason: 'symptoms', contact: 'phone', phone: '5145550101', consent: true,
  })).json();
  const session = await post('/relay/v1/handoff/synthetic-session', { pharmacyId: 'pharmacie-a' });
  const cookie = session.headers.get('set-cookie').split(';')[0];
  const version = termsVersion();
  await post('/relay/v1/handoff/terms', { version }, cookie);
  const linked = await (await post('/relay/v1/handoff/attach', {
    ref: attached.ref, confirm: true, termsVersion: version,
  }, cookie)).json();
  check(linked.code === 'attached', 'fixture attached');
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto(`${origin}/remise.html?r=${created.ref}`);
  await page.waitForSelector('#patient');
  check((await page.locator('#patient').innerText()) === 'Voir ma demande', 'patient choice');
  check((await page.locator('#pharmacy').innerText()) === 'Accès pharmacie', 'pharmacy choice');
  check((await page.locator('#summary').innerText()) === '', 'scan shows no form');
  check(!(await page.content()).includes('Personne Fictive'), 'scan hides the name');
  check(!(await page.content()).includes('5145550101'), 'scan hides the phone');
  await page.locator('#pharmacy').click();
  await page.waitForSelector('#pharmacy-note');
  const note = await page.locator('#pharmacy-note').innerText();
  check(note.includes('La connexion par téléphone n’est pas encore disponible.'), 'sign-in stays closed');
  check(!(await page.locator('#summary').innerText()).includes('Personne Fictive'), 'pharmacy gate hides the form');
  await page.locator('#patient').click();
  await page.waitForFunction(() => document.querySelector('#message').textContent.includes('pas accessible'));
  check(!(await page.content()).includes('5145550101'), 'missing proof hides the phone');

  await page.goto(`${origin}/preparation.html`);
  await page.waitForSelector('#prep-title');
  check((await page.locator('#prep-title').innerText()) === 'Formulaire de consultation', 'entry title');
  await page.fill('#name', 'Personne Fictive');
  await page.locator('input[name="contact"][value="phone"]').check();
  await page.fill('#phone', '5145550101');
  await page.locator('#consent').check();
  await page.locator('#create').click();
  await page.waitForSelector('#code-link');
  const link = await page.locator('#code-link').innerText();
  check(link.includes('/remise.html?r='), 'accessible link');
  check(!link.includes('Personne'), 'link has no name');
  check(!link.includes('5145550101'), 'link has no phone');
  check((await page.locator('#show-title').innerText()) === 'Montrez ce code à votre pharmacie.', 'show instruction');
  await page.setViewportSize({ width: 390, height: 844 });
  const box = await page.locator('#code-link').boundingBox();
  check(box && box.width > 40, 'link is visible on a phone width');

  await page.goto(link);
  await page.locator('#patient').click();
  await page.waitForSelector('#revoke');
  check((await page.locator('#revoke').innerText()) === 'Annuler ce code', 'revoke label');
  check((await page.locator('#replace').innerText()) === 'Obtenir un nouveau code', 'replace label');
  const revokeBox = await page.locator('#revoke').boundingBox();
  const replaceBox = await page.locator('#replace').boundingBox();
  check(revokeBox && revokeBox.height >= 44 && revokeBox.width >= 44, 'revoke fits a phone');
  check(replaceBox && replaceBox.height >= 44 && replaceBox.width >= 44, 'replace fits a phone');
  check(await tabTo(page, 'replace'), 'tab reaches replace');
  check((await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle)) !== 'none', 'replace shows a keyboard focus ring');
  await page.keyboard.press('Enter');
  await page.waitForFunction((previous) => {
    const shown = document.querySelector('#replacement #code-link')?.textContent || '';
    return shown.includes('/remise.html?r=') && shown !== previous;
  }, link);
  const replaced = await page.locator('#replacement #code-link').innerText();
  check(replaced.includes('/remise.html?r='), 'replacement link');
  check(replaced !== link, 'replacement is a new reference');
  check(!replaced.includes('proof'), 'replacement link has no proof');
  check(!replaced.includes('Personne'), 'replacement link has no name');
  check(!replaced.includes('5145550101'), 'replacement link has no phone');
  check(!page.url().includes('proof'), 'address has no proof');
  check((await page.locator('#show-line').innerText()) === 'Montrez ce code à votre pharmacie.', 'replacement instruction');
  const qr = await page.locator('#qr').boundingBox();
  check(qr && qr.width >= 44, 'replacement QR is visible');
  const oldRef = new URL(link).searchParams.get('r');
  const newRef = new URL(page.url()).searchParams.get('r');
  check(Boolean(oldRef && newRef && oldRef !== newRef), 'address moved to the new reference');
  const retired = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await retired.goto(link);
  await retired.waitForFunction(() => document.querySelector('#message').textContent.includes('annulé'));
  check(await retired.locator('#choices').isHidden(), 'old code has no choices');
  check((await retired.locator('#summary').innerText()) === '', 'old code shows no form');
  check(!(await retired.content()).includes('Personne Fictive'), 'old code hides the name');
  await retired.close();
  check(await tabTo(page, 'revoke'), 'tab reaches revoke on the new code');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('#message').textContent.includes('annulé'));
  check(await page.locator('#owner-actions').isHidden(), 'revoked code hides the actions');

  const signedOut = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await signedOut.goto(`${origin}/remise.html?r=${attached.ref}`);
  await signedOut.waitForSelector('#patient');
  check((await signedOut.locator('#message').innerText()) === 'Cette demande est déjà liée à une pharmacie.', 'attached sentence');
  check(await signedOut.locator('#pharmacy').isVisible(), 'attached scan keeps pharmacy access');
  check((await signedOut.locator('#summary').innerText()) === '', 'attached scan shows no form');
  check(!(await signedOut.content()).includes('Personne Fictive'), 'attached scan hides the name');
  check(await tabTo(signedOut, 'patient'), 'tab reaches the patient choice');
  await signedOut.keyboard.press('Enter');
  await signedOut.waitForFunction(() => document.querySelector('#message').textContent.includes('pas accessible'));
  check(!(await signedOut.content()).includes('Personne Fictive'), 'keyboard open hides the name');
  check(!(await signedOut.content()).includes('5145550101'), 'keyboard open hides the phone');
  await signedOut.close();

  const mail = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await mail.goto(`${origin}/preparation.html`);
  await mail.fill('#name', 'Personne Fictive');
  await mail.locator('input[name="contact"][value="email"]').check();
  await mail.fill('#email', 'personne.fictive@example.test');
  await mail.locator('#consent').check();
  await mail.locator('#create').click();
  await mail.waitForSelector('#code-link');
  await mail.goto(await mail.locator('#code-link').innerText());
  await mail.locator('#patient').click();
  await mail.waitForSelector('#status-line');
  const statusText = await mail.locator('#status-line').innerText();
  check(statusText.startsWith('Demande préparée — '), 'one prepared line');
  check((await mail.locator('#status-line').count()) === 1, 'refresh target is a single line');
  await mail.locator('#patient').click();
  check((await mail.locator('.status-line, #status-line').count()) === 1, 'opening again does not add a line');
  check(!(await mail.locator('#status-line').innerText()).includes('contactAttempts'), 'attempt count stays hidden');
  await mail.locator('#email-confirm').check();
  const sent = mail.waitForResponse((response) => response.url().includes('/handoff/email-link'));
  await mail.locator('#email-send').click();
  const delivery = await (await sent).json();
  check(delivery.delivery.text.includes('&e='), 'local message has the private link');
  check(!delivery.delivery.text.includes('Personne'), 'local message has no name');
  check(!delivery.delivery.text.includes('symptoms'), 'local message has no reason');
  const shownLink = await mail.locator('#email-link').innerText();
  check(shownLink === delivery.delivery.text, 'page keeps the private link');
  check(!shownLink.includes('Personne') && !shownLink.includes('symptoms'), 'shown link has no name or reason');
  check((await mail.locator('#email-result').innerText()) === 'Aucun courriel réel n’est envoyé.', 'no live email claim');
  const returned = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await returned.goto(delivery.delivery.text);
  await returned.locator('#patient').click();
  await returned.waitForFunction(() => document.querySelector('#summary').textContent.includes('Personne Fictive'));
  const isolated = await browser.newContext();
  const blocked = await isolated.newPage({ viewport: { width: 390, height: 844 } });
  await blocked.goto(delivery.delivery.text);
  await blocked.locator('#patient').click();
  await blocked.waitForFunction(() => document.querySelector('#message').textContent.includes('pas accessible'));
  check(!(await blocked.locator('#summary').innerText()).includes('Personne'), 'replayed link hides the form');
  await isolated.close();
  await mail.goto(`${origin}/demandes.html`);
  await mail.waitForSelector('.status-line');
  check((await mail.locator('.status-line').count()) === 1, 'saved request is one line');
  check((await mail.locator('canvas.handoff-qr').count()) === 1, 'saved request shows its QR');
  await mail.reload();
  check((await mail.locator('.status-line').count()) === 1, 'reload does not add a line');
  await returned.close();
  await mail.close();
} finally {
  await browser.close();
  await new Promise((resolve) => { stop(); server.close(() => { store.close(); resolve(); }); });
  fs.rmSync(root, { recursive: true, force: true });
}
if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
console.log('patient handoff mobile scan passed');
