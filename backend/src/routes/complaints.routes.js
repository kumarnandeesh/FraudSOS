import { Router } from 'express';
import {
  createDownloadComplaintPdfHandler,
  getComplaintById,
  getComplaintEvidence,
  listComplaints,
  patchComplaintById,
} from '../controllers/complaints.controller.js';
import {
  patchComplaintSchema,
  validateBody,
  validateObjectIdParam,
} from '../middleware/validate.js';

export function createComplaintsRouter({ pdfService = null } = {}) {
  const router = Router();

  router.get('/', listComplaints);
  router.get('/:id', validateObjectIdParam, getComplaintById);
  router.get('/:id/evidence', validateObjectIdParam, getComplaintEvidence);
  router.get('/:id/pdf', validateObjectIdParam, createDownloadComplaintPdfHandler(pdfService));
  router.patch(
    '/:id',
    validateObjectIdParam,
    validateBody(patchComplaintSchema),
    patchComplaintById
  );

  return router;
}
