import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pharmacyPhone } from '../site/phone-screen.js';
import { validateRelayConfig } from '../relay/config.mjs';
import { createRelayApp } from '../relay/server.mjs';
import { RelayStore } from '../relay/store.mjs';

test('a pharmacy phone is ten digits and the founder number is refused', () => {
  assert.equal(pharmacyPhone('514-555-0100'), '5145550100');
  assert.equal(pharmacyPhone('(514) 555-0102'), '5145550102');
  assert.equal(pharmacyPhone('514555010'), '');
  assert.equal(pharmacyPhone('514555010011'), '');
  assert.equal(pharmacyPhone('abc'), '');
  assert.equal(pharmacyPhone('5141111111'), '');
  assert.equal(pharmacyPhone('514-111-1111'), '');
});

test('phone screens stay off unless the relay is loopback', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-screen-'));
  assert.throws(
    () => validateRelayConfig({
      stateDir: root, publicOrigin: 'https://relay.example', allowPharmacyPhoneScreens: true,
    }),
    /pharmacy-phone-screens-require-loopback/,
  );
  const closed = validateRelayConfig({
    stateDir: root, publicOrigin: 'http://127.0.0.1:27136',
  }, { allowLocalOrigin: true });
  assert.equal(closed.allowPharmacyPhoneScreens, false);
  const open = validateRelayConfig({
    stateDir: root, publicOrigin: 'http://127.0.0.1:27136', allowPharmacyPhoneScreens: true,
  }, { allowLocalOrigin: true });
  assert.equal(open.allowPharmacyPhoneScreens, true);
  fs.rmSync(root, { recursive: true, force: true });
});

test('the public sign-in and signup pages do not send or open an account', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-screen-'));
  const config = validateRelayConfig({
    stateDir: root, publicOrigin: 'http://127.0.0.1:27136', host: '127.0.0.1', allowPharmacyPhoneScreens: true,
  }, { allowLocalOrigin: true });
  const store = new RelayStore(config.databaseFile);
  const { app, stop } = createRelayApp({ config, store });
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  try {
    const origin = `http://127.0.0.1:${server.address().port}`;
    const client = await (await fetch(`${origin}/relay/v1/client-config`)).json();
    assert.equal(client.pharmacyPhoneScreens, true);
    assert.equal(client.registration, 'closed-synthetic-only');
    const signIn = await (await fetch(`${origin}/connexion.html`)).text();
    assert.match(signIn, /La connexion par téléphone n’est pas encore disponible\./);
    assert.match(signIn, /Numéro de téléphone de la pharmacie/);
    assert.match(signIn, /href="\/register\.html"/);
    assert.match(signIn, /href="\/staff\.html"/);
    assert.equal(/<form\b/.test(signIn), false);
    const signup = await (await fetch(`${origin}/register.html`)).text();
    assert.match(signup, /L’inscription en ligne n’est pas disponible\./);
    assert.match(signup, /id="signup-screen" hidden/);
    assert.match(signup, /href="\/connexion\.html"/);
    const staff = await (await fetch(`${origin}/staff.html`)).text();
    assert.match(staff, /id="register-link" href="\/register\.html"/);
  } finally {
    await new Promise((resolve) => { stop(); server.close(() => { store.close(); resolve(); }); });
    fs.rmSync(root, { recursive: true, force: true });
  }
});
