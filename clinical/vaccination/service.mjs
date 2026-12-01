// Service wrapper for the multi-tenant vaccination module. Enforces pharmacy scoping, normalizes
// domain errors for HTTP callers, and restricts backup/restore strictly to AES-256-GCM envelopes.
import fs from 'node:fs';
import path from 'node:path';
import {
  BACKUP_VERSION,
  PHARMACY_ID_PATTERN,
} from './store.mjs';
import {
  decryptVaccinationBackup,
  encryptVaccinationBackup,
} from './backup.mjs';

const safeName = (value) => String(value ?? '').replace(/[^a-z0-9-]/gi, '').slice(0, 64) || 'pharmacie';

function mapDomainError(error) {
  if (error?.code === 'BAD_REQUEST') {
    return { ok: false, code: 'bad_request', message: error.message };
  }
  if (error?.code === 'CONFLICT') {
    return {
      ok: false,
      code: 'conflict',
      message: error.message,
      ...(error.remoteRevision !== undefined ? { remoteRevision: error.remoteRevision } : {}),
      ...(error.remoteUpdatedAt !== undefined ? { remoteUpdatedAt: error.remoteUpdatedAt } : {}),
    };
  }
  if (error?.code === 'GONE') {
    return { ok: false, code: 'gone', message: error.message };
  }
  throw error;
}

export function createVaccinationService({ store, backupKey = null, backupDir = null } = {}) {
  if (!store || typeof store.bootstrap !== 'function') {
    throw new Error('Vaccination store required');
  }
  if (!store.isEncrypted) throw new Error('db-encryption-key-required');
  if (backupKey !== null && (!Buffer.isBuffer(backupKey) || backupKey.length !== 32)) {
    throw new Error('Invalid vaccination backup key');
  }
  if (backupDir !== null && (typeof backupDir !== 'string' || !backupDir)) {
    throw new Error('Invalid vaccination backup directory');
  }

  const run = (fn) => {
    try {
      return { ok: true, ...fn() };
    } catch (error) {
      return mapDomainError(error);
    }
  };

  function writeSnapshot(pharmacyId) {
    if (!backupDir) return null;
    fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(backupDir, 0o700); } catch { /* existing directory */ }
    const payload = store.exportPayload(pharmacyId);
    const createdAt = payload.exportedAt || new Date().toISOString();
    const envelope = encryptVaccinationBackup(backupKey, pharmacyId, payload);
    const name = `pre-restore-vaccination-${createdAt.replace(/[:.]/g, '-')}-${safeName(pharmacyId)}.json`;
    const target = path.join(backupDir, name);
    const temporary = path.join(backupDir, `.${name}.tmp`);
    fs.writeFileSync(temporary, JSON.stringify(envelope), { mode: 0o600 });
    fs.renameSync(temporary, target);
    fs.chmodSync(target, 0o600);
    return name;
  }

  function health(pharmacyId) {
    return run(() => ({ service: 'vaccination-api', ...store.stats(pharmacyId) }));
  }

  function getManifest(pharmacyId) {
    return run(() => store.getManifest(pharmacyId));
  }

  function bootstrap(pharmacyId) {
    return run(() => store.bootstrap(pharmacyId));
  }

  function getSettings(pharmacyId) {
    return run(() => store.getSettings(pharmacyId));
  }

  function putSettings(pharmacyId, settings, baseUpdatedAt) {
    return run(() => store.putSettings(pharmacyId, settings, baseUpdatedAt));
  }

  function putAppointment(pharmacyId, raw, id, expectedRevision, interestLink = null) {
    return run(() => store.putAppointment(pharmacyId, raw, id, expectedRevision, interestLink));
  }

  function deleteAppointment(pharmacyId, id, expectedRevision) {
    return run(() => store.deleteAppointment(pharmacyId, id, expectedRevision));
  }

  function scheduleShingrixSecondDose(pharmacyId, id, expectedRevision) {
    return run(() => store.scheduleShingrixSecondDose(pharmacyId, id, expectedRevision));
  }

  function returnAppointmentToInterest(pharmacyId, raw, id, expectedRevision, interestLink = {}) {
    return run(() => store.returnAppointmentToInterest(pharmacyId, raw, id, expectedRevision, interestLink));
  }

  function putInterest(pharmacyId, raw, id, expectedRevision) {
    return run(() => store.putInterest(pharmacyId, raw, id, expectedRevision));
  }

  function deleteInterest(pharmacyId, id, expectedRevision) {
    return run(() => store.deleteInterest(pharmacyId, id, expectedRevision));
  }

  function bulkReviewPreImmunization(pharmacyId, body) {
    return run(() => store.bulkReviewPreImmunization(pharmacyId, body));
  }

  function backupStatus() {
    return {
      ok: true,
      configured: backupKey !== null,
      encryptedAtRest: store.isEncrypted,
    };
  }

  function createBackup({ pharmacyId } = {}) {
    if (!backupKey) {
      return { ok: false, code: 'backup-unavailable', message: 'Clé de sauvegarde non configurée.' };
    }
    if (typeof pharmacyId !== 'string' || !PHARMACY_ID_PATTERN.test(pharmacyId)) {
      return { ok: false, code: 'bad_request', message: 'Identifiant de pharmacie invalide.' };
    }
    let payload;
    try {
      payload = store.exportPayload(pharmacyId);
    } catch (error) {
      return mapDomainError(error);
    }
    let envelope;
    try {
      envelope = encryptVaccinationBackup(backupKey, pharmacyId, payload);
    } catch {
      return { ok: false, code: 'backup-too-large', message: 'Sauvegarde trop volumineuse.' };
    }
    const stamp = String(payload.exportedAt || new Date().toISOString()).replace(/[:.]/g, '-');
    return {
      ok: true,
      filename: `vaccination-${safeName(pharmacyId)}-${stamp}.json`,
      envelope,
    };
  }

  function restoreBackup({ pharmacyId, envelope, confirm = false, preview = false, replace = false } = {}) {
    if (!backupKey) {
      return { ok: false, code: 'backup-unavailable', message: 'Clé de sauvegarde non configurée.' };
    }
    if (typeof pharmacyId !== 'string' || !PHARMACY_ID_PATTERN.test(pharmacyId)) {
      return { ok: false, code: 'bad_request', message: 'Identifiant de pharmacie invalide.' };
    }
    let payload;
    try {
      payload = decryptVaccinationBackup(backupKey, pharmacyId, envelope);
    } catch {
      return {
        ok: false,
        code: 'backup-invalid',
        message: 'Sauvegarde chiffrée invalide ou créée pour une autre pharmacie.',
      };
    }
    try {
      store.validateBackupPayload(pharmacyId, payload, { replace: replace === true });
    } catch (error) {
      return {
        ok: false,
        code: 'backup-invalid',
        message: error?.message || 'Contenu de sauvegarde invalide.',
      };
    }
    if (preview === true) {
      return {
        ok: true,
        preview: true,
        appointments: payload.appointments.length,
        interests: payload.interests.length,
        exportedAt: typeof payload.exportedAt === 'string' ? payload.exportedAt : null,
        version: BACKUP_VERSION,
      };
    }
    if (confirm !== true) {
      return { ok: false, code: 'restore-unconfirmed', message: 'Confirmation explicite requise.' };
    }
    let snapshot = null;
    try {
      snapshot = writeSnapshot(pharmacyId);
    } catch {
      return { ok: false, code: 'backup-unavailable', message: 'Impossible d’enregistrer l’instantané de sécurité.' };
    }
    try {
      const result = store.importPayload(pharmacyId, payload, { replace: replace === true });
      return {
        ok: true,
        ...result,
        snapshot,
        exportedAt: typeof payload.exportedAt === 'string' ? payload.exportedAt : null,
      };
    } catch (error) {
      return mapDomainError(error);
    }
  }

  return {
    health,
    getManifest,
    bootstrap,
    getSettings,
    putSettings,
    putAppointment,
    deleteAppointment,
    scheduleShingrixSecondDose,
    returnAppointmentToInterest,
    putInterest,
    deleteInterest,
    bulkReviewPreImmunization,
    backupStatus,
    createBackup,
    restoreBackup,
  };
}
