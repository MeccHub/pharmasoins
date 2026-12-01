'use strict';

const CACHED_REQUESTER_FIELDS = ['pharmacieNom', 'pharmacieAdresse', 'telRequerant', 'faxRequerant'];
const REQUESTER_CACHE_PREFIX = 'formulaireTransfert.';

const $ = (id) => document.getElementById(id);

function setTodayIfEmpty() {
  const d = $('dateForm');
  if (!d.value) {
    const now = new Date();
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    d.value = `${yyyy}-${mm}-${dd}`;
  }
}

function loadRequesterCache() {
  try {
    CACHED_REQUESTER_FIELDS.forEach((id) => {
      const value = localStorage.getItem(REQUESTER_CACHE_PREFIX + id);
      if (value !== null) $(id).value = value;
    });
  } catch {}
}

function saveRequesterCache(id) {
  try {
    localStorage.setItem(REQUESTER_CACHE_PREFIX + id, $(id).value.trim());
  } catch {}
}

function bindRequesterCache() {
  CACHED_REQUESTER_FIELDS.forEach((id) => {
    $(id).addEventListener('blur', () => saveRequesterCache(id));
  });
}

function formatPhone(value) {
  const digits = value.replace(/\D/g, '').slice(0, 10);
  const parts = [];
  if (digits.length >= 3) parts.push(digits.slice(0, 3));
  if (digits.length >= 6) parts.push(digits.slice(3, 6));
  if (digits.length > 6) parts.push(digits.slice(6, 10));
  return parts.join('-');
}

function bindPhone(id) {
  const el = $(id);
  el.addEventListener('blur', () => {
    el.value = formatPhone(el.value);
  });
}

function formatDDN(value) {
  const digits = value.replace(/\D/g, '').slice(0, 8);
  if (digits.length <= 4) return digits;
  if (digits.length <= 6) return `${digits.slice(0, 4)}-${digits.slice(4)}`;
  return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6)}`;
}

function hardReset() {
  document.querySelectorAll('input, textarea, select').forEach((el) => {
    if (el.tagName === 'SELECT') return;
    if (el.type === 'checkbox' || el.type === 'radio') el.checked = false;
    else el.value = '';
  });
  loadRequesterCache();
  setTodayIfEmpty();
}

function selectedTransfer() {
  if ($('transferDefinitif').checked) {
    return { label: 'Transfert de dossier définitif (complet)', details: '' };
  }
  if ($('transferComplet').checked) {
    return { label: 'Transfert complet pour certains médicaments', details: $('transferCompletMeds').value.trim() };
  }
  if ($('transferPartiel').checked) {
    const duree = $('transferPartielDuree').value || '___';
    const unite = $('transferPartielUnite').value || 'jours';
    return { label: `Transfert partiel pour ${duree} ${unite}`, details: $('transferPartielMeds').value.trim() };
  }
  return { label: '', details: '' };
}

function selectedUrgence() {
  const checked = document.querySelector('input[name="urgence"]:checked');
  if (!checked) return '';
  if (checked.value === 'urgent') return 'Urgent';
  if (checked.value === 'dans la prochaine heure') return 'Dans la prochaine heure';
  return 'Non-urgent';
}

function buildPrintView() {
  $('pvPharmacieNom').textContent = $('pharmacieNom').value.trim();
  $('pvPharmacieAdresse').textContent = $('pharmacieAdresse').value.trim();
  const tel = $('telRequerant').value.trim();
  const fax = $('faxRequerant').value.trim();
  $('pvTelFax').textContent = [tel && `Tél.: ${tel}`, fax && `Fax: ${fax}`].filter(Boolean).join(' | ');

  $('pvDate').textContent = $('dateForm').value.trim();
  $('pvPatient').textContent = $('patient').value.trim();
  $('pvDdn').textContent = $('ddn').value.trim() ? `DDN: ${$('ddn').value.trim()}` : '';

  const ctel = $('pharmacieContactTel').value.trim();
  const cfax = $('pharmacieContactFax').value.trim();
  $('pvContact').textContent = [ctel && `Tél.: ${ctel}`, cfax && `Fax: ${cfax}`].filter(Boolean).join(' | ');

  const consent = $('consentement').checked ? 'Oui' : 'Non';
  const atp = $('initialesAtp').value.trim();
  $('pvConsent').textContent = consent + (atp ? ` | Initiales ATP: ${atp}` : '');
  $('pvUrgence').textContent = selectedUrgence();

  const t = selectedTransfer();
  $('pvTransfer').textContent = t.label;
  $('pvTransferDetails').textContent = [
    t.details,
    $('joindreDossierMaitre').checked ? 'SVP joindre le dossier maître.' : '',
  ].filter(Boolean).join('\n');

  $('pvAssurances').textContent = $('infoAssurances').checked ? 'Assurances: Oui' : 'Assurances: Non';
  $('pvNotes').textContent = $('infoNotes').value.trim();
  $('pvContinuite').textContent = $('continuiteSoins').value.trim();

  $('pvPharmacien').textContent = $('pharmacienNom').value.trim();
  $('pvLicence').textContent = $('licence').value.trim() ? `Licence : ${$('licence').value.trim()}` : '';
}

const ddnInput = $('ddn');
ddnInput.addEventListener('blur', () => {
  ddnInput.value = formatDDN(ddnInput.value);
});

loadRequesterCache();
setTodayIfEmpty();

bindPhone('telRequerant');
bindPhone('faxRequerant');
bindPhone('pharmacieContactTel');
bindPhone('pharmacieContactFax');
bindRequesterCache();

$('btnPrint').addEventListener('click', () => {
  buildPrintView();
  window.print();
});
$('btnReset').addEventListener('click', hardReset);
