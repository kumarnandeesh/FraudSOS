import Groq from 'groq-sdk';

export class GroqProviderError extends Error {
  constructor(message, code = 'GROQ_PROVIDER_ERROR', { status = null, retryable = false, cause = null } = {}) {
    super(message);
    this.name = 'GroqProviderError';
    this.code = code;
    this.status = status;
    this.retryable = retryable;
    this.cause = cause;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Parse Retry-After header (seconds or HTTP-date) into milliseconds.
 * @param {unknown} err
 * @returns {number|null}
 */
function parseRetryAfterMs(err) {
  const headers = err?.headers;
  const raw =
    typeof headers?.get === 'function'
      ? headers.get('retry-after')
      : headers?.['retry-after'] || headers?.['Retry-After'];

  if (!raw) return null;
  const asSeconds = Number(raw);
  if (Number.isFinite(asSeconds) && asSeconds >= 0) {
    return Math.min(Math.round(asSeconds * 1000), 15000);
  }
  const asDate = Date.parse(String(raw));
  if (!Number.isNaN(asDate)) {
    return Math.min(Math.max(asDate - Date.now(), 0), 15000);
  }
  return null;
}

/**
 * Classify Groq / HTTP errors without leaking keys.
 * @param {unknown} err
 * @returns {GroqProviderError}
 */
export function classifyGroqError(err) {
  if (err instanceof GroqProviderError) {
    return err;
  }

  const status = Number.isInteger(err?.status) ? err.status : null;
  const rawMsg = String(err?.message || 'Unknown provider error');
  const safeMsg = rawMsg.replace(/gsk_[A-Za-z0-9_]+/g, '[REDACTED_API_KEY]');

  if (status === 401 || status === 403 || /invalid_api_key/i.test(safeMsg)) {
    return new GroqProviderError(safeMsg, 'AUTH_ERROR', { status: status || 401, retryable: false, cause: err });
  }
  if (status === 404 || /model_not_found|does not exist|decommissioned/i.test(safeMsg)) {
    return new GroqProviderError(safeMsg, 'MODEL_UNAVAILABLE', { status: status || 404, retryable: false, cause: err });
  }
  if (status === 429) {
    return new GroqProviderError(safeMsg, 'RATE_LIMITED', { status: 429, retryable: true, cause: err });
  }
  if (err?.name === 'AbortError' || err?.name === 'APIConnectionTimeoutError' || /timed? ?out/i.test(safeMsg)) {
    return new GroqProviderError(safeMsg, 'TIMEOUT', { status, retryable: true, cause: err });
  }
  if (status !== null && status >= 500) {
    return new GroqProviderError(safeMsg, 'PROVIDER_5XX', { status, retryable: true, cause: err });
  }
  if (status === 400) {
    return new GroqProviderError(safeMsg, 'BAD_REQUEST', { status: 400, retryable: false, cause: err });
  }

  return new GroqProviderError(safeMsg, 'PROVIDER_ERROR', {
    status,
    retryable: status === null,
    cause: err,
  });
}

/**
 * Shared Groq SDK wrapper with bounded timeouts, jittered retries,
 * Retry-After handling, and degraded-state reporting.
 */
export class GroqService {
  /**
   * @param {{
   *   apiKey?: string,
   *   ocrModel: string,
   *   sttModel: string,
   *   agentModel: string,
   *   agentFallbackModel?: string|null,
   *   timeoutMs?: number,
   *   maxRetries?: number,
   *   client?: object|null,
   *   baseFetch?: typeof fetch
   * }} options
   */
  constructor({
    apiKey = '',
    ocrModel,
    sttModel,
    agentModel,
    agentFallbackModel = null,
    timeoutMs = 20000,
    maxRetries = 2,
    client = null,
    baseFetch = globalThis.fetch,
  }) {
    this.hasApiKey = Boolean(apiKey && apiKey.trim());
    this.ocrModel = ocrModel;
    this.sttModel = sttModel;
    this.agentModel = agentModel;
    this.agentFallbackModel = agentFallbackModel || null;
    this.timeoutMs = timeoutMs;
    this.maxRetries = maxRetries;
    this.baseFetch = baseFetch;
    this.modelVerification = null;
    this.lastErrorCode = this.hasApiKey ? null : 'MISSING_API_KEY';

    if (client) {
      this.client = client;
      this.hasApiKey = true;
      this.lastErrorCode = null;
    } else if (this.hasApiKey) {
      this.client = new Groq({
        apiKey: apiKey.trim(),
        timeout: timeoutMs,
        maxRetries: 0, // We manage bounded retries + jitter + Retry-After explicitly
      });
    } else {
      this.client = null;
    }
  }

  isConfigured() {
    return Boolean(this.client);
  }

  /**
   * Run a Groq operation with timeout and bounded retry/jitter for transient failures.
   * Never retries permanent auth/model/400 errors.
   *
   * @template T
   * @param {(client: object) => Promise<T>} fn
   * @param {{ label?: string }} [options]
   * @returns {Promise<T>}
   */
  async executeWithRetry(fn, { label = 'groq_call' } = {}) {
    if (!this.client) {
      this.lastErrorCode = 'MISSING_API_KEY';
      throw new GroqProviderError(
        'GROQ_API_KEY is not configured. Running in degraded mode.',
        'MISSING_API_KEY',
        { retryable: false }
      );
    }

    let lastErr = null;
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      try {
        const result = await Promise.race([
          fn(this.client),
          new Promise((_, reject) =>
            setTimeout(
              () => reject(new GroqProviderError(`${label} timed out after ${this.timeoutMs}ms`, 'TIMEOUT', { retryable: true })),
              this.timeoutMs
            )
          ),
        ]);
        this.lastErrorCode = null;
        return result;
      } catch (err) {
        const classified = classifyGroqError(err);
        lastErr = classified;
        this.lastErrorCode = classified.code;

        if (!classified.retryable || attempt >= this.maxRetries) {
          throw classified;
        }

        const retryAfterMs = parseRetryAfterMs(err);
        const backoffBase = Math.min(500 * 2 ** attempt, 5000);
        const jitter = Math.floor(Math.random() * 250);
        await sleep(retryAfterMs ?? backoffBase + jitter);
      }
    }

    throw lastErr || new GroqProviderError(`${label} failed`, 'PROVIDER_ERROR');
  }

  /**
   * Verify configured model IDs via GET /openai/v1/models.
   * Does not substitute or enable billing.
   */
  async verifyModels() {
    if (!this.client) {
      this.modelVerification = { checked: false, ok: false, reason: 'MISSING_API_KEY', models: {} };
      return this.modelVerification;
    }

    try {
      const response = await this.executeWithRetry((c) => c.models.list(), { label: 'models.list' });
      const ids = new Set((response?.data || []).map((m) => m.id));
      const result = {
        checked: true,
        ok: true,
        models: {
          ocr: { id: this.ocrModel, available: ids.has(this.ocrModel) },
          stt: { id: this.sttModel, available: ids.has(this.sttModel) },
          agent: { id: this.agentModel, available: ids.has(this.agentModel) },
          ...(this.agentFallbackModel
            ? { agentFallback: { id: this.agentFallbackModel, available: ids.has(this.agentFallbackModel) } }
            : {}),
        },
        totalAvailable: ids.size,
      };
      this.modelVerification = result;
      return result;
    } catch (err) {
      const classified = classifyGroqError(err);
      this.modelVerification = {
        checked: true,
        ok: false,
        reason: classified.code,
        error: classified.message,
        models: {},
      };
      return this.modelVerification;
    }
  }

  /**
   * Safe status snapshot for /api/v1/ai/status (never exposes secret values).
   */
  getStatus() {
    return {
      configured: this.isConfigured(),
      degraded: !this.isConfigured() || this.lastErrorCode !== null,
      lastErrorCode: this.lastErrorCode,
      models: {
        ocr: this.ocrModel,
        stt: this.sttModel,
        agent: this.agentModel,
        fallback: this.agentFallbackModel,
      },
      modelVerification: this.modelVerification,
    };
  }
}
