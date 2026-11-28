import { HANDOFF_COPY } from '/handoff-copy.js';

const $ = (id) => document.getElementById(id);
const text = () => HANDOFF_COPY[document.documentElement.lang] || HANDOFF_COPY.fr;
const ref = new URLSearchParams(location.search).get('r') || '';
const messages = () => ({
  invalid: text().invalid,
  expired: text().expired,
  revoked: text().revoked,
  'already-attached': text().already,
  attached: text().already,
  'patient-access-required': text().inaccessible,
  unverified: text().unverified,
  'pharmacy-not-listed': text().notListed,
  'sign-in': text().signInUnavailable,
});

function say(code) {
  $('message').textContent = messages()[code] || text().invalid;
}

async function post(path, payload) {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return response.json();
}

function showPatient(result) {
  if (!result.form) {
    say(result.code || 'patient-access-required');
    return;
  }
  $('patient-panel').hidden = false;
  $('patient-title').textContent = text().patientView;
  const line = $('attached-line');
  line.textContent = result.attached
    ? `${text().attached} ${result.attached.pharmacyName} — ${result.attached.at}`
    : text().show;
  const summary = $('summary');
  summary.replaceChildren();
  for (const [key, value] of [['name', result.form.name], ['reason', text().reasons[result.form.reason] || result.form.reason]]) {
    const row = document.createElement('div');
    const label = document.createElement('dt');
    label.textContent = text()[key];
    const item = document.createElement('dd');
    item.textContent = value;
    row.append(label, item);
    summary.append(row);
  }
}

async function main() {
  let enabled = false;
  try {
    const config = await (await fetch('/relay/v1/client-config')).json();
    enabled = config.patientHandoff === true;
  } catch { enabled = false; }
  if (!enabled) {
    $('message').textContent = text().unavailable;
    return;
  }
  const status = await post('/relay/v1/handoff/status', { ref });
  if (!status.options?.length) {
    say(status.code);
    return;
  }
  $('choices').hidden = false;
  $('patient').textContent = text().patientView;
  $('pharmacy').textContent = text().pharmacyView;
  $('patient').addEventListener('click', async () => {
    const proof = sessionStorage.getItem(`ps.handoff.proof.${ref}`) || '';
    showPatient(await post('/relay/v1/handoff/patient', { ref, proof }));
  });
  $('pharmacy').addEventListener('click', async () => {
    const gate = await post('/relay/v1/handoff/professional', { ref });
    $('pharmacy-panel').hidden = false;
    $('pharmacy-title').textContent = text().pharmacyView;
    $('pharmacy-note').textContent = `${text().signInUnavailable} ${text().signupUnavailable}`;
    if (gate.form) say('invalid');
  });
}

main();
