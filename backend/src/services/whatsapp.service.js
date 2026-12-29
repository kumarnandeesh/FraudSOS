import pkg from 'whatsapp-web.js';
import qrcode from 'qrcode-terminal';
import { normalizePhoneNumber, redactPhone } from '../utils/phone.js';
import { UserMessageQueue } from '../utils/messageQueue.js';
import { Message } from '../models/Message.js';

const { Client, LocalAuth } = pkg;

const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export class WhatsAppService {
  /**
   * @param {{
   *   config: ReturnType<import('../config/env.js').loadConfig>,
   *   agentService: import('./agent.service.js').AgentService,
   *   clientFactory?: (opts: object) => object
   * }} deps
   */
  constructor({ config, agentService, clientFactory = null }) {
    this.config = config;
    this.agentService = agentService;
    this.clientFactory = clientFactory;
    this.queue = new UserMessageQueue();
    this.client = null;
    this.state = {
      initialized: false,
      authenticated: false,
      ready: false,
      lastDisconnectReason: null,
      lastAuthFailure: null,
    };
  }

  /**
   * Initialize and start a single WhatsApp Web client instance.
   */
  async start() {
    if (this.client) {
      return;
    }

    const clientOptions = {
      authStrategy: new LocalAuth({
        clientId: this.config.whatsapp.clientId,
        dataPath: this.config.whatsapp.authPath,
      }),
      puppeteer: {
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox'],
      },
    };

    this.client = this.clientFactory
      ? this.clientFactory(clientOptions)
      : new Client(clientOptions);

    this.state.initialized = true;

    this.client.on('qr', (qr) => {
      console.log('\n[WhatsApp] Scan this QR code with WhatsApp > Linked Devices > Link a Device:');
      qrcode.generate(qr, { small: true });
    });

    this.client.on('authenticated', () => {
      this.state.authenticated = true;
      this.state.lastAuthFailure = null;
      console.log('[WhatsApp] Authenticated.');
    });

    this.client.on('ready', () => {
      this.state.ready = true;
      this.state.lastDisconnectReason = null;
      console.log('[WhatsApp] Client is ready to receive messages.');
    });

    this.client.on('auth_failure', (message) => {
      this.state.authenticated = false;
      this.state.ready = false;
      this.state.lastAuthFailure = String(message || 'Authentication failed');
      console.error('[WhatsApp] Auth failure:', this.state.lastAuthFailure);
    });

    this.client.on('disconnected', (reason) => {
      this.state.ready = false;
      this.state.lastDisconnectReason = String(reason || 'Disconnected');
      console.warn('[WhatsApp] Disconnected:', this.state.lastDisconnectReason);
    });

    this.client.on('message', (msg) => {
      this.handleRawMessage(msg).catch((err) => {
        console.error('[WhatsApp] Unhandled message error:', err.message);
      });
    });

    await this.client.initialize();
  }

  /**
   * Handle an incoming whatsapp-web.js Message object.
   * Exposed as a method for direct unit/integration testing with mocked messages.
   *
   * @param {object} msg
   */
  async handleRawMessage(msg) {
    if (!msg || msg.fromMe || msg.isStatus || msg.from === 'status@broadcast') {
      return { ignored: true, reason: 'non_inbound_or_status' };
    }

    if (
      typeof msg.from !== 'string' ||
      msg.from.endsWith('@g.us') ||
      msg.from.endsWith('@broadcast')
    ) {
      return { ignored: true, reason: 'group_or_broadcast' };
    }

    // Resolve actual E.164 phone number through WhatsApp contact API
    const userPhone = await this.resolveSenderPhone(msg);
    if (!userPhone) {
      console.warn(
        `[WhatsApp] Could not resolve E.164 phone for chat ${redactPhone(msg.from)}; stopping safely.`
      );
      return { ignored: true, reason: 'unresolved_phone' };
    }

    // Enforce demo allowlist before any AI or persistence work
    if (
      this.config.demoMode &&
      !this.config.whatsapp.allowedNumbers.includes(userPhone)
    ) {
      console.warn(`[WhatsApp] Ignored non-allowlisted sender ${redactPhone(userPhone)}.`);
      return { ignored: true, reason: 'not_allowlisted' };
    }

    const chatId = msg.from;
    const whatsappMessageId = msg.id?._serialized || msg.id?.id || null;

    return this.queue.enqueue(userPhone, async () => {
      let imageAttachment = null;
      let unsupportedAttachment = false;
      let mediaType = null;

      if (msg.hasMedia) {
        if (msg.type === 'image') {
          const media = await msg.downloadMedia();
          if (media && ALLOWED_IMAGE_MIMES.has(media.mimetype)) {
            const byteSize = Buffer.byteLength(media.data || '', 'base64');
            if (byteSize <= this.config.maxMediaBytes) {
              imageAttachment = {
                mimeType: media.mimetype,
                base64Data: media.data,
              };
              mediaType = media.mimetype;
            } else {
              unsupportedAttachment = true;
              mediaType = `${media.mimetype} (oversized)`;
            }
          } else {
            unsupportedAttachment = true;
            mediaType = media?.mimetype || msg.type;
          }
        } else {
          unsupportedAttachment = true;
          mediaType = msg.type || 'unknown_media';
        }
      } else if (msg.type && msg.type !== 'chat' && msg.type !== 'image') {
        unsupportedAttachment = true;
        mediaType = msg.type;
      }

      const result = await this.agentService.handleIncomingMessage({
        userPhone,
        chatId,
        whatsappMessageId,
        text: msg.body || '',
        mediaType,
        imageAttachment,
        unsupportedAttachment,
        messageTimestamp: msg.timestamp ? new Date(msg.timestamp * 1000) : new Date(),
      });

      if (result.duplicate || !result.replyText || !result.outboundMessage) {
        return result;
      }

      await this.sendReplyWithRetry(msg, result.replyText, result.outboundMessage);
      return result;
    });
  }

  /**
   * Resolve sender phone number using msg.getContact().
   * Never assumes msg.from is a phone number when it may be a linked ID (@lid).
   *
   * @param {object} msg
   * @returns {Promise<string|null>}
   */
  async resolveSenderPhone(msg) {
    try {
      const contact = typeof msg.getContact === 'function' ? await msg.getContact() : null;
      if (contact?.number) {
        const normalized = normalizePhoneNumber(contact.number);
        if (normalized) return normalized;
      }
      if (contact?.id?.server === 'c.us' && contact.id.user) {
        const normalized = normalizePhoneNumber(contact.id.user);
        if (normalized) return normalized;
      }
    } catch {
      return null;
    }

    // Fallback only if msg.from is explicitly a @c.us JID (never @lid)
    if (typeof msg.from === 'string' && msg.from.endsWith('@c.us')) {
      return normalizePhoneNumber(msg.from);
    }

    return null;
  }

  /**
   * Send reply via msg.reply() with bounded retry and delivery tracking.
   * Avoids duplicate outbound replies if already marked SENT.
   *
   * @param {object} msg
   * @param {string} replyText
   * @param {import('mongoose').Document} outboundMessage
   */
  async sendReplyWithRetry(msg, replyText, outboundMessage, maxAttempts = 2) {
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (outboundMessage.deliveryStatus === 'SENT') {
        return;
      }

      outboundMessage.deliveryAttempts += 1;
      try {
        await Promise.race([
          msg.reply(replyText),
          new Promise((_, reject) =>
            setTimeout(() => reject(new Error('WhatsApp reply timed out')), 15000)
          ),
        ]);
        outboundMessage.deliveryStatus = 'SENT';
        outboundMessage.deliveryError = null;
        await outboundMessage.save();
        return;
      } catch (err) {
        outboundMessage.deliveryStatus = 'FAILED';
        outboundMessage.deliveryError = String(err.message || 'Send failed').slice(0, 500);
        await outboundMessage.save();
      }
    }
  }

  /**
   * Return safe connection readiness metadata (no QR or credentials).
   */
  getStatus() {
    return {
      initialized: this.state.initialized,
      authenticated: this.state.authenticated,
      ready: this.state.ready,
      lastDisconnectReason: this.state.lastDisconnectReason,
      lastAuthFailure: this.state.lastAuthFailure,
      demoMode: this.config.demoMode,
      allowlistCount: this.config.whatsapp.allowedNumbers.length,
    };
  }

  isReady() {
    return Boolean(this.state.ready);
  }

  async shutdown() {
    if (this.client && typeof this.client.destroy === 'function') {
      await this.client.destroy();
      this.client = null;
      this.state.ready = false;
    }
  }
}
