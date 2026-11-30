// Telnyx SMS OTP guardrails: real Miniflare/workerd + D1, a mocked outbound transport, and direct
// handler calls with a controlled clock. No test reaches Telnyx or Turnstile.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { MockAgent } from 'undici';
import { startRelay } from './helpers/cloudflare-relay.mjs';
import { onRequest as pagesRelay } from '../functions/relay/v1/[[path]].js';
import { handleOtp, otpCleanup, validNanp } from '../cloudflare/worker/otp.mjs';
import workerEntry from '../cloudflare/worker/index.mjs';

const BASE = 'http://localhost';
const SECRET = 'o'.repeat(64);
const API_KEY = 'KEY' + 'a'.repeat(24);
const FROM = '+15145550199';
const HOUR = 3_600_000;
const MIN = 60_000;
const BASE_NOW = Math.floor(Date.now() / HOUR) * HOUR + 1_000;
const SEND = '/relay/v1/auth/otp/send';
const VERIFY = '/relay/v1/auth/otp/verify';

let mf;
let db;
const outbound = [];

const hmac = (value) => createHmac('sha256', SECRET).update(value).digest('hex');
const phoneHash = (phone) => hmac('otp:phone:' + phone);

function env(overrides = {}) {
  return {
    DB: db, PUBLIC_ORIGIN: BASE, OTP_HMAC_SECRET: SECRET, TELNYX_API_KEY: API_KEY,
    TELNYX_FROM_NUMBER: FROM, OTP_DAILY_LIMIT: '25', ...overrides,
  };
}

// A fake transport that records Telnyx/Turnstile calls and never touches the network.
function transport({ turnstile } = {}) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).includes('turnstile')) {
      return Response.json(turnstile ?? { success: true, hostname: 'localhost', action: 'otp-send' });
    }
    return Response.json({ ok: true });
  };
  impl.calls = calls;
  return impl;
}

const noNetwork = async () => { throw new Error('network must not be called'); };

function request(path, body, {
  origin = BASE, method = 'POST', contentType = 'application/json', headers = {},
} = {}) {
  return new Request(BASE + path, {
    method,
    headers: {
      ...(contentType ? { 'content-type': contentType } : {}),
      ...(origin !== null ? { origin } : {}),
      'cf-connecting-ip': '203.0.113.9',
      ...headers,
    },
    body: method === 'POST' && body !== undefined ? JSON.stringify(body) : undefined,
  });
}

async function direct(path, body, {
  now = BASE_NOW, overrides = {}, fetchImpl = noNetwork, ...options
} = {}) {
  const response = await handleOtp(request(path, body, options), env(overrides), new URL(BASE + path), now, fetchImpl);
  return { response, body: await response.json().catch(() => null) };
}

async function reset() {
  await db.prepare('DELETE FROM otp_verifications').run();
  await db.prepare('DELETE FROM relay_rate_limits').run();
}

function telnyxPayload(impl) {
  const call = impl.calls.filter((entry) => entry.url.includes('api.telnyx.com')).at(-1);
  assert.ok(call, 'a Telnyx request was made');
  return JSON.parse(call.init.body);
}

function codeFrom(impl) {
  const payload = telnyxPayload(impl);
  const match = /est (\d{6})\./.exec(payload.text);
  assert.ok(match, 'the message carries a six-digit code');
  return match[1];
}

// The Worker's outbound body is a stream at the undici mock boundary. The router test swaps in a
// known synthetic challenge below; the direct tests already prove the generated-code round trip.

before(async () => {
  const agent = new MockAgent();
  agent.disableNetConnect();
  agent.get('https://api.telnyx.com').intercept({ path: '/v2/messages', method: 'POST' })
    .reply((options) => {
      outbound.push({ url: 'https://api.telnyx.com/v2/messages', body: String(options.body) });
      return { statusCode: 200, data: { ok: true }, responseOptions: { headers: { 'content-type': 'application/json' } } };
    }).persist();
  agent.get('https://challenges.cloudflare.com').intercept({ path: '/turnstile/v0/siteverify', method: 'POST' })
    .reply(() => ({
      statusCode: 200, data: { success: true, hostname: 'localhost', action: 'otp-send' },
      responseOptions: { headers: { 'content-type': 'application/json' } },
    })).persist();
  const started = await startRelay({
    OTP_HMAC_SECRET: SECRET, TELNYX_API_KEY: API_KEY, TELNYX_FROM_NUMBER: FROM, OTP_DAILY_LIMIT: '25',
  }, { fetchMock: agent });
  mf = started.mf;
  db = started.db;
});

after(async () => { await mf.dispose(); });

test('strict NANP validation refuses malformed, 900 and 976 numbers', async () => {
  await reset();
  const invalid = ['+19005550100', '+19765550100', '+15149760100', '+1514555010', '15145550100',
    '+10155550100', '+1514555010a', '', '+15144110100', '+14115550100', '+15149110100'];
  for (const phone of invalid) {
    assert.equal(validNanp(phone), false, phone);
    const { response, body } = await direct(SEND, { phone });
    assert.equal(response.status, 400, phone);
    assert.equal(body.code, 'phone-invalid', phone);
  }
  assert.equal(validNanp('+15145550100'), true);
});

test('strict Origin, fetch metadata, method and content-type guards fail closed', async () => {
  await reset();
  const missing = await direct(SEND, { phone: '+15145550100' }, { origin: null });
  assert.equal(missing.response.status, 403);
  assert.equal(missing.body.code, 'origin-refused');
  const foreign = await direct(SEND, { phone: '+15145550100' }, { origin: 'https://evil.example' });
  assert.equal(foreign.response.status, 403);
  const crossSite = await direct(SEND, { phone: '+15145550100' }, { headers: { 'sec-fetch-site': 'cross-site' } });
  assert.equal(crossSite.response.status, 403);
  const sameSite = await direct(SEND, { phone: '+15145550100' }, { headers: { 'sec-fetch-site': 'same-site' } });
  assert.equal(sameSite.response.status, 403);
  const noType = await direct(SEND, { phone: '+15145550100' }, { contentType: null });
  assert.equal(noType.response.status, 400);
  assert.equal(noType.body.code, 'request-invalid');
  const get = await direct(SEND, undefined, { method: 'GET' });
  assert.equal(get.response.status, 405);
  assert.equal(get.response.headers.get('allow'), 'POST');
  const sameOrigin = await direct(SEND, { phone: '+15145550100' }, {
    headers: { 'sec-fetch-site': 'same-origin' }, fetchImpl: transport(),
  });
  assert.equal(sameOrigin.response.status, 200);
});

test('missing or malformed configuration fails closed before any provider call', async () => {
  await reset();
  const cases = [
    { OTP_HMAC_SECRET: '' }, { OTP_HMAC_SECRET: 'short-secret' }, { OTP_HMAC_SECRET: ' '.repeat(64) },
    { TELNYX_API_KEY: '' }, { TELNYX_API_KEY: 'not-a-telnyx-key' },
    { TELNYX_FROM_NUMBER: '' }, { TELNYX_FROM_NUMBER: '15145550199' }, { TELNYX_FROM_NUMBER: '+19005550199' },
  ];
  for (const overrides of cases) {
    const impl = transport();
    const { response, body } = await direct(SEND, { phone: '+15145550100' }, { overrides, fetchImpl: impl });
    assert.equal(response.status, 503, JSON.stringify(overrides));
    assert.equal(body.code, 'otp-unavailable', JSON.stringify(overrides));
    assert.equal(impl.calls.length, 0, JSON.stringify(overrides));
  }
  const verify = await direct(VERIFY, { phone: '+15145550100', code: '123456' }, { overrides: { OTP_HMAC_SECRET: '' } });
  assert.equal(verify.response.status, 503);
  assert.equal(verify.body.code, 'otp-unavailable');
});

test('send stores only hashes, uses one GSM-7 segment and returns no code or phone', async () => {
  await reset();
  const impl = transport();
  const phone = '+15145550101';
  const { response, body } = await direct(SEND, { phone }, { fetchImpl: impl });
  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal('code' in body, false);
  assert.equal('phone' in body, false);

  const payload = telnyxPayload(impl);
  assert.equal(payload.from, FROM);
  assert.equal(payload.to, phone);
  assert.match(payload.text, /^PharmaSoins : Votre code de verification est \d{6}\. Valide pendant 5 minutes\.$/);
  assert.ok(payload.text.length <= 160);
  assert.match(payload.text, /^[\x20-\x7E]+$/, 'strict GSM-7 ASCII');
  const code = codeFrom(impl);

  const rows = await db.prepare('SELECT * FROM otp_verifications').all();
  assert.equal(rows.results.length, 1);
  const row = rows.results[0];
  assert.equal(row.attempts, 0);
  assert.equal(row.expires_at - row.created_at, 300_000);
  assert.equal(row.phone_hash, phoneHash(phone));
  assert.equal(row.code_hash, hmac(`otp:code:${row.id}:${row.phone_hash}:${code}`));
  const stored = JSON.stringify(rows.results);
  assert.ok(!stored.includes(phone));
  assert.ok(!stored.includes(code));

  const buckets = await db.prepare('SELECT bucket FROM relay_rate_limits').all();
  assert.ok(buckets.results.length >= 4);
  assert.ok(buckets.results.every((entry) => entry.bucket.startsWith('otp:')));
  assert.ok(!JSON.stringify(buckets.results).includes(phone));
  assert.ok(!JSON.stringify(buckets.results).includes('203.0.113.9'));
});

test('verify accepts once, sets a scoped signed cookie and refuses replay', async () => {
  await reset();
  const impl = transport();
  const phone = '+15145550102';
  await direct(SEND, { phone }, { fetchImpl: impl });
  const code = codeFrom(impl);
  const now = BASE_NOW + 5_000;
  const verified = await direct(VERIFY, { phone, code }, { now, fetchImpl: impl });
  assert.equal(verified.response.status, 200);
  assert.equal(verified.body.verified, true);
  assert.equal('phone' in verified.body, false);
  assert.equal('code' in verified.body, false);
  const cookie = verified.response.headers.get('set-cookie');
  assert.match(cookie, /^ps_otp=/);
  assert.match(cookie, /Path=\/relay\/v1/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  assert.doesNotMatch(cookie, /Secure/, 'localhost omits Secure');
  const value = cookie.split(';')[0].slice('ps_otp='.length);
  const [payload, signature] = value.split('.');
  assert.match(signature, /^[a-f0-9]{64}$/);
  const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  assert.equal(decoded.purpose, 'otp');
  assert.equal(decoded.phone_hash, phoneHash(phone));
  assert.equal(decoded.exp, now + 600_000);
  assert.ok(!JSON.stringify(decoded).includes(phone));
  assert.equal(signature, hmac('otp:session:' + payload));
  assert.equal((await db.prepare('SELECT count(*) AS n FROM otp_verifications').first()).n, 0, 'single use deletes the row');

  const replay = await direct(VERIFY, { phone, code }, { now, fetchImpl: impl });
  assert.equal(replay.response.status, 400);
  assert.equal(replay.body.code, 'otp-invalid');
});

test('https origins add Secure to the OTP cookie', async () => {
  await reset();
  const impl = transport();
  const phone = '+15145550103';
  const overrides = { PUBLIC_ORIGIN: 'https://pharmasoins.ca', OTP_ALLOWED_PHONES: phone };
  await direct(SEND, { phone }, { overrides, origin: 'https://pharmasoins.ca', fetchImpl: impl });
  const code = codeFrom(impl);
  const verified = await direct(VERIFY, { phone, code }, { overrides, origin: 'https://pharmasoins.ca' });
  assert.match(verified.response.headers.get('set-cookie'), /; Secure/);
});

test('wrong, unknown, expired and locked-out codes share one uniform 400', async () => {
  await reset();
  const impl = transport();
  const phone = '+15145550104';
  await direct(SEND, { phone }, { fetchImpl: impl });
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const wrong = await direct(VERIFY, { phone, code: '000000' }, { fetchImpl: impl });
    assert.equal(wrong.response.status, 400);
    assert.deepEqual(wrong.body, { ok: false, code: 'otp-invalid' });
  }
  assert.equal((await db.prepare('SELECT count(*) AS n FROM otp_verifications').first()).n, 0, 'three failures delete the row');
  const locked = await direct(VERIFY, { phone, code: '000000' }, { fetchImpl: impl });
  assert.deepEqual(locked.body, { ok: false, code: 'otp-invalid' });
  const unknown = await direct(VERIFY, { phone: '+15145550105', code: '000000' }, { fetchImpl: impl });
  assert.equal(unknown.response.status, 400);
  assert.deepEqual(unknown.body, { ok: false, code: 'otp-invalid' });

  await reset();
  const expiring = transport();
  await direct(SEND, { phone }, { fetchImpl: expiring });
  const code = codeFrom(expiring);
  const expired = await direct(VERIFY, { phone, code }, { now: BASE_NOW + 300_001, fetchImpl: expiring });
  assert.equal(expired.response.status, 400);
  assert.deepEqual(expired.body, { ok: false, code: 'otp-invalid' });
  assert.equal((await db.prepare('SELECT count(*) AS n FROM otp_verifications').first()).n, 0);
});

test('parallel wrong guesses cannot race past three attempts', async () => {
  await reset();
  const impl = transport();
  const phone = '+15145550106';
  await direct(SEND, { phone }, { fetchImpl: impl });
  const results = await Promise.all(Array.from({ length: 6 }, () =>
    direct(VERIFY, { phone, code: '111111' }, { fetchImpl: impl })));
  assert.ok(results.every((entry) => entry.response.status === 400));
  assert.ok(results.every((entry) => entry.body.code === 'otp-invalid'));
  assert.equal((await db.prepare('SELECT count(*) AS n FROM otp_verifications').first()).n, 0);
});

test('parallel valid verifications mint exactly one ps_otp cookie', async () => {
  await reset();
  const impl = transport();
  const phone = '+15145550120';
  await direct(SEND, { phone }, { fetchImpl: impl });
  const code = codeFrom(impl);
  const results = await Promise.all(Array.from({ length: 3 }, () =>
    direct(VERIFY, { phone, code }, { fetchImpl: impl })));
  const statuses = results.map((entry) => entry.response.status).sort();
  assert.deepEqual(statuses, [200, 400, 400]);
  const winners = results.filter((entry) => entry.response.status === 200);
  assert.equal(winners.length, 1);
  assert.match(winners[0].response.headers.get('set-cookie'), /^ps_otp=/);
  assert.equal(winners[0].body.verified, true);
  assert.ok(results.filter((entry) => entry.response.status === 400)
    .every((entry) => entry.body.code === 'otp-invalid'));
});

test('public synthetic-only mode fails closed without an allowlist', async () => {
  await reset();
  const impl = transport();
  const origin = 'https://pharmasoins.ca';
  const overrides = { PUBLIC_ORIGIN: origin, OTP_ALLOWED_PHONES: '' };
  const blocked = await direct(SEND, { phone: '+15145550121' }, { overrides, origin, fetchImpl: impl });
  assert.equal(blocked.response.status, 503);
  assert.equal(blocked.body.code, 'otp-unavailable');
  assert.equal(impl.calls.length, 0);

  await reset();
  const allowed = await direct(SEND, { phone: '+15145550121' }, {
    overrides: { ...overrides, OTP_ALLOWED_PHONES: '+15145550121' }, origin, fetchImpl: impl,
  });
  assert.equal(allowed.response.status, 200);
});

test('IP throttling gates allowlist probing before phone or global counters', async () => {
  await reset();
  const impl = transport();
  const overrides = { OTP_ALLOWED_PHONES: '+15145559999' };
  const statuses = [];
  for (let index = 0; index < 11; index += 1) {
    const result = await direct(SEND, { phone: `+151455504${String(index).padStart(2, '0')}` }, { overrides, fetchImpl: impl });
    statuses.push(result.response.status);
  }
  assert.deepEqual(statuses.slice(0, 10), Array(10).fill(403));
  assert.equal(statuses[10], 429);
  assert.equal(impl.calls.length, 0, 'no Telnyx attempt');
  assert.equal((await db.prepare("SELECT count(*) AS n FROM relay_rate_limits WHERE bucket = 'otp:global:day'").first()).n, 0);
  assert.equal((await db.prepare("SELECT count(*) AS n FROM relay_rate_limits WHERE bucket LIKE 'otp:phone:%'").first()).n, 0);
});

test('a rolling-cooldown refusal spends no phone-minute or global budget', async () => {
  await reset();
  const impl = transport();
  const phone = '+15145550122';
  const boundary = Math.floor(BASE_NOW / MIN) * MIN + 59_900;
  assert.equal((await direct(SEND, { phone }, { now: boundary, fetchImpl: impl })).response.status, 200);
  assert.equal((await db.prepare("SELECT count FROM relay_rate_limits WHERE bucket = 'otp:global:day'").first()).count, 1);
  const blocked = await direct(SEND, { phone }, { now: boundary + 300, fetchImpl: impl });
  assert.equal(blocked.response.status, 429);
  assert.equal((await db.prepare("SELECT count FROM relay_rate_limits WHERE bucket = 'otp:global:day'").first()).count, 1);
  assert.equal((await db.prepare("SELECT count(*) AS n FROM relay_rate_limits WHERE bucket LIKE 'otp:phone:1m:%'").first()).n, 1);
  assert.equal((await db.prepare("SELECT count(*) AS n FROM relay_rate_limits WHERE bucket LIKE 'otp:phone:1h:%'").first()).n, 1);
});

test('the slash-normalized route and mixed-case content-type are accepted', async () => {
  await reset();
  const impl = transport();
  const trailing = await direct('/relay/v1/auth/otp/send/', { phone: '+15145550125' }, { fetchImpl: impl });
  assert.equal(trailing.response.status, 200);
  await reset();
  const mixed = await direct(SEND, { phone: '+15145550126' }, {
    contentType: 'Application/JSON; charset=UTF-8', fetchImpl: impl,
  });
  assert.equal(mixed.response.status, 200);
});

test('the 1/minute phone limit and the rolling 60-second cooldown persist after row deletion', async () => {
  await reset();
  const impl = transport();
  const phone = '+15145550107';
  await direct(SEND, { phone }, { fetchImpl: impl });
  const code = codeFrom(impl);
  for (let attempt = 0; attempt < 3; attempt += 1) await direct(VERIFY, { phone, code: '000000' }, { fetchImpl: impl });
  assert.equal((await db.prepare('SELECT count(*) AS n FROM otp_verifications').first()).n, 0);

  const blocked = await direct(SEND, { phone }, { now: BASE_NOW + 1_000, fetchImpl: impl });
  assert.equal(blocked.response.status, 429);
  assert.equal(blocked.body.code, 'rate-limited');
  const later = await direct(SEND, { phone }, { now: BASE_NOW + 61_000, fetchImpl: impl });
  assert.equal(later.response.status, 200);

  await reset();
  const boundary = Math.floor(BASE_NOW / MIN) * MIN + 59_900;
  await direct(SEND, { phone: '+15145550108' }, { now: boundary, fetchImpl: impl });
  const burst = await direct(SEND, { phone: '+15145550108' }, { now: boundary + 300, fetchImpl: impl });
  assert.equal(burst.response.status, 429, 'a new fixed minute cannot bypass the rolling cooldown');
});

test('the 5/hour phone and 10/hour IP limits hold', async () => {
  await reset();
  const impl = transport();
  const phone = '+15145550109';
  let at = BASE_NOW;
  for (let index = 0; index < 5; index += 1) {
    const sent = await direct(SEND, { phone }, { now: at, fetchImpl: impl });
    assert.equal(sent.response.status, 200, `send ${index + 1}`);
    at += 61_000;
  }
  const sixth = await direct(SEND, { phone }, { now: at, fetchImpl: impl });
  assert.equal(sixth.response.status, 429);

  await reset();
  let ipBlocked = null;
  for (let index = 0; index < 11; index += 1) {
    const result = await direct(SEND, { phone: `+151455502${String(index).padStart(2, '0')}` }, { fetchImpl: impl });
    if (index < 10) assert.equal(result.response.status, 200, `ip send ${index + 1}`);
    else ipBlocked = result;
  }
  assert.equal(ipBlocked.response.status, 429);
});

test('the global daily circuit breaker stops spend', async () => {
  await reset();
  const impl = transport();
  const overrides = { OTP_DAILY_LIMIT: '3' };
  for (let index = 0; index < 3; index += 1) {
    const sent = await direct(SEND, { phone: `+151455503${String(index).padStart(2, '0')}` }, { overrides, fetchImpl: impl });
    assert.equal(sent.response.status, 200);
  }
  const blocked = await direct(SEND, { phone: '+15145550399' }, { overrides, fetchImpl: impl });
  assert.equal(blocked.response.status, 429);
});

test('verify is capped per IP', async () => {
  await reset();
  const impl = transport();
  for (let index = 0; index < 10; index += 1) {
    const attempt = await direct(VERIFY, { phone: '+15145550400', code: '000000' }, { fetchImpl: impl });
    assert.equal(attempt.response.status, 400);
  }
  const blocked = await direct(VERIFY, { phone: '+15145550400', code: '000000' }, { fetchImpl: impl });
  assert.equal(blocked.response.status, 429);
  assert.equal(blocked.body.code, 'rate-limited');
});

test('Turnstile is verified before Telnyx when configured', async () => {
  await reset();
  const overrides = { TURNSTILE_SECRET_KEY: 'turnstile-secret' };
  const missing = transport();
  const without = await direct(SEND, { phone: '+15145550110' }, { overrides, fetchImpl: missing });
  assert.equal(without.response.status, 403);
  assert.equal(without.body.code, 'otp-challenge-failed');
  assert.equal(missing.calls.length, 0);

  const impl = transport();
  const withToken = await direct(SEND, { phone: '+15145550110', turnstileToken: 'token-1' }, { overrides, fetchImpl: impl });
  assert.equal(withToken.response.status, 200);
  const check = impl.calls.find((entry) => entry.url.includes('turnstile'));
  assert.ok(check);
  assert.match(String(check.init.body), /secret=turnstile-secret/);
  assert.match(String(check.init.body), /response=token-1/);
  assert.match(String(check.init.body), /remoteip=203\.0\.113\.9/);
  assert.ok(impl.calls.some((entry) => entry.url.includes('api.telnyx.com')));

  const refused = transport({ turnstile: { success: false, hostname: 'localhost', action: 'otp-send' } });
  const bad = await direct(SEND, { phone: '+15145550111', turnstileToken: 'token-2' }, { overrides, fetchImpl: refused });
  assert.equal(bad.response.status, 403);
  assert.ok(!refused.calls.some((entry) => entry.url.includes('api.telnyx.com')));

  const wrongHost = transport({ turnstile: { success: true, hostname: 'evil.example', action: 'otp-send' } });
  const hostRefused = await direct(SEND, { phone: '+15145550112', turnstileToken: 'token-3' }, { overrides, fetchImpl: wrongHost });
  assert.equal(hostRefused.response.status, 403);

  const down = async (url) => (String(url).includes('turnstile')
    ? new Response('down', { status: 500 }) : Response.json({ ok: true }));
  const unavailable = await direct(SEND, { phone: '+15145550113', turnstileToken: 'token-4' }, { overrides, fetchImpl: down });
  assert.equal(unavailable.response.status, 403);
  assert.equal(unavailable.body.code, 'otp-challenge-failed');
});

test('OTP_ALLOWED_PHONES accepts an E.164 or its HMAC and refuses everything else', async () => {
  await reset();
  const phone = '+15145550113';
  const refused = transport();
  const blocked = await direct(SEND, { phone }, {
    overrides: { OTP_ALLOWED_PHONES: '+15145559999' }, fetchImpl: refused,
  });
  assert.equal(blocked.response.status, 403);
  assert.equal(blocked.body.code, 'otp-not-allowed');
  assert.equal(refused.calls.length, 0);

  const e164 = transport();
  assert.equal((await direct(SEND, { phone }, { overrides: { OTP_ALLOWED_PHONES: phone }, fetchImpl: e164 })).response.status, 200);

  await reset();
  const hashed = transport();
  const byHash = await direct(SEND, { phone }, {
    overrides: { OTP_ALLOWED_PHONES: phoneHash(phone) }, fetchImpl: hashed,
  });
  assert.equal(byHash.response.status, 200);
});

test('the Pages function forwards sec-fetch-site and only the OTP cookie on OTP routes', async () => {
  const forwarded = [];
  const response = await pagesRelay({
    request: new Request(BASE + SEND, {
      method: 'POST',
      headers: {
        'content-type': 'application/json', origin: BASE, 'sec-fetch-site': 'same-origin',
        'cf-connecting-ip': '203.0.113.9', cookie: 'ps_demo=demo-value; ps_otp=otp-value; other=site',
      },
      body: JSON.stringify({ phone: '+15145550114' }),
    }),
    env: {
      PUBLIC_ORIGIN: BASE,
      RELAY: {
        fetch: async (req) => {
          forwarded.push(req);
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { 'content-type': 'application/json', 'set-cookie': 'ps_otp=abc; Path=/relay/v1' },
          });
        },
      },
    },
  });
  assert.equal(forwarded.length, 1);
  assert.equal(forwarded[0].headers.get('sec-fetch-site'), 'same-origin');
  assert.equal(forwarded[0].headers.get('cookie'), 'ps_otp=otp-value');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('set-cookie'), 'ps_otp=abc; Path=/relay/v1');
  assert.equal((await response.json()).ok, true);

  const directory = [];
  await pagesRelay({
    request: new Request(BASE + '/relay/v1/directory', {
      headers: { cookie: 'ps_demo=demo-value; ps_otp=otp-value', origin: BASE },
    }),
    env: {
      PUBLIC_ORIGIN: BASE,
      RELAY: { fetch: async (req) => { directory.push(req); return Response.json({ ok: true }); } },
    },
  });
  assert.equal(directory[0].headers.get('cookie'), 'ps_demo=demo-value');
  assert.equal(directory[0].headers.get('sec-fetch-site'), null);
});

test('the Worker route sends and verifies end to end with a mocked Telnyx transport', async () => {
  await reset();
  outbound.length = 0;
  const phone = '+15145550115';
  const sent = await mf.dispatchFetch(BASE + SEND, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE, 'sec-fetch-site': 'same-origin' },
    body: JSON.stringify({ phone }),
  });
  assert.equal(sent.status, 200);
  const sendBody = await sent.json();
  assert.equal(sendBody.ok, true);
  assert.equal('code' in sendBody, false);
  const call = outbound.find((entry) => entry.url.includes('api.telnyx.com'));
  assert.ok(call);
  // Swap in a known challenge so the router verification path is deterministic without reading the
  // streamed provider body. The direct handler tests cover the generated-code round trip.
  const key = phoneHash(phone);
  const id = 'router-known-challenge';
  const code = '426901';
  const now = Date.now();
  await db.prepare('DELETE FROM otp_verifications WHERE phone_hash = ?').bind(key).run();
  await db.prepare(`INSERT INTO otp_verifications (id, phone_hash, code_hash, expires_at, attempts, created_at)
    VALUES (?, ?, ?, ?, 0, ?)`).bind(id, key, hmac(`otp:code:${id}:${key}:${code}`), now + 300_000, now).run();

  const verified = await mf.dispatchFetch(BASE + VERIFY, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE, 'sec-fetch-site': 'same-origin' },
    body: JSON.stringify({ phone, code }),
  });
  assert.equal(verified.status, 200);
  assert.match(verified.headers.get('set-cookie'), /^ps_otp=/);
  assert.equal((await verified.json()).verified, true);

  const noOrigin = await mf.dispatchFetch(BASE + SEND, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ phone }),
  });
  assert.equal(noOrigin.status, 403);
});

test('a provider failure rolls back the challenge and returns a generic 503', async () => {
  await reset();
  const phone = '+15145550116';
  const throwing = async () => { throw new Error('provider down'); };
  const failed = await direct(SEND, { phone }, { fetchImpl: throwing });
  assert.equal(failed.response.status, 503);
  assert.equal(failed.body.code, 'otp-delivery-unavailable');
  assert.equal((await db.prepare('SELECT count(*) AS n FROM otp_verifications').first()).n, 0, 'the challenge is rolled back');
  assert.ok(!JSON.stringify(failed.body).includes(phone));

  await reset();
  const rejected = async () => Response.json({ errors: [{ detail: 'carrier refused' }] }, { status: 500 });
  const refused = await direct(SEND, { phone }, { fetchImpl: rejected });
  assert.equal(refused.response.status, 503);
  assert.equal(refused.body.code, 'otp-delivery-unavailable');
  assert.ok(!JSON.stringify(refused.body).includes('carrier'));
  assert.equal((await db.prepare('SELECT count(*) AS n FROM otp_verifications').first()).n, 0);
});

test('verification compares digests in constant time', async () => {
  const source = await readFile(new URL('../cloudflare/worker/otp.mjs', import.meta.url), 'utf8');
  assert.match(source, /constantTimeEqual\(digest, row\.code_hash\)/);
  assert.doesNotMatch(source, /digest === row\.code_hash/);
  assert.doesNotMatch(source, /console\.(log|error|warn)\(/);
});

test('expired challenges are cleaned by the request path and the scheduled cron', async () => {
  await reset();
  await db.prepare(`INSERT INTO otp_verifications (id, phone_hash, code_hash, expires_at, attempts, created_at)
    VALUES (?, ?, ?, ?, 0, ?)`).bind('expired-row', 'a'.repeat(64), 'b'.repeat(64), BASE_NOW - 1, BASE_NOW - 10_000).run();
  await otpCleanup(env(), BASE_NOW);
  assert.equal((await db.prepare('SELECT count(*) AS n FROM otp_verifications').first()).n, 0);

  await db.prepare(`INSERT INTO otp_verifications (id, phone_hash, code_hash, expires_at, attempts, created_at)
    VALUES (?, ?, ?, ?, 0, ?)`).bind('expired-cron', 'c'.repeat(64), 'd'.repeat(64), BASE_NOW - 1, BASE_NOW - 10_000).run();
  const waits = [];
  await workerEntry.scheduled({}, env(), { waitUntil: (promise) => waits.push(promise) });
  await Promise.all(waits);
  assert.equal((await db.prepare('SELECT count(*) AS n FROM otp_verifications').first()).n, 0);
});
