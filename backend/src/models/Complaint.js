import mongoose from 'mongoose';
import { isValidE164 } from '../utils/phone.js';

export const COMPLAINT_STATUSES = Object.freeze(['DRAFT', 'AWAITING_CONFIRMATION', 'CONFIRMED']);

const transactionSchema = new mongoose.Schema(
  {
    /**
     * Monetary amount stored in integer paise (1 INR = 100 paise)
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
      enum: ['USER_TEXT', 'SMS_TEXT', 'IMAGE_VISION', 'MANUAL_PATCH', null],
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
  },
  { _id: false }
);

const complaintSchema = new mongoose.Schema(
  {
    complaintRef: {
      type: String,
      required: true,
      unique: true,
      index: true,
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
    missingFields: {
      type: [String],
      default: [],
    },
    status: {
      type: String,
      enum: COMPLAINT_STATUSES,
      default: 'DRAFT',
      required: true,
      index: true,
    },
    consentAt: {
      type: Date,
      default: null,
    },
    confirmedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

complaintSchema.index({ userPhone: 1, createdAt: -1 });

export const Complaint = mongoose.models.Complaint || mongoose.model('Complaint', complaintSchema);
