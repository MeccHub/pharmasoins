// Offline server-side migration helper that imports a legacy plaintext Réclamacie vaccination
// SQLite file into an encrypted multi-tenant VaccinationStore without altering the source file.
import { DatabaseSync } from 'node:sqlite';
import { BACKUP_VERSION, LEGACY_BACKUP_TYPE } from './store.mjs';

function parseJsonObject(value) {
  try {
    const parsed = JSON.parse(value || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function parseJsonArray(value) {
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function rowToAppointment(row) {
  return {
    id: row.appointment_id,
    date: row.appointment_date,
    time: row.appointment_time,
    name: row.patient_name,
    phone: row.phone,
    ramq: row.ramq,
    birthDate: row.birth_date || '',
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
    vaccineDetails: parseJsonObject(row.vaccine_details),
    otherVaccine: row.other_vaccine || '',
    callNumber: row.call_number || '',
    status: row.status || 'planifie',
    notes: row.notes || '',
    revision: Number(row.revision || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToInterest(row) {
  return {
    id: row.interest_id,
    name: row.patient_name,
    phone: row.phone,
    ramq: row.ramq,
    birthDate: row.birth_date || '',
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
    vaccineDetails: parseJsonObject(row.vaccine_details),
    otherVaccine: row.other_vaccine || '',
    notes: row.notes || '',
    status: row.status || 'a_appeler',
    appointmentId: row.appointment_id || '',
    revision: Number(row.revision || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function importLegacyVaccinationSqlite({ sourceSqlitePath, targetStore, pharmacyId, replace = false } = {}) {
  if (typeof sourceSqlitePath !== 'string' || !sourceSqlitePath) {
    throw new Error('Source SQLite path required');
  }
  if (!targetStore || typeof targetStore.importPayload !== 'function') {
    throw new Error('Target VaccinationStore required');
  }

  if (!targetStore.isEncrypted) throw new Error('db-encryption-key-required');

  const source = new DatabaseSync(sourceSqlitePath, { readOnly: true });
  let payload;
  try {
    const tables = new Set(
      source.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name),
    );
    if (!tables.has('appointments') || !tables.has('interest_entries')) {
      throw new Error('Legacy vaccination tables missing');
    }

    let settings;
    let settingsUpdatedAt = '';
    if (tables.has('vaccination_settings')) {
      const settingsRow = source.prepare('SELECT * FROM vaccination_settings WHERE id = 1').get();
      if (settingsRow) {
        const lots = parseJsonArray(settingsRow.vaccine_lots);
        settings = {
          pharmacistName: settingsRow.pharmacist_name || '',
          licenseNumber: settingsRow.license_number || '',
          ...(lots.length ? { vaccineLots: lots } : {}),
        };
        settingsUpdatedAt = settingsRow.updated_at || '';
      }
    }

    const appointmentRows = source.prepare('SELECT * FROM appointments').all();
    const interestRows = source.prepare('SELECT * FROM interest_entries').all();

    const activeAppointments = appointmentRows.filter((row) => !row.deleted).map(rowToAppointment);
    const deletedAppointments = appointmentRows
      .filter((row) => Boolean(row.deleted))
      .map((row) => ({
        id: row.appointment_id,
        revision: Math.max(1, Number(row.revision || 1)),
        deletedAt: row.deleted_at || row.updated_at || new Date().toISOString(),
      }));

    const activeInterests = interestRows
      .filter((row) => !row.deleted && ['a_appeler', 'planifie'].includes(row.status || 'a_appeler'))
      .map(rowToInterest);
    const deletedInterests = interestRows
      .filter((row) => Boolean(row.deleted))
      .map((row) => ({
        id: row.interest_id,
        revision: Math.max(1, Number(row.revision || 1)),
        deletedAt: row.deleted_at || row.updated_at || new Date().toISOString(),
      }));

    const shingrixLinks = appointmentRows.flatMap((row) => {
      const followupId = parseJsonObject(row.vaccine_details).shingrixSecondDoseAppointmentId;
      return followupId ? [{ sourceAppointmentId: row.appointment_id, secondDoseAppointmentId: followupId }] : [];
    });

    payload = {
      backupType: LEGACY_BACKUP_TYPE,
      backupVersion: BACKUP_VERSION,
      pharmacyId,
      exportedAt: new Date().toISOString(),
      ...(settings ? { settings, settingsUpdatedAt } : {}),
      appointments: activeAppointments,
      shingrixLinks,
      interests: activeInterests,
      manifest: {
        deletedAppointments,
        deletedInterests,
      },
    };
  } finally {
    source.close();
  }

  const imported = targetStore.importPayload(pharmacyId, payload, { replace, allowLegacyType: true });
  return {
    ok: true,
    appointments: payload.appointments.length,
    interests: payload.interests.length,
    deletedAppointments: payload.manifest.deletedAppointments.length,
    deletedInterests: payload.manifest.deletedInterests.length,
    imported: imported.imported,
    skipped: imported.skipped,
    encryptedAtRest: targetStore.isEncrypted,
  };
}
