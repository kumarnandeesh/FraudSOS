import { Router } from 'express';
import { isDatabaseReady } from '../config/database.js';

export function createHealthRouter({ whatsappService = null, dbReadyFn = isDatabaseReady } = {}) {
  const router = Router();

  router.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'fraudsos-backend',
      timestamp: new Date().toISOString(),
    });
  });

  router.get('/ready', (_req, res) => {
    const databaseReady = Boolean(dbReadyFn());
    const whatsappReady = whatsappService ? Boolean(whatsappService.isReady()) : false;
    const ready = databaseReady && whatsappReady;

    res.status(ready ? 200 : 503).json({
      status: ready ? 'ready' : 'unavailable',
      checks: {
        database: databaseReady ? 'up' : 'down',
        whatsapp: whatsappReady ? 'up' : 'down',
      },
    });
  });

  return router;
}
