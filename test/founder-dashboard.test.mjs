import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { get } from 'node:http';
import { createRelayApp } from '../relay/server.mjs';
import { startFounderDashboard } from '../scripts/founder-dashboard.mjs';

const port = 27977;
const origin = `http://127.0.0.1:${port}`;
const passphrase = randomBytes(24).toString('base64url');
const authorization = `Basic ${Buffer.from(`founder:${passphrase}`).toString('base64')}`;

test('founder mode rejects public hosts, persistent storage and disabled features', async () => {
  const config = {
    host: '127.0.0.1', port, publicOrigin: origin, databaseFile: ':memory:',
    allowPharmacyDashboard: true, allowPatientHandoff: true,
  };
  for (const override of [
    { host: '0.0.0.0' },
    { publicOrigin: 'https://pharmasoins.ca' },
    { databaseFile: 'other.sqlite' },
    { allowPatientHandoff: false },
    { allowPharmacyDashboard: false },
  ]) {
    assert.throws(() => createRelayApp({ config: { ...config, ...override }, founderPassphrase: passphrase }),
      /founder-dashboard-requires-isolated-loopback/);
  }
  await assert.rejects(startFounderDashboard(), /founder-dashboard-passphrase-required/);
  assert.throws(() => createRelayApp({ config, founderPassphrase: 'short' }), /founder-dashboard-passphrase-invalid/);
});

test('founder number requires the private instance, valid access and exact origin', async (t) => {
  const relay = await startFounderDashboard({ passphrase, port });
  t.after(() => relay.close());
  assert.equal(relay.server.address().address, '127.0.0.1');
  const fetchConfig = (headers) => fetch(`${origin}/relay/v1/client-config`, { headers });
  assert.equal((await fetchConfig({})).status, 401);
  assert.equal((await fetchConfig({ authorization: 'Basic invalid' })).status, 401);
  const wrongHost = await new Promise((resolve, reject) => {
    get(`${origin}/relay/v1/client-config`, { headers: { authorization, host: 'pharmasoins.ca' } }, (response) => {
      response.resume();
      resolve(response.statusCode);
    }).on('error', reject);
  });
  assert.equal(wrongHost, 404);
  assert.equal((await (await fetchConfig({ authorization })).json()).founderDashboard, true);

  const submit = (staffId, headers) => fetch(`${origin}/relay/v1/handoff/staff-fixture`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ staffId }),
  });
  assert.equal((await submit('514-111-1111', { authorization })).status, 403);
  assert.equal((await submit('514-111-1111', { authorization, origin: 'https://pharmasoins.ca' })).status, 403);
  assert.equal((await submit('514-111-1111', { origin })).status, 401);
  assert.equal((await submit('fx-staff-nord', { authorization, origin })).status, 404);
  assert.equal((await submit('514-555-0101', { authorization, origin })).status, 404);

  const ordinarySession = await fetch(`${origin}/relay/v1/handoff/synthetic-session`, {
    method: 'POST',
    headers: { authorization, origin },
  });
  assert.equal(ordinarySession.status, 404);
  assert.equal(ordinarySession.headers.get('set-cookie'), null);

  const allowed = await submit('514-111-1111', { authorization, origin });
  assert.equal(allowed.status, 201);
  assert.match(allowed.headers.get('set-cookie'), /^ps_handoff=[^;]+; HttpOnly; SameSite=Strict;/);
  assert.equal((await allowed.json()).role, 'owner');
  const otherRoute = await fetch(`${origin}/relay/v1/registration-voice`, {
    method: 'POST', headers: { authorization, origin },
  });
  assert.equal(otherRoute.status, 403);
});
