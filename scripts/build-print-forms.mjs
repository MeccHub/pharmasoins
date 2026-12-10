// Printable paper forms (pharmd.ca fork) — for patients who are not comfortable with screens.
// Generates into dist/ after build-pages:
//   /imprimes/            index of all forms
//   /imprimes/patient.html  generic large-print patient request form (patient fills with a pen)
//   /imprimes/<id>.html     one staff interview checklist per condition protocol (clinician wording)
// No JavaScript on these pages; styles live in imprimes.css (the site CSP forbids inline styles).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const fr = (v) => (v && typeof v === 'object' ? v.fr ?? '' : v ?? '');

const JS = `
// Print support: the button prints, and ?print opens the dialog as soon as the page loads.
document.addEventListener('DOMContentLoaded', () => {
  for (const b of document.querySelectorAll('.print-btn')) b.addEventListener('click', () => window.print());
  if (new URLSearchParams(location.search).has('print')) setTimeout(() => window.print(), 150);
});
`;

const CSS = `
@page { size: letter; margin: 14mm; }
* { box-sizing: border-box; }
body { font-family: Georgia, 'Times New Roman', serif; color: #111; margin: 0 auto; max-width: 19cm; padding: 10px; font-size: 14pt; line-height: 1.45; }
.staff body, body.staff { font-size: 11pt; }
header { border-bottom: 3px solid #1d6b4e; padding-bottom: 6px; margin-bottom: 12px; }
h1 { font-size: 20pt; margin: 0 0 2px; } h2 { font-size: 14pt; margin: 18px 0 6px; border-bottom: 1px solid #bbb; padding-bottom: 2px; }
.sub { color: #444; font-size: 11pt; margin: 0; }
.box { border: 1.5px solid #333; border-radius: 6px; padding: 10px 12px; margin: 10px 0; page-break-inside: avoid; }
.line { display: inline-block; border-bottom: 1px solid #333; min-width: 7cm; }
.w4 { min-width: 4cm; } .w5 { min-width: 5cm; } .w6 { min-width: 6cm; } .w7 { min-width: 7cm; }
.w8 { min-width: 8cm; } .w9 { min-width: 9cm; } .w10 { min-width: 10cm; } .w12 { min-width: 12cm; }
.line.full { display: block; min-height: 1.5em; }
.cb { font-size: 15pt; } .q { margin: 9px 0; page-break-inside: avoid; }
.opt { margin: 2px 0 2px 1.2em; }
.urgent { border: 2.5px solid #a40000; background: #fff5f5; }
.muted { color: #555; font-size: 10pt; }
.cols { display: flex; gap: 18px; flex-wrap: wrap; } .cols > div { flex: 1 1 7cm; }
footer { margin-top: 14px; border-top: 1px solid #bbb; padding-top: 6px; font-size: 9pt; color: #555; }
.noprint { background: #e8f4ef; border: 1px solid #1d6b4e; border-radius: 6px; padding: 8px 12px; font-family: system-ui, sans-serif; font-size: 11pt; display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.print-btn { font-size: 14pt; font-family: system-ui, sans-serif; padding: 8px 22px; border: 0; border-radius: 8px; background: #1d6b4e; color: #fff; cursor: pointer; }
.print-btn:hover { background: #155a40; }
a.printlink { font-family: system-ui, sans-serif; font-size: 10.5pt; margin-left: 8px; }
@media print { .noprint { display: none; } body { padding: 0; } }
ul.idx { list-style: none; padding: 0; } ul.idx li { margin: 4px 0; }
`;

const page = (title, body, staff = false) => `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(title)} — Formulaire imprimable</title>
<link rel="stylesheet" href="/imprimes/imprimes.css"><script src="/imprimes/imprimes.js" defer></script></head>
<body${staff ? ' class="staff"' : ''}>
<div class="noprint"><button class="print-btn" type="button">🖨️ Imprimer</button> <span>Format lettre US. Le patient remplit la feuille au stylo.</span></div>
${body}
<footer>Formulaire généré à partir des protocoles ouverts Pharmasoins (GPL-3.0) — aide documentaire seulement, le pharmacien valide chaque décision. pharmd.ca</footer>
</body></html>`;

const idLine = (label, width = '7cm') => `<div class="q">${esc(label)} : <span class="line w${parseInt(width, 10)}">&nbsp;</span></div>`;
const yesNo = (label) => `<div class="q"><span class="cb">☐</span> Oui &nbsp; <span class="cb">☐</span> Non — ${esc(label)}</div>`;

// ---- generic patient form (plain French, large print, filled by the patient with a pen) ----
function patientForm() {
  const b = `
<header><h1>Demande de consultation à la pharmacie</h1>
<p class="sub">Remplissez ce que vous pouvez, au stylo, en lettres détachées. Ce n'est pas grave si vous ne savez pas tout :
l'équipe de la pharmacie va le revoir avec vous.</p></header>

<div class="box urgent"><strong>Si vous avez une douleur à la poitrine, de la difficulté à respirer, ou si ça presse beaucoup :
dites-le tout de suite à l'équipe au comptoir.</strong></div>

<h2>1. Qui êtes-vous ?</h2>
${idLine('Prénom et nom', '10cm')}
${idLine('Date de naissance (jour / mois / année)')}
${idLine('Numéro de la carte soleil (RAMQ), si vous l’avez')}
${idLine('Téléphone où on peut vous joindre')}
<div class="q">La demande est : <span class="cb">☐</span> pour moi &nbsp; <span class="cb">☐</span> pour quelqu'un d'autre (qui ? <span class="line w5">&nbsp;</span>)</div>

<h2>2. Qu'est-ce qui vous amène ?</h2>
<p class="muted">Dans vos mots : qu'est-ce qui ne va pas, ou qu'est-ce que vous voulez (ex. renouveler des pilules, un vaccin, un conseil) ?</p>
<div class="line full">&nbsp;</div><div class="line full">&nbsp;</div><div class="line full">&nbsp;</div>
${idLine('Depuis quand ?', '8cm')}
${yesNo('Est-ce que ça empire ?')}
${yesNo('Avez-vous déjà consulté un médecin ou une infirmière pour ça ?')}
${yesNo('Avez-vous déjà essayé quelque chose (pommade, sirop, pilule) ?')}
<div class="q">Si oui, quoi ? <span class="line w9">&nbsp;</span></div>

<h2>3. Votre santé</h2>
<div class="q">Médicaments que vous prenez (ou apportez vos bouteilles — c'est encore mieux) :</div>
<div class="line full">&nbsp;</div><div class="line full">&nbsp;</div>
${idLine('Allergies (médicaments ou autres)', '9cm')}
${yesNo('Êtes-vous enceinte, ou est-ce possible ? (ou vous allaitez ?)')}
${yesNo('Avez-vous des problèmes de reins, de foie ou de cœur connus ?')}

<h2>4. Signature</h2>
<p class="muted">J'accepte que la pharmacie utilise ces renseignements pour m'aider. Ils restent dans mon dossier à la pharmacie.</p>
<div class="cols"><div>${idLine('Signature', '7cm')}</div><div>${idLine('Date', '4cm')}</div></div>

<div class="box"><strong>Réservé à l'équipe de la pharmacie</strong>
<div class="cols"><div>${idLine('Reçu par', '5cm')}${idLine('Date et heure', '5cm')}</div>
<div>${idLine('Saisi au tableau (référence)', '5cm')}${idLine('Protocole retenu', '5cm')}</div></div></div>`;
  return page('Demande de consultation (patient)', b);
}

// ---- one staff checklist per protocol (clinician wording, filled during the interview) ----
const renderQ = (q) => {
  const label = fr(q.label);
  if (q.type === 'boolean') return yesNo(label);
  if (q.type === 'number') return idLine(`${label}${q.unit ? ` (${q.unit})` : ''}`, '4cm');
  const opts = (q.options ?? []).map((o) => `<div class="opt"><span class="cb">☐</span> ${esc(fr(o.label))}</div>`).join('');
  return `<div class="q">${esc(label)}${q.type === 'multi-select' ? ' <span class="muted">(cocher tout ce qui s’applique)</span>' : ''}${opts}</div>`;
};

function protocolForm(p) {
  const flags = (p.redFlags ?? []).filter((f) => String(f.severity).startsWith('urgent') || String(f.severity).startsWith('refer'));
  const b = `
<header><h1>${esc(fr(p.title))}</h1>
<p class="sub">Entrevue dirigée — rempli par l'équipe avec le patient. Cadre ${esc(p.framework)} · ${esc(p.id)}</p></header>
<div class="cols"><div>${idLine('Patient', '6cm')}${idLine('NAM', '5cm')}</div><div>${idLine('Date de naissance', '5cm')}${idLine('Date', '4cm')}</div></div>

<div class="box urgent"><strong>Drapeaux rouges — arrêter et orienter si coché :</strong>
${flags.map((f) => `<div class="q"><span class="cb">☐</span> ${esc(fr(f.label))} <span class="muted">[${esc(f.severity)}]</span></div>`).join('') || '<div class="muted">Voir le protocole.</div>'}
</div>

<h2>Questions d'évaluation</h2>
${(p.intakeQuestions ?? []).map(renderQ).join('')}

<h2>Décision du pharmacien</h2>
<div class="q"><span class="cb">☐</span> Urgence (911) &nbsp; <span class="cb">☐</span> Référence médicale &nbsp; <span class="cb">☐</span> Prise en charge en pharmacie &nbsp; <span class="cb">☐</span> Autosoins</div>
${idLine('Conduite / traitement retenu', '12cm')}
<div class="line full">&nbsp;</div>
${idLine('Suivi prévu', '9cm')}
${idLine('Acte facturé', '9cm')}
<div class="cols"><div>${idLine('Pharmacien(ne)', '6cm')}</div><div>${idLine('Signature', '6cm')}</div></div>`;
  return page(fr(p.title), b, true);
}

export function buildPrintForms({ outDir = path.join(ROOT, 'dist') } = {}) {
  const dir = path.join(outDir, 'imprimes');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'imprimes.css'), CSS);
  fs.writeFileSync(path.join(dir, 'imprimes.js'), JS);
  fs.writeFileSync(path.join(dir, 'patient.html'), patientForm());

  const condDir = path.join(ROOT, 'protocols', 'conditions');
  const entries = [];
  for (const f of fs.readdirSync(condDir).sort()) {
    if (!f.endsWith('.json') || f.includes('.template.')) continue;
    const p = JSON.parse(fs.readFileSync(path.join(condDir, f), 'utf8'));
    fs.writeFileSync(path.join(dir, `${p.id}.html`), protocolForm(p));
    entries.push({ id: p.id, titre: fr(p.title), cadre: p.framework });
  }

  const groups = {};
  for (const e of entries) (groups[e.cadre] ??= []).push(e);
  const idx = `
<header><h1>Formulaires imprimables</h1>
<p class="sub">Pour les patients moins à l'aise avec les écrans : le patient remplit le formulaire papier,
l'équipe le saisit ensuite au tableau de la pharmacie.</p></header>
<h2>Formulaire patient</h2>
<ul class="idx"><li>📄 <a href="/imprimes/patient">Demande de consultation — gros caractères, à remplir par le patient</a><a class="printlink" href="/imprimes/patient?print">🖨️ imprimer</a></li></ul>
${Object.entries(groups).map(([cadre, list]) => `<h2>Entrevues ${esc(cadre)} (équipe)</h2>
<ul class="idx">${list.map((e) => `<li>📋 <a href="/imprimes/${e.id}">${esc(e.titre)}</a><a class="printlink" href="/imprimes/${e.id}?print">🖨️ imprimer</a></li>`).join('')}</ul>`).join('')}`;
  fs.writeFileSync(path.join(dir, 'index.html'), page('Index des formulaires', idx));
  return entries.length + 2;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const n = buildPrintForms();
  console.log(`build-print-forms: wrote ${n} pages to dist/imprimes/`);
}
