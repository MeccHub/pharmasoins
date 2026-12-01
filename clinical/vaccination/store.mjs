// Multi-tenant, encrypted-at-rest vaccination store backed by node:sqlite.
// Mirrors the clinical consultation store's AES-256-GCM field codec and keyed RAMQ lookup tags
// so patient names, phone numbers, RAMQ numbers, birth dates, notes and clinical details never sit
// in plaintext inside SQLite when an at-rest encryption key is configured.
import fs from 'node:fs';
import path from 'node:path';
import { createHmac, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { assertDatabaseSetIntact, createFieldCodec } from '../consultation/store.mjs';

export const PHARMACY_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const VACCINATION_STATUSES = new Set([
  'a_appeler', 'a_confirmer', 'planifie', 'present', 'vaccine', 'absent', 'reporte', 'annule',
]);
export const BACKUP_TYPE = 'aipharmagent-vaccination';
export const LEGACY_BACKUP_TYPE = 'reclamacie-vaccination';
export const BACKUP_VERSION = 1;
export const SCHEMA_VERSION = 6;

const DOSE_NUMBER_KEYS = ['hepA', 'hepB', 'hepAB', 'dcat', 'vph'];
const DOSE_NUMBERS = ['', '1', '2', '3', '4'];
const VACCINE_KEYS = ['grippe', 'covid', 'pneumonie', 'zona', 'vrs', ...DOSE_NUMBER_KEYS, 'other'];
const SHINGRIX_LINK_KEYS = ['shingrixSecondDoseAppointmentId', 'shingrixSourceAppointmentId'];
const shingrixCreation = Symbol('shingrixCreation');
const backupRestore = Symbol('backupRestore');
const FLU_PRODUCTS = new Set(['', 'regulier', 'fluzone', 'fluad']);
const LOT_VACCINES = new Set(['grippe', 'covid', 'pneumonie', 'zona', 'vrs', ...DOSE_NUMBER_KEYS]);
const PNEUMONIA_DOSE_ANSWERS = new Set(['', 'oui', 'non', 'inconnu']);
const SHINGRIX_DOSES = new Set(['', '1', '2']);
const PRE_IMMUNIZATION_KEYS = [
  'health', 'immunosuppression', 'reactions', 'coagulation',
  'bloodProducts', 'pregnancy', 'maternalBiologics', 'precautions',
];

const CLINIC_SLOT_START = '09:00';
const CLINIC_SLOT_END = '17:30';
const CLINIC_SATURDAY_SLOT_END = '16:30';
const CLINIC_SLOT_STEP = 3;
const CLINIC_SLOT_CAPACITY = 1;

const RAMQ_TAG_CONTEXT = 'aipharmagent-vacc-ramq-v1:';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS vaccination_meta (
  pharmacy_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (pharmacy_id, key)
);

CREATE TABLE IF NOT EXISTS vaccination_settings (
  pharmacy_id TEXT PRIMARY KEY,
  pharmacist_name TEXT NOT NULL DEFAULT '',
  license_number TEXT NOT NULL DEFAULT '',
  vaccine_lots TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS vaccination_appointments (
  pharmacy_id TEXT NOT NULL,
  appointment_id TEXT NOT NULL,
  appointment_date TEXT NOT NULL,
  appointment_time TEXT NOT NULL,
  patient_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  ramq TEXT NOT NULL,
  ramq_lookup_tag TEXT,
  birth_date TEXT NOT NULL DEFAULT '',
  vaccine_grippe INTEGER NOT NULL DEFAULT 0,
  vaccine_covid INTEGER NOT NULL DEFAULT 0,
  vaccine_pneumonie INTEGER NOT NULL DEFAULT 0,
  vaccine_zona INTEGER NOT NULL DEFAULT 0,
  vaccine_vrs INTEGER NOT NULL DEFAULT 0,
  vaccine_hep_a INTEGER NOT NULL DEFAULT 0,
  vaccine_hep_b INTEGER NOT NULL DEFAULT 0,
  vaccine_hep_ab INTEGER NOT NULL DEFAULT 0,
  vaccine_dcat INTEGER NOT NULL DEFAULT 0,
  vaccine_vph INTEGER NOT NULL DEFAULT 0,
  vaccine_other INTEGER NOT NULL DEFAULT 0,
  other_vaccine TEXT NOT NULL DEFAULT '',
  vaccine_details TEXT NOT NULL DEFAULT '{}',
  call_number TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'planifie',
  notes TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  deleted_at TEXT,
  PRIMARY KEY (pharmacy_id, appointment_id)
);

CREATE INDEX IF NOT EXISTS idx_vaccination_appointments_schedule
  ON vaccination_appointments(pharmacy_id, appointment_date, appointment_time) WHERE deleted = 0;
CREATE INDEX IF NOT EXISTS idx_vaccination_appointments_ramq_tag
  ON vaccination_appointments(pharmacy_id, ramq_lookup_tag) WHERE deleted = 0;
CREATE INDEX IF NOT EXISTS idx_vaccination_appointments_updated
  ON vaccination_appointments(pharmacy_id, updated_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_vaccination_appointments_call_number
  ON vaccination_appointments(pharmacy_id, appointment_date, call_number)
  WHERE deleted = 0 AND call_number != '' AND status IN ('present', 'vaccine');

CREATE TABLE IF NOT EXISTS vaccination_interest_entries (
  pharmacy_id TEXT NOT NULL,
  interest_id TEXT NOT NULL,
  patient_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  ramq TEXT NOT NULL,
  ramq_lookup_tag TEXT,
  birth_date TEXT NOT NULL DEFAULT '',
  vaccine_grippe INTEGER NOT NULL DEFAULT 0,
  vaccine_covid INTEGER NOT NULL DEFAULT 0,
  vaccine_pneumonie INTEGER NOT NULL DEFAULT 0,
  vaccine_zona INTEGER NOT NULL DEFAULT 0,
  vaccine_vrs INTEGER NOT NULL DEFAULT 0,
  vaccine_hep_a INTEGER NOT NULL DEFAULT 0,
  vaccine_hep_b INTEGER NOT NULL DEFAULT 0,
  vaccine_hep_ab INTEGER NOT NULL DEFAULT 0,
  vaccine_dcat INTEGER NOT NULL DEFAULT 0,
  vaccine_vph INTEGER NOT NULL DEFAULT 0,
  vaccine_other INTEGER NOT NULL DEFAULT 0,
  other_vaccine TEXT NOT NULL DEFAULT '',
  vaccine_details TEXT NOT NULL DEFAULT '{}',
  notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'a_appeler',
  appointment_id TEXT,
  revision INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  deleted_at TEXT,
  PRIMARY KEY (pharmacy_id, interest_id)
);

CREATE INDEX IF NOT EXISTS idx_vaccination_interest_queue
  ON vaccination_interest_entries(pharmacy_id, status, created_at) WHERE deleted = 0;
CREATE INDEX IF NOT EXISTS idx_vaccination_interest_ramq_tag
  ON vaccination_interest_entries(pharmacy_id, ramq_lookup_tag) WHERE deleted = 0;
`;

function nowISO() {
  return new Date().toISOString();
}

function badRequest(message) {
  return Object.assign(new Error(message), { code: 'BAD_REQUEST' });
}

function nextTimestamp(previous = '') {
  return new Date(Math.max(Date.now(), (Date.parse(previous) || 0) + 1)).toISOString();
}

export function normalizeVaccinationRamq(value) {
  return String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
}

export function isValidVaccinationRamq(value) {
  return /^[A-Z]{4}\d{8}$/.test(normalizeVaccinationRamq(value));
}

function isValidDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return false;
  const date = new Date(`${value}T00:00:00`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isValidTime(value, step = 5) {
  const match = /^(\d{2}):(\d{2})$/.exec(String(value || ''));
  if (!match) return false;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  return hour < 24 && minute < 60 && minute % step === 0;
}

export function isClinicSlot(date, time) {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  const end = day === 6 ? CLINIC_SATURDAY_SLOT_END : CLINIC_SLOT_END;
  return day !== 0 && isValidTime(time, CLINIC_SLOT_STEP) && time >= CLINIC_SLOT_START && time <= end;
}

function cleanText(value, max) {
  return String(value || '').trim().slice(0, max);
}

function parseVaccineDetails(value) {
  try {
    const details = JSON.parse(value || '{}');
    return details && typeof details === 'object' && !Array.isArray(details) ? details : {};
  } catch {
    return {};
  }
}

function parseVaccineLots(value) {
  try {
    const lots = JSON.parse(value || '[]');
    return Array.isArray(lots) ? lots : [];
  } catch {
    return [];
  }
}

function strictObject(value, allowedKeys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some((key) => !allowedKeys.includes(key))) {
    throw badRequest(`${label} invalide`);
  }
  return value;
}

function boundedString(value, max, label, fallback = '') {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || value.length > max) throw badRequest(`${label} invalide`);
  return value.trim();
}

function enumValue(value, allowed, fallback, label) {
  if (value === undefined) return fallback;
  if (!allowed.includes(value)) throw badRequest(`${label} invalide`);
  return value;
}

function reviewTimestamp(value, required = false) {
  const stamp = boundedString(value, 40, 'Date de révision');
  if (!stamp && !required) return '';
  if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(stamp)
    || !isValidDate(stamp.slice(0, 10)) || Number.isNaN(Date.parse(stamp))) {
    throw badRequest('Date de révision invalide');
  }
  return stamp;
}

function normalizePreImmunization(raw) {
  const source = raw === undefined ? {} : strictObject(raw, ['answers', 'consent', 'review'], 'Évaluation prévaccinale');
  const answers = source.answers === undefined ? {} : strictObject(source.answers, PRE_IMMUNIZATION_KEYS, 'Réponses prévaccinales');
  const consent = source.consent === undefined ? {} : strictObject(source.consent, ['informationGiven', 'decision', 'givenBy', 'details', 'witness'], 'Consentement');
  const review = source.review === undefined ? {} : strictObject(source.review, ['reviewedAt', 'pharmacistName', 'licenseNumber', 'source'], 'Révision');
  if (consent.informationGiven !== undefined && typeof consent.informationGiven !== 'boolean') throw badRequest('Information donnée invalide');
  return {
    answers: Object.fromEntries(PRE_IMMUNIZATION_KEYS.map((key) => {
      const answer = answers[key] === undefined ? {} : strictObject(answers[key], ['value', 'details'], 'Réponse prévaccinale');
      return [key, {
        value: enumValue(answer.value, ['non', 'oui', 'sans-objet'], 'non', 'Réponse prévaccinale'),
        details: boundedString(answer.details, 2000, 'Détails prévaccinaux'),
      }];
    })),
    consent: {
      informationGiven: consent.informationGiven ?? true,
      decision: enumValue(consent.decision, ['consent', 'refusal', 'not-applicable'], 'consent', 'Décision'),
      givenBy: enumValue(consent.givenBy, ['patient', 'parent', 'spouse', 'mandatary', 'interested-person', 'relative', 'guardian'], 'patient', 'Auteur du consentement'),
      details: boundedString(consent.details, 2000, 'Détails du consentement'),
      witness: boundedString(consent.witness, 160, 'Témoin'),
    },
    review: {
      reviewedAt: reviewTimestamp(review.reviewedAt),
      pharmacistName: boundedString(review.pharmacistName, 160, 'Nom du pharmacien'),
      licenseNumber: boundedString(review.licenseNumber, 40, 'Numéro de permis'),
      source: enumValue(review.source, ['individual', 'bulk', ''], '', 'Source de révision'),
    },
  };
}

function lotKey(vaccine, product) {
  return `${vaccine}:${product || ''}`;
}

function normalizeRecordedLots(raw) {
  if (raw === undefined) return {};
  const source = strictObject(raw, VACCINE_KEYS, 'Lots administrés');
  return Object.fromEntries(VACCINE_KEYS.flatMap((key) => {
    if (!Object.prototype.hasOwnProperty.call(source, key)) return [];
    const lot = boundedString(source[key], 40, 'Lot administré');
    return lot ? [[key, lot]] : [];
  }));
}

function normalizeVaccineLots(raw) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > 200) throw badRequest('Lots de vaccin invalides');
  const seen = new Set();
  const lots = raw.map((item) => {
    const source = strictObject(item, ['id', 'vaccine', 'product', 'lot', 'current', 'active'], 'Lot de vaccin');
    const id = boundedString(source.id, 40, 'Identifiant de lot');
    const vaccine = boundedString(source.vaccine, 20, 'Vaccin du lot');
    const product = boundedString(source.product, 20, 'Produit du lot');
    const lot = boundedString(source.lot, 40, 'Numéro de lot');
    if (!id || !LOT_VACCINES.has(vaccine) || !lot) throw badRequest('Lot de vaccin invalide');
    if (vaccine === 'grippe' && !FLU_PRODUCTS.has(product)) throw badRequest('Produit du lot invalide');
    if (vaccine !== 'grippe' && product) throw badRequest('Produit du lot invalide');
    if (typeof source.current !== 'boolean' || typeof source.active !== 'boolean') throw badRequest('Lot de vaccin invalide');
    if (seen.has(id)) throw badRequest('Identifiant de lot dupliqué');
    seen.add(id);
    return {
      id,
      vaccine,
      product: vaccine === 'grippe' ? product : '',
      lot,
      current: source.current && source.active,
      active: source.active,
    };
  });
  const currentKeys = new Set();
  return lots.map((item) => {
    const key = lotKey(item.vaccine, item.product);
    if (!item.current || currentKeys.has(key)) return { ...item, current: false };
    currentKeys.add(key);
    return item;
  });
}

function validateSettings(raw) {
  const source = strictObject(raw, ['pharmacistName', 'licenseNumber', 'vaccineLots'], 'Paramètres');
  const settings = {
    pharmacistName: boundedString(source.pharmacistName, 160, 'Nom du pharmacien'),
    licenseNumber: boundedString(source.licenseNumber, 40, 'Numéro de permis'),
  };
  const vaccineLots = normalizeVaccineLots(source.vaccineLots);
  if (vaccineLots.length) settings.vaccineLots = vaccineLots;
  return settings;
}

function preserveShingrixLinks(details, existingDetails, mode) {
  for (const key of SHINGRIX_LINK_KEYS) {
    const stored = existingDetails?.[key] || '';
    if (details[key] && details[key] !== stored && mode !== shingrixCreation && mode !== backupRestore) {
      throw badRequest('Lien Shingrix réservé au serveur');
    }
    if (stored) details[key] = stored;
  }
  return details;
}

function normalizeVaccineDetails(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const eligibilityResults = Array.isArray(source.eligibilityResults)
    ? source.eligibilityResults.slice(0, 5).map((result) => ({
      label: cleanText(result?.label, 80),
      state: cleanText(result?.state, 20),
      text: cleanText(result?.text, 240),
    })).filter((result) => result.label
      && ['covered', 'recommended', 'not-covered', 'not-needed', 'verify'].includes(result.state)
      && result.text)
    : [];
  const vaccineKeys = VACCINE_KEYS;
  const doseSource = Object.prototype.hasOwnProperty.call(source, 'doseNumbers')
    ? strictObject(source.doseNumbers, DOSE_NUMBER_KEYS, 'Numéros de dose')
    : {};
  const doseNumbers = Object.fromEntries(DOSE_NUMBER_KEYS.map((key) => {
    if (Object.prototype.hasOwnProperty.call(doseSource, key) && !DOSE_NUMBERS.includes(doseSource[key])) {
      throw badRequest('Numéro de dose invalide');
    }
    return [key, doseSource[key] ?? ''];
  }));
  const injectionArms = {};
  const administeredVaccines = {};
  if (source.injectionArmsVersion !== undefined && source.injectionArmsVersion !== 2) {
    throw badRequest('Version des bras invalide');
  }
  const hasRightArm = vaccineKeys.some((vaccine) => source.injectionArms?.[vaccine] === 'BD');
  const useLegacyRightArm = source.injectionArmsVersion === undefined && source.injectionArm === 'BD' && !hasRightArm;
  const legacyArmKey = vaccineKeys.find((vaccine) => Object.prototype.hasOwnProperty.call(source.injectionArms || {}, vaccine));
  const injectionArm = Object.prototype.hasOwnProperty.call(source, 'injectionArm')
    ? source.injectionArm
    : (legacyArmKey ? source.injectionArms[legacyArmKey] : 'BG');
  if (injectionArm !== 'BG' && injectionArm !== 'BD') throw badRequest('Bras d’injection invalide');
  for (const vaccine of vaccineKeys) {
    const arm = Object.prototype.hasOwnProperty.call(source.injectionArms || {}, vaccine) ? source.injectionArms[vaccine] : 'BG';
    if (arm !== 'BG' && arm !== 'BD') throw badRequest('Bras d’injection invalide');
    injectionArms[vaccine] = useLegacyRightArm ? 'BD' : arm;
    if (Object.prototype.hasOwnProperty.call(source.administeredVaccines || {}, vaccine)) {
      const administered = source.administeredVaccines[vaccine];
      if (typeof administered !== 'boolean') throw badRequest('Administration du vaccin invalide');
      administeredVaccines[vaccine] = administered;
    }
  }
  const details = {
    injectionArm,
    injectionArms,
    injectionArmsVersion: 2,
    preImmunization: normalizePreImmunization(source.preImmunization),
    administeredVaccines,
    doseNumbers,
    grippeProduct: cleanText(source.grippeProduct, 20),
    pneumoniaDoseAfter65: cleanText(source.pneumoniaDoseAfter65, 20),
    shingrixDose: Object.prototype.hasOwnProperty.call(source, 'shingrixDose') ? source.shingrixDose : '',
    pneumoniaWantsCapvaxive: Boolean(source.pneumoniaWantsCapvaxive),
    fluadChsld: Boolean(source.fluadChsld ?? source.chsld),
    fluadComorbidities: Boolean(source.fluadComorbidities ?? source.comorbidities),
    fluChronicCondition: Boolean(source.fluChronicCondition),
    fluCollectiveSetting: Boolean(source.fluCollectiveSetting),
    fluPregnantSecondTrimester: Boolean(source.fluPregnantSecondTrimester),
    fluHouseholdRisk: Boolean(source.fluHouseholdRisk ?? source.householdRisk),
    fluHealthcareWorker: Boolean(source.fluHealthcareWorker ?? source.healthcareWorker),
    covidCollectiveSetting: Boolean(source.covidCollectiveSetting ?? (source.chsld || source.collectiveSetting)),
    covidImmunocompromised: Boolean(source.covidImmunocompromised ?? source.immunocompromised),
    covidDialysis: Boolean(source.covidDialysis ?? source.dialysis),
    covidChronicCondition: Boolean(source.covidChronicCondition),
    covidRemoteCommunity: Boolean(source.covidRemoteCommunity),
    covidPregnant: Boolean(source.covidPregnant),
    covidHealthcareWorker: Boolean(source.covidHealthcareWorker),
    zonaImmunocompromised: Boolean(source.zonaImmunocompromised ?? source.immunocompromised),
    chsld: Boolean(source.chsld),
    comorbidities: Boolean(source.comorbidities),
    householdRisk: Boolean(source.householdRisk),
    healthcareWorker: Boolean(source.healthcareWorker),
    collectiveSetting: Boolean(source.collectiveSetting),
    immunocompromised: Boolean(source.immunocompromised),
    dialysis: Boolean(source.dialysis),
    eligibilityResults,
  };
  const vaccineLots = normalizeRecordedLots(source.vaccineLots);
  if (Object.keys(vaccineLots).length) details.vaccineLots = vaccineLots;
  for (const key of SHINGRIX_LINK_KEYS) {
    const link = boundedString(source[key], 100, 'Lien Shingrix');
    if (link) details[key] = link;
  }
  if (!SHINGRIX_DOSES.has(details.shingrixDose)) throw badRequest('Dose de Shingrix invalide');
  if (!FLU_PRODUCTS.has(details.grippeProduct)) throw badRequest('Produit antigrippal invalide');
  if (!PNEUMONIA_DOSE_ANSWERS.has(details.pneumoniaDoseAfter65)) throw badRequest('Réponse sur la dose contre la pneumonie invalide');
  return details;
}

function validateInterest(raw, id) {
  if (!raw || typeof raw !== 'object') throw badRequest('Patient intéressé requis');
  const interest = {
    id: cleanText(raw.id || id, 100),
    name: cleanText(raw.name, 160),
    phone: cleanText(raw.phone, 40),
    ramq: normalizeVaccinationRamq(raw.ramq),
    birthDate: cleanText(raw.birthDate, 10),
    vaccines: {
      grippe: Boolean(raw.vaccines?.grippe),
      covid: Boolean(raw.vaccines?.covid),
      pneumonie: Boolean(raw.vaccines?.pneumonie),
      zona: Boolean(raw.vaccines?.zona),
      vrs: Boolean(raw.vaccines?.vrs),
      hepA: Boolean(raw.vaccines?.hepA),
      hepB: Boolean(raw.vaccines?.hepB),
      hepAB: Boolean(raw.vaccines?.hepAB),
      dcat: Boolean(raw.vaccines?.dcat),
      vph: Boolean(raw.vaccines?.vph),
      other: Boolean(raw.vaccines?.other),
    },
    vaccineDetails: normalizeVaccineDetails(raw.vaccineDetails),
    otherVaccine: cleanText(raw.otherVaccine, 160),
    notes: cleanText(raw.notes, 2000),
    revision: Number(raw.revision || 0),
  };
  if (!interest.id || interest.id !== id) throw badRequest('Identifiant invalide');
  if (!interest.name) throw badRequest('Nom requis');
  if (!interest.phone) throw badRequest('Téléphone requis');
  if (!isValidVaccinationRamq(interest.ramq)) throw badRequest('RAMQ valide requis');
  if (interest.birthDate && (!isValidDate(interest.birthDate) || interest.birthDate > nowISO().slice(0, 10))) {
    throw badRequest('Date de naissance invalide');
  }
  if (!Object.values(interest.vaccines).some(Boolean)) throw badRequest('Choisissez au moins un vaccin');
  if (interest.vaccines.other && !interest.otherVaccine) throw badRequest('Précisez le vaccin Autre');
  return interest;
}

function validateBackupInterest(raw) {
  const interest = validateInterest(raw, raw?.id);
  const status = cleanText(raw.status || 'a_appeler', 30);
  const appointmentId = cleanText(raw.appointmentId, 100);
  if (!['a_appeler', 'planifie'].includes(status)) throw badRequest('Backup invalide: statut de liste d’attente invalide');
  if (status === 'planifie' && !appointmentId) throw badRequest('Backup invalide: rendez-vous lié requis');
  return { ...interest, status, appointmentId };
}

function validateAppointment(raw, id) {
  if (!raw || typeof raw !== 'object') throw badRequest('Rendez-vous requis');
  const appointment = {
    id: cleanText(raw.id || id, 100),
    date: cleanText(raw.date, 10),
    time: cleanText(raw.time, 5),
    name: cleanText(raw.name, 160),
    phone: cleanText(raw.phone, 40),
    ramq: normalizeVaccinationRamq(raw.ramq),
    birthDate: cleanText(raw.birthDate, 10),
    vaccines: {
      grippe: Boolean(raw.vaccines?.grippe),
      covid: Boolean(raw.vaccines?.covid),
      pneumonie: Boolean(raw.vaccines?.pneumonie),
      zona: Boolean(raw.vaccines?.zona),
      vrs: Boolean(raw.vaccines?.vrs),
      hepA: Boolean(raw.vaccines?.hepA),
      hepB: Boolean(raw.vaccines?.hepB),
      hepAB: Boolean(raw.vaccines?.hepAB),
      dcat: Boolean(raw.vaccines?.dcat),
      vph: Boolean(raw.vaccines?.vph),
      other: Boolean(raw.vaccines?.other),
    },
    vaccineDetails: normalizeVaccineDetails(raw.vaccineDetails),
    otherVaccine: cleanText(raw.otherVaccine, 160),
    callNumber: cleanText(raw.callNumber, 12).replace(/[^\d]/g, ''),
    status: cleanText(raw.status || 'planifie', 30),
    notes: cleanText(raw.notes, 2000),
    revision: Number(raw.revision || 0),
    createdAt: cleanText(raw.createdAt, 40),
  };
  if (!appointment.id || appointment.id !== id) throw badRequest('Identifiant invalide');
  if (!isValidDate(appointment.date)) throw badRequest('Date invalide');
  if (!isValidTime(appointment.time, 1)) throw badRequest('Heure invalide');
  if (!appointment.name) throw badRequest('Nom requis');
  if (!appointment.phone) throw badRequest('Téléphone requis');
  if (!isValidVaccinationRamq(appointment.ramq)) throw badRequest('RAMQ valide requis');
  if (appointment.birthDate && (!isValidDate(appointment.birthDate) || appointment.birthDate > nowISO().slice(0, 10))) {
    throw badRequest('Date de naissance invalide');
  }
  if (!Object.values(appointment.vaccines).some(Boolean)) throw badRequest('Choisissez au moins un vaccin');
  if (appointment.vaccines.other && !appointment.otherVaccine) throw badRequest('Précisez le vaccin Autre');
  if (!VACCINATION_STATUSES.has(appointment.status)) throw badRequest('Statut invalide');
  if (appointment.callNumber && !['present', 'vaccine'].includes(appointment.status)) {
    throw badRequest('Marquez le patient présent avant d’entrer le numéro');
  }
  return appointment;
}

function shingrixTargetDate(date) {
  if (!isValidDate(date)) throw badRequest('Date du rendez-vous source invalide');
  const original = new Date(`${date}T00:00:00Z`);
  const target = new Date(original);
  target.setUTCDate(1);
  target.setUTCMonth(target.getUTCMonth() + 6);
  const last = new Date(target);
  last.setUTCMonth(last.getUTCMonth() + 1);
  last.setUTCDate(0);
  target.setUTCDate(Math.min(original.getUTCDate(), last.getUTCDate()));
  return target;
}

export class VaccinationStore {
  constructor(source, { dbEncryptionKey = null } = {}) {
    if (source && typeof source === 'object' && source.db) {
      this.db = source.db;
      this.ownsDb = false;
      this.codec = source.codec ?? (dbEncryptionKey !== null && dbEncryptionKey !== undefined ? createFieldCodec(dbEncryptionKey) : null);
      this.key = source.key ? Buffer.from(source.key) : (this.codec ? Buffer.from(dbEncryptionKey) : null);
    } else {
      if (typeof source !== 'string' || !source) throw new Error('Vaccination store path required');
      assertDatabaseSetIntact(source, 'store');
      this.ownsDb = true;
      this.codec = dbEncryptionKey !== null && dbEncryptionKey !== undefined ? createFieldCodec(dbEncryptionKey) : null;
      this.key = this.codec ? Buffer.from(dbEncryptionKey) : null;
      if (source !== ':memory:') fs.mkdirSync(path.dirname(source), { recursive: true, mode: 0o700 });
      this.db = new DatabaseSync(source);
      try {
        this.db.exec('PRAGMA busy_timeout = 5000');
        this.db.exec('PRAGMA synchronous = FULL');
        for (let attempt = 0; ; attempt += 1) {
          try { this.db.exec('PRAGMA journal_mode = WAL'); break; } catch (error) {
            if (attempt >= 7 || !/locked|busy/i.test(String(error?.message || ''))) throw error;
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 * (attempt + 1));
          }
        }
        this.db.exec('PRAGMA foreign_keys = ON');
        if (source !== ':memory:') {
          try { fs.chmodSync(source, 0o600); } catch { /* sidecars optional */ }
        }
      } catch (error) {
        try { this.db.close(); } catch { /* already closed */ }
        throw error;
      }
    }

    try {
      this.db.exec(SCHEMA);
      if (!this.codec) {
        const encrypted = this.db.prepare(`
          SELECT 1 FROM vaccination_appointments
          WHERE patient_name LIKE 'enc:v1:%' OR ramq LIKE 'enc:v1:%'
          LIMIT 1
        `).get() ?? this.db.prepare(`
          SELECT 1 FROM vaccination_interest_entries
          WHERE patient_name LIKE 'enc:v1:%' OR ramq LIKE 'enc:v1:%'
          LIMIT 1
        `).get();
        if (encrypted) throw new Error('db-encryption-key-required');
      }
      this.inTransaction = false;
    } catch (error) {
      if (this.ownsDb) {
        try { this.db.close(); } catch { /* already closed */ }
      }
      throw error;
    }
  }

  get isEncrypted() {
    return Boolean(this.codec);
  }

  close() {
    if (this.ownsDb) this.db.close();
  }

  #assertPharmacyId(pharmacyId) {
    if (typeof pharmacyId !== 'string' || !PHARMACY_ID_PATTERN.test(pharmacyId)) {
      throw badRequest('Identifiant de pharmacie manquant ou invalide');
    }
    return pharmacyId;
  }

  #encode(value) {
    const text = String(value ?? '');
    return this.codec ? this.codec.encrypt(text) : text;
  }

  #decode(value) {
    const text = value === null || value === undefined ? '' : String(value);
    return this.codec ? this.codec.decrypt(text) : text;
  }

  #ramqTag(pharmacyId, ramq) {
    const normalized = normalizeVaccinationRamq(ramq);
    if (!normalized) return null;
    if (!this.key) return normalized;
    return createHmac('sha256', this.key).update(`${RAMQ_TAG_CONTEXT}${pharmacyId}:${normalized}`).digest('hex');
  }

  #tx(fn) {
    if (this.inTransaction) return fn();
    this.db.exec('BEGIN IMMEDIATE');
    this.inTransaction = true;
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { /* nothing to roll back */ }
      throw error;
    } finally {
      this.inTransaction = false;
    }
  }

  #ensureTenant(pharmacyId) {
    this.#assertPharmacyId(pharmacyId);
    this.db.prepare('INSERT OR IGNORE INTO vaccination_settings(pharmacy_id) VALUES (?)').run(pharmacyId);
    const currentVersion = Number(this.#getMeta(pharmacyId, 'schema_version') || 0);
    if (currentVersion < SCHEMA_VERSION) this.#setMeta(pharmacyId, 'schema_version', String(SCHEMA_VERSION));
    if (!this.#getMeta(pharmacyId, 'manifest_updated_at')) this.#setMeta(pharmacyId, 'manifest_updated_at', nowISO());
  }

  #getMeta(pharmacyId, key) {
    const row = this.db.prepare('SELECT value FROM vaccination_meta WHERE pharmacy_id = ? AND key = ?').get(pharmacyId, key);
    return row ? row.value : null;
  }

  #setMeta(pharmacyId, key, value) {
    this.db.prepare(`
      INSERT INTO vaccination_meta(pharmacy_id, key, value) VALUES (?, ?, ?)
      ON CONFLICT(pharmacy_id, key) DO UPDATE SET value = excluded.value
    `).run(pharmacyId, key, String(value));
  }

  #bumpManifest(pharmacyId) {
    const stamp = nextTimestamp(this.#getMeta(pharmacyId, 'manifest_updated_at') || '');
    this.#setMeta(pharmacyId, 'manifest_updated_at', stamp);
    return stamp;
  }

  #rowToAppointment(row) {
    if (!row) return null;
    return {
      id: row.appointment_id,
      date: row.appointment_date,
      time: row.appointment_time,
      name: this.#decode(row.patient_name),
      phone: this.#decode(row.phone),
      ramq: this.#decode(row.ramq),
      birthDate: this.#decode(row.birth_date),
      vaccines: {
        grippe: Boolean(row.vaccine_grippe),
        covid: Boolean(row.vaccine_covid),
        pneumonie: Boolean(row.vaccine_pneumonie),
        zona: Boolean(row.vaccine_zona),
        vrs: Boolean(row.vaccine_vrs),
        hepA: Boolean(row.vaccine_hep_a),
        hepB: Boolean(row.vaccine_hep_b),
        hepAB: Boolean(row.vaccine_hep_ab),
        dcat: Boolean(row.vaccine_dcat),
        vph: Boolean(row.vaccine_vph),
        other: Boolean(row.vaccine_other),
      },
      vaccineDetails: normalizeVaccineDetails(parseVaccineDetails(this.#decode(row.vaccine_details))),
      otherVaccine: this.#decode(row.other_vaccine),
      callNumber: row.call_number || '',
      status: row.status,
      notes: this.#decode(row.notes),
      revision: Number(row.revision || 0),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  #rowToInterest(row) {
    if (!row) return null;
    return {
      id: row.interest_id,
      name: this.#decode(row.patient_name),
      phone: this.#decode(row.phone),
      ramq: this.#decode(row.ramq),
      birthDate: this.#decode(row.birth_date),
      vaccines: {
        grippe: Boolean(row.vaccine_grippe),
        covid: Boolean(row.vaccine_covid),
        pneumonie: Boolean(row.vaccine_pneumonie),
        zona: Boolean(row.vaccine_zona),
        vrs: Boolean(row.vaccine_vrs),
        hepA: Boolean(row.vaccine_hep_a),
        hepB: Boolean(row.vaccine_hep_b),
        hepAB: Boolean(row.vaccine_hep_ab),
        dcat: Boolean(row.vaccine_dcat),
        vph: Boolean(row.vaccine_vph),
        other: Boolean(row.vaccine_other),
      },
      vaccineDetails: normalizeVaccineDetails(parseVaccineDetails(this.#decode(row.vaccine_details))),
      otherVaccine: this.#decode(row.other_vaccine),
      notes: this.#decode(row.notes),
      status: row.status,
      appointmentId: row.appointment_id || '',
      revision: Number(row.revision || 0),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  #countSlotOccupancy(pharmacyId, date, time, excludeId = '') {
    return this.db.prepare(`
      SELECT COUNT(*) AS n FROM vaccination_appointments
      WHERE pharmacy_id = ? AND deleted = 0 AND status != 'annule'
        AND appointment_date = ? AND appointment_time = ? AND appointment_id != ?
    `).get(pharmacyId, date, time, excludeId).n;
  }

  #duplicateCallNumber(pharmacyId, appointment) {
    if (!appointment.callNumber || !['present', 'vaccine'].includes(appointment.status)) return null;
    const row = this.db.prepare(`
      SELECT patient_name FROM vaccination_appointments
      WHERE pharmacy_id = ? AND deleted = 0 AND appointment_date = ? AND call_number = ?
        AND appointment_id != ? AND status IN ('present', 'vaccine')
      LIMIT 1
    `).get(pharmacyId, appointment.date, appointment.callNumber, appointment.id);
    return row ? { patientName: this.#decode(row.patient_name) } : null;
  }

  reencryptAll() {
    if (!this.codec) throw new Error('db-encryption-key-required');
    return this.#tx(() => {
      let appointments = 0;
      let interests = 0;
      const encrypted = (value) => typeof value === 'string' && value.startsWith('enc:v1:');
      const apptRows = this.db.prepare('SELECT * FROM vaccination_appointments').all();
      const updateAppt = this.db.prepare(`
        UPDATE vaccination_appointments
        SET patient_name = ?, phone = ?, ramq = ?, ramq_lookup_tag = ?,
            birth_date = ?, other_vaccine = ?, vaccine_details = ?, notes = ?
        WHERE pharmacy_id = ? AND appointment_id = ?
      `);
      for (const row of apptRows) {
        const decodedRamq = this.#decode(row.ramq);
        const expectedTag = this.#ramqTag(row.pharmacy_id, decodedRamq);
        if (encrypted(row.patient_name) && encrypted(row.phone) && encrypted(row.ramq)
          && encrypted(row.birth_date) && encrypted(row.other_vaccine)
          && encrypted(row.vaccine_details) && encrypted(row.notes)
          && row.ramq_lookup_tag === expectedTag) {
          continue;
        }
        updateAppt.run(
          this.#encode(this.#decode(row.patient_name)),
          this.#encode(this.#decode(row.phone)),
          this.#encode(decodedRamq),
          expectedTag,
          this.#encode(this.#decode(row.birth_date)),
          this.#encode(this.#decode(row.other_vaccine)),
          this.#encode(this.#decode(row.vaccine_details)),
          this.#encode(this.#decode(row.notes)),
          row.pharmacy_id,
          row.appointment_id,
        );
        appointments += 1;
      }

      const interestRows = this.db.prepare('SELECT * FROM vaccination_interest_entries').all();
      const updateInterest = this.db.prepare(`
        UPDATE vaccination_interest_entries
        SET patient_name = ?, phone = ?, ramq = ?, ramq_lookup_tag = ?,
            birth_date = ?, other_vaccine = ?, vaccine_details = ?, notes = ?
        WHERE pharmacy_id = ? AND interest_id = ?
      `);
      for (const row of interestRows) {
        const decodedRamq = this.#decode(row.ramq);
        const expectedTag = this.#ramqTag(row.pharmacy_id, decodedRamq);
        if (encrypted(row.patient_name) && encrypted(row.phone) && encrypted(row.ramq)
          && encrypted(row.birth_date) && encrypted(row.other_vaccine)
          && encrypted(row.vaccine_details) && encrypted(row.notes)
          && row.ramq_lookup_tag === expectedTag) {
          continue;
        }
        updateInterest.run(
          this.#encode(this.#decode(row.patient_name)),
          this.#encode(this.#decode(row.phone)),
          this.#encode(decodedRamq),
          expectedTag,
          this.#encode(this.#decode(row.birth_date)),
          this.#encode(this.#decode(row.other_vaccine)),
          this.#encode(this.#decode(row.vaccine_details)),
          this.#encode(this.#decode(row.notes)),
          row.pharmacy_id,
          row.interest_id,
        );
        interests += 1;
      }
      return { appointments, interests };
    });
  }

  getSettings(pharmacyId) {
    this.#ensureTenant(pharmacyId);
    const row = this.db.prepare('SELECT * FROM vaccination_settings WHERE pharmacy_id = ?').get(pharmacyId);
    const vaccineLots = normalizeVaccineLots(parseVaccineLots(row.vaccine_lots));
    return {
      settings: {
        pharmacistName: row.pharmacist_name,
        licenseNumber: row.license_number,
        ...(vaccineLots.length ? { vaccineLots } : {}),
      },
      baseUpdatedAt: row.updated_at,
    };
  }

  putSettings(pharmacyId, raw, baseUpdatedAt) {
    this.#ensureTenant(pharmacyId);
    const settings = validateSettings(raw);
    if (typeof baseUpdatedAt !== 'string' || baseUpdatedAt.length > 40) throw badRequest('Révision des paramètres requise');
    return this.#tx(() => {
      const current = this.getSettings(pharmacyId);
      if (current.baseUpdatedAt !== baseUpdatedAt) {
        throw Object.assign(new Error('Paramètres modifiés sur un autre poste'), {
          code: 'CONFLICT',
          remoteUpdatedAt: current.baseUpdatedAt,
        });
      }
      const updatedAt = nextTimestamp(current.baseUpdatedAt);
      this.db.prepare(`
        UPDATE vaccination_settings
        SET pharmacist_name = ?, license_number = ?, vaccine_lots = ?, updated_at = ?
        WHERE pharmacy_id = ?
      `).run(settings.pharmacistName, settings.licenseNumber, JSON.stringify(settings.vaccineLots || []), updatedAt, pharmacyId);
      return { ...this.getSettings(pharmacyId), manifestUpdatedAt: this.#bumpManifest(pharmacyId) };
    });
  }

  bulkReviewPreImmunization(pharmacyId, raw) {
    this.#ensureTenant(pharmacyId);
    const source = strictObject(raw, ['pharmacistName', 'licenseNumber', 'reviewedAt'], 'Révision en lot');
    const reviewer = validateSettings({ pharmacistName: source.pharmacistName, licenseNumber: source.licenseNumber });
    if (!reviewer.pharmacistName || !reviewer.licenseNumber) throw badRequest('Pharmacien et permis requis');
    const reviewedAt = source.reviewedAt === undefined ? nowISO() : reviewTimestamp(source.reviewedAt, true);
    const review = { ...reviewer, reviewedAt, source: 'bulk' };
    return this.#tx(() => {
      const updatedAt = nextTimestamp(this.#getMeta(pharmacyId, 'manifest_updated_at') || '');
      const counts = { appointments: 0, interests: 0 };
      for (const [table, idColumn, collection] of [
        ['vaccination_appointments', 'appointment_id', 'appointments'],
        ['vaccination_interest_entries', 'interest_id', 'interests'],
      ]) {
        const rows = this.db.prepare(`SELECT ${idColumn}, vaccine_details FROM ${table} WHERE pharmacy_id = ? AND deleted = 0`).all(pharmacyId);
        const update = this.db.prepare(`
          UPDATE ${table} SET vaccine_details = ?, revision = revision + 1, updated_at = ?
          WHERE pharmacy_id = ? AND ${idColumn} = ? AND deleted = 0
        `);
        for (const row of rows) {
          const details = normalizeVaccineDetails(parseVaccineDetails(this.#decode(row.vaccine_details)));
          details.preImmunization.review = review;
          update.run(this.#encode(JSON.stringify(details)), updatedAt, pharmacyId, row[idColumn]);
          counts[collection] += 1;
        }
      }
      this.#setMeta(pharmacyId, 'manifest_updated_at', updatedAt);
      return { pharmacyId, ...counts, review, manifestUpdatedAt: updatedAt };
    });
  }

  listAppointments(pharmacyId, { date = '' } = {}) {
    this.#ensureTenant(pharmacyId);
    const rows = date
      ? this.db.prepare('SELECT * FROM vaccination_appointments WHERE pharmacy_id = ? AND deleted = 0 AND appointment_date = ?').all(pharmacyId, date)
      : this.db.prepare('SELECT * FROM vaccination_appointments WHERE pharmacy_id = ? AND deleted = 0').all(pharmacyId);
    return rows.map((row) => this.#rowToAppointment(row)).sort((a, b) => (
      a.date.localeCompare(b.date)
      || a.time.localeCompare(b.time)
      || a.name.localeCompare(b.name, 'fr-CA', { sensitivity: 'base' })
    ));
  }

  getAppointment(pharmacyId, id) {
    this.#ensureTenant(pharmacyId);
    const row = this.db.prepare('SELECT * FROM vaccination_appointments WHERE pharmacy_id = ? AND appointment_id = ? AND deleted = 0').get(pharmacyId, id);
    return this.#rowToAppointment(row);
  }

  putAppointment(pharmacyId, raw, id, expectedRevision, interestLink = null, mode = null) {
    const appointment = validateAppointment(raw, id);
    return this.#tx(() => {
      this.#ensureTenant(pharmacyId);
      const existing = this.db.prepare(`
        SELECT revision, deleted, appointment_date, appointment_time, status, vaccine_details, created_at
        FROM vaccination_appointments WHERE pharmacy_id = ? AND appointment_id = ?
      `).get(pharmacyId, id);
      const existingDetails = existing ? parseVaccineDetails(this.#decode(existing.vaccine_details)) : null;
      preserveShingrixLinks(appointment.vaccineDetails, existingDetails, mode);
      if (existing?.deleted) throw Object.assign(new Error('Rendez-vous supprimé'), { code: 'GONE' });
      const base = Number(expectedRevision ?? appointment.revision ?? 0);
      const remoteRevision = existing ? Number(existing.revision) : 0;
      if (remoteRevision !== base) {
        throw Object.assign(new Error('Rendez-vous modifié sur un autre poste'), { code: 'CONFLICT', remoteRevision });
      }
      const nextRevision = remoteRevision + 1;
      const updatedAt = nowISO();
      const createdAt = existing ? existing.created_at : (appointment.createdAt || updatedAt);
      let linkedInterest = null;
      const scheduleChanged = !existing || existing.appointment_date !== appointment.date || existing.appointment_time !== appointment.time;
      if (scheduleChanged && !isClinicSlot(appointment.date, appointment.time)) {
        throw badRequest('Choisissez un créneau de 3 minutes: lundi au vendredi de 09:00 à 17:30, samedi de 09:00 à 16:30; fermé le dimanche');
      }
      if (interestLink?.id) {
        linkedInterest = this.db.prepare(`
          SELECT revision, status, deleted FROM vaccination_interest_entries WHERE pharmacy_id = ? AND interest_id = ?
        `).get(pharmacyId, interestLink.id);
        if (!linkedInterest || linkedInterest.deleted || linkedInterest.status !== 'a_appeler') {
          throw Object.assign(new Error('Patient déjà retiré de la liste d’attente'), {
            code: 'CONFLICT',
            remoteRevision: Number(linkedInterest?.revision || 0),
          });
        }
        if (Number(linkedInterest.revision) !== Number(interestLink.expectedRevision)) {
          throw Object.assign(new Error('Patient modifié sur un autre poste'), {
            code: 'CONFLICT',
            remoteRevision: Number(linkedInterest.revision),
          });
        }
      }

      if ((scheduleChanged || existing?.status === 'annule') && appointment.status !== 'annule'
        && this.#countSlotOccupancy(pharmacyId, appointment.date, appointment.time, id) >= CLINIC_SLOT_CAPACITY) {
        throw Object.assign(new Error('Ce créneau est déjà pris'), { code: 'CONFLICT', remoteRevision });
      }
      const duplicate = this.#duplicateCallNumber(pharmacyId, appointment);
      if (duplicate) {
        throw Object.assign(new Error(`Le numéro ${appointment.callNumber} est déjà utilisé par ${duplicate.patientName}`), {
          code: 'CONFLICT',
          remoteRevision,
        });
      }
      try {
        this.db.prepare(`
          INSERT INTO vaccination_appointments(
            pharmacy_id, appointment_id, appointment_date, appointment_time, patient_name, phone, ramq, ramq_lookup_tag,
            birth_date, vaccine_grippe, vaccine_covid, vaccine_pneumonie, vaccine_zona, vaccine_vrs,
            vaccine_hep_a, vaccine_hep_b, vaccine_hep_ab, vaccine_dcat, vaccine_vph, vaccine_other,
            other_vaccine, vaccine_details, call_number, status, notes,
            revision, created_at, updated_at, deleted, deleted_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL)
          ON CONFLICT(pharmacy_id, appointment_id) DO UPDATE SET
            appointment_date = excluded.appointment_date,
            appointment_time = excluded.appointment_time,
            patient_name = excluded.patient_name,
            phone = excluded.phone,
            ramq = excluded.ramq,
            ramq_lookup_tag = excluded.ramq_lookup_tag,
            birth_date = excluded.birth_date,
            vaccine_grippe = excluded.vaccine_grippe,
            vaccine_covid = excluded.vaccine_covid,
            vaccine_pneumonie = excluded.vaccine_pneumonie,
            vaccine_zona = excluded.vaccine_zona,
            vaccine_vrs = excluded.vaccine_vrs,
            vaccine_hep_a = excluded.vaccine_hep_a,
            vaccine_hep_b = excluded.vaccine_hep_b,
            vaccine_hep_ab = excluded.vaccine_hep_ab,
            vaccine_dcat = excluded.vaccine_dcat,
            vaccine_vph = excluded.vaccine_vph,
            vaccine_other = excluded.vaccine_other,
            other_vaccine = excluded.other_vaccine,
            vaccine_details = excluded.vaccine_details,
            call_number = excluded.call_number,
            status = excluded.status,
            notes = excluded.notes,
            revision = excluded.revision,
            updated_at = excluded.updated_at,
            deleted = 0,
            deleted_at = NULL
        `).run(
          pharmacyId,
          id,
          appointment.date,
          appointment.time,
          this.#encode(appointment.name),
          this.#encode(appointment.phone),
          this.#encode(appointment.ramq),
          this.#ramqTag(pharmacyId, appointment.ramq),
          this.#encode(appointment.birthDate),
          Number(appointment.vaccines.grippe),
          Number(appointment.vaccines.covid),
          Number(appointment.vaccines.pneumonie),
          Number(appointment.vaccines.zona),
          Number(appointment.vaccines.vrs),
          ...DOSE_NUMBER_KEYS.map((key) => Number(appointment.vaccines[key])),
          Number(appointment.vaccines.other),
          this.#encode(appointment.otherVaccine),
          this.#encode(JSON.stringify(appointment.vaccineDetails)),
          appointment.callNumber,
          appointment.status,
          this.#encode(appointment.notes),
          nextRevision,
          createdAt,
          updatedAt,
        );
      } catch (error) {
        if (String(error.message || '').includes('idx_vaccination_appointments_call_number')) {
          throw Object.assign(new Error(`Le numéro ${appointment.callNumber} est déjà utilisé`), {
            code: 'CONFLICT',
            remoteRevision,
          });
        }
        throw error;
      }
      if (linkedInterest) {
        const result = this.db.prepare(`
          UPDATE vaccination_interest_entries
          SET status = 'planifie', appointment_id = ?, revision = revision + 1, updated_at = ?
          WHERE pharmacy_id = ? AND interest_id = ? AND revision = ? AND status = 'a_appeler' AND deleted = 0
        `).run(id, updatedAt, pharmacyId, interestLink.id, interestLink.expectedRevision);
        if (result.changes !== 1) {
          throw Object.assign(new Error('Patient modifié sur un autre poste'), {
            code: 'CONFLICT',
            remoteRevision: Number(linkedInterest.revision),
          });
        }
      }
      const manifestUpdatedAt = this.#bumpManifest(pharmacyId);
      return {
        appointment: this.getAppointment(pharmacyId, id),
        interest: interestLink?.id ? this.getInterest(pharmacyId, interestLink.id) : null,
        manifestUpdatedAt,
      };
    });
  }

  scheduleShingrixSecondDose(pharmacyId, id, expectedRevision) {
    this.#ensureTenant(pharmacyId);
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw badRequest('Révision attendue invalide');
    return this.#tx(() => {
      const source = this.getAppointment(pharmacyId, id);
      if (!source) throw Object.assign(new Error('Rendez-vous introuvable ou supprimé'), { code: 'GONE' });
      if (source.revision !== expectedRevision) {
        throw Object.assign(new Error('Rendez-vous modifié sur un autre poste'), {
          code: 'CONFLICT',
          remoteRevision: source.revision,
        });
      }
      if (!source.vaccines.zona || source.vaccineDetails.shingrixDose !== '1' || source.status === 'annule') {
        throw badRequest('Le rendez-vous source doit être une première dose de Shingrix non annulée');
      }
      let linked = source.vaccineDetails.shingrixSecondDoseAppointmentId || '';
      if (!linked) {
        const rows = this.db.prepare('SELECT appointment_id, vaccine_details FROM vaccination_appointments WHERE pharmacy_id = ?').all(pharmacyId);
        for (const row of rows) {
          const parsed = parseVaccineDetails(this.#decode(row.vaccine_details));
          if (parsed.shingrixSourceAppointmentId === id) {
            linked = row.appointment_id;
            break;
          }
        }
      }
      if (linked) {
        return {
          sourceAppointment: source,
          appointment: this.getAppointment(pharmacyId, linked),
          alreadyScheduled: true,
          manifestUpdatedAt: this.#getMeta(pharmacyId, 'manifest_updated_at'),
        };
      }
      const target = shingrixTargetDate(source.date);
      const limit = new Date(target);
      limit.setUTCFullYear(limit.getUTCFullYear() + 1);
      let slot = null;
      for (const day = new Date(target); day < limit && !slot; day.setUTCDate(day.getUTCDate() + 1)) {
        if (![1, 3, 4].includes(day.getUTCDay())) continue;
        const date = day.toISOString().slice(0, 10);
        for (let minute = 15 * 60; minute <= 17 * 60 + 30; minute += CLINIC_SLOT_STEP) {
          const time = `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
          if (isClinicSlot(date, time) && this.#countSlotOccupancy(pharmacyId, date, time) < CLINIC_SLOT_CAPACITY) {
            slot = { date, time };
            break;
          }
        }
      }
      if (!slot) {
        throw Object.assign(new Error('Aucun créneau libre pour la deuxième dose dans un an'), {
          code: 'CONFLICT',
          remoteRevision: source.revision,
        });
      }
      const followupId = randomUUID();
      const created = this.putAppointment(pharmacyId, {
        id: followupId,
        ...slot,
        name: source.name,
        phone: source.phone,
        ramq: source.ramq,
        birthDate: source.birthDate,
        vaccines: { zona: true },
        status: 'planifie',
        notes: '',
        vaccineDetails: { shingrixDose: '2', shingrixSourceAppointmentId: id },
      }, followupId, 0, null, shingrixCreation).appointment;
      const details = { ...source.vaccineDetails, shingrixSecondDoseAppointmentId: followupId };
      this.db.prepare(`
        UPDATE vaccination_appointments SET vaccine_details = ?, revision = revision + 1, updated_at = ?
        WHERE pharmacy_id = ? AND appointment_id = ?
      `).run(this.#encode(JSON.stringify(details)), nextTimestamp(source.updatedAt), pharmacyId, id);
      return {
        sourceAppointment: this.getAppointment(pharmacyId, id),
        appointment: created,
        alreadyScheduled: false,
        manifestUpdatedAt: this.#bumpManifest(pharmacyId),
      };
    });
  }

  returnAppointmentToInterest(pharmacyId, raw, id, expectedRevision, interestLink = {}) {
    this.#ensureTenant(pharmacyId);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw badRequest('Rendez-vous requis');
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw badRequest('Révision attendue invalide');
    return this.#tx(() => {
      const source = this.getAppointment(pharmacyId, id);
      if (!source) throw Object.assign(new Error('Rendez-vous introuvable ou supprimé'), { code: 'GONE' });
      if (source.revision !== expectedRevision) {
        throw Object.assign(new Error('Rendez-vous modifié sur un autre poste'), {
          code: 'CONFLICT',
          remoteRevision: source.revision,
        });
      }
      if (!['planifie', 'present', 'absent'].includes(source.status)) {
        throw Object.assign(new Error('Ce rendez-vous ne peut pas retourner à la liste d’attente'), {
          code: 'CONFLICT',
          remoteRevision: source.revision,
        });
      }
      const linked = this.db.prepare(`
        SELECT * FROM vaccination_interest_entries WHERE pharmacy_id = ? AND appointment_id = ? AND deleted = 0
      `).all(pharmacyId, id);
      if (linked.length > 1 || (linked.length === 1 && linked[0].status !== 'planifie')) {
        throw Object.assign(new Error('Liens de liste d’attente ambigus ou invalides'), {
          code: 'CONFLICT',
          remoteRevision: source.revision,
        });
      }
      const existing = linked[0];
      if (interestLink.id != null && (!existing || interestLink.id !== existing.interest_id)) {
        throw Object.assign(new Error('Patient lié différent ou introuvable'), {
          code: 'CONFLICT',
          remoteRevision: Number(existing?.revision || 0),
        });
      }
      if (existing && (!Number.isSafeInteger(interestLink.expectedRevision) || interestLink.expectedRevision < 0)) {
        throw badRequest('Révision de liste d’attente requise et valide');
      }
      if (existing && Number(existing.revision) !== interestLink.expectedRevision) {
        throw Object.assign(new Error('Patient modifié sur un autre poste'), {
          code: 'CONFLICT',
          remoteRevision: Number(existing.revision),
        });
      }
      if (raw.vaccineDetails && Object.prototype.hasOwnProperty.call(raw.vaccineDetails, 'doseNumbers')) {
        normalizeVaccineDetails({ doseNumbers: raw.vaccineDetails.doseNumbers });
      }
      const details = raw.vaccineDetails === undefined ? source.vaccineDetails : {
        ...source.vaccineDetails,
        ...raw.vaccineDetails,
        doseNumbers: { ...source.vaccineDetails.doseNumbers, ...raw.vaccineDetails?.doseNumbers },
        injectionArms: { ...source.vaccineDetails.injectionArms, ...raw.vaccineDetails?.injectionArms },
        administeredVaccines: { ...source.vaccineDetails.administeredVaccines, ...raw.vaccineDetails?.administeredVaccines },
      };
      const edited = { ...source, ...raw, vaccineDetails: details };
      if (String(edited.notes || '').trim().length > 2000) throw badRequest('Notes trop longues (maximum 2000 caractères)');
      const appointment = validateAppointment({ ...edited, date: source.date, time: source.time, status: 'annule', callNumber: '' }, id);
      preserveShingrixLinks(appointment.vaccineDetails, source.vaccineDetails);
      const interestId = existing?.interest_id || randomUUID();
      let notes = appointment.notes;
      const existingNotes = existing ? this.#decode(existing.notes) : '';
      if (existingNotes && existingNotes !== notes) {
        notes = `${notes}${notes ? '\n\n' : ''}[Notes de la liste d’attente précédente]\n${existingNotes}`;
      }
      if (notes.length > 2000) throw badRequest('Notes combinées trop longues (maximum 2000 caractères)');
      const interest = validateInterest({ ...appointment, id: interestId, notes }, interestId);
      const updatedAt = nowISO();
      const interestResult = this.db.prepare(`
        INSERT INTO vaccination_interest_entries(
          pharmacy_id, interest_id, patient_name, phone, ramq, ramq_lookup_tag, birth_date,
          vaccine_grippe, vaccine_covid, vaccine_pneumonie, vaccine_zona, vaccine_vrs,
          vaccine_hep_a, vaccine_hep_b, vaccine_hep_ab, vaccine_dcat, vaccine_vph, vaccine_other,
          other_vaccine, vaccine_details, notes, status, appointment_id, revision,
          created_at, updated_at, deleted, deleted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'a_appeler', NULL, ?, ?, ?, 0, NULL)
        ON CONFLICT(pharmacy_id, interest_id) DO UPDATE SET
          patient_name = excluded.patient_name,
          phone = excluded.phone,
          ramq = excluded.ramq,
          ramq_lookup_tag = excluded.ramq_lookup_tag,
          birth_date = excluded.birth_date,
          vaccine_grippe = excluded.vaccine_grippe,
          vaccine_covid = excluded.vaccine_covid,
          vaccine_pneumonie = excluded.vaccine_pneumonie,
          vaccine_zona = excluded.vaccine_zona,
          vaccine_vrs = excluded.vaccine_vrs,
          vaccine_hep_a = excluded.vaccine_hep_a,
          vaccine_hep_b = excluded.vaccine_hep_b,
          vaccine_hep_ab = excluded.vaccine_hep_ab,
          vaccine_dcat = excluded.vaccine_dcat,
          vaccine_vph = excluded.vaccine_vph,
          vaccine_other = excluded.vaccine_other,
          other_vaccine = excluded.other_vaccine,
          vaccine_details = excluded.vaccine_details,
          notes = excluded.notes,
          status = 'a_appeler',
          appointment_id = NULL,
          revision = excluded.revision,
          updated_at = excluded.updated_at
        WHERE vaccination_interest_entries.deleted = 0
          AND vaccination_interest_entries.status = 'planifie'
          AND vaccination_interest_entries.appointment_id = ?
          AND vaccination_interest_entries.revision = ?
      `).run(
        pharmacyId,
        interestId,
        this.#encode(interest.name),
        this.#encode(interest.phone),
        this.#encode(interest.ramq),
        this.#ramqTag(pharmacyId, interest.ramq),
        this.#encode(interest.birthDate),
        Number(interest.vaccines.grippe),
        Number(interest.vaccines.covid),
        Number(interest.vaccines.pneumonie),
        Number(interest.vaccines.zona),
        Number(interest.vaccines.vrs),
        ...DOSE_NUMBER_KEYS.map((key) => Number(interest.vaccines[key])),
        Number(interest.vaccines.other),
        this.#encode(interest.otherVaccine),
        this.#encode(JSON.stringify(interest.vaccineDetails)),
        this.#encode(interest.notes),
        Number(existing?.revision || 0) + 1,
        existing?.created_at || updatedAt,
        updatedAt,
        id,
        interestLink.expectedRevision ?? 0,
      );
      if (interestResult.changes !== 1) {
        throw Object.assign(new Error('Patient modifié sur un autre poste'), {
          code: 'CONFLICT',
          remoteRevision: Number(existing?.revision || 0),
        });
      }
      const appointmentResult = this.db.prepare(`
        UPDATE vaccination_appointments
        SET patient_name = ?, phone = ?, ramq = ?, ramq_lookup_tag = ?, birth_date = ?,
          vaccine_grippe = ?, vaccine_covid = ?, vaccine_pneumonie = ?, vaccine_zona = ?, vaccine_vrs = ?,
          vaccine_hep_a = ?, vaccine_hep_b = ?, vaccine_hep_ab = ?, vaccine_dcat = ?, vaccine_vph = ?, vaccine_other = ?,
          other_vaccine = ?, vaccine_details = ?, notes = ?,
          status = 'annule', call_number = '', revision = revision + 1, updated_at = ?, deleted = 1, deleted_at = ?
        WHERE pharmacy_id = ? AND appointment_id = ? AND revision = ? AND deleted = 0
      `).run(
        this.#encode(appointment.name),
        this.#encode(appointment.phone),
        this.#encode(appointment.ramq),
        this.#ramqTag(pharmacyId, appointment.ramq),
        this.#encode(appointment.birthDate),
        Number(appointment.vaccines.grippe),
        Number(appointment.vaccines.covid),
        Number(appointment.vaccines.pneumonie),
        Number(appointment.vaccines.zona),
        Number(appointment.vaccines.vrs),
        ...DOSE_NUMBER_KEYS.map((key) => Number(appointment.vaccines[key])),
        Number(appointment.vaccines.other),
        this.#encode(appointment.otherVaccine),
        this.#encode(JSON.stringify(appointment.vaccineDetails)),
        this.#encode(appointment.notes),
        updatedAt,
        updatedAt,
        pharmacyId,
        id,
        expectedRevision,
      );
      if (appointmentResult.changes !== 1) {
        throw Object.assign(new Error('Rendez-vous modifié sur un autre poste'), {
          code: 'CONFLICT',
          remoteRevision: source.revision,
        });
      }
      const deletedRow = this.db.prepare('SELECT * FROM vaccination_appointments WHERE pharmacy_id = ? AND appointment_id = ?').get(pharmacyId, id);
      return {
        appointment: { ...this.#rowToAppointment(deletedRow), deleted: true, deletedAt: updatedAt },
        interest: this.getInterest(pharmacyId, interestId),
        manifestUpdatedAt: this.#bumpManifest(pharmacyId),
      };
    });
  }

  listInterests(pharmacyId) {
    this.#ensureTenant(pharmacyId);
    const rows = this.db.prepare(`
      SELECT * FROM vaccination_interest_entries
      WHERE pharmacy_id = ? AND deleted = 0 AND status IN ('a_appeler', 'planifie')
    `).all(pharmacyId);
    return rows.map((row) => this.#rowToInterest(row)).sort((a, b) => (
      a.name.localeCompare(b.name, 'fr-CA', { sensitivity: 'base' })
      || a.createdAt.localeCompare(b.createdAt)
    ));
  }

  getInterest(pharmacyId, id) {
    this.#ensureTenant(pharmacyId);
    const row = this.db.prepare(`
      SELECT * FROM vaccination_interest_entries WHERE pharmacy_id = ? AND interest_id = ? AND deleted = 0
    `).get(pharmacyId, id);
    return this.#rowToInterest(row);
  }

  putInterest(pharmacyId, raw, id, expectedRevision) {
    const interest = validateInterest(raw, id);
    return this.#tx(() => {
      this.#ensureTenant(pharmacyId);
      const existing = this.db.prepare(`
        SELECT revision, status, deleted, created_at FROM vaccination_interest_entries
        WHERE pharmacy_id = ? AND interest_id = ?
      `).get(pharmacyId, id);
      if (existing?.deleted || existing?.status === 'planifie') {
        throw Object.assign(new Error('Patient déjà retiré de la liste d’attente'), { code: 'GONE' });
      }
      const remoteRevision = Number(existing?.revision || 0);
      if (remoteRevision !== Number(expectedRevision)) {
        throw Object.assign(new Error('Patient modifié sur un autre poste'), { code: 'CONFLICT', remoteRevision });
      }
      const updatedAt = nowISO();
      const nextRevision = remoteRevision + 1;
      this.db.prepare(`
        INSERT INTO vaccination_interest_entries(
          pharmacy_id, interest_id, patient_name, phone, ramq, ramq_lookup_tag, birth_date,
          vaccine_grippe, vaccine_covid, vaccine_pneumonie, vaccine_zona, vaccine_vrs,
          vaccine_hep_a, vaccine_hep_b, vaccine_hep_ab, vaccine_dcat, vaccine_vph, vaccine_other,
          other_vaccine, vaccine_details, notes, status, appointment_id, revision,
          created_at, updated_at, deleted, deleted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'a_appeler', NULL, ?, ?, ?, 0, NULL)
        ON CONFLICT(pharmacy_id, interest_id) DO UPDATE SET
          patient_name = excluded.patient_name,
          phone = excluded.phone,
          ramq = excluded.ramq,
          ramq_lookup_tag = excluded.ramq_lookup_tag,
          birth_date = excluded.birth_date,
          vaccine_grippe = excluded.vaccine_grippe,
          vaccine_covid = excluded.vaccine_covid,
          vaccine_pneumonie = excluded.vaccine_pneumonie,
          vaccine_zona = excluded.vaccine_zona,
          vaccine_vrs = excluded.vaccine_vrs,
          vaccine_hep_a = excluded.vaccine_hep_a,
          vaccine_hep_b = excluded.vaccine_hep_b,
          vaccine_hep_ab = excluded.vaccine_hep_ab,
          vaccine_dcat = excluded.vaccine_dcat,
          vaccine_vph = excluded.vaccine_vph,
          vaccine_other = excluded.vaccine_other,
          other_vaccine = excluded.other_vaccine,
          vaccine_details = excluded.vaccine_details,
          notes = excluded.notes,
          revision = excluded.revision,
          updated_at = excluded.updated_at
      `).run(
        pharmacyId,
        id,
        this.#encode(interest.name),
        this.#encode(interest.phone),
        this.#encode(interest.ramq),
        this.#ramqTag(pharmacyId, interest.ramq),
        this.#encode(interest.birthDate),
        Number(interest.vaccines.grippe),
        Number(interest.vaccines.covid),
        Number(interest.vaccines.pneumonie),
        Number(interest.vaccines.zona),
        Number(interest.vaccines.vrs),
        ...DOSE_NUMBER_KEYS.map((key) => Number(interest.vaccines[key])),
        Number(interest.vaccines.other),
        this.#encode(interest.otherVaccine),
        this.#encode(JSON.stringify(interest.vaccineDetails)),
        this.#encode(interest.notes),
        nextRevision,
        existing?.created_at || updatedAt,
        updatedAt,
      );
      const manifestUpdatedAt = this.#bumpManifest(pharmacyId);
      return { interest: this.getInterest(pharmacyId, id), manifestUpdatedAt };
    });
  }

  deleteInterest(pharmacyId, id, expectedRevision) {
    return this.#tx(() => {
      this.#ensureTenant(pharmacyId);
      const existing = this.db.prepare(`
        SELECT revision, status, deleted FROM vaccination_interest_entries WHERE pharmacy_id = ? AND interest_id = ?
      `).get(pharmacyId, id);
      if (!existing || existing.deleted || existing.status !== 'a_appeler' || Number(existing.revision) !== Number(expectedRevision)) {
        throw Object.assign(new Error('Patient modifié sur un autre poste'), {
          code: 'CONFLICT',
          remoteRevision: Number(existing?.revision || 0),
        });
      }
      const deletedAt = nowISO();
      this.db.prepare(`
        UPDATE vaccination_interest_entries SET deleted = 1, deleted_at = ?, updated_at = ?, revision = revision + 1
        WHERE pharmacy_id = ? AND interest_id = ?
      `).run(deletedAt, deletedAt, pharmacyId, id);
      return { ok: true, manifestUpdatedAt: this.#bumpManifest(pharmacyId) };
    });
  }

  deleteAppointment(pharmacyId, id, expectedRevision) {
    return this.#tx(() => {
      this.#ensureTenant(pharmacyId);
      const existing = this.db.prepare(`
        SELECT revision, deleted FROM vaccination_appointments WHERE pharmacy_id = ? AND appointment_id = ?
      `).get(pharmacyId, id);
      if (!existing || Number(existing.revision) !== Number(expectedRevision)) {
        throw Object.assign(new Error('Rendez-vous modifié sur un autre poste'), {
          code: 'CONFLICT',
          remoteRevision: Number(existing?.revision || 0),
        });
      }
      const deletedAt = nowISO();
      if (!existing.deleted) {
        this.db.prepare(`
          UPDATE vaccination_appointments SET deleted = 1, deleted_at = ?, updated_at = ?, revision = revision + 1
          WHERE pharmacy_id = ? AND appointment_id = ?
        `).run(deletedAt, deletedAt, pharmacyId, id);
      }
      return { ok: true, manifestUpdatedAt: this.#bumpManifest(pharmacyId) };
    });
  }

  getManifest(pharmacyId) {
    this.#ensureTenant(pharmacyId);
    const active = this.db.prepare('SELECT appointment_id, revision, updated_at FROM vaccination_appointments WHERE pharmacy_id = ? AND deleted = 0').all(pharmacyId);
    const deleted = this.db.prepare('SELECT appointment_id, revision, deleted_at FROM vaccination_appointments WHERE pharmacy_id = ? AND deleted = 1').all(pharmacyId);
    return {
      schemaVersion: SCHEMA_VERSION,
      updatedAt: this.#getMeta(pharmacyId, 'manifest_updated_at'),
      appointments: active.map((row) => ({ id: row.appointment_id, revision: Number(row.revision), updatedAt: row.updated_at })),
      deletedAppointments: deleted.map((row) => ({ id: row.appointment_id, revision: Number(row.revision || 0), deletedAt: row.deleted_at })),
      interests: this.db.prepare(`
        SELECT interest_id, revision, updated_at FROM vaccination_interest_entries
        WHERE pharmacy_id = ? AND deleted = 0 AND status IN ('a_appeler', 'planifie')
      `).all(pharmacyId).map((row) => ({ id: row.interest_id, revision: Number(row.revision), updatedAt: row.updated_at })),
      deletedInterests: this.db.prepare(`
        SELECT interest_id, revision, deleted_at FROM vaccination_interest_entries
        WHERE pharmacy_id = ? AND deleted = 1
      `).all(pharmacyId).map((row) => ({ id: row.interest_id, revision: Number(row.revision || 0), deletedAt: row.deleted_at })),
    };
  }

  bootstrap(pharmacyId) {
    this.#ensureTenant(pharmacyId);
    const { settings, baseUpdatedAt } = this.getSettings(pharmacyId);
    return {
      schemaVersion: SCHEMA_VERSION,
      appointments: this.listAppointments(pharmacyId),
      interests: this.listInterests(pharmacyId),
      manifest: this.getManifest(pharmacyId),
      settings,
      settingsUpdatedAt: baseUpdatedAt,
    };
  }

  exportPayload(pharmacyId) {
    this.#ensureTenant(pharmacyId);
    const interestRows = this.db.prepare(`
      SELECT * FROM vaccination_interest_entries WHERE pharmacy_id = ? AND deleted = 0
    `).all(pharmacyId);
    const interests = interestRows.map((row) => this.#rowToInterest(row)).sort((a, b) => (
      a.name.localeCompare(b.name, 'fr-CA', { sensitivity: 'base' })
      || a.createdAt.localeCompare(b.createdAt)
    ));
    const shingrixLinks = this.db.prepare('SELECT appointment_id, vaccine_details FROM vaccination_appointments WHERE pharmacy_id = ?')
      .all(pharmacyId)
      .flatMap((row) => {
        const followupId = parseVaccineDetails(this.#decode(row.vaccine_details)).shingrixSecondDoseAppointmentId;
        return followupId ? [{ sourceAppointmentId: row.appointment_id, secondDoseAppointmentId: followupId }] : [];
      });
    const settingsData = this.getSettings(pharmacyId);
    return {
      backupType: BACKUP_TYPE,
      backupVersion: BACKUP_VERSION,
      pharmacyId,
      schemaVersion: SCHEMA_VERSION,
      exportedAt: nowISO(),
      settings: settingsData.settings,
      settingsUpdatedAt: settingsData.baseUpdatedAt,
      appointments: this.listAppointments(pharmacyId),
      shingrixLinks,
      interests,
      manifest: this.getManifest(pharmacyId),
    };
  }

  validateBackupPayload(pharmacyId, payload, { replace = false, allowLegacyType = false } = {}) {
    this.#ensureTenant(pharmacyId);
    const validType = payload?.backupType === BACKUP_TYPE || (allowLegacyType && payload?.backupType === LEGACY_BACKUP_TYPE);
    if (!payload || !validType || payload.backupVersion !== BACKUP_VERSION
      || payload.pharmacyId !== pharmacyId || !Array.isArray(payload.appointments) || !Array.isArray(payload.interests)) {
      throw badRequest('Backup invalide ou créé pour une autre pharmacie');
    }
    const incomingSettings = payload.settings === undefined ? null : validateSettings(payload.settings);
    const incomingSettingsUpdatedAt = incomingSettings ? reviewTimestamp(payload.settingsUpdatedAt) : '';
    const deletedAppointments = Array.isArray(payload.manifest?.deletedAppointments)
      ? payload.manifest.deletedAppointments
      : (Array.isArray(payload.deletedAppointments) ? payload.deletedAppointments : []);
    const deletedInterests = Array.isArray(payload.manifest?.deletedInterests)
      ? payload.manifest.deletedInterests
      : (Array.isArray(payload.deletedInterests) ? payload.deletedInterests : []);
    const validatedAppointments = payload.appointments.map((raw) => ({ raw, appointment: validateAppointment(raw, raw?.id) }));
    const validatedInterests = payload.interests.map((raw) => ({ raw, interest: validateBackupInterest(raw) }));
    const duplicateAppointment = validatedAppointments.find((item, index) => (
      validatedAppointments.findIndex((candidate) => candidate.appointment.id === item.appointment.id) !== index
    ));
    const duplicateInterest = validatedInterests.find((item, index) => (
      validatedInterests.findIndex((candidate) => candidate.interest.id === item.interest.id) !== index
    ));
    if (duplicateAppointment || duplicateInterest) throw badRequest('Backup invalide: identifiant dupliqué');
    const invalidTombstone = [...deletedAppointments, ...deletedInterests].find((item) => (
      !item || typeof item.id !== 'string' || !item.id || typeof item.deletedAt !== 'string' || !item.deletedAt
      || (item.revision != null && (!Number.isSafeInteger(Number(item.revision)) || Number(item.revision) < 1))
    ));
    if (invalidTombstone) throw badRequest('Backup invalide: suppression invalide');

    const incomingAppointmentIds = new Set(validatedAppointments.map((item) => item.appointment.id));
    const incomingInterestIds = new Set(validatedInterests.map((item) => item.interest.id));
    const deletedAppointmentIds = new Set(deletedAppointments.map((item) => item.id));
    const deletedInterestIds = new Set(deletedInterests.map((item) => item.id));
    if ([...incomingAppointmentIds].some((id) => deletedAppointmentIds.has(id))
      || [...incomingInterestIds].some((id) => deletedInterestIds.has(id))) {
      throw badRequest('Backup invalide: élément actif et supprimé');
    }
    const linkedAppointmentWillExist = (id) => {
      const existing = this.db.prepare('SELECT deleted FROM vaccination_appointments WHERE pharmacy_id = ? AND appointment_id = ?').get(pharmacyId, id);
      if (incomingAppointmentIds.has(id)) return replace || !existing || !existing.deleted;
      return !replace && existing && !existing.deleted;
    };
    const invalidInterestLink = validatedInterests.find(({ interest }) => (
      interest.status === 'planifie' && !linkedAppointmentWillExist(interest.appointmentId)
    ));
    if (invalidInterestLink) throw badRequest('Backup invalide: rendez-vous lié introuvable');
    if (payload.shingrixLinks !== undefined && !Array.isArray(payload.shingrixLinks)) {
      throw badRequest('Backup invalide: liens Shingrix');
    }
    for (const link of payload.shingrixLinks || []) {
      strictObject(link, ['sourceAppointmentId', 'secondDoseAppointmentId'], 'Lien Shingrix');
      const sourceId = boundedString(link.sourceAppointmentId, 100, 'Source Shingrix');
      const followupId = boundedString(link.secondDoseAppointmentId, 100, 'Deuxième dose Shingrix');
      if (!sourceId || !followupId || sourceId === followupId) throw badRequest('Backup invalide: lien Shingrix');
    }
    return {
      incomingSettings,
      incomingSettingsUpdatedAt,
      deletedAppointments,
      deletedInterests,
      validatedAppointments,
      validatedInterests,
      incomingAppointmentIds,
      incomingInterestIds,
      shingrixLinks: payload.shingrixLinks || [],
    };
  }

  importPayload(pharmacyId, payload, { replace = false, allowLegacyType = false } = {}) {
    const parsed = this.validateBackupPayload(pharmacyId, payload, { replace, allowLegacyType });
    const restoreAt = nowISO();
    let imported = 0;
    let skipped = 0;

    return this.#tx(() => {
      if (replace) {
        const activeRows = this.db.prepare('SELECT appointment_id FROM vaccination_appointments WHERE pharmacy_id = ? AND deleted = 0').all(pharmacyId);
        const deleteMissing = this.db.prepare(`
          UPDATE vaccination_appointments SET deleted = 1, deleted_at = ?, updated_at = ?, revision = revision + 1
          WHERE pharmacy_id = ? AND appointment_id = ? AND deleted = 0
        `);
        for (const row of activeRows) {
          if (!parsed.incomingAppointmentIds.has(row.appointment_id)) {
            deleteMissing.run(restoreAt, restoreAt, pharmacyId, row.appointment_id);
          }
        }
        const activeInterestRows = this.db.prepare('SELECT interest_id FROM vaccination_interest_entries WHERE pharmacy_id = ? AND deleted = 0').all(pharmacyId);
        const deleteMissingInterest = this.db.prepare(`
          UPDATE vaccination_interest_entries SET deleted = 1, deleted_at = ?, updated_at = ?, revision = revision + 1
          WHERE pharmacy_id = ? AND interest_id = ? AND deleted = 0
        `);
        for (const row of activeInterestRows) {
          if (!parsed.incomingInterestIds.has(row.interest_id)) {
            deleteMissingInterest.run(restoreAt, restoreAt, pharmacyId, row.interest_id);
          }
        }
      }

      for (const { raw, appointment } of parsed.validatedAppointments) {
        const existing = this.db.prepare(`
          SELECT revision, updated_at, deleted, deleted_at, vaccine_details
          FROM vaccination_appointments WHERE pharmacy_id = ? AND appointment_id = ?
        `).get(pharmacyId, appointment.id);
        const existingDetails = existing ? parseVaccineDetails(this.#decode(existing.vaccine_details)) : null;
        preserveShingrixLinks(appointment.vaccineDetails, existingDetails, backupRestore);
        const incomingRevision = Number(appointment.revision || 0);
        const storedRevision = replace && existing ? Math.max(incomingRevision, Number(existing.revision || 0) + 1) : incomingRevision;
        if (existing && !replace && ((!existing.deleted && Number(existing.revision) >= incomingRevision) || existing.deleted)) {
          skipped += 1;
          continue;
        }
        const updatedAt = replace && existing ? restoreAt : (raw.updatedAt || nowISO());
        const createdAt = raw.createdAt || updatedAt;
        this.db.prepare(`
          INSERT INTO vaccination_appointments(
            pharmacy_id, appointment_id, appointment_date, appointment_time, patient_name, phone, ramq, ramq_lookup_tag,
            birth_date, vaccine_grippe, vaccine_covid, vaccine_pneumonie, vaccine_zona, vaccine_vrs,
            vaccine_hep_a, vaccine_hep_b, vaccine_hep_ab, vaccine_dcat, vaccine_vph, vaccine_other,
            other_vaccine, vaccine_details, call_number, status, notes,
            revision, created_at, updated_at, deleted, deleted_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL)
          ON CONFLICT(pharmacy_id, appointment_id) DO UPDATE SET
            appointment_date = excluded.appointment_date, appointment_time = excluded.appointment_time,
            patient_name = excluded.patient_name, phone = excluded.phone,
            ramq = excluded.ramq, ramq_lookup_tag = excluded.ramq_lookup_tag, birth_date = excluded.birth_date,
            vaccine_grippe = excluded.vaccine_grippe, vaccine_covid = excluded.vaccine_covid,
            vaccine_pneumonie = excluded.vaccine_pneumonie, vaccine_zona = excluded.vaccine_zona, vaccine_vrs = excluded.vaccine_vrs,
            vaccine_hep_a = excluded.vaccine_hep_a, vaccine_hep_b = excluded.vaccine_hep_b,
            vaccine_hep_ab = excluded.vaccine_hep_ab, vaccine_dcat = excluded.vaccine_dcat, vaccine_vph = excluded.vaccine_vph,
            vaccine_other = excluded.vaccine_other, other_vaccine = excluded.other_vaccine,
            vaccine_details = excluded.vaccine_details, call_number = excluded.call_number,
            status = excluded.status, notes = excluded.notes, revision = excluded.revision,
            updated_at = excluded.updated_at, deleted = 0, deleted_at = NULL
        `).run(
          pharmacyId,
          appointment.id,
          appointment.date,
          appointment.time,
          this.#encode(appointment.name),
          this.#encode(appointment.phone),
          this.#encode(appointment.ramq),
          this.#ramqTag(pharmacyId, appointment.ramq),
          this.#encode(appointment.birthDate),
          Number(appointment.vaccines.grippe),
          Number(appointment.vaccines.covid),
          Number(appointment.vaccines.pneumonie),
          Number(appointment.vaccines.zona),
          Number(appointment.vaccines.vrs),
          ...DOSE_NUMBER_KEYS.map((key) => Number(appointment.vaccines[key])),
          Number(appointment.vaccines.other),
          this.#encode(appointment.otherVaccine),
          this.#encode(JSON.stringify(appointment.vaccineDetails)),
          appointment.callNumber,
          appointment.status,
          this.#encode(appointment.notes),
          storedRevision,
          createdAt,
          updatedAt,
        );
        imported += 1;
      }

      for (const { raw, interest } of parsed.validatedInterests) {
        const existing = this.db.prepare(`
          SELECT revision, deleted, created_at FROM vaccination_interest_entries
          WHERE pharmacy_id = ? AND interest_id = ?
        `).get(pharmacyId, interest.id);
        const incomingRevision = Number(interest.revision || 0);
        if (existing && !replace && (existing.deleted || Number(existing.revision) >= incomingRevision)) {
          skipped += 1;
          continue;
        }
        const storedRevision = replace && existing ? Math.max(incomingRevision, Number(existing.revision || 0) + 1) : incomingRevision;
        const updatedAt = replace && existing ? restoreAt : (raw.updatedAt || nowISO());
        const createdAt = raw.createdAt || existing?.created_at || updatedAt;
        this.db.prepare(`
          INSERT INTO vaccination_interest_entries(
            pharmacy_id, interest_id, patient_name, phone, ramq, ramq_lookup_tag, birth_date,
            vaccine_grippe, vaccine_covid, vaccine_pneumonie, vaccine_zona, vaccine_vrs,
            vaccine_hep_a, vaccine_hep_b, vaccine_hep_ab, vaccine_dcat, vaccine_vph, vaccine_other,
            other_vaccine, vaccine_details, notes, status, appointment_id, revision,
            created_at, updated_at, deleted, deleted_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL)
          ON CONFLICT(pharmacy_id, interest_id) DO UPDATE SET
            patient_name = excluded.patient_name, phone = excluded.phone,
            ramq = excluded.ramq, ramq_lookup_tag = excluded.ramq_lookup_tag, birth_date = excluded.birth_date,
            vaccine_grippe = excluded.vaccine_grippe, vaccine_covid = excluded.vaccine_covid,
            vaccine_pneumonie = excluded.vaccine_pneumonie, vaccine_zona = excluded.vaccine_zona, vaccine_vrs = excluded.vaccine_vrs,
            vaccine_hep_a = excluded.vaccine_hep_a, vaccine_hep_b = excluded.vaccine_hep_b,
            vaccine_hep_ab = excluded.vaccine_hep_ab, vaccine_dcat = excluded.vaccine_dcat, vaccine_vph = excluded.vaccine_vph,
            vaccine_other = excluded.vaccine_other, other_vaccine = excluded.other_vaccine,
            vaccine_details = excluded.vaccine_details, notes = excluded.notes, status = excluded.status,
            appointment_id = excluded.appointment_id, revision = excluded.revision,
            updated_at = excluded.updated_at, deleted = 0, deleted_at = NULL
        `).run(
          pharmacyId,
          interest.id,
          this.#encode(interest.name),
          this.#encode(interest.phone),
          this.#encode(interest.ramq),
          this.#ramqTag(pharmacyId, interest.ramq),
          this.#encode(interest.birthDate),
          Number(interest.vaccines.grippe),
          Number(interest.vaccines.covid),
          Number(interest.vaccines.pneumonie),
          Number(interest.vaccines.zona),
          Number(interest.vaccines.vrs),
          ...DOSE_NUMBER_KEYS.map((key) => Number(interest.vaccines[key])),
          Number(interest.vaccines.other),
          this.#encode(interest.otherVaccine),
          this.#encode(JSON.stringify(interest.vaccineDetails)),
          this.#encode(interest.notes),
          interest.status,
          interest.appointmentId || null,
          storedRevision,
          createdAt,
          updatedAt,
        );
        imported += 1;
      }

      for (const tombstone of parsed.deletedAppointments) {
        const id = String(tombstone?.id || '');
        const deletedAt = String(tombstone?.deletedAt || '');
        const incomingRevision = tombstone?.revision == null ? null : Number(tombstone.revision);
        if (!id || !deletedAt) { skipped += 1; continue; }
        const existing = this.db.prepare(`
          SELECT revision, updated_at, deleted, deleted_at
          FROM vaccination_appointments WHERE pharmacy_id = ? AND appointment_id = ?
        `).get(pharmacyId, id);
        if (existing && incomingRevision != null && Number(existing.revision || 0) >= incomingRevision) { skipped += 1; continue; }
        if (existing && incomingRevision == null && !existing.deleted && existing.updated_at > deletedAt) { skipped += 1; continue; }
        if (existing?.deleted && incomingRevision == null && (existing.deleted_at || existing.updated_at) >= deletedAt) { skipped += 1; continue; }
        const storedRevision = incomingRevision == null ? Number(existing?.revision || 0) + 1 : incomingRevision;
        if (existing) {
          this.db.prepare(`
            UPDATE vaccination_appointments SET deleted = 1, deleted_at = ?, updated_at = ?, revision = ?
            WHERE pharmacy_id = ? AND appointment_id = ?
          `).run(deletedAt, deletedAt, storedRevision, pharmacyId, id);
        } else {
          this.db.prepare(`
            INSERT INTO vaccination_appointments(
              pharmacy_id, appointment_id, appointment_date, appointment_time, patient_name, phone, ramq,
              birth_date, other_vaccine, vaccine_details, notes, revision, created_at, updated_at, deleted, deleted_at
            ) VALUES (?, ?, '', '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
          `).run(
            pharmacyId, id,
            this.#encode(''), this.#encode(''), this.#encode(''), this.#encode(''),
            this.#encode(''), this.#encode('{}'), this.#encode(''),
            storedRevision || 1, deletedAt, deletedAt, deletedAt,
          );
        }
      }

      for (const tombstone of parsed.deletedInterests) {
        const id = String(tombstone.id);
        const deletedAt = String(tombstone.deletedAt);
        const incomingRevision = tombstone.revision == null ? null : Number(tombstone.revision);
        const existing = this.db.prepare(`
          SELECT revision, updated_at, deleted, deleted_at
          FROM vaccination_interest_entries WHERE pharmacy_id = ? AND interest_id = ?
        `).get(pharmacyId, id);
        if (existing && incomingRevision != null && Number(existing.revision || 0) >= incomingRevision) { skipped += 1; continue; }
        if (existing && incomingRevision == null && !existing.deleted && existing.updated_at > deletedAt) { skipped += 1; continue; }
        if (existing?.deleted && incomingRevision == null && (existing.deleted_at || existing.updated_at) >= deletedAt) { skipped += 1; continue; }
        const storedRevision = incomingRevision == null ? Number(existing?.revision || 0) + 1 : incomingRevision;
        if (existing) {
          this.db.prepare(`
            UPDATE vaccination_interest_entries SET deleted = 1, deleted_at = ?, updated_at = ?, revision = ?
            WHERE pharmacy_id = ? AND interest_id = ?
          `).run(deletedAt, deletedAt, storedRevision, pharmacyId, id);
        } else {
          this.db.prepare(`
            INSERT INTO vaccination_interest_entries(
              pharmacy_id, interest_id, patient_name, phone, ramq,
              birth_date, other_vaccine, vaccine_details, notes, revision, created_at, updated_at, deleted, deleted_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
          `).run(
            pharmacyId, id,
            this.#encode(''), this.#encode(''), this.#encode(''), this.#encode(''),
            this.#encode(''), this.#encode('{}'), this.#encode(''),
            storedRevision || 1, deletedAt, deletedAt, deletedAt,
          );
        }
      }

      for (const link of parsed.shingrixLinks) {
        const sourceId = boundedString(link.sourceAppointmentId, 100, 'Source Shingrix');
        const followupId = boundedString(link.secondDoseAppointmentId, 100, 'Deuxième dose Shingrix');
        for (const [id, key, value] of [
          [sourceId, SHINGRIX_LINK_KEYS[0], followupId],
          [followupId, SHINGRIX_LINK_KEYS[1], sourceId],
        ]) {
          const row = this.db.prepare(`
            SELECT vaccine_details FROM vaccination_appointments WHERE pharmacy_id = ? AND appointment_id = ?
          `).get(pharmacyId, id);
          if (!row) throw badRequest('Backup invalide: rendez-vous Shingrix introuvable');
          const details = parseVaccineDetails(this.#decode(row.vaccine_details));
          if (details[key] && details[key] !== value) throw badRequest('Backup invalide: lien Shingrix incohérent');
          details[key] = value;
          this.db.prepare(`
            UPDATE vaccination_appointments SET vaccine_details = ? WHERE pharmacy_id = ? AND appointment_id = ?
          `).run(this.#encode(JSON.stringify(details)), pharmacyId, id);
        }
      }

      const shingrixRows = this.db.prepare('SELECT appointment_id, vaccine_details FROM vaccination_appointments WHERE pharmacy_id = ?').all(pharmacyId);
      const shingrixDetails = new Map(shingrixRows.map((row) => [
        row.appointment_id,
        parseVaccineDetails(this.#decode(row.vaccine_details)),
      ]));
      for (const [id, details] of shingrixDetails) {
        for (const [key, reverse] of [
          [SHINGRIX_LINK_KEYS[0], SHINGRIX_LINK_KEYS[1]],
          [SHINGRIX_LINK_KEYS[1], SHINGRIX_LINK_KEYS[0]],
        ]) {
          const linked = details[key];
          if (linked && (linked === id || !shingrixDetails.has(linked) || shingrixDetails.get(linked)[reverse] !== id)) {
            throw badRequest('Backup invalide: lien Shingrix incohérent');
          }
        }
      }

      if (parsed.incomingSettings) {
        const current = this.getSettings(pharmacyId);
        if (replace || !current.baseUpdatedAt || Date.parse(parsed.incomingSettingsUpdatedAt) > Date.parse(current.baseUpdatedAt)) {
          this.db.prepare(`
            UPDATE vaccination_settings
            SET pharmacist_name = ?, license_number = ?, vaccine_lots = ?, updated_at = ?
            WHERE pharmacy_id = ?
          `).run(
            parsed.incomingSettings.pharmacistName,
            parsed.incomingSettings.licenseNumber,
            JSON.stringify(parsed.incomingSettings.vaccineLots || []),
            nextTimestamp(current.baseUpdatedAt),
            pharmacyId,
          );
        }
      }
      this.#bumpManifest(pharmacyId);
      return { ok: true, imported, skipped, manifest: this.getManifest(pharmacyId) };
    });
  }

  stats(pharmacyId) {
    this.#ensureTenant(pharmacyId);
    return {
      activeAppointments: this.db.prepare('SELECT COUNT(*) AS n FROM vaccination_appointments WHERE pharmacy_id = ? AND deleted = 0').get(pharmacyId).n,
      deletedAppointments: this.db.prepare('SELECT COUNT(*) AS n FROM vaccination_appointments WHERE pharmacy_id = ? AND deleted = 1').get(pharmacyId).n,
      pendingInterests: this.db.prepare("SELECT COUNT(*) AS n FROM vaccination_interest_entries WHERE pharmacy_id = ? AND deleted = 0 AND status = 'a_appeler'").get(pharmacyId).n,
      schemaVersion: this.#getMeta(pharmacyId, 'schema_version'),
      manifestUpdatedAt: this.#getMeta(pharmacyId, 'manifest_updated_at'),
      encryptedAtRest: this.isEncrypted,
    };
  }
}
