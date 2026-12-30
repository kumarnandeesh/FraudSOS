import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config/env.js';
import { isValidE164, normalizePhoneNumber, redactPhone } from '../src/utils/phone.js';
import { redactSensitiveText } from '../src/utils/redact.js';
import { UserMessageQueue } from '../src/utils/messageQueue.js';

const VALID_ENV = {
  PORT: '5000',
  NODE_ENV: 'test',
  MONGODB_URI: 'mongodb+srv://user:pass@cluster.example.mongodb.net/fraudsos',
  GROQ_API_KEY: 'gsk_test_placeholder_key',
  GROQ_OCR_MODEL: 'qwen/qwen3.8-27b',
  GROQ_STT_MODEL: 'whisper-large-v3',
  GROQ_AGENT_MODEL: 'openai/gpt-oss-120b',
  API_ADMIN_TOKEN: 'test-admin-token-at-least-16-chars',
  WHATSAPP_ALLOWED_NUMBERS: '+919876543210,+919123456789',
  DEMO_MODE: 'true',
};

describe('Configuration validation', () => {
  it('loads a valid multimodal configuration', () => {
    const cfg = loadConfig(VALID_ENV);
    assert.equal(cfg.port, 5000);
    assert.equal(cfg.demoMode, true);
    assert.equal(cfg.ai.ocrModel, 'qwen/qwen3.8-27b');
    assert.equal(cfg.ai.sttModel, 'whisper-large-v3');
    assert.equal(cfg.ai.agentModel, 'openai/gpt-oss-120b');
    assert.equal(cfg.ai.agentFallbackModel, null);
    assert.deepEqual(cfg.whatsapp.allowedNumbers, ['+919876543210', '+919123456789']);
  });

  it('reports degraded warning (does not crash) when GROQ_API_KEY is missing', () => {
    const cfg = loadConfig({ ...VALID_ENV, GROQ_API_KEY: '' });
    assert.equal(cfg.ai.hasApiKey, false);
    assert.ok(cfg.warnings.some((w) => w.includes('GROQ_API_KEY is not set')));
  });

  it('fails closed in DEMO_MODE when WHATSAPP_ALLOWED_NUMBERS is empty', () => {
    assert.throws(
      () => loadConfig({ ...VALID_ENV, WHATSAPP_ALLOWED_NUMBERS: '' }),
      /DEMO_MODE=true requires a non-empty WHATSAPP_ALLOWED_NUMBERS/
    );
  });

  it('fails with actionable errors when required vars are missing', () => {
    assert.throws(
      () => loadConfig({ DEMO_MODE: 'true' }),
      (err) => {
        assert.equal(err.code, 'CONFIG_VALIDATION_ERROR');
        assert.match(err.message, /MONGODB_URI is required/);
        assert.match(err.message, /API_ADMIN_TOKEN is required/);
        return true;
      }
    );
  });

  it('rejects invalid E.164 numbers in allowlist', () => {
    assert.throws(
      () => loadConfig({ ...VALID_ENV, WHATSAPP_ALLOWED_NUMBERS: 'not-a-number' }),
      /WHATSAPP_ALLOWED_NUMBERS contains invalid phone number/
    );
  });
});

describe('Phone utilities', () => {
  it('normalizes valid E.164 and @c.us numbers', () => {
    assert.equal(normalizePhoneNumber('+919876543210'), '+919876543210');
    assert.equal(normalizePhoneNumber('919876543210@c.us'), '+919876543210');
    assert.equal(isValidE164('+919876543210'), true);
    assert.equal(isValidE164('919876543210'), false);
  });

  it('rejects linked IDs, groups, and broadcasts', () => {
    assert.equal(normalizePhoneNumber('1234567890@lid'), null);
    assert.equal(normalizePhoneNumber('1234567890@g.us'), null);
    assert.equal(normalizePhoneNumber('status@broadcast'), null);
  });

  it('redacts phone numbers for logs', () => {
    assert.equal(redactPhone('+919876543210'), '+91***3210');
  });
});

describe('Sensitive text redaction', () => {
  it('redacts OTPs, PINs, and long account/card numbers', () => {
    const input = 'My OTP: 482910 and account 1234567890123456 and PIN=1234';
    const redacted = redactSensitiveText(input);
    assert.doesNotMatch(redacted, /482910/);
    assert.doesNotMatch(redacted, /123456789012/);
    assert.match(redacted, /XXXX3456/);
    assert.match(redacted, /OTP: \[REDACTED\]/i);
  });
});

describe('UserMessageQueue', () => {
  it('serializes tasks for the same user and isolates errors', async () => {
    const queue = new UserMessageQueue();
    const order = [];

    const p1 = queue.enqueue('+919876543210', async () => {
      await new Promise((r) => setTimeout(r, 20));
      order.push('first');
    });
    const p2 = queue.enqueue('+919876543210', async () => {
      throw new Error('boom');
    });
    const p3 = queue.enqueue('+919876543210', async () => {
      order.push('third');
    });

    await p1;
    await assert.rejects(p2, /boom/);
    await p3;

    assert.deepEqual(order, ['first', 'third']);
  });
});
