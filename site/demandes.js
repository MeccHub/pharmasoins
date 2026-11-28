import { HANDOFF_COPY } from '/handoff-copy.js';

const $ = (id) => document.getElementById(id);
const text = () => HANDOFF_COPY[document.documentElement.lang] || HANDOFF_COPY.fr;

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

function line(status) {
  if (!status?.updatedAt || !text()[status.state]) return text().invalid;
  const when = new Date(status.updatedAt).toLocaleString(document.documentElement.lang || 'fr', {
    dateStyle: 'long', timeStyle: 'short',
  });
  return `${text()[status.state]} — ${when}`;
}

async function main() {
  $('requests-title').textContent = text().requestsTitle;
  let enabled = false;
  try {
    const config = await (await fetch('/relay/v1/client-config')).json();
    enabled = config.patientHandoff === true;
  } catch { enabled = false; }
  if (!enabled) {
    $('message').textContent = text().unavailable;
    return;
  }
  const result = await (await fetch('/relay/v1/handoff/session', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  })).json();
  if (!result.ok || !result.requests?.length) {
    $('message').textContent = text().inaccessible;
    return;
  }
  const list = $('requests');
  list.replaceChildren();
  for (const item of result.requests) {
    const row = document.createElement('li');
    const status = document.createElement('p');
    status.className = 'status-line';
    status.textContent = line(item.status);
    const code = document.createElement('canvas');
    code.className = 'handoff-qr';
    code.setAttribute('aria-hidden', 'true');
    draw(code, item.matrix);
    const link = document.createElement('a');
    link.href = item.url;
    link.textContent = item.url;
    row.append(status, code, link);
    list.append(row);
  }
}

main();
