import crypto from 'node:crypto';
import { Message } from '../models/Message.js';
import { Complaint } from '../models/Complaint.js';
import { SUPPORTED_LANGUAGES, User } from '../models/User.js';
import {
  LANGUAGE_MENU_TEXT,
  SAFE_RETRY_BY_LANG,
} from '../prompts/fraudAgent.prompt.js';
import { AIProviderError } from './ai.service.js';
import {
  applyComplaintUpdates,
  confirmComplaint,
  createDraftComplaint,
  formatComplaintSummary,
  getActiveOrCreateDraft,
} from './complaint.service.js';
import {
  getOrCreateUserAndSession,
  parseLanguageSelection,
  updateSession,
} from './session.service.js';

const CONFIRMATION_WORDS = new Set([
  'yes',
  'y',
  'confirm',
  'confirmed',
  'ok',
  'okay',
  'correct',
  'submit',
  'haa',
  'ha',
  'avunu',
  'sari',
  'houdu',
]);

function isExplicitConfirmation(text) {
  if (typeof text !== 'string') return false;
  return CONFIRMATION_WORDS.has(text.trim().toLowerCase());
}

function isCommand(text, cmd) {
  if (typeof text !== 'string') return false;
  const normalized = text.trim().toLowerCase();
  return normalized === cmd || normalized === `/${cmd}`;
}

const GREETING_ONLY_RE = /^(hi|hii+|hello|hey|hai|namaste|vanakkam|namaskaram|start|menu)$/i;

function isGreetingOnly(text) {
  return typeof text === 'string' && GREETING_ONLY_RE.test(text.trim());
}

export class AgentService {
  /**
   * @param {{ aiService: import('./ai.service.js').AIService }} deps
   */
  constructor({ aiService }) {
    this.aiService = aiService;
  }

  /**
   * Process an inbound message for a verified, allowlisted user.
   *
   * @param {{
   *   userPhone: string,
   *   chatId: string,
   *   whatsappMessageId: string,
   *   text?: string,
   *   mediaType?: string|null,
   *   imageAttachment?: { mimeType: string, base64Data: string }|null,
   *   unsupportedAttachment?: boolean,
   *   messageTimestamp?: Date
   * }} input
   */
  async handleIncomingMessage(input) {
    const {
      userPhone,
      chatId,
      whatsappMessageId,
      text = '',
      mediaType = null,
      imageAttachment = null,
      unsupportedAttachment = false,
      messageTimestamp = new Date(),
    } = input;

    // 1. Deduplicate by WhatsApp message ID
    if (whatsappMessageId) {
      const existingMsg = await Message.findOne({ whatsappMessageId }).lean();
      if (existingMsg) {
        return { duplicate: true, replyText: null, outboundMessage: null };
      }
    }

    // 2. Ensure User & Session exist
    const { user, session } = await getOrCreateUserAndSession({ userPhone, chatId });

    // 3. Persist inbound message immediately
    const inboundMsg = await Message.create({
      whatsappMessageId: whatsappMessageId || undefined,
      userPhone,
      complaintId: session.activeComplaintId || null,
      direction: 'INBOUND',
      text: text || (imageAttachment ? '[Image attachment]' : ''),
      mediaType,
      messageTimestamp,
      processingStatus: 'PROCESSING',
      deliveryStatus: 'NOT_APPLICABLE',
    });

    let replyText = '';
    let activeComplaint = null;

    try {
      // Handle explicit RESET or LANGUAGE command to restart language selection
      if (isCommand(text, 'reset') || isCommand(text, 'language')) {
        user.preferredLanguage = null;
        await user.save();
        activeComplaint = await getActiveOrCreateDraft(session);
        await updateSession({
          userPhone,
          currentState: 'LANGUAGE_SELECTION',
          activeComplaintId: activeComplaint._id,
          pendingContext: null,
        });
        replyText = `Welcome to FraudSOS. Draft ${activeComplaint.complaintRef} is active.\n\n${LANGUAGE_MENU_TEXT}`;
        const outboundMessage = await this.#createOutboundMessage({
          userPhone,
          complaintId: activeComplaint._id,
          text: replyText,
        });
        await this.#markInboundProcessed(inboundMsg, activeComplaint._id);
        return { duplicate: false, replyText, outboundMessage, complaint: activeComplaint };
      }

      // Step 1 & 2: Language selection always runs first for any message until a language is chosen
      if (session.currentState === 'LANGUAGE_SELECTION' || !user.preferredLanguage) {
        activeComplaint = await getActiveOrCreateDraft(session);
        const selectedLang = parseLanguageSelection(text);

        if (!selectedLang) {
          // Preserve initial evidence/context while waiting for language selection
          const preserved = [session.pendingContext, text].filter(Boolean).join('\n').trim() || null;
          await updateSession({
            userPhone,
            currentState: 'LANGUAGE_SELECTION',
            activeComplaintId: activeComplaint._id,
            pendingContext: preserved,
          });

          const attachmentNote = unsupportedAttachment
            ? '\n(Note: That attachment type is not supported; please send text or a JPEG/PNG/WebP screenshot after selecting your language.)'
            : '';

          replyText = `We have received your message and created draft ${activeComplaint.complaintRef}.${attachmentNote}\n\n${LANGUAGE_MENU_TEXT}`;
          const outboundMessage = await this.#createOutboundMessage({
            userPhone,
            complaintId: activeComplaint._id,
            text: replyText,
          });
          await this.#markInboundProcessed(inboundMsg, activeComplaint._id);
          return { duplicate: false, replyText, outboundMessage, complaint: activeComplaint };
        }

        // Valid language selected
        user.preferredLanguage = selectedLang;
        await user.save();

        const pendingContext = session.pendingContext;
        await updateSession({
          userPhone,
          currentState: 'INCIDENT_COLLECTION',
          activeComplaintId: activeComplaint._id,
          pendingContext: null,
        });

        const langLabel = SUPPORTED_LANGUAGES[selectedLang];
        if (pendingContext && !isGreetingOnly(pendingContext)) {
          // Process preserved evidence immediately with AI
          const turnResult = await this.#runAITurn({
            user,
            sessionState: 'INCIDENT_COLLECTION',
            complaint: activeComplaint,
            latestUserText: pendingContext,
            imageAttachment: null,
          });
          replyText = `Language set to ${langLabel}.\n\n${turnResult.replyText}`;
        } else {
          replyText = `Language set to ${langLabel}. Please share the UPI/bank screenshot, SMS, or describe what happened.`;
        }

        const outboundMessage = await this.#createOutboundMessage({
          userPhone,
          complaintId: activeComplaint._id,
          text: replyText,
        });
        await this.#markInboundProcessed(inboundMsg, activeComplaint._id);
        return { duplicate: false, replyText, outboundMessage, complaint: activeComplaint };
      }

      // Handle unsupported attachments gracefully
      if (unsupportedAttachment) {
        replyText =
          'Sorry, that attachment type is not supported. Please send a text message or a JPEG/PNG/WebP screenshot of the transaction.';
        const outboundMessage = await this.#createOutboundMessage({
          userPhone,
          complaintId: session.activeComplaintId,
          text: replyText,
        });
        await this.#markInboundProcessed(inboundMsg, session.activeComplaintId);
        return { duplicate: false, replyText, outboundMessage };
      }

      // Handle explicit STATUS command
      if (isCommand(text, 'status')) {
        const complaints = await Complaint.find({ userPhone })
          .sort({ createdAt: -1 })
          .limit(5)
          .lean();

        if (complaints.length === 0) {
          replyText = 'You do not have any complaint drafts yet. Send details of the incident or type NEW to start a complaint.';
        } else {
          const lines = complaints.map(
            (c, idx) => `${idx + 1}. ${c.complaintRef} — Status: ${c.status}`
          );
          replyText = `Your recent FraudSOS complaints:\n${lines.join('\n')}\n\nType NEW to start a separate complaint.`;
        }
        const outboundMessage = await this.#createOutboundMessage({
          userPhone,
          complaintId: session.activeComplaintId,
          text: replyText,
        });
        await this.#markInboundProcessed(inboundMsg, session.activeComplaintId);
        return { duplicate: false, replyText, outboundMessage };
      }

      // Handle explicit NEW command
      if (isCommand(text, 'new')) {
        activeComplaint = await createDraftComplaint(userPhone);
        const nextState = user.preferredLanguage ? 'INCIDENT_COLLECTION' : 'LANGUAGE_SELECTION';
        await updateSession({
          userPhone,
          currentState: nextState,
          activeComplaintId: activeComplaint._id,
          pendingContext: null,
        });

        replyText = user.preferredLanguage
          ? `Started a new complaint draft (${activeComplaint.complaintRef}). Please describe what happened or share the transaction SMS/screenshot.`
          : `Started a new complaint draft (${activeComplaint.complaintRef}).\n\n${LANGUAGE_MENU_TEXT}`;

        const outboundMessage = await this.#createOutboundMessage({
          userPhone,
          complaintId: activeComplaint._id,
          text: replyText,
        });
        await this.#markInboundProcessed(inboundMsg, activeComplaint._id);
        return { duplicate: false, replyText, outboundMessage, complaint: activeComplaint };
      }

      // If previous complaint was COMPLETED, start a fresh draft unless user asked STATUS
      if (session.currentState === 'COMPLETED') {
        activeComplaint = await createDraftComplaint(userPhone);
        await updateSession({
          userPhone,
          currentState: 'INCIDENT_COLLECTION',
          activeComplaintId: activeComplaint._id,
        });
      } else {
        activeComplaint = await getActiveOrCreateDraft(session);
        if (!session.activeComplaintId || String(session.activeComplaintId) !== String(activeComplaint._id)) {
          await updateSession({
            userPhone,
            currentState: session.currentState,
            activeComplaintId: activeComplaint._id,
          });
        }
      }

      // Step 6: Handle AWAITING_CONFIRMATION
      if (session.currentState === 'AWAITING_CONFIRMATION' && isExplicitConfirmation(text)) {
        await confirmComplaint(activeComplaint);
        await updateSession({
          userPhone,
          currentState: 'COMPLETED',
          activeComplaintId: activeComplaint._id,
        });

        replyText = [
          `Your FraudSOS draft is now CONFIRMED (internal draft only; not an official police or bank filing).`,
          `Reference: ${activeComplaint.complaintRef}`,
          ``,
          `Next steps:`,
          `1. Call 1930 immediately if you have not already done so.`,
          `2. File your official report at https://cybercrime.gov.in with these details.`,
          `3. Notify your bank's fraud/dispute desk.`,
          ``,
          `Type NEW anytime to start another complaint.`,
        ].join('\n');

        const outboundMessage = await this.#createOutboundMessage({
          userPhone,
          complaintId: activeComplaint._id,
          text: replyText,
        });
        await this.#markInboundProcessed(inboundMsg, activeComplaint._id);
        return { duplicate: false, replyText, outboundMessage, complaint: activeComplaint };
      }

      // Handle image when vision model is unavailable
      if (imageAttachment && !this.aiService.visionModel) {
        replyText =
          'We received your screenshot, but automatic image reading is not configured right now. Please type the transaction amount, bank name, date/time, UTR/Transaction ID, and what happened.';
        const outboundMessage = await this.#createOutboundMessage({
          userPhone,
          complaintId: activeComplaint._id,
          text: replyText,
        });
        await this.#markInboundProcessed(inboundMsg, activeComplaint._id);
        return { duplicate: false, replyText, outboundMessage, complaint: activeComplaint };
      }

      // Step 3-5: Run AI turn for extraction / missing details / corrections
      const turnResult = await this.#runAITurn({
        user,
        sessionState: session.currentState,
        complaint: activeComplaint,
        latestUserText: text,
        imageAttachment,
      });

      replyText = turnResult.replyText;

      const outboundMessage = await this.#createOutboundMessage({
        userPhone,
        complaintId: activeComplaint._id,
        text: replyText,
      });
      await this.#markInboundProcessed(inboundMsg, activeComplaint._id);
      return { duplicate: false, replyText, outboundMessage, complaint: activeComplaint };
    } catch (err) {
      inboundMsg.processingStatus = 'FAILED';
      await inboundMsg.save();
      throw err;
    }
  }

  async #runAITurn({ user, sessionState, complaint, latestUserText, imageAttachment }) {
    const recentMessages = await Message.find({ userPhone: user._id })
      .sort({ createdAt: -1 })
      .limit(10)
      .lean();

    let aiResult;
    try {
      aiResult = await this.aiService.generateTurn({
        preferredLanguage: user.preferredLanguage,
        currentState: sessionState,
        complaintDraft: complaint.toObject(),
        recentMessages: recentMessages.reverse(),
        latestUserText,
        imageAttachment,
      });
    } catch (err) {
      if (err instanceof AIProviderError) {
        console.error(`[Agent] AI turn failed (${err.code}): ${err.message}`);
        const lang = user.preferredLanguage || 'en';
        return { replyText: SAFE_RETRY_BY_LANG[lang] || SAFE_RETRY_BY_LANG.en };
      }
      throw err;
    }

    await applyComplaintUpdates(complaint, aiResult.fieldUpdates, aiResult.provenance);

    // Code-enforced state transitions (never blindly trust COMPLETED from LLM)
    let nextState = aiResult.suggestedNextState;
    if (nextState === 'COMPLETED') {
      nextState = 'AWAITING_CONFIRMATION';
    }

    if (nextState === 'AWAITING_CONFIRMATION' || (complaint.missingFields.length === 0 && complaint.incidentDescription)) {
      nextState = 'AWAITING_CONFIRMATION';
      if (complaint.status !== 'CONFIRMED') {
        complaint.status = 'AWAITING_CONFIRMATION';
        await complaint.save();
      }
    } else if (sessionState === 'AWAITING_CONFIRMATION') {
      nextState = 'AWAITING_CONFIRMATION';
    } else {
      nextState = complaint.incidentDescription ? 'MISSING_DETAILS' : 'INCIDENT_COLLECTION';
    }

    await updateSession({
      userPhone: user._id,
      currentState: nextState,
      activeComplaintId: complaint._id,
    });

    let replyText = aiResult.reply;
    if (nextState === 'AWAITING_CONFIRMATION') {
      replyText = `${aiResult.reply}\n\n${formatComplaintSummary(complaint)}\n\nReply YES or CONFIRM if these details are accurate, or tell me what needs to be corrected.`;
    }

    return { replyText };
  }

  async #createOutboundMessage({ userPhone, complaintId, text }) {
    return Message.create({
      outboundMessageId: crypto.randomUUID(),
      userPhone,
      complaintId: complaintId || null,
      direction: 'OUTBOUND',
      text,
      mediaType: null,
      messageTimestamp: new Date(),
      processingStatus: 'PROCESSED',
      deliveryStatus: 'PENDING',
      deliveryAttempts: 0,
    });
  }

  async #markInboundProcessed(inboundMsg, complaintId) {
    inboundMsg.processingStatus = 'PROCESSED';
    inboundMsg.complaintId = complaintId || null;
    await inboundMsg.save();
  }
}
