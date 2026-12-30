/**
 * Validate uploaded/downloaded media buffers using actual magic bytes
 * (never trust declared MIME type or filename alone) and size limits.
 */

export const SUPPORTED_IMAGE_TYPES = Object.freeze({
  'image/jpeg': { ext: 'jpg', label: 'JPEG' },
  'image/png': { ext: 'png', label: 'PNG' },
  'image/webp': { ext: 'webp', label: 'WebP' },
});

export const SUPPORTED_AUDIO_TYPES = Object.freeze({
  'audio/ogg': { ext: 'ogg', label: 'OGG/Opus' },
  'audio/opus': { ext: 'ogg', label: 'OGG/Opus' },
  'audio/mpeg': { ext: 'mp3', label: 'MP3' },
  'audio/mp3': { ext: 'mp3', label: 'MP3' },
  'audio/wav': { ext: 'wav', label: 'WAV' },
  'audio/x-wav': { ext: 'wav', label: 'WAV' },
  'audio/mp4': { ext: 'm4a', label: 'M4A' },
  'audio/x-m4a': { ext: 'm4a', label: 'M4A' },
  'audio/m4a': { ext: 'm4a', label: 'M4A' },
  'audio/webm': { ext: 'webm', label: 'WebM' },
  'audio/flac': { ext: 'flac', label: 'FLAC' },
});

/**
 * Sniff image MIME type from magic bytes.
 * @param {Buffer} buf
 * @returns {string|null}
 */
export function detectImageMime(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  // WebP: RIFF????WEBP
  if (
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

/**
 * Sniff audio MIME type from magic bytes.
 * @param {Buffer} buf
 * @returns {string|null}
 */
export function detectAudioMime(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  // OGG / Opus: "OggS"
  if (buf.toString('ascii', 0, 4) === 'OggS') {
    return 'audio/ogg';
  }
  // FLAC: "fLaC"
  if (buf.toString('ascii', 0, 4) === 'fLaC') {
    return 'audio/flac';
  }
  // WAV: RIFF????WAVE
  if (
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WAVE'
  ) {
    return 'audio/wav';
  }
  // MP3: "ID3" or MPEG frame sync FF Fx
  if (
    buf.toString('ascii', 0, 3) === 'ID3' ||
    (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)
  ) {
    return 'audio/mpeg';
  }
  // MP4 / M4A: "ftyp" at byte offset 4
  if (buf.toString('ascii', 4, 8) === 'ftyp') {
    return 'audio/mp4';
  }
  // WebM: EBML header 1A 45 DF A3
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    return 'audio/webm';
  }
  return null;
}

/**
 * Normalize a declared MIME type by stripping codec parameters (e.g. "audio/ogg; codecs=opus").
 * @param {string|null|undefined} rawMime
 * @returns {string}
 */
export function baseMimeType(rawMime) {
  if (typeof rawMime !== 'string') return '';
  return rawMime.split(';')[0].trim().toLowerCase();
}

/**
 * Decode base64 safely and reject empty/invalid input.
 * @param {string} base64
 * @returns {Buffer|null}
 */
export function decodeBase64Strict(base64) {
  if (typeof base64 !== 'string' || !base64.trim()) return null;
  const cleaned = base64.replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)) {
    return null;
  }
  try {
    const buf = Buffer.from(cleaned, 'base64');
    return buf.length > 0 ? buf : null;
  } catch {
    return null;
  }
}

/**
 * Validate an image buffer against size limit and magic-byte signature.
 * @param {Buffer} buf
 * @param {string} declaredMime
 * @param {number} maxBytes
 */
export function validateImageBuffer(buf, declaredMime, maxBytes) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    return { valid: false, reason: 'empty_file', message: 'Image file is empty or could not be decoded.' };
  }
  if (buf.length > maxBytes) {
    return {
      valid: false,
      reason: 'file_too_large',
      message: `Image exceeds the maximum allowed size (${Math.round(maxBytes / 1024)} KB).`,
    };
  }
  const detected = detectImageMime(buf);
  const declared = baseMimeType(declaredMime);
  if (!detected || !SUPPORTED_IMAGE_TYPES[detected]) {
    return {
      valid: false,
      reason: 'unsupported_image_type',
      message: 'Unsupported or invalid image file. Please send a JPEG, PNG, or WebP screenshot.',
    };
  }
  if (declared && declared.startsWith('image/') && SUPPORTED_IMAGE_TYPES[declared] && declared !== detected) {
    return {
      valid: false,
      reason: 'mime_mismatch',
      message: 'Image content does not match its declared file type.',
    };
  }
  return {
    valid: true,
    mimeType: detected,
    ext: SUPPORTED_IMAGE_TYPES[detected].ext,
    byteLength: buf.length,
  };
}

/**
 * Validate an audio buffer against size limit and magic-byte signature.
 * @param {Buffer} buf
 * @param {string} declaredMime
 * @param {number} maxBytes
 */
export function validateAudioBuffer(buf, declaredMime, maxBytes) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    return { valid: false, reason: 'empty_file', message: 'Audio file is empty or could not be decoded.' };
  }
  if (buf.length > maxBytes) {
    return {
      valid: false,
      reason: 'file_too_large',
      message: `Audio exceeds the maximum allowed size (${Math.round(maxBytes / (1024 * 1024))} MB).`,
    };
  }
  const detected = detectAudioMime(buf);
  if (!detected || !SUPPORTED_AUDIO_TYPES[detected]) {
    return {
      valid: false,
      reason: 'unsupported_audio_type',
      message: 'Unsupported or invalid audio file. Please send a voice note (OGG/Opus, MP3, WAV, M4A, or WebM).',
    };
  }
  const declared = baseMimeType(declaredMime);
  return {
    valid: true,
    mimeType: detected,
    declaredMime: declared || detected,
    ext: SUPPORTED_AUDIO_TYPES[detected].ext,
    byteLength: buf.length,
  };
}
