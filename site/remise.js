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

let activeRef = ref;
let busy = false;

function draw(canvas, rows) {
  if (!Array.isArray(rows) || !rows.length) return;
  const size = rows.length;
  const scale = Math.max(2, Math.floor(280 / size));
  canvas.width = size * scale;
  canvas.height = size * scale;
  const pen = canvas.getContext('2d');
  pen.fillStyle = '#fff';
  pen.fillRect(0, 0, canvas.width, canvas.height);
  pen.fillStyle = '#000';
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x += 1) {
      if (row[x] === '1') pen.fillRect(x * scale, y * scale, scale, scale);
    }
  });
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
  const dated = result.status;
  $('status-line').textContent = dated?.updatedAt
    ? `${text()[dated.state] || text().invalid} — ${new Date(dated.updatedAt).toLocaleString(document.documentElement.lang || 'fr', { dateStyle: 'long', timeStyle: 'short' })}`
    : '';
  $('requests-link').textContent = text().requestsTitle;
  const canEmail = result.form.contact === 'email' && result.form.email;
  $('email-box').hidden = !canEmail;
  if (canEmail) {
    $('email-destination').textContent = result.form.email;
    $('email-confirm-label').textContent = text().emailConfirm;
    $('email-send').textContent = text().emailOptIn;
  }
  const unused = result.code === 'open';
  $('owner-actions').hidden = !unused;
  if (unused) {
    $('revoke').textContent = text().revokeCode;
    $('replace').textContent = text().replaceCode;
  }
}

function showReplacement(result) {
  const nextRef = result.ref;
  const proof = result.patientProof;
  if (!nextRef || !proof || !result.url || result.url.includes(proof)) {
    say('invalid');
    return;
  }
  sessionStorage.removeItem(`ps.handoff.proof.${activeRef}`);
  sessionStorage.setItem(`ps.handoff.proof.${nextRef}`, proof);
  activeRef = nextRef;
  const next = new URL(location.href);
  next.searchParams.set('r', nextRef);
  next.searchParams.delete('proof');
  history.replaceState(null, '', `${next.pathname}?${next.searchParams.toString()}`);
  $('replacement').hidden = false;
  $('show-line').textContent = text().show;
  $('code-link').href = result.url;
  $('code-link').textContent = result.url;
  draw($('qr'), result.matrix);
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
  const emailToken = new URLSearchParams(location.search).get('e');
  if (emailToken) {
    await post('/relay/v1/handoff/email-redeem', { ref: activeRef, token: emailToken });
    const clean = new URL(location.href);
    clean.searchParams.delete('e');
    history.replaceState(null, '', `${clean.pathname}?${clean.searchParams.toString()}`);
  }
  const status = await post('/relay/v1/handoff/status', { ref: activeRef });
  if (status.code === 'attached') $('message').textContent = text().already;
  if (!status.options?.length) {
    say(status.code);
    return;
  }
  $('choices').hidden = false;
  $('patient').textContent = text().patientView;
  $('pharmacy').textContent = text().pharmacyView;
  $('revoke').addEventListener('click', () => {
    if (busy) return;
    busy = true;
    const proof = sessionStorage.getItem(`ps.handoff.proof.${activeRef}`) || '';
    post('/relay/v1/handoff/revoke', { ref: activeRef, proof }).then((result) => {
      busy = false;
      if (!result.ok) {
        say(result.code || 'invalid');
        return;
      }
      sessionStorage.removeItem(`ps.handoff.proof.${activeRef}`);
      $('owner-actions').hidden = true;
      $('replacement').hidden = true;
      $('choices').hidden = true;
      say('revoked');
    }).catch(() => { busy = false; say('invalid'); });
  });
  $('replace').addEventListener('click', () => {
    if (busy) return;
    busy = true;
    const proof = sessionStorage.getItem(`ps.handoff.proof.${activeRef}`) || '';
    post('/relay/v1/handoff/replace', { ref: activeRef, proof }).then((result) => {
      busy = false;
      if (!result.ok) {
        say(result.code || 'invalid');
        return;
      }
      showReplacement(result);
    }).catch(() => { busy = false; say('invalid'); });
  });
  $('email-confirm').addEventListener('change', () => {
    $('email-send').disabled = !$('email-confirm').checked;
  });
  $('email-send').addEventListener('click', async () => {
    if (!$('email-confirm').checked) return;
    const proof = sessionStorage.getItem(`ps.handoff.proof.${activeRef}`) || '';
    const result = await post('/relay/v1/handoff/email-link', { ref: activeRef, proof, confirm: true });
    const link = typeof result.delivery?.text === 'string' ? result.delivery.text : '';
    const kept = result.ok && proof && link.startsWith(`${location.origin}/remise.html?r=${activeRef}&e=`) && !link.includes(proof);
    $('email-result').textContent = result.ok ? text().emailLocal : (messages()[result.code] || text().invalid);
    $('email-link').hidden = !kept;
    $('email-link').href = kept ? link : '';
    $('email-link').textContent = kept ? link : '';
  });
  $('patient').addEventListener('click', async () => {
    const proof = sessionStorage.getItem(`ps.handoff.proof.${activeRef}`) || '';
    showPatient(await post('/relay/v1/handoff/patient', { ref: activeRef, proof }));
  });
  $('pharmacy').addEventListener('click', async () => {
    const gate = await post('/relay/v1/handoff/professional', { ref: activeRef });
    $('pharmacy-panel').hidden = false;
    $('pharmacy-title').textContent = text().pharmacyView;
    $('pharmacy-note').textContent = `${text().signInUnavailable} ${text().signupUnavailable}`;
    if (gate.form) say('invalid');
  });
}

main();
