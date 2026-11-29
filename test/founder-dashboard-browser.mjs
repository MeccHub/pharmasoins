// Test the private dashboard through its real patient and staff entry pages.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { startFounderDashboard } from '../scripts/founder-dashboard.mjs';
import { createHostedDashboard, founderDeadline } from '../scripts/founder-hosted.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const passphrase = randomBytes(24).toString('base64url');
const port = 27978;
const loopback = `http://127.0.0.1:${port}`;
const hosted = process.argv.includes('--hosted');
const origin = hosted ? 'https://founder.pharmasoins.ca' : loopback;
async function startHostedFixture() {
  const issuer = 'https://browser-test.cloudflareaccess.com';
  const audience = 'b'.repeat(64);
  const email = 'synthetic@example.invalid';
  const now = () => founderDeadline - 30_000;
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const keys = createLocalJWKSet({ keys: [{ ...await exportJWK(publicKey), kid: 'browser' }] });
  const assertion = await new SignJWT({ email, type: 'app' }).setProtectedHeader({ alg: 'RS256', kid: 'browser' })
    .setIssuer(issuer).setAudience(audience).setSubject('fictional-browser')
    .setIssuedAt(Math.floor(now() / 1000)).setExpirationTime(Math.floor(founderDeadline / 1000)).sign(privateKey);
  const app = createHostedDashboard({ enabled: '1', issuer, audience, email, passphrase, now, keys });
  const server = app.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return { assertion, close: () => new Promise((resolve) => server.close(resolve)) };
}
const relay = hosted ? await startHostedFixture() : await startFounderDashboard({ passphrase, port });
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || chromium.executablePath() });
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    ...(hosted ? {} : { httpCredentials: { username: 'founder', password: passphrase, origin } }),
  });
  if (hosted) {
    await page.route(`${origin}/**`, async (route) => {
      const url = new URL(route.request().url());
      const response = await route.fetch({
        url: `${loopback}${url.pathname}${url.search}`,
        headers: {
          ...route.request().headers(),
          host: url.host,
          'x-forwarded-proto': 'https',
          'cf-access-jwt-assertion': relay.assertion,
          authorization: `Basic ${Buffer.from(`founder:${passphrase}`).toString('base64')}`,
        },
        maxRedirects: 0,
      });
      await route.fulfill({ response });
    });
  }
  await page.goto(`${origin}/preparation.html`);
  await page.locator('#reason').selectOption('symptoms');
  if (hosted) {
    assert.equal(await page.locator('#name').inputValue(), 'Camille Exemple');
    assert.equal(await page.locator('#phone').inputValue(), '514-555-0101');
    assert.equal(await page.locator('#name').isEditable(), false);
  } else {
    await page.locator('#name').fill('Personne Fictive');
    await page.locator('input[value="phone"]').check();
    await page.locator('#phone').fill('5145550101');
  }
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
  if (hosted) assert.equal(await page.locator('#nav-settings').isVisible(), false);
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
  console.log(hosted ? 'Hosted founder browser simulation passed' : 'Private founder dashboard passed');
} finally {
  await browser?.close();
  await relay.close();
}
