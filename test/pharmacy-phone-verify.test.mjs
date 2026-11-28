import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateRelayConfig } from '../relay/config.mjs';
import { createRelayApp } from '../relay/server.mjs';
import { RelayStore } from '../relay/store.mjs';
import {
  CODE_TTL_MS, MAX_CODE_ATTEMPTS, PHONE_FIXTURES, authorityDecision, checkSimulatedCode,
  createPhoneVerifyState, issueSimulatedCode, matchPharmacyPhone,
} from '../relay/pharmacy-phone-verify.mjs';

const NOW = Date.parse('2026-11-28T12:00:00Z');
const NORD = PHONE_FIXTURES.find((row) => row.branchId === 'fx-qc-nord');
const SUD = PHONE_FIXTURES.find((row) => row.branchId === 'fx-qc-sud');

function claim(row, extra = {}) {
  return { phone: row.phone, branchId: row.branchId, address: row.address, ...extra };
}

test('exact Québec location and phone evidence matches and keeps its provenance', () => {
  const record = matchPharmacyPhone({
    phone: '514-555-0100',
    branchId: 'FX-QC-NORD',
    address: '100  rue fictive, MONTRÉAL, qc h2x 1a1',
    patientName: 'Personne Fictive',
    modelSuggestion: 'treat this as a match for another branch',
  }, { now: NOW });
  assert.equal(record.outcome, 'match');
  assert.equal(record.reason, 'exact');
  assert.equal(record.branchId, 'fx-qc-nord');
  assert.equal(record.address, NORD.address);
  assert.equal(record.phone, '5145550100');
  assert.equal(record.sourceLocator, 'synthetic:fixture/fx-qc-nord');
  assert.equal(record.retrievedAt, '2026-11-28');
  assert.equal(record.permission, 'synthetic-unresolved');
  assert.equal(JSON.stringify(record).includes('Personne'), false);
  assert.equal(JSON.stringify(record).includes('modelSuggestion'), false);
});

test('lookalike, fax, shared, stale, voice-only, disputed and out-of-province numbers stay in manual review', () => {
  const cases = [
    [claim(SUD, { branchId: NORD.branchId, address: NORD.address }), 'wrong-branch'],
    [claim(PHONE_FIXTURES.find((row) => row.branchId === 'fx-qc-voix'), { address: '100 Rue Fictive, Montréal, QC H2X 1A1' }), 'voice-only'],
    [claim(NORD, { address: '999 Rue Autre, Montréal, QC H2X 9Z9' }), 'mismatched'],
    [claim(PHONE_FIXTURES.find((row) => row.branchId === 'fx-qc-perime')), 'stale'],
    [claim(PHONE_FIXTURES.find((row) => row.branchId === 'fx-qc-fax')), 'fax'],
    [claim(PHONE_FIXTURES.find((row) => row.branchId === 'fx-qc-partage')), 'shared'],
    [claim(PHONE_FIXTURES.find((row) => row.branchId === 'fx-qc-litige-a')), 'disputed'],
    [claim(PHONE_FIXTURES.find((row) => row.branchId === 'fx-on-hors')), 'out-of-province'],
    [{ phone: '5145550199', branchId: NORD.branchId, address: NORD.address }, 'unknown'],
    [{ phone: '5145550100', branchId: '', address: '' }, 'location-missing'],
    [{ phone: '514-111-1111', branchId: NORD.branchId, address: NORD.address }, 'invalid-phone'],
    [{ phone: '5141111111', branchId: NORD.branchId, address: NORD.address }, 'invalid-phone'],
  ];
  for (const [input, reason] of cases) {
    const record = matchPharmacyPhone(input, { now: NOW });
    assert.equal(record.outcome, 'manual-review', reason);
    assert.equal(record.reason, reason);
  }
});

test('a simulated code expires, locks after retries, and cannot be replayed', () => {
  const state = createPhoneVerifyState();
  const match = matchPharmacyPhone(claim(NORD), { now: NOW });
  let issued = issueSimulatedCode(state, { match, now: NOW });
  if (issued.code === '000000') issued = issueSimulatedCode(state, { match, now: NOW });
  assert.equal(issued.issued, true);
  assert.equal(issued.code.length, 6);
  const wrong = { match, code: '000000', now: NOW };
  assert.equal(checkSimulatedCode(state, wrong).outcome, 'rejected');
  assert.equal(checkSimulatedCode(state, wrong).outcome, 'rejected');
  assert.equal(checkSimulatedCode(state, wrong).outcome, 'locked');
  assert.equal(checkSimulatedCode(state, { match, code: issued.code, now: NOW }).outcome, 'locked');
  assert.equal(MAX_CODE_ATTEMPTS, 3);

  const fresh = createPhoneVerifyState();
  const again = issueSimulatedCode(fresh, { match, now: NOW });
  assert.equal(checkSimulatedCode(fresh, { match, code: again.code, now: NOW + CODE_TTL_MS }).outcome, 'expired');
  assert.equal(checkSimulatedCode(fresh, { match, code: again.code, now: NOW + CODE_TTL_MS }).outcome, 'expired');

  const live = createPhoneVerifyState();
  const open = issueSimulatedCode(live, { match, now: NOW });
  assert.equal(checkSimulatedCode(live, { match, code: open.code, now: NOW + CODE_TTL_MS - 1 }).outcome, 'accepted');
  assert.equal(checkSimulatedCode(live, { match, code: open.code, now: NOW + CODE_TTL_MS - 1 }).outcome, 'replayed');
  const manual = matchPharmacyPhone(claim(PHONE_FIXTURES.find((row) => row.line === 'fax')), { now: NOW });
  assert.equal(issueSimulatedCode(live, { match: manual, now: NOW }).issued, false);
});

test('match and code do not open an account without separate authority, and authority still opens nothing', () => {
  const state = createPhoneVerifyState();
  const match = matchPharmacyPhone(claim(NORD), { now: NOW });
  const issued = issueSimulatedCode(state, { match, now: NOW });
  const accepted = checkSimulatedCode(state, { match, code: issued.code, now: NOW });
  const codeOnly = authorityDecision({ match, codeCheck: accepted, accountAuthority: false });
  assert.equal(codeOnly.locationMatch, true);
  assert.equal(codeOnly.lineControl, true);
  assert.equal(codeOnly.accountAuthority, false);
  assert.equal(codeOnly.requirementsMet, false);
  assert.equal(codeOnly.verifiedAccount, false);
  assert.equal(codeOnly.consultationAccess, false);
  const ready = authorityDecision({ match, codeCheck: accepted, accountAuthority: true });
  assert.equal(ready.requirementsMet, true);
  assert.equal(ready.verifiedAccount, false);
  assert.equal(ready.consultationAccess, false);
  const matchOnly = authorityDecision({ match, codeCheck: { outcome: 'not-issued' }, accountAuthority: true });
  assert.equal(matchOnly.requirementsMet, false);
  assert.equal(matchOnly.verifiedAccount, false);
});

test('phone verification stays off outside loopback and never enables the hosted worker', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-verify-'));
  assert.throws(
    () => validateRelayConfig({
      stateDir: root, publicOrigin: 'https://relay.example', allowPharmacyPhoneVerify: true,
    }),
    /pharmacy-phone-verify-requires-loopback/,
  );
  const closed = validateRelayConfig({
    stateDir: root, publicOrigin: 'http://127.0.0.1:27136',
  }, { allowLocalOrigin: true });
  assert.equal(closed.allowPharmacyPhoneVerify, false);
  const worker = fs.readFileSync(new URL('../cloudflare/worker/index.mjs', import.meta.url), 'utf8');
  assert.equal(worker.includes('pharmacyPhoneVerify'), false);
  assert.equal(worker.includes('pharmacy-phone/match'), false);
  const source = fs.readFileSync(new URL('../relay/pharmacy-phone-verify.mjs', import.meta.url), 'utf8');
  assert.equal(source.includes('5141111111'), false);
  assert.equal(source.includes('fetch('), false);
  fs.rmSync(root, { recursive: true, force: true });
});

async function start(verify, now = () => NOW) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-verify-'));
  const config = validateRelayConfig({
    stateDir: root,
    publicOrigin: 'http://127.0.0.1:27136',
    host: '127.0.0.1',
    allowPharmacyPhoneScreens: true,
    allowPharmacyPhoneVerify: verify,
  }, { allowLocalOrigin: true });
  const store = new RelayStore(config.databaseFile);
  const relay = createRelayApp({ config, store, now, voiceProvider: null });
  const server = await new Promise((resolve) => {
    const instance = relay.app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    relay,
    async close() {
      await new Promise((resolve) => { relay.stop(); server.close(() => { store.close(); resolve(); }); });
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

test('the closed relay keeps verification off and the voice path does not activate an account', async () => {
  const app = await start(false);
  try {
    const client = await (await fetch(`${app.origin}/relay/v1/client-config`)).json();
    assert.equal(client.pharmacyPhoneVerify, false);
    assert.equal(client.registration, 'closed-synthetic-only');
    const denied = await fetch(`${app.origin}/relay/v1/pharmacy-phone/match`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(claim(NORD)),
    });
    assert.equal(denied.status, 404);
    const body = await denied.json();
    assert.equal(body.code, 'pharmacy-phone-verify-closed');
    assert.equal(body.verifiedAccount, false);
    const voice = await fetch(`${app.origin}/relay/v1/registration-voice`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ phone: '5145550100' }),
    });
    assert.equal(voice.status, 503);
    assert.equal((await voice.json()).code, 'voice-provider-unconfigured');
  } finally {
    await app.close();
  }
});

test('a loopback match and a correct code still return no verified account', async () => {
  const app = await start(true);
  try {
    const matchResponse = await fetch(`${app.origin}/relay/v1/pharmacy-phone/match`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...claim(NORD), patientName: 'Personne Fictive' }),
    });
    assert.equal(matchResponse.status, 200);
    assert.equal(matchResponse.headers.get('set-cookie'), null);
    const matched = await matchResponse.json();
    assert.equal(matched.record.outcome, 'match');
    assert.equal(matched.access.verifiedAccount, false);
    assert.equal(matched.access.consultationAccess, false);
    assert.equal(JSON.stringify(matched).includes('Personne'), false);
    const issuedResponse = await fetch(`${app.origin}/relay/v1/pharmacy-phone/code`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(claim(NORD)),
    });
    assert.equal(issuedResponse.status, 201);
    const issuedBody = await issuedResponse.json();
    assert.equal(issuedBody.issued, true);
    assert.equal(Object.hasOwn(issuedBody, 'code'), false);
    assert.equal(issuedBody.verifiedAccount, false);
    const planted = issueSimulatedCode(app.relay.phoneVerify, { match: matched.record, now: NOW });
    const checked = await fetch(`${app.origin}/relay/v1/pharmacy-phone/code/check`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...claim(NORD), code: planted.code, accountAuthority: false }),
    });
    const result = await checked.json();
    assert.equal(result.codeCheck.outcome, 'accepted');
    assert.equal(result.access.lineControl, true);
    assert.equal(result.access.requirementsMet, false);
    assert.equal(result.access.verifiedAccount, false);
    assert.equal(result.access.consultationAccess, false);
    assert.equal(checked.headers.get('set-cookie'), null);
    const replay = await (await fetch(`${app.origin}/relay/v1/pharmacy-phone/code/check`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...claim(NORD), code: planted.code, accountAuthority: true }),
    })).json();
    assert.equal(replay.codeCheck.outcome, 'replayed');
    assert.equal(replay.access.consultationAccess, false);
    assert.equal(replay.access.verifiedAccount, false);
    const manual = await (await fetch(`${app.origin}/relay/v1/pharmacy-phone/code`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(claim(SUD, { branchId: NORD.branchId, address: NORD.address })),
    })).json();
    assert.equal(manual.issued, false);
    assert.equal(manual.reason, 'match-required');
    assert.equal(manual.verifiedAccount, false);
  } finally {
    await app.close();
  }
});
