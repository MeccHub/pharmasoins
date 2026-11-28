// Loopback-only match display. It posts the fictional check and never opens an account.
import { pharmacyPhone } from '/phone-screen.js';

const BAD = 'Indiquez un numéro de téléphone de pharmacie à 10 chiffres.';
const NEED = 'Indiquez la succursale et l’adresse du Québec.';
const MATCH = 'Le numéro correspond à la succursale fictive. Aucun appel n’est placé. Aucun compte n’est ouvert.';
const REVIEW = 'Ce numéro demande une revue manuelle. Aucun compte n’est ouvert.';
const CLOSED = 'La vérification du numéro n’est pas disponible. Aucun compte n’est ouvert.';

export async function submitPhoneMatch({ phone, branchId, address }) {
  try {
    const response = await fetch('/relay/v1/pharmacy-phone/match', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ phone, branchId, address }),
      cache: 'no-store',
    });
    if (!response.ok) return CLOSED;
    const body = await response.json();
    if (body?.access?.verifiedAccount === true || body?.access?.consultationAccess === true) return CLOSED;
    if (body?.record?.outcome === 'match') return MATCH;
    if (body?.record?.outcome === 'manual-review') return REVIEW;
  } catch { /* the sentence below keeps the account closed */ }
  return CLOSED;
}

export function bindPhoneMatch({ phoneId, branchId, addressId, buttonId, resultId, locationId }) {
  const phone = document.getElementById(phoneId);
  const branch = document.getElementById(branchId);
  const address = document.getElementById(addressId);
  const button = document.getElementById(buttonId);
  const result = document.getElementById(resultId);
  const location = document.getElementById(locationId);
  if (!phone || !branch || !address || !button || !result || !location) return;
  location.hidden = false;
  const show = async () => {
    result.hidden = false;
    const digits = pharmacyPhone(phone.value);
    if (!digits) {
      result.textContent = BAD;
      return;
    }
    if (!branch.value.trim() || !address.value.trim()) {
      result.textContent = NEED;
      return;
    }
    result.textContent = await submitPhoneMatch({
      phone: digits,
      branchId: branch.value.trim(),
      address: address.value.trim(),
    });
  };
  button.addEventListener('click', show);
  for (const field of [phone, branch, address]) {
    field.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      button.click();
    });
  }
}
