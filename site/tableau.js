import { HANDOFF_COPY } from '/handoff-copy.js';

const $ = (id) => document.getElementById(id);
const copy = () => HANDOFF_COPY[document.documentElement.lang] || HANDOFF_COPY.fr;
const LABELS = {
  received: 'Reçue par la pharmacie',
  callback: 'Rappel planifié',
  done: 'Terminée',
  cancelled: 'Annulée',
  unreachable: 'Pharmacie non joignable',
};
const MESSAGES = {
  unverified: 'Cette pharmacie n’est pas vérifiée.',
  'staff-unknown': 'Cet identifiant fictif n’est pas reconnu.',
  'already-attached': 'Cette demande est déjà liée à une pharmacie.',
  'not-your-request': 'Cette demande appartient à une autre pharmacie.',
  'role-required': 'Ce membre ne peut pas ajouter de demande.',
  'owner-required': 'Un membre ne peut pas modifier les accès.',
  'terms-required': 'Acceptez les conditions actuelles avant d’ajouter la demande.',
  attached: 'La demande est ajoutée. Aucun compte téléphonique n’est ouvert.',
  committed: 'L’état est enregistré.',
  saved: 'Les paramètres sont enregistrés.',
};

let termsVersion = '';
let founderMode = false;
let role = '';
let cases = [];
let group = 'open';
let openRef = '';

function say(code) {
  const result = $('dashboard-result');
  result.hidden = false;
  if (founderMode && code === 'staff-unknown') {
    result.textContent = 'Ce numéro ne donne pas accès au tableau.';
    return;
  }
  result.textContent = MESSAGES[code] || 'La demande n’a pas abouti. Aucun compte n’est ouvert.';
}

function dated(state, updatedAt) {
  const label = LABELS[state];
  if (!label || !updatedAt) return '';
  const when = new Date(updatedAt).toLocaleString(document.documentElement.lang || 'fr-CA', {
    dateStyle: 'medium', timeStyle: 'short',
  });
  return `${label} — ${when}`;
}

async function post(path, payload) {
  const response = await fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload ?? {}),
    cache: 'no-store',
  });
  return response.json();
}

function showPanel(name) {
  $('panel-cases').hidden = name !== 'panel-cases';
  $('panel-add').hidden = name !== 'panel-add';
  $('panel-settings').hidden = name !== 'panel-settings';
}

function drawCases() {
  const list = $('case-list');
  list.replaceChildren();
  for (const item of cases.filter((entry) => entry.group === group)) {
    const row = document.createElement('li');
    const text = document.createElement('p');
    text.textContent = `${item.name}. ${dated(item.state, item.updatedAt)} ${item.next}`;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'handoff-action';
    button.textContent = 'Ouvrir';
    button.addEventListener('click', () => openCase(item.ref));
    row.append(text, button);
    list.append(row);
  }
}

async function loadCases() {
  const body = await post('/relay/v1/handoff/dashboard', {});
  if (!body.ok) return say(body.code);
  cases = Array.isArray(body.cases) ? body.cases : [];
  $('pharmacy-name').textContent = body.pharmacyName || '';
  role = body.role || '';
  drawCases();
}

async function openCase(ref) {
  const body = await post('/relay/v1/handoff/dashboard/open', { ref });
  if (!body.ok) return say(body.code);
  openRef = ref;
  $('case-detail').hidden = false;
  const form = body.form || {};
  const text = copy();
  const reason = text.reasons?.[form.reason] || '';
  const contact = form.contact === 'phone' ? text.phoneChoice : form.contact === 'email' ? text.emailChoice : '';
  $('case-name').textContent = form.name || '';
  $('case-reason').textContent = reason ? `${text.reason} : ${reason}` : '';
  $('case-contact').textContent = contact ? `${text.contact} : ${contact}` : '';
  $('case-phone').textContent = form.phone ? `${text.phone} : ${form.phone}` : form.email ? `${text.email} : ${form.email}` : '';
  $('case-line').textContent = dated(body.state, body.updatedAt);
  $('case-next').textContent = body.next || '';
  $('case-state').value = body.state;
}

async function signIn() {
  const staffId = $('staff-id').value.trim();
  if (!staffId) return say('staff-unknown');
  const body = await post('/relay/v1/handoff/staff-fixture', { staffId });
  if (body.code !== 'verified') return say(body.code || 'unverified');
  $('staff-sign-in').hidden = true;
  $('dashboard-work').hidden = false;
  $('pharmacy-name').textContent = body.pharmacyName || '';
  role = body.role || '';
  showPanel('panel-cases');
  await loadCases();
  const settings = await post('/relay/v1/handoff/dashboard/settings', {});
  if (settings.ok) {
    $('display-note').value = settings.settings?.displayNote || '';
    $('member-attach').checked = settings.settings?.memberCanAttach !== false;
    $('settings-role').textContent = settings.role === 'owner' ? 'Titulaire' : 'Membre';
    const owner = settings.role === 'owner';
    $('display-note').disabled = !owner;
    $('member-attach').disabled = !owner;
    $('save-settings').hidden = !owner;
  }
}

async function main() {
  let enabled = false;
  try {
    const config = await (await fetch('/relay/v1/client-config', { cache: 'no-store' })).json();
    termsVersion = typeof config.termsVersion === 'string' ? config.termsVersion : '';
    enabled = config.pharmacyDashboard === true && config.patientHandoff === true;
    founderMode = config.founderDashboard === true;
    if (config.hostedFixture) $('nav-settings').hidden = true;
  } catch { enabled = false; }
  if (!enabled) return;
  $('dashboard-closed').hidden = true;
  $('dashboard-app').hidden = false;
  if (founderMode) {
    const phone = $('staff-id');
    phone.type = 'tel';
    phone.labels[0].textContent = 'Numéro de téléphone de la pharmacie';
    $('dashboard-note').textContent = 'Tableau privé. Utilisez des renseignements fictifs.';
  }
  $('staff-continue').addEventListener('click', signIn);
  $('staff-id').addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    $('staff-continue').click();
  });
  $('nav-cases').addEventListener('click', () => { showPanel('panel-cases'); loadCases(); });
  $('nav-add').addEventListener('click', () => showPanel('panel-add'));
  $('nav-settings').addEventListener('click', () => showPanel('panel-settings'));
  $('show-open').addEventListener('click', () => { group = 'open'; drawCases(); });
  $('show-closed').addEventListener('click', () => { group = 'closed'; drawCases(); });
  $('accept-terms').addEventListener('click', async () => {
    const body = await post('/relay/v1/handoff/terms', { version: termsVersion });
    say(body.ok ? 'saved' : body.code);
    if (body.ok) $('dashboard-result').textContent = 'Les conditions sont acceptées.';
  });
  $('attach-request').addEventListener('click', async () => {
    const body = await post('/relay/v1/handoff/attach', {
      ref: $('claim-ref').value.trim(), confirm: true, termsVersion,
    });
    say(body.code);
    if (body.code === 'attached') {
      showPanel('panel-cases');
      await loadCases();
    }
  });
  $('save-state').addEventListener('click', async () => {
    const body = await post('/relay/v1/handoff/dashboard/state', { ref: openRef, state: $('case-state').value });
    if (!body.ok) return say(body.code);
    $('case-line').textContent = dated(body.state, body.updatedAt);
    $('case-next').textContent = body.next || '';
    say('committed');
    await loadCases();
  });
  $('save-settings').addEventListener('click', async () => {
    if (role !== 'owner') return say('owner-required');
    const body = await post('/relay/v1/handoff/dashboard/settings', {
      save: true,
      displayNote: $('display-note').value,
      memberCanAttach: $('member-attach').checked,
    });
    say(body.ok ? 'saved' : body.code);
    if (body.ok) $('dashboard-result').textContent = MESSAGES.saved;
  });
}

main();
