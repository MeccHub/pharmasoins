'use strict';

const DAYS = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'];
const KEY_PHARMACY = 'pharmasoins.horairePlancher.pharmacyName';
const KEY_EMPLOYEES = 'pharmasoins.horairePlancher.employees';
const DEFAULT_EMPLOYEES = [];

let pharmacyName = '';
let employeeNames = [...DEFAULT_EMPLOYEES];

function loadFromStorage() {
  try {
    pharmacyName = localStorage.getItem(KEY_PHARMACY) || '';
    const stored = localStorage.getItem(KEY_EMPLOYEES);
    if (stored) {
      employeeNames = stored.split('|').map((n) => n.trim()).filter(Boolean);
    }
  } catch {}
}

function saveToStorage() {
  try {
    localStorage.setItem(KEY_PHARMACY, pharmacyName);
    localStorage.setItem(KEY_EMPLOYEES, employeeNames.join('|'));
  } catch {}
}

function applyConfigView() {
  document.getElementById('pageTitle').textContent = pharmacyName
    ? `${pharmacyName} – Feuille de temps (Plancher)`
    : 'Feuille de temps – Plancher';
  document.getElementById('setup').classList.add('hidden');
  document.getElementById('controls').classList.remove('hidden');
  document.getElementById('bottomButtons').classList.remove('hidden');
}

function saveConfigAndInit() {
  pharmacyName = document.getElementById('pharmacyName').value.trim();
  const namesText = document.getElementById('employeeNames').value.trim();
  employeeNames = namesText ? namesText.split('\n').map((n) => n.trim()).filter(Boolean) : [];
  saveToStorage();
  applyConfigView();
}

function skipConfig() {
  document.getElementById('setup').classList.add('hidden');
  document.getElementById('controls').classList.remove('hidden');
  document.getElementById('bottomButtons').classList.remove('hidden');
}

function showConfigAgain() {
  document.getElementById('setup').classList.remove('hidden');
  document.getElementById('controls').classList.add('hidden');
  document.getElementById('weeks').replaceChildren();
  document.getElementById('bottomButtons').classList.add('hidden');
  document.getElementById('pharmacyName').value = pharmacyName;
  document.getElementById('employeeNames').value = employeeNames.join('\n');
}

function addWeek(parent, mondayDate) {
  const block = document.createElement('div');
  block.className = 'week-block';

  const table = document.createElement('table');
  table.className = 'schedule-table';
  const thead = document.createElement('thead');

  const dateRow = document.createElement('tr');
  const corner = document.createElement('th');
  corner.rowSpan = 2;
  corner.className = 'table-corner';
  dateRow.appendChild(corner);

  for (let i = 0; i < 6; i += 1) {
    const d = new Date(mondayDate.getTime());
    d.setDate(mondayDate.getDate() + i);
    const th = document.createElement('th');
    th.textContent = `${d.getDate()}/${d.getMonth() + 1}`;
    dateRow.appendChild(th);
  }

  const dayRow = document.createElement('tr');
  DAYS.forEach((dayName) => {
    const th = document.createElement('th');
    th.textContent = dayName;
    dayRow.appendChild(th);
  });

  thead.append(dateRow, dayRow);
  const tbody = document.createElement('tbody');
  const names = employeeNames.length > 0 ? employeeNames : ['Employé 1', 'Employé 2', 'Employé 3'];

  names.forEach((name) => {
    const tr = document.createElement('tr');
    const nameCell = document.createElement('td');
    nameCell.className = 'emp-cell';
    nameCell.contentEditable = 'true';
    nameCell.textContent = name;
    tr.appendChild(nameCell);
    for (let i = 0; i < 6; i += 1) {
      const td = document.createElement('td');
      const input = document.createElement('input');
      input.type = 'text';
      input.setAttribute('aria-label', `${name || 'Employé'} — ${DAYS[i]}`);
      td.appendChild(input);
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  });

  table.append(thead, tbody);
  block.appendChild(table);
  parent.appendChild(block);
}

function generateTables() {
  const input = document.getElementById('startDate').value;
  if (!input) return;
  const start = new Date(`${input}T12:00:00`);
  if (Number.isNaN(start.getTime())) return;
  const day = start.getDay() || 7;
  if (day !== 1) start.setDate(start.getDate() + (8 - day));

  const container = document.getElementById('weeks');
  container.replaceChildren();
  addWeek(container, new Date(start.getTime()));
  const week2 = new Date(start.getTime());
  week2.setDate(start.getDate() + 7);
  addWeek(container, week2);
}

document.getElementById('btnSaveConfig').addEventListener('click', saveConfigAndInit);
document.getElementById('btnSkipConfig').addEventListener('click', skipConfig);
document.getElementById('btnEditConfig').addEventListener('click', showConfigAgain);
document.getElementById('startDate').addEventListener('change', generateTables);
document.getElementById('printBtn').addEventListener('click', () => window.print());

loadFromStorage();
if (pharmacyName || employeeNames.length > 0) {
  applyConfigView();
}
