import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { AIProviderError, AIService } from '../src/services/ai.service.js';

function createMockClient(handler) {
  return {
    chat: {
      completions: {
        create: handler,
      },
    },
  };
}

describe('AIService', () => {
  it('parses valid structured JSON output', async () => {
    const service = new AIService({
      apiKey: 'test',
      baseUrl: 'https://example.com',
      model: 'test-model',
      client: createMockClient(async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify({
                reply: 'Please share your name and state.',
                fieldUpdates: {
                  transaction: {
                    amountRupees: 1500,
                    currency: 'INR',
                    direction: 'DEBIT',
                    utrNumber: '432198765432',
                  },
                },
                missingFields: ['victimDetails.name', 'victimDetails.state'],
                suggestedNextState: 'MISSING_DETAILS',
              }),
            },
          },
        ],
      })),
    });

    const result = await service.generateTurn({
      preferredLanguage: 'en',
      currentState: 'INCIDENT_COLLECTION',
      complaintDraft: {},
      recentMessages: [],
      latestUserText: 'INR 1500 debited via UPI UTR 432198765432',
    });

    assert.equal(result.reply, 'Please share your name and state.');
    assert.equal(result.fieldUpdates.transaction.utrNumber, '432198765432');
    assert.equal(result.suggestedNextState, 'MISSING_DETAILS');
    assert.equal(result.provenance, 'USER_TEXT');
  });

  it('parses markdown-fenced JSON output', async () => {
    const service = new AIService({
      apiKey: 'test',
      baseUrl: 'https://example.com',
      model: 'test-model',
      client: createMockClient(async () => ({
        choices: [
          {
            message: {
              content: '```json\n{"reply":"Got it.","fieldUpdates":{},"missingFields":[],"suggestedNextState":"AWAITING_CONFIRMATION"}\n```',
            },
          },
        ],
      })),
    });

    const result = await service.generateTurn({
      preferredLanguage: 'en',
      currentState: 'MISSING_DETAILS',
      complaintDraft: {},
      recentMessages: [],
      latestUserText: 'All details shared',
    });

    assert.equal(result.suggestedNextState, 'AWAITING_CONFIRMATION');
  });

  it('accepts null victimDetails, transaction, and missingFields from LLM', async () => {
    const service = new AIService({
      apiKey: 'test',
      baseUrl: 'https://example.com',
      model: 'test-model',
      client: createMockClient(async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify({
                reply: 'Please describe what happened.',
                fieldUpdates: {
                  category: null,
                  victimDetails: null,
                  transaction: null,
                },
                missingFields: null,
                suggestedNextState: 'INCIDENT_COLLECTION',
              }),
            },
          },
        ],
      })),
    });

    const result = await service.generateTurn({
      preferredLanguage: 'en',
      currentState: 'INCIDENT_COLLECTION',
      complaintDraft: {},
      recentMessages: [],
      latestUserText: 'Hello',
    });

    assert.equal(result.reply, 'Please describe what happened.');
    assert.deepEqual(result.missingFields, []);
  });

  it('throws AIProviderError on invalid JSON', async () => {
    const service = new AIService({
      apiKey: 'test',
      baseUrl: 'https://example.com',
      model: 'test-model',
      client: createMockClient(async () => ({
        choices: [{ message: { content: 'Not JSON at all' } }],
      })),
    });

    await assert.rejects(
      () =>
        service.generateTurn({
          preferredLanguage: 'en',
          currentState: 'INCIDENT_COLLECTION',
          complaintDraft: {},
          recentMessages: [],
          latestUserText: 'hello',
        }),
      (err) => err instanceof AIProviderError && err.code === 'AI_INVALID_JSON'
    );
  });

  it('throws AIProviderError on schema mismatch', async () => {
    const service = new AIService({
      apiKey: 'test',
      baseUrl: 'https://example.com',
      model: 'test-model',
      client: createMockClient(async () => ({
        choices: [{ message: { content: JSON.stringify({ reply: '', suggestedNextState: 'BOGUS' }) } }],
      })),
    });

    await assert.rejects(
      () =>
        service.generateTurn({
          preferredLanguage: 'en',
          currentState: 'INCIDENT_COLLECTION',
          complaintDraft: {},
          recentMessages: [],
          latestUserText: 'hello',
        }),
      (err) => err instanceof AIProviderError && err.code === 'AI_SCHEMA_MISMATCH'
    );
  });

  it('throws AIProviderError on provider failure', async () => {
    const service = new AIService({
      apiKey: 'test',
      baseUrl: 'https://example.com',
      model: 'test-model',
      client: createMockClient(async () => {
        throw new Error('429 rate limited');
      }),
    });

    await assert.rejects(
      () =>
        service.generateTurn({
          preferredLanguage: 'en',
          currentState: 'INCIDENT_COLLECTION',
          complaintDraft: {},
          recentMessages: [],
          latestUserText: 'hello',
        }),
      (err) => err instanceof AIProviderError && err.code === 'AI_REQUEST_FAILED'
    );
  });
});
