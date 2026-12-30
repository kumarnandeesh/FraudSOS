import mongoose from 'mongoose';
import { isValidE164 } from '../utils/phone.js';

export const SESSION_STATES = Object.freeze([
  'LANGUAGE_SELECTION',
  'INCIDENT_COLLECTION',
  'MISSING_DETAILS',
  'AWAITING_CONFIRMATION',
  'COMPLETED',
]);

const queuedEvidenceSchema = new mongoose.Schema(
  {
    evidenceId: { type: String, default: null },
    sourceMessageId: { type: String, default: null },
    messageType: { type: String, default: 'text' },
    text: { type: String, default: '', maxlength: 8000 },
    originalTranscript: { type: String, default: null, maxlength: 8000 },
    mediaType: { type: String, default: null },
    detectedLanguage: { type: String, default: null },
    provenance: { type: String, default: 'USER_TEXT' },
    extractionStatus: { type: String, default: 'EXTRACTED' },
    uncertain: { type: Boolean, default: false },
    capturedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const sessionSchema = new mongoose.Schema(
  {
    userPhone: {
      type: String,
      required: true,
      unique: true,
      ref: 'User',
      validate: {
        validator: isValidE164,
        message: 'userPhone must be a valid E.164 phone number.',
      },
    },
    chatId: {
      type: String,
      required: true,
      trim: true,
    },
    currentState: {
      type: String,
      enum: SESSION_STATES,
      default: 'LANGUAGE_SELECTION',
      required: true,
    },
    activeComplaintId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Complaint',
      default: null,
    },
    pendingContext: {
      type: String,
      default: null,
      maxlength: 8000,
    },
    queuedEvidence: {
      type: [queuedEvidenceSchema],
      default: [],
    },
    conversationSummary: {
      type: String,
      default: null,
      maxlength: 2000,
    },
    awaitingRevision: {
      type: Number,
      default: null,
    },
    safetyGuidanceSent: {
      type: Boolean,
      default: false,
    },
    lastActivityAt: {
      type: Date,
      default: Date.now,
      required: true,
    },
    version: {
      type: Number,
      default: 0,
      min: 0,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

export const Session = mongoose.models.Session || mongoose.model('Session', sessionSchema);
