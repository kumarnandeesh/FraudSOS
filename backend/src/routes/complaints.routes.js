import { Router } from 'express';
import {
  getComplaintById,
  listComplaints,
  patchComplaintById,
} from '../controllers/complaints.controller.js';
import {
  patchComplaintSchema,
  validateBody,
  validateObjectIdParam,
} from '../middleware/validate.js';

export function createComplaintsRouter() {
  const router = Router();

  router.get('/', listComplaints);
  router.get('/:id', validateObjectIdParam, getComplaintById);
  router.patch(
    '/:id',
    validateObjectIdParam,
    validateBody(patchComplaintSchema),
    patchComplaintById
  );

  return router;
}
