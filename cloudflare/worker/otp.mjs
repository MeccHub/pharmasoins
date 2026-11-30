// Telnyx SMS OTP for the central relay. These are browser endpoints that spend money, so every guard
// fails closed and no raw phone number, code or provider payload is stored, logged or returned.
//
// Storage: otp_verifications holds only HMAC-SHA256 digests. Rate limits live in relay_rate_limits
// with HMAC-hashed bucket keys; deleting a challenge on verify, lockout or expiry therefore cannot
// reset the 1-hour or daily counters.
import { clientKey, constantTimeEqual, hex, isObject, json, readJson } from './util.mjs';

const SEND_PATH = '/relay/v1/auth/otp/send';
const VERIFY_PATH = '/relay/v1/auth/otp/verify';
// Strict NANP E.164. Premium 900/976 area codes and 976 central-office codes are refused below.
const NANP = /^\+1[2-9]\d{2}[2-9]\d{6}$/;
const CODE = /^\d{6}$/;
const OTP_TTL_MS = 5 * 60_000;
const MAX_ATTEMPTS = 3;
const SESSION_TTL_MS = 10 * 60_000;
const CODE_RANGE = 4_294_000_000;
const encoder = new TextEncoder();

const message = (code) => `PharmaSoins : Votre code de verification est ${code}. Valide pendant 5 minutes.`;

export function publicOrigin(env) {
  return String(env.PUBLIC_ORIGIN || 'https://pharmasoins.ca').replace(/\/+$/, '');
}

export function validNanp(value) {
  if (typeof value !== 'string' || !NANP.test(value)) return false;
  const npa = value.slice(2, 5);
  const nxx = value.slice(5, 8);
  return npa !== '900' && npa !== '976' && nxx !== '900' && nxx !== '976';
}

function otpConfig(env) {
  const secret = typeof env.OTP_HMAC_SECRET === 'string' ? env.OTP_HMAC_SECRET : '';
  const key = typeof env.TELNYX_API_KEY === 'string' ? env.TELNYX_API_KEY.trim() : '';
  const from = typeof env.TELNYX_FROM_NUMBER === 'string' ? env.TELNYX_FROM_NUMBER.trim() : '';
  if (secret.length < 32) return null;
  if (!/^KEY[A-Za-z0-9_-]{16,}$/.test(key)) return null;
  if (!validNanp(from)) return null;
  return { secret, key, from };
}

async function hmac(secret, value) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, encoder.encode(value)));
}

const phoneHashFor = (secret, phone) => hmac(secret, 'otp:phone:' + phone);
const phoneKeyFor = async (secret, phoneHash) => hmac(secret, 'otp:phone-key:' + phoneHash);
const ipKeyFor = (secret, request) => hmac(secret, 'otp:ip:' + clientKey(request));
const codeHashFor = (secret, id, phoneHash, code) => hmac(secret, `otp:code:${id}:${phoneHash}:${code}`);

function dailyLimit(env) {
  const parsed = Number(env.OTP_DAILY_LIMIT);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 1000 ? parsed : 25;
}

function requestGuard(request, env) {
  if (request.method !== 'POST') return json(405, { ok: false, code: 'method-not-allowed' }, { allow: 'POST' });
  // This is stricter than originAllowed(): these endpoints never accept a missing Origin.
  if (request.headers.get('origin') !== publicOrigin(env)) return json(403, { ok: false, code: 'origin-refused' });
  const site = request.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin') return json(403, { ok: false, code: 'origin-refused' });
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') {
    return json(400, { ok: false, code: 'request-invalid' });
  }
  return null;
}

async function bodyOf(request) {
  try {
    const body = await readJson(request, 2048);
    return isObject(body) ? body : null;
  } catch {
    return null;
  }
}

function unbiasedCode() {
  for (let attempt = 0; attempt < 64; attempt += 1) {
    const value = crypto.getRandomValues(new Uint32Array(1))[0];
    if (value < CODE_RANGE) return String(value % 1_000_000).padStart(6, '0');
  }
  throw new Error('otp-code-generation-failed');
}

// Atomic fixed-window counter; a broken limiter must never let a paid send through.
async function bump(env, bucket, cap, windowMs, now) {
  const windowStart = Math.floor(now / windowMs) * windowMs;
  try {
    const row = await env.DB.prepare(`INSERT INTO relay_rate_limits (bucket, window_start, count) VALUES (?, ?, 1)
      ON CONFLICT(bucket, window_start) DO UPDATE SET count = count + 1 RETURNING count`)
      .bind(bucket, windowStart).first();
    return Number(row?.count ?? 0) > cap;
  } catch {
    return true;
  }
}

async function allowedPhone(env, phone, phoneHash) {
  const entries = String(env.OTP_ALLOWED_PHONES ?? '').split(',').map((entry) => entry.trim()).filter(Boolean);
  if (!entries.length) return true;
  return entries.some((entry) => entry === phone || constantTimeEqual(entry.toLowerCase(), phoneHash));
}

async function turnstileOk(env, body, fetchImpl) {
  const secret = typeof env.TURNSTILE_SECRET_KEY === 'string' ? env.TURNSTILE_SECRET_KEY.trim() : '';
  if (!secret) return true;
  if (typeof body.turnstileToken !== 'string' || !body.turnstileToken) return false;
  const hostname = typeof env.TURNSTILE_HOSTNAME === 'string' && env.TURNSTILE_HOSTNAME.trim()
    ? env.TURNSTILE_HOSTNAME.trim() : new URL(publicOrigin(env)).hostname;
  const action = typeof env.TURNSTILE_ACTION === 'string' && env.TURNSTILE_ACTION.trim()
    ? env.TURNSTILE_ACTION.trim() : 'otp-send';
  try {
    const response = await fetchImpl('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ secret, response: body.turnstileToken }),
    });
    const result = await response.json();
    return result?.success === true && result.hostname === hostname && result.action === action;
  } catch {
    return false;
  }
}

async function deliver(env, config, phone, code, fetchImpl) {
  try {
    const response = await fetchImpl('https://api.telnyx.com/v2/messages', {
      method: 'POST',
      headers: { authorization: `Bearer ${config.key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: config.from, to: phone, text: message(code) }),
    });
    // Never read or echo the provider payload; success is the only signal we need.
    return response.ok === true;
  } catch {
    return false;
  }
}

export async function otpCleanup(env, now = Date.now()) {
  try {
    await env.DB.prepare('DELETE FROM otp_verifications WHERE expires_at <= ?').bind(now).run();
  } catch { /* a missing table or transient D1 error must not break the cron */ }
}

function rateLimited() {
  return json(429, { ok: false, code: 'rate-limited' });
}

function invalid() {
  return json(400, { ok: false, code: 'otp-invalid' });
}

async function sendOtp(request, env, now, fetchImpl) {
  const config = otpConfig(env);
  if (!config) return json(503, { ok: false, code: 'otp-unavailable' });
  const body = await bodyOf(request);
  if (!body || typeof body.phone !== 'string') return json(400, { ok: false, code: 'request-invalid' });
  const phone = body.phone.trim();
  if (!validNanp(phone)) return json(400, { ok: false, code: 'phone-invalid' });
  const phoneHash = await phoneHashFor(config.secret, phone);
  if (!(await allowedPhone(env, phone, phoneHash))) {
    return json(403, { ok: false, code: 'otp-not-allowed' });
  }
  if (!(await turnstileOk(env, body, fetchImpl))) {
    return json(403, { ok: false, code: 'otp-challenge-failed' });
  }
  await otpCleanup(env, now);
  const phoneKey = await phoneKeyFor(config.secret, phoneHash);
  const ipKey = await ipKeyFor(config.secret, request);
  if (await bump(env, `otp:phone:1m:${phoneKey}`, 1, 60_000, now)) return rateLimited();
  if (await bump(env, `otp:phone:1h:${phoneKey}`, 5, 3_600_000, now)) return rateLimited();
  if (await bump(env, `otp:ip:1h:${ipKey}`, 10, 3_600_000, now)) return rateLimited();
  if (await bump(env, 'otp:global:day', dailyLimit(env), 86_400_000, now)) return rateLimited();
  // A true rolling cooldown, so two fixed-minute windows cannot send two SMS seconds apart.
  const recent = await env.DB.prepare(`SELECT id FROM otp_verifications
    WHERE phone_hash = ? AND expires_at > ? AND created_at > ? LIMIT 1`)
    .bind(phoneHash, now, now - 60_000).first();
  if (recent) return rateLimited();
  // One live challenge per phone.
  await env.DB.prepare('DELETE FROM otp_verifications WHERE phone_hash = ?').bind(phoneHash).run();
  const id = hex(crypto.getRandomValues(new Uint8Array(16)));
  const code = unbiasedCode();
  const expiresAt = now + OTP_TTL_MS;
  const codeHash = await codeHashFor(config.secret, id, phoneHash, code);
  try {
    await env.DB.prepare(`INSERT INTO otp_verifications
      (id, phone_hash, code_hash, expires_at, attempts, created_at) VALUES (?, ?, ?, ?, 0, ?)`)
      .bind(id, phoneHash, codeHash, expiresAt, now).run();
  } catch {
    return json(503, { ok: false, code: 'otp-unavailable' });
  }
  if (!(await deliver(env, config, phone, code, fetchImpl))) {
    await env.DB.prepare('DELETE FROM otp_verifications WHERE id = ?').bind(id).run().catch(() => {});
    return json(503, { ok: false, code: 'otp-delivery-unavailable' });
  }
  return json(200, { ok: true, expiresAt });
}

function b64url(value) {
  return btoa(value).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function sessionResponse(env, secret, phoneHash, now) {
  const exp = now + SESSION_TTL_MS;
  const payload = b64url(JSON.stringify({
    jti: hex(crypto.getRandomValues(new Uint8Array(16))), purpose: 'otp', phone_hash: phoneHash, exp,
  }));
  const signature = await hmac(secret, 'otp:session:' + payload);
  const origin = publicOrigin(env);
  const local = origin === 'http://127.0.0.1' || origin === 'http://localhost';
  return json(200, { ok: true, verified: true, expiresAt: exp }, {
    'set-cookie': `ps_otp=${payload}.${signature}; Path=/relay/v1; HttpOnly; SameSite=Strict${local ? '' : '; Secure'}; Max-Age=${SESSION_TTL_MS / 1000}`,
  });
}

async function verifyOtp(request, env, now, fetchImpl) {
  const config = otpConfig(env);
  if (!config) return json(503, { ok: false, code: 'otp-unavailable' });
  const body = await bodyOf(request);
  if (!body || typeof body.phone !== 'string' || typeof body.code !== 'string') return invalid();
  const phone = body.phone.trim();
  if (!validNanp(phone) || !CODE.test(body.code)) return invalid();
  const phoneHash = await phoneHashFor(config.secret, phone);
  const ipKey = await ipKeyFor(config.secret, request);
  await otpCleanup(env, now);
  if (await bump(env, `otp:verify:15m:${ipKey}`, 10, 15 * 60_000, now)) return rateLimited();
  // The increment and the three-try ceiling are one statement, so parallel requests cannot race past it.
  const row = await env.DB.prepare(`UPDATE otp_verifications SET attempts = attempts + 1
    WHERE id = (SELECT id FROM otp_verifications WHERE phone_hash = ? AND expires_at > ?
      ORDER BY created_at DESC LIMIT 1)
      AND expires_at > ? AND attempts < ?
    RETURNING id, attempts, code_hash`)
    .bind(phoneHash, now, now, MAX_ATTEMPTS).first();
  if (!row) return invalid();
  const digest = await codeHashFor(config.secret, row.id, phoneHash, body.code);
  const matched = constantTimeEqual(digest, row.code_hash);
  if (matched) {
    await env.DB.prepare('DELETE FROM otp_verifications WHERE id = ?').bind(row.id).run();
    return sessionResponse(env, config.secret, phoneHash, now);
  }
  if (row.attempts >= MAX_ATTEMPTS) {
    await env.DB.prepare('DELETE FROM otp_verifications WHERE id = ?').bind(row.id).run();
  }
  return invalid();
}

export async function handleOtp(request, env, url = new URL(request.url), now = Date.now(), fetchImpl = fetch) {
  const blocked = requestGuard(request, env);
  if (blocked) return blocked;
  if (url.pathname === SEND_PATH) return sendOtp(request, env, now, fetchImpl);
  if (url.pathname === VERIFY_PATH) return verifyOtp(request, env, now, fetchImpl);
  return json(404, { ok: false, code: 'not-found' });
}

export function otpRoute(path) {
  return path === SEND_PATH || path === VERIFY_PATH;
}
