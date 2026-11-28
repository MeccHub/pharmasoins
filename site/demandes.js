import { HANDOFF_COPY } from '/handoff-copy.js';

const $ = (id) => document.getElementById(id);
const text = () => HANDOFF_COPY[document.documentElement.lang] || HANDOFF_COPY.fr;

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
    const link = document.createElement('a');
    link.href = item.url;
    link.textContent = item.url;
    row.append(status, link);
    list.append(row);
  }
}

main();
