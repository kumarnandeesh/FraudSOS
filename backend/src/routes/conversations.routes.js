import { Router } from 'express';
import { getUserConversations } from '../controllers/conversations.controller.js';
import { validatePhoneParam } from '../middleware/validate.js';

export function createConversationsRouter() {
  const router = Router();

  router.get('/:phone', validatePhoneParam, getUserConversations);

  return router;
}
