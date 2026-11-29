import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { request } from 'node:http';
import test from 'node:test';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createHostedDashboard, founderDeadline } from '../scripts/founder-hosted.mjs';

const origin = 'https://founder.pharmasoins.ca';
const issuer = 'https://test-team.cloudflareaccess.com';
const audience = 'a'.repeat(64);
const email = 'synthetic@example.invalid';
const passphrase = randomBytes(24).toString('base64url');
const config = { enabled: '1', issuer, audience, email, passphrase };
const authorization = `Basic ${Buffer.from(`founder:${passphrase}`).toString('base64')}`;

test('hosted founder launch requires explicit valid config and an active window', () => {
  const now = () => founderDeadline - 60_000;
  assert.throws(() => createHostedDashboard({ ...config, now, enabled: '0' }), /disabled-or-expired/);
  assert.throws(() => createHostedDashboard({ ...config, now: () => founderDeadline }), /disabled-or-expired/);
  assert.throws(() => createHostedDashboard({ ...config, now, issuer: 'https://example.invalid' }), /invalid-configuration/);
  assert.throws(() => createHostedDashboard({ ...config, now, passphrase: '' }), /invalid-configuration/);
});

test('hosted ingress gates the fictional QR workflow and expires existing access', async (t) => {
  let clock = founderDeadline - 30_000;
  const now = () => clock;
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const foreign = await generateKeyPair('RS256');
  const keys = createLocalJWKSet({ keys: [{ ...await exportJWK(publicKey), kid: 'fixture' }] });
  async function sign({ who = email, aud = audience, iss = issuer, key = privateKey, exp = founderDeadline + 60_000 } = {}) {
    return new SignJWT({ email: who, type: 'app' }).setProtectedHeader({ alg: 'RS256', kid: 'fixture' })
      .setIssuer(iss).setAudience(aud).setSubject('fixture-user').setIssuedAt(Math.floor(clock / 1000))
      .setExpirationTime(Math.floor(exp / 1000)).sign(key);
  }
  const assertion = await sign();
  const app = createHostedDashboard({ ...config, now, keys });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  function send(path, { body, headers = {} } = {}) {
    return new Promise((resolve, reject) => {
      const req = request({
        host: '127.0.0.1', port: server.address().port, path,
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          host: new URL(origin).host, 'x-forwarded-proto': 'https', authorization,
          'cf-access-jwt-assertion': assertion,
          ...(body !== undefined && { origin, 'content-type': 'application/json' }), ...headers,
        },
      }, (res) => {
        let text = '';
        res.setEncoding('utf8').on('data', (chunk) => { text += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
      });
      req.on('error', reject);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  }
  const page = '/preparation.html';
  assert.equal((await send(page, { headers: { host: 'pharmasoins.ca' } })).status, 404);
  assert.equal((await send(page, { headers: { 'x-forwarded-proto': 'http' } })).status, 404);
  for (const token of ['', await sign({ who: 'other@gmail.com' }), await sign({ aud: 'b'.repeat(64) }),
    await sign({ iss: 'https://other.cloudflareaccess.com' }), await sign({ key: foreign.privateKey }),
    await sign({ exp: clock - 1000 })]) {
    assert.equal((await send(page, { headers: { 'cf-access-jwt-assertion': token } })).status, 403);
  }
  const authRequired = await send(page, { headers: { authorization: '' } });
  assert.equal(authRequired.status, 401);
  assert.match(authRequired.headers['www-authenticate'], /^Basic /);
  assert.equal((await send(page)).headers['cache-control'], 'no-store');
  assert.equal((await send('/relay/v1/health')).status, 404);

  const client = JSON.parse((await send('/relay/v1/client-config')).text);
  const fixture = { ...client.hostedFixture, reason: 'symptoms', contact: 'phone', email: '', consent: true, locale: 'zh-Hant' };
  const post = (path, body, headers) => send(`/relay/v1/handoff/${path}`, { body, headers });
  assert.equal((await post('requests', fixture, { origin: 'https://pharmasoins.ca' })).status, 403);
  assert.equal((await post('requests', { ...fixture, name: 'Other example' })).status, 400);
  assert.equal((await post('requests', { ...fixture, pharmacyId: 'external' })).status, 400);
  const unsupported = await post('requests', { ...fixture, locale: 'LOCALE-PROBE' });
  assert.equal(unsupported.status, 400);
  assert.deepEqual(JSON.parse(unsupported.text), { ok: false, code: 'fixture-input-required' });
  assert.equal(unsupported.headers['set-cookie'], undefined);
  for (const path of ['synthetic-session', 'SYNTHETIC-SESSION/', 'email-link', 'email-redeem']) {
    const refused = await post(path, {});
    assert.equal(refused.status, 404);
    assert.equal(refused.headers['set-cookie'], undefined);
  }
  const created = await post('requests', fixture);
  const { ref, url } = JSON.parse(created.text);
  assert.equal(new URL(url).origin, origin);
  assert.equal(new URL(url).searchParams.get('r'), ref);
  function cookie(res, name) {
    const [value] = res.headers['set-cookie'];
    assert.match(value, new RegExp(`^${name}=`));
    assert.match(value, /; Secure/);
    assert.match(value, /; HttpOnly/);
    assert.match(value, /; SameSite=Strict/);
    assert.doesNotMatch(value, /; Domain=/i);
    return value.split(';', 1)[0];
  }
  const patient = cookie(created, 'ps_patient');
  assert.equal((await post('staff-fixture', { staffId: 'fx-staff-nord' })).headers['set-cookie'], undefined);
  const staff = { cookie: cookie(await post('staff-fixture', { staffId: '514-111-1111' }), 'ps_handoff') };
  const version = client.termsVersion;
  assert.equal((await post('terms', { version }, staff)).status, 200);
  assert.equal((await post('attach', { ref, confirm: true, termsVersion: version }, staff)).status, 200);
  const { form } = JSON.parse((await post('dashboard/open', { ref }, staff)).text);
  assert.equal(form.name, fixture.name);
  assert.equal(form.locale, fixture.locale);
  assert.equal((await post('dashboard/settings', { save: true, displayNote: 'Other example' }, staff)).status, 400);
  assert.equal((await post('dashboard/state', { ref, state: 'callback' }, staff)).status, 200);
  const session = JSON.parse((await post('session', {}, { cookie: patient })).text);
  assert.equal(session.requests.length, 1);
  assert.ok(session.requests[0].status.updatedAt);
  assert.equal(session.requests[0].status.state, 'callback');
  clock = founderDeadline;
  assert.equal((await send(page)).status, 404);
  assert.equal((await post('session', {}, { cookie: patient })).status, 404);
});
