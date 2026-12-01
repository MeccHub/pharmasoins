import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomUUID } from 'node:crypto';
import { ConsultationStore } from '../clinical/consultation/store.mjs';
import { VaccinationStore, isClinicSlot } from '../clinical/vaccination/store.mjs';
import { createVaccinationService } from '../clinical/vaccination/service.mjs';
import { VACCINATION_BACKUP_FORMAT } from '../clinical/vaccination/backup.mjs';
import { importLegacyVaccinationSqlite } from '../clinical/vaccination/migrate-legacy.mjs';

const ALPHA = 'pharmacie-vacc-alpha';
const BETA = 'pharmacie-vacc-beta';
const SYNTHETIC_NAME = 'Claire Pelletier';
const SYNTHETIC_PHONE = '514-555-0142';
const SYNTHETIC_RAMQ = 'PELL80510101';
const SYNTHETIC_DOB = '1980-01-01';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'aipharm-vacc-store-'));
}

function makeAppointment(overrides = {}) {
  return {
    id: overrides.id ?? randomUUID(),
    date: '2026-12-07',
    time: '09:00',
    name: SYNTHETIC_NAME,
    phone: SYNTHETIC_PHONE,
    ramq: SYNTHETIC_RAMQ,
    birthDate: SYNTHETIC_DOB,
    vaccines: { grippe: true, zona: true },
    vaccineDetails: {
      grippeProduct: 'fluad',
      fluadChsld: true,
      shingrixDose: '1',
    },
    status: 'planifie',
    notes: 'Allergie saisonnière fictive',
    revision: 0,
    ...overrides,
  };
}

function makeInterest(overrides = {}) {
  return {
    id: overrides.id ?? randomUUID(),
    name: 'Marc Bouchard',
    phone: '514-555-0177',
    ramq: 'BOUM70020202',
    birthDate: '1970-02-02',
    vaccines: { covid: true },
    vaccineDetails: { covidHealthcareWorker: true },
    notes: 'Disponible en avant-midi',
    revision: 0,
    ...overrides,
  };
}

test('clinic slots, double booking, call numbers, Shingrix 2nd dose, lots, and bulk review', () => {
  const store = new VaccinationStore(':memory:');
  assert.equal(isClinicSlot('2026-12-07', '09:00'), true);
  assert.equal(isClinicSlot('2026-12-12', '16:30'), true);
  assert.equal(isClinicSlot('2026-12-12', '16:33'), false);
  assert.equal(isClinicSlot('2026-12-13', '10:00'), false);

  const appt1 = makeAppointment();
  const saved1 = store.putAppointment(ALPHA, appt1, appt1.id, 0);
  assert.equal(saved1.appointment.revision, 1);

  assert.throws(() => {
    const overlap = makeAppointment({ ramq: 'GAGL75530303', name: 'Lucie Gagnon' });
    store.putAppointment(ALPHA, overlap, overlap.id, 0);
  }, (err) => err.code === 'CONFLICT');

  assert.throws(() => {
    const sunday = makeAppointment({ date: '2026-12-13', time: '10:00' });
    store.putAppointment(ALPHA, sunday, sunday.id, 0);
  }, (err) => err.code === 'BAD_REQUEST');

  assert.throws(() => {
    store.putAppointment(ALPHA, { ...saved1.appointment, callNumber: '12' }, appt1.id, 1);
  }, (err) => err.code === 'BAD_REQUEST');

  const present = store.putAppointment(ALPHA, { ...saved1.appointment, status: 'present', callNumber: '12' }, appt1.id, 1);
  assert.equal(present.appointment.callNumber, '12');

  const appt2 = makeAppointment({ time: '09:03', name: 'Lucie Gagnon', ramq: 'GAGL75530303', status: 'present', callNumber: '12' });
  assert.throws(() => store.putAppointment(ALPHA, appt2, appt2.id, 0), (err) => err.code === 'CONFLICT');

  assert.throws(() => {
    const tampered = makeAppointment({
      time: '09:06',
      vaccineDetails: { grippeProduct: 'regulier', shingrixSecondDoseAppointmentId: 'forged' },
    });
    store.putAppointment(ALPHA, tampered, tampered.id, 0);
  }, (err) => err.code === 'BAD_REQUEST');

  const second = store.scheduleShingrixSecondDose(ALPHA, appt1.id, 2);
  assert.equal(second.alreadyScheduled, false);
  assert.equal(second.appointment.date, '2027-06-07');
  assert.equal(second.appointment.time, '15:00');
  assert.equal(second.appointment.vaccineDetails.shingrixDose, '2');
  assert.equal(second.sourceAppointment.vaccineDetails.shingrixSecondDoseAppointmentId, second.appointment.id);

  const idempotent = store.scheduleShingrixSecondDose(ALPHA, appt1.id, second.sourceAppointment.revision);
  assert.equal(idempotent.alreadyScheduled, true);
  assert.equal(idempotent.appointment.id, second.appointment.id);

  const settings = store.putSettings(ALPHA, {
    pharmacistName: 'Dr. Éric Tremblay',
    licenseNumber: '999001',
    vaccineLots: [
      { id: 'lot-1', vaccine: 'grippe', product: 'fluad', lot: 'FLU-01', current: true, active: true },
      { id: 'lot-2', vaccine: 'grippe', product: 'fluad', lot: 'FLU-02', current: true, active: true },
    ],
  }, '');
  const activeLots = settings.settings.vaccineLots;
  assert.equal(activeLots.filter((l) => l.current).length, 1);

  const reviewed = store.bulkReviewPreImmunization(ALPHA, {
    pharmacistName: 'Dr. Éric Tremblay',
    licenseNumber: '999001',
  });
  assert.equal(reviewed.appointments, 2);
  assert.equal(store.getAppointment(ALPHA, appt1.id).vaccineDetails.preImmunization.review.source, 'bulk');
  store.close();
});

test('interest queue atomic schedule and return-to-interest preserve notes and revisions', () => {
  const store = new VaccinationStore(':memory:');
  const interest = makeInterest();
  const created = store.putInterest(ALPHA, interest, interest.id, 0);
  assert.equal(created.interest.status, 'a_appeler');

  const booked = makeAppointment({
    name: interest.name,
    phone: interest.phone,
    ramq: interest.ramq,
    birthDate: interest.birthDate,
    vaccines: interest.vaccines,
    vaccineDetails: interest.vaccineDetails,
    notes: 'Rappel téléphonique complété',
  });
  const scheduled = store.putAppointment(ALPHA, booked, booked.id, 0, { id: interest.id, expectedRevision: 1 });
  assert.equal(scheduled.interest.status, 'planifie');
  assert.equal(scheduled.interest.appointmentId, booked.id);

  const returned = store.returnAppointmentToInterest(ALPHA, {
    ...scheduled.appointment,
    notes: 'Report demandé par le patient',
  }, booked.id, 1, { id: interest.id, expectedRevision: 2 });
  assert.equal(returned.appointment.deleted, true);
  assert.equal(returned.interest.status, 'a_appeler');
  assert.match(returned.interest.notes, /Report demandé/);
  assert.match(returned.interest.notes, /Disponible en avant-midi/);
  store.close();
});

test('AES-256-GCM at-rest encryption, key gate, tenant isolation, reencryptAll, and legacy migration', (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dbPath = path.join(dir, 'clinical.sqlite');
  const dbEncryptionKey = randomBytes(32);

  const parentStore = new ConsultationStore(dbPath, { dbEncryptionKey });
  const store = new VaccinationStore(parentStore);
  assert.equal(store.isEncrypted, true);

  const appt = makeAppointment();
  store.putAppointment(ALPHA, appt, appt.id, 0);
  const betaAppt = makeAppointment({ date: '2026-12-08', time: '10:00', name: 'Sophie Lavoie', ramq: 'LAVS85550505' });
  store.putAppointment(BETA, betaAppt, betaAppt.id, 0);

  assert.equal(store.listAppointments(ALPHA).length, 1);
  assert.equal(store.getAppointment(BETA, appt.id), null);

  const rawRow = parentStore.db.prepare('SELECT patient_name, phone, ramq, ramq_lookup_tag, birth_date, notes, vaccine_details FROM vaccination_appointments WHERE pharmacy_id = ?').get(ALPHA);
  const betaTagRow = parentStore.db.prepare('SELECT ramq_lookup_tag FROM vaccination_appointments WHERE pharmacy_id = ?').get(BETA);
  assert.ok(rawRow.patient_name.startsWith('enc:v1:'));
  assert.ok(rawRow.phone.startsWith('enc:v1:'));
  assert.ok(rawRow.ramq.startsWith('enc:v1:'));
  assert.ok(rawRow.birth_date.startsWith('enc:v1:'));
  assert.ok(rawRow.notes.startsWith('enc:v1:'));
  assert.ok(rawRow.vaccine_details.startsWith('enc:v1:'));
  assert.match(rawRow.ramq_lookup_tag, /^[0-9a-f]{64}$/);
  assert.notEqual(rawRow.ramq_lookup_tag, betaTagRow.ramq_lookup_tag);

  // Close WAL checkpoint and scan raw SQLite file bytes for plaintext PHI.
  parentStore.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  parentStore.close();

  const fileBytes = fs.readFileSync(dbPath);
  for (const needle of [SYNTHETIC_NAME, SYNTHETIC_PHONE, SYNTHETIC_RAMQ, 'Sophie Lavoie', 'Allergie saisonnière']) {
    assert.equal(fileBytes.includes(Buffer.from(needle, 'utf8')), false, `Plaintext leaked to SQLite: ${needle}`);
  }

  assert.throws(() => new VaccinationStore(dbPath), /db-encryption-key-required/);

  // Plaintext legacy DB opened with key + reencryptAll() encrypts existing rows.
  const legacyDbPath = path.join(dir, 'reencrypt.sqlite');
  const plainStore = new VaccinationStore(legacyDbPath);
  const plainInterest = makeInterest();
  plainStore.putAppointment(ALPHA, makeAppointment({ id: 'a-legacy' }), 'a-legacy', 0);
  plainStore.putInterest(ALPHA, plainInterest, plainInterest.id, 0);
  plainStore.close();

  const migratedStore = new VaccinationStore(legacyDbPath, { dbEncryptionKey });
  const counts = migratedStore.reencryptAll();
  assert.deepEqual(counts, { appointments: 1, interests: 1 });
  assert.equal(migratedStore.getAppointment(ALPHA, 'a-legacy').name, SYNTHETIC_NAME);
  migratedStore.close();

  // Read-only import from standalone Réclamacie SQLite file.
  const reclamaciePath = path.join(dir, 'reclamacie-legacy.sqlite');
  const legacyDb = new DatabaseSync(reclamaciePath);
  legacyDb.exec(`
    CREATE TABLE vaccination_settings (id INTEGER PRIMARY KEY, pharmacist_name TEXT, license_number TEXT, vaccine_lots TEXT, updated_at TEXT);
    CREATE TABLE appointments (
      id INTEGER PRIMARY KEY AUTOINCREMENT, appointment_id TEXT UNIQUE, appointment_date TEXT, appointment_time TEXT,
      patient_name TEXT, phone TEXT, ramq TEXT, birth_date TEXT,
      vaccine_grippe INTEGER DEFAULT 0, vaccine_covid INTEGER DEFAULT 0, vaccine_pneumonie INTEGER DEFAULT 0,
      vaccine_zona INTEGER DEFAULT 0, vaccine_vrs INTEGER DEFAULT 0, vaccine_hep_a INTEGER DEFAULT 0,
      vaccine_hep_b INTEGER DEFAULT 0, vaccine_hep_ab INTEGER DEFAULT 0, vaccine_dcat INTEGER DEFAULT 0,
      vaccine_vph INTEGER DEFAULT 0, vaccine_other INTEGER DEFAULT 0, other_vaccine TEXT DEFAULT '',
      vaccine_details TEXT DEFAULT '{}', call_number TEXT DEFAULT '', status TEXT DEFAULT 'planifie',
      notes TEXT DEFAULT '', revision INTEGER DEFAULT 1, created_at TEXT, updated_at TEXT, deleted INTEGER DEFAULT 0, deleted_at TEXT
    );
    CREATE TABLE interest_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT, interest_id TEXT UNIQUE, patient_name TEXT, phone TEXT, ramq TEXT, birth_date TEXT,
      vaccine_grippe INTEGER DEFAULT 0, vaccine_covid INTEGER DEFAULT 0, vaccine_pneumonie INTEGER DEFAULT 0,
      vaccine_zona INTEGER DEFAULT 0, vaccine_vrs INTEGER DEFAULT 0, vaccine_hep_a INTEGER DEFAULT 0,
      vaccine_hep_b INTEGER DEFAULT 0, vaccine_hep_ab INTEGER DEFAULT 0, vaccine_dcat INTEGER DEFAULT 0,
      vaccine_vph INTEGER DEFAULT 0, vaccine_other INTEGER DEFAULT 0, other_vaccine TEXT DEFAULT '',
      vaccine_details TEXT DEFAULT '{}', notes TEXT DEFAULT '', status TEXT DEFAULT 'a_appeler',
      appointment_id TEXT, revision INTEGER DEFAULT 1, created_at TEXT, updated_at TEXT, deleted INTEGER DEFAULT 0, deleted_at TEXT
    );
  `);
  legacyDb.prepare("INSERT INTO vaccination_settings VALUES (1, 'Dr. Test', '112233', '[]', '2026-11-01T10:00:00.000Z')").run();
  legacyDb.prepare(`
    INSERT INTO appointments (appointment_id, appointment_date, appointment_time, patient_name, phone, ramq, birth_date, vaccine_grippe, vaccine_details, status, revision, created_at, updated_at)
    VALUES ('leg-1', '2026-12-09', '11:00', 'Jean Roy', '514-555-0191', 'ROYJ82060606', '1982-06-06', 1, '{"grippeProduct":"regulier"}', 'planifie', 1, '2026-11-01T10:00:00.000Z', '2026-11-01T10:00:00.000Z')
  `).run();
  legacyDb.close();
  const legacyBytesBefore = fs.readFileSync(reclamaciePath);

  const unencryptedTarget = new VaccinationStore(':memory:');
  assert.throws(() => createVaccinationService({ store: unencryptedTarget }), /db-encryption-key-required/);
  assert.throws(() => importLegacyVaccinationSqlite({
    sourceSqlitePath: reclamaciePath, targetStore: unencryptedTarget, pharmacyId: ALPHA,
  }), /db-encryption-key-required/);
  unencryptedTarget.close();
  const importTarget = new VaccinationStore(':memory:', { dbEncryptionKey });
  const migration = importLegacyVaccinationSqlite({
    sourceSqlitePath: reclamaciePath,
    targetStore: importTarget,
    pharmacyId: ALPHA,
  });
  assert.equal(migration.ok, true);
  assert.equal(migration.imported, 1);
  assert.equal(migration.encryptedAtRest, true);
  assert.equal(importTarget.getAppointment(ALPHA, 'leg-1').name, 'Jean Roy');
  assert.deepEqual(fs.readFileSync(reclamaciePath), legacyBytesBefore);
  importTarget.close();
});

test('encrypted vaccination backup export, tampering/tenant refusal, preview, and pre-restore snapshot', (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const backupKey = randomBytes(32);
  const store = new VaccinationStore(':memory:', { dbEncryptionKey: randomBytes(32) });
  const service = createVaccinationService({ store, backupKey, backupDir: dir });

  const appt = makeAppointment();
  const interest = makeInterest();
  service.putAppointment(ALPHA, appt, appt.id, 0);
  service.putInterest(ALPHA, interest, interest.id, 0);

  const exported = service.createBackup({ pharmacyId: ALPHA });
  assert.equal(exported.ok, true);
  assert.equal(exported.envelope.format, VACCINATION_BACKUP_FORMAT);
  const serialized = JSON.stringify(exported.envelope);
  assert.equal(serialized.includes(SYNTHETIC_NAME), false);
  assert.equal(serialized.includes(SYNTHETIC_RAMQ), false);
  assert.equal(serialized.includes('Marc Bouchard'), false);
  assert.equal(serialized.includes(backupKey.toString('base64')), false);

  const targetStore = new VaccinationStore(':memory:', { dbEncryptionKey: randomBytes(32) });
  const targetService = createVaccinationService({ store: targetStore, backupKey, backupDir: dir });
  const existingBeta = makeAppointment({ date: '2026-12-10', time: '09:30', name: 'Beta Pat', ramq: 'BETP71010101' });
  targetService.putAppointment(BETA, existingBeta, existingBeta.id, 0);

  // Wrong tenant AAD refused
  assert.equal(targetService.restoreBackup({ pharmacyId: BETA, envelope: exported.envelope, confirm: true }).code, 'backup-invalid');
  // Tampered ciphertext / auth tag refused
  const tampered = { ...exported.envelope, tag: Buffer.alloc(16, 7).toString('base64') };
  assert.equal(targetService.restoreBackup({ pharmacyId: ALPHA, envelope: tampered, confirm: true }).code, 'backup-invalid');
  // Wrong key refused
  const wrongKeyService = createVaccinationService({ store: targetStore, backupKey: randomBytes(32), backupDir: dir });
  assert.equal(wrongKeyService.restoreBackup({ pharmacyId: ALPHA, envelope: exported.envelope, confirm: true }).code, 'backup-invalid');
  // Plaintext JSON refused
  assert.equal(targetService.restoreBackup({ pharmacyId: ALPHA, envelope: { backupType: 'aipharmagent-vaccination', appointments: [] }, confirm: true }).code, 'backup-invalid');

  // Preview succeeds without mutating store or creating snapshots
  const preview = targetService.restoreBackup({ pharmacyId: ALPHA, envelope: exported.envelope, preview: true });
  assert.equal(preview.ok, true);
  assert.equal(preview.preview, true);
  assert.equal(preview.appointments, 1);
  assert.equal(preview.interests, 1);
  assert.equal(targetStore.listAppointments(ALPHA).length, 0);

  // Unconfirmed refused
  const unconfirmed = targetService.restoreBackup({ pharmacyId: ALPHA, envelope: exported.envelope });
  assert.equal(unconfirmed.code, 'restore-unconfirmed');

  // Confirmed restore writes encrypted 0o600 pre-restore snapshot and preserves Beta tenant
  const restored = targetService.restoreBackup({ pharmacyId: ALPHA, envelope: exported.envelope, confirm: true, replace: true });
  assert.equal(restored.ok, true);
  assert.ok(restored.snapshot?.startsWith('pre-restore-vaccination-'));
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(path.join(dir, restored.snapshot)).mode & 0o777, 0o600);
  }
  assert.equal(targetStore.getAppointment(ALPHA, appt.id).name, SYNTHETIC_NAME);
  assert.equal(targetStore.getInterest(ALPHA, interest.id).name, 'Marc Bouchard');
  assert.equal(targetStore.listAppointments(BETA).length, 1);

  store.close();
  targetStore.close();
});
