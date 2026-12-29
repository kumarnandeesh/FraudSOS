import { User } from '../models/User.js';
import { Session } from '../models/Session.js';

const LANGUAGE_INPUT_MAP = Object.freeze({
  '1': 'en',
  english: 'en',
  '2': 'te',
  telugu: 'te',
  '3': 'ta',
  tamil: 'ta',
  '4': 'hi',
  hindi: 'hi',
  '5': 'kn',
  kannada: 'kn',
});

/**
 * Parse a user's language menu selection.
 *
 * @param {string} text
 * @returns {'en'|'te'|'ta'|'hi'|'kn'|null}
 */
export function parseLanguageSelection(text) {
  if (typeof text !== 'string') {
    return null;
  }
  const normalized = text.trim().toLowerCase();
  return LANGUAGE_INPUT_MAP[normalized] || null;
}

/**
 * Ensure User and Session records exist for a normalized E.164 phone number.
 * Keeps WhatsApp chatId updated separately from the phone identity.
 *
 * @param {{ userPhone: string, chatId: string }} params
 */
export async function getOrCreateUserAndSession({ userPhone, chatId }) {
  const user = await User.findByIdAndUpdate(
    userPhone,
    { $setOnInsert: { _id: userPhone } },
    { upsert: true, new: true, runValidators: true }
  );

  let session = await Session.findOne({ userPhone });
  if (!session) {
    session = await Session.create({
      userPhone,
      chatId,
      currentState: user.preferredLanguage ? 'INCIDENT_COLLECTION' : 'LANGUAGE_SELECTION',
      lastActivityAt: new Date(),
    });
  } else {
    session.chatId = chatId;
    session.lastActivityAt = new Date();
    await session.save();
  }

  return { user, session };
}

/**
 * Update session state and increment version atomically.
 *
 * @param {{
 *   userPhone: string,
 *   currentState: string,
 *   activeComplaintId?: import('mongoose').Types.ObjectId|null,
 *   pendingContext?: string|null
 * }} params
 */
export async function updateSession({
  userPhone,
  currentState,
  activeComplaintId = undefined,
  pendingContext = undefined,
}) {
  const setFields = {
    currentState,
    lastActivityAt: new Date(),
  };

  if (activeComplaintId !== undefined) {
    setFields.activeComplaintId = activeComplaintId;
  }
  if (pendingContext !== undefined) {
    setFields.pendingContext = pendingContext;
  }

  return Session.findOneAndUpdate(
    { userPhone },
    {
      $set: setFields,
      $inc: { version: 1 },
    },
    { new: true, runValidators: true }
  );
}
