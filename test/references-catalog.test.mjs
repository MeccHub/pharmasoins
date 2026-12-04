import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  REFERENCES_SCHEMA_VERSION,
  validateReferencesCatalog,
  searchReferences,
  mergeLocalReferences,
} from '../clinical/shared/references-catalog.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CATALOG = JSON.parse(fs.readFileSync(path.join(ROOT, 'protocols', 'references-catalog.json'), 'utf8'));

test('committed references-catalog.json passes validation with 7 categories and >= 80 entries', () => {
  const res = validateReferencesCatalog(CATALOG);
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  assert.equal(CATALOG.schemaVersion, REFERENCES_SCHEMA_VERSION);
  assert.equal(CATALOG.categories.length, 7);
  assert.ok(CATALOG.references.length >= 80, `Expected >= 80 references, got ${CATALOG.references.length}`);
});

test('searchReferences matches accent-insensitively across ABCPQ and public references', () => {
  const acneHits = searchReferences(CATALOG, { query: 'acne' });
  assert.ok(acneHits.some((r) => r.authority === 'ABCPQ' && r.accessType === 'free-account-required'));

  const warfHits = searchReferences(CATALOG, { query: 'warfarine', category: 'populations-particulieres' });
  assert.ok(warfHits.some((r) => r.authority === 'INESSS' && r.isPdf === true));
});

test('validateReferencesCatalog rejects non-HTTPS URLs, storage mirrors, duplicate URLs, and PII', () => {
  const bad = structuredClone(CATALOG);
  bad.references[0].url = 'http://insecure.example.com/guide.pdf';
  bad.references[1].url = 'https://mirror.example.supabase.co/storage/v1/object/public/docs/a.pdf';
  bad.references[2].url = bad.references[3].url;
  bad.references[4].title = 'Patient TEST12345678 note@example.com';

  const res = validateReferencesCatalog(bad);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes('https://')));
  assert.ok(res.errors.some((e) => e.includes('object-storage mirror')));
  assert.ok(res.errors.some((e) => e.includes('duplicate URL')));
  assert.ok(res.errors.some((e) => e.includes('RAMQ identifier')));
  assert.ok(res.errors.some((e) => e.includes('email address')));
});

test('mergeLocalReferences appends pharmacy-local bookmarks without mutating public catalog', () => {
  const originalLen = CATALOG.references.length;
  const merged = mergeLocalReferences(CATALOG, [
    {
      title: 'Protocole interne anticoagulation',
      url: 'https://intranet.pharmacie.local/anticoag.pdf',
      category: 'populations-particulieres',
    },
  ]);

  assert.equal(CATALOG.references.length, originalLen);
  assert.equal(merged.length, originalLen + 1);
  assert.equal(merged[merged.length - 1].sourceScope, 'local');
  assert.equal(merged[merged.length - 1].isPdf, true);
});
