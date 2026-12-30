/**
 * Redact sensitive banking/identity credentials before logging,
 * storing extracted text, or sending untrusted user text to external AI APIs.
 * Preserves 12-digit contiguous UTR/transaction references unless explicitly
 * labeled as a card/account number.
 */

const SECRET_LABEL_RE =
  /\b(otp|one[\s-]?time[\s-]?password|pin|upi\s*pin|mpin|cvv|cvc)\s*(?:[:=\-]\s*[A-Za-z0-9\-_]{3,24}|\s+(?=[A-Za-z0-9\-_]*\d)[A-Za-z0-9\-_]{3,24})\b|\b(password|passcode|secret|bearer)\s*[:=\-]\s*\S{3,64}/gi;
const PAN_RE = /\b[A-Z]{5}\d{4}[A-Z]\b/g;
const AADHAAR_SPACED_RE = /\b\d{4}\s+\d{4}\s+\d{4}\b/g;
const LABELED_ACCOUNT_RE = /\b(account|acct|a\/c|card)\s*(?:no\.?|number|#)?\s*[:=\-]?\s*\d{6,15}(\d{4})\b/gi;
const CARD_OR_ACCOUNT_SPACED_RE = /\b(?:\d{4}[\s\-]){3}\d{1,4}(?:[\s\-]\d{1,4})?\b/g;
const CONTIGUOUS_13_TO_19_RE = /\b\d{9,15}(\d{4})\b/g;
const GROQ_KEY_RE = /\bgsk_[A-Za-z0-9_]{16,}\b/g;

/**
 * Redact credentials, PAN, Aadhaar, API keys, and full card/account numbers.
 * Preserves only the last 4 digits of long card/account sequences, and preserves
 * 12-digit contiguous UTR/transaction IDs.
 *
 * @param {string} text
 * @returns {string}
 */
export function redactSensitiveText(text) {
  if (typeof text !== 'string' || !text) {
    return '';
  }

  return text
    .replace(GROQ_KEY_RE, '[REDACTED_API_KEY]')
    .replace(SECRET_LABEL_RE, (match, k1, k2) => `${k1 || k2}: [REDACTED]`)
    .replace(PAN_RE, '[REDACTED_PAN]')
    // Mask labeled 10-19 digit account/card numbers first (preserving last 4)
    .replace(LABELED_ACCOUNT_RE, '$1 XXXX$2')
    // Mask spaced 13-19 digit card numbers BEFORE 12-digit spaced Aadhaar
    .replace(CARD_OR_ACCOUNT_SPACED_RE, (match) => {
      const digits = match.replace(/\D/g, '');
      return digits.length >= 13 ? `XXXX${digits.slice(-4)}` : match;
    })
    // Mask contiguous 13-19 digit card/account numbers (keeps 12-digit UTR intact)
    .replace(CONTIGUOUS_13_TO_19_RE, 'XXXX$1')
    // Mask spaced 12-digit Aadhaar numbers
    .replace(AADHAAR_SPACED_RE, 'XXXX XXXX XXXX');
}

/**
 * Detect whether a string appears to contain banking credentials or secrets.
 * @param {string} text
 * @returns {boolean}
 */
export function containsSensitiveCredential(text) {
  if (typeof text !== 'string' || !text) return false;
  return (
    new RegExp(SECRET_LABEL_RE.source, 'i').test(text) ||
    new RegExp(GROQ_KEY_RE.source).test(text) ||
    new RegExp(PAN_RE.source).test(text) ||
    new RegExp(AADHAAR_SPACED_RE.source).test(text)
  );
}

/**
 * Mask a phone number or identifier for PDF/UI display where appropriate.
 * @param {string|null|undefined} value
 * @returns {string}
 */
export function maskSensitiveValue(value) {
  if (typeof value !== 'string' || !value.trim()) return 'Not provided';
  return redactSensitiveText(value.trim());
}
