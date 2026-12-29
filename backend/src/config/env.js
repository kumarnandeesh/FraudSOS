import dotenv from 'dotenv';
import { normalizePhoneNumber } from '../utils/phone.js';

dotenv.config();

/**
 * Parse a boolean environment variable.
 * @param {string|undefined} value
 * @param {boolean} defaultValue
 * @returns {boolean}
 */
function parseBoolean(value, defaultValue) {
  if (value === undefined || value === '') {
    return defaultValue;
  }
  return ['true', '1', 'yes', 'on'].includes(String(value).trim().toLowerCase());
}

/**
 * Parse and validate an integer environment variable.
 * @param {string|undefined} value
 * @param {number} defaultValue
 * @param {string} name
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function parsePositiveInt(value, defaultValue, name, min = 1, max = Number.MAX_SAFE_INTEGER) {
  if (value === undefined || value === '') {
    return defaultValue;
  }
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`Invalid ${name}: expected integer between ${min} and ${max}, got "${value}".`);
  }
  return parsed;
}

/**
 * Parse and validate comma-separated E.164 allowlist numbers.
 * @param {string|undefined} rawList
 * @returns {string[]}
 */
function parseAllowedNumbers(rawList) {
  if (!rawList || !rawList.trim()) {
    return [];
  }
  const entries = rawList
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

  const normalized = [];
  const invalid = [];
  for (const entry of entries) {
    const phone = normalizePhoneNumber(entry);
    if (!phone) {
      invalid.push(entry);
    } else if (!normalized.includes(phone)) {
      normalized.push(phone);
    }
  }

  if (invalid.length > 0) {
    throw new Error(
      `WHATSAPP_ALLOWED_NUMBERS contains invalid phone number(s): ${invalid.join(', ')}. Use E.164 format (e.g. +919876543210).`
    );
  }

  return normalized;
}

/**
 * Load and validate runtime configuration from an environment object.
 * Fails fast with actionable error messages when required settings are missing.
 *
 * @param {Record<string, string|undefined>} env
 */
export function loadConfig(env = process.env) {
  const errors = [];

  const nodeEnv = (env.NODE_ENV || 'development').trim();
  const demoMode = parseBoolean(env.DEMO_MODE, true);

  let port = 5000;
  try {
    port = parsePositiveInt(env.PORT, 5000, 'PORT', 1, 65535);
  } catch (err) {
    errors.push(err.message);
  }

  const mongodbUri = (env.MONGODB_URI || '').trim();
  if (!mongodbUri) {
    errors.push('MONGODB_URI is required. Set a valid MongoDB Atlas connection string in backend/.env.');
  }

  const groqApiKey = (env.GROQ_API_KEY || '').trim();
  if (!groqApiKey) {
    errors.push('GROQ_API_KEY is required. Obtain an API key from your AI provider and set it in backend/.env.');
  }

  const aiBaseUrl = (env.AI_BASE_URL || 'https://api.groq.com/openai/v1').trim();
  if (!aiBaseUrl) {
    errors.push('AI_BASE_URL must be a non-empty URL.');
  }

  const aiModel = (env.AI_MODEL || '').trim();
  if (!aiModel) {
    errors.push('AI_MODEL is required. Set a supported model ID in backend/.env (do not leave blank).');
  }

  const aiVisionModel = (env.AI_VISION_MODEL || '').trim() || null;

  const apiAdminToken = (env.API_ADMIN_TOKEN || '').trim();
  if (!apiAdminToken) {
    errors.push('API_ADMIN_TOKEN is required. Generate a strong random token (e.g. openssl rand -hex 32) in backend/.env.');
  } else if (apiAdminToken.length < 16) {
    errors.push('API_ADMIN_TOKEN is too short. Use at least 16 characters for the admin bearer token.');
  }

  let whatsappAllowedNumbers = [];
  try {
    whatsappAllowedNumbers = parseAllowedNumbers(env.WHATSAPP_ALLOWED_NUMBERS);
  } catch (err) {
    errors.push(err.message);
  }

  if (demoMode && whatsappAllowedNumbers.length === 0) {
    errors.push(
      'DEMO_MODE=true requires a non-empty WHATSAPP_ALLOWED_NUMBERS allowlist (fail-closed). Add at least one E.164 test number.'
    );
  }

  const corsOrigins = (env.CORS_ORIGIN || 'http://localhost:5173')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  let aiTimeoutMs = 30000;
  try {
    aiTimeoutMs = parsePositiveInt(env.AI_TIMEOUT_MS, 30000, 'AI_TIMEOUT_MS', 1000, 120000);
  } catch (err) {
    errors.push(err.message);
  }

  let maxMediaBytes = 5 * 1024 * 1024;
  try {
    maxMediaBytes = parsePositiveInt(env.MAX_MEDIA_BYTES, 5 * 1024 * 1024, 'MAX_MEDIA_BYTES', 1024, 20 * 1024 * 1024);
  } catch (err) {
    errors.push(err.message);
  }

  if (errors.length > 0) {
    const err = new Error(`Configuration validation failed:\n- ${errors.join('\n- ')}`);
    err.code = 'CONFIG_VALIDATION_ERROR';
    err.details = errors;
    throw err;
  }

  return Object.freeze({
    nodeEnv,
    port,
    demoMode,
    mongodbUri,
    ai: {
      apiKey: groqApiKey,
      baseUrl: aiBaseUrl,
      model: aiModel,
      visionModel: aiVisionModel,
      timeoutMs: aiTimeoutMs,
    },
    apiAdminToken,
    whatsapp: {
      clientId: (env.WHATSAPP_CLIENT_ID || 'fraudsos').trim(),
      authPath: (env.WHATSAPP_AUTH_PATH || './.wwebjs_auth').trim(),
      allowedNumbers: whatsappAllowedNumbers,
    },
    corsOrigins,
    maxMediaBytes,
  });
}
