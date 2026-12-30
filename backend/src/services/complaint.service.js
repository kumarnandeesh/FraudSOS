import crypto from 'node:crypto';
import { Complaint } from '../models/Complaint.js';
import { User } from '../models/User.js';
import { redactSensitiveText } from '../utils/redact.js';

/**
 * Only the 10 essential complaint fields are collected, edited, and included in the PDF.
 */
export const ALLOWLISTED_FIELDS = Object.freeze([
  'victimName',
  'contactPhone',
  'bankName',
  'paymentMethod',
  'transactionId',
  'utrNumber',
  'amountMinor',
  'currency',
  'incidentDateTime',
  'fraudType',
  'incidentDescription',
  'victimLocation',
]);

const FIELD_PATH_MAP = Object.freeze({
  victimName: ['victimDetails', 'name'],
  contactPhone: ['victimDetails', 'contactPhone'],
  victimLocation: ['victimDetails', 'state'],
  fraudType: ['category'],
  incidentDescription: ['incidentDescription'],
  incidentDateTime: ['transaction', 'transactionDateTime'],
  amountMinor: ['transaction', 'amountPaise'],
  currency: ['transaction', 'currency'],
  paymentMethod: ['transaction', 'paymentMethod'],
  bankName: ['transaction', 'bankName'],
  transactionId: ['transaction', 'transactionId'],
  utrNumber: ['transaction', 'utrNumber'],
});

const FIELD_TO_MISSING_KEY = Object.freeze({
  victimName: 'victimDetails.name',
  contactPhone: 'victimDetails.contactPhone',
  bankName: 'transaction.bankName',
  paymentMethod: 'transaction.paymentMethod',
  transactionId: 'transaction.reference',
  utrNumber: 'transaction.reference',
  amountMinor: 'transaction.amountPaise',
  incidentDateTime: 'transaction.transactionDateTime',
  fraudType: 'category',
  incidentDescription: 'incidentDescription',
  victimLocation: 'victimDetails.state',
});

const FINALIZED_STATUSES = new Set(['CONFIRMED', 'PDF_READY']);

// Only allow marking fields as "unknown" when the user explicitly signals unavailability
const EXPLICIT_UNKNOWN_RE =
  /\b(unknown|unknow|don'?t\s+know|do\s+not\s+know|not\s+sure|unsure|forgot|forgotten|don'?t\s+remember|do\s+not\s+remember|can'?t\s+remember|cannot\s+remember|don'?t\s+have|do\s+not\s+have|no\s+idea|unavailable|not\s+available|n\/a|skip|none)\b|తెలియదు|தெரியாது|पता नहीं|मालूम नहीं|ತಿಳಿದಿಲ್ಲ/i;

export function userExplicitlyMarkedUnknown(rawUserText = '') {
  return typeof rawUserText === 'string' && EXPLICIT_UNKNOWN_RE.test(rawUserText);
}

export function generateComplaintRef() {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const randomPart = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `FSOS-${datePart}-${randomPart}`;
}

export function isFinalizedStatus(status) {
  return FINALIZED_STATUSES.has(status);
}

/**
 * Create a new COLLECTING complaint draft with mobile number pre-filled from verified WhatsApp phone.
 */
export async function createDraftComplaint(userPhone, preferredLanguage = null) {
  const complaint = await Complaint.create({
    complaintRef: generateComplaintRef(),
    userPhone,
    preferredLanguage,
    victimDetails: {
      name: null,
      state: null,
      email: null,
      contactPhone: userPhone,
    },
    status: 'COLLECTING',
    draftRevision: 1,
  });
  complaint.missingFields = computeMissingFields(complaint);
  await complaint.save();
  return complaint;
}

export async function getActiveOrCreateDraft(session, preferredLanguage = null) {
  if (session.activeComplaintId) {
    const existing = await Complaint.findById(session.activeComplaintId);
    if (existing && !isFinalizedStatus(existing.status)) {
      if (preferredLanguage && !existing.preferredLanguage) {
        existing.preferredLanguage = preferredLanguage;
        await existing.save();
      }
      return existing;
    }
  }
  return createDraftComplaint(session.userPhone, preferredLanguage);
}

function getNestedValue(doc, field) {
  const path = FIELD_PATH_MAP[field];
  if (!path) return undefined;
  return path.reduce((acc, key) => (acc == null ? undefined : acc[key]), doc);
}

function setNestedValue(doc, field, value) {
  const path = FIELD_PATH_MAP[field];
  if (!path) return;
  if (path.length === 1) {
    doc[path[0]] = value;
  } else {
    doc[path[0]] = doc[path[0]] || {};
    doc[path[0]][path[1]] = value;
  }
}

export function validateFieldUpdateValue(field, rawValue) {
  if (!FIELD_PATH_MAP[field]) {
    return { ok: false, reason: 'disallowed_field' };
  }
  if (rawValue === null || rawValue === undefined || rawValue === '') {
    return { ok: false, reason: 'empty_value' };
  }

  if (field === 'amountMinor') {
    const num = typeof rawValue === 'number' ? rawValue : Number(String(rawValue).replace(/[,_\s]/g, ''));
    if (!Number.isInteger(num) || num < 0 || num > 100_000_000_000) {
      return { ok: false, reason: 'invalid_amount_minor' };
    }
    return { ok: true, value: num };
  }

  if (typeof rawValue !== 'string' && typeof rawValue !== 'number') {
    return { ok: false, reason: 'invalid_type' };
  }

  const sanitized = redactSensitiveText(String(rawValue).trim());
  if (!sanitized) {
    return { ok: false, reason: 'empty_after_redaction' };
  }

  if (field === 'currency') {
    return { ok: true, value: sanitized.toUpperCase().slice(0, 10) };
  }

  if (field === 'transactionId' || field === 'utrNumber') {
    return { ok: true, value: String(rawValue).trim().slice(0, 120) };
  }

  const maxLen = field === 'incidentDescription' ? 4000 : 160;
  return { ok: true, value: sanitized.slice(0, maxLen) };
}

/**
 * Compute ALL missing fields strictly from the 10 essential details.
 */
export function computeMissingFields(complaint) {
  const missing = [];
  const victim = complaint.victimDetails || {};
  const tx = complaint.transaction || {};
  const unknowns = new Set(complaint.unknownFields || []);

  if (!victim.name && !unknowns.has('victimDetails.name') && !unknowns.has('victimName')) {
    missing.push('victimDetails.name');
  }
  if (
    !victim.contactPhone &&
    !complaint.userPhone &&
    !unknowns.has('victimDetails.contactPhone') &&
    !unknowns.has('contactPhone')
  ) {
    missing.push('victimDetails.contactPhone');
  }
  if (!tx.bankName && !unknowns.has('transaction.bankName') && !unknowns.has('bankName')) {
    missing.push('transaction.bankName');
  }
  if (
    !tx.paymentMethod &&
    !unknowns.has('transaction.paymentMethod') &&
    !unknowns.has('paymentMethod')
  ) {
    missing.push('transaction.paymentMethod');
  }
  if (
    !tx.utrNumber &&
    !tx.transactionId &&
    !unknowns.has('transaction.reference') &&
    !unknowns.has('utrNumber') &&
    !unknowns.has('transactionId')
  ) {
    missing.push('transaction.reference');
  }
  if (
    (tx.amountPaise === null || tx.amountPaise === undefined) &&
    !unknowns.has('transaction.amountPaise') &&
    !unknowns.has('amountMinor')
  ) {
    missing.push('transaction.amountPaise');
  }
  if (
    !tx.transactionDateTime &&
    !unknowns.has('transaction.transactionDateTime') &&
    !unknowns.has('incidentDateTime')
  ) {
    missing.push('transaction.transactionDateTime');
  }
  if (!complaint.category && !unknowns.has('category') && !unknowns.has('fraudType')) {
    missing.push('category');
  }
  if (!complaint.incidentDescription && !unknowns.has('incidentDescription')) {
    missing.push('incidentDescription');
  }
  if (!victim.state && !unknowns.has('victimDetails.state') && !unknowns.has('victimLocation')) {
    missing.push('victimDetails.state');
  }

  return missing;
}

export function appendEvidenceMetadata(complaint, item) {
  complaint.evidence = complaint.evidence || [];
  if (item.evidenceId && complaint.evidence.some((e) => e.evidenceId === item.evidenceId)) {
    return;
  }
  complaint.evidence.push({
    evidenceId: item.evidenceId,
    sourceMessageId: item.sourceMessageId || null,
    type: item.type || 'text',
    provenance: item.provenance || 'USER_TEXT',
    extractionStatus: item.extractionStatus || 'EXTRACTED',
    excerpt: redactSensitiveText(String(item.excerpt || '')).slice(0, 1000),
    detectedLanguage: item.detectedLanguage || null,
    uncertain: Boolean(item.uncertain),
    capturedAt: item.capturedAt || new Date(),
  });
}

export async function applyStructuredAgentUpdates(
  complaint,
  {
    updates = [],
    unknownFields = [],
    intent = 'provide_details',
    provenance = 'USER_TEXT',
    rawUserText = null,
  } = {}
) {
  if (isFinalizedStatus(complaint.status)) {
    const err = new Error('Confirmed complaints cannot be modified.');
    err.statusCode = 409;
    err.code = 'COMPLAINT_ALREADY_CONFIRMED';
    throw err;
  }

  const applied = [];
  const rejected = [];
  const newConflicts = [];
  const isCorrection = intent === 'correction';
  const uncertainSet = new Set(complaint.uncertainFields || []);
  const unknownSet = new Set(complaint.unknownFields || []);

  if (!complaint.fieldProvenance || typeof complaint.fieldProvenance.set !== 'function') {
    complaint.fieldProvenance = new Map(Object.entries(complaint.fieldProvenance || {}));
  }

  // Only honor LLM-proposed unknownFields when the user explicitly stated unknown/unavailable
  const allowUnknowns =
    rawUserText === null ? true : userExplicitlyMarkedUnknown(rawUserText);
  const acceptedUnknownFields = allowUnknowns ? unknownFields : [];

  for (const uf of acceptedUnknownFields) {
    if (typeof uf === 'string' && uf.trim()) {
      const normalizedKey = FIELD_TO_MISSING_KEY[uf.trim()] || uf.trim();
      unknownSet.add(normalizedKey);
    }
  }

  for (const upd of updates) {
    const check = validateFieldUpdateValue(upd.field, upd.value);
    if (!check.ok) {
      rejected.push({ field: upd.field, reason: check.reason });
      continue;
    }

    const existingVal = getNestedValue(complaint, upd.field);
    const hasExisting = existingVal !== undefined && existingVal !== null && existingVal !== '';

    // Allow updating default pre-filled contactPhone without flagging a conflict
    const isPreFilledPhone = upd.field === 'contactPhone' && existingVal === complaint.userPhone;

    if (
      hasExisting &&
      String(existingVal) !== String(check.value) &&
      !isCorrection &&
      !isPreFilledPhone
    ) {
      const conflictObj = {
        field: upd.field,
        existingValue: existingVal,
        proposedValue: check.value,
        sourceMessageId: upd.sourceMessageId || null,
        detectedAt: new Date(),
        resolved: false,
      };
      complaint.conflicts = complaint.conflicts || [];
      complaint.conflicts.push(conflictObj);
      newConflicts.push(conflictObj);
      continue;
    }

    setNestedValue(complaint, upd.field, check.value);
    if (upd.field === 'amountMinor' && !complaint.transaction?.currency) {
      complaint.transaction.currency = 'INR';
    }
    if (FIELD_PATH_MAP[upd.field][0] === 'transaction') {
      complaint.transaction.provenance = provenance;
    }
    complaint.fieldProvenance.set(
      upd.field,
      `${provenance}:${upd.sourceMessageId || 'unknown'}`
    );

    if (upd.uncertain) {
      uncertainSet.add(upd.field);
    } else {
      uncertainSet.delete(upd.field);
    }

    const missingKey = FIELD_TO_MISSING_KEY[upd.field];
    if (missingKey) unknownSet.delete(missingKey);
    unknownSet.delete(upd.field);

    if (isCorrection && Array.isArray(complaint.conflicts)) {
      for (const c of complaint.conflicts) {
        if (c.field === upd.field && !c.resolved) {
          c.resolved = true;
        }
      }
    }

    applied.push({ field: upd.field, value: check.value });
  }

  complaint.uncertainFields = Array.from(uncertainSet);
  complaint.unknownFields = Array.from(unknownSet);

  const changed =
    applied.length > 0 || newConflicts.length > 0 || acceptedUnknownFields.length > 0;
  if (changed) {
    complaint.draftRevision = (complaint.draftRevision || 1) + 1;
    if (complaint.status === 'AWAITING_CONFIRMATION' && applied.length > 0) {
      complaint.status = 'COLLECTING';
    }
  }

  complaint.missingFields = computeMissingFields(complaint);
  await complaint.save();

  const userUpdates = {};
  if (complaint.victimDetails?.name) userUpdates.name = complaint.victimDetails.name;
  if (complaint.victimDetails?.state) userUpdates.state = complaint.victimDetails.state;
  if (Object.keys(userUpdates).length > 0) {
    await User.findByIdAndUpdate(complaint.userPhone, { $set: userUpdates });
  }

  return { complaint, applied, rejected, newConflicts, changed };
}

export async function applyComplaintUpdates(complaint, fieldUpdates = {}, provenance = 'MANUAL_PATCH') {
  const updates = [];

  if (fieldUpdates.category !== undefined) {
    updates.push({ field: 'fraudType', value: fieldUpdates.category });
  }
  if (fieldUpdates.incidentDescription !== undefined) {
    updates.push({ field: 'incidentDescription', value: fieldUpdates.incidentDescription });
  }
  if (fieldUpdates.victimDetails) {
    if (fieldUpdates.victimDetails.name !== undefined) {
      updates.push({ field: 'victimName', value: fieldUpdates.victimDetails.name });
    }
    if (fieldUpdates.victimDetails.contactPhone !== undefined) {
      updates.push({ field: 'contactPhone', value: fieldUpdates.victimDetails.contactPhone });
    }
    if (fieldUpdates.victimDetails.state !== undefined) {
      updates.push({ field: 'victimLocation', value: fieldUpdates.victimDetails.state });
    }
  }
  if (fieldUpdates.transaction) {
    const tx = fieldUpdates.transaction;
    if (Number.isInteger(tx.amountPaise) && tx.amountPaise >= 0) {
      updates.push({ field: 'amountMinor', value: tx.amountPaise });
    } else if (typeof tx.amountRupees === 'number' && Number.isFinite(tx.amountRupees) && tx.amountRupees >= 0) {
      updates.push({ field: 'amountMinor', value: Math.round(tx.amountRupees * 100) });
    }
    if (tx.currency !== undefined) updates.push({ field: 'currency', value: tx.currency });
    if (tx.paymentMethod !== undefined) updates.push({ field: 'paymentMethod', value: tx.paymentMethod });
    if (tx.bankName !== undefined) updates.push({ field: 'bankName', value: tx.bankName });
    if (tx.transactionId !== undefined) updates.push({ field: 'transactionId', value: tx.transactionId });
    if (tx.utrNumber !== undefined) updates.push({ field: 'utrNumber', value: tx.utrNumber });
    if (tx.transactionDateTime !== undefined) updates.push({ field: 'incidentDateTime', value: tx.transactionDateTime });
  }

  const { complaint: updated } = await applyStructuredAgentUpdates(complaint, {
    updates,
    intent: 'correction',
    provenance,
  });
  return updated;
}

export async function confirmComplaint(complaint, { expectedRevision = null } = {}) {
  if (isFinalizedStatus(complaint.status)) {
    return { complaint, alreadyConfirmed: true };
  }

  const missing = computeMissingFields(complaint);
  if (missing.length > 0) {
    const err = new Error(`Draft is incomplete; missing: ${missing.join(', ')}`);
    err.statusCode = 409;
    err.code = 'DRAFT_INCOMPLETE';
    throw err;
  }

  const currentRev = complaint.draftRevision || 1;
  if (expectedRevision !== null && expectedRevision !== currentRev) {
    const err = new Error(
      `Draft revision changed (expected rev ${expectedRevision}, current rev ${currentRev}). Please review the updated summary before confirming.`
    );
    err.statusCode = 409;
    err.code = 'REVISION_MISMATCH';
    throw err;
  }

  const now = new Date();
  complaint.status = 'CONFIRMED';
  complaint.consentAt = complaint.consentAt || now;
  complaint.confirmedAt = now;
  complaint.confirmedRevision = currentRev;
  complaint.idempotencyKey = `${complaint._id}:rev:${currentRev}`;
  complaint.missingFields = missing;
  await complaint.save();
  return { complaint, alreadyConfirmed: false };
}

/**
 * Format the concise 10-essential-fields summary shown before confirmation.
 */
export function formatComplaintSummary(complaint) {
  const tx = complaint.transaction || {};
  const victim = complaint.victimDetails || {};
  const unknowns = new Set(complaint.unknownFields || []);
  const amountStr =
    typeof tx.amountPaise === 'number'
      ? `₹${(tx.amountPaise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
      : unknowns.has('transaction.amountPaise')
        ? 'Unknown'
        : 'Not provided';

  const valOrUnknown = (v, key) => v || (unknowns.has(key) ? 'Unknown' : 'Not provided');

  return [
    `Reference: ${complaint.complaintRef}`,
    `1. Complainant name: ${valOrUnknown(victim.name, 'victimDetails.name')}`,
    `2. Mobile number: ${victim.contactPhone || complaint.userPhone || 'Not provided'}`,
    `3. Bank / Wallet / Merchant: ${valOrUnknown(tx.bankName, 'transaction.bankName')}`,
    `4. Payment method: ${valOrUnknown(tx.paymentMethod, 'transaction.paymentMethod')}`,
    `5. Transaction ID / UTR: ${valOrUnknown(tx.utrNumber || tx.transactionId, 'transaction.reference')}`,
    `6. Amount debited: ${amountStr}`,
    `7. Date and time: ${valOrUnknown(tx.transactionDateTime, 'transaction.transactionDateTime')}`,
    `8. Fraud type: ${valOrUnknown(complaint.category, 'category')}`,
    `9. Incident description: ${valOrUnknown(complaint.incidentDescription, 'incidentDescription')}`,
    `10. State / District: ${valOrUnknown(victim.state, 'victimDetails.state')}`,
  ].join('\n');
}

/**
 * Compact redacted snapshot containing ONLY the 10 essential fields for the LLM.
 */
export function buildSafeDraftSnapshot(complaint) {
  return {
    complaintRef: complaint.complaintRef,
    draftRevision: complaint.draftRevision || 1,
    victimName: complaint.victimDetails?.name || null,
    contactPhone: complaint.victimDetails?.contactPhone || complaint.userPhone || null,
    bankName: complaint.transaction?.bankName || null,
    paymentMethod: complaint.transaction?.paymentMethod || null,
    utrNumber: complaint.transaction?.utrNumber || null,
    transactionId: complaint.transaction?.transactionId || null,
    amountMinor: complaint.transaction?.amountPaise ?? null,
    currency: complaint.transaction?.currency || 'INR',
    incidentDateTime: complaint.transaction?.transactionDateTime || null,
    fraudType: complaint.category || null,
    incidentDescription: complaint.incidentDescription || null,
    victimLocation: complaint.victimDetails?.state || null,
    unknownFields: complaint.unknownFields || [],
  };
}
