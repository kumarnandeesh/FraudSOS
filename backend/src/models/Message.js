import mongoose from 'mongoose';
import { isValidE164 } from '../utils/phone.js';

const messageSchema = new mongoose.Schema(
  {
    whatsappMessageId: {
      type: String,
      sparse: true,
      unique: true,
      trim: true,
    },
    outboundMessageId: {
      type: String,
      sparse: true,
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
    complaintId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Complaint',
      default: null,
      index: true,
    },
    direction: {
      type: String,
      enum: ['INBOUND', 'OUTBOUND'],
      required: true,
    },
    messageType: {
      type: String,
      enum: ['text', 'image', 'audio', 'ptt', 'unsupported', 'system', null],
      default: 'text',
    },
    text: {
      type: String,
      default: '',
      maxlength: 10000,
    },
    originalTranscript: {
      type: String,
      default: null,
      maxlength: 10000,
    },
    normalizedText: {
      type: String,
      default: null,
      maxlength: 10000,
    },
    evidenceId: {
      type: String,
      default: null,
      trim: true,
      maxlength: 80,
    },
    sourceMessageId: {
      type: String,
      default: null,
      trim: true,
      maxlength: 200,
    },
    mediaType: {
      type: String,
      default: null,
      trim: true,
    },
    detectedLanguage: {
      type: String,
      default: null,
      trim: true,
      maxlength: 20,
    },
    provenance: {
      type: String,
      enum: ['USER_TEXT', 'IMAGE_OCR', 'AUDIO_TRANSCRIPT', 'SYSTEM', null],
      default: null,
    },
    extractionStatus: {
      type: String,
      enum: [
        'PENDING',
        'NOT_REQUIRED',
        'EXTRACTED',
        'EXTRACTED_UNCERTAIN',
        'EMPTY_RESULT',
        'INVALID_MEDIA',
        'PROVIDER_UNAVAILABLE',
        'FAILED',
        null,
      ],
      default: 'NOT_REQUIRED',
    },
    extractionError: {
      type: String,
      default: null,
      maxlength: 500,
    },
    uncertain: {
      type: Boolean,
      default: false,
    },
    messageTimestamp: {
      type: Date,
      required: true,
    },
    processingStatus: {
      type: String,
      enum: ['RECEIVED', 'PROCESSING', 'PROCESSED', 'FAILED', 'IGNORED'],
      default: 'RECEIVED',
      required: true,
    },
    deliveryStatus: {
      type: String,
      enum: ['PENDING', 'SENT', 'FAILED', 'NOT_APPLICABLE'],
      default: 'NOT_APPLICABLE',
      required: true,
    },
    deliveryAttempts: {
      type: Number,
      default: 0,
      min: 0,
    },
    deliveryError: {
      type: String,
      default: null,
      maxlength: 500,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

messageSchema.index({ userPhone: 1, createdAt: -1 });

export const Message = mongoose.models.Message || mongoose.model('Message', messageSchema);
