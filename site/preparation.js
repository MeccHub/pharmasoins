import { HANDOFF_COPY, HANDOFF_LOCALES } from '/handoff-copy.js';

const $ = (id) => document.getElementById(id);
const copy = () => HANDOFF_COPY[document.documentElement.lang] || HANDOFF_COPY.fr;

function paint() {
  const text = copy();
  $('prep-title').textContent = text.title;
  $('prep-lead').textContent = text.lead;
  $('name-label').textContent = text.name;
  $('reason-label').textContent = text.reason;
  $('contact-label').textContent = text.contact;
  $('phone-choice').textContent = text.phoneChoice;
  $('email-choice').textContent = text.emailChoice;
  $('phone-label').textContent = text.phone;
  $('email-label').textContent = text.email;
  $('consent-label').textContent = text.consent;
  $('create').textContent = text.create;
  const reason = $('reason');
  const selected = reason.value;
  reason.replaceChildren();
  for (const [value, label] of Object.entries(text.reasons)) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    reason.append(option);
  }
  if (selected) reason.value = selected;
}

function draw(canvas, rows) {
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

async function main() {
  let enabled = false;
  let fixture;
  try {
    const config = await (await fetch('/relay/v1/client-config')).json();
    enabled = config.patientHandoff === true;
    fixture = config.hostedFixture;
  } catch { enabled = false; }
  if (!enabled) {
    $('unavailable').hidden = false;
    return;
  }
  $('editor').hidden = false;
  const lang = $('lang');
  for (const locale of HANDOFF_LOCALES) {
    const option = document.createElement('option');
    option.value = locale;
    option.textContent = locale;
    lang.append(option);
  }
  const initial = new URLSearchParams(location.search).get('lang');
  if (HANDOFF_LOCALES.includes(initial)) document.documentElement.lang = initial;
  lang.value = document.documentElement.lang;
  lang.addEventListener('change', () => {
    document.documentElement.lang = lang.value;
    paint();
  });
  paint();
  $('consent').addEventListener('change', () => { $('create').disabled = !$('consent').checked; });
  const showContact = () => {
    const selected = document.querySelector('input[name="contact"]:checked')?.value;
    $('phone-field').hidden = selected !== 'phone';
    $('email-field').hidden = selected !== 'email';
  };
  document.querySelectorAll('input[name="contact"]').forEach((input) => {
    input.addEventListener('change', showContact);
  });
  if (fixture) {
    $('name').value = fixture.name;
    $('name').readOnly = true;
    $('phone').value = fixture.phone;
    $('phone').readOnly = true;
    document.querySelector('input[value="phone"]').checked = true;
    document.querySelector('input[value="email"]').disabled = true;
    showContact();
  }
  $('prep-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const contact = document.querySelector('input[name="contact"]:checked')?.value;
    const payload = {
      name: $('name').value,
      reason: $('reason').value,
      contact,
      phone: contact === 'phone' ? $('phone').value : '',
      email: contact === 'email' ? $('email').value : '',
      consent: $('consent').checked,
      locale: document.documentElement.lang,
    };
    const response = await fetch('/relay/v1/handoff/requests', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
    });
    const result = await response.json();
    if (!result.ok) {
      $('prep-error').hidden = false;
      $('prep-error').textContent = copy().invalid;
      return;
    }
    sessionStorage.setItem(`ps.handoff.proof.${result.ref}`, result.patientProof);
    $('editor').hidden = true;
    $('code').hidden = false;
    $('show-title').textContent = copy().show;
    $('code-link').href = result.url;
    $('code-link').textContent = result.url;
    draw($('qr'), result.matrix);
    $('qr').setAttribute('aria-label', copy().show);
  });
}

main();
void HANDOFF_LOCALES;
