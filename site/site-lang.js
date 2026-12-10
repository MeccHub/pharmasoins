// Shared FR / EN language translator for public PharmD Soins pages (except the 8-language
// patient intake/followup pages). Reads and responds to `window.pharmasoinsSiteLang` from theme.js.
const frTextCache = new WeakMap();
const frAttrCache = new WeakMap();
const frNodesCache = new WeakMap();

export const SITE_PAGE_EN = Object.freeze({
  shared: {
    skip: 'Skip to content',
    brandSub: 'Pharmacy · Quebec',
    navHome: 'Home',
    navPatient: 'Patient',
    navPharmacist: 'Pharmacist',
    navTech: 'Technical tools',
    navDocs: 'Documents',
    navFaq: 'FAQ',
    navDonate: 'Donate',
    footerAbout: 'About',
    footerPrivacy: 'Privacy',
    footerTerms: 'Terms',
    footerGithub: 'GitHub',
    footerDonate: 'Donate',
    a11yTextLarge: 'Increase text size',
    a11yTextNormal: 'Normal text size',
  },
  landing: {
    pageTitle: 'Pharmacy consultation | PharmD Soins',
    kLede: 'Fill in your request before coming to the counter.',
    kEntriesAria: 'Choose',
    kPatientTitle: 'Fill in the form',
    kPatientText: 'On your phone, about 2 minutes. Then show the QR code at the counter.',
    kPaperTitle: 'Paper form',
    kPaperText: 'Print it, or ask for one at the counter.',
    kRequestsTitle: 'My requests',
    kRequestsText: 'Find a request you already filled in.',
    kStaffTitle: 'Pharmacy dashboard',
    kStaffText: 'For staff: incoming requests, records and follow-ups.',
    kUrgent: 'Emergency: 911. Non-urgent health question: Info-Santé 811.',
    pageDescription: 'PharmD Soins is a free, open-source platform built in Quebec by a community pharmacist to simplify pharmacy consultations.',
    homeAria: 'PharmD Soins, home',
    navAria: 'Main navigation',
    heroPill: 'Prepare your visit · No account required',
    heroTitleTop: 'Pharmacy consultation',
    heroTitleAccent: '',
    heroLede: 'Explain your symptoms calmly on your phone before coming to the counter, then show your QR code to the pharmacist — a free, open-source Quebec platform in 8 languages.',
    entrancesAria: 'Choose your workspace',
    patientTag: 'Form',
    patientTitle: 'Patient',
    patientDesc: 'Skip explaining personal symptoms out loud in line. Answer a few simple questions in 2 minutes and get your QR code for the counter.',
    patientCta: 'Prepare my consultation',
    proTag: 'Dashboard',
    proTitle: 'Pharmacist',
    proDesc: 'Receive structured symptoms, allergies, and medication history, document interventions, and plan follow-ups locally on your devices.',
    proCta: 'Open pharmacy space',
    trustAria: 'Platform principles',
    trust1: '100% free',
    trust2: 'In 8 languages',
    trust3: 'Built in Quebec',
    trust4: 'No accounts or cookies',
    howEyebrow: 'In 2 minutes',
    howTitle: 'How PharmD Soins works',
    howLede: 'From your phone to the pharmacy counter in three clear steps.',
    step1Title: 'Prepare your request',
    step1Desc: 'Answer in a few minutes in your own language, without creating an account. Your answers stay on your phone until the counter.',
    step2Title: 'Show your QR code',
    step2Desc: 'An encrypted QR code sends your form to your chosen pharmacy without storing a patient file on our servers.',
    step3Title: 'Your pharmacist gets straight to helping you',
    step3Desc: 'Your pharmacist already has your symptoms, allergies, and medications in view to assess your needs faster and plan follow-ups.',
    pl67Eyebrow: 'Everyday examples',
    pl67Title: 'Why prepare your visit with PharmD Soins?',
    pl67Lede: 'Less waiting and more privacy for patients at the counter, and clear information from minute one for your pharmacist.',
    pl67PatientTitle: 'When to use it as a patient',
    pl67PatientLead: 'Helpful whenever you want to explain your situation calmly before stepping up to the counter:',
    pl67Patient1: 'Common symptoms (sore throat, urinary infection, red eyes, skin rash, or allergies).',
    pl67Patient2: 'Confidential needs like emergency oral contraception, completed calmly in 8 languages.',
    pl67Patient3: 'Travel preparation or opening a new file: your answers stay on your device, with no account needed.',
    pl67PatientLink: 'Explore patient workflow',
    pl67ProTitle: 'What it improves for your pharmacy',
    pl67ProLead: 'Start every call or consultation with the essentials already gathered while keeping full clinical judgment.',
    pl67Pro1: 'Structured requests, team notes, and follow-up callbacks together in your dashboard.',
    pl67Pro2: 'Records and history encrypted locally at the pharmacy, with easy backups and restore.',
    pl67Pro3: 'Verifiable OPQ, INESSS, and RAMQ references for Bill 67 care with zero per-case fees.',
    pl67ProLink: 'Explore pharmacy space',
    aboutEyebrow: 'About',
    aboutTitle: 'Free, open source, and built here',
    aboutLede: 'Modern, transparent tools created in Quebec by a pharmacist so every team keeps full control of its data.',
    pillar1Title: '100% free',
    pillar1Desc: 'No hidden fees or subscriptions for patients or pharmacies.',
    pillar2Title: 'Open source (GNU GPLv3)',
    pillar2Desc: 'Transparent GNU GPLv3 code, auditable and open to the public on GitHub.',
    pillar3Title: 'Built by a community pharmacist',
    pillar3Desc: 'Designed for Quebec community pharmacies and activities governed by Bills 31, 41, and 67.',
    pillar4Title: 'Local-first & automatic backups',
    pillar4Desc: 'No central patient database: your pharmacy stores records locally, encrypted with AES-256-GCM, and backs them up effortlessly.',
    ctaBandTitle: 'Ready to get started?',
    ctaBandDesc: 'Prepare a consultation request in your browser or set up your pharmacy’s local encrypted workspace.',
    ctaBandPatient: 'Patient space',
    ctaBandPro: 'Pharmacy space',
    footerAboutText: 'Free, open-source platform designed in Quebec by a pharmacist.',
    footerColPlatform: 'Platform',
    footerHow: 'How it works',
    footerColInfo: 'Information',
    footerAboutLink: 'About',
    footerColCommunity: 'Community',
    footerContact: 'Contact',
    footerDonateLink: 'Donate',
    footerLegal: 'GNU GPLv3 License · Emergency: 911 · Info-Santé: 811',
  },
  patient: {
    pageTitle: 'Prepare your consultation | PharmD Soins',
    eyebrow: 'Patient',
    title: 'Prepare your consultation.',
    lede: 'On your phone, about 2 minutes. Then show the code at the counter.',
    ctaPrimary: 'Fill out the form',
    ctaRequests: 'My requests',
    safetyLead: 'Emergency: ',
    safetyMid: '. Non-urgent situation: Info-Santé ',
    safetyEnd: ', option 1.',
    step1: 'Fill out the form.',
    step1Desc: 'About 2 minutes, in your language. No account or password.',
    step2: 'Show your barcode at the pharmacy.',
    step2Desc: 'Your answers stay on your phone until the counter.',
    step3: 'Your pharmacist reviews and answers your request.',
    step3Desc: 'Your pharmacist already sees your symptoms, allergies, and medications.',
    examplesHeading: 'When should you use this form?',
    ex1Title: 'Common symptom',
    ex1Desc: 'Sore throat, cough, urinary infection, red eyes, skin, allergy, or pain.',
    ex2Title: 'Private request',
    ex2Desc: 'Emergency contraception or a personal topic to write about calmly.',
    ex3Title: 'Travel health',
    ex3Desc: 'Destination, dates, and vaccines to check before your trip.',
    ex4Title: 'New pharmacy file',
    ex4Desc: 'Transfer your file or summarize your medications and allergies.',
    fine: 'Even if your pharmacy does not use PharmD Soins yet, show your barcode: they can read your request on site or open their free workspace.',
  },
  professionnel: {
    kProLede: 'Receive patient requests, document and plan follow-ups.',
    kProOpen: 'Open the pharmacy folder',
    kProRemote: 'Remote access',
    kProF1t: 'Data', kProF1d: 'Records stay encrypted in the pharmacy shared folder. Nothing is kept on our servers.',
    kProF2t: 'Requests', kProF2d: 'Patients fill in the form online (8 languages) or on paper. Scan the QR code or enter the sheet in the dashboard.',
    kProF3t: 'Records', kProF3d: 'S/O/A/P notes, follow-ups, reminders and vaccination in one place.',
    kProF4t: 'Billing', kProF4d: 'No amount is calculated and nothing is sent to RAMQ. The pharmacist decides and bills.',
    kProF5t: 'Paper forms', kProF5d: 'Patient form and per-protocol interview sheets',
    accessNote: 'Chrome, Edge or Brave. No account required.',
    pageTitle: 'Pharmacy space | PharmD Soins',
    eyebrow: 'Pharmacist',
    title: 'Pharmacy space',
    lede: 'Receive patient requests, document and plan follow-ups.',
    openWorkspace: 'Open my pharmacy folder',
    remoteSignIn: 'Remote sign-in',
    signIn: 'Unlock workspace',
    register: 'Create a pharmacy workspace',
    teamSpace: 'Team space',
    step1Title: 'Start in 10 seconds',
    step1Desc: 'Create a folder on your pharmacy server with no web sign-up and no software to install.',
    step2Title: 'Receive requests in your dashboard',
    step2Desc: 'Patients fill in their symptoms and allergies in their language (8 languages). Scan their QR code: everything appears already structured in French.',
    step3Title: 'Document and schedule follow-ups with ease',
    step3Prefix: 'S/O/A/P clinical notes, reminders, and vaccination in one place — your records stay with you (',
    step3LinkLabel: 'privacy',
    step3Suffix: ').',
    ramqNote: 'The pharmacist separately records clinical judgment, authorized activities to verify, coverage criteria, and administrative follow-up. PharmD Soins calculates no fees and transmits no claims to the Régie de l’assurance maladie du Québec (RAMQ).',
    previewHeading: 'Inside the pharmacy dashboard',
    previewLede: 'Click a screen to enlarge it to full size.',
    zoomLabel: 'Enlarge ⤢',
    lightboxClose: 'Close ×',
    lightboxPrev: '← Previous',
    lightboxNext: 'Next →',
    shot1Alt: 'Active consultation queue sorted by urgency inside the pharmacy dashboard',
    shot1Lead: 'Active queue & triage',
    shot1Rest: ' — See incoming requests, prioritize urgent cases, and filter by status or appointment.',
    shot2Alt: 'Structured patient dossier with targeted answers and six-step progress rail',
    shot2Lead: 'Six-step clinical dossier',
    shot2Rest: ' — Review structured patient answers and track case progress from intake to closure.',
    shot3Alt: 'Vaccination clinic panel with schedule, recorded lots, and daily appointments',
    shot3Lead: 'Vaccination & group tracking',
    shot3Rest: ' — Manage daily appointments, vaccine lots, and pre-immunization screening at a glance.',
    benefitsHeading: 'Why use PharmD Soins in your pharmacy?',
    b1Title: 'Everything is ready before you talk to the patient',
    b1Desc: 'Symptoms, onset, allergies, and history are already collected and translated into French before you step in.',
    b2Title: 'Simple teamwork between technicians and pharmacists',
    b2Desc: 'The technician prepares the file at the counter; the pharmacist assesses, decides, and writes the note in the same shared dashboard.',
    b3Title: 'Your records stay on your pharmacy server',
    b3Desc: 'Consultations, follow-ups, and vaccination stay in your local folder with automatic backups and easy restore.',
    b4Title: 'Free, no account, nothing to install',
    b4Desc: 'No subscription, no tracking cookies, and nothing to install: simply open the shared folder from your workstations.',
    commEyebrow: 'Open project · Co-designed with pharmacists',
    commHeading: 'Share your feedback or contribute directly on GitHub',
    commLede: 'PharmD Soins is built with and for community pharmacy teams. Any pharmacist or pharmacy staff member is welcome to share feedback, suggest clinical or UI/UX improvements, or even submit changes directly on the PharmD Soins GitHub repository.',
    comm1Title: 'Share field feedback',
    comm1Desc: 'Flag any counter friction, wording to clarify, or workflow to streamline for your team.',
    comm2Title: 'Suggest improvements',
    comm2Desc: 'Propose new clinical note templates, targeted questions, follow-up tools, or Quebec references.',
    comm3Title: 'Submit changes on GitHub',
    comm3Desc: 'Browse the public source code, open an issue, or submit a pull request directly.',
    commGithubLabel: 'View project on GitHub',
    commIssuesBtn: 'Suggest an improvement →',
    commEmailPrefix: 'Prefer email? Reach us at',
    commEmailSuffix: '(no patient data).',
    ctaTitle: 'Ready to start in 10 seconds?',
    ctaDesc: 'No web account or mandatory password — simply choose your pharmacy’s folder.',
    proTrustTitle: 'Why create your pharmacy space?',
    proTrust1Title: 'Records stored in the pharmacy shared folder',
    proTrust1Desc: ' — consultations and follow-ups stay on your workstations, with no patient data on PharmD Soins.ca.',
    proTrust2Title: 'Ready in 10 seconds',
    proTrust2Desc: ' — no web sign-up or mandatory password: simply choose your pharmacy shared folder.',
    proTrust3Title: '100% free and open source',
    proTrust3Desc: ' — no credit card, no subscription, GNU GPLv3 license.',
  },
  agent: {
    pageTitle: 'Reference access for AI tools | PharmD Soins',
    eyebrow: 'Technical tools',
    title: 'Reference access for AI tools',
    lede: 'Tools can consult Quebec pharmacy references for free. The owner provides access privately. Zero patient data.',
    techHeading: 'For technical teams',
    copyBtn: 'Copy prompt',
    instructionsLink: 'Instructions for your agent',
    promptSummary: 'Read connection instructions',
    aiEyebrow: 'Pharmacy space',
    aiTitle: 'Pharmacy workspace AI compatibility (zero identifying data)',
  },
  connexion: {
    pageTitle: 'Sign in — PharmD Soins',
    eyebrow: 'Professional space',
    title: 'Pharmacy sign-in',
    remoteTitle: 'Remote access — Pharmacy',
    pending: 'A consultation request is waiting for you. It will be ready to add to your pharmacy once signed in.',
    closed: 'Online pharmacy sign-in is not open yet.',
    phoneLabel: 'Phone number or email',
    remoteEmailLabel: 'Remote access email',
    passwordLabel: 'Password',
    submit: 'Sign in',
    register: 'Register my pharmacy',
    forgot: 'Forgot password?',
    resetTableauLink: 'Open dashboard (PS-… recovery key)',
    resetCancel: 'Back to sign in',
  },
  inscription: {
    pageTitle: 'Register my pharmacy — PharmD Soins',
    eyebrow: 'Professional space',
    title: 'Register my pharmacy',
    pending: 'A consultation request is waiting for you. It will be ready to add to your pharmacy once verification completes.',
    closed: 'Online pharmacy registration is not open yet.',
  },
  tableau: {
    pageTitle: 'Pharmacy dashboard — PharmD Soins',
    title: 'Pharmacy dashboard',
    closed: 'Sign in to access the dashboard.',
    signIn: 'Sign in',
    tabs: {
      schedule: 'Schedule',
      cases: 'Consultations',
      claim: 'Add a consultation request',
      history: 'History',
      settings: 'Settings',
    },
    signOut: 'Sign out',
    scheduleEyebrow: 'Appointments · Consultations',
    scheduleTitle: 'Schedule',
    claimHeading: 'Add a consultation request',
    qrPrintOpen: 'QR code / Send link',
    assistedOpen: 'Assisted mode',
    today: 'Today',
    searchLabel: 'Search',
    allDatesLabel: 'All dates',
    statusLabel: 'Status',
  },
  conditions: {
    pageTitle: 'Pharmacy participation terms — PharmD Soins',
    navRegister: 'Register a pharmacy',
    navConsult: 'Request a consultation',
    title: 'Pharmacy participation terms',
  },
  faq: {
    pageTitle: 'Frequently asked questions (FAQ) | PharmD Soins',
    pageDescription: 'Frequently asked questions about PharmD Soins: encrypted patient QR requests, shared local pharmacy folder, automatic backups, Law 67, Law 25, and privacy.',
    navAria: 'FAQ categories',
    eyebrow: 'Help and compliance',
    title: 'Frequently asked questions',
    lede: 'Common questions from patients and pharmacies.',
    chipGeneral: 'General',
    chipPatients: 'Patients',
    chipPharmacies: 'Pharmacists & teams',
    chipVaccination: 'Vaccination & follow-ups',
    chipPrivacy: 'Privacy & cookies',
    hGeneral: 'General',
    q1: 'What is PharmD Soins?',
    a1: 'PharmD Soins is a free, open-source platform built for community pharmacies in Quebec. It helps patients prepare structured consultation requests before coming to the counter, and gives pharmacy teams a local encrypted dashboard with no desktop installer required.',
    q2: 'Does PharmD Soins replace my pharmacist’s assessment or medical care?',
    a2: 'No. The form organises your answers. The pharmacist assesses, decides and bills.',
    q3: 'Which languages are supported?',
    a3: 'The patient form is available in 8 languages and reaches the pharmacy in French. The rest of the site is in French and English.',
    q4: 'What should I do in a medical emergency?',
    a4: 'Call 911 or go to the emergency room. For a non-urgent question: Info-Santé 811.',
    hPatients: 'Patients',
    q5: 'How do I prepare or show my request with PharmD Soins?',
    a5: 'Fill in the form on your phone, then show the QR code at the counter. With the pharmacy’s QR code, the request is sent to it directly. You can also use the paper form.',
    q6: 'My pharmacy does not use PharmD Soins yet — can I still show them my QR code?',
    a6: 'Yes. Even if your pharmacy does not yet have a PharmD Soins workspace, they can read your request right on screen by entering your 12-character access code, or create their shared local encrypted folder for free in a few minutes to track follow-ups.',
    q7: 'Do I need to create an account or remember a password?',
    a7: 'No. No account, no password.',
    q8: 'Where are my answers and drafts stored?',
    a8: 'On your device only, for up to 7 days. A request sent to a pharmacy is encrypted, held at most 24 h in transit, then erased once received.',
    hPharmacies: 'Pharmacists and pharmacy teams',
    q9: 'How can my pharmacy activate its dashboard and receive requests?',
    a9: 'Open the Pharmacy space and choose the pharmacy’s shared folder. Then print the QR code for patients.',
    q10: 'Do we need to install special software on Windows workstations at the pharmacy?',
    a10: 'No. Chrome, Edge or Brave is enough.',
    q11: 'How are Law 67 and OPQ, INESSS, and RAMQ sources handled?',
    a11: 'The sheet separates clinical judgement, authorised activity, coverage and billing. Excerpts are guides, not validation. Nothing is sent to RAMQ.',
    q12: 'Can I edit my pharmacy’s contact details and opening hours?',
    a12: 'Yes, in Settings.',
    q12b: 'How do I easily back up and restore our pharmacy’s history?',
    a12b: 'Settings → Folder and backups: automatic backup to a folder of your choice, or a .psbackup.enc file to download. Restore also works on a new computer.',
    hVaccination: 'Vaccination and clinical follow-ups',
    q13: 'How is vaccination organized in the pharmacy dashboard?',
    a13: 'In its own dashboard tab.',
    q14: 'Do displayed coverage criteria guarantee reimbursement?',
    a14: 'No. Coverage depends on the pharmacist’s assessment and on RAMQ or the insurer.',
    hPrivacy: 'Privacy, security, and cookies',
    q15: 'How is my information protected under Quebec’s Law 25?',
    a15: 'Records stay encrypted at the pharmacy, under its own keys. No central patient database. Requests in transit are end-to-end encrypted and erased once received. Details: Documents page.',
    btnPrivacyPolicy: 'Read the privacy policy',
    q16: 'Do you use tracking or advertising cookies?',
    a16: 'No. Only your language, theme and draft are kept on your device.',
    btnCookieDetails: 'View details in the privacy policy',
    q17: 'How can I contact the PharmD Soins team?',
    a17Prefix: 'For questions about the platform, privacy protection, or partnering with your pharmacy, write to',
    ctaTitle: 'Ready to use PharmD Soins?',
    ctaBody: 'Prepare a patient request or set up your pharmacy’s shared local folder in minutes.',
    ctaPatient: 'Patient space',
    ctaPharmacy: 'Pharmacy space',
  },
});

function setText(el, enText, lang) {
  if (!el || enText === undefined) return;
  if (!frTextCache.has(el)) frTextCache.set(el, el.textContent);
  el.textContent = lang === 'en' ? enText : frTextCache.get(el);
}

function setAttr(el, attr, enVal, lang) {
  if (!el || enVal === undefined) return;
  let map = frAttrCache.get(el);
  if (!map) {
    map = {};
    frAttrCache.set(el, map);
  }
  if (!Object.hasOwn(map, attr)) map[attr] = el.getAttribute(attr);
  const target = lang === 'en' ? enVal : map[attr];
  if (target !== null && target !== undefined) el.setAttribute(attr, target);
}

function setRichNodes(el, buildEnNodes, lang) {
  if (!el || typeof buildEnNodes !== 'function') return;
  if (!frNodesCache.has(el)) {
    frNodesCache.set(el, Array.from(el.childNodes, (n) => n.cloneNode(true)));
  }
  const nodes = lang === 'en'
    ? buildEnNodes()
    : frNodesCache.get(el).map((n) => n.cloneNode(true));
  el.replaceChildren(...nodes);
}

function makeLink(href, label) {
  const a = document.createElement('a');
  a.href = href;
  a.textContent = label;
  return a;
}

function makeStrongLead(strongText, restText) {
  const strong = document.createElement('strong');
  strong.textContent = strongText;
  return [strong, document.createTextNode(restText)];
}

function setDocTitle(enTitle, lang) {
  if (!enTitle) return;
  if (!frTextCache.has(document)) frTextCache.set(document, document.title);
  document.title = lang === 'en' ? enTitle : frTextCache.get(document);
}

function applySharedChrome(lang) {
  const s = SITE_PAGE_EN.shared;
  setText(document.querySelector('a.skip'), s.skip, lang);
  setText(document.querySelector('.mark small, .brand small'), s.brandSub, lang);
  for (const [sel, val] of [
    ['header nav a[href="/"]', s.navHome],
    ['header nav a[href="/patient.html"]', s.navPatient],
    ['header nav a[href="/professionnel.html"]', s.navPharmacist],
    ['header nav a[href="/documents.html"]', s.navDocs],
    ['header nav a[href="/faq.html"]', s.navFaq],
    ['header nav a[href="/don.html"]', s.navDonate],
    ['header nav a[href="/inscription"]', SITE_PAGE_EN.connexion.register],
    ['header nav a[href="/connexion"]', SITE_PAGE_EN.professionnel.signIn],
    ['footer a[href="/"]', s.navHome],
    ['footer a[href="/#a-propos"]', s.footerAbout],
    ['footer a[href="/documents.html"]', s.navDocs],
    ['footer a[href="/faq.html"]', s.navFaq],
    ['footer a[href="/documents.html#confidentialite"]', s.footerPrivacy],
    ['footer a[href="#confidentialite"]', s.footerPrivacy],
    ['footer a[href="/conditions.html"]', s.footerTerms],
    ['footer a[href^="https://github.com/pharmasoins/"]', s.footerGithub],
    ['footer a[href^="/don"]', s.footerDonate],
  ]) {
    for (const el of document.querySelectorAll(sel)) setText(el, val, lang);
  }
  const a11yToggle = document.getElementById('a11y-text-toggle');
  if (a11yToggle) {
    setAttr(a11yToggle, 'data-label-large', s.a11yTextLarge, lang);
    setAttr(a11yToggle, 'data-label-normal', s.a11yTextNormal, lang);
  }
}

function applyLanding(lang) {
  const c = SITE_PAGE_EN.landing;
  setDocTitle(c.pageTitle, lang);
  setAttr(document.querySelector('meta[name="description"]'), 'content', c.pageDescription, lang);
  setAttr(document.querySelector('header.bar nav'), 'aria-label', c.navAria, lang);

  const titleEl = document.getElementById('title');
  if (titleEl) {
    if (!frTextCache.has(titleEl)) frTextCache.set(titleEl, titleEl.firstChild?.textContent || '');
    if (titleEl.firstChild && titleEl.firstChild.nodeType === 3) {
      titleEl.firstChild.textContent = lang === 'en' ? c.heroTitleTop : frTextCache.get(titleEl);
    }
    const accent = titleEl.querySelector('span');
    if (accent) setText(accent, c.heroTitleAccent, lang);
  }

  for (const node of document.querySelectorAll('[data-i18n]')) {
    const key = node.dataset.i18n;
    const val = Object.hasOwn(c, key) ? c[key] : (Object.hasOwn(SITE_PAGE_EN.shared, key) ? SITE_PAGE_EN.shared[key] : undefined);
    if (val !== undefined) setText(node, val, lang);
  }
  for (const node of document.querySelectorAll('[data-i18n-aria-label]')) {
    const key = node.dataset.i18nAriaLabel;
    if (Object.hasOwn(c, key)) setAttr(node, 'aria-label', c[key], lang);
  }

  setText(document.querySelector('#patient strong'), c.patientTitle, lang);
  setText(document.querySelector('#professionnel strong'), c.proTitle, lang);
  setText(document.querySelector('.footer-about p'), c.footerAboutText, lang);
  setText(document.getElementById('footer-donate-link'), c.footerDonateLink, lang);
  setAttr(document.getElementById('footer-donate-link'), 'href', '/don?lang=en', lang);
}

function applyPatientPage(lang) {
  const c = SITE_PAGE_EN.patient;
  setDocTitle(c.pageTitle, lang);
  setText(document.querySelector('.home-intro .eyebrow'), c.eyebrow, lang);
  setText(document.getElementById('title'), c.title, lang);
  setText(document.querySelector('.home-lede'), c.lede, lang);
  const formCta = document.querySelector('.cta-row a.button');
  setText(formCta, c.ctaPrimary, lang);
  setAttr(formCta, 'href', '/formulaire?lang=en', lang);
  const reqLink = document.querySelector('.cta-row a.text-link');
  setText(reqLink, c.ctaRequests, lang);
  setAttr(reqLink, 'href', '/demandes?lang=en', lang);
  setRichNodes(document.querySelector('.safety'), () => [
    document.createTextNode(c.safetyLead),
    makeLink('tel:911', '911'),
    document.createTextNode(c.safetyMid),
    makeLink('tel:811', '811'),
    document.createTextNode(c.safetyEnd),
  ], lang);
  const stepTitles = document.querySelectorAll('.flow-steps .flow-step h2');
  [c.step1, c.step2, c.step3].forEach((txt, i) => setText(stepTitles[i], txt, lang));
  const stepDescs = document.querySelectorAll('.flow-steps .flow-step .flow-step-desc');
  [c.step1Desc, c.step2Desc, c.step3Desc].forEach((txt, i) => setText(stepDescs[i], txt, lang));
  setText(document.getElementById('patient-examples-title'), c.examplesHeading, lang);
  const exampleCards = document.querySelectorAll('#exemples-patient .patient-example-card');
  const exampleData = [
    [c.ex1Title, c.ex1Desc],
    [c.ex2Title, c.ex2Desc],
    [c.ex3Title, c.ex3Desc],
    [c.ex4Title, c.ex4Desc],
  ];
  exampleData.forEach(([title, desc], i) => {
    if (!exampleCards[i]) return;
    setText(exampleCards[i].querySelector('strong'), title, lang);
    setText(exampleCards[i].querySelector('span'), desc, lang);
  });
  setText(document.querySelector('.page-body .fine'), c.fine, lang);
}

function applyProfessionnelPage(lang) {
  const c = SITE_PAGE_EN.professionnel;
  for (const node of document.querySelectorAll('[data-i18n]')) {
    const key = node.dataset.i18n;
    const val = Object.hasOwn(c, key) ? c[key] : SITE_PAGE_EN.shared[key];
    if (val !== undefined) setText(node, val, lang);
  }
  setDocTitle(c.pageTitle, lang);
  setText(document.querySelector('.home-intro .eyebrow'), c.eyebrow, lang);
  setText(document.getElementById('title'), c.title, lang);
  setText(document.querySelector('.home-lede'), c.lede, lang);
  setText(document.getElementById('open-workspace-link'), c.openWorkspace, lang);
  setText(document.getElementById('pro-cta-open-link'), c.openWorkspace, lang);
  setText(document.getElementById('pro-remote-signin-link'), c.remoteSignIn, lang);
  setText(document.getElementById('pro-cta-remote-link'), c.remoteSignIn, lang);
  setText(document.getElementById('pharmacy-access-summary'), c.accessNote, lang);
  const cards = document.querySelectorAll('#espace .flow-step');
  if (cards[0]) {
    setText(cards[0].querySelector('h2'), c.step1Title, lang);
    setText(cards[0].querySelector('p'), c.step1Desc, lang);
  }
  if (cards[1]) {
    setText(cards[1].querySelector('h2'), c.step2Title, lang);
    setText(cards[1].querySelector('p'), c.step2Desc, lang);
  }
  if (cards[2]) {
    setText(cards[2].querySelector('h2'), c.step3Title, lang);
    setRichNodes(cards[2].querySelector('p'), () => [
      document.createTextNode(c.step3Prefix),
      makeLink('/documents.html#confidentialite', c.step3LinkLabel),
      document.createTextNode(c.step3Suffix),
    ], lang);
  }
  setText(document.getElementById('espace-ramq-note'), c.ramqNote, lang);
  setText(document.getElementById('apercu-heading'), c.previewHeading, lang);
  setText(document.querySelector('#apercu-tableau .pro-section-lede'), c.previewLede, lang);
  for (const zoom of document.querySelectorAll('#apercu-tableau .pro-shot-zoom')) {
    setText(zoom, c.zoomLabel, lang);
  }
  setText(document.getElementById('pro-lightbox-close'), c.lightboxClose, lang);
  setText(document.getElementById('pro-lightbox-prev'), c.lightboxPrev, lang);
  setText(document.getElementById('pro-lightbox-next'), c.lightboxNext, lang);
  const shots = document.querySelectorAll('#apercu-tableau .pro-shot');
  const shotData = [
    [c.shot1Alt, c.shot1Lead, c.shot1Rest],
    [c.shot2Alt, c.shot2Lead, c.shot2Rest],
    [c.shot3Alt, c.shot3Lead, c.shot3Rest],
  ];
  shotData.forEach(([alt, lead, rest], i) => {
    const card = shots[i];
    if (!card) return;
    const img = card.querySelector('img');
    if (img) {
      if (!img.dataset.frAlt) img.dataset.frAlt = img.getAttribute('alt') || '';
      img.setAttribute('alt', lang === 'en' ? alt : img.dataset.frAlt);
    }
    setRichNodes(card.querySelector('figcaption'), () => makeStrongLead(lead, rest), lang);
  });
  setText(document.getElementById('avantages-heading'), c.benefitsHeading, lang);
  const benefitCards = document.querySelectorAll('#avantages-pharmacie .pro-benefit-card');
  const benefitData = [
    [c.b1Title, c.b1Desc],
    [c.b2Title, c.b2Desc],
    [c.b3Title, c.b3Desc],
    [c.b4Title, c.b4Desc],
  ];
  benefitData.forEach(([title, desc], i) => {
    if (!benefitCards[i]) return;
    setText(benefitCards[i].querySelector('h3'), title, lang);
    setText(benefitCards[i].querySelector('p'), desc, lang);
  });
  setText(document.getElementById('communaute-eyebrow'), c.commEyebrow, lang);
  setText(document.getElementById('communaute-heading'), c.commHeading, lang);
  setText(document.getElementById('communaute-lede'), c.commLede, lang);
  setText(document.getElementById('comm-1-h'), c.comm1Title, lang);
  setText(document.getElementById('comm-1-p'), c.comm1Desc, lang);
  setText(document.getElementById('comm-2-h'), c.comm2Title, lang);
  setText(document.getElementById('comm-2-p'), c.comm2Desc, lang);
  setText(document.getElementById('comm-3-h'), c.comm3Title, lang);
  setText(document.getElementById('comm-3-p'), c.comm3Desc, lang);
  setText(document.getElementById('communaute-github-label'), c.commGithubLabel, lang);
  setText(document.getElementById('communaute-issues-btn'), c.commIssuesBtn, lang);
  setText(document.getElementById('communaute-email-prefix'), c.commEmailPrefix, lang);
  setText(document.getElementById('communaute-email-suffix'), c.commEmailSuffix, lang);
  setText(document.getElementById('pro-cta-heading'), c.ctaTitle, lang);
  setText(document.querySelector('.pro-cta-band p'), c.ctaDesc, lang);
  setText(document.getElementById('pro-trust-title'), c.proTrustTitle, lang);
  const proTrustItems = document.querySelectorAll('#pro-trust-banner li');
  const proTrustData = [
    [c.proTrust1Title, c.proTrust1Desc],
    [c.proTrust2Title, c.proTrust2Desc],
    [c.proTrust3Title, c.proTrust3Desc],
  ];
  proTrustData.forEach(([title, desc], i) => {
    if (!proTrustItems[i]) return;
    setRichNodes(proTrustItems[i], () => makeStrongLead(title, desc), lang);
  });
}

function applyAgentPage(lang) {
  const c = SITE_PAGE_EN.agent;
  setDocTitle(c.pageTitle, lang);
  setText(document.querySelector('.home-intro .eyebrow'), c.eyebrow, lang);
  setText(document.getElementById('title'), c.title, lang);
  setText(document.querySelector('.home-lede'), c.lede, lang);
  setText(document.getElementById('equipes-techniques'), c.techHeading, lang);
  setText(document.getElementById('copy'), c.copyBtn, lang);
  setText(document.querySelector('.agent-actions a[href="/llms.txt"]'), c.instructionsLink, lang);
  setText(document.getElementById('prompt-label'), c.promptSummary, lang);
  setText(document.querySelector('#ia-pharmacie .eyebrow'), c.aiEyebrow, lang);
  setText(document.getElementById('ia-pharmacie-title'), c.aiTitle, lang);
}

function applyConnexionPage(lang) {
  const c = SITE_PAGE_EN.connexion;
  const isRemote = document.body?.dataset?.remoteAuth === '1';
  setDocTitle(c.pageTitle, lang);
  setText(document.querySelector('main .eyebrow'), c.eyebrow, lang);
  setText(document.getElementById('title'), isRemote ? c.remoteTitle : c.title, lang);
  setText(document.getElementById('connexion-pending'), c.pending, lang);
  setText(document.getElementById('connexion-closed'), c.closed, lang);
  setText(document.querySelector('label[for="login-phone"]'), isRemote ? c.remoteEmailLabel : c.phoneLabel, lang);
  setText(document.querySelector('label[for="login-password"]'), c.passwordLabel, lang);
  setText(document.getElementById('login-submit'), c.submit, lang);
  setText(document.querySelector('#connexion-form .actions a[href^="/inscription"]'), c.register, lang);
  setText(document.getElementById('forgot-password-toggle'), c.forgot, lang);
  setText(document.getElementById('reset-vault-tableau-link'), c.resetTableauLink, lang);
  setText(document.getElementById('reset-request-cancel'), c.resetCancel, lang);
}

function applyInscriptionPage(lang) {
  const c = SITE_PAGE_EN.inscription;
  setDocTitle(c.pageTitle, lang);
  setText(document.querySelector('main .eyebrow'), c.eyebrow, lang);
  setText(document.getElementById('register-title'), c.title, lang);
  setText(document.getElementById('register-pending'), c.pending, lang);
  setText(document.getElementById('register-closed'), c.closed, lang);
}

function applyTableauPage(lang) {
  const c = SITE_PAGE_EN.tableau;
  setDocTitle(c.pageTitle, lang);
  setText(document.querySelector('main h1'), c.title, lang);
  setText(document.getElementById('closed'), c.closed, lang);
  setText(document.querySelector('#signin-link a'), c.signIn, lang);
  for (const btn of document.querySelectorAll('.view-tabs .tab')) {
    const key = btn.dataset.panel;
    if (!key || !c.tabs[key]) continue;
    const badge = btn.querySelector('.tab-badge');
    if (badge) {
      const firstText = [...btn.childNodes].find((n) => n.nodeType === 3);
      if (firstText) {
        if (!frTextCache.has(btn)) frTextCache.set(btn, firstText.nodeValue.trim());
        firstText.nodeValue = `${lang === 'en' ? c.tabs[key] : frTextCache.get(btn)} `;
      }
    } else {
      setText(btn, c.tabs[key], lang);
    }
  }
  setText(document.getElementById('signout'), c.signOut, lang);
  setText(document.querySelector('#schedule-panel .eyebrow'), c.scheduleEyebrow, lang);
  setText(document.getElementById('schedule-title'), c.scheduleTitle, lang);
  setText(document.getElementById('claim-heading'), c.claimHeading, lang);
  setText(document.getElementById('qr-print-open'), c.qrPrintOpen, lang);
  setText(document.getElementById('assisted-open'), c.assistedOpen, lang);
  setText(document.getElementById('date-today'), c.today, lang);
  setText(document.querySelector('label[for="queue-search"]'), c.searchLabel, lang);
  setText(document.querySelector('label[for="filter-status"]'), c.statusLabel, lang);
}

function applyConditionsPage(lang) {
  const c = SITE_PAGE_EN.conditions;
  setDocTitle(c.pageTitle, lang);
  setText(document.querySelector('header nav a[href="/inscription"]'), c.navRegister, lang);
  const consultLink = document.querySelector('header nav a[href^="/formulaire"]');
  setText(consultLink, c.navConsult, lang);
  setAttr(consultLink, 'href', '/formulaire?lang=en', lang);
  setText(document.getElementById('terms-title'), c.title, lang);
}

function applyFaqPage(lang) {
  const c = SITE_PAGE_EN.faq;
  setDocTitle(c.pageTitle, lang);
  setAttr(document.querySelector('meta[name="description"]'), 'content', c.pageDescription, lang);
  setAttr(document.querySelector('[data-faq-nav]'), 'aria-label', c.navAria, lang);
  for (const node of document.querySelectorAll('[data-faq]')) {
    const key = node.dataset.faq;
    if (key && Object.hasOwn(c, key)) setText(node, c[key], lang);
  }
}

export function applySitePageLanguage(lang) {
  if (typeof document === 'undefined') return;
  const active = lang === 'en' ? 'en' : 'fr';
  applySharedChrome(active);
  if (document.body?.classList.contains('landing-page')) {
    applyLanding(active);
  } else if (document.body?.classList.contains('faq-page')) {
    applyFaqPage(active);
  } else if (document.body?.classList.contains('patient-page')) {
    applyPatientPage(active);
  } else if ((document.getElementById('open-workspace-link') || document.getElementById('register-link')) && (document.getElementById('apercu-tableau') || document.getElementById('espace'))) {
    applyProfessionnelPage(active);
  } else if (document.getElementById('equipes-techniques') && document.getElementById('ia-pharmacie')) {
    applyAgentPage(active);
  } else if (document.getElementById('connexion-form')) {
    applyConnexionPage(active);
  } else if (document.getElementById('register-form')) {
    applyInscriptionPage(active);
  } else if (document.body?.classList.contains('consultation-dashboard')) {
    applyTableauPage(active);
  } else if (document.getElementById('terms-title')) {
    applyConditionsPage(active);
  }
}

if (typeof document !== 'undefined') {
  const initSiteLang = () => {
    const initial = window.pharmasoinsSiteLang?.get?.() || 'fr';
    if (initial === 'en') applySitePageLanguage('en');
  };
  window.addEventListener('pharmasoins:langchange', (event) => {
    applySitePageLanguage(event?.detail?.lang === 'en' ? 'en' : 'fr');
  });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initSiteLang);
  else initSiteLang();
}
