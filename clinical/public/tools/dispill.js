'use strict';

function addUtcDays(date, days) {
  const next = new Date(date.getTime());
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

function appendCell(row, tag, className, text) {
  const cell = document.createElement(tag);
  if (className) cell.className = className;
  cell.textContent = text;
  row.appendChild(cell);
}

function calculate() {
  const startDateInput = document.getElementById('startDate').value.trim();
  const patient = document.getElementById('patientName').value.trim();
  let weekly = 7;
  if (document.getElementById('q14j').checked) weekly = 14;
  if (document.getElementById('q28j').checked) weekly = 28;

  const container = document.getElementById('printout');
  container.replaceChildren();

  const heading = document.createElement('div');
  heading.className = 'dispill-patient-heading';
  heading.textContent = patient;
  container.appendChild(heading);

  const table = document.createElement('table');
  table.className = 'dispill-table';

  const headerRow = document.createElement('tr');
  [
    ['Début', 'col-date'],
    ['Fin', 'col-date'],
    ['Préparé par', 'col-sign'],
    ['Vérification', 'col-sign'],
    ['Changement', 'col-sign'],
  ].forEach(([label, cls]) => appendCell(headerRow, 'td', cls, label));
  table.appendChild(headerRow);

  const pairs = [];
  if (!startDateInput) {
    for (let i = 0; i < 35; i += 1) {
      pairs.push(['\u00a0', '\u00a0']);
    }
  } else {
    const startDate = new Date(`${startDateInput}T00:00:00Z`);
    if (!Number.isNaN(startDate.getTime())) {
      const endDate = addUtcDays(startDate, weekly * 35);
      let beginning = new Date(startDate.getTime());
      let ending = addUtcDays(startDate, weekly - 1);
      while (beginning <= endDate) {
        pairs.push([
          `${beginning.getUTCDate()}/${beginning.getUTCMonth() + 1}`,
          `${ending.getUTCDate()}/${ending.getUTCMonth() + 1}`,
        ]);
        beginning = addUtcDays(beginning, weekly);
        ending = addUtcDays(ending, weekly);
      }
    }
  }

  pairs.forEach(([d1, d2]) => {
    const row = document.createElement('tr');
    appendCell(row, 'td', 'col-date', d1);
    appendCell(row, 'td', 'col-date', d2);
    appendCell(row, 'td', 'col-sign', '');
    appendCell(row, 'td', 'col-sign', '');
    appendCell(row, 'td', 'col-sign', '');
    table.appendChild(row);
  });

  container.appendChild(table);
}

document.getElementById('btnGenerate').addEventListener('click', calculate);
document.getElementById('btnPrint').addEventListener('click', () => {
  if (!document.getElementById('printout').hasChildNodes()) calculate();
  window.print();
});
