import mongoose from 'mongoose';
import { isValidE164 } from '../utils/phone.js';

export const SESSION_STATES = Object.freeze([
  'LANGUAGE_SELECTION',
  'INCIDENT_COLLECTION',
  'MISSING_DETAILS',
  'AWAITING_CONFIRMATION',
  'COMPLETED',
]);

const sessionSchema = new mongoose.Schema(
  {
    userPhone: {
      type: String,
      required: true,
      unique: true,
      index: true,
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
      maxlength: 4000,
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
