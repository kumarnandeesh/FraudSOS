import { Router } from 'express';
import {
  getUserByPhone,
  getUserSession,
  listUsers,
} from '../controllers/users.controller.js';
import { getUserConversations } from '../controllers/conversations.controller.js';
import { getUserComplaints } from '../controllers/complaints.controller.js';
import { validatePhoneParam } from '../middleware/validate.js';

export function createUsersRouter() {
  const router = Router();

  router.get('/', listUsers);
  router.get('/:phone', validatePhoneParam, getUserByPhone);
  router.get('/:phone/session', validatePhoneParam, getUserSession);
  router.get('/:phone/conversations', validatePhoneParam, getUserConversations);
  router.get('/:phone/complaints', validatePhoneParam, getUserComplaints);

  return router;
}
