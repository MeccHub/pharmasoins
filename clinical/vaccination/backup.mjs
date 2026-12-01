// Encrypted, pharmacy-scoped backup envelope for the vaccination workspace. AES-256-GCM with an
// independent key supplied from the service environment (never stored in the database, the export or
// the webroot). The tenant id is authenticated as additional data, so a backup cannot be restored
// into another pharmacy even if the file is edited.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export const VACCINATION_BACKUP_FORMAT = 'aipharmagent-vaccination-backup';
export const VACCINATION_BACKUP_VERSION = 1;
export const MAX_BACKUP_BYTES = 4 * 1024 * 1024;
const IV_BYTES = 12;
const TAG_BYTES = 16;

const aad = (pharmacyId) => Buffer.from(`${VACCINATION_BACKUP_FORMAT}|${VACCINATION_BACKUP_VERSION}|${pharmacyId}`, 'utf8');

export function encryptVaccinationBackup(key, pharmacyId, payload, { iv = randomBytes(IV_BYTES) } = {}) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('Backup key required');
  if (typeof pharmacyId !== 'string' || !pharmacyId) throw new Error('Pharmacy id required');
  if (!Buffer.isBuffer(iv) || iv.length !== IV_BYTES) throw new Error('Invalid IV');
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Backup payload refused');
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  if (plaintext.length > MAX_BACKUP_BYTES) throw new Error('Backup too large');
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(aad(pharmacyId));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return {
    format: VACCINATION_BACKUP_FORMAT,
    version: VACCINATION_BACKUP_VERSION,
    pharmacyId,
    createdAt: payload?.exportedAt ?? payload?.createdAt ?? new Date().toISOString(),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: ciphertext.toString('base64'),
  };
}

export function decryptVaccinationBackup(key, pharmacyId, envelope) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('Backup key required');
  if (typeof pharmacyId !== 'string' || !pharmacyId) throw new Error('Pharmacy id required');
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) throw new Error('Backup envelope refused');
  if (envelope.format !== VACCINATION_BACKUP_FORMAT || envelope.version !== VACCINATION_BACKUP_VERSION) {
    throw new Error('Backup format refused');
  }
  if (envelope.pharmacyId !== pharmacyId) throw new Error('Backup pharmacy mismatch');
  const iv = Buffer.from(String(envelope.iv ?? ''), 'base64');
  const tag = Buffer.from(String(envelope.tag ?? ''), 'base64');
  const data = Buffer.from(String(envelope.data ?? ''), 'base64');
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES || data.length === 0) {
    throw new Error('Backup envelope refused');
  }
  if (data.length > MAX_BACKUP_BYTES + 1024) throw new Error('Backup too large');
  const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
  decipher.setAAD(aad(pharmacyId));
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(data), decipher.final()]);
  if (plaintext.length > MAX_BACKUP_BYTES) throw new Error('Backup too large');
  const payload = JSON.parse(plaintext.toString('utf8'));
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Backup payload refused');
  return payload;
}
