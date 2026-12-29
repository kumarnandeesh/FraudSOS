import mongoose from 'mongoose';
import { isValidE164 } from '../utils/phone.js';

export const SUPPORTED_LANGUAGES = Object.freeze({
  en: 'English',
  te: 'Telugu',
  ta: 'Tamil',
  hi: 'Hindi',
  kn: 'Kannada',
});

const userSchema = new mongoose.Schema(
  {
    _id: {
      type: String,
      required: true,
      validate: {
        validator: isValidE164,
        message: 'User _id must be a valid E.164 phone number (e.g. +919876543210).',
      },
    },
    name: {
      type: String,
      default: null,
      trim: true,
      maxlength: 120,
    },
    preferredLanguage: {
      type: String,
      enum: [...Object.keys(SUPPORTED_LANGUAGES), null],
      default: null,
    },
    state: {
      type: String,
      default: null,
      trim: true,
      maxlength: 80,
    },
    email: {
      type: String,
      default: null,
      trim: true,
      lowercase: true,
      maxlength: 254,
    },
  },
  {
    _id: false,
    timestamps: true,
    versionKey: false,
  }
);

export const User = mongoose.models.User || mongoose.model('User', userSchema);
