import OpenAI from 'openai';
import { z } from 'zod';
import { buildSystemPrompt } from '../prompts/fraudAgent.prompt.js';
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

/**
 * Strip optional markdown code fences and surrounding prose before JSON.parse.
 * @param {string} raw
 * @returns {string}
 */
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
   * @param {{
   *   apiKey: string,
   *   baseUrl: string,
   *   model: string,
   *   visionModel?: string|null,
   *   timeoutMs?: number,
   *   client?: object
   * }} options
   */
  constructor({ apiKey, baseUrl, model, visionModel = null, timeoutMs = 30000, client = null }) {
    this.model = model;
    this.visionModel = visionModel || null;
    this.timeoutMs = timeoutMs;
    this.client =
      client ||
      new OpenAI({
        apiKey,
        baseURL: baseUrl,
        timeout: timeoutMs,
      });
  }

  /**
   * Generate a structured agent turn from conversation history and optional image.
   *
   * @param {{
   *   preferredLanguage: string|null,
   *   currentState: string,
   *   complaintDraft: object,
   *   recentMessages: Array<{ direction: string, text: string }>,
   *   latestUserText: string,
   *   imageAttachment?: { mimeType: string, base64Data: string }|null
   * }} params
   */
  async generateTurn({
    preferredLanguage,
    currentState,
    complaintDraft,
    recentMessages = [],
    latestUserText,
    imageAttachment = null,
  }) {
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

    let completion;
    const requestPayload = {
      model: activeModel,
      temperature: 0.2,
      messages: [
        { role: 'system', content: systemPrompt },
        ...historyMessages,
        { role: 'user', content: userContent },
      ],
    };

    try {
      completion = await this.client.chat.completions.create({
        ...requestPayload,
        response_format: { type: 'json_object' },
      });
    } catch (err) {
      // Some vision or custom models reject response_format; retry once without it on 400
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
