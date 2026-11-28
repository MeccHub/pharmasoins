import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HANDOFF_COPY, HANDOFF_LOCALES } from '../site/handoff-copy.js';
import { createHandoffService, EMAIL_LINK_MS, HANDOFF_TTL_MS } from '../relay/patient-handoff.mjs';
import { validateRelayConfig } from '../relay/config.mjs';
import { createRelayApp } from '../relay/server.mjs';
import { RelayStore } from '../relay/store.mjs';
import { termsVersion } from '../cloudflare/worker/terms.mjs';

const NAME = 'Personne Fictive';
const PHONE = '5145550101';
const EMAIL = 'personne.fictive@example.test';

function clock() {
  const state = { t: Date.parse('2026-11-28T15:00:00Z') };
  return { state, now: () => state.t };
}

function form(extra = {}) {
  return { name: NAME, reason: 'symptoms', contact: 'phone', phone: PHONE, consent: true, ...extra };
}

function noSecrets(value) {
  const text = JSON.stringify(value);
  assert.equal(text.includes(NAME), false);
  assert.equal(text.includes(PHONE), false);
  assert.equal(text.includes(EMAIL), false);
  assert.equal(text.includes('patientProof'), false);
}

async function listen(config, store, logs) {
  const { app, stop } = createRelayApp({
    config, store, logger: (...parts) => logs.push(parts),
  });
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    stop: () => new Promise((resolve) => { stop(); server.close(() => { store.close(); resolve(); }); }),
  };
}

function localConfig(flag) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'handoff-'));
  const config = validateRelayConfig({
    stateDir: root, publicOrigin: 'http://127.0.0.1:27136', host: '127.0.0.1',
    allowPatientHandoff: flag,
  }, { allowLocalOrigin: true });
  return { root, config, store: new RelayStore(config.databaseFile) };
}

test('eight locales share the handoff labels and keep secrets out of the copy', () => {
  assert.deepEqual(Object.keys(HANDOFF_COPY), HANDOFF_LOCALES);
  assert.equal(HANDOFF_COPY.fr.consent, 'J’accepte qu’une pharmacie ouvre ce formulaire après avoir lu ce code.');
  assert.equal(HANDOFF_COPY.fr.create, 'Créer mon code QR');
  assert.equal(HANDOFF_COPY.fr.show, 'Montrez ce code à votre pharmacie.');
  assert.equal(HANDOFF_COPY.fr.patientView, 'Voir ma demande');
  assert.equal(HANDOFF_COPY.fr.pharmacyView, 'Accès pharmacie');
  assert.equal(HANDOFF_COPY.fr.confirm, 'Ajouter à ma pharmacie');
  assert.equal(HANDOFF_COPY.fr.revokeCode, 'Annuler ce code');
  assert.equal(HANDOFF_COPY.fr.replaceCode, 'Obtenir un nouveau code');
  assert.equal(HANDOFF_COPY.fr.already, 'Cette demande est déjà liée à une pharmacie.');
  assert.equal(HANDOFF_COPY.fr.emailOptIn, 'M’envoyer un lien privé');
  assert.equal(HANDOFF_COPY.fr.prepared, 'Demande préparée');
  assert.equal(HANDOFF_COPY.fr.received, 'Reçue par la pharmacie');
  assert.equal(Object.values(HANDOFF_COPY.fr).includes('En cours'), false);
  for (const locale of HANDOFF_LOCALES) {
    const text = HANDOFF_COPY[locale];
    for (const key of ['title', 'name', 'reason', 'contact', 'consent', 'create', 'show', 'patientView', 'pharmacyView', 'unavailable', 'revokeCode', 'replaceCode', 'already', 'prepared', 'received', 'emailOptIn', 'emailLocal']) {
      assert.equal(typeof text[key], 'string', `${locale}.${key}`);
      assert.ok(text[key].length > 3, `${locale}.${key}`);
    }
    assert.equal(text.title.includes(NAME), false);
  }
});

test('a patient can create a code without a directory match, and only the proof reads it', () => {
  const logs = [];
  const { now } = clock();
  const service = createHandoffService({ now, logger: (...parts) => logs.push(parts) });
  const created = service.create(form({ pharmacyId: 'missing-pharmacy', birthDate: '' }));
  assert.equal(created.status, 201);
  assert.equal(created.body.form, null);
  assert.equal(created.body.url, undefined);
  const status = service.status(created.body.ref);
  noSecrets(status.body);
  assert.deepEqual(status.body.options, ['patient', 'pharmacy']);
  const denied = service.patient(created.body.ref, 'invitation-token-not-a-patient-proof');
  assert.equal(denied.body.form, null);
  assert.equal(denied.body.code, 'patient-access-required');
  const opened = service.patient(created.body.ref, created.body.patientProof);
  assert.equal(opened.body.form.name, NAME);
  assert.equal(opened.body.attached, null);
  const dumped = JSON.stringify(logs);
  assert.equal(dumped.includes(NAME), false);
  assert.equal(dumped.includes(PHONE), false);
  assert.equal(dumped.includes(created.body.ref), false);
  assert.equal(dumped.includes(created.body.patientProof), false);
});

test('an unused code can be revoked and replaced, and an expired or revoked code stays closed', () => {
  const time = clock();
  const service = createHandoffService({ now: time.now });
  const created = service.create(form());
  const replaced = service.replace(created.body.ref, created.body.patientProof);
  assert.equal(replaced.status, 201);
  assert.equal(service.patient(created.body.ref, created.body.patientProof).body.form, null);
  assert.equal(service.status(created.body.ref).body.code, 'revoked');
  assert.equal(service.status(created.body.ref).body.options.length, 0);
  const again = service.patient(replaced.body.ref, replaced.body.patientProof);
  assert.equal(again.body.form.phone, PHONE);
  const second = service.create(form({ contact: 'email', email: EMAIL, phone: '' }));
  assert.equal(service.revoke(second.body.ref, second.body.patientProof).body.code, 'revoked');
  assert.equal(service.replace(second.body.ref, second.body.patientProof).body.code, 'revoked');
  const third = service.create(form());
  time.state.t += HANDOFF_TTL_MS + 1;
  assert.equal(service.status(third.body.ref).body.code, 'expired');
  assert.equal(service.patient(third.body.ref, third.body.patientProof).body.form, null);
});

test('two verified pharmacies cannot attach the same code, and an unverified one sees no form', () => {
  const service = createHandoffService();
  const created = service.create(form());
  const ref = created.body.ref;
  const listed = service.syntheticSession({
    pharmacyId: 'pharmacie-a',
    pharmacy: { id: 'pharmacie-a', name: 'Pharmacie A', active: true, verifiedAt: '2026-11-01T00:00:00Z' },
  });
  const other = service.syntheticSession({
    pharmacyId: 'pharmacie-b',
    pharmacy: { id: 'pharmacie-b', name: 'Pharmacie B', active: true, verifiedAt: '2026-11-01T00:00:00Z' },
  });
  const unverified = service.syntheticSession({
    pharmacyId: 'pharmacie-c',
    pharmacy: { id: 'pharmacie-c', name: 'Pharmacie C', active: true, verifiedAt: null },
  });
  const missing = service.syntheticSession({ pharmacyId: 'absente', pharmacy: null });
  assert.equal(service.preview(unverified.token, ref).body.form, null);
  assert.equal(service.preview(unverified.token, ref).body.code, 'unverified');
  assert.equal(service.preview(missing.token, ref).body.code, 'pharmacy-not-listed');
  assert.equal(service.pharmacyForm(unverified.token, ref).body.form, null);
  const beforeTerms = service.preview(listed.token, ref);
  assert.equal(beforeTerms.body.form, null);
  assert.equal(beforeTerms.body.pharmacyName, 'Pharmacie A');
  assert.equal(beforeTerms.body.code, 'terms-required');
  service.acceptTerms(listed.token, termsVersion(), termsVersion());
  const ready = service.preview(listed.token, ref);
  assert.equal(ready.body.form, null);
  assert.equal(ready.body.confirmLabel, 'Ajouter à ma pharmacie');
  assert.equal(service.attach(listed.token, ref, { confirm: false, termsVersion: termsVersion(), currentVersion: termsVersion() }).body.form, null);
  const attached = service.attach(listed.token, ref, { confirm: true, termsVersion: termsVersion(), currentVersion: termsVersion() });
  assert.equal(attached.body.code, 'attached');
  assert.equal(attached.body.form, null);
  const rival = service.attach(other.token, ref, { confirm: true, termsVersion: termsVersion(), currentVersion: termsVersion() });
  assert.equal(rival.body.code, 'terms-required');
  service.acceptTerms(other.token, termsVersion(), termsVersion());
  const blocked = service.attach(other.token, ref, { confirm: true, termsVersion: termsVersion(), currentVersion: termsVersion() });
  assert.equal(blocked.body.code, 'already-attached');
  assert.equal(blocked.body.form, null);
  assert.equal(service.pharmacyForm(other.token, ref).body.form, null);
  const mine = service.pharmacyForm(listed.token, ref);
  assert.equal(mine.body.form.name, NAME);
  const patient = service.patient(ref, created.body.patientProof);
  assert.equal(patient.body.attached.pharmacyName, 'Pharmacie A');
  assert.equal(typeof patient.body.attached.at, 'number');
  assert.equal(service.revoke(ref, created.body.patientProof).body.code, 'already-attached');
});

test('the loopback relay keeps the handoff off unless the flag is set, and a public origin cannot set it', async () => {
  assert.throws(() => validateRelayConfig({
    stateDir: fs.mkdtempSync(path.join(os.tmpdir(), 'handoff-https-')),
    publicOrigin: 'https://relay.example', allowPatientHandoff: true,
  }), /patient-handoff-requires-loopback/);
  const closed = localConfig(false);
  const logs = [];
  const off = await listen(closed.config, closed.store, logs);
  try {
    const config = await (await fetch(`${off.origin}/relay/v1/client-config`)).json();
    assert.equal(config.patientHandoff, false);
    const refused = await fetch(`${off.origin}/relay/v1/handoff/requests`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(form()),
    });
    assert.equal(refused.status, 404);
    const body = await refused.json();
    assert.equal(body.code, 'handoff-disabled');
    assert.equal(body.form, null);
  } finally {
    await off.stop();
    fs.rmSync(closed.root, { recursive: true, force: true });
  }
});

test('a synthetic relay creates, scans, and attaches one fictional request without logging the form', async () => {
  const open = localConfig(true);
  const verifiedAt = '2026-11-01T00:00:00Z';
  open.store.upsertPharmacy({
    id: 'pharmacie-a', name: 'Pharmacie A', address: '1 rue Fictive', city: 'Montréal',
    phone: '5145550100', active: true, verifiedAt,
  });
  open.store.upsertPharmacy({
    id: 'pharmacie-b', name: 'Pharmacie B', address: '2 rue Fictive', city: 'Québec',
    phone: '5145550102', active: true, verifiedAt,
  });
  const logs = [];
  const server = await listen(open.config, open.store, logs);
  const post = (pathname, payload, cookie) => fetch(`${server.origin}${pathname}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(payload),
  });
  try {
    const createdResponse = await post('/relay/v1/handoff/requests', form({ email: '' }));
    const created = await createdResponse.json();
    const patientCookie = createdResponse.headers.get('set-cookie').split(';')[0];
    const saved = await (await post('/relay/v1/handoff/session', {}, patientCookie)).json();
    assert.equal(saved.requests.length, 1);
    assert.equal(saved.requests[0].form, null);
    assert.equal(saved.requests[0].url, created.url);
    assert.equal(Array.isArray(saved.requests[0].matrix), true);
    assert.equal(saved.requests[0].matrix.length > 0, true);
    assert.equal(JSON.stringify(saved.requests[0].matrix).includes(NAME), false);
    assert.equal(createdResponse.status, 201);
    assert.equal(created.form, null);
    assert.equal(created.url.includes(created.ref), true);
    assert.equal(created.url.includes(NAME), false);
    assert.equal(created.url.includes(PHONE), false);
    assert.equal(JSON.stringify(created.matrix).includes(NAME), false);
    const scanned = await (await post('/relay/v1/handoff/status', { ref: created.ref })).json();
    assert.deepEqual(scanned.options, ['patient', 'pharmacy']);
    assert.equal(scanned.form, null);
    const wrong = await (await post('/relay/v1/handoff/patient', { ref: created.ref, proof: 'staff-invitation', invitation: 'staff-invitation' })).json();
    assert.equal(wrong.form, null);
    const sessionA = await post('/relay/v1/handoff/synthetic-session', { pharmacyId: 'pharmacie-a' });
    const sessionB = await post('/relay/v1/handoff/synthetic-session', { pharmacyId: 'pharmacie-b' });
    const cookieA = sessionA.headers.get('set-cookie').split(';')[0];
    const cookieB = sessionB.headers.get('set-cookie').split(';')[0];
    const version = termsVersion();
    await post('/relay/v1/handoff/terms', { version }, cookieA);
    await post('/relay/v1/handoff/terms', { version }, cookieB);
    const preview = await (await post('/relay/v1/handoff/preview', { ref: created.ref }, cookieA)).json();
    assert.equal(preview.form, null);
    assert.equal(preview.confirmLabel, 'Ajouter à ma pharmacie');
    const [first, second] = await Promise.all([
      post('/relay/v1/handoff/attach', { ref: created.ref, confirm: true, termsVersion: version }, cookieA),
      post('/relay/v1/handoff/attach', { ref: created.ref, confirm: true, termsVersion: version }, cookieB),
    ]);
    const results = [await first.json(), await second.json()];
    assert.equal(results.filter((item) => item.code === 'attached').length, 1);
    assert.equal(results.filter((item) => item.code === 'already-attached').length, 1);
    assert.equal(results.every((item) => item.form == null), true);
    const owner = results[0].code === 'attached' ? cookieA : cookieB;
    const outsider = owner === cookieA ? cookieB : cookieA;
    const seen = await (await post('/relay/v1/handoff/pharmacy-form', { ref: created.ref }, owner)).json();
    const hidden = await (await post('/relay/v1/handoff/pharmacy-form', { ref: created.ref }, outsider)).json();
    assert.equal(seen.form.name, NAME);
    assert.equal(hidden.form, null);
    const dumped = JSON.stringify(logs);
    assert.equal(dumped.includes(NAME), false);
    assert.equal(dumped.includes(PHONE), false);
    assert.equal(dumped.includes(created.patientProof), false);
  } finally {
    await server.stop();
    fs.rmSync(open.root, { recursive: true, force: true });
  }
});

test('a saved session and a one-time email link show one dated state and no health details', () => {
  const logs = [];
  const { state, now } = clock();
  const service = createHandoffService({ now, logger: (...parts) => logs.push(parts) });
  const origin = 'http://127.0.0.1:27136';
  const created = service.create(form({ contact: 'email', phone: '', email: EMAIL }));
  const second = service.create(form({ contact: 'email', phone: '', email: EMAIL }), created.sessionToken);
  assert.equal(second.sessionToken, created.sessionToken);
  assert.equal(created.body.status.state, 'prepared');
  assert.equal(created.body.status.updatedAt, state.t);
  assert.equal(created.body.status.contactAttempts, 0);
  assert.equal(created.body.status.history, undefined);
  const refused = service.emailLink(created.body.ref, created.body.patientProof, false, origin);
  assert.equal(refused.body.code, 'confirm-required');
  assert.equal(service.outbox().length, 0);
  const sent = service.emailLink(created.body.ref, created.body.patientProof, true, origin);
  assert.equal(sent.body.form, null);
  assert.equal(sent.body.delivery.to, EMAIL);
  assert.equal(sent.body.delivery.text.includes(NAME), false);
  assert.equal(sent.body.delivery.text.includes('symptoms'), false);
  assert.equal(sent.body.delivery.text.includes(created.body.patientProof), false);
  const token = new URL(sent.body.delivery.text).searchParams.get('e');
  const first = service.redeemEmail(created.body.ref, token, created.sessionToken);
  assert.equal(first.sessionToken, created.sessionToken);
  assert.equal(service.sessionList(first.sessionToken).body.requests.length, 2);
  assert.equal(first.body.form, null);
  const opened = service.patient(created.body.ref, '', first.sessionToken);
  assert.equal(opened.body.form.name, NAME);
  assert.equal(opened.body.status.state, 'prepared');
  const replay = service.redeemEmail(created.body.ref, token);
  assert.equal(replay.body.code, 'email-replayed');
  assert.equal(replay.body.form, null);
  assert.equal(replay.sessionToken, undefined);
  assert.equal(service.patient(created.body.ref, '').body.form, null);
  const listed = service.syntheticSession({
    pharmacyId: 'pharmacie-a',
    pharmacy: { id: 'pharmacie-a', name: 'Pharmacie A', active: true, verifiedAt: '2026-11-01T00:00:00Z' },
  });
  service.acceptTerms(listed.token, termsVersion(), termsVersion());
  const attachedAt = state.t + 1000;
  state.t = attachedAt;
  service.attach(listed.token, created.body.ref, { confirm: true, termsVersion: termsVersion(), currentVersion: termsVersion() });
  const after = service.patient(created.body.ref, '', first.sessionToken);
  assert.equal(after.body.status.state, 'received');
  assert.equal(after.body.status.updatedAt, attachedAt);
  assert.equal(Array.isArray(after.body.status), false);
  const list = service.sessionList(first.sessionToken);
  assert.equal(list.body.requests.length, 2);
  assert.equal(list.body.requests.every((item) => item.form == null), true);
  const received = list.body.requests.find((item) => item.ref === created.body.ref);
  assert.equal(received.status.state, 'received');
  const dumped = JSON.stringify(logs);
  assert.equal(dumped.includes(EMAIL), false);
  assert.equal(dumped.includes(NAME), false);
  assert.equal(dumped.includes(token), false);
});

test('a private link expires on the clock and does not replace the saved session', () => {
  const logs = [];
  const { state, now } = clock();
  const service = createHandoffService({ now, logger: (...parts) => logs.push(parts) });
  const origin = 'http://127.0.0.1:27136';
  const created = service.create(form({ contact: 'email', phone: '', email: EMAIL }));
  const other = service.create(form(), created.sessionToken);
  assert.equal(other.sessionToken, created.sessionToken);
  const sent = service.emailLink(created.body.ref, created.body.patientProof, true, origin);
  const token = new URL(sent.body.delivery.text).searchParams.get('e');
  assert.equal(sent.body.delivery.text.includes(NAME), false);
  assert.equal(sent.body.delivery.text.includes('symptoms'), false);
  assert.equal(sent.body.delivery.text.includes(created.body.patientProof), false);
  state.t += EMAIL_LINK_MS - 1;
  const open = service.redeemEmail(created.body.ref, token, created.sessionToken);
  assert.equal(open.body.code, 'session');
  assert.equal(open.body.form, null);
  assert.equal(open.sessionToken, created.sessionToken);
  const again = service.emailLink(created.body.ref, created.body.patientProof, true, origin);
  const late = new URL(again.body.delivery.text).searchParams.get('e');
  state.t += EMAIL_LINK_MS;
  const expired = service.redeemEmail(created.body.ref, late, created.sessionToken);
  assert.equal(expired.status, 410);
  assert.equal(expired.body.code, 'expired');
  assert.equal(expired.body.form, null);
  assert.equal(expired.sessionToken, undefined);
  assert.equal(service.patient(created.body.ref, '').body.form, null);
  assert.equal(service.sessionList(created.sessionToken).body.requests.length, 2);
  const dumped = JSON.stringify(logs);
  assert.equal(dumped.includes(EMAIL), false);
  assert.equal(dumped.includes(NAME), false);
  assert.equal(dumped.includes(token), false);
  assert.equal(dumped.includes(late), false);
});
