// Patient-created handoff for a fictional local relay. The QR and the page address carry only a
// random reference. The form, name, phone and email stay in this process, behind a separate patient
// proof or a verified pharmacy attachment. This module does not send mail, place calls, or open a
// public deployment.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import express from 'express';
import { qrMatrix } from '../clinical/qr.mjs';

export const HANDOFF_REASONS = Object.freeze([
  'symptoms', 'prevention', 'chronic-followup', 'renewal',
  'adverse-effect', 'administration', 'other', 'unknown',
]);
export const HANDOFF_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const EMAIL_LINK_MS = 15 * 60 * 1000;
export const DASHBOARD_STATES = Object.freeze(['received', 'callback', 'done', 'cancelled', 'unreachable']);
export const DASHBOARD_NEXT = Object.freeze({
  received: 'Ouvrir le formulaire',
  callback: 'Faire le rappel',
  done: 'Consulter la demande terminée',
  cancelled: 'Aucune action ouverte',
  unreachable: 'Réessayer le contact',
});
// Isolated fictional staff. Verification is this table, not a phone match or a one-time code.
export const DASHBOARD_FIXTURES = Object.freeze([
  Object.freeze({ staffId: 'fx-staff-nord', pharmacyId: 'fx-pharm-nord', pharmacyName: 'Pharmacie Fictive Nord', role: 'owner', verified: true }),
  Object.freeze({ staffId: 'fx-staff-nord-membre', pharmacyId: 'fx-pharm-nord', pharmacyName: 'Pharmacie Fictive Nord', role: 'member', verified: true }),
  Object.freeze({ staffId: 'fx-staff-sud', pharmacyId: 'fx-pharm-sud', pharmacyName: 'Pharmacie Fictive Sud', role: 'owner', verified: true }),
  Object.freeze({ staffId: 'fx-staff-ferme', pharmacyId: 'fx-pharm-ferme', pharmacyName: 'Pharmacie Fictive Fermée', role: 'owner', verified: false }),
]);
const REF_RE = /^[A-Za-z0-9_-]{43}$/;
const EMAIL_RE = /^[^\s@]{1,40}@[^\s@]{1,40}\.[^\s@]{1,20}$/;
const OPTIONAL_KEYS = ['birthDate', 'ramq', 'existingFile', 'note'];

const sha256 = (value) => createHash('sha256').update(value).digest();
const hex = (buf) => Buffer.from(buf).toString('hex');
const same = (a, b) => a.length === b.length && timingSafeEqual(a, b);
const clean = (value, max) => {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > max || /[\u0000-\u001f\u007f]/.test(text)) return '';
  return text;
};

export function handoffUrl(origin, ref) {
  const base = String(origin ?? '').replace(/\/+$/, '');
  if (!/^https?:\/\/[^/]+$/.test(base) || !REF_RE.test(ref)) throw new Error('handoff-url-invalid');
  return `${base}/remise.html?r=${ref}`;
}

function withoutForm(body) {
  return { ...body, form: null };
}

export function createHandoffService({ now = () => Date.now(), logger = () => {} } = {}) {
  const rows = new Map();
  const sessions = new Map();
  const patientSessions = new Map();
  const emailLinks = new Map();
  const settings = new Map();
  const outbox = [];

  function log(event, refHash) {
    logger(event, { ref: hex(refHash).slice(0, 8) });
  }

  function accessFor(pharmacyId) {
    if (!settings.has(pharmacyId)) settings.set(pharmacyId, { memberCanAttach: true, displayNote: '' });
    return settings.get(pharmacyId);
  }

  function readSession(token) {
    if (typeof token !== 'string' || !REF_RE.test(token)) return null;
    return sessions.get(hex(sha256(token))) ?? null;
  }

  function requireFixture(token) {
    const session = readSession(token);
    if (!session?.fixture) return { error: { status: 403, body: withoutForm({ ok: false, code: 'fixture-required' }) } };
    if (!session.verified) return { error: { status: 403, body: withoutForm({ ok: false, code: 'unverified' }) } };
    return { session };
  }

  function committedOf(row) {
    if (row.committed && DASHBOARD_STATES.includes(row.committed.state)) return row.committed;
    return { state: 'received', updatedAt: row.attached.at };
  }

  function locate(ref) {
    if (typeof ref !== 'string' || !REF_RE.test(ref)) return null;
    const refHash = sha256(ref);
    return { refHash, row: rows.get(hex(refHash)) ?? null };
  }

  function phase(row, at) {
    if (!row) return 'invalid';
    if (row.revokedAt) return 'revoked';
    if (row.attached) return 'attached';
    if (row.expiresAt <= at) return 'expired';
    return 'open';
  }

  function guard(ref) {
    const found = locate(ref);
    if (!found) return { error: { status: 400, body: withoutForm({ ok: false, code: 'invalid' }) } };
    const state = phase(found.row, now());
    if (!found.row || state === 'invalid') {
      return { error: { status: 404, body: withoutForm({ ok: false, code: 'invalid' }) } };
    }
    return { ...found, state };
  }

  function proofMatches(row, proof) {
    if (typeof proof !== 'string' || !REF_RE.test(proof)) return false;
    return same(sha256(proof), row.proofHash);
  }

  function noPatientAccess() {
    return { status: 403, body: withoutForm({ ok: false, code: 'patient-access-required' }) };
  }

  function lineFor(row, state) {
    const contactAttempts = 0;
    if (state === 'revoked') return { state: 'cancelled', updatedAt: row.revokedAt, contactAttempts };
    if (state === 'attached') {
      const committed = row.committed;
      if (committed && DASHBOARD_STATES.includes(committed.state)) {
        return { state: committed.state, updatedAt: committed.updatedAt, contactAttempts };
      }
      return { state: 'received', updatedAt: row.attached.at, contactAttempts };
    }
    if (state === 'open') return { state: 'prepared', updatedAt: row.createdAt, contactAttempts };
    return { state: 'expired', updatedAt: row.expiresAt, contactAttempts };
  }

  function remember(sessionToken, ref) {
    let token = typeof sessionToken === 'string' && REF_RE.test(sessionToken) ? sessionToken : '';
    if (!token || !patientSessions.has(token)) token = randomBytes(32).toString('base64url');
    const session = patientSessions.get(token) || { refs: new Set() };
    session.refs.add(ref);
    patientSessions.set(token, session);
    return token;
  }

  function sessionOwns(sessionToken, ref) {
    if (typeof sessionToken !== 'string' || !REF_RE.test(sessionToken)) return false;
    return Boolean(patientSessions.get(sessionToken)?.refs.has(ref));
  }

  return {
    create(input, sessionToken) {
      const body = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
      const allowed = new Set(['name', 'reason', 'contact', 'phone', 'email', 'consent', 'locale', 'pharmacyId', ...OPTIONAL_KEYS]);
      if (Object.keys(body).some((key) => !allowed.has(key))) {
        return { status: 400, body: withoutForm({ ok: false, code: 'request-invalid' }) };
      }
      if (body.consent !== true) return { status: 400, body: withoutForm({ ok: false, code: 'consent-required' }) };
      const name = clean(body.name, 80);
      const reason = HANDOFF_REASONS.includes(body.reason) ? body.reason : '';
      const contact = body.contact === 'phone' || body.contact === 'email' ? body.contact : '';
      if (!name || !reason || !contact) return { status: 400, body: withoutForm({ ok: false, code: 'field-required' }) };
      const phone = contact === 'phone' ? String(body.phone ?? '').replace(/\D/g, '') : '';
      const email = contact === 'email' ? clean(body.email, 80) : '';
      if (contact === 'phone' && !/^\d{10}$/.test(phone)) return { status: 400, body: withoutForm({ ok: false, code: 'field-required' }) };
      if (contact === 'email' && !EMAIL_RE.test(email)) return { status: 400, body: withoutForm({ ok: false, code: 'field-required' }) };
      if (contact === 'phone' && clean(body.email, 80)) return { status: 400, body: withoutForm({ ok: false, code: 'request-invalid' }) };
      if (contact === 'email' && String(body.phone ?? '').replace(/\D/g, '')) {
        return { status: 400, body: withoutForm({ ok: false, code: 'request-invalid' }) };
      }
      const optional = {};
      for (const key of OPTIONAL_KEYS) {
        if (body[key] == null || body[key] === '') continue;
        const value = clean(body[key], 120);
        if (!value) return { status: 400, body: withoutForm({ ok: false, code: 'request-invalid' }) };
        optional[key] = value;
      }
      const locale = clean(body.locale, 12) || 'fr';
      const ref = randomBytes(32).toString('base64url');
      const patientProof = randomBytes(32).toString('base64url');
      const refHash = sha256(ref);
      const at = now();
      rows.set(hex(refHash), {
        ref,
        proofHash: sha256(patientProof),
        createdAt: at,
        expiresAt: at + HANDOFF_TTL_MS,
        revokedAt: null,
        form: { name, reason, contact, phone: phone || null, email: email || null, locale, optional },
        attached: null,
        committed: null,
      });
      log('handoff-created', refHash);
      return {
        status: 201,
        sessionToken: remember(sessionToken, ref),
        body: {
          ok: true, code: 'open', ref, patientProof, expiresAt: at + HANDOFF_TTL_MS, form: null,
          status: { state: 'prepared', updatedAt: at, contactAttempts: 0 },
        },
      };
    },

    status(ref) {
      const found = locate(ref);
      if (!found?.row) return { status: 404, body: withoutForm({ ok: false, code: 'invalid', options: [] }) };
      const state = phase(found.row, now());
      if (found.row) log(`handoff-status-${state}`, found.refHash);
      const closed = state === 'revoked' || state === 'expired';
      return {
        status: closed ? 410 : 200,
        body: withoutForm({
          ok: true, code: state, options: closed ? [] : ['patient', 'pharmacy'],
        }),
      };
    },

    patient(ref, proof, sessionToken) {
      const found = guard(ref);
      if (found.error) return found.error;
      if (!proofMatches(found.row, proof) && !sessionOwns(sessionToken, ref)) return noPatientAccess();
      const status = lineFor(found.row, found.state);
      if (found.state !== 'open' && found.state !== 'attached') {
        return { status: 410, body: withoutForm({ ok: false, code: found.state, status }) };
      }
      const attached = found.row.attached
        ? { pharmacyName: found.row.attached.pharmacyName, at: found.row.attached.at }
        : null;
      log('handoff-patient-open', found.refHash);
      return {
        status: 200,
        body: { ok: true, code: found.state, form: { ...found.row.form }, attached, status },
      };
    },

    revoke(ref, proof) {
      const found = guard(ref);
      if (found.error) return found.error;
      if (!proofMatches(found.row, proof)) return noPatientAccess();
      if (found.state !== 'open') {
        return { status: 409, body: withoutForm({ ok: false, code: found.state === 'attached' ? 'already-attached' : found.state }) };
      }
      found.row.revokedAt = now();
      log('handoff-revoked', found.refHash);
      return { status: 200, body: withoutForm({ ok: true, code: 'revoked' }) };
    },

    replace(ref, proof, sessionToken) {
      const found = guard(ref);
      if (found.error) return found.error;
      if (!proofMatches(found.row, proof)) return noPatientAccess();
      if (found.state !== 'open') {
        return { status: 409, body: withoutForm({ ok: false, code: found.state === 'attached' ? 'already-attached' : found.state }) };
      }
      const nextRef = randomBytes(32).toString('base64url');
      const nextProof = randomBytes(32).toString('base64url');
      const nextHash = sha256(nextRef);
      found.row.revokedAt = now();
      rows.set(hex(nextHash), {
        ref: nextRef,
        proofHash: sha256(nextProof),
        createdAt: now(),
        expiresAt: found.row.expiresAt,
        revokedAt: null,
        form: structuredClone(found.row.form),
        attached: null,
        committed: null,
      });
      log('handoff-replaced', found.refHash);
      const bound = sessionOwns(sessionToken, ref) || proofMatches(found.row, proof)
        ? remember(sessionToken, nextRef)
        : '';
      return {
        status: 201,
        sessionToken: bound,
        body: { ok: true, code: 'open', ref: nextRef, patientProof: nextProof, form: null },
      };
    },

    emailLink(ref, proof, confirm, origin) {
      const found = guard(ref);
      if (found.error) return found.error;
      if (!proofMatches(found.row, proof)) return noPatientAccess();
      if (confirm !== true) return { status: 400, body: withoutForm({ ok: false, code: 'confirm-required' }) };
      if (found.state !== 'open' && found.state !== 'attached') {
        return { status: 409, body: withoutForm({ ok: false, code: found.state }) };
      }
      const email = found.row.form.email;
      if (found.row.form.contact !== 'email' || !email) {
        return { status: 400, body: withoutForm({ ok: false, code: 'email-unavailable' }) };
      }
      const token = randomBytes(32).toString('base64url');
      emailLinks.set(hex(sha256(token)), { ref, expiresAt: now() + EMAIL_LINK_MS, usedAt: null });
      const text = `${handoffUrl(origin, ref)}&e=${token}`;
      outbox.push({ to: email, text });
      log('handoff-email-link', found.refHash);
      return {
        status: 201,
        body: { ok: true, code: 'link-prepared', form: null, delivery: { to: email, text } },
      };
    },

    redeemEmail(ref, token, sessionToken) {
      const found = guard(ref);
      if (found.error) return found.error;
      if (typeof token !== 'string' || !REF_RE.test(token)) return noPatientAccess();
      const saved = emailLinks.get(hex(sha256(token)));
      if (!saved || saved.ref !== ref) return noPatientAccess();
      if (saved.usedAt) return { status: 409, body: withoutForm({ ok: false, code: 'email-replayed' }) };
      if (saved.expiresAt <= now()) return { status: 410, body: withoutForm({ ok: false, code: 'expired' }) };
      saved.usedAt = now();
      log('handoff-email-redeemed', found.refHash);
      return {
        status: 200,
        sessionToken: remember(sessionToken, ref),
        body: withoutForm({ ok: true, code: 'session' }),
      };
    },

    sessionList(sessionToken) {
      const session = typeof sessionToken === 'string' ? patientSessions.get(sessionToken) : null;
      if (!session) return { status: 403, body: { ok: false, code: 'patient-access-required', requests: [], form: null } };
      const requests = [];
      for (const ref of session.refs) {
        const found = guard(ref);
        if (found.error || !found.row) continue;
        requests.push({ ref, status: lineFor(found.row, found.state), form: null });
      }
      return { status: 200, body: { ok: true, requests, form: null } };
    },

    outbox() {
      return outbox.map((item) => ({ ...item }));
    },

    professional() {
      return { status: 200, body: withoutForm({ ok: true, code: 'sign-in', next: 'sign-in' }) };
    },

    syntheticSession({ pharmacyId, pharmacy, token = randomBytes(32).toString('base64url') }) {
      const id = typeof pharmacyId === 'string' && /^[a-z0-9][a-z0-9-]{0,62}$/.test(pharmacyId) ? pharmacyId : '';
      const inDirectory = Boolean(pharmacy && pharmacy.id === id);
      const verified = inDirectory && pharmacy.active === true && Boolean(pharmacy.verifiedAt);
      const session = {
        pharmacyId: inDirectory ? id : '',
        pharmacyName: inDirectory ? String(pharmacy.name || '') : '',
        inDirectory,
        verified,
        termsAccepted: false,
      };
      sessions.set(hex(sha256(token)), session);
      return {
        status: 201,
        token,
        body: withoutForm({
          ok: true,
          code: verified ? 'verified' : (inDirectory ? 'unverified' : 'pharmacy-not-listed'),
          pharmacyName: verified ? session.pharmacyName : null,
        }),
      };
    },

    session(token) {
      return readSession(token);
    },

    staffFixture(staffId) {
      const fixture = DASHBOARD_FIXTURES.find((item) => item.staffId === staffId);
      if (!fixture) return { status: 404, body: withoutForm({ ok: false, code: 'staff-unknown' }) };
      const token = randomBytes(32).toString('base64url');
      sessions.set(hex(sha256(token)), {
        pharmacyId: fixture.pharmacyId,
        pharmacyName: fixture.pharmacyName,
        inDirectory: true,
        verified: fixture.verified === true,
        termsAccepted: false,
        fixture: true,
        role: fixture.role,
        staffId: fixture.staffId,
      });
      return {
        status: 201,
        token,
        body: withoutForm({
          ok: true,
          code: fixture.verified ? 'verified' : 'unverified',
          pharmacyName: fixture.verified ? fixture.pharmacyName : null,
          role: fixture.role,
        }),
      };
    },

    dashboardList(token) {
      const gate = requireFixture(token);
      if (gate.error) return gate.error;
      const cases = [];
      for (const row of rows.values()) {
        if (row.attached?.pharmacyId !== gate.session.pharmacyId) continue;
        const committed = committedOf(row);
        const closed = committed.state === 'done' || committed.state === 'cancelled' || committed.state === 'unreachable';
        cases.push({
          ref: row.ref,
          name: row.form?.name || '',
          state: committed.state,
          updatedAt: committed.updatedAt,
          next: DASHBOARD_NEXT[committed.state],
          group: closed ? 'closed' : 'open',
        });
      }
      const saved = accessFor(gate.session.pharmacyId);
      return {
        status: 200,
        body: {
          ok: true,
          pharmacyName: gate.session.pharmacyName,
          role: gate.session.role,
          settings: { memberCanAttach: saved.memberCanAttach === true, displayNote: saved.displayNote },
          cases,
          form: null,
        },
      };
    },

    dashboardOpen(token, ref) {
      const gate = requireFixture(token);
      if (gate.error) return gate.error;
      const found = guard(ref);
      if (found.error) return found.error;
      if (!found.row.attached || found.row.attached.pharmacyId !== gate.session.pharmacyId) {
        return { status: 403, body: withoutForm({ ok: false, code: 'not-your-request' }) };
      }
      const committed = committedOf(found.row);
      log('handoff-dashboard-open', found.refHash);
      return {
        status: 200,
        body: {
          ok: true,
          code: 'attached',
          pharmacyName: gate.session.pharmacyName,
          state: committed.state,
          updatedAt: committed.updatedAt,
          next: DASHBOARD_NEXT[committed.state],
          form: { ...found.row.form },
        },
      };
    },

    dashboardState(token, ref, state) {
      const gate = requireFixture(token);
      if (gate.error) return gate.error;
      if (!DASHBOARD_STATES.includes(state)) return { status: 400, body: withoutForm({ ok: false, code: 'state-invalid' }) };
      const found = guard(ref);
      if (found.error) return found.error;
      if (!found.row.attached || found.row.attached.pharmacyId !== gate.session.pharmacyId) {
        return { status: 403, body: withoutForm({ ok: false, code: 'not-your-request' }) };
      }
      const at = now();
      found.row.committed = { state, updatedAt: at };
      log('handoff-dashboard-state', found.refHash);
      return {
        status: 200,
        body: withoutForm({ ok: true, code: 'committed', state, updatedAt: at, next: DASHBOARD_NEXT[state] }),
      };
    },

    dashboardSettings(token, patch) {
      const gate = requireFixture(token);
      if (gate.error) return gate.error;
      const saved = accessFor(gate.session.pharmacyId);
      const body = patch && typeof patch === 'object' ? patch : {};
      if (body.save === true) {
        if (gate.session.role !== 'owner') return { status: 403, body: withoutForm({ ok: false, code: 'owner-required' }) };
        if (body.memberCanAttach !== undefined && typeof body.memberCanAttach !== 'boolean') {
          return { status: 400, body: withoutForm({ ok: false, code: 'settings-invalid' }) };
        }
        if (body.displayNote !== undefined) {
          const note = body.displayNote === '' ? '' : clean(body.displayNote, 80);
          if (body.displayNote !== '' && !note) return { status: 400, body: withoutForm({ ok: false, code: 'settings-invalid' }) };
          saved.displayNote = note;
        }
        if (typeof body.memberCanAttach === 'boolean') saved.memberCanAttach = body.memberCanAttach;
      }
      return {
        status: 200,
        body: withoutForm({
          ok: true,
          role: gate.session.role,
          pharmacyName: gate.session.pharmacyName,
          settings: { memberCanAttach: saved.memberCanAttach === true, displayNote: saved.displayNote },
        }),
      };
    },

    acceptTerms(token, version, currentVersion) {
      const session = this.session(token);
      if (!session) return { status: 401, body: withoutForm({ ok: false, code: 'sign-in' }) };
      if (!session.verified) {
        return { status: 403, body: withoutForm({ ok: false, code: session.inDirectory ? 'unverified' : 'pharmacy-not-listed' }) };
      }
      if (version !== currentVersion) return { status: 400, body: withoutForm({ ok: false, code: 'terms-required' }) };
      session.termsAccepted = true;
      return {
        status: 200,
        body: withoutForm({ ok: true, code: 'terms-accepted', pharmacyName: session.pharmacyName, next: 'confirm' }),
      };
    },

    preview(token, ref) {
      const session = this.session(token);
      if (!session) return { status: 401, body: withoutForm({ ok: false, code: 'sign-in', next: 'sign-in' }) };
      if (!session.inDirectory) return { status: 404, body: withoutForm({ ok: false, code: 'pharmacy-not-listed' }) };
      if (!session.verified) return { status: 403, body: withoutForm({ ok: false, code: 'unverified' }) };
      if (session.fixture === true && session.role === 'member' && accessFor(session.pharmacyId).memberCanAttach === false) {
        return { status: 403, body: withoutForm({ ok: false, code: 'role-required' }) };
      }
      const found = guard(ref);
      if (found.error) return found.error;
      if (!session.termsAccepted) {
        return {
          status: 200,
          body: withoutForm({ ok: true, code: 'terms-required', pharmacyName: session.pharmacyName, next: 'terms' }),
        };
      }
      if (found.state !== 'open') {
        return { status: 409, body: withoutForm({ ok: false, code: found.state === 'attached' ? 'already-attached' : found.state }) };
      }
      return {
        status: 200,
        body: withoutForm({
          ok: true, code: 'confirm', pharmacyName: session.pharmacyName, next: 'confirm', confirmLabel: 'Ajouter à ma pharmacie',
        }),
      };
    },

    attach(token, ref, { confirm, termsVersion, currentVersion } = {}) {
      const session = this.session(token);
      if (!session) return { status: 401, body: withoutForm({ ok: false, code: 'sign-in' }) };
      if (!session.verified) {
        return { status: 403, body: withoutForm({ ok: false, code: session.inDirectory ? 'unverified' : 'pharmacy-not-listed' }) };
      }
      if (!session.termsAccepted || termsVersion !== currentVersion) {
        return { status: 403, body: withoutForm({ ok: false, code: 'terms-required', pharmacyName: session.pharmacyName }) };
      }
      if (session.fixture === true && session.role === 'member' && accessFor(session.pharmacyId).memberCanAttach === false) {
        return { status: 403, body: withoutForm({ ok: false, code: 'role-required' }) };
      }
      if (confirm !== true) return { status: 400, body: withoutForm({ ok: false, code: 'confirm-required' }) };
      const found = guard(ref);
      if (found.error) return found.error;
      if (found.state === 'attached') {
        const samePharmacy = found.row.attached.pharmacyId === session.pharmacyId;
        return {
          status: samePharmacy ? 200 : 409,
          body: withoutForm({ ok: samePharmacy, code: samePharmacy ? 'attached' : 'already-attached' }),
        };
      }
      if (found.state !== 'open') {
        return { status: 410, body: withoutForm({ ok: false, code: found.state }) };
      }
      const attachedAt = now();
      found.row.attached = { pharmacyId: session.pharmacyId, pharmacyName: session.pharmacyName, at: attachedAt };
      found.row.committed = { state: 'received', updatedAt: attachedAt };
      log('handoff-attached', found.refHash);
      return { status: 200, body: withoutForm({ ok: true, code: 'attached', pharmacyName: session.pharmacyName }) };
    },

    pharmacyForm(token, ref) {
      const session = this.session(token);
      if (!session?.verified) return { status: 403, body: withoutForm({ ok: false, code: 'unverified' }) };
      const found = guard(ref);
      if (found.error) return found.error;
      if (!found.row.attached || found.row.attached.pharmacyId !== session.pharmacyId) {
        return { status: 403, body: withoutForm({ ok: false, code: 'not-your-request' }) };
      }
      log('handoff-pharmacy-open', found.refHash);
      return { status: 200, body: { ok: true, code: 'attached', form: { ...found.row.form }, pharmacyName: session.pharmacyName } };
    },

    qr(origin, ref) {
      const url = handoffUrl(origin, ref);
      const matrix = qrMatrix(url);
      return { url, matrix: matrix.rows };
    },
  };
}

function readCookie(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const text = part.trim();
    const eq = text.indexOf('=');
    if (eq === -1) continue;
    if (text.slice(0, eq) === name) return decodeURIComponent(text.slice(eq + 1));
  }
  return '';
}

export function mountPatientHandoff(router, { enabled, dashboard = false, founder = false, service, store, origin, termsVersion, json, limited }) {
  const closed = (res) => json(res, 404, { ok: false, code: 'handoff-disabled', form: null });
  const gate = (req, res, next) => {
    if (!enabled) return closed(res);
    next();
  };
  const dashboardGate = (req, res, next) => {
    if (!enabled || !dashboard) return json(res, 404, { ok: false, code: 'dashboard-disabled', form: null });
    next();
  };
  const body = express.json({ limit: 4 * 1024, strict: true });
  const send = (res, result, extra = {}) => json(res, result.status, result.body, extra);
  const tokenOf = (req) => readCookie(req, 'ps_handoff');
  const patientToken = (req) => readCookie(req, 'ps_patient');
  const patientCookie = (token) => (
    token
      ? { 'set-cookie': `ps_patient=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/relay/v1/handoff; Max-Age=28800` }
      : {}
  );

  router.post('/handoff/requests', gate, body, (req, res) => {
    if (limited(req, res, 'handoff-create', 20)) return;
    const result = service.create(req.body ?? {}, patientToken(req));
    if (result.body?.ref) {
      const drawn = service.qr(origin, result.body.ref);
      result.body.url = drawn.url;
      result.body.matrix = drawn.matrix;
    }
    const cookie = result.sessionToken;
    delete result.sessionToken;
    send(res, result, patientCookie(cookie));
  });
  router.post('/handoff/status', gate, body, (req, res) => {
    if (limited(req, res, 'handoff-status', 60)) return;
    send(res, service.status(req.body?.ref));
  });
  router.post('/handoff/patient', gate, body, (req, res) => {
    if (limited(req, res, 'handoff-patient', 30)) return;
    send(res, service.patient(req.body?.ref, req.body?.proof, patientToken(req)));
  });
  router.post('/handoff/revoke', gate, body, (req, res) => {
    if (limited(req, res, 'handoff-revoke', 20)) return;
    send(res, service.revoke(req.body?.ref, req.body?.proof));
  });
  router.post('/handoff/replace', gate, body, (req, res) => {
    if (limited(req, res, 'handoff-replace', 20)) return;
    const result = service.replace(req.body?.ref, req.body?.proof, patientToken(req));
    if (result.body?.ref) {
      const drawn = service.qr(origin, result.body.ref);
      result.body.url = drawn.url;
      result.body.matrix = drawn.matrix;
    }
    const cookie = result.sessionToken;
    delete result.sessionToken;
    send(res, result, patientCookie(cookie));
  });
  router.post('/handoff/email-link', gate, body, (req, res) => {
    if (limited(req, res, 'handoff-email', 10)) return;
    const result = service.emailLink(req.body?.ref, req.body?.proof, req.body?.confirm === true, origin);
    send(res, result);
  });
  router.post('/handoff/email-redeem', gate, body, (req, res) => {
    if (limited(req, res, 'handoff-email-redeem', 20)) return;
    const result = service.redeemEmail(req.body?.ref, req.body?.token, patientToken(req));
    const cookie = result.sessionToken;
    delete result.sessionToken;
    send(res, result, patientCookie(cookie));
  });
  router.post('/handoff/session', gate, body, (req, res) => {
    if (limited(req, res, 'handoff-patient-session', 30)) return;
    const result = service.sessionList(patientToken(req));
    for (const item of result.body?.requests || []) {
      const drawn = service.qr(origin, item.ref);
      item.url = drawn.url;
      item.matrix = drawn.matrix;
    }
    send(res, result);
  });
  router.post('/handoff/professional', gate, body, (req, res) => {
    if (limited(req, res, 'handoff-professional', 30)) return;
    send(res, service.professional());
  });
  if (!founder) {
    router.post('/handoff/synthetic-session', gate, body, (req, res) => {
      if (limited(req, res, 'handoff-session', 20)) return;
      const pharmacyId = typeof req.body?.pharmacyId === 'string' ? req.body.pharmacyId : '';
      const pharmacy = pharmacyId && store ? store.getPharmacy(pharmacyId) : null;
      const result = service.syntheticSession({ pharmacyId, pharmacy });
      send(res, result, {
        'set-cookie': `ps_handoff=${encodeURIComponent(result.token)}; HttpOnly; SameSite=Strict; Path=/relay/v1/handoff; Max-Age=28800`,
      });
    });
  }
  router.post('/handoff/terms', gate, body, (req, res) => {
    if (limited(req, res, 'handoff-terms', 20)) return;
    const current = termsVersion();
    send(res, service.acceptTerms(tokenOf(req), req.body?.version, current));
  });
  router.post('/handoff/preview', gate, body, (req, res) => {
    if (limited(req, res, 'handoff-preview', 30)) return;
    send(res, service.preview(tokenOf(req), req.body?.ref));
  });
  router.post('/handoff/attach', gate, body, (req, res) => {
    if (limited(req, res, 'handoff-attach', 20)) return;
    send(res, service.attach(tokenOf(req), req.body?.ref, {
      confirm: req.body?.confirm, termsVersion: req.body?.termsVersion, currentVersion: termsVersion(),
    }));
  });
  router.post('/handoff/pharmacy-form', gate, body, (req, res) => {
    if (limited(req, res, 'handoff-pharmacy-form', 30)) return;
    send(res, service.pharmacyForm(tokenOf(req), req.body?.ref));
  });
  router.post('/handoff/staff-fixture', dashboardGate, body, (req, res) => {
    if (limited(req, res, 'handoff-staff', 20)) return;
    const staffId = typeof req.body?.staffId === 'string' ? req.body.staffId : '';
    const founderNumber = staffId === '514-111-1111' || staffId === '5141111111';
    const result = service.staffFixture(founder ? (founderNumber ? 'fx-staff-nord' : '') : staffId);
    const extra = result.token
      ? { 'set-cookie': `ps_handoff=${encodeURIComponent(result.token)}; HttpOnly; SameSite=Strict; Path=/relay/v1/handoff; Max-Age=28800` }
      : {};
    send(res, result, extra);
  });
  router.post('/handoff/dashboard', dashboardGate, body, (req, res) => {
    if (limited(req, res, 'handoff-dashboard', 60)) return;
    send(res, service.dashboardList(tokenOf(req)));
  });
  router.post('/handoff/dashboard/open', dashboardGate, body, (req, res) => {
    if (limited(req, res, 'handoff-dashboard-open', 30)) return;
    send(res, service.dashboardOpen(tokenOf(req), req.body?.ref));
  });
  router.post('/handoff/dashboard/state', dashboardGate, body, (req, res) => {
    if (limited(req, res, 'handoff-dashboard-state', 30)) return;
    send(res, service.dashboardState(tokenOf(req), req.body?.ref, req.body?.state));
  });
  router.post('/handoff/dashboard/settings', dashboardGate, body, (req, res) => {
    if (limited(req, res, 'handoff-dashboard-settings', 20)) return;
    send(res, service.dashboardSettings(tokenOf(req), req.body ?? {}));
  });
}
