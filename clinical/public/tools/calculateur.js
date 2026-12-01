'use strict';

const KG_PER_LB = 0.45359237;
const round1 = (n) => Math.round(n * 10) / 10;
let lastCopyText = '';

function num1(n) {
  return Number(n).toFixed(1).replace('.', ',');
}

function fmtSmart(n, dec = 2) {
  const x = Number(n);
  if (!Number.isFinite(x)) return '';
  if (Math.abs(x - Math.round(x)) < 1e-9) return String(Math.round(x));
  return x.toFixed(dec).replace(/0+$/, '').replace(/\.$/, '');
}

function todayYmd() {
  return new Date().toISOString().slice(0, 10);
}

function getWeightKg(v) {
  if (v.poidsKg) return v.poidsKg;
  if (v.poidsLb) return v.poidsLb * KG_PER_LB;
  return 0;
}

function classifyWarfarin(inr, t23) {
  if (t23) {
    if (inr < 2) return 'sous-thérapeutique';
    if (inr <= 3) return 'thérapeutique';
    return 'suprathérapeutique';
  }
  if (inr < 2.5) return 'sous-thérapeutique';
  if (inr <= 3.5) return 'thérapeutique';
  return 'suprathérapeutique';
}

function applyPctRange(wk, p) {
  const m = p.match(/-?\d+[.,]?\d*/g);
  if (!m || !m.length) return 'continuer idem';
  const nums = m.map((x) => parseFloat(x.replace(',', '.')) / 100);
  if (nums.length === 1) return `${(wk * (1 + nums[0])).toFixed(1)} mg/sem`;
  const a = wk * (1 + nums[0]);
  const b = wk * (1 + nums[1]);
  return `${Math.min(a, b).toFixed(1)} – ${Math.max(a, b).toFixed(1)} mg/sem`;
}

function extractFollowup(s) {
  const t = s.toLowerCase();
  const m = t.match(/(\d+)\s*(?:–|-)?\s*(\d+)?\s*(semaine|semaines|jour|jours)/);
  if (!m) return { n: 4, unit: 'weeks', label: '4 semaines' };
  const n2 = m[2] ? Number(m[2]) : Number(m[1]);
  const u = m[3].startsWith('jour') ? 'days' : 'weeks';
  const base = u === 'weeks' ? (n2 > 1 ? 'semaines' : 'semaine') : (n2 > 1 ? 'jours' : 'jour');
  return { n: n2, unit: u, label: `${m[1]}${m[2] ? `–${m[2]}` : ''} ${base}` };
}

function addFromToday(n, unit) {
  const d = new Date();
  d.setDate(d.getDate() + (unit === 'weeks' ? n * 7 : n));
  return d.toISOString().slice(0, 10);
}

const calcType = document.getElementById('calcType');
const calcForm = document.getElementById('calcForm');
const result = document.getElementById('result');
const refCard = document.getElementById('refCard');
const btnCopy = document.getElementById('btnCopy');
const copyPreview = document.getElementById('copyPreview');

function updateCopyPreview(text) {
  if (!copyPreview) return;
  copyPreview.textContent = text || '';
  copyPreview.classList.toggle('hidden', !text);
}

function renderResultNodes(rows = [], notes = [], level = 'ok') {
  const card = document.createElement('div');
  card.className = 'cardR';
  rows.forEach(([label, val]) => {
    const line = document.createElement('div');
    const b = document.createElement('b');
    b.textContent = `${label}: `;
    line.append(b, document.createTextNode(String(val)));
    card.append(line);
  });
  (notes || []).forEach((noteText) => {
    const note = document.createElement('div');
    note.className = `n ${level}`;
    note.textContent = noteText;
    card.append(note);
  });
  return card;
}

const defs = {
  pedi: {
    label: 'Pédiatrique',
    fields: [
      { id: 'poidsPair', label: 'Poids', type: 'weightPair' },
      { id: 'dose', label: 'Dose (mg/kg/dose)', type: 'number', value: '' },
      { id: 'concPair', label: 'Concentration', type: 'concPair', value: '', mode: 'mg5ml', options: [['mgml', 'mg/mL'], ['mg5ml', 'mg/5mL']] },
    ],
    run: (v) => {
      const kg = getWeightKg(v);
      const doseMg = kg * v.dose;
      const doseDay = doseMg * 4;
      const mgPerMl = v.concMode === 'mg5ml' ? v.conc / 5 : v.conc;
      const mlDose = doseMg / Math.max(0.0001, mgPerMl);
      return renderResultNodes([
        ['Dose quotidienne', `${Math.round(doseDay)} mg`],
        ['Dose par prise', `${round1(mlDose).toFixed(1)} mL (${Math.round(doseMg)} mg)`],
      ]);
    },
  },
  pyrantel: {
    label: 'Pyrantel',
    fields: [
      { id: 'poidsPair', label: 'Poids', type: 'weightPair' },
      { id: 'mgBaseKg', label: 'Dose mg base/kg', type: 'number', value: '11' },
    ],
    run: (v) => {
      const kg = getWeightKg(v);
      const rawDose = kg * v.mgBaseKg;
      const maxDoseMg = 8 * 125;
      const dose = Math.min(rawDose, maxDoseMg);
      const capped = rawDose > maxDoseMg;
      const compDose = Math.round((dose / 125) * 4) / 4;
      const compTotal = Math.round(((dose * 2) / 125) * 4) / 4;
      const mlDose = dose / 50;
      const mlTotal = mlDose * 2;
      const notes = capped ? ['⚠ Dose plafonnée : maximum 8 comprimés (1000 mg) par dose.'] : [];
      return renderResultNodes([
        ['Posologie comprimé', `${fmtSmart(compDose, 2)} comprimé(s) de 125 mg`],
        ['Posologie liquide', `${fmtSmart(round1(mlDose), 1)} mL (250 mg/5mL)`],
        ['Total traitement (J0 + J14) comprimés', `${fmtSmart(compTotal, 2)} comprimé(s)`],
        ['Total traitement (J0 + J14) liquide', `${fmtSmart(round1(mlTotal), 1)} mL`],
      ], notes, capped ? 'warn' : 'ok');
    },
  },
  abx_ped: {
    label: 'Antibiotique pédiatrique',
    fields: [
      { id: 'poidsPair', label: 'Poids', type: 'weightPair' },
      { id: 'dose', label: 'Dose', type: 'number', value: '50' },
      { id: 'doseMode', label: 'Type dose', type: 'select', value: 'day', options: [['day', 'mg/kg/jr'], ['dose', 'mg/kg/dose']] },
      { id: 'prises', label: 'Prises / jour', type: 'number', value: '2' },
      { id: 'concMg5', label: 'Suspension (mg/5mL)', type: 'number', value: '250' },
      { id: 'duree', label: 'Durée traitement (jours)', type: 'number', value: '7' },
    ],
    run: (v) => {
      const kg = getWeightKg(v);
      const prises = Math.max(1, v.prises || 1);
      const dosePer = v.doseMode === 'day' ? (kg * v.dose) / prises : kg * v.dose;
      const doseDay = dosePer * prises;
      const mlPer = (dosePer * 5) / Math.max(0.0001, v.concMg5);
      const totalMl = mlPer * prises * Math.max(1, v.duree || 1);
      return renderResultNodes([
        ['Dose quotidienne', `${Math.round(doseDay)} mg`],
        ['Dose par prise', `${round1(mlPer).toFixed(1)} mL (${Math.round(dosePer)} mg)`],
        ['Total mL traitement', `${round1(totalMl).toFixed(1)} mL`],
      ]);
    },
  },
  warfarin: {
    label: 'Warfarine (ajustement)',
    fields: [
      { id: 'target', label: 'Cible INR', type: 'select', value: '23', options: [['23', '2.0–3.0'], ['2535', '2.5–3.5']] },
      { id: 'inr', label: 'INR actuel', type: 'number', value: '' },
      { id: 'weekly', label: 'Dose hebdo actuelle (mg)', type: 'number', value: '' },
      { id: 'variation', label: 'Facteur de variation identifié ?', type: 'select', value: 'non', options: [['oui', 'Oui'], ['non', 'Non']] },
    ],
    run: (v) => {
      const i = v.inr;
      const t23 = v.target === '23';
      const varId = v.variation === 'oui';
      const wk = v.weekly;
      let suggestion = '';
      let pct = '';
      let doseTxt = 'continuer idem';
      if (varId) {
        if (t23) {
          if (i <= 1.5) suggestion = 'Dose de charge × 3 jours puis INR dans 1 semaine; Aviser MD; Considérer HFPM — INR dans 3 jours';
          else if (i <= 1.79) suggestion = 'Dose de charge × 2 jours puis INR dans 1–2 semaines; Aviser MD; Considérer HFPM — INR dans 3 jours';
          else if (i <= 1.99) suggestion = 'Dose de charge × 1 jour puis INR dans 4 semaines';
          else if (i <= 3.09) suggestion = 'INR thérapeutique — continuer même dose INR dans 4 semaines';
          else if (i <= 3.39) suggestion = 'INR suprathérapeutique — continuer même dose INR dans 2–4 semaines';
          else if (i <= 3.79) suggestion = 'Omettre une dose ou continuer à monitorer INR dans 1–2 semaines';
          else if (i <= 4.59) suggestion = 'Omettre une dose INR dans 1 semaine';
          else suggestion = 'Omettre 2 doses INR dans 1 semaine';
        } else {
          if (i <= 1.5) suggestion = 'Dose de charge × 3 jours puis INR dans 1 semaine; Aviser MD; Considérer HFPM — INR dans 3 jours';
          else if (i <= 1.99) suggestion = 'Dose de charge × 2 jours puis INR dans 1 semaine; Aviser MD; Considérer HFPM — INR dans 3 jours';
          else if (i <= 2.29) suggestion = 'Dose de charge × 1 jour INR dans 1–2 semaines';
          else if (i <= 2.49) suggestion = 'Dose de charge × 1 jour INR dans 2–4 semaines';
          else if (i <= 3.59) suggestion = 'INR thérapeutique — continuer même dose INR dans 4 semaines';
          else if (i <= 3.99) suggestion = 'INR suprathérapeutique — continuer même dose INR dans 2–4 semaines';
          else if (i <= 4.49) suggestion = 'Omettre une dose ou continuer à monitorer INR dans 1 semaine';
          else if (i <= 5.39) suggestion = 'Omettre une dose INR dans 1 semaine Aviser MD';
          else suggestion = 'Omettre 2 doses Diriger vers MD — INR dans 2 jours';
        }
      } else if (t23) {
        if (i <= 1.5) { suggestion = 'Dose de charge × 2–3 jours puis INR dans 1 semaine Aviser MD — Considérer HFPM (INR dans 3–4 jours) Augmenter dose de 15–20%'; pct = '15–20%'; }
        else if (i <= 1.79) { suggestion = 'Dose de charge × 2 jours puis INR dans 1–2 semaines Aviser MD — Considérer HFPM Augmenter dose de 10–12,5%'; pct = '10–12,5%'; }
        else if (i <= 1.99) { suggestion = 'Dose de charge × 1 jour puis INR dans 2–4 semaines Augmenter dose de 5–7,5%'; pct = '5–7,5%'; }
        else if (i <= 3.09) suggestion = 'INR thérapeutique — continuer même dose INR dans 4 semaines';
        else if (i <= 3.39) suggestion = 'INR suprathérapeutique — continuer même dose INR dans 2–4 semaines';
        else if (i <= 3.79) { suggestion = 'INR suprathérapeutique Diminuer dose de 5%'; pct = '-5%'; }
        else if (i <= 4.59) { suggestion = 'Omettre 1 dose et INR dans 1 semaine Diminuer dose de 5–7,5%'; pct = '-5 à -7,5%'; }
        else { suggestion = 'Omettre 2 doses et INR dans 2 jours Diminuer dose de 10–15%'; pct = '-10 à -15%'; }
      } else {
        if (i <= 1.5) { suggestion = 'Dose de charge × 3 jours puis INR dans 1 semaine Aviser MD — HFPM (INR dans 3–4 jours) Augmenter dose de 15–20%'; pct = '15–20%'; }
        else if (i <= 1.89) { suggestion = 'Dose de charge × 2 jours puis INR dans 1 semaine Aviser MD — HFPM Augmenter dose de 10–12,5%'; pct = '10–12,5%'; }
        else if (i <= 2.29) { suggestion = 'Dose de charge × 1 jour puis INR dans 2 semaines Augmenter dose de 7,5–10%'; pct = '7,5–10%'; }
        else if (i <= 2.49) { suggestion = 'INR sub-thérapeutique INR dans 2–4 semaines Augmenter dose de 3–5%'; pct = '3–5%'; }
        else if (i <= 3.59) suggestion = 'INR thérapeutique — continuer même dose INR dans 4 semaines';
        else if (i <= 3.99) suggestion = 'INR suprathérapeutique — continuer même dose INR dans 2–4 semaines';
        else if (i <= 4.49) { suggestion = 'Omettre 1 dose et INR dans 1 semaine Diminuer dose de 2,5–5%'; pct = '-2,5 à -5%'; }
        else if (i <= 5.39) { suggestion = 'Omettre 1 dose et INR dans 1 semaine Aviser MD Diminuer dose de 5–7,5%'; pct = '-5 à -7,5%'; }
        else { suggestion = 'Omettre 2 doses et INR dans 2 jours Diriger vers MD Diminuer dose de 10–15%'; pct = '-10 à -15%'; }
      }
      const rows = [];
      if (pct) {
        rows.push(['Ajustement dose', pct]);
        doseTxt = wk ? applyPctRange(wk, pct) : `ajuster ${pct}`;
      }
      if (wk && pct) rows.push(['Dose hebdo cible (approx.)', doseTxt]);
      const cls = classifyWarfarin(i, t23);
      const cibleTxt = t23 ? '2-3' : '2,5-3,5';
      const freq = extractFollowup(suggestion);
      const nextDate = addFromToday(freq.n, freq.unit);
      lastCopyText = `${todayYmd()}: INR = ${num1(i)} (${cls}). Cible: ${cibleTxt}. Dose: ${doseTxt || 'continuer idem'}. Facteur de variation: ${v.variation}. Prochain INR dans ${freq.label} le ${nextDate}.`;
      updateCopyPreview(lastCopyText);
      return renderResultNodes(rows, [suggestion], 'warn');
    },
  },
  custom: {
    label: 'Autre',
    fields: [
      { id: 'poidsPair', label: 'Poids', type: 'weightPair' },
      { id: 'dose', label: 'Dose', type: 'number', value: '' },
      { id: 'doseMode', label: 'Type dose', type: 'select', value: 'day', options: [['day', 'mg/kg/jr'], ['dose', 'mg/kg/dose']] },
      { id: 'prises', label: 'Prises / jour', type: 'number', value: '2' },
      { id: 'duree', label: 'Durée traitement (jours)', type: 'number', value: '7' },
      { id: 'concMg', label: 'Concentration (mg)', type: 'number', value: '' },
      { id: 'concMl', label: 'Unité (mL)', type: 'number', value: '' },
    ],
    run: (v) => {
      const kg = getWeightKg(v);
      const prises = Math.max(1, v.prises || 1);
      const dosePer = v.doseMode === 'day' ? (kg * v.dose) / prises : kg * v.dose;
      const day = dosePer * prises;
      const rows = [
        ['Dose par jour', `${Math.round(day)} mg`],
        ['Dose par prise', `${Math.round(dosePer)} mg`],
      ];
      if (v.concMg && v.concMl) {
        const ratio = `${v.concMg} mg / ${v.concMl} mL`;
        const mlDose = dosePer / (v.concMg / Math.max(0.0001, v.concMl));
        const totalMl = mlDose * prises * Math.max(1, v.duree || 1);
        rows.push(['Ratio concentration', ratio]);
        rows.push(['Volume par prise', `${round1(mlDose).toFixed(1)} mL`]);
        rows.push(['Total mL traitement', `${round1(totalMl).toFixed(1)} mL`]);
      }
      return renderResultNodes(rows);
    },
  },
};

Object.entries(defs).forEach(([k, v]) => {
  const o = document.createElement('option');
  o.value = k;
  o.textContent = v.label;
  calcType.appendChild(o);
});

function renderForm() {
  calcForm.replaceChildren();
  defs[calcType.value].fields.forEach((m) => {
    const wrap = document.createElement('label');
    wrap.textContent = m.label;
    if (m.type === 'select') {
      const inp = document.createElement('select');
      (m.options || []).forEach(([v, l]) => {
        const o = document.createElement('option');
        o.value = v;
        o.textContent = l;
        inp.appendChild(o);
      });
      inp.value = m.value;
      inp.id = m.id;
      wrap.appendChild(inp);
    } else if (m.type === 'concPair') {
      const row = document.createElement('div');
      row.className = 'pair-conc';
      const val = document.createElement('input');
      val.type = 'number';
      val.id = 'conc';
      val.value = m.value || '';
      const mode = document.createElement('select');
      mode.id = 'concMode';
      (m.options || []).forEach(([v, l]) => {
        const o = document.createElement('option');
        o.value = v;
        o.textContent = l;
        mode.appendChild(o);
      });
      mode.value = m.mode || 'mg5ml';
      row.append(val, mode);
      wrap.appendChild(row);
    } else if (m.type === 'weightPair') {
      const row = document.createElement('div');
      row.className = 'pair-weight';
      const kg = document.createElement('input');
      kg.type = 'number';
      kg.id = 'poidsKg';
      kg.placeholder = 'kg';
      const lb = document.createElement('input');
      lb.type = 'number';
      lb.id = 'poidsLb';
      lb.placeholder = 'lbs';
      kg.addEventListener('input', () => {
        const v = parseFloat(kg.value);
        lb.value = Number.isNaN(v) ? '' : (v / KG_PER_LB).toFixed(2);
      });
      lb.addEventListener('input', () => {
        const v = parseFloat(lb.value);
        kg.value = Number.isNaN(v) ? '' : (v * KG_PER_LB).toFixed(2);
      });
      row.append(kg, lb);
      wrap.appendChild(row);
    } else {
      const inp = document.createElement('input');
      inp.type = m.type;
      inp.value = m.value;
      inp.id = m.id;
      wrap.appendChild(inp);
    }
    calcForm.appendChild(wrap);
  });
  refCard.classList.toggle('hidden', calcType.value !== 'pedi');
  btnCopy.classList.toggle('hidden', calcType.value !== 'warfarin');
  updateCopyPreview('');
}

function getVals() {
  const vals = {};
  defs[calcType.value].fields.forEach((m) => {
    if (m.type === 'concPair') {
      vals.conc = Number(document.getElementById('conc')?.value || 0);
      vals.concMode = document.getElementById('concMode')?.value || 'mg5ml';
      return;
    }
    if (m.type === 'weightPair') {
      vals.poidsKg = Number(document.getElementById('poidsKg')?.value || 0);
      vals.poidsLb = Number(document.getElementById('poidsLb')?.value || 0);
      return;
    }
    const raw = document.getElementById(m.id).value;
    vals[m.id] = m.type === 'number' ? Number(raw || 0) : raw;
  });
  return vals;
}

document.getElementById('btnCalc').addEventListener('click', (e) => {
  e.preventDefault();
  try {
    result.replaceChildren(defs[calcType.value].run(getVals()));
  } catch {
    result.textContent = 'Paramètres invalides.';
  }
});

document.getElementById('btnReset').addEventListener('click', () => {
  renderForm();
  result.textContent = '';
  lastCopyText = '';
});

btnCopy.addEventListener('click', async () => {
  if (!lastCopyText) {
    result.textContent = 'Calculez d’abord.';
    return;
  }
  try {
    await navigator.clipboard.writeText(lastCopyText);
    btnCopy.textContent = 'Copié ✓';
    setTimeout(() => { btnCopy.textContent = 'Copier'; }, 1200);
  } catch {
    result.textContent = 'Copie impossible.';
  }
});

calcType.addEventListener('change', () => {
  renderForm();
  result.textContent = '';
  lastCopyText = '';
});

renderForm();
