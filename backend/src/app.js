import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import morgan from 'morgan';
import { createApiRouter } from './routes/index.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';

/**
 * Create the Express application without starting WhatsApp or listening on a port.
 *
 * @param {{
 *   config: ReturnType<import('./config/env.js').loadConfig>,
 *   whatsappService?: object|null,
 *   dbReadyFn?: () => boolean
 * }} options
 */
export function createApp({ config, whatsappService = null, dbReadyFn = undefined }) {
  const app = express();

  app.disable('x-powered-by');
  app.use(helmet());

  app.use(
    cors({
      origin(origin, callback) {
        if (!origin || config.corsOrigins.includes(origin)) {
          return callback(null, true);
        }
        const err = new Error('Origin not allowed by CORS policy.');
        err.statusCode = 403;
        err.code = 'CORS_FORBIDDEN';
        return callback(err);
      },
      methods: ['GET', 'PATCH', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization'],
    })
  );

  app.use(
    rateLimit({
      windowMs: 15 * 60 * 1000,
      max: 300,
      standardHeaders: true,
      legacyHeaders: false,
      message: {
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many requests, please try again later.',
        },
      },
    })
  );

  app.use(express.json({ limit: '100kb' }));

  if (config.nodeEnv !== 'test') {
    app.use(morgan('combined'));
  }

  app.use('/api/v1', createApiRouter({ config, whatsappService, dbReadyFn }));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
