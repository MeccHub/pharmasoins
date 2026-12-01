import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { randomBytes, randomUUID, scryptSync } from 'node:crypto';
import express from 'express';
import { ConsultationStore, verifyClinicalAuditRows } from '../clinical/consultation/store.mjs';
import { createConsultationService } from '../clinical/consultation/service.mjs';
import { createConsultationApp } from '../clinical/consultation/http.mjs';
import { STAFF_FILE_FORMAT, STAFF_FILE_VERSION, loadStaffAccounts } from '../clinical/consultation/staff-accounts.mjs';
import { createStaffAuth } from '../clinical/consultation/staff-auth.mjs';
import { VACCINATION_BACKUP_FORMAT } from '../clinical/vaccination/backup.mjs';

const PASSWORD = 'synthetic-vacc-http-pass';
const ALPHA = 'pharmacie-vacc-http';
const PARAMS = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function account(username, pharmacyId, role = null) {
  const salt = randomBytes(16);
  const hash = scryptSync(PASSWORD, salt, 32, PARAMS);
  return {
    username,
    pharmacyId,
    pharmacyName: pharmacyId,
    salt: salt.toString('hex'),
    hash: hash.toString('hex'),
    ...(role ? { role } : {}),
  };
}

async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipharm-vacc-http-'));
  const staffFile = path.join(dir, 'staff.json');
  const backupDir = path.join(dir, 'backups');
  const dbPath = path.join(dir, 'db.sqlite');
  fs.writeFileSync(staffFile, JSON.stringify({
    format: STAFF_FILE_FORMAT,
    version: STAFF_FILE_VERSION,
    accounts: [
      account('pharmacist-a', ALPHA, 'pharmacist'),
      account('tech-a', ALPHA),
    ],
  }), { mode: 0o600 });

  const loaded = loadStaffAccounts(staffFile);
  const dbEncryptionKey = randomBytes(32);
  const backupKey = randomBytes(32);
  const store = new ConsultationStore(dbPath, { dbEncryptionKey });
  store.ensurePharmacy(ALPHA, 'Pharmacie Vaccin HTTP');
  const staffAuth = createStaffAuth({ store, accounts: loaded.accounts, verifyMiss: loaded.verifyMiss });
  const service = createConsultationService({ store, backupKey, backupDir });

  const probe = net.createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  const app = express();
  app.use('/consultation', createConsultationApp({
    store,
    service,
    staffAccounts: loaded.accounts,
    staffVerifyMiss: loaded.verifyMiss,
    staffAuth,
    sessionKey: randomBytes(32),
    origin: base,
    secureCookies: false,
    backupKey,
    backupDir,
  }));
  const server = app.listen(port, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { base, store };
}

async function login(base, username) {
  const response = await fetch(`${base}/consultation/api/staff/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base },
    body: JSON.stringify({ username, password: PASSWORD }),
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  const cookie = response.headers.get('set-cookie').split(';')[0];
  return { cookie, csrf: body.csrf, role: body.role };
}

test('vaccination HTTP routes enforce auth, CSRF, origin, method guards, and role gates', async (t) => {
  const { base, store } = await setup(t);

  assert.equal((await fetch(`${base}/consultation/api/staff/vaccination/bootstrap`)).status, 401);
  assert.equal((await fetch(`${base}/consultation/api/staff/vaccination/backup/export`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base },
    body: '{}',
  })).status, 401);

  const tech = await login(base, 'tech-a');
  const pharm = await login(base, 'pharmacist-a');

  // Missing CSRF & foreign origin refused
  assert.equal((await fetch(`${base}/consultation/api/staff/vaccination/settings`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base, cookie: pharm.cookie },
    body: JSON.stringify({ settings: { pharmacistName: 'X', licenseNumber: '1' }, baseUpdatedAt: '' }),
  })).status, 403);
  assert.equal((await fetch(`${base}/consultation/api/staff/vaccination/settings`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://evil.example', cookie: pharm.cookie, 'x-consultation-csrf': pharm.csrf },
    body: '{}',
  })).status, 403);

  // Non-GET/POST refused with 405
  assert.equal((await fetch(`${base}/consultation/api/staff/vaccination/bootstrap`, {
    method: 'DELETE',
    headers: { cookie: pharm.cookie },
  })).status, 405);

  // Literal % in :id never causes 500
  const percentRes = await fetch(`${base}/consultation/api/staff/vaccination/appointments/%25bad/delete`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base, cookie: pharm.cookie, 'x-consultation-csrf': pharm.csrf },
    body: JSON.stringify({ baseRevision: 0 }),
  });
  assert.notEqual(percentRes.status, 500);

  // Technician allowed clinical scheduling, refused pharmacist-only bulk-review and encrypted backups
  const apptId = randomUUID();
  const saveRes = await fetch(`${base}/consultation/api/staff/vaccination/appointments/${apptId}/save`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base, cookie: tech.cookie, 'x-consultation-csrf': tech.csrf },
    body: JSON.stringify({
      baseRevision: 0,
      appointment: {
        id: apptId,
        date: '2026-12-07',
        time: '09:00',
        name: 'Lucie Gagnon',
        phone: '514-555-0188',
        ramq: 'GAGL75530303',
        birthDate: '1975-03-03',
        vaccines: { zona: true },
        vaccineDetails: { shingrixDose: '1' },
        status: 'planifie',
      },
    }),
  });
  assert.equal(saveRes.status, 200);

  const shingrixRes = await fetch(`${base}/consultation/api/staff/vaccination/appointments/${apptId}/shingrix-second-dose`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base, cookie: tech.cookie, 'x-consultation-csrf': tech.csrf },
    body: JSON.stringify({ baseRevision: 1 }),
  });
  assert.equal(shingrixRes.status, 200);

  for (const [endpoint, body] of [
    ['/api/staff/vaccination/pre-immunization/bulk-review', { pharmacistName: 'T', licenseNumber: '1' }],
    ['/api/staff/vaccination/backup/export', {}],
    ['/api/staff/vaccination/backup/restore', { envelope: {}, preview: true }],
  ]) {
    const denied = await fetch(`${base}/consultation${endpoint}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base, cookie: tech.cookie, 'x-consultation-csrf': tech.csrf },
      body: JSON.stringify(body),
    });
    assert.equal(denied.status, 403);
    assert.equal((await denied.json()).code, 'role-unverified');
  }

  // Pharmacist export -> preview -> unconfirmed 409 -> confirmed restore
  const expRes = await fetch(`${base}/consultation/api/staff/vaccination/backup/export`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base, cookie: pharm.cookie, 'x-consultation-csrf': pharm.csrf },
    body: '{}',
  });
  assert.equal(expRes.status, 200);
  const exported = await expRes.json();
  assert.equal(exported.envelope.format, VACCINATION_BACKUP_FORMAT);
  assert.equal(JSON.stringify(exported.envelope).includes('Gagnon'), false);

  const previewRes = await fetch(`${base}/consultation/api/staff/vaccination/backup/restore`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base, cookie: pharm.cookie, 'x-consultation-csrf': pharm.csrf },
    body: JSON.stringify({ envelope: exported.envelope, preview: true, replace: true }),
  });
  assert.equal(previewRes.status, 200);
  assert.equal((await previewRes.json()).appointments, 2);

  const unconfirmedRes = await fetch(`${base}/consultation/api/staff/vaccination/backup/restore`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base, cookie: pharm.cookie, 'x-consultation-csrf': pharm.csrf },
    body: JSON.stringify({ envelope: exported.envelope, replace: true }),
  });
  assert.equal(unconfirmedRes.status, 409);

  const confirmRes = await fetch(`${base}/consultation/api/staff/vaccination/backup/restore`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base, cookie: pharm.cookie, 'x-consultation-csrf': pharm.csrf },
    body: JSON.stringify({ envelope: exported.envelope, confirm: true, replace: true }),
  });
  assert.equal(confirmRes.status, 200);

  // Verify audit chain intact & vaccination objectType recorded
  const auditRows = store.db.prepare('SELECT * FROM clinical_access_audit WHERE pharmacy_id = ? ORDER BY seq ASC').all(ALPHA);
  assert.equal(verifyClinicalAuditRows(auditRows).ok, true);
  assert.ok(auditRows.some((row) => row.object_type === 'vaccination' && row.action === 'vaccination-backup-export'));
});

test('staff tools routes require auth, enforce strict CSP, block .html in assets, and stay self-contained', async (t) => {
  const { base } = await setup(t);

  const unauth = await fetch(`${base}/consultation/tools/calculateur`, { redirect: 'manual' });
  assert.equal(unauth.status, 303);
  assert.equal(unauth.headers.get('location'), '/consultation/staff');

  const pharm = await login(base, 'pharmacist-a');
  for (const slug of ['calculateur', 'transfert', 'dispill', 'horaire-labo', 'horaire-plancher']) {
    const res = await fetch(`${base}/consultation/tools/${slug}`, { headers: { cookie: pharm.cookie } });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.match(res.headers.get('content-security-policy'), /script-src 'self'/);
    const html = await res.text();
    assert.doesNotMatch(html, /cdn\.jsdelivr|cdnjs\.cloudflare|fonts\.googleapis/i);
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i);
    assert.doesNotMatch(html, /<style\b/i);
    assert.doesNotMatch(html, /\sstyle\s*=/i);
    assert.doesNotMatch(html, /\son[a-z]+\s*=/i);
  }

  assert.equal((await fetch(`${base}/consultation/tools/unknown`, { headers: { cookie: pharm.cookie } })).status, 404);
  assert.equal((await fetch(`${base}/consultation/tools/assets/calculateur.html`, { headers: { cookie: pharm.cookie } })).status, 404);

  const toolsDir = path.resolve(import.meta.dirname, '..', 'clinical', 'public', 'tools');
  for (const name of fs.readdirSync(toolsDir)) {
    const body = fs.readFileSync(path.join(toolsDir, name), 'utf8');
    assert.doesNotMatch(body, /document\.cookie/i, `Cookie storage forbidden in ${name}`);
    for (const realName of ['Alain', 'David', 'Suzanne', 'Simon', 'Thomas', 'Martin', 'Cecile', 'Monique', 'Nancy']) {
      assert.equal(body.includes(realName), false, `Real staff name ${realName} found in ${name}`);
    }
  }
});
