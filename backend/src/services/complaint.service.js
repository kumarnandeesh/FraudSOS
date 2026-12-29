import crypto from 'node:crypto';
import { Complaint } from '../models/Complaint.js';
import { User } from '../models/User.js';

/**
 * Generate a unique human-readable FraudSOS complaint reference.
 * Example: FSOS-20261229-A1B2C3
 *
 * @returns {string}
 */
export function generateComplaintRef() {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const randomPart = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `FSOS-${datePart}-${randomPart}`;
}

/**
 * Create a new DRAFT complaint for a user.
 *
 * @param {string} userPhone
 * @returns {Promise<import('mongoose').Document>}
 */
export async function createDraftComplaint(userPhone) {
  return Complaint.create({
    complaintRef: generateComplaintRef(),
    userPhone,
    status: 'DRAFT',
    missingFields: computeMissingFields({}),
  });
}

/**
 * Retrieve the active non-confirmed complaint for a session, or create a new DRAFT.
 *
 * @param {import('mongoose').Document} session
 * @returns {Promise<import('mongoose').Document>}
 */
export async function getActiveOrCreateDraft(session) {
  if (session.activeComplaintId) {
    const existing = await Complaint.findById(session.activeComplaintId);
    if (existing && existing.status !== 'CONFIRMED') {
      return existing;
    }
  }
  return createDraftComplaint(session.userPhone);
}

/**
 * Compute required/recommended fields that are still missing from a complaint.
 *
 * @param {object} complaint
 * @returns {string[]}
 */
export function computeMissingFields(complaint) {
  const missing = [];
  const victim = complaint.victimDetails || {};
  const tx = complaint.transaction || {};

  if (!victim.name) missing.push('victimDetails.name');
  if (!victim.state) missing.push('victimDetails.state');
  if (!complaint.incidentDescription) missing.push('incidentDescription');
  if (tx.amountPaise === null || tx.amountPaise === undefined) missing.push('transaction.amountPaise');
  if (!tx.bankName) missing.push('transaction.bankName');
  if (!tx.transactionDateTime) missing.push('transaction.transactionDateTime');
  if (!tx.utrNumber && !tx.transactionId) missing.push('transaction.reference');

  return missing;
}

/**
 * Merge validated AI or manual field updates into a complaint draft without
 * overwriting existing non-null fields with null or empty values.
 *
 * @param {import('mongoose').Document} complaint
 * @param {object} fieldUpdates
 * @param {string} provenance
 * @returns {Promise<import('mongoose').Document>}
 */
export async function applyComplaintUpdates(complaint, fieldUpdates = {}, provenance = 'USER_TEXT') {
  if (complaint.status === 'CONFIRMED') {
    const err = new Error('Confirmed complaints cannot be modified.');
    err.statusCode = 409;
    throw err;
  }

  if (fieldUpdates.category) {
    complaint.category = fieldUpdates.category;
  }
  if (fieldUpdates.incidentDescription) {
    complaint.incidentDescription = fieldUpdates.incidentDescription;
  }

  if (fieldUpdates.victimDetails) {
    complaint.victimDetails = complaint.victimDetails || {};
    for (const key of ['name', 'state', 'email']) {
      const val = fieldUpdates.victimDetails[key];
      if (val !== undefined && val !== null && val !== '') {
        complaint.victimDetails[key] = val;
      }
    }
  }

  if (fieldUpdates.transaction) {
    complaint.transaction = complaint.transaction || {};
    const txIn = fieldUpdates.transaction;

    if (Number.isInteger(txIn.amountPaise) && txIn.amountPaise >= 0) {
      complaint.transaction.amountPaise = txIn.amountPaise;
    } else if (typeof txIn.amountRupees === 'number' && Number.isFinite(txIn.amountRupees) && txIn.amountRupees >= 0) {
      complaint.transaction.amountPaise = Math.round(txIn.amountRupees * 100);
    }

    const txFields = [
      'currency',
      'direction',
      'paymentMethod',
      'bankName',
      'accountLastFour',
      'transactionId',
      'utrNumber',
      'receiverUpiId',
      'receiverName',
      'receiverBank',
      'transactionDateTime',
      'timezone',
      'extractionConfidence',
    ];

    for (const field of txFields) {
      const val = txIn[field];
      if (val !== undefined && val !== null && val !== '') {
        complaint.transaction[field] = val;
      }
    }

    if (provenance) {
      complaint.transaction.provenance = provenance;
    }
  }

  complaint.missingFields = computeMissingFields(complaint);
  await complaint.save();

  // Sync victim name/state/email back to User profile if newly learned
  const userUpdates = {};
  if (complaint.victimDetails?.name) userUpdates.name = complaint.victimDetails.name;
  if (complaint.victimDetails?.state) userUpdates.state = complaint.victimDetails.state;
  if (complaint.victimDetails?.email) userUpdates.email = complaint.victimDetails.email;
  if (Object.keys(userUpdates).length > 0) {
    await User.findByIdAndUpdate(complaint.userPhone, { $set: userUpdates });
  }

  return complaint;
}

/**
 * Confirm a complaint draft (internal draft confirmation only).
 *
 * @param {import('mongoose').Document} complaint
 * @returns {Promise<import('mongoose').Document>}
 */
export async function confirmComplaint(complaint) {
  if (complaint.status === 'CONFIRMED') {
    const err = new Error('Complaint is already confirmed.');
    err.statusCode = 409;
    throw err;
  }

  const now = new Date();
  complaint.status = 'CONFIRMED';
  complaint.consentAt = complaint.consentAt || now;
  complaint.confirmedAt = now;
  complaint.missingFields = computeMissingFields(complaint);
  await complaint.save();
  return complaint;
}

/**
 * Format a concise human-readable summary of a complaint draft for confirmation.
 *
 * @param {object} complaint
 * @returns {string}
 */
export function formatComplaintSummary(complaint) {
  const tx = complaint.transaction || {};
  const victim = complaint.victimDetails || {};
  const amountStr =
    typeof tx.amountPaise === 'number'
      ? `${tx.currency || 'INR'} ${(tx.amountPaise / 100).toFixed(2)}`
      : 'Not provided';

  return [
    `Reference: ${complaint.complaintRef}`,
    `Name: ${victim.name || 'Not provided'}`,
    `State: ${victim.state || 'Not provided'}`,
    `Bank: ${tx.bankName || 'Not provided'}`,
    `Amount: ${amountStr} (${tx.direction || 'UNKNOWN'})`,
    `Payment Method: ${tx.paymentMethod || 'Not provided'}`,
    `UTR / Txn ID: ${tx.utrNumber || tx.transactionId || 'Not provided'}`,
    `Transaction Time: ${tx.transactionDateTime || 'Not provided'}`,
    `Incident: ${complaint.incidentDescription || 'Not provided'}`,
  ].join('\n');
}
