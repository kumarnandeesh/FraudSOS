import mongoose from 'mongoose';
import { z } from 'zod';
import { normalizePhoneNumber } from '../utils/phone.js';

/**
 * Parse pagination query parameters (?page=1&limit=20).
 */
export function parsePagination(query) {
  const pageRaw = Number.parseInt(query.page ?? '1', 10);
  const limitRaw = Number.parseInt(query.limit ?? '20', 10);

  if (!Number.isInteger(pageRaw) || pageRaw < 1) {
    const err = new Error('Query parameter "page" must be a positive integer.');
    err.statusCode = 400;
    err.code = 'VALIDATION_ERROR';
    throw err;
  }

  if (!Number.isInteger(limitRaw) || limitRaw < 1 || limitRaw > 100) {
    const err = new Error('Query parameter "limit" must be an integer between 1 and 100.');
    err.statusCode = 400;
    err.code = 'VALIDATION_ERROR';
    throw err;
  }

  return {
    page: pageRaw,
    limit: limitRaw,
    skip: (pageRaw - 1) * limitRaw,
  };
}

/**
 * Middleware to validate and normalize `:phone` route parameter to E.164.
 */
export function validatePhoneParam(req, res, next) {
  const normalized = normalizePhoneNumber(req.params.phone);
  if (!normalized) {
    return res.status(400).json({
      error: {
        code: 'INVALID_PHONE',
        message: 'Invalid phone number parameter. Provide a URL-encoded E.164 number (e.g. %2B919876543210).',
      },
    });
  }
  req.normalizedPhone = normalized;
  return next();
}

/**
 * Middleware to validate `:id` route parameter as a MongoDB ObjectId.
 */
export function validateObjectIdParam(req, res, next) {
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
    return res.status(400).json({
      error: {
        code: 'INVALID_ID',
        message: 'Invalid complaint ID format.',
      },
    });
  }
  return next();
}

export const patchComplaintSchema = z
  .object({
    category: z.string().trim().max(80).nullable().optional(),
    incidentDescription: z.string().trim().max(4000).nullable().optional(),
    victimDetails: z
      .object({
        name: z.string().trim().max(120).nullable().optional(),
        contactPhone: z.string().trim().max(30).nullable().optional(),
        state: z.string().trim().max(80).nullable().optional(),
        email: z.string().trim().email().max(254).nullable().optional(),
      })
      .strict()
      .optional(),
    suspectDetails: z
      .object({
        phone: z.string().trim().max(40).nullable().optional(),
        email: z.string().trim().email().max(254).nullable().optional(),
        url: z.string().trim().max(500).nullable().optional(),
        platform: z.string().trim().max(120).nullable().optional(),
      })
      .strict()
      .optional(),
    transaction: z
      .object({
        amountPaise: z.number().int().nonnegative().nullable().optional(),
        currency: z.string().trim().max(10).nullable().optional(),
        direction: z.enum(['DEBIT', 'CREDIT', 'UNKNOWN']).nullable().optional(),
        paymentMethod: z.string().trim().max(40).nullable().optional(),
        bankName: z.string().trim().max(120).nullable().optional(),
        accountLastFour: z
          .string()
          .regex(/^\d{4}$/, 'accountLastFour must be exactly 4 digits')
          .nullable()
          .optional(),
        transactionId: z.string().trim().max(120).nullable().optional(),
        utrNumber: z.string().trim().max(120).nullable().optional(),
        receiverUpiId: z.string().trim().max(120).nullable().optional(),
        receiverName: z.string().trim().max(120).nullable().optional(),
        receiverBank: z.string().trim().max(120).nullable().optional(),
        transactionDateTime: z.string().trim().max(80).nullable().optional(),
        timezone: z.string().trim().max(60).nullable().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export function validateBody(schema) {
  return (req, res, next) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Request body validation failed.',
          details: parsed.error.issues.map((i) => ({
            path: i.path.join('.'),
            message: i.message,
          })),
        },
      });
    }
    req.validatedBody = parsed.data;
    return next();
  };
}
