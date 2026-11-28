import { pharmacyPhone } from '/phone-screen.js';
import { bindPhoneMatch } from '/phone-verify.js';

const $ = (id) => document.getElementById(id);
const LOCAL = 'Aucun appel n’est placé. Aucun compte n’est ouvert.';
const LATER = 'La vérification du numéro vient plus tard.';
const BAD = 'Indiquez un numéro de téléphone de pharmacie à 10 chiffres.';

function show(phone) {
  const result = $('phone-result');
  result.hidden = false;
  result.textContent = phone ? `${LOCAL} ${LATER}` : BAD;
}

async function main() {
  let enabled = false;
  let verify = false;
  try {
    const config = await (await fetch('/relay/v1/client-config', { cache: 'no-store' })).json();
    enabled = config.pharmacyPhoneScreens === true;
    verify = config.pharmacyPhoneVerify === true;
  } catch { enabled = false; }
  if (!enabled) return;
  $('phone-unavailable').textContent = LOCAL;
  const button = $('phone-continue');
  button.hidden = false;
  button.disabled = false;
  if (verify) {
    bindPhoneMatch({
      phoneId: 'pharmacy-phone',
      branchId: 'pharmacy-branch',
      addressId: 'pharmacy-address',
      buttonId: 'phone-continue',
      resultId: 'phone-result',
      locationId: 'phone-location',
    });
    return;
  }
  button.addEventListener('click', () => show(pharmacyPhone($('pharmacy-phone').value)));
  $('pharmacy-phone').addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    button.click();
  });
}

main();
