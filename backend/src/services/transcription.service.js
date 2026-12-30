import { toFile } from 'groq-sdk';
import { validateAudioBuffer } from '../utils/media.js';
import { redactSensitiveText } from '../utils/redact.js';

const WHATSAPP_TO_WHISPER_LANG = Object.freeze({
  en: 'en',
  ta: 'ta',
  te: 'te',
  hi: 'hi',
  kn: 'kn',
});

export class TranscriptionService {
  /**
   * @param {{
   *   groqService: import('./groq.service.js').GroqService,
   *   maxAudioBytes?: number,
   *   toFileFn?: typeof toFile
   * }} deps
   */
  constructor({ groqService, maxAudioBytes = 10 * 1024 * 1024, toFileFn = toFile }) {
    this.groqService = groqService;
    this.maxAudioBytes = maxAudioBytes;
    this.toFileFn = toFileFn;
  }

  /**
   * Validate an audio buffer and transcribe via Groq Whisper multipart API.
   * Preserves the original-language transcript verbatim.
   *
   * @param {{ buffer: Buffer, declaredMime?: string, languageHint?: string|null }} params
   */
  async transcribe({ buffer, declaredMime = '', languageHint = null }) {
    const validation = validateAudioBuffer(buffer, declaredMime, this.maxAudioBytes);
    if (!validation.valid) {
      return {
        ok: false,
        extractionStatus: 'INVALID_MEDIA',
        errorCode: validation.reason,
        errorMessage: validation.message,
        text: '',
        detectedLanguage: null,
        durationSeconds: null,
        mimeType: declaredMime || null,
        byteLength: buffer?.length || 0,
        provenance: 'AUDIO_TRANSCRIPT',
      };
    }

    if (!this.groqService?.isConfigured()) {
      return {
        ok: false,
        extractionStatus: 'PROVIDER_UNAVAILABLE',
        errorCode: 'MISSING_API_KEY',
        errorMessage: 'Voice transcription is unavailable because GROQ_API_KEY is not configured.',
        text: '',
        detectedLanguage: null,
        durationSeconds: null,
        mimeType: validation.mimeType,
        byteLength: validation.byteLength,
        provenance: 'AUDIO_TRANSCRIPT',
      };
    }

    const filename = `voice.${validation.ext}`;
    const whisperLang = languageHint ? WHATSAPP_TO_WHISPER_LANG[languageHint] : undefined;

    try {
      const uploadFile = await this.toFileFn(buffer, filename, { type: validation.mimeType });
      const payload = {
        file: uploadFile,
        model: this.groqService.sttModel,
        response_format: 'verbose_json',
      };
      if (whisperLang) {
        payload.language = whisperLang;
      }

      const result = await this.groqService.executeWithRetry(
        (client) => client.audio.transcriptions.create(payload),
        { label: 'audio.transcriptions' }
      );

      const rawTranscript = String(result?.text || '').trim();
      const sanitizedTranscript = redactSensitiveText(rawTranscript);
      const detectedLanguage = result?.language || whisperLang || null;
      const durationSeconds = typeof result?.duration === 'number' ? result.duration : null;

      if (!sanitizedTranscript) {
        return {
          ok: false,
          extractionStatus: 'EMPTY_RESULT',
          errorCode: 'EMPTY_TRANSCRIPT',
          errorMessage: 'The voice note appeared empty or silent. Please retry or send text.',
          text: '',
          detectedLanguage,
          durationSeconds,
          mimeType: validation.mimeType,
          byteLength: validation.byteLength,
          model: this.groqService.sttModel,
          provenance: 'AUDIO_TRANSCRIPT',
        };
      }

      return {
        ok: true,
        extractionStatus: 'EXTRACTED',
        text: sanitizedTranscript,
        detectedLanguage,
        durationSeconds,
        mimeType: validation.mimeType,
        byteLength: validation.byteLength,
        model: this.groqService.sttModel,
        provenance: 'AUDIO_TRANSCRIPT',
      };
    } catch (err) {
      return {
        ok: false,
        extractionStatus: 'FAILED',
        errorCode: err.code || 'TRANSCRIPTION_FAILED',
        errorMessage: String(err.message || 'Voice transcription failed').slice(0, 300),
        text: '',
        detectedLanguage: null,
        durationSeconds: null,
        mimeType: validation.mimeType,
        byteLength: validation.byteLength,
        model: this.groqService.sttModel,
        provenance: 'AUDIO_TRANSCRIPT',
      };
    }
  }
}
