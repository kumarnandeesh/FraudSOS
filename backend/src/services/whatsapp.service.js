import pkg from 'whatsapp-web.js';
import qrcode from 'qrcode-terminal';
import { normalizePhoneNumber, redactPhone } from '../utils/phone.js';
import { UserMessageQueue } from '../utils/messageQueue.js';
import {
  baseMimeType,
  decodeBase64Strict,
  validateAudioBuffer,
  validateImageBuffer,
} from '../utils/media.js';

const { Client, LocalAuth, MessageMedia } = pkg;

const MAX_MSGS_PER_SENDER_PER_MIN = 20;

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
    this.rateBuckets = new Map(); // userPhone -> timestamp[]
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
   * Simple per-sender sliding-window rate limiter.
   */
  #isRateLimited(userPhone) {
    const now = Date.now();
    const windowMs = 60_000;
    const recent = (this.rateBuckets.get(userPhone) || []).filter((ts) => now - ts < windowMs);
    if (recent.length >= MAX_MSGS_PER_SENDER_PER_MIN) {
      this.rateBuckets.set(userPhone, recent);
      return true;
    }
    recent.push(now);
    this.rateBuckets.set(userPhone, recent);
    return false;
  }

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
   * Handle an incoming whatsapp-web.js Message object (text, image, audio/ptt).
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

    const userPhone = await this.resolveSenderPhone(msg);
    if (!userPhone) {
      console.warn(
        `[WhatsApp] Could not resolve E.164 phone for chat ${redactPhone(msg.from)}; stopping safely.`
      );
      return { ignored: true, reason: 'unresolved_phone' };
    }

    if (
      this.config.demoMode &&
      !this.config.whatsapp.allowedNumbers.includes(userPhone)
    ) {
      console.warn(`[WhatsApp] Ignored non-allowlisted sender ${redactPhone(userPhone)}.`);
      return { ignored: true, reason: 'not_allowlisted' };
    }

    if (this.#isRateLimited(userPhone)) {
      console.warn(`[WhatsApp] Rate-limited sender ${redactPhone(userPhone)}.`);
      return { ignored: true, reason: 'rate_limited' };
    }

    const chatId = msg.from;
    const whatsappMessageId = msg.id?._serialized || msg.id?.id || null;
    const maxImageBytes = this.config.maxImageBytes ?? this.config.maxMediaBytes ?? 2 * 1024 * 1024;
    const maxAudioBytes = this.config.maxAudioBytes ?? 10 * 1024 * 1024;

    return this.queue.enqueue(userPhone, async () => {
      let imageAttachment = null;
      let audioAttachment = null;
      let unsupportedAttachment = false;
      let mediaErrorMessage = null;
      let mediaType = null;

      if (msg.hasMedia) {
        const msgType = msg.type;
        if (msgType === 'image') {
          const media = await msg.downloadMedia();
          const buf = decodeBase64Strict(media?.data);
          const check = validateImageBuffer(buf, media?.mimetype, maxImageBytes);
          if (check.valid) {
            imageAttachment = { mimeType: check.mimeType, buffer: buf };
            mediaType = check.mimeType;
          } else {
            unsupportedAttachment = true;
            mediaErrorMessage = check.message;
            mediaType = `${baseMimeType(media?.mimetype) || 'image'} (${check.reason})`;
          }
        } else if (msgType === 'ptt' || msgType === 'audio') {
          const media = await msg.downloadMedia();
          const buf = decodeBase64Strict(media?.data);
          const check = validateAudioBuffer(buf, media?.mimetype, maxAudioBytes);
          if (check.valid) {
            audioAttachment = { mimeType: check.mimeType, buffer: buf };
            mediaType = check.mimeType;
          } else {
            unsupportedAttachment = true;
            mediaErrorMessage = check.message;
            mediaType = `${baseMimeType(media?.mimetype) || msgType} (${check.reason})`;
          }
        } else {
          unsupportedAttachment = true;
          mediaType = msgType || 'unknown_media';
        }
      } else if (msg.type && msg.type !== 'chat' && msg.type !== 'image' && msg.type !== 'ptt' && msg.type !== 'audio') {
        unsupportedAttachment = true;
        mediaType = msg.type;
      }

      const result = await this.agentService.handleIncomingMessage({
        userPhone,
        chatId,
        whatsappMessageId,
        text: msg.body || '',
        messageType: msg.type || 'chat',
        mediaType,
        imageAttachment,
        audioAttachment,
        unsupportedAttachment,
        mediaErrorMessage,
        messageTimestamp: msg.timestamp ? new Date(msg.timestamp * 1000) : new Date(),
      });

      if (result.duplicate || !result.replyText || !result.outboundMessage) {
        return result;
      }

      await this.sendReplyWithRetry(msg, result.replyText, result.outboundMessage, result.pdfAttachment);
      return result;
    });
  }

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

    if (typeof msg.from === 'string' && msg.from.endsWith('@c.us')) {
      return normalizePhoneNumber(msg.from);
    }

    return null;
  }

  async sendReplyWithRetry(msg, replyText, outboundMessage, pdfAttachment = null, maxAttempts = 2) {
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

        if (pdfAttachment?.buffer && this.client?.sendMessage) {
          const media = new MessageMedia(
            pdfAttachment.mimeType || 'application/pdf',
            pdfAttachment.buffer.toString('base64'),
            pdfAttachment.fileName || 'fraudsos-draft.pdf'
          );
          await this.client.sendMessage(msg.from, media, {
            caption: `FraudSOS Draft PDF (${pdfAttachment.fileName})`,
          });
        }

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
