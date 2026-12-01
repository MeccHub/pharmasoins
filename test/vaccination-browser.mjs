// End-to-end Chromium verification for Vaccination & Outils tabs, encrypted backup export/restore,
// WCAG light/dark theme contrast, and the 5 self-hosted CSP-strict staff tools.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { randomBytes, scryptSync } from 'node:crypto';
import express from 'express';
import { ConsultationStore } from '../clinical/consultation/store.mjs';
import { createConsultationService } from '../clinical/consultation/service.mjs';
import { createConsultationApp } from '../clinical/consultation/http.mjs';
import { STAFF_FILE_FORMAT, STAFF_FILE_VERSION, loadStaffAccounts } from '../clinical/consultation/staff-accounts.mjs';
import { createStaffAuth } from '../clinical/consultation/staff-auth.mjs';
import { VACCINATION_BACKUP_FORMAT } from '../clinical/vaccination/backup.mjs';
import { auditDisabledStates, auditRenderedContrast } from './theme-contrast.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core');

const PASSWORD = 'synthetic-browser-pass-1';
const PHARMACY = 'pharmacie-vacc-browser';
const PARAMS = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vacc-browser-'));
const staffFile = path.join(dir, 'staff.json');
const backupDir = path.join(dir, 'backups');
const dbFile = path.join(dir, 'db.sqlite');
const salt = randomBytes(16);
fs.writeFileSync(staffFile, JSON.stringify({
  format: STAFF_FILE_FORMAT,
  version: STAFF_FILE_VERSION,
  accounts: [{
    username: 'pharmacist-ui',
    pharmacyId: PHARMACY,
    pharmacyName: 'Pharmacie Vaccin Browser',
    salt: salt.toString('hex'),
    hash: scryptSync(PASSWORD, salt, 32, PARAMS).toString('hex'),
    role: 'pharmacist',
  }],
}), { mode: 0o600 });

const loaded = loadStaffAccounts(staffFile);
const dbEncryptionKey = randomBytes(32);
const backupKey = randomBytes(32);
const store = new ConsultationStore(dbFile, { dbEncryptionKey });
store.ensurePharmacy(PHARMACY, 'Pharmacie Vaccin Browser');
const staffAuth = createStaffAuth({ store, accounts: loaded.accounts, verifyMiss: loaded.verifyMiss });
const service = createConsultationService({ store, backupKey, backupDir });

const probe = net.createServer();
await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
const port = probe.address().port;
await new Promise((resolve) => probe.close(resolve));
const origin = `http://127.0.0.1:${port}`;
const app = express();
app.use('/consultation', createConsultationApp({
  store,
  service,
  staffAccounts: loaded.accounts,
  staffVerifyMiss: loaded.verifyMiss,
  staffAuth,
  sessionKey: randomBytes(32),
  origin,
  secureCookies: false,
  backupKey,
  backupDir,
  patientLimit: 2000,
  staffLimit: 2000,
  loginLimit: 500,
}));
const server = app.listen(port, '127.0.0.1');
await once(server, 'listening');

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || chromium.executablePath(),
  args: ['--no-sandbox'],
});

let checks = 0;
let failed = 0;
const ok = (condition, label) => {
  checks += 1;
  if (!condition) {
    failed += 1;
    console.log(`FAIL ${label}`);
  }
};

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'fr-CA', reducedMotion: 'reduce', acceptDownloads: true });
  const page = await context.newPage();
  const pageErrors = [];
  const cspViolations = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const url = msg.location().url;
    // The initial session probe precedes login. This standalone fixture omits the
    // connector's optional intake, profile and reporting modules.
    if (url === origin + '/consultation/api/staff/session' && msg.text().includes('401')) return;
    const optionalPaths = ['/consultation/api/staff/intake/cases', '/consultation/api/staff/profile', '/consultation/api/staff/analytics', '/favicon.ico'];
    if (url.startsWith(origin + '/') && optionalPaths.includes(new URL(url).pathname) && msg.text().includes('404')) return;
    pageErrors.push(url + ' ' + msg.text());
  });
  await page.addInitScript(() => {
    window.addEventListener('securitypolicyviolation', (ev) => {
      window.__cspViolations = window.__cspViolations || [];
      window.__cspViolations.push(`${ev.violatedDirective}:${ev.blockedURI || ev.sample || ''}`);
    });
  });

  await page.goto(`${origin}/consultation/staff`, { waitUntil: 'domcontentloaded' });
  await page.fill('#username', 'pharmacist-ui');
  await page.fill('#password', PASSWORD);
  await page.click('#login-submit');
  await page.waitForSelector('#workspace:not(.hidden)', { timeout: 15000 });

  await page.click('#nav-vaccination');
  await page.waitForSelector('#vaccination-view:not(.hidden)');
  await page.waitForSelector('#vacc-syncStatus.online', { timeout: 10000 });

  // Create Claire Pelletier appointment on Monday 2026-12-07
  await page.fill('#vacc-appointmentDate', '2026-12-07');
  await page.waitForSelector('#vacc-appointmentTime option[value="09:00"]', { state: 'attached' });
  await page.selectOption('#vacc-appointmentTime', '09:00');
  await page.fill('#vacc-patientName', 'Claire Pelletier');
  await page.fill('#vacc-phone', '5145550142');
  await page.fill('#vacc-ramq', 'PELL80510101');
  await page.check('#vacc-vaccineGrippe');
  await page.selectOption('#vacc-grippeProduct', 'fluad');
  await page.check('#vacc-vaccineZona');
  await page.selectOption('#vacc-shingrixDose', '1');
  await page.click('#vacc-btnSave');
  await page.waitForSelector('.vacc-appointment-card', { timeout: 10000 });

  const cardText = await page.textContent('#vacc-schedule');
  ok(cardText.includes('Claire Pelletier'), 'appointment persisted in schedule');

  // Reload and verify encrypted DB persistence
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#workspace:not(.hidden)', { timeout: 15000 });
  await page.click('#nav-vaccination');
  await page.waitForSelector('.vacc-appointment-card', { timeout: 10000 });
  ok((await page.textContent('#vacc-schedule')).includes('Claire Pelletier'), 'appointment survives reload');

  // Schedule Shingrix 2nd dose
  await page.click('.vacc-shingrix-second-dose');
  await page.waitForFunction(() => document.querySelector('#vacc-toast')?.textContent.includes('2e dose cédulée'));

  // Add interest entry and schedule it
  await page.click('#vacc-btnOpenInterests');
  await page.waitForSelector('#vacc-interestListDialog[open]');
  await page.click('#vacc-btnNewInterest');
  await page.fill('#vacc-interestName', 'Marc Bouchard');
  await page.fill('#vacc-interestPhone', '5145550177');
  await page.fill('#vacc-interestRamq', 'BOUM70020202');
  await page.check('#vacc-interestVaccineCovid');
  await page.click('#vacc-btnSaveInterest');
  await page.waitForFunction(() => document.querySelector('#vacc-interestList')?.textContent.includes('Marc Bouchard'));
  await page.click('#vacc-btnCloseInterestList');

  // Open Settings, export encrypted backup, preview and confirm restore
  await page.click('#vacc-btnSettings');
  await page.waitForSelector('#vacc-settingsDialog[open]');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.click('#vacc-btnExportBackup'),
  ]);
  const downloadedPath = await download.path();
  const downloadedRaw = fs.readFileSync(downloadedPath, 'utf8');
  const downloadedJson = JSON.parse(downloadedRaw);
  ok(downloadedJson.format === VACCINATION_BACKUP_FORMAT, 'backup envelope format');
  ok(!downloadedRaw.includes('Pelletier') && !downloadedRaw.includes('PELL80510101'), 'downloaded backup contains zero plaintext PHI');

  await page.selectOption('#vacc-restoreMode', 'replace');
  await page.setInputFiles('#vacc-restoreFile', downloadedPath);
  await page.waitForSelector('#vacc-restorePreview:not(.hidden)', { timeout: 10000 });
  ok((await page.textContent('#vacc-restorePreviewText')).includes('2 rendez-vous'), 'restore preview counts appointments');
  await page.click('#vacc-btnConfirmRestore');
  await page.waitForFunction(() => !document.querySelector('#vacc-settingsDialog')?.open, null, { timeout: 10000 });

  const setStaffTheme = async (theme) => {
    await page.click('#settings-open');
    await page.waitForSelector('#settings-dialog[open]');
    await page.selectOption('#theme-select', theme);
    await page.click('#settings-close');
    await page.waitForFunction(() => !document.querySelector('#settings-dialog')?.open);
  };

  // Audit contrast on Vaccination view in light and dark themes
  for (const theme of ['light', 'dark']) {
    await setStaffTheme(theme);
    const contrast = await auditRenderedContrast(page);
    ok(contrast.failures.length === 0, `vaccination contrast (${theme}): ${JSON.stringify(contrast.failures.slice(0, 3))}`);
    const disabled = await auditDisabledStates(page);
    ok(disabled.failures.length === 0, `vaccination disabled (${theme}): ${JSON.stringify(disabled.failures)}`);
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#vacc-btnSettings').focus();
  await page.keyboard.press('Enter');
  await page.waitForSelector('#vacc-settingsDialog[open]');
  await page.keyboard.press('Escape');
  ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'mobile vaccination fits viewport');
  await page.setViewportSize({ width: 1440, height: 900 });

  // Outils view contrast in light & dark modes
  await page.click('#nav-outils');
  await page.waitForSelector('#tools-view:not(.hidden)');
  for (const theme of ['light', 'dark']) {
    await setStaffTheme(theme);
    const contrast = await auditRenderedContrast(page);
    ok(contrast.failures.length === 0, `tools contrast (${theme}): ${JSON.stringify(contrast.failures.slice(0, 3))}`);
  }
  await setStaffTheme('system');

  // Verify all 5 self-hosted tools load with 0 CSP violations and 0 console/page errors
  for (const slug of ['calculateur', 'transfert', 'dispill', 'horaire-labo', 'horaire-plancher']) {
    await page.goto(`${origin}/consultation/tools/${slug}`, { waitUntil: 'domcontentloaded' });
    const title = await page.title();
    ok(title.length > 0, `tool loaded: ${slug}`);
    if (slug === 'calculateur') {
      await page.fill('#poidsKg', '20');
      await page.fill('#dose', '15');
      await page.fill('#conc', '160');
      await page.click('#btnCalc');
      const resText = await page.textContent('#result');
      ok(resText.includes('300 mg') && resText.includes('9.4 mL'), `calculateur output: ${resText}`);
    }
    const pageCsp = await page.evaluate(() => window.__cspViolations || []);
    cspViolations.push(...pageCsp);
  }

  ok(pageErrors.length === 0, `zero page/console errors (${pageErrors.join('; ')})`);
  ok(cspViolations.length === 0, `zero CSP violations (${cspViolations.join('; ')})`);
  console.log(`vaccination-browser: ${checks - failed}/${checks} passed`);
  if (failed > 0) process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
