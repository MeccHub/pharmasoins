// Test the private dashboard through its real patient and staff entry pages.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { startFounderDashboard } from '../scripts/founder-dashboard.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const passphrase = randomBytes(24).toString('base64url');
const port = 27978;
const origin = `http://127.0.0.1:${port}`;
const relay = await startFounderDashboard({ passphrase, port });
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || chromium.executablePath() });
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    httpCredentials: { username: 'founder', password: passphrase, origin },
  });
  await page.goto(`${origin}/preparation.html`);
  await page.locator('#name').fill('Personne Fictive');
  await page.locator('#reason').selectOption('symptoms');
  await page.locator('input[value="phone"]').check();
  await page.locator('#phone').fill('5145550101');
  await page.locator('#consent').check();
  await page.locator('#create').click();
  await page.locator('#qr').waitFor();
  const handoffUrl = await page.locator('#code-link').getAttribute('href');
  const ref = new URL(handoffUrl, origin).searchParams.get('r');
  assert.match(ref, /^[A-Za-z0-9_-]+$/);

  await page.goto(`${origin}/tableau.html`);
  const phone = page.getByLabel('Numéro de téléphone de la pharmacie');
  await phone.fill('514-111-1111');
  await phone.press('Enter');
  await page.locator('#dashboard-work').waitFor();
  await page.locator('#nav-add').click();
  await page.locator('#claim-ref').fill(ref);
  await page.locator('#accept-terms').click();
  await page.waitForFunction(() => document.getElementById('dashboard-result').textContent.includes('conditions'));
  await page.locator('#attach-request').click();
  await page.getByRole('button', { name: 'Ouvrir', exact: true }).click();
  await page.locator('#case-detail').waitFor();
  assert.match(await page.locator('#case-reason').innerText(), /Symptômes/);
  await page.locator('#case-state').selectOption('callback');
  await page.locator('#save-state').click();
  await page.waitForFunction(() => document.getElementById('case-line').textContent.includes('Rappel planifié'));
  await page.goto(`${origin}/demandes.html`);
  await page.getByText(/Rappel planifié/).waitFor();
  console.log('Private founder dashboard passed');
} finally {
  await browser?.close();
  await relay.close();
}
