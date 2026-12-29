import { Router } from 'express';
import { requireAdminAuth } from '../middleware/auth.js';
import { createHealthRouter } from './health.routes.js';
import { createWhatsAppRouter } from './whatsapp.routes.js';
import { createUsersRouter } from './users.routes.js';
import { createConversationsRouter } from './conversations.routes.js';
import { createComplaintsRouter } from './complaints.routes.js';

export function createApiRouter({ config, whatsappService = null, dbReadyFn = undefined }) {
  const router = Router();
  const authMiddleware = requireAdminAuth(config.apiAdminToken);

  // Public liveness and readiness endpoints
  router.use('/', createHealthRouter({ whatsappService, dbReadyFn }));

  // Protected admin endpoints
  router.use('/whatsapp', authMiddleware, createWhatsAppRouter(whatsappService));
  router.use('/users', authMiddleware, createUsersRouter());
  router.use('/conversations', authMiddleware, createConversationsRouter());
  router.use('/complaints', authMiddleware, createComplaintsRouter());

  return router;
}
