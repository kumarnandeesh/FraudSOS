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
    text: {
      type: String,
      default: '',
      maxlength: 10000,
    },
    mediaType: {
      type: String,
      default: null,
      trim: true,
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
