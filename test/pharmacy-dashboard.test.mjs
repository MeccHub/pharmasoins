import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHandoffService } from '../relay/patient-handoff.mjs';
import { validateRelayConfig } from '../relay/config.mjs';
import { createRelayApp } from '../relay/server.mjs';
import { RelayStore } from '../relay/store.mjs';
import { termsVersion } from '../cloudflare/worker/terms.mjs';

const NAME = 'Personne Fictive';

function clock() {
  const state = { t: Date.parse('2026-11-28T15:00:00Z') };
  return { state, now: () => state.t };
}

function form() {
  return { name: NAME, reason: 'symptoms', contact: 'phone', phone: '5145550101', consent: true };
}

function sign(service, staffId) {
  const session = service.staffFixture(staffId);
  const version = termsVersion();
  service.acceptTerms(session.token, version, version);
  return session;
}

test('a staff fixture attaches one fictional request and another pharmacy cannot open it', () => {
  const time = clock();
  const service = createHandoffService({ now: time.now });
  const created = service.create(form());
  const owner = sign(service, 'fx-staff-nord');
  const member = sign(service, 'fx-staff-nord-membre');
  const other = sign(service, 'fx-staff-sud');
  const closed = service.staffFixture('fx-staff-ferme');
  const version = termsVersion();
  assert.equal(closed.body.code, 'unverified');
  assert.equal(service.dashboardList(closed.token).body.code, 'unverified');
  assert.equal(service.dashboardList(closed.token).body.form, null);
  assert.equal(service.staffFixture('5141111111').body.code, 'staff-unknown');
  const directory = service.syntheticSession({
    pharmacyId: 'pharmacie-a',
    pharmacy: { id: 'pharmacie-a', name: 'Pharmacie A', active: true, verifiedAt: '2026-11-01' },
  });
  assert.equal(service.dashboardList(directory.token).body.code, 'fixture-required');
  const preview = service.preview(owner.token, created.body.ref);
  assert.equal(preview.body.confirmLabel, 'Ajouter à ma pharmacie');
  assert.equal(preview.body.form, null);
  const attached = service.attach(owner.token, created.body.ref, {
    confirm: true, termsVersion: version, currentVersion: version,
  });
  assert.equal(attached.body.code, 'attached');
  assert.equal(attached.body.form, null);
  const again = service.attach(other.token, created.body.ref, {
    confirm: true, termsVersion: version, currentVersion: version,
  });
  assert.equal(again.body.code, 'already-attached');
  const mine = service.dashboardList(owner.token);
  assert.equal(mine.body.cases.length, 1);
  assert.equal(mine.body.cases[0].name, NAME);
  assert.equal(mine.body.cases[0].state, 'received');
  assert.equal(mine.body.cases[0].updatedAt, time.state.t);
  assert.equal(mine.body.cases[0].group, 'open');
  assert.equal(mine.body.cases[0].next, 'Ouvrir le formulaire');
  assert.equal(JSON.stringify(mine.body).includes('5145550101'), false);
  assert.equal(service.dashboardList(other.token).body.cases.length, 0);
  assert.equal(service.dashboardOpen(other.token, created.body.ref).body.code, 'not-your-request');
  assert.equal(service.dashboardOpen(other.token, created.body.ref).body.form, null);
  const opened = service.dashboardOpen(member.token, created.body.ref);
  assert.equal(opened.body.form.name, NAME);
  time.state.t += 60_000;
  const saved = service.dashboardState(member.token, created.body.ref, 'callback');
  assert.equal(saved.body.state, 'callback');
  assert.equal(saved.body.updatedAt, time.state.t);
  const patient = service.patient(created.body.ref, created.body.patientProof);
  assert.equal(patient.body.status.state, 'callback');
  assert.equal(patient.body.status.updatedAt, time.state.t);
  assert.notEqual(patient.body.status.updatedAt, created.body.status.updatedAt);
  assert.equal(service.dashboardState(owner.token, created.body.ref, 'en-cours').body.code, 'state-invalid');
  const closedList = service.dashboardList(owner.token);
  assert.equal(closedList.body.cases[0].group, 'open');
  service.dashboardState(owner.token, created.body.ref, 'done');
  assert.equal(service.dashboardList(owner.token).body.cases[0].group, 'closed');
});

test('a replaced code stays openable from the list and the form keeps reason and phone', () => {
  const service = createHandoffService();
  const created = service.create(form());
  const replaced = service.replace(created.body.ref, created.body.patientProof);
  const owner = sign(service, 'fx-staff-nord');
  const version = termsVersion();
  assert.equal(service.attach(owner.token, replaced.body.ref, {
    confirm: true, termsVersion: version, currentVersion: version,
  }).body.code, 'attached');
  const listed = service.dashboardList(owner.token);
  assert.equal(listed.body.cases.length, 1);
  assert.equal(listed.body.cases[0].ref, replaced.body.ref);
  const opened = service.dashboardOpen(owner.token, listed.body.cases[0].ref);
  assert.equal(opened.status, 200);
  assert.equal(opened.body.form.reason, 'symptoms');
  assert.equal(opened.body.form.phone, '5145550101');
  assert.equal(opened.body.form.name, NAME);
  const page = fs.readFileSync(new URL('../site/tableau.js', import.meta.url), 'utf8');
  assert.match(page, /case-reason/);
  assert.match(page, /case-phone/);
  assert.match(page, /textContent/);
});

test('a member cannot change pharmacy settings or attach after the owner withdraws that access', () => {
  const service = createHandoffService();
  const owner = sign(service, 'fx-staff-nord');
  const member = sign(service, 'fx-staff-nord-membre');
  const version = termsVersion();
  assert.equal(service.dashboardSettings(member.token, {
    save: true, displayNote: 'note membre', memberCanAttach: false,
  }).body.code, 'owner-required');
  const saved = service.dashboardSettings(owner.token, {
    save: true, displayNote: 'Rappels le matin', memberCanAttach: false, patientName: NAME,
  });
  assert.equal(saved.body.settings.displayNote, 'Rappels le matin');
  assert.equal(saved.body.settings.memberCanAttach, false);
  assert.equal(JSON.stringify(saved.body).includes(NAME), false);
  assert.equal(service.dashboardSettings(member.token, {}).body.settings.displayNote, 'Rappels le matin');
  const created = service.create(form());
  const blocked = service.attach(member.token, created.body.ref, {
    confirm: true, termsVersion: version, currentVersion: version,
  });
  assert.equal(blocked.body.code, 'role-required');
  assert.equal(blocked.body.form, null);
  assert.equal(service.attach(owner.token, created.body.ref, {
    confirm: true, termsVersion: version, currentVersion: version,
  }).body.code, 'attached');
});

test('the dashboard stays off outside loopback and the hosted worker does not advertise it', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-'));
  assert.throws(() => validateRelayConfig({
    stateDir: root, publicOrigin: 'https://relay.example', allowPharmacyDashboard: true,
  }), /pharmacy-dashboard-requires-loopback/);
  const closed = validateRelayConfig({
    stateDir: root, publicOrigin: 'http://127.0.0.1:27136',
  }, { allowLocalOrigin: true });
  assert.equal(closed.allowPharmacyDashboard, false);
  const worker = fs.readFileSync(new URL('../cloudflare/worker/index.mjs', import.meta.url), 'utf8');
  assert.equal(worker.includes('pharmacyDashboard'), false);
  const page = fs.readFileSync(new URL('../site/tableau.js', import.meta.url), 'utf8');
  assert.equal(page.includes('5141111111'), false);
  assert.equal(page.includes('pharmacy-phone'), false);
  fs.rmSync(root, { recursive: true, force: true });
});

test('a loopback dashboard serves the closed page until both flags are on', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-http-'));
  const config = validateRelayConfig({
    stateDir: root, publicOrigin: 'http://127.0.0.1:27136', host: '127.0.0.1',
    allowPatientHandoff: true, allowPharmacyDashboard: true,
  }, { allowLocalOrigin: true });
  const store = new RelayStore(config.databaseFile);
  const { app, stop } = createRelayApp({ config, store });
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  try {
    const origin = `http://127.0.0.1:${server.address().port}`;
    const client = await (await fetch(`${origin}/relay/v1/client-config`)).json();
    assert.equal(client.pharmacyDashboard, true);
    assert.equal(client.patientHandoff, true);
    const page = await (await fetch(`${origin}/tableau.html`)).text();
    assert.match(page, /Le tableau de la pharmacie n’est pas encore disponible/);
    assert.match(page, /Consultations/);
    assert.match(page, /Ajouter une demande/);
    assert.match(page, /Paramètres/);
    assert.equal(/<form\b/.test(page), false);
    const offRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-off-'));
    const offConfig = validateRelayConfig({
      stateDir: offRoot, publicOrigin: 'http://127.0.0.1:27136', host: '127.0.0.1', allowPatientHandoff: true,
    }, { allowLocalOrigin: true });
    const offStore = new RelayStore(offConfig.databaseFile);
    const offApp = createRelayApp({ config: offConfig, store: offStore });
    const offServer = await new Promise((resolve) => {
      const instance = offApp.app.listen(0, '127.0.0.1', () => resolve(instance));
    });
    try {
      const offOrigin = `http://127.0.0.1:${offServer.address().port}`;
      const denied = await fetch(`${offOrigin}/relay/v1/handoff/staff-fixture`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ staffId: 'fx-staff-nord' }),
      });
      assert.equal(denied.status, 404);
      assert.equal((await denied.json()).code, 'dashboard-disabled');
    } finally {
      await new Promise((resolve) => { offApp.stop(); offServer.close(() => { offStore.close(); resolve(); }); });
      fs.rmSync(offRoot, { recursive: true, force: true });
    }
  } finally {
    await new Promise((resolve) => { stop(); server.close(() => { store.close(); resolve(); }); });
    fs.rmSync(root, { recursive: true, force: true });
  }
});
