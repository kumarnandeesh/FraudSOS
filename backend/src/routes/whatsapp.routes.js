import { Router } from 'express';
import { createWhatsAppController } from '../controllers/whatsapp.controller.js';

export function createWhatsAppRouter(whatsappService) {
  const router = Router();
  const controller = createWhatsAppController(whatsappService);

  router.get('/status', controller.getStatus);

  return router;
}
