import { Router } from 'express';
import { createAIController } from '../controllers/ai.controller.js';

export function createAIRouter(groqService) {
  const router = Router();
  const controller = createAIController(groqService);
  router.get('/status', controller.getStatus);
  return router;
}
