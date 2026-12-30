import dotenv from 'dotenv';
import { normalizePhoneNumber } from '../utils/phone.js';

dotenv.config();

export const DEFAULT_MODELS = Object.freeze({
  ocr: 'qwen/qwen3.8-27b',
  stt: 'whisper-large-v3',
  agent: 'openai/gpt-oss-120b',
});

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
 */
function parseIntInRange(value, defaultValue, name, min = 0, max = Number.MAX_SAFE_INTEGER) {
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
 * Missing GROQ_API_KEY triggers a clear degraded state (does not invent responses).
 *
 * @param {Record<string, string|undefined>} env
 */
export function loadConfig(env = process.env) {
  const errors = [];
  const warnings = [];

  const nodeEnv = (env.NODE_ENV || 'development').trim();
  const demoMode = parseBoolean(env.DEMO_MODE, true);

  let port = 5000;
  try {
    port = parseIntInRange(env.PORT, 5000, 'PORT', 1, 65535);
  } catch (err) {
    errors.push(err.message);
  }

  const mongodbUri = (env.MONGODB_URI || '').trim();
  if (!mongodbUri) {
    errors.push('MONGODB_URI is required. Set a valid MongoDB Atlas connection string in backend/.env.');
  }

  const groqApiKey = (env.GROQ_API_KEY || '').trim();
  const enableAiExplicit = env.ENABLE_AI_PROCESSING;
  const enableAiProcessing =
    enableAiExplicit !== undefined && enableAiExplicit !== ''
      ? parseBoolean(enableAiExplicit, false)
      : Boolean(groqApiKey);

  if (!groqApiKey) {
    warnings.push(
      'GROQ_API_KEY is not set. AI OCR, speech transcription, and intake extraction will run in degraded mode (drafts preserved without fabricated replies).'
    );
  }

  const aiBaseUrl = (env.AI_BASE_URL || 'https://api.groq.com/openai/v1').trim();
  const ocrModel = (env.GROQ_OCR_MODEL || env.AI_VISION_MODEL || DEFAULT_MODELS.ocr).trim();
  const sttModel = (env.GROQ_STT_MODEL || DEFAULT_MODELS.stt).trim();
  const agentModel = (env.GROQ_AGENT_MODEL || env.AI_MODEL || DEFAULT_MODELS.agent).trim();
  const agentFallbackModel = (env.GROQ_AGENT_FALLBACK_MODEL || '').trim() || null;

  let aiTimeoutMs = 20000;
  try {
    aiTimeoutMs = parseIntInRange(
      env.AI_REQUEST_TIMEOUT_MS ?? env.AI_TIMEOUT_MS,
      20000,
      'AI_REQUEST_TIMEOUT_MS',
      1000,
      120000
    );
  } catch (err) {
    errors.push(err.message);
  }

  let aiMaxRetries = 2;
  try {
    aiMaxRetries = parseIntInRange(env.AI_MAX_RETRIES, 2, 'AI_MAX_RETRIES', 0, 5);
  } catch (err) {
    errors.push(err.message);
  }

  let maxImageBytes = 2 * 1024 * 1024;
  try {
    maxImageBytes = parseIntInRange(
      env.MAX_IMAGE_BYTES ?? env.MAX_MEDIA_BYTES,
      2 * 1024 * 1024,
      'MAX_IMAGE_BYTES',
      1024,
      20 * 1024 * 1024
    );
  } catch (err) {
    errors.push(err.message);
  }

  let maxAudioBytes = 10 * 1024 * 1024;
  try {
    maxAudioBytes = parseIntInRange(
      env.MAX_AUDIO_BYTES,
      10 * 1024 * 1024,
      'MAX_AUDIO_BYTES',
      1024,
      25 * 1024 * 1024
    );
  } catch (err) {
    errors.push(err.message);
  }

  const apiAdminToken = (env.API_ADMIN_TOKEN || '').trim();
  if (!apiAdminToken) {
    errors.push(
      'API_ADMIN_TOKEN is required. Generate a strong random token (e.g. openssl rand -hex 32) in backend/.env.'
    );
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
    enableAiProcessing,
    mongodbUri,
    ai: Object.freeze({
      apiKey: groqApiKey,
      hasApiKey: Boolean(groqApiKey),
      baseUrl: aiBaseUrl,
      // Keep legacy aliases for existing code paths
      model: agentModel,
      visionModel: ocrModel,
      ocrModel,
      sttModel,
      agentModel,
      agentFallbackModel,
      timeoutMs: aiTimeoutMs,
      maxRetries: aiMaxRetries,
    }),
    apiAdminToken,
    whatsapp: Object.freeze({
      clientId: (env.WHATSAPP_CLIENT_ID || 'fraudsos').trim(),
      authPath: (env.WHATSAPP_AUTH_PATH || './.wwebjs_auth').trim(),
      allowedNumbers: whatsappAllowedNumbers,
    }),
    pdfStorageDir: (env.PDF_STORAGE_DIR || './.generated_pdfs').trim(),
    corsOrigins,
    maxImageBytes,
    maxAudioBytes,
    maxMediaBytes: maxImageBytes,
    warnings: Object.freeze(warnings),
  });
}
