import { createHash, timingSafeEqual } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import express from 'express';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { termsVersion } from '../cloudflare/worker/terms.mjs';
import { createHandoffService, mountPatientHandoff } from '../relay/patient-handoff.mjs';
import { HANDOFF_LOCALES } from '../site/handoff-copy.js';

const host = 'founder.pharmasoins.ca';
const origin = `https://${host}`;
export const founderDeadline = Date.parse('2026-12-04T04:59:00Z');
const site = fileURLToPath(new URL('../site/', import.meta.url));
const assets = [
  'preparation.html', 'remise.html', 'tableau.html', 'demandes.html', 'intake.css',
  'remise.css', 'theme.js', 'preparation.js', 'remise.js', 'tableau.js', 'demandes.js', 'handoff-copy.js',
];
const writes = new Set([
  'requests', 'status', 'patient', 'revoke', 'replace', 'session', 'professional',
  'terms', 'attach', 'pharmacy-form', 'staff-fixture', 'dashboard', 'dashboard/open',
  'dashboard/state', 'dashboard/settings',
].map((name) => `/relay/v1/handoff/${name}`));
const fixture = Object.freeze({ name: 'Camille Exemple', phone: '514-555-0101' });
const digest = (value) => createHash('sha256').update(value).digest();
const json = (res, status, body, headers = {}) => res.set(headers).status(status).json(body);

export function createHostedDashboard({ enabled, issuer, audience, email, passphrase, now = Date.now, keys } = {}) {
  if (enabled !== '1' || now() >= founderDeadline) throw new Error('hosted-founder-disabled-or-expired');
  if (!/^https:\/\/[a-z0-9][a-z0-9-]*\.cloudflareaccess\.com$/.test(issuer)
    || !/^[a-f0-9]{64}$/.test(audience)
    || !/^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email)
    || typeof passphrase !== 'string' || passphrase.length < 16 || passphrase.length > 128
    || /[\u0000-\u001f\u007f]/.test(passphrase)) throw new Error('hosted-founder-invalid-configuration');
  const verifyKey = keys ?? createRemoteJWKSet(new URL('/cdn-cgi/access/certs', issuer));
  const expected = digest(`Basic ${Buffer.from(`founder:${passphrase}`).toString('base64')}`);
  const app = express();
  app.disable('x-powered-by');
  app.disable('etag');
  const service = createHandoffService({ now });
  let minute = -1;
  const counts = new Map();
  function limited(_req, res, bucket, limit) {
    const current = Math.floor(now() / 60_000);
    if (current !== minute) {
      counts.clear();
      minute = current;
    }
    const count = (counts.get(bucket) ?? 0) + 1;
    counts.set(bucket, count);
    if (count <= limit) return false;
    json(res, 429, { ok: false, code: 'rate-limited' });
    return true;
  }

  app.use(async (req, res, next) => {
    res.set({
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
      'x-robots-tag': 'noindex, nofollow',
      'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    });
    if (now() >= founderDeadline || req.socket.remoteAddress !== '127.0.0.1'
      || req.socket.localAddress !== '127.0.0.1' || req.get('host') !== host
      || req.get('x-forwarded-proto') !== 'https') return res.sendStatus(404);
    const read = req.method === 'GET' || req.method === 'HEAD';
    if (!read && (req.method !== 'POST' || req.get('origin') !== origin)) return res.sendStatus(403);
    if (!read && !writes.has(req.path)) return res.sendStatus(404);
    const assertion = req.get('cf-access-jwt-assertion');
    if (!assertion || assertion.length > 8192) return res.sendStatus(403);
    try {
      const { payload } = await jwtVerify(assertion, verifyKey, {
        algorithms: ['RS256'], issuer, audience, currentDate: new Date(now()),
        requiredClaims: ['exp', 'iat', 'sub', 'email'],
      });
      if (payload.email !== email || payload.type !== 'app') return res.sendStatus(403);
    } catch {
      return res.sendStatus(403);
    }
    if (now() >= founderDeadline) return res.sendStatus(404);
    if (!timingSafeEqual(expected, digest(req.get('authorization') || ''))) {
      if (limited(req, res, 'app-auth', 12)) return;
      res.set('www-authenticate', 'Basic realm="PharmaSoins founder test", charset="UTF-8"');
      return res.sendStatus(401);
    }
    next();
  });

  app.get('/', (_req, res) => res.redirect(302, '/preparation.html'));
  for (const asset of assets) {
    app.get(`/${asset}`, (_req, res) => res.sendFile(asset, { root: site, cacheControl: false, lastModified: false }));
  }
  app.get('/relay/v1/client-config', (_req, res) => json(res, 200, {
    ok: true, termsVersion: termsVersion(), patientHandoff: true, pharmacyDashboard: true,
    founderDashboard: true, hostedFixture: fixture,
  }));

  const router = express.Router();
  const body = express.json({ limit: 4096, strict: true });
  const invalid = (res) => json(res, 400, { ok: false, code: 'fixture-input-required' });
  router.post('/handoff/requests', body, (req, res, next) => {
    const input = req.body;
    const allowed = ['name', 'phone', 'contact', 'reason', 'email', 'consent', 'locale'];
    if (input?.name !== fixture.name || input.phone !== fixture.phone || input.contact !== 'phone'
      || input.email !== '' || !HANDOFF_LOCALES.includes(input.locale)
      || Object.keys(input).some((key) => !allowed.includes(key))) return invalid(res);
    next();
  });
  router.post('/handoff/dashboard/settings', body, (req, res, next) => {
    if (!req.body || Object.keys(req.body).length !== 0) return invalid(res);
    next();
  });
  mountPatientHandoff(router, {
    enabled: true, dashboard: true, founder: true, secureCookies: true, service, origin,
    termsVersion, json, limited,
  });
  app.use('/relay/v1', router);
  app.use((_req, res) => res.sendStatus(404));
  app.use((error, _req, res, _next) => json(res, error.type === 'entity.too.large' ? 413 : 400, {
    ok: false, code: 'request-invalid',
  }));
  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const passphrase = process.env.PHARMASOINS_FOUNDER_PASSPHRASE;
  delete process.env.PHARMASOINS_FOUNDER_PASSPHRASE;
  try {
    const app = createHostedDashboard({
      enabled: process.env.PHARMASOINS_HOSTED_FOUNDER,
      issuer: process.env.PHARMASOINS_ACCESS_ISSUER,
      audience: process.env.PHARMASOINS_ACCESS_AUDIENCE,
      email: process.env.PHARMASOINS_ACCESS_EMAIL,
      passphrase,
    });
    const server = app.listen(27977, '127.0.0.1', () => console.log('Founder test origin ready.'));
    const stop = () => {
      server.close(() => process.exit(0));
      server.closeAllConnections();
    };
    setTimeout(stop, founderDeadline - Date.now()).unref();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  } catch {
    console.error('Founder test origin could not start.');
    process.exitCode = 1;
  }
}
