import { parsePhoneNumberFromString } from 'libphonenumber-js';

/**
 * Normalize a phone number string to E.164 format (e.g. "+919876543210").
 * Returns null if the input cannot be parsed as a valid phone number.
 *
 * @param {string} raw
 * @returns {string|null}
 */
export function normalizePhoneNumber(raw) {
  if (typeof raw !== 'string') {
    return null;
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }

  // Never treat WhatsApp linked IDs, group IDs, or broadcasts as phone numbers.
  if (
    trimmed.endsWith('@lid') ||
    trimmed.endsWith('@g.us') ||
    trimmed.endsWith('@broadcast') ||
    trimmed === 'status@broadcast'
  ) {
    return null;
  }

  let candidate = trimmed;
  if (candidate.endsWith('@c.us') || candidate.endsWith('@s.whatsapp.net')) {
    candidate = candidate.split('@')[0];
  }

  // Strip common formatting characters while preserving leading '+'
  const hasPlus = candidate.startsWith('+');
  const digitsOnly = candidate.replace(/\D/g, '');
  if (!digitsOnly) {
    return null;
  }

  const e164Candidate = hasPlus ? `+${digitsOnly}` : `+${digitsOnly}`;
  const parsed = parsePhoneNumberFromString(e164Candidate);

  if (!parsed || !parsed.isValid()) {
    return null;
  }

  return parsed.number;
}

/**
 * Check whether a string is a valid E.164 phone number.
 *
 * @param {string} phone
 * @returns {boolean}
 */
export function isValidE164(phone) {
  if (typeof phone !== 'string' || !phone.startsWith('+')) {
    return false;
  }
  const parsed = parsePhoneNumberFromString(phone);
  return Boolean(parsed && parsed.isValid() && parsed.number === phone);
}

/**
 * Redact a phone number or chat ID for safe diagnostic logging.
 *
 * @param {string|null|undefined} value
 * @returns {string}
 */
export function redactPhone(value) {
  if (typeof value !== 'string' || value.length < 6) {
    return '[redacted]';
  }
  const prefix = value.slice(0, 3);
  const suffix = value.slice(-4);
  return `${prefix}***${suffix}`;
}
