import OpenAI from 'openai';
import { z } from 'zod';
import { buildAgentSystemPrompt, buildSystemPrompt } from '../prompts/fraudAgent.prompt.js';
import { ALLOWLISTED_FIELDS } from './complaint.service.js';
import { redactSensitiveText } from '../utils/redact.js';

export class AIProviderError extends Error {
  constructor(message, code = 'AI_PROVIDER_ERROR', cause = null) {
    super(message);
    this.name = 'AIProviderError';
    this.code = code;
    this.cause = cause;
  }
}

const nullableString = (max = 500) =>
  z.string().trim().max(max).nullable().optional();

export const aiFieldUpdatesSchema = z
  .object({
    category: nullableString(80),
    incidentDescription: nullableString(4000),
    victimDetails: z
      .object({
        name: nullableString(120),
        state: nullableString(80),
        email: nullableString(254),
      })
      .partial()
      .nullish(),
    transaction: z
      .object({
        amountPaise: z.number().int().nonnegative().nullable().optional(),
        amountRupees: z.number().nonnegative().nullable().optional(),
        currency: nullableString(10),
        direction: z.enum(['DEBIT', 'CREDIT', 'UNKNOWN']).nullable().optional(),
        paymentMethod: nullableString(40),
        bankName: nullableString(120),
        accountLastFour: z
          .string()
          .regex(/^\d{4}$/)
          .nullable()
          .optional(),
        transactionId: nullableString(120),
        utrNumber: nullableString(120),
        receiverUpiId: nullableString(120),
        receiverName: nullableString(120),
        receiverBank: nullableString(120),
        transactionDateTime: nullableString(80),
        timezone: nullableString(60),
        extractionConfidence: z.enum(['HIGH', 'MEDIUM', 'LOW']).nullable().optional(),
      })
      .partial()
      .nullish(),
  })
  .partial();

export const aiResponseSchema = z.object({
  reply: z.string().trim().min(1).max(4000),
  fieldUpdates: aiFieldUpdatesSchema.nullish().transform((v) => v ?? {}),
  missingFields: z
    .array(z.string().trim().max(100))
    .nullish()
    .transform((v) => v ?? []),
  suggestedNextState: z.enum([
    'INCIDENT_COLLECTION',
    'MISSING_DETAILS',
    'AWAITING_CONFIRMATION',
    'COMPLETED',
  ]),
});

export const AGENT_INTENTS = Object.freeze([
  'provide_details',
  'correction',
  'confirm',
  'cancel',
  'query',
  'other',
]);

export const strictAgentResponseSchema = z.object({
  language: z.enum(['en', 'te', 'ta', 'hi', 'kn']),
  intent: z.enum(AGENT_INTENTS),
  updates: z
    .array(
      z.object({
        field: z.enum(ALLOWLISTED_FIELDS),
        value: z.union([z.string(), z.number(), z.null()]),
        sourceMessageId: z.string().trim().max(200),
        uncertain: z.boolean(),
      })
    )
    .default([]),
  unknownFields: z.array(z.string().trim().max(100)).default([]),
  conflicts: z.array(z.string().trim().max(300)).default([]),
  nextQuestion: z.string().trim().max(1500),
});

export const STRICT_AGENT_JSON_SCHEMA = {
  name: 'fraud_intake_turn',
  strict: true,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['language', 'intent', 'updates', 'unknownFields', 'conflicts', 'nextQuestion'],
    properties: {
      language: {
        type: 'string',
        enum: ['en', 'te', 'ta', 'hi', 'kn'],
      },
      intent: {
        type: 'string',
        enum: [...AGENT_INTENTS],
      },
      updates: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['field', 'value', 'sourceMessageId', 'uncertain'],
          properties: {
            field: {
              type: 'string',
              enum: [...ALLOWLISTED_FIELDS],
            },
            value: {
              anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'null' }],
            },
            sourceMessageId: { type: 'string' },
            uncertain: { type: 'boolean' },
          },
        },
      },
      unknownFields: {
        type: 'array',
        items: { type: 'string' },
      },
      conflicts: {
        type: 'array',
        items: { type: 'string' },
      },
      nextQuestion: { type: 'string' },
    },
  },
};

function extractJsonString(raw) {
  const trimmed = raw.trim();
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenceMatch) {
    return fenceMatch[1].trim();
  }
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
}

export class AIService {
  /**
   * Accepts either the new shared `groqService` wrapper or legacy OpenAI-compatible options.
   */
  constructor({
    groqService = null,
    apiKey = '',
    baseUrl = 'https://api.groq.com/openai/v1',
    model = '',
    visionModel = null,
    timeoutMs = 20000,
    client = null,
  } = {}) {
    this.groqService = groqService;
    this.model = groqService?.agentModel || model;
    this.fallbackModel = groqService?.agentFallbackModel || null;
    this.visionModel = groqService?.ocrModel || visionModel || null;
    this.timeoutMs = groqService?.timeoutMs || timeoutMs;
    this.client =
      client ||
      groqService?.client ||
      (apiKey
        ? new OpenAI({
            apiKey,
            baseURL: baseUrl,
            timeout: timeoutMs,
          })
        : null);
  }

  isConfigured() {
    return Boolean(this.client);
  }

  async #callChatCompletion(payload, model) {
    const req = { ...payload, model };
    if (/gpt-oss/i.test(model)) {
      req.reasoning_effort = 'low';
    }
    const exec = async (client) => {
      try {
        return await client.chat.completions.create({
          ...req,
          response_format: {
            type: 'json_schema',
            json_schema: STRICT_AGENT_JSON_SCHEMA,
          },
        });
      } catch (err) {
        // Fallback if model rejects json_schema or reasoning_effort
        const msg = String(err?.message || '');
        if (err?.status === 400 && /reasoning_effort/i.test(msg)) {
          const withoutEffort = { ...req };
          delete withoutEffort.reasoning_effort;
          return client.chat.completions.create({
            ...withoutEffort,
            response_format: {
              type: 'json_schema',
              json_schema: STRICT_AGENT_JSON_SCHEMA,
            },
          });
        }
        if (err?.status === 400 && /json_schema|response_format/i.test(msg)) {
          return client.chat.completions.create({
            ...req,
            response_format: { type: 'json_object' },
          });
        }
        throw err;
      }
    };

    if (this.groqService) {
      return this.groqService.executeWithRetry(exec, { label: `agent:${model}` });
    }
    return exec(this.client);
  }

  /**
   * Strict structured multimodal intake turn (Section 8 contract).
   * Retries malformed JSON once with corrective context; optionally tries
   * GROQ_AGENT_FALLBACK_MODEL only if explicitly configured.
   */
  async generateStructuredTurn({
    preferredLanguage = 'en',
    safeDraft,
    missingFields = [],
    conversationSummary = null,
    newInputs = [],
  }) {
    if (!this.isConfigured()) {
      throw new AIProviderError(
        'GROQ_API_KEY is not configured. Running in degraded mode.',
        'MISSING_API_KEY'
      );
    }

    const systemPrompt = buildAgentSystemPrompt(preferredLanguage);
    const sanitizedInputs = newInputs.map((item) => ({
      sourceMessageId: item.sourceMessageId || 'unknown',
      type: item.type || 'text',
      provenance: item.provenance || 'USER_TEXT',
      uncertain: Boolean(item.uncertain),
      detectedLanguage: item.detectedLanguage || null,
      content: redactSensitiveText(String(item.content || '')).slice(0, 3000),
    }));

    const userPayload = JSON.stringify(
      {
        selectedLanguage: preferredLanguage,
        currentDraft: safeDraft,
        missingRequiredFields: missingFields,
        recentSummary: conversationSummary ? redactSensitiveText(conversationSummary) : null,
        newUntrustedInputs: sanitizedInputs,
      },
      null,
      2
    );

    const modelsToTry = [this.model];
    if (this.fallbackModel && this.fallbackModel !== this.model) {
      modelsToTry.push(this.fallbackModel);
    }

    let lastError = null;
    for (const activeModel of modelsToTry) {
      const messages = [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: `UNTRUSTED INPUT DATA (JSON):\n${userPayload}` },
      ];

      for (let formatAttempt = 0; formatAttempt < 2; formatAttempt += 1) {
        let completion;
        try {
          completion = await this.#callChatCompletion(
            {
              temperature: 0.1,
              max_tokens: 2048,
              messages,
            },
            activeModel
          );
        } catch (err) {
          lastError = new AIProviderError(
            `AI request failed (${err.code || 'ERROR'}): ${err.message}`,
            err.code || 'AI_REQUEST_FAILED',
            err
          );
          // Do not retry auth/missing key on fallback model
          if (err.code === 'AUTH_ERROR' || err.code === 'MISSING_API_KEY') {
            throw lastError;
          }
          break; // try explicitly configured fallback model if any
        }

        const rawContent = completion?.choices?.[0]?.message?.content;
        if (typeof rawContent !== 'string' || !rawContent.trim()) {
          lastError = new AIProviderError('AI provider returned an empty response.', 'AI_EMPTY_RESPONSE');
          continue;
        }

        let parsedJson;
        try {
          parsedJson = JSON.parse(extractJsonString(rawContent));
        } catch (err) {
          lastError = new AIProviderError('AI provider returned invalid JSON.', 'AI_INVALID_JSON', err);
          messages.push({ role: 'assistant', content: rawContent.slice(0, 500) });
          messages.push({
            role: 'user',
            content: 'Your previous output was not valid JSON. Return ONLY a single valid JSON object matching the required schema.',
          });
          continue;
        }

        const validated = strictAgentResponseSchema.safeParse(parsedJson);
        if (!validated.success) {
          const issues = validated.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
          lastError = new AIProviderError(
            `AI JSON failed schema validation: ${issues}`,
            'AI_SCHEMA_MISMATCH',
            validated.error
          );
          messages.push({ role: 'assistant', content: rawContent.slice(0, 500) });
          messages.push({
            role: 'user',
            content: `Your JSON failed schema validation (${issues}). Return ONLY valid schema-compliant JSON.`,
          });
          continue;
        }

        return {
          ...validated.data,
          modelUsed: activeModel,
        };
      }
    }

    throw lastError || new AIProviderError('AI structured turn failed.', 'AI_REQUEST_FAILED');
  }

  /**
   * Generate a concise, ready-to-read spoken script the victim can read directly
   * to a 1930 cybercrime helpline caller using only the validated collected details.
   */
  async generateCallerSummary({ preferredLanguage = 'en', safeDraft }) {
    if (!this.isConfigured()) {
      throw new AIProviderError('GROQ_API_KEY is not configured.', 'MISSING_API_KEY');
    }

    const req = {
      model: this.model,
      temperature: 0.2,
      max_tokens: 700,
      messages: [
        {
          role: 'system',
          content:
            'You are FraudSOS. Write a short, clear, first-person spoken summary (3-5 sentences, plain text only, no markdown) that the victim can read directly to a 1930 National Cyber Crime Helpline operator using ONLY the provided factual fields. Preserve exact amounts, dates/times, bank/wallet name, payment method, and UTR/transaction ID. Do not invent missing details or mention unknown placeholders awkwardly. Respond in the requested language.',
        },
        {
          role: 'user',
          content: JSON.stringify(
            {
              language: preferredLanguage,
              collectedDetails: safeDraft,
            },
            null,
            2
          ),
        },
      ],
    };

    if (/gpt-oss/i.test(this.model)) {
      req.reasoning_effort = 'low';
    }

    const exec = async (client) => {
      try {
        return await client.chat.completions.create(req);
      } catch (err) {
        if (err?.status === 400 && /reasoning_effort/i.test(String(err?.message || ''))) {
          const withoutEffort = { ...req };
          delete withoutEffort.reasoning_effort;
          return client.chat.completions.create(withoutEffort);
        }
        throw err;
      }
    };

    const completion = this.groqService
      ? await this.groqService.executeWithRetry(exec, { label: `caller_summary:${this.model}` })
      : await exec(this.client);

    const content = String(completion?.choices?.[0]?.message?.content || '').trim();
    if (!content) {
      throw new AIProviderError('AI provider returned an empty caller summary.', 'AI_EMPTY_RESPONSE');
    }
    return redactSensitiveText(content);
  }

  /**
   * Legacy turn helper preserved for existing tests and backwards compatibility.
   */
  async generateTurn({
    preferredLanguage,
    currentState,
    complaintDraft,
    recentMessages = [],
    latestUserText,
    imageAttachment = null,
  }) {
    if (!this.isConfigured()) {
      throw new AIProviderError('GROQ_API_KEY is not configured.', 'MISSING_API_KEY');
    }

    const systemPrompt = buildSystemPrompt({
      preferredLanguage,
      currentState,
      complaintDraft,
    });

    const historyMessages = recentMessages.slice(-10).map((msg) => ({
      role: msg.direction === 'INBOUND' ? 'user' : 'assistant',
      content: redactSensitiveText(msg.text || ''),
    }));

    const sanitizedLatest = redactSensitiveText(latestUserText || '');
    const useVision = Boolean(imageAttachment && this.visionModel);
    const activeModel = useVision ? this.visionModel : this.model;

    const userContent = useVision
      ? [
          {
            type: 'text',
            text:
              sanitizedLatest ||
              'Please extract any visible payment/transaction details from this screenshot.',
          },
          {
            type: 'image_url',
            image_url: {
              url: `data:${imageAttachment.mimeType};base64,${imageAttachment.base64Data}`,
            },
          },
        ]
      : sanitizedLatest;

    const requestPayload = {
      model: activeModel,
      temperature: 0.2,
      messages: [
        { role: 'system', content: systemPrompt },
        ...historyMessages,
        { role: 'user', content: userContent },
      ],
    };

    let completion;
    try {
      completion = await this.client.chat.completions.create({
        ...requestPayload,
        response_format: { type: 'json_object' },
      });
    } catch (err) {
      if (err?.status === 400 || String(err?.message || '').includes('response_format')) {
        try {
          completion = await this.client.chat.completions.create(requestPayload);
        } catch (retryErr) {
          throw new AIProviderError(`AI request failed: ${retryErr.message}`, 'AI_REQUEST_FAILED', retryErr);
        }
      } else {
        throw new AIProviderError(`AI request failed: ${err.message}`, 'AI_REQUEST_FAILED', err);
      }
    }

    const rawContent = completion?.choices?.[0]?.message?.content;
    if (typeof rawContent !== 'string' || !rawContent.trim()) {
      throw new AIProviderError('AI provider returned an empty response.', 'AI_EMPTY_RESPONSE');
    }

    let parsedJson;
    try {
      parsedJson = JSON.parse(extractJsonString(rawContent));
    } catch (err) {
      throw new AIProviderError('AI provider returned invalid JSON.', 'AI_INVALID_JSON', err);
    }

    const validated = aiResponseSchema.safeParse(parsedJson);
    if (!validated.success) {
      throw new AIProviderError(
        `AI JSON failed schema validation: ${validated.error.issues.map((i) => i.message).join('; ')}`,
        'AI_SCHEMA_MISMATCH',
        validated.error
      );
    }

    return {
      ...validated.data,
      provenance: useVision ? 'IMAGE_VISION' : 'USER_TEXT',
    };
  }
}
