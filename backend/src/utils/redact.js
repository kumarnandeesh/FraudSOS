/**
 * Redact sensitive banking/identity credentials before logging or sending
 * untrusted user text to external AI APIs.
 *
 * @param {string} text
 * @returns {string}
 */
export function redactSensitiveText(text) {
  if (typeof text !== 'string' || !text) {
    return '';
  }

  return text
    // Redact OTPs / PINs / CVVs mentioned with labels
    .replace(/\b(otp|pin|cvv|password|passcode)\s*[:=\-]?\s*\d{3,8}\b/gi, '$1: [REDACTED]')
    // Redact long 12-19 digit card or full account numbers (preserve last 4 if 12+)
    .replace(/\b\d{8,15}(\d{4})\b/g, 'XXXX$1')
    // Redact Aadhaar-like spaced 12-digit numbers
    .replace(/\b\d{4}\s+\d{4}\s+\d{4}\b/g, 'XXXX XXXX XXXX');
}
