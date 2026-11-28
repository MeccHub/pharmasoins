// Fictional Québec branch evidence for the private phone-verification slice.
// These rows are invented fixtures. They are not copies of a directory, a chain page,
// or a patient record, and this module does not call a provider.
import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { pharmacyPhone } from '../site/phone-screen.js';

export const CODE_TTL_MS = 10 * 60 * 1000;
export const MAX_CODE_ATTEMPTS = 3;
const STALE_MS = 365 * 24 * 60 * 60 * 1000;
const PERMISSION = 'synthetic-unresolved';

const FIXTURES = [
  {
    branchId: 'fx-qc-nord',
    chainId: 'fx-chaine-a',
    address: '100 Rue Fictive, Montréal, QC H2X 1A1',
    province: 'QC',
    phone: '5145550100',
    line: 'location',
    sourceLocator: 'synthetic:fixture/fx-qc-nord',
    retrievedAt: '2026-11-28',
  },
  {
    branchId: 'fx-qc-sud',
    chainId: 'fx-chaine-a',
    address: '200 Rue Fictive, Montréal, QC H2X 1A2',
    province: 'QC',
    phone: '5145550102',
    line: 'location',
    sourceLocator: 'synthetic:fixture/fx-qc-sud',
    retrievedAt: '2026-11-28',
  },
  {
    branchId: 'fx-qc-voix',
    chainId: '',
    address: '',
    province: 'QC',
    phone: '5145550103',
    line: 'voice-only',
    sourceLocator: 'synthetic:fixture/fx-qc-voix',
    retrievedAt: '2026-11-28',
  },
  {
    branchId: 'fx-qc-perime',
    chainId: '',
    address: '300 Rue Fictive, Québec, QC G1A 1A1',
    province: 'QC',
    phone: '5145550104',
    line: 'location',
    sourceLocator: 'synthetic:fixture/fx-qc-perime',
    retrievedAt: '2020-01-01',
  },
  {
    branchId: 'fx-qc-fax',
    chainId: '',
    address: '400 Rue Fictive, Laval, QC H7A 1A1',
    province: 'QC',
    phone: '5145550105',
    line: 'fax',
    sourceLocator: 'synthetic:fixture/fx-qc-fax',
    retrievedAt: '2026-11-28',
  },
  {
    branchId: 'fx-qc-partage',
    chainId: 'fx-chaine-b',
    address: '500 Rue Fictive, Longueuil, QC J4K 1A1',
    province: 'QC',
    phone: '5145550106',
    line: 'shared',
    sourceLocator: 'synthetic:fixture/fx-qc-partage',
    retrievedAt: '2026-11-28',
  },
  {
    branchId: 'fx-on-hors',
    chainId: '',
    address: '600 Fictive Street, Ottawa, ON K1A 0A6',
    province: 'ON',
    phone: '6135550107',
    line: 'location',
    sourceLocator: 'synthetic:fixture/fx-on-hors',
    retrievedAt: '2026-11-28',
  },
  {
    branchId: 'fx-qc-litige-a',
    chainId: '',
    address: '701 Rue Fictive, Montréal, QC H2X 1A7',
    province: 'QC',
    phone: '5145550108',
    line: 'location',
    sourceLocator: 'synthetic:fixture/fx-qc-litige',
    retrievedAt: '2026-11-28',
  },
  {
    branchId: 'fx-qc-litige-b',
    chainId: '',
    address: '702 Rue Fictive, Montréal, QC H2X 1A8',
    province: 'QC',
    phone: '5145550108',
    line: 'location',
    sourceLocator: 'synthetic:fixture/fx-qc-litige',
    retrievedAt: '2026-11-28',
  },
];

export const PHONE_FIXTURES = FIXTURES.map((row) => ({ ...row }));

function normAddress(value) {
  return String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function fresh(row, now) {
  const retrieved = Date.parse(`${row.retrievedAt}T00:00:00Z`);
  return Number.isFinite(retrieved) && now - retrieved <= STALE_MS;
}

function recordFrom(row, phone, reason, outcome, claim) {
  return {
    branchId: row?.branchId || '',
    address: row?.address || '',
    phone: phone || '',
    sourceLocator: row?.sourceLocator || '',
    retrievedAt: row?.retrievedAt || '',
    permission: row ? PERMISSION : 'none',
    outcome,
    reason,
    claimedBranchId: claim.branchId,
    claimedAddress: claim.address,
  };
}

function claimOf(input) {
  const body = input && typeof input === 'object' ? input : {};
  return {
    branchId: typeof body.branchId === 'string' ? body.branchId.trim().toLowerCase() : '',
    address: typeof body.address === 'string' ? body.address.trim() : '',
  };
}

export function matchPharmacyPhone(input, { now = Date.now(), records = PHONE_FIXTURES } = {}) {
  const claim = claimOf(input);
  const phone = pharmacyPhone(input?.phone ?? '');
  if (!phone) return recordFrom(null, '', 'invalid-phone', 'manual-review', claim);
  if (!claim.branchId || !claim.address) {
    return recordFrom(null, phone, 'location-missing', 'manual-review', claim);
  }
  const rows = records.filter((row) => row.phone === phone);
  if (rows.length === 0) return recordFrom(null, phone, 'unknown', 'manual-review', claim);
  if (rows.length > 1) return recordFrom(null, phone, 'disputed', 'manual-review', claim);
  const row = rows[0];
  if (row.line === 'fax') return recordFrom(row, phone, 'fax', 'manual-review', claim);
  if (row.line === 'voice-only') return recordFrom(row, phone, 'voice-only', 'manual-review', claim);
  if (row.line === 'shared') return recordFrom(row, phone, 'shared', 'manual-review', claim);
  if (row.province !== 'QC') return recordFrom(row, phone, 'out-of-province', 'manual-review', claim);
  if (!fresh(row, now)) return recordFrom(row, phone, 'stale', 'manual-review', claim);
  if (row.branchId !== claim.branchId) {
    const claimed = records.find((item) => item.branchId === claim.branchId);
    const sameChain = claimed && claimed.chainId && claimed.chainId === row.chainId;
    return recordFrom(row, phone, sameChain ? 'wrong-branch' : 'mismatched', 'manual-review', claim);
  }
  if (normAddress(row.address) !== normAddress(claim.address)) {
    return recordFrom(row, phone, 'mismatched', 'manual-review', claim);
  }
  return recordFrom(row, phone, 'exact', 'match', claim);
}

export function createPhoneVerifyState() {
  return { codes: new Map() };
}

export function issueSimulatedCode(state, { match, now = Date.now() } = {}) {
  if (!match || match.outcome !== 'match' || !match.phone) {
    return { issued: false, reason: 'match-required' };
  }
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  state.codes.set(match.phone, {
    hash: createHash('sha256').update(code).digest('hex'),
    expiresAt: now + CODE_TTL_MS,
    attempts: 0,
    used: false,
  });
  return { issued: true, code, expiresAt: now + CODE_TTL_MS };
}

export function checkSimulatedCode(state, { match, code, now = Date.now() } = {}) {
  const phone = match?.phone || '';
  const row = phone ? state.codes.get(phone) : undefined;
  if (!row) return { outcome: 'not-issued' };
  if (row.used) return { outcome: 'replayed' };
  if (now >= row.expiresAt) return { outcome: 'expired' };
  if (row.attempts >= MAX_CODE_ATTEMPTS) return { outcome: 'locked' };
  if (match?.outcome !== 'match') return { outcome: 'match-required' };
  if (typeof code !== 'string' || !/^[0-9]{6}$/.test(code)) return { outcome: 'rejected' };
  const actual = createHash('sha256').update(code).digest();
  const stored = Buffer.from(row.hash, 'hex');
  const same = stored.length === actual.length && timingSafeEqual(stored, actual);
  if (!same) {
    row.attempts += 1;
    return { outcome: row.attempts >= MAX_CODE_ATTEMPTS ? 'locked' : 'rejected' };
  }
  row.used = true;
  return { outcome: 'accepted' };
}

export function authorityDecision({ match, codeCheck, accountAuthority } = {}) {
  const locationMatch = match?.outcome === 'match';
  const lineControl = codeCheck?.outcome === 'accepted';
  const authority = accountAuthority === true;
  return {
    locationMatch,
    lineControl,
    accountAuthority: authority,
    requirementsMet: locationMatch && lineControl && authority,
    verifiedAccount: false,
    consultationAccess: false,
  };
}
