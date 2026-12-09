// Deterministic validator for the Pharmasoins Quebec pharmacy fee-schedule asset.
// Zero external imports so it runs identically in browsers and Node.js.
// Documentation support only: amounts and conditions must be verified by the pharmacist
// against the current RAMQ fee schedule, the LAM/RGAM and the applicable agreement.

export const BILLING_V1_SCHEMA_VERSION = 'pharmasoins-billing-schedule-v1';

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ID_RE = /^[a-z0-9][a-z0-9_-]*$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const HTTPS_URL_RE = /^https:\/\/[^\s]+$/;

const RAMQ_PII_RE = /(?<![\p{L}\p{N}])(?!(?:PMID|ISSN|ISBN)(?![\p{L}\p{N}]))(?:[A-Z]{4}(?:\d{8}|[\s-]\d{4}[\s-]\d{4})|[a-z]{4}\d{8})(?![\p{L}\p{N}])/u;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const PHONE_RE = /\b(?:\+?1[-.\s]?)?(?:\(?\d{3}\)?[-.\s]?)\d{3}[-.\s]\d{4}\b/;

export const BILLING_STATUSES = Object.freeze(['draft-template', 'community-proposed', 'pharmacist-verified']);
export const BILLING_CLAIMABILITY = Object.freeze(['claimable', 'verify-criteria', 'non-claimable']);
export const BILLING_UNITS = Object.freeze([
  'per-act',
  'per-person-per-year',
  'per-12-months',
  'per-6-months',
  'per-month',
  'per-week',
  'per-encounter',
  'at-professional-judgement',
]);
export const BILLING_CATEGORIES = Object.freeze([
  'prolongation',
  'substitution',
  'administration',
  'laboratory-test',
  'common-condition',
  'preventive-prescription',
  'medication-adjustment',
  'chronic-prescription',
  'chronic-management',
  'deprescription',
  'palliative-care',
  'oncology',
  'post-hospitalization',
  'pharmacist-opinion',
  'naloxone-teaching',
  'consultation-request',
  'vaccination',
]);

function isObj(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function validateLocalized(obj, path, errors, maxLen = 600) {
  if (!isObj(obj)) {
    errors.push(`${path}: must be an object with fr/en keys`);
    return;
  }
  for (const lang of ['fr', 'en']) {
    if (typeof obj[lang] !== 'string' || obj[lang].trim().length < 2 || obj[lang].length > maxLen) {
      errors.push(`${path}.${lang}: must be a non-empty string (2..${maxLen} chars)`);
    }
  }
}

function validateLocalizedArray(arr, path, errors, { minItems = 0, maxItems = 30, maxLen = 600 } = {}) {
  if (arr === undefined) return;
  if (!Array.isArray(arr) || arr.length < minItems || arr.length > maxItems) {
    errors.push(`${path}: must be an array of ${minItems}..${maxItems} localized strings`);
    return;
  }
  arr.forEach((item, i) => validateLocalized(item, `${path}[${i}]`, errors, maxLen));
}

function validateStringArray(arr, path, errors, { minItems = 0, maxItems = 30, minLen = 2, maxLen = 120, pattern = null } = {}) {
  if (arr === undefined) return;
  if (!Array.isArray(arr) || arr.length < minItems || arr.length > maxItems) {
    errors.push(`${path}: must be an array of ${minItems}..${maxItems} strings`);
    return;
  }
  arr.forEach((item, idx) => {
    const p = `${path}[${idx}]`;
    if (typeof item !== 'string' || item.trim().length < minLen || item.length > maxLen) {
      errors.push(`${p}: must be a string (${minLen}..${maxLen} chars)`);
    } else if (pattern && !pattern.test(item)) {
      errors.push(`${p}: invalid format`);
    }
  });
}

function scanStringsForPii(value, path, errors) {
  if (typeof value === 'string') {
    if (RAMQ_PII_RE.test(value)) errors.push(`${path}: possible RAMQ identifier pattern detected`);
    if (EMAIL_RE.test(value)) errors.push(`${path}: email address not allowed in billing definitions`);
    if (PHONE_RE.test(value)) errors.push(`${path}: phone number not allowed in billing definitions`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, i) => scanStringsForPii(item, `${path}[${i}]`, errors));
  } else if (isObj(value)) {
    for (const [k, v] of Object.entries(value)) scanStringsForPii(v, `${path}.${k}`, errors);
  }
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

/**
 * Validate the fee-schedule asset against pharmasoins-billing-schedule-v1.
 */
export function validateBillingSchedule(schedule) {
  const errors = [];
  if (!isObj(schedule)) return { ok: false, errors: ['billing schedule must be an object'] };

  if (schedule.schemaVersion !== BILLING_V1_SCHEMA_VERSION) {
    errors.push(`schemaVersion must be ${BILLING_V1_SCHEMA_VERSION}`);
  }
  if (typeof schedule.id !== 'string' || !SLUG_RE.test(schedule.id)) {
    errors.push('id: must be a lowercase kebab-case slug');
  }
  if (schedule.jurisdiction !== 'QC') errors.push('jurisdiction: must be "QC"');
  validateLocalized(schedule.title, 'title', errors, 200);
  validateLocalized(schedule.description, 'description', errors);
  validateLocalized(schedule.disclaimer, 'disclaimer', errors);

  const period = schedule.period;
  if (!isObj(period)) {
    errors.push('period: object required');
  } else {
    if (typeof period.from !== 'string' || !DATE_RE.test(period.from)) errors.push('period.from: must match YYYY-MM-DD');
    if (typeof period.to !== 'string' || !DATE_RE.test(period.to)) errors.push('period.to: must match YYYY-MM-DD');
    if (typeof period.from === 'string' && typeof period.to === 'string' && period.from >= period.to) {
      errors.push('period: from must be before to');
    }
  }

  if (!BILLING_STATUSES.includes(schedule.verificationStatus)) errors.push('verificationStatus: invalid value');

  if (schedule.agreementPeriod !== undefined) {
    const ap = schedule.agreementPeriod;
    if (!isObj(ap) || typeof ap.from !== 'string' || !DATE_RE.test(ap.from) || typeof ap.to !== 'string' || !DATE_RE.test(ap.to)) {
      errors.push('agreementPeriod: must contain valid from/to dates');
    } else if (ap.from >= ap.to) {
      errors.push('agreementPeriod: from must be before to');
    }
  }

  if (schedule.retroactivePayment !== undefined) {
    const rp = schedule.retroactivePayment;
    if (!isObj(rp) || typeof rp.from !== 'string' || !DATE_RE.test(rp.from) || typeof rp.to !== 'string' || !DATE_RE.test(rp.to)) {
      errors.push('retroactivePayment: must contain valid from/to dates');
    } else if (rp.from >= rp.to) {
      errors.push('retroactivePayment: from must be before to');
    }
    if (rp.note !== undefined) validateLocalized(rp.note, 'retroactivePayment.note', errors);
  }

  if (schedule.indexation !== undefined) {
    if (!Array.isArray(schedule.indexation) || schedule.indexation.length === 0) {
      errors.push('indexation: non-empty array required');
    } else {
      schedule.indexation.forEach((row, idx) => {
        const p = `indexation[${idx}]`;
        if (!isObj(row)) {
          errors.push(`${p}: must be an object`);
          return;
        }
        if (typeof row.effectiveDate !== 'string' || !DATE_RE.test(row.effectiveDate)) {
          errors.push(`${p}.effectiveDate: must match YYYY-MM-DD`);
        }
        for (const key of ['pilulierPct', 'clinicalPct', 'otherPct']) {
          const value = row[key];
          if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 20) {
            errors.push(`${p}.${key}: must be a number between 0 and 20`);
          }
        }
      });
    }
  }

  validateLocalizedArray(schedule.indexationExclusions, 'indexationExclusions', errors);

  const prov = schedule.provenance;
  if (!isObj(prov)) {
    errors.push('provenance: object required');
  } else {
    if (prov.curationMode !== 'automatically curated; not human verified' && prov.curationMode !== 'pharmacist-verified') {
      errors.push('provenance.curationMode: invalid value');
    }
    if (typeof prov.cleanRoomBasis !== 'string' || prov.cleanRoomBasis.trim().length < 5 || prov.cleanRoomBasis.length > 800) {
      errors.push('provenance.cleanRoomBasis: must be a 5..800 char string');
    }
    if (!['unverified', 'pharmacist-verified'].includes(prov.humanVerification)) {
      errors.push('provenance.humanVerification: invalid value');
    }
    if (prov.humanVerification === 'unverified' && prov.curationMode !== 'automatically curated; not human verified') {
      errors.push('provenance.curationMode: unverified schedules must use "automatically curated; not human verified"');
    }
    if (prov.reconstructedFromPrimarySources !== true) {
      errors.push('provenance.reconstructedFromPrimarySources: must be true');
    }
    if (typeof prov.lastReviewedAt !== 'string' || !DATE_RE.test(prov.lastReviewedAt)) {
      errors.push('provenance.lastReviewedAt: must match YYYY-MM-DD');
    }
  }

  const citationIds = new Set();
  if (!Array.isArray(schedule.citations) || schedule.citations.length === 0) {
    errors.push('citations: at least one primary HTTPS citation is required');
  } else {
    schedule.citations.forEach((c, idx) => {
      const p = `citations[${idx}]`;
      if (!isObj(c)) {
        errors.push(`${p}: must be an object`);
        return;
      }
      if (typeof c.id !== 'string' || !ID_RE.test(c.id)) {
        errors.push(`${p}.id: valid identifier required`);
      } else if (citationIds.has(c.id)) {
        errors.push(`${p}.id: duplicate citation id "${c.id}"`);
      } else {
        citationIds.add(c.id);
      }
      if (typeof c.authority !== 'string' || c.authority.trim().length < 2 || c.authority.length > 140) {
        errors.push(`${p}.authority: must be a 2..140 char string`);
      }
      if (typeof c.title !== 'string' || c.title.trim().length < 3 || c.title.length > 320) {
        errors.push(`${p}.title: must be a 3..320 char string`);
      }
      if (typeof c.url !== 'string' || !HTTPS_URL_RE.test(c.url)) {
        errors.push(`${p}.url: must be a valid https:// URL`);
      }
      if (typeof c.publishedDate !== 'string' || !DATE_RE.test(c.publishedDate)) {
        errors.push(`${p}.publishedDate: must match YYYY-MM-DD`);
      }
    });
  }

  const instrumentIds = new Set();
  if (!Array.isArray(schedule.legalInstruments) || schedule.legalInstruments.length === 0) {
    errors.push('legalInstruments: non-empty array required');
  } else {
    schedule.legalInstruments.forEach((inst, idx) => {
      const p = `legalInstruments[${idx}]`;
      if (!isObj(inst)) {
        errors.push(`${p}: must be an object`);
        return;
      }
      if (typeof inst.id !== 'string' || !ID_RE.test(inst.id)) errors.push(`${p}.id: valid identifier required`);
      else if (instrumentIds.has(inst.id)) errors.push(`${p}.id: duplicate legal instrument "${inst.id}"`);
      else instrumentIds.add(inst.id);
      validateLocalized(inst.label, `${p}.label`, errors, 200);
      validateLocalized(inst.description, `${p}.description`, errors);
      if (typeof inst.citationRef !== 'string' || !citationIds.has(inst.citationRef)) {
        errors.push(`${p}.citationRef: unknown citation id`);
      }
    });
  }

  if (!Array.isArray(schedule.acts) || schedule.acts.length === 0) {
    errors.push('acts: non-empty array required');
  } else {
    const seen = new Set();
    schedule.acts.forEach((act, idx) => {
      const p = `acts[${idx}]`;
      if (!isObj(act)) {
        errors.push(`${p}: must be an object`);
        return;
      }
      if (typeof act.id !== 'string' || !ID_RE.test(act.id)) {
        errors.push(`${p}.id: valid identifier required`);
      } else if (seen.has(act.id)) {
        errors.push(`${p}.id: duplicate act id "${act.id}"`);
      } else {
        seen.add(act.id);
      }
      if (!BILLING_CATEGORIES.includes(act.category)) errors.push(`${p}.category: invalid value`);
      validateLocalized(act.title, `${p}.title`, errors, 200);
      validateLocalized(act.description, `${p}.description`, errors);
      if (!BILLING_CLAIMABILITY.includes(act.claimability)) errors.push(`${p}.claimability: invalid value`);

      const fee = act.fee;
      if (!isObj(fee)) {
        errors.push(`${p}.fee: object required`);
      } else {
        if (typeof fee.amountCad !== 'number' || !Number.isFinite(fee.amountCad) || fee.amountCad < 0 || fee.amountCad > 1000) {
          errors.push(`${p}.fee.amountCad: must be a number between 0 and 1000`);
        } else if (round2(fee.amountCad) !== fee.amountCad) {
          errors.push(`${p}.fee.amountCad: must have at most 2 decimals`);
        }
        if (!BILLING_UNITS.includes(fee.unit)) errors.push(`${p}.fee.unit: invalid value`);
        if (fee.label !== undefined) validateLocalized(fee.label, `${p}.fee.label`, errors, 200);
        if (fee.amountCad > 0 && act.claimability === 'non-claimable') {
          errors.push(`${p}: a non-claimable act cannot carry a positive fee`);
        }
      }

      const inst = act.legalInstrument;
      if (inst !== 'none' && !instrumentIds.has(inst)) {
        errors.push(`${p}.legalInstrument: unknown legal instrument "${inst}"`);
      }

      if (act.serviceCodes !== undefined) {
        if (!Array.isArray(act.serviceCodes) || act.serviceCodes.length < 1 || act.serviceCodes.length > 5) {
          errors.push(`${p}.serviceCodes: must be an array of 1..5 entries`);
        } else {
          act.serviceCodes.forEach((sc, scIdx) => {
            const sp = `${p}.serviceCodes[${scIdx}]`;
            if (!isObj(sc)) {
              errors.push(`${sp}: must be an object`);
              return;
            }
            if (typeof sc.code !== 'string' || !/^[A-Z0-9]{1,4}$/u.test(sc.code)) {
              errors.push(`${sp}.code: must be 1..4 uppercase alphanumeric characters`);
            }
            validateLocalized(sc.label, `${sp}.label`, errors, 300);
            for (const listKey of ['serviceTypes', 'interventionCodes']) {
              const list = sc[listKey];
              if (list === undefined) continue;
              if (!Array.isArray(list) || list.length > 30) {
                errors.push(`${sp}.${listKey}: must be an array of up to 30 entries`);
                continue;
              }
              const seenCodes = new Set();
              list.forEach((entry, entryIdx) => {
                const ep = `${sp}.${listKey}[${entryIdx}]`;
                if (!isObj(entry)) {
                  errors.push(`${ep}: must be an object`);
                  return;
                }
                if (typeof entry.code !== 'string' || !/^[A-Z0-9]{1,4}$/u.test(entry.code)) {
                  errors.push(`${ep}.code: must be 1..4 uppercase alphanumeric characters`);
                } else if (seenCodes.has(entry.code)) {
                  errors.push(`${ep}.code: duplicate code "${entry.code}"`);
                } else {
                  seenCodes.add(entry.code);
                }
                validateLocalized(entry.label, `${ep}.label`, errors, 300);
              });
            }
          });
        }
      }

      validateLocalizedArray(act.billableWhen, `${p}.billableWhen`, errors);
      validateLocalizedArray(act.notBillableWhen, `${p}.notBillableWhen`, errors);
      validateLocalizedArray(act.limits, `${p}.limits`, errors);
      validateLocalizedArray(act.notes, `${p}.notes`, errors);

      if (!Array.isArray(act.citationRefs) || act.citationRefs.length === 0) {
        errors.push(`${p}.citationRefs: at least one citation required`);
      } else {
        act.citationRefs.forEach((ref, i) => {
          if (typeof ref !== 'string' || !citationIds.has(ref)) {
            errors.push(`${p}.citationRefs[${i}]: unknown citation id`);
          }
        });
      }

      validateStringArray(act.relatedRuleCodes, `${p}.relatedRuleCodes`, errors, {
        minItems: 0,
        maxItems: 12,
        minLen: 4,
        maxLen: 40,
      });
      if (Array.isArray(act.relatedRuleCodes)) {
        act.relatedRuleCodes.forEach((code, i) => {
          if (!/^R[èe]gle\s+\d+[a-z]?$/u.test(code)) errors.push(`${p}.relatedRuleCodes[${i}]: must look like "Règle 30"`);
        });
      }
    });
  }

  const actIds = new Set((schedule.acts ?? []).map((a) => a?.id).filter(Boolean));
  if (schedule.billingItems !== undefined) {
    if (!Array.isArray(schedule.billingItems) || schedule.billingItems.length === 0) {
      errors.push('billingItems: non-empty array required');
    } else {
      const seenPseudo = new Set();
      schedule.billingItems.forEach((item, idx) => {
        const p = `billingItems[${idx}]`;
        if (!isObj(item)) {
          errors.push(`${p}: must be an object`);
          return;
        }
        if (typeof item.pseudoDin !== 'string' || !/^\d{5,10}$/u.test(item.pseudoDin)) {
          errors.push(`${p}.pseudoDin: must be a 5..10 digit string`);
        } else if (seenPseudo.has(item.pseudoDin)) {
          errors.push(`${p}.pseudoDin: duplicate pseudo-DIN "${item.pseudoDin}"`);
        } else {
          seenPseudo.add(item.pseudoDin);
        }
        validateLocalized(item.label, `${p}.label`, errors, 300);
        if (item.rule !== undefined) validateStringArray([item.rule], `${p}.rule`, errors, { minItems: 1, maxItems: 1, minLen: 0, maxLen: 8 });
        if (item.serviceCode !== undefined && (typeof item.serviceCode !== 'string' || !/^[A-Z0-9]{0,4}$/u.test(item.serviceCode))) {
          errors.push(`${p}.serviceCode: must be up to 4 uppercase alphanumeric characters`);
        }
        if (item.serviceType !== undefined && (typeof item.serviceType !== 'string' || !/^[A-Z0-9 ET]{0,10}$/u.test(item.serviceType))) {
          errors.push(`${p}.serviceType: invalid service type`);
        }
        if (typeof item.amountCad !== 'number' || !Number.isFinite(item.amountCad) || item.amountCad < 0 || item.amountCad > 1000) {
          errors.push(`${p}.amountCad: must be a number between 0 and 1000`);
        } else if (round2(item.amountCad) !== item.amountCad) {
          errors.push(`${p}.amountCad: must have at most 2 decimals`);
        }
        if (!['LAM', 'RGAM', 'RAMQ', 'PFSS'].includes(item.coverage)) {
          errors.push(`${p}.coverage: invalid value`);
        }
        if (item.relatedActId !== undefined && !actIds.has(item.relatedActId)) {
          errors.push(`${p}.relatedActId: unknown act id "${item.relatedActId}"`);
        }
      });
    }
  }

  if (schedule.coveragePrograms !== undefined) {
    if (!Array.isArray(schedule.coveragePrograms)) {
      errors.push('coveragePrograms: must be an array');
    } else {
      const seenProgram = new Set();
      schedule.coveragePrograms.forEach((prog, idx) => {
        const p = `coveragePrograms[${idx}]`;
        if (!isObj(prog)) {
          errors.push(`${p}: must be an object`);
          return;
        }
        if (typeof prog.id !== 'string' || !ID_RE.test(prog.id)) {
          errors.push(`${p}.id: valid identifier required`);
        } else if (seenProgram.has(prog.id)) {
          errors.push(`${p}.id: duplicate program id "${prog.id}"`);
        } else {
          seenProgram.add(prog.id);
        }
        validateLocalized(prog.title, `${p}.title`, errors, 200);
        validateLocalized(prog.eligibility, `${p}.eligibility`, errors);
        validateLocalized(prog.covers, `${p}.covers`, errors);
        if (!Array.isArray(prog.citationRefs) || prog.citationRefs.length === 0) {
          errors.push(`${p}.citationRefs: at least one citation required`);
        } else {
          prog.citationRefs.forEach((ref, i) => {
            if (typeof ref !== 'string' || !citationIds.has(ref)) errors.push(`${p}.citationRefs[${i}]: unknown citation id`);
          });
        }
      });
    }
  }

  scanStringsForPii(schedule, 'billingSchedule', errors);
  return { ok: errors.length === 0, errors };
}
export function summarizeBillingSchedule(schedule) {
  const acts = Array.isArray(schedule?.acts) ? schedule.acts : [];
  const byCategory = {};
  const byClaimability = {};
  for (const act of acts) {
    byCategory[act.category] = (byCategory[act.category] ?? 0) + 1;
    byClaimability[act.claimability] = (byClaimability[act.claimability] ?? 0) + 1;
  }
  const amounts = acts.map((a) => (typeof a?.fee?.amountCad === 'number' ? a.fee.amountCad : 0));
  return {
    id: schedule?.id ?? null,
    period: schedule?.period ?? null,
    verificationStatus: schedule?.verificationStatus ?? null,
    totalActs: acts.length,
    totalBillingItems: Array.isArray(schedule?.billingItems) ? schedule.billingItems.length : 0,
    totalCoveragePrograms: Array.isArray(schedule?.coveragePrograms) ? schedule.coveragePrograms.length : 0,
    byCoverage: (schedule?.billingItems ?? []).reduce((acc, item) => {
      acc[item.coverage] = (acc[item.coverage] ?? 0) + 1;
      return acc;
    }, {}),
    byCategory,
    byClaimability,
    minFeeCad: amounts.length ? Math.min(...amounts) : 0,
    maxFeeCad: amounts.length ? Math.max(...amounts) : 0,
    billsBeyondRamq: acts.some((a) => a?.fee?.amountCad > 0 && a.claimability === 'claimable'),
  };
}
