import mongoose from 'mongoose';
import { isValidE164 } from '../utils/phone.js';

export const COMPLAINT_STATUSES = Object.freeze([
  'COLLECTING',
  'DRAFT',
  'AWAITING_CONFIRMATION',
  'CONFIRMED',
  'PDF_READY',
]);

export const FRAUD_CATEGORIES = Object.freeze([
  'job_scam',
  'impersonation',
  'phishing',
  'investment_scam',
  'unauthorized_transaction',
  'upi_fraud',
  'other',
  'unknown',
]);

const transactionSchema = new mongoose.Schema(
  {
    /**
     * Monetary amount stored in integer minor units (1 INR = 100 paise)
     * to avoid floating-point precision loss. Null when unknown.
     */
    amountPaise: {
      type: Number,
      default: null,
      validate: {
        validator: (v) => v === null || (Number.isInteger(v) && v >= 0),
        message: 'amountPaise must be null or a non-negative integer.',
      },
    },
    currency: {
      type: String,
      default: null,
      trim: true,
      uppercase: true,
      maxlength: 10,
    },
    direction: {
      type: String,
      enum: ['DEBIT', 'CREDIT', 'UNKNOWN', null],
      default: null,
    },
    paymentMethod: {
      type: String,
      default: null,
      trim: true,
      maxlength: 40,
    },
    bankName: {
      type: String,
      default: null,
      trim: true,
      maxlength: 120,
    },
    accountLastFour: {
      type: String,
      default: null,
      trim: true,
      validate: {
        validator: (v) => v === null || /^\d{4}$/.test(v),
        message: 'accountLastFour must be exactly 4 digits or null.',
      },
    },
    transactionId: {
      type: String,
      default: null,
      trim: true,
      maxlength: 120,
    },
    utrNumber: {
      type: String,
      default: null,
      trim: true,
      maxlength: 120,
    },
    receiverUpiId: {
      type: String,
      default: null,
      trim: true,
      maxlength: 120,
    },
    receiverName: {
      type: String,
      default: null,
      trim: true,
      maxlength: 120,
    },
    receiverBank: {
      type: String,
      default: null,
      trim: true,
      maxlength: 120,
    },
    transactionDateTime: {
      type: String,
      default: null,
      trim: true,
      maxlength: 80,
    },
    timezone: {
      type: String,
      default: null,
      trim: true,
      maxlength: 60,
    },
    provenance: {
      type: String,
      enum: ['USER_TEXT', 'SMS_TEXT', 'IMAGE_OCR', 'IMAGE_VISION', 'AUDIO_TRANSCRIPT', 'MANUAL_PATCH', null],
      default: null,
    },
    extractionConfidence: {
      type: String,
      enum: ['HIGH', 'MEDIUM', 'LOW', null],
      default: null,
    },
  },
  { _id: false }
);

const victimDetailsSchema = new mongoose.Schema(
  {
    name: { type: String, default: null, trim: true, maxlength: 120 },
    state: { type: String, default: null, trim: true, maxlength: 80 },
    email: { type: String, default: null, trim: true, lowercase: true, maxlength: 254 },
    contactPhone: { type: String, default: null, trim: true, maxlength: 30 },
  },
  { _id: false }
);

const suspectDetailsSchema = new mongoose.Schema(
  {
    phone: { type: String, default: null, trim: true, maxlength: 40 },
    email: { type: String, default: null, trim: true, lowercase: true, maxlength: 254 },
    url: { type: String, default: null, trim: true, maxlength: 500 },
    platform: { type: String, default: null, trim: true, maxlength: 120 },
  },
  { _id: false }
);

const evidenceItemSchema = new mongoose.Schema(
  {
    evidenceId: { type: String, required: true, trim: true },
    sourceMessageId: { type: String, default: null, trim: true },
    type: { type: String, enum: ['text', 'image', 'audio', 'ptt'], required: true },
    provenance: { type: String, required: true },
    extractionStatus: { type: String, required: true },
    excerpt: { type: String, default: '', maxlength: 1000 },
    detectedLanguage: { type: String, default: null },
    uncertain: { type: Boolean, default: false },
    capturedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const conflictSchema = new mongoose.Schema(
  {
    field: { type: String, required: true },
    existingValue: { type: mongoose.Schema.Types.Mixed, default: null },
    proposedValue: { type: mongoose.Schema.Types.Mixed, default: null },
    sourceMessageId: { type: String, default: null },
    detectedAt: { type: Date, default: Date.now },
    resolved: { type: Boolean, default: false },
  },
  { _id: false }
);

const pdfMetadataSchema = new mongoose.Schema(
  {
    generatedAt: { type: Date, default: null },
    fileName: { type: String, default: null },
    storagePath: { type: String, default: null },
    sizeBytes: { type: Number, default: null },
    fontMode: { type: String, default: null },
    sha256: { type: String, default: null },
    lastError: { type: String, default: null, maxlength: 500 },
  },
  { _id: false }
);

const complaintSchema = new mongoose.Schema(
  {
    complaintRef: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    userPhone: {
      type: String,
      required: true,
      index: true,
      ref: 'User',
      validate: {
        validator: isValidE164,
        message: 'userPhone must be a valid E.164 phone number.',
      },
    },
    preferredLanguage: {
      type: String,
      enum: ['en', 'te', 'ta', 'hi', 'kn', null],
      default: null,
    },
    category: {
      type: String,
      default: null,
      trim: true,
      maxlength: 80,
    },
    incidentDescription: {
      type: String,
      default: null,
      trim: true,
      maxlength: 4000,
    },
    victimDetails: {
      type: victimDetailsSchema,
      default: () => ({}),
    },
    transaction: {
      type: transactionSchema,
      default: () => ({}),
    },
    suspectDetails: {
      type: suspectDetailsSchema,
      default: () => ({}),
    },
    evidence: {
      type: [evidenceItemSchema],
      default: [],
    },
    fieldProvenance: {
      type: Map,
      of: String,
      default: () => ({}),
    },
    uncertainFields: {
      type: [String],
      default: [],
    },
    unknownFields: {
      type: [String],
      default: [],
    },
    conflicts: {
      type: [conflictSchema],
      default: [],
    },
    missingFields: {
      type: [String],
      default: [],
    },
    status: {
      type: String,
      enum: COMPLAINT_STATUSES,
      default: 'COLLECTING',
      required: true,
      index: true,
    },
    draftRevision: {
      type: Number,
      default: 1,
      min: 1,
    },
    confirmedRevision: {
      type: Number,
      default: null,
    },
    idempotencyKey: {
      type: String,
      sparse: true,
      unique: true,
      trim: true,
    },
    consentAt: {
      type: Date,
      default: null,
    },
    confirmedAt: {
      type: Date,
      default: null,
    },
    pdf: {
      type: pdfMetadataSchema,
      default: () => ({}),
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

complaintSchema.index({ userPhone: 1, createdAt: -1 });

export const Complaint = mongoose.models.Complaint || mongoose.model('Complaint', complaintSchema);
