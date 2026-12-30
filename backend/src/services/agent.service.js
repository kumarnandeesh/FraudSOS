import crypto from 'node:crypto';
import { Message } from '../models/Message.js';
import { Complaint } from '../models/Complaint.js';
import { SUPPORTED_LANGUAGES } from '../models/User.js';
import {
  LANGUAGE_MENU_TEXT,
  SAFE_RETRY_BY_LANG,
  UNSUPPORTED_MEDIA_BY_LANG,
  URGENT_ADVISORY_BY_LANG,
  formatMissingFieldsList,
} from '../prompts/fraudAgent.prompt.js';
import { AIProviderError } from './ai.service.js';
import {
  appendEvidenceMetadata,
  applyStructuredAgentUpdates,
  buildSafeDraftSnapshot,
  computeMissingFields,
  confirmComplaint,
  createDraftComplaint,
  formatComplaintSummary,
  getActiveOrCreateDraft,
  isFinalizedStatus,
} from './complaint.service.js';
import {
  getOrCreateUserAndSession,
  parseLanguageSelection,
  updateSession,
} from './session.service.js';
import { redactSensitiveText } from '../utils/redact.js';

const CONFIRMATION_WORDS = new Set([
  'yes',
  'y',
  'confirm',
  'confirmed',
  'submit',
  'correct',
  'haa',
  'ha',
  'avunu',
  'sari',
  'houdu',
]);

const CANCEL_WORDS = new Set(['cancel', 'abort', 'stop']);

const GREETING_ONLY_RE = /^(hi|hii+|hello|hey|hai|namaste|vanakkam|namaskaram|start|menu)$/i;
const COMPLAINT_REF_RE = /^FSOS-\d{8}-[A-Z0-9]{6}$/i;
const LIST_INDEX_RE = /^[1-5]$/;
const STATUS_LIST_HEADER = 'Your recent FraudSOS complaints:';
const COMPLAINT_UPDATE_MESSAGE =
  'pending processing, updates will be shared through whatsapp message and mail';

function isExplicitConfirmation(text) {
  if (typeof text !== 'string') return false;
  return CONFIRMATION_WORDS.has(text.trim().toLowerCase());
}

function isExplicitCancel(text) {
  if (typeof text !== 'string') return false;
  return CANCEL_WORDS.has(text.trim().toLowerCase());
}

function isCommand(text, cmd) {
  if (typeof text !== 'string') return false;
  const normalized = text.trim().toLowerCase();
  return normalized === cmd || normalized === `/${cmd}`;
}

const POST_COMPLETION_ACK_RE =
  /^(hi|hii+|hello|hey|hai|thanks|thank\s+you|thx|ok|okay|done|great|bye|goodbye|namaste|vanakkam|namaskaram)$/i;

function isGreetingOnly(text) {
  return typeof text === 'string' && GREETING_ONLY_RE.test(text.trim());
}

function isPostCompletionAck(text) {
  return typeof text === 'string' && POST_COMPLETION_ACK_RE.test(text.trim());
}

function makeEvidenceId() {
  return `EV-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

export class AgentService {
  /**
   * @param {{
   *   aiService?: import('./ai.service.js').AIService|null,
   *   ocrService?: import('./ocr.service.js').OCRService|null,
   *   transcriptionService?: import('./transcription.service.js').TranscriptionService|null,
   *   pdfService?: import('./pdf.service.js').PDFService|null,
   *   storeOnly?: boolean
   * }} deps
   */
  constructor({
    aiService = null,
    ocrService = null,
    transcriptionService = null,
    pdfService = null,
    storeOnly = false,
  } = {}) {
    this.aiService = aiService;
    this.ocrService = ocrService;
    this.transcriptionService = transcriptionService;
    this.pdfService = pdfService;
    this.storeOnly = storeOnly;
  }

  /**
   * Process an inbound multimodal WhatsApp message (text, image+caption, or voice/audio).
   */
  async handleIncomingMessage(input) {
    const {
      userPhone,
      chatId,
      whatsappMessageId,
      text = '',
      mediaType = null,
      messageType = 'text',
      imageAttachment = null,
      audioAttachment = null,
      unsupportedAttachment = false,
      mediaErrorMessage = null,
      messageTimestamp = new Date(),
    } = input;

    // 1. Deduplicate by provider message ID
    if (whatsappMessageId) {
      const existingMsg = await Message.findOne({ whatsappMessageId }).lean();
      if (existingMsg) {
        return { duplicate: true, replyText: null, outboundMessage: null, pdfAttachment: null };
      }
    }

    // 2. Ensure User & Session exist
    const { user, session } = await getOrCreateUserAndSession({ userPhone, chatId });

    // 3. Persist pending inbound message record BEFORE expensive OCR/STT/AI calls
    const hasMediaPayload = Boolean(imageAttachment || audioAttachment);
    const evidenceId = hasMediaPayload || (text && !isGreetingOnly(text)) ? makeEvidenceId() : null;
    const sanitizedCaption = redactSensitiveText(text || '');

    const inboundMsg = await Message.create({
      whatsappMessageId: whatsappMessageId || undefined,
      sourceMessageId: whatsappMessageId || null,
      userPhone,
      complaintId: session.activeComplaintId || null,
      direction: 'INBOUND',
      messageType: unsupportedAttachment
        ? 'unsupported'
        : imageAttachment
          ? 'image'
          : audioAttachment
            ? messageType === 'ptt'
              ? 'ptt'
              : 'audio'
            : 'text',
      text: sanitizedCaption || (imageAttachment ? '[Image attachment]' : audioAttachment ? '[Voice note]' : ''),
      mediaType,
      evidenceId,
      provenance: imageAttachment
        ? 'IMAGE_OCR'
        : audioAttachment
          ? 'AUDIO_TRANSCRIPT'
          : 'USER_TEXT',
      extractionStatus: hasMediaPayload ? 'PENDING' : 'NOT_REQUIRED',
      messageTimestamp,
      processingStatus: this.storeOnly ? 'RECEIVED' : 'PROCESSING',
      deliveryStatus: 'NOT_APPLICABLE',
    });

    console.log(
      `[Inbound Message] id=${inboundMsg._id} phone=${userPhone} type=${inboundMsg.messageType} whatsappMsgId=${whatsappMessageId || 'n/a'} text=${JSON.stringify(inboundMsg.text)}`
    );

    if (this.storeOnly) {
      return {
        duplicate: false,
        storedOnly: true,
        inboundMessage: inboundMsg,
        replyText: null,
        outboundMessage: null,
        pdfAttachment: null,
      };
    }

    let replyText = '';
    let pdfAttachment = null;
    let activeComplaint = null;

    try {
      // Handle explicit RESET command — ends current complaint cycle completely and starts fresh
      if (isCommand(text, 'reset')) {
        user.preferredLanguage = null;
        await user.save();
        this.#clearSessionContext(session);
        session.currentState = 'LANGUAGE_SELECTION';
        session.safetyGuidanceSent = true;
        session.version = (session.version || 0) + 1;
        session.lastActivityAt = new Date();
        await session.save();

        const guidance = URGENT_ADVISORY_BY_LANG.en;
        replyText = `${guidance}\n\nWelcome to FraudSOS. Your session has been reset to start a new complaint.\n\n${LANGUAGE_MENU_TEXT}`;
        return this.#finish(inboundMsg, userPhone, null, replyText, null);
      }

      // Handle explicit LANGUAGE command — change language without discarding active draft
      if (isCommand(text, 'language')) {
        user.preferredLanguage = null;
        await user.save();
        activeComplaint = await getActiveOrCreateDraft(session, null);
        session.currentState = 'LANGUAGE_SELECTION';
        session.activeComplaintId = activeComplaint._id;
        session.version = (session.version || 0) + 1;
        session.lastActivityAt = new Date();
        await session.save();

        replyText = `Draft ${activeComplaint.complaintRef} is active.\n\n${LANGUAGE_MENU_TEXT}`;
        return this.#finish(inboundMsg, userPhone, activeComplaint._id, replyText, activeComplaint);
      }

      // Normalize media (OCR / STT) early so even pre-language evidence is preserved without asking to resend
      let normalizedInputText = sanitizedCaption;
      let originalTranscript = null;
      let detectedLanguage = user.preferredLanguage || null;
      let extractionStatus = hasMediaPayload ? 'PENDING' : 'EXTRACTED';
      let uncertain = false;
      let mediaNotice = null;

      if (imageAttachment && this.ocrService) {
        const buffer =
          Buffer.isBuffer(imageAttachment.buffer)
            ? imageAttachment.buffer
            : Buffer.from(imageAttachment.base64Data || '', 'base64');
        const ocrResult = await this.ocrService.extractText({
          buffer,
          declaredMime: imageAttachment.mimeType,
        });
        extractionStatus = ocrResult.extractionStatus;
        uncertain = Boolean(ocrResult.uncertain);

        if (ocrResult.ok) {
          originalTranscript = ocrResult.text;
          normalizedInputText = [
            sanitizedCaption ? `Caption: ${sanitizedCaption}` : null,
            `Screenshot OCR:\n${ocrResult.text}`,
          ]
            .filter(Boolean)
            .join('\n\n');
          if (ocrResult.uncertain) {
            mediaNotice =
              'Note: Some text in your screenshot appeared unclear. Please verify the extracted amount and transaction ID when summarized.';
          }
        } else {
          inboundMsg.extractionError = ocrResult.errorMessage || ocrResult.errorCode || 'OCR failed';
          mediaNotice =
            ocrResult.extractionStatus === 'PROVIDER_UNAVAILABLE'
              ? 'Automatic image reading is temporarily unavailable (AI key not configured). Please type the transaction details.'
              : 'Could not clearly read text from the screenshot. Please type the amount, date/time, and transaction ID (or send a clearer image).';
        }

        inboundMsg.originalTranscript = originalTranscript;
        inboundMsg.normalizedText = normalizedInputText || null;
        inboundMsg.extractionStatus = extractionStatus;
        inboundMsg.uncertain = uncertain;
        await inboundMsg.save();
      } else if (audioAttachment && this.transcriptionService) {
        const buffer =
          Buffer.isBuffer(audioAttachment.buffer)
            ? audioAttachment.buffer
            : Buffer.from(audioAttachment.base64Data || '', 'base64');
        const sttResult = await this.transcriptionService.transcribe({
          buffer,
          declaredMime: audioAttachment.mimeType,
          languageHint: user.preferredLanguage || null,
        });
        extractionStatus = sttResult.extractionStatus;
        detectedLanguage = sttResult.detectedLanguage || detectedLanguage;

        if (sttResult.ok) {
          originalTranscript = sttResult.text;
          normalizedInputText = sttResult.text;
        } else {
          inboundMsg.extractionError = sttResult.errorMessage || sttResult.errorCode || 'STT failed';
          mediaNotice =
            sttResult.extractionStatus === 'PROVIDER_UNAVAILABLE'
              ? 'Voice transcription is temporarily unavailable (AI key not configured). Please type what happened.'
              : sttResult.errorMessage || 'Could not transcribe the voice note. Please retry or send text.';
        }

        inboundMsg.originalTranscript = originalTranscript;
        inboundMsg.normalizedText = normalizedInputText || null;
        inboundMsg.detectedLanguage = detectedLanguage;
        inboundMsg.extractionStatus = extractionStatus;
        await inboundMsg.save();
      } else if (!unsupportedAttachment && sanitizedCaption) {
        inboundMsg.normalizedText = sanitizedCaption;
        inboundMsg.extractionStatus = 'EXTRACTED';
        await inboundMsg.save();
      }

      // Immediate safety guidance on first incoming message (Section 4.4)
      const needsSafetyGuidance = !session.safetyGuidanceSent;
      const safetyPrefix = needsSafetyGuidance
        ? `${URGENT_ADVISORY_BY_LANG[user.preferredLanguage || 'en']}\n\n`
        : '';

      if (needsSafetyGuidance) {
        session.safetyGuidanceSent = true;
        await session.save();
      }

      // Step 4.5: Language selection always runs first until chosen; preserve queued evidence
      if (session.currentState === 'LANGUAGE_SELECTION' || !user.preferredLanguage) {
        const hadActiveDraft = Boolean(session.activeComplaintId);
        activeComplaint = await getActiveOrCreateDraft(session, null);
        const isNewDraft = !hadActiveDraft;
        const selectedLang = !hasMediaPayload && !unsupportedAttachment ? parseLanguageSelection(text) : null;

        if (!selectedLang) {
          // Queue non-greeting evidence so we resume automatically after language selection
          if (normalizedInputText && !isGreetingOnly(normalizedInputText) && !unsupportedAttachment) {
            session.queuedEvidence = session.queuedEvidence || [];
            session.queuedEvidence.push({
              evidenceId: evidenceId || makeEvidenceId(),
              sourceMessageId: whatsappMessageId || String(inboundMsg._id),
              messageType: inboundMsg.messageType,
              text: normalizedInputText.slice(0, 8000),
              originalTranscript: originalTranscript ? originalTranscript.slice(0, 8000) : null,
              mediaType,
              detectedLanguage,
              provenance: inboundMsg.provenance || 'USER_TEXT',
              extractionStatus,
              uncertain,
              capturedAt: messageTimestamp,
            });
            session.pendingContext = [session.pendingContext, normalizedInputText]
              .filter(Boolean)
              .join('\n')
              .slice(0, 8000);
            await session.save();

            appendEvidenceMetadata(activeComplaint, {
              evidenceId: evidenceId || makeEvidenceId(),
              sourceMessageId: whatsappMessageId || String(inboundMsg._id),
              type: inboundMsg.messageType === 'unsupported' ? 'text' : inboundMsg.messageType,
              provenance: inboundMsg.provenance || 'USER_TEXT',
              extractionStatus,
              excerpt: originalTranscript || normalizedInputText,
              detectedLanguage,
              uncertain,
              capturedAt: messageTimestamp,
            });
            await activeComplaint.save();
          }

          await updateSession({
            userPhone,
            currentState: 'LANGUAGE_SELECTION',
            activeComplaintId: activeComplaint._id,
          });

          const note = unsupportedAttachment
            ? `\n(${mediaErrorMessage || UNSUPPORTED_MEDIA_BY_LANG.en})`
            : mediaNotice
              ? `\n(${mediaNotice})`
              : '';

          const draftLine = isNewDraft
            ? `We have received your message and created draft ${activeComplaint.complaintRef}.`
            : `We have received your message for draft ${activeComplaint.complaintRef}.`;
          replyText = `${safetyPrefix}${draftLine}${note}\n\n${LANGUAGE_MENU_TEXT}`;
          return this.#finish(inboundMsg, userPhone, activeComplaint._id, replyText, activeComplaint);
        }

        // Valid language chosen!
        user.preferredLanguage = selectedLang;
        await user.save();
        activeComplaint.preferredLanguage = selectedLang;
        await activeComplaint.save();

        const queued = Array.isArray(session.queuedEvidence) ? [...session.queuedEvidence] : [];
        const pendingText = session.pendingContext;
        session.queuedEvidence = [];
        session.pendingContext = null;
        await session.save();

        await updateSession({
          userPhone,
          currentState: 'INCIDENT_COLLECTION',
          activeComplaintId: activeComplaint._id,
          pendingContext: null,
        });

        const langLabel = SUPPORTED_LANGUAGES[selectedLang];
        const queuedInputs =
          queued.length > 0
            ? queued.map((q) => ({
                sourceMessageId: q.sourceMessageId,
                type: q.messageType,
                provenance: q.provenance,
                uncertain: q.uncertain,
                detectedLanguage: q.detectedLanguage,
                content: q.text,
              }))
            : pendingText && !isGreetingOnly(pendingText)
              ? [
                  {
                    sourceMessageId: whatsappMessageId || String(inboundMsg._id),
                    type: 'text',
                    provenance: 'USER_TEXT',
                    uncertain: false,
                    content: pendingText,
                  },
                ]
              : [];

        if (queuedInputs.length > 0) {
          const turnResult = await this.#runStructuredTurn({
            user,
            session,
            complaint: activeComplaint,
            newInputs: queuedInputs,
          });
          replyText = `Language set to ${langLabel}.\n\n${turnResult.replyText}`;
        } else {
          replyText = `Language set to ${langLabel}. Please share a description, UPI/bank screenshot, or voice note about what happened.`;
        }
        return this.#finish(inboundMsg, userPhone, activeComplaint._id, replyText, activeComplaint);
      }

      // Unsupported attachment after language selection
      if (unsupportedAttachment) {
        const lang = user.preferredLanguage || 'en';
        replyText = `${safetyPrefix}${mediaErrorMessage || UNSUPPORTED_MEDIA_BY_LANG[lang] || UNSUPPORTED_MEDIA_BY_LANG.en}`;
        return this.#finish(inboundMsg, userPhone, session.activeComplaintId, replyText, null);
      }

      // STATUS command
      if (isCommand(text, 'status')) {
        const complaints = await Complaint.find({ userPhone }).sort({ createdAt: -1 }).limit(5).lean();
        if (complaints.length === 0) {
          replyText = 'You do not have any complaint drafts yet. Share incident details or type NEW to begin.';
        } else {
          const lines = complaints.map(
            (c, idx) => `${idx + 1}. ${c.complaintRef} — Status: ${c.status} (rev ${c.draftRevision || 1})`
          );
          replyText = `${STATUS_LIST_HEADER}\n${lines.join('\n')}\n\nReply with a complaint number (e.g. 1 or ${complaints[0].complaintRef}) to check its status, or type NEW to start a separate complaint.`;
        }
        return this.#finish(inboundMsg, userPhone, session.activeComplaintId, replyText, null);
      }

      // Direct complaint reference lookup (e.g. "FSOS-20261230-10072D")
      if (COMPLAINT_REF_RE.test(text.trim())) {
        const ref = text.trim().toUpperCase();
        const found = await Complaint.findOne({ complaintRef: ref, userPhone }).lean();
        replyText = found
          ? `${found.complaintRef}: ${COMPLAINT_UPDATE_MESSAGE}`
          : `Complaint ${ref} was not found under your account. Type STATUS to view your recent complaints.`;
        return this.#finish(inboundMsg, userPhone, found?._id || session.activeComplaintId, replyText, null);
      }

      // Numeric selection (1-5) immediately after receiving the STATUS list
      if (LIST_INDEX_RE.test(text.trim())) {
        const lastOutbound = await Message.findOne({ userPhone, direction: 'OUTBOUND' })
          .sort({ createdAt: -1, _id: -1 })
          .lean();
        if (lastOutbound?.text?.startsWith(STATUS_LIST_HEADER)) {
          const idx = Number.parseInt(text.trim(), 10) - 1;
          const complaints = await Complaint.find({ userPhone }).sort({ createdAt: -1 }).limit(5).lean();
          const picked = complaints[idx];
          replyText = picked
            ? `${picked.complaintRef}: ${COMPLAINT_UPDATE_MESSAGE}`
            : 'Invalid complaint number. Type STATUS to view your recent complaints.';
          return this.#finish(inboundMsg, userPhone, picked?._id || session.activeComplaintId, replyText, null);
        }
      }

      // NEW command — always starts a completely clean complaint cycle
      if (isCommand(text, 'new')) {
        activeComplaint = await createDraftComplaint(userPhone, user.preferredLanguage);
        this.#clearSessionContext(session);
        session.currentState = 'INCIDENT_COLLECTION';
        session.activeComplaintId = activeComplaint._id;
        session.safetyGuidanceSent = true;
        session.version = (session.version || 0) + 1;
        session.lastActivityAt = new Date();
        await session.save();
        replyText = `${safetyPrefix}Started a new complaint draft (${activeComplaint.complaintRef}). Please describe what happened or send a screenshot/voice note.`;
        return this.#finish(inboundMsg, userPhone, activeComplaint._id, replyText, activeComplaint);
      }

      // If previous complaint cycle is COMPLETED: do not resurrect old context or reopen finalized complaint
      if (session.currentState === 'COMPLETED') {
        if (!hasMediaPayload && !unsupportedAttachment && isPostCompletionAck(text)) {
          replyText =
            'Your previous complaint cycle is complete. Type NEW to start a new complaint, or STATUS to view your previous complaints.';
          return this.#finish(inboundMsg, userPhone, null, replyText, null);
        }
        // Start a brand-new clean complaint cycle with zero leftover context
        this.#clearSessionContext(session);
        activeComplaint = await createDraftComplaint(userPhone, user.preferredLanguage);
        session.currentState = 'INCIDENT_COLLECTION';
        session.activeComplaintId = activeComplaint._id;
        session.safetyGuidanceSent = true;
        session.version = (session.version || 0) + 1;
        session.lastActivityAt = new Date();
        await session.save();
      } else {
        activeComplaint = await getActiveOrCreateDraft(session, user.preferredLanguage);
      }

      // Explicit CANCEL command
      if (session.currentState === 'AWAITING_CONFIRMATION' && isExplicitCancel(text)) {
        session.awaitingRevision = null;
        await session.save();
        await updateSession({
          userPhone,
          currentState: 'INCIDENT_COLLECTION',
          activeComplaintId: activeComplaint._id,
        });
        replyText = `Draft ${activeComplaint.complaintRef} was NOT confirmed and remains open. Send corrections or type NEW to start over.`;
        return this.#finish(inboundMsg, userPhone, activeComplaint._id, replyText, activeComplaint);
      }

      // Explicit CONFIRMATION (revision-checked & idempotent)
      if (session.currentState === 'AWAITING_CONFIRMATION' && isExplicitConfirmation(text)) {
        const expectedRevision = session.awaitingRevision ?? activeComplaint.draftRevision;
        let finalResult;
        try {
          finalResult = await confirmComplaint(activeComplaint, { expectedRevision });
        } catch (err) {
          if (err.code === 'REVISION_MISMATCH' || err.code === 'DRAFT_INCOMPLETE') {
            replyText = `${err.message}\n\n${formatComplaintSummary(activeComplaint)}\n\nReply YES/CONFIRM to confirm this revision or send corrections.`;
            session.awaitingRevision = activeComplaint.draftRevision;
            await session.save();
            return this.#finish(inboundMsg, userPhone, activeComplaint._id, replyText, activeComplaint);
          }
          throw err;
        }

        // Generate PDF independently (retryable without recreating the complaint)
        if (this.pdfService) {
          try {
            const pdfResult = await this.pdfService.generateDraftPdf(activeComplaint);
            activeComplaint.pdf = {
              generatedAt: pdfResult.generatedAt,
              fileName: pdfResult.fileName,
              storagePath: pdfResult.storagePath,
              sizeBytes: pdfResult.sizeBytes,
              fontMode: pdfResult.fontMode,
              sha256: pdfResult.sha256,
              lastError: null,
            };
            activeComplaint.status = 'PDF_READY';
            await activeComplaint.save();
            pdfAttachment = {
              buffer: pdfResult.buffer,
              fileName: pdfResult.fileName,
              mimeType: 'application/pdf',
            };
          } catch (pdfErr) {
            console.error('[Agent] PDF generation failed:', pdfErr.message);
            activeComplaint.pdf = activeComplaint.pdf || {};
            activeComplaint.pdf.lastError = String(pdfErr.message || 'PDF generation failed').slice(0, 500);
            await activeComplaint.save();
          }
        }

        // Generate concise 1930 caller script using AI (with deterministic fallback)
        const callerSummary = await this.#buildCallerSummary(
          activeComplaint,
          user.preferredLanguage || activeComplaint.preferredLanguage || 'en'
        );

        // End the complaint cycle completely: wipe ALL transient context so old data never returns
        const finalizedComplaintId = activeComplaint._id;
        this.#clearSessionContext(session);
        session.currentState = 'COMPLETED';
        session.safetyGuidanceSent = false;
        session.version = (session.version || 0) + 1;
        session.lastActivityAt = new Date();
        await session.save();

        replyText = [
          finalResult.alreadyConfirmed
            ? `This complaint draft was already finalized (Status: ${activeComplaint.status}).`
            : `Your FraudSOS complaint draft is finalized (Status: ${activeComplaint.status}).`,
          `Internal Reference: ${activeComplaint.complaintRef}`,
          `Disclaimer: This is a FraudSOS draft only — NOT an official NCRP acknowledgement, FIR, or bank freeze.`,
          ``,
          `Call 1930 immediately if you have not already done so:`,
          `Summary to say to the caller: ${callerSummary}`,
          ``,
          `Note: Automatic cybercrime portal filing and bank notification are not connected in this demo. Please file officially at https://cybercrime.gov.in and notify your bank directly.`,
          ``,
          pdfAttachment
            ? `Your draft PDF (${pdfAttachment.fileName}) report is attached`
            : `Your draft PDF can be downloaded from the authorized FraudSOS dashboard.`,
          ``,
          `Type NEW anytime to start another complaint.`,
        ].join('\n');

        return this.#finish(
          inboundMsg,
          userPhone,
          finalizedComplaintId,
          replyText,
          activeComplaint,
          pdfAttachment
        );
      }

      // If OCR/STT failed with no usable text, respond gracefully without fabricating details
      if ((imageAttachment || audioAttachment) && !normalizedInputText) {
        replyText = `${safetyPrefix}${mediaNotice || 'Could not extract details from that file. Please type the details manually.'}`;
        if (evidenceId) {
          appendEvidenceMetadata(activeComplaint, {
            evidenceId,
            sourceMessageId: whatsappMessageId || String(inboundMsg._id),
            type: inboundMsg.messageType,
            provenance: inboundMsg.provenance || 'USER_TEXT',
            extractionStatus,
            excerpt: '',
            detectedLanguage,
            uncertain: true,
            capturedAt: messageTimestamp,
          });
          await activeComplaint.save();
        }
        return this.#finish(inboundMsg, userPhone, activeComplaint._id, replyText, activeComplaint);
      }

      // Record evidence metadata on active complaint
      if (normalizedInputText) {
        appendEvidenceMetadata(activeComplaint, {
          evidenceId: evidenceId || makeEvidenceId(),
          sourceMessageId: whatsappMessageId || String(inboundMsg._id),
          type: inboundMsg.messageType === 'unsupported' ? 'text' : inboundMsg.messageType,
          provenance: inboundMsg.provenance || 'USER_TEXT',
          extractionStatus,
          excerpt: originalTranscript || normalizedInputText,
          detectedLanguage,
          uncertain,
          capturedAt: messageTimestamp,
        });
        await activeComplaint.save();
      }

      // Run structured intake agent turn
      const turnResult = await this.#runStructuredTurn({
        user,
        session,
        complaint: activeComplaint,
        newInputs: [
          {
            sourceMessageId: whatsappMessageId || String(inboundMsg._id),
            type: inboundMsg.messageType,
            provenance: inboundMsg.provenance || 'USER_TEXT',
            uncertain,
            detectedLanguage,
            content: normalizedInputText,
          },
        ],
      });

      replyText = [safetyPrefix.trim(), mediaNotice, turnResult.replyText].filter(Boolean).join('\n\n');
      return this.#finish(inboundMsg, userPhone, activeComplaint._id, replyText, activeComplaint);
    } catch (err) {
      inboundMsg.processingStatus = 'FAILED';
      await inboundMsg.save();
      throw err;
    }
  }

  async #runStructuredTurn({ user, session, complaint, newInputs }) {
    const lang = user.preferredLanguage || 'en';
    const currentMissing = computeMissingFields(complaint);

    let structured;
    try {
      if (!this.aiService || typeof this.aiService.generateStructuredTurn !== 'function') {
        throw new AIProviderError('AI service is not configured.', 'MISSING_API_KEY');
      }
      structured = await this.aiService.generateStructuredTurn({
        preferredLanguage: lang,
        safeDraft: buildSafeDraftSnapshot(complaint),
        missingFields: currentMissing,
        conversationSummary: session.conversationSummary,
        newInputs,
      });
    } catch (err) {
      if (err instanceof AIProviderError) {
        console.error(`[Agent] AI turn failed (${err.code}): ${err.message}`);
        return { replyText: SAFE_RETRY_BY_LANG[lang] || SAFE_RETRY_BY_LANG.en };
      }
      throw err;
    }

    const provenance = newInputs[0]?.provenance || 'USER_TEXT';
    const rawUserText = newInputs.map((i) => String(i.content || '')).join('\n');
    const mergeResult = await applyStructuredAgentUpdates(complaint, {
      updates: structured.updates,
      unknownFields: structured.unknownFields,
      intent: structured.intent,
      provenance,
      rawUserText,
    });

    // Update bounded conversation summary (compact, redacted)
    const snippet = newInputs
      .map((i) => `[${i.type}] ${redactSensitiveText(String(i.content || '')).slice(0, 140)}`)
      .join(' | ');
    session.conversationSummary = [session.conversationSummary, snippet]
      .filter(Boolean)
      .join('\n')
      .slice(-1500);
    await session.save();

    const missingAfter = computeMissingFields(complaint);
    const openConflicts = (complaint.conflicts || []).filter((c) => !c.resolved);

    // If conflicts were detected, explicitly ask user to clarify before proceeding
    if (openConflicts.length > 0 && mergeResult.newConflicts.length > 0) {
      const conflictText = mergeResult.newConflicts
        .map((c) => `${c.field}: previously "${c.existingValue}", new value "${c.proposedValue}"`)
        .join('\n');
      await updateSession({
        userPhone: user._id,
        currentState: 'MISSING_DETAILS',
        activeComplaintId: complaint._id,
      });
      return {
        replyText: `I noticed a conflict with previously saved details:\n${conflictText}\n\nPlease confirm which value is correct so I can update your draft.`,
      };
    }

    // Backend determines readiness and confirmation state (never trust AI intent alone)
    if (missingAfter.length === 0 && !isFinalizedStatus(complaint.status)) {
      complaint.status = 'AWAITING_CONFIRMATION';
      await complaint.save();
      session.awaitingRevision = complaint.draftRevision;
      await session.save();
      await updateSession({
        userPhone: user._id,
        currentState: 'AWAITING_CONFIRMATION',
        activeComplaintId: complaint._id,
      });

      return {
        replyText: [
          `All essential details have been received. Please review your complaint summary:`,
          ``,
          formatComplaintSummary(complaint),
          ``,
          `Reply YES to confirm and generate your report, or send a message describing what changes are to be made.`,
        ].join('\n'),
      };
    }

    // Still collecting missing essential details — always send a clean numbered list of ALL missing items
    const nextState = complaint.incidentDescription ? 'MISSING_DETAILS' : 'INCIDENT_COLLECTION';
    session.awaitingRevision = null;
    await session.save();
    await updateSession({
      userPhone: user._id,
      currentState: nextState,
      activeComplaintId: complaint._id,
    });

    return { replyText: formatMissingFieldsList(missingAfter, lang) };
  }

  /**
   * Generate a concise spoken summary for the 1930 caller using the AI service,
   * falling back cleanly to a deterministic summary if AI is unavailable.
   */
  async #buildCallerSummary(complaint, lang = 'en') {
    const safeDraft = buildSafeDraftSnapshot(complaint);
    if (this.aiService && typeof this.aiService.generateCallerSummary === 'function') {
      try {
        return await this.aiService.generateCallerSummary({
          preferredLanguage: lang,
          safeDraft,
        });
      } catch (err) {
        console.error(`[Agent] Caller summary AI generation failed: ${err.message}`);
      }
    }

    const parts = [];
    if (safeDraft.victimName) parts.push(`My name is ${safeDraft.victimName}`);
    if (safeDraft.victimLocation) parts.push(`reporting from ${safeDraft.victimLocation}`);
    let intro = parts.length > 0 ? `${parts.join(', ')}.` : 'I am calling to report financial cyber fraud.';
    if (safeDraft.amountMinor !== null && safeDraft.amountMinor !== undefined) {
      const amt = (safeDraft.amountMinor / 100).toLocaleString('en-IN', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });
      intro += ` An amount of ${safeDraft.currency || 'INR'} ${amt} was debited`;
    } else {
      intro += ' I experienced a suspected cyber fraud';
    }
    if (safeDraft.bankName) intro += ` from my ${safeDraft.bankName} account`;
    if (safeDraft.paymentMethod) intro += ` via ${safeDraft.paymentMethod}`;
    if (safeDraft.incidentDateTime) intro += ` on ${safeDraft.incidentDateTime}`;
    intro += '.';
    if (safeDraft.utrNumber || safeDraft.transactionId) {
      intro += ` The transaction/UTR reference is ${safeDraft.utrNumber || safeDraft.transactionId}.`;
    }
    if (safeDraft.fraudType) intro += ` Fraud type: ${safeDraft.fraudType}.`;
    if (safeDraft.incidentDescription) intro += ` ${safeDraft.incidentDescription}`;
    return intro;
  }

  /**
   * Wipe all transient per-complaint context from a session so a completed
   * complaint cycle can never leak context into a future complaint.
   */
  #clearSessionContext(session) {
    session.activeComplaintId = null;
    session.conversationSummary = null;
    session.pendingContext = null;
    session.queuedEvidence = [];
    session.awaitingRevision = null;
  }

  async #finish(inboundMsg, userPhone, complaintId, replyText, complaint = null, pdfAttachment = null) {
    const outboundMessage = await Message.create({
      outboundMessageId: crypto.randomUUID(),
      userPhone,
      complaintId: complaintId || null,
      direction: 'OUTBOUND',
      messageType: 'system',
      text: replyText,
      mediaType: pdfAttachment ? 'application/pdf' : null,
      messageTimestamp: new Date(),
      processingStatus: 'PROCESSED',
      deliveryStatus: 'PENDING',
      deliveryAttempts: 0,
    });

    inboundMsg.processingStatus = 'PROCESSED';
    inboundMsg.complaintId = complaintId || null;
    await inboundMsg.save();

    return {
      duplicate: false,
      replyText,
      outboundMessage,
      complaint,
      pdfAttachment,
    };
  }
}
