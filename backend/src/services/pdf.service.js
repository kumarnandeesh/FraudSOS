import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import { maskSensitiveValue, redactSensitiveText } from '../utils/redact.js';

const UNICODE_FONT_CANDIDATES = [
  '/Library/Fonts/Arial Unicode.ttf',
  '/System/Library/Fonts/Supplemental/Arial Unicode.ttf',
  '/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
];

function findUnicodeFontPath() {
  for (const candidate of UNICODE_FONT_CANDIDATES) {
    try {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    } catch {
      // ignore inaccessible paths
    }
  }
  return null;
}

function safePdfText(value, hasUnicodeFont) {
  const redacted = redactSensitiveText(String(value ?? 'Not provided')).trim() || 'Not provided';
  if (hasUnicodeFont) {
    return redacted;
  }
  const stripped = redacted.replace(/[^\x20-\x7E\n]/g, '').trim();
  return stripped || '[Non-Latin text preserved in database]';
}

export class PDFService {
  constructor({ storageDir = './.generated_pdfs' } = {}) {
    this.storageDir = path.resolve(storageDir);
    this.unicodeFontPath = findUnicodeFontPath();
  }

  /**
   * Generate a concise FraudSOS draft PDF containing ONLY the 10 essential details
   * plus internal reference and mandatory draft disclaimer.
   */
  async generateDraftPdf(complaint) {
    const plain = typeof complaint.toObject === 'function' ? complaint.toObject() : complaint;
    const hasUnicodeFont = Boolean(this.unicodeFontPath);
    const fontMode = hasUnicodeFont
      ? `unicode:${path.basename(this.unicodeFontPath)}`
      : 'latin_fallback';

    const buffer = await new Promise((resolve, reject) => {
      const doc = new PDFDocument({
        size: 'A4',
        margin: 50,
        info: {
          Title: `FraudSOS Draft ${plain.complaintRef}`,
          Author: 'FraudSOS',
          Subject: 'Essential Fraud Complaint Draft (Not Official NCRP/FIR)',
        },
      });

      const chunks = [];
      doc.on('data', (chunk) => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      if (hasUnicodeFont) {
        doc.font(this.unicodeFontPath);
      }

      const txt = (v) => safePdfText(v, hasUnicodeFont);
      const tx = plain.transaction || {};
      const victim = plain.victimDetails || {};
      const unknowns = new Set(plain.unknownFields || []);

      const amountDisplay =
        typeof tx.amountPaise === 'number'
          ? `${tx.currency || 'INR'} ${(tx.amountPaise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
          : unknowns.has('transaction.amountPaise')
            ? 'Unknown'
            : 'Not provided';

      const valOrUnknown = (v, key) => v || (unknowns.has(key) ? 'Unknown' : 'Not provided');

      // Title
      doc.fontSize(18).fillColor('#0F172A').text('FraudSOS — Complaint Report Draft');
      doc.moveDown(0.25);
      doc
        .fontSize(9)
        .fillColor('#B91C1C')
        .text(
          'FraudSOS complaint draft — not official NCRP acknowledgement/FIR. Report officially via 1930 or https://cybercrime.gov.in.'
        );
      doc.moveDown(0.6);

      doc
        .fontSize(9.5)
        .fillColor('#475569')
        .text(`Reference: ${plain.complaintRef}   |   Status: ${plain.status}`);
      doc.moveDown(0.8);

      // Divider
      doc
        .moveTo(50, doc.y)
        .lineTo(545, doc.y)
        .strokeColor('#CBD5E1')
        .lineWidth(1)
        .stroke();
      doc.moveDown(0.8);

      doc.fontSize(12).fillColor('#0F172A').text('Essential Details');
      doc.moveDown(0.5);

      const rows = [
        ['Complainant name', valOrUnknown(victim.name, 'victimDetails.name')],
        ['Mobile number', maskSensitiveValue(victim.contactPhone || plain.userPhone)],
        ['Bank / Wallet / Merchant name', valOrUnknown(tx.bankName, 'transaction.bankName')],
        ['Payment method', valOrUnknown(tx.paymentMethod, 'transaction.paymentMethod')],
        [
          'Transaction ID / UTR number',
          valOrUnknown(tx.utrNumber || tx.transactionId, 'transaction.reference'),
        ],
        ['Amount debited', amountDisplay],
        [
          'Transaction date and time',
          valOrUnknown(tx.transactionDateTime, 'transaction.transactionDateTime'),
        ],
        ['Fraud type', valOrUnknown(plain.category, 'category')],
        [
          'Incident description',
          valOrUnknown(plain.incidentDescription, 'incidentDescription'),
        ],
        ['State / District', valOrUnknown(victim.state, 'victimDetails.state')],
      ];

      for (const [label, value] of rows) {
        doc.fontSize(9.5).fillColor('#475569').text(label);
        doc.fontSize(11).fillColor('#0F172A').text(txt(value));
        doc.moveDown(0.55);
      }

      doc.moveDown(0.8);
      doc
        .fontSize(8)
        .fillColor('#64748B')
        .text(
          'Generated by FraudSOS as an assisted complaint draft only. No official NCRP filing, bank freeze, or fund recovery action has been taken.'
        );

      doc.end();
    });

    const safeRef = String(plain.complaintRef || plain._id).replace(/[^A-Za-z0-9\-_]/g, '');
    const fileName = `${safeRef}-draft.pdf`;
    fs.mkdirSync(this.storageDir, { recursive: true, mode: 0o700 });
    const storagePath = path.join(this.storageDir, fileName);
    fs.writeFileSync(storagePath, buffer, { mode: 0o600 });

    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
    const generatedAt = new Date();

    return {
      buffer,
      fileName,
      storagePath,
      sizeBytes: buffer.length,
      sha256,
      fontMode,
      generatedAt,
    };
  }

  async getOrGeneratePdf(complaint) {
    const plain = typeof complaint.toObject === 'function' ? complaint.toObject() : complaint;
    if (plain.pdf?.storagePath && fs.existsSync(plain.pdf.storagePath)) {
      const buffer = fs.readFileSync(plain.pdf.storagePath);
      return {
        buffer,
        fileName: plain.pdf.fileName || `${plain.complaintRef}-draft.pdf`,
        storagePath: plain.pdf.storagePath,
        sizeBytes: buffer.length,
        sha256: plain.pdf.sha256,
        fontMode: plain.pdf.fontMode,
        generatedAt: plain.pdf.generatedAt,
      };
    }
    return this.generateDraftPdf(complaint);
  }
}
