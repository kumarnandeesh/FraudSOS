import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { AgentService } from '../src/services/agent.service.js';
import { AIProviderError } from '../src/services/ai.service.js';
import { WhatsAppService } from '../src/services/whatsapp.service.js';
import { installInMemoryModels } from './helpers/inMemoryStore.js';

const TEST_CONFIG = {
  demoMode: true,
  maxImageBytes: 2 * 1024 * 1024,
  maxAudioBytes: 10 * 1024 * 1024,
  whatsapp: {
    clientId: 'fraudsos-test',
    authPath: './.wwebjs_auth_test',
    allowedNumbers: ['+919876543210', '+919123456789'],
  },
};

function makeMockWaMessage({
  id = 'msg-1',
  from = '919876543210@c.us',
  contactNumber = '919876543210',
  body = '',
  hasMedia = false,
  type = 'chat',
  media = null,
} = {}) {
  const replies = [];
  return {
    id: { _serialized: id },
    from,
    fromMe: false,
    isStatus: false,
    body,
    hasMedia,
    type,
    timestamp: Math.floor(Date.now() / 1000),
    async getContact() {
      return contactNumber ? { number: contactNumber, id: { server: 'c.us', user: contactNumber } } : null;
    },
    async downloadMedia() {
      return media;
    },
    async reply(text) {
      replies.push(text);
    },
    replies,
  };
}

describe('AgentService & WhatsAppService end-to-end mocked flow', () => {
  it('enforces language selection, provides 1930 guidance, preserves initial SMS, confirms, and supports NEW/STATUS', async (t) => {
    const store = installInMemoryModels(t);

    let aiCallCount = 0;
    const mockAiService = {
      isConfigured: () => true,
      async generateStructuredTurn({ newInputs }) {
        aiCallCount += 1;
        const combined = newInputs.map((i) => i.content).join('\n');
        if (combined.includes('debited') && !combined.includes('Ravi')) {
          return {
            language: 'en',
            intent: 'provide_details',
            updates: [
              { field: 'fraudType', value: 'upi_fraud', sourceMessageId: 'wamid-1', uncertain: false },
              { field: 'amountMinor', value: 250000, sourceMessageId: 'wamid-1', uncertain: false },
              { field: 'currency', value: 'INR', sourceMessageId: 'wamid-1', uncertain: false },
              { field: 'paymentMethod', value: 'UPI', sourceMessageId: 'wamid-1', uncertain: false },
              { field: 'bankName', value: 'HDFC Bank', sourceMessageId: 'wamid-1', uncertain: false },
              { field: 'utrNumber', value: '432100001111', sourceMessageId: 'wamid-1', uncertain: false },
              { field: 'incidentDateTime', value: '2026-12-29T10:15:00+05:30', sourceMessageId: 'wamid-1', uncertain: false },
            ],
            unknownFields: [],
            conflicts: [],
            nextQuestion: 'Thank you. Please share your full name, state, and a brief description of what happened.',
          };
        }
        return {
          language: 'en',
          intent: 'provide_details',
          updates: [
            { field: 'victimName', value: 'Ravi Kumar', sourceMessageId: 'wamid-3', uncertain: false },
            { field: 'victimLocation', value: 'Telangana', sourceMessageId: 'wamid-3', uncertain: false },
            { field: 'incidentDescription', value: 'Caller posed as bank KYC agent and tricked me into approving a UPI collect.', sourceMessageId: 'wamid-3', uncertain: false },
          ],
          unknownFields: [],
          conflicts: [],
          nextQuestion: '',
        };
      },
    };

    const agentService = new AgentService({ aiService: mockAiService });
    const waService = new WhatsAppService({ config: TEST_CONFIG, agentService });

    // 1. "Hi" greeting triggers 1930 guidance + language menu (must NOT match Hindi)
    const hiGreeting = makeMockWaMessage({ id: 'wamid-0', body: 'Hi' });
    await waService.handleRawMessage(hiGreeting);
    assert.equal(hiGreeting.replies.length, 1);
    assert.match(hiGreeting.replies[0], /1930/);
    assert.match(hiGreeting.replies[0], /1\. English/);
    assert.equal(store.users.get('+919876543210').preferredLanguage, null);
    assert.equal(aiCallCount, 0);

    // 2. Forwarded bank SMS before language selection is queued
    const msg1 = makeMockWaMessage({
      id: 'wamid-1',
      body: 'Rs 2500 debited from HDFC Bank via UPI UTR 432100001111 on 2026-12-29 10:15',
    });
    await waService.handleRawMessage(msg1);
    assert.equal(msg1.replies.length, 1);
    assert.match(msg1.replies[0], /1\. English/);
    assert.equal(aiCallCount, 0);

    // 3. Duplicate message ID is ignored
    await waService.handleRawMessage(msg1);
    assert.equal(msg1.replies.length, 1);

    // 4. Selecting English processes queued SMS automatically
    const msg2 = makeMockWaMessage({ id: 'wamid-2', body: '1' });
    await waService.handleRawMessage(msg2);
    assert.equal(aiCallCount, 1);
    assert.match(msg2.replies[0], /Language set to English/);

    // 5. Missing details -> AWAITING_CONFIRMATION
    const msg3 = makeMockWaMessage({
      id: 'wamid-3',
      body: 'My name is Ravi Kumar from Telangana. A fake KYC caller tricked me.',
    });
    await waService.handleRawMessage(msg3);
    assert.match(msg3.replies[0], /Reply YES to confirm and generate your report/);
    assert.equal(store.complaints[0].transaction.amountPaise, 250000);

    // 6. Confirm -> CONFIRMED
    const msg4 = makeMockWaMessage({ id: 'wamid-4', body: 'YES' });
    await waService.handleRawMessage(msg4);
    assert.match(msg4.replies[0], /FSOS-/);
    assert.equal(store.complaints[0].status, 'CONFIRMED');

    // 7. NEW & STATUS commands
    const msg5 = makeMockWaMessage({ id: 'wamid-5', body: 'NEW' });
    await waService.handleRawMessage(msg5);
    assert.equal(store.complaints.length, 2);

    const msg6 = makeMockWaMessage({ id: 'wamid-6', body: 'STATUS' });
    await waService.handleRawMessage(msg6);
    assert.match(msg6.replies[0], /CONFIRMED/);
    assert.match(msg6.replies[0], /COLLECTING/);
    assert.match(msg6.replies[0], /Reply with a complaint number/);

    // 8. Replying with list number after STATUS returns default pending processing message
    const msg7 = makeMockWaMessage({ id: 'wamid-7', body: '1' });
    await waService.handleRawMessage(msg7);
    assert.match(
      msg7.replies[0],
      /pending processing, updates will be shared through whatsapp message and mail/i
    );

    // 9. Replying with exact complaintRef directly returns the same default message
    const msg8 = makeMockWaMessage({ id: 'wamid-8', body: store.complaints[0].complaintRef });
    await waService.handleRawMessage(msg8);
    assert.match(
      msg8.replies[0],
      /pending processing, updates will be shared through whatsapp message and mail/i
    );
  });

  it('keeps two users completely isolated', async (t) => {
    const store = installInMemoryModels(t);
    const agentService = new AgentService({
      aiService: {
        isConfigured: () => true,
        async generateStructuredTurn({ preferredLanguage }) {
          return {
            language: preferredLanguage,
            intent: 'provide_details',
            updates: [],
            unknownFields: [],
            conflicts: [],
            nextQuestion: 'Noted.',
          };
        },
      },
    });
    const waService = new WhatsAppService({ config: TEST_CONFIG, agentService });

    await waService.handleRawMessage(
      makeMockWaMessage({ id: 'u1-1', from: '919876543210@c.us', contactNumber: '919876543210', body: '1' })
    );
    await waService.handleRawMessage(
      makeMockWaMessage({ id: 'u2-1', from: '919123456789@c.us', contactNumber: '919123456789', body: '4' })
    );

    assert.equal(store.users.get('+919876543210').preferredLanguage, 'en');
    assert.equal(store.users.get('+919123456789').preferredLanguage, 'hi');
    assert.equal(store.sessions.size, 2);
  });

  it('ignores non-allowlisted senders, @lid without phone, and unsupported attachments gracefully', async (t) => {
    installInMemoryModels(t);
    const agentService = new AgentService({
      aiService: { isConfigured: () => true, async generateStructuredTurn() { throw new Error('Should not be called'); } },
    });
    const waService = new WhatsAppService({ config: TEST_CONFIG, agentService });

    const nonAllowlisted = makeMockWaMessage({
      id: 'na-1',
      from: '919999999999@c.us',
      contactNumber: '919999999999',
      body: 'hello',
    });
    const res1 = await waService.handleRawMessage(nonAllowlisted);
    assert.equal(res1.reason, 'not_allowlisted');

    const lidUnresolved = makeMockWaMessage({
      id: 'lid-1',
      from: '123456789@lid',
      contactNumber: null,
      body: 'hello',
    });
    const res2 = await waService.handleRawMessage(lidUnresolved);
    assert.equal(res2.reason, 'unresolved_phone');

    const stickerBeforeLang = makeMockWaMessage({
      id: 'stk-1',
      hasMedia: true,
      type: 'sticker',
    });
    await waService.handleRawMessage(stickerBeforeLang);
    assert.match(stickerBeforeLang.replies[0], /1\. English/);
    assert.match(stickerBeforeLang.replies[0], /not supported/i);

    await waService.handleRawMessage(makeMockWaMessage({ id: 'lang-1', body: '1' }));

    const stickerAfterLang = makeMockWaMessage({
      id: 'stk-2',
      hasMedia: true,
      type: 'sticker',
    });
    await waService.handleRawMessage(stickerAfterLang);
    assert.match(stickerAfterLang.replies[0], /not supported/i);
  });

  it('preserves draft and sends safe retry message on AI outage', async (t) => {
    const store = installInMemoryModels(t);
    const agentService = new AgentService({
      aiService: {
        isConfigured: () => true,
        async generateStructuredTurn() {
          throw new AIProviderError('Service down', 'AI_REQUEST_FAILED');
        },
      },
    });
    const waService = new WhatsAppService({ config: TEST_CONFIG, agentService });

    await waService.handleRawMessage(makeMockWaMessage({ id: 'err-1', body: '1' }));
    const msg2 = makeMockWaMessage({ id: 'err-2', body: 'I lost Rs 5000' });
    await waService.handleRawMessage(msg2);

    assert.match(msg2.replies[0], /saved safely/i);
    assert.equal(store.complaints.length, 1);
  });

  it('stores inbound message in DB and skips AI in storeOnly mode', async (t) => {
    const store = installInMemoryModels(t);
    const agentService = new AgentService({ aiService: null, storeOnly: true });
    const waService = new WhatsAppService({ config: TEST_CONFIG, agentService });

    const msg = makeMockWaMessage({ id: 'store-1', body: 'Someone took Rs 5000 via UPI' });
    const result = await waService.handleRawMessage(msg);

    assert.equal(result.storedOnly, true);
    assert.equal(msg.replies.length, 0);
    assert.equal(store.users.size, 1);
    assert.equal(store.sessions.size, 1);
    assert.equal(store.messages.length, 1);
    assert.equal(store.messages[0].processingStatus, 'RECEIVED');
  });
});
