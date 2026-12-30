import { loadConfig } from './config/env.js';
import {
  connectDatabase,
  disconnectDatabase,
  ensureCollectionsAndIndexes,
} from './config/database.js';
import { GroqService } from './services/groq.service.js';
import { OCRService } from './services/ocr.service.js';
import { TranscriptionService } from './services/transcription.service.js';
import { AIService } from './services/ai.service.js';
import { PDFService } from './services/pdf.service.js';
import { AgentService } from './services/agent.service.js';
import { WhatsAppService } from './services/whatsapp.service.js';
import { createApp } from './app.js';

async function bootstrap() {
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    console.error(`[Startup Error] ${err.message}`);
    process.exit(1);
  }

  for (const warning of config.warnings) {
    console.warn(`[Config Warning] ${warning}`);
  }

  try {
    await connectDatabase(config.mongodbUri);
    await ensureCollectionsAndIndexes();
  } catch (err) {
    console.error(`[MongoDB] Connection/initialization failed: ${err.message}`);
    process.exit(1);
  }

  const groqService = new GroqService({
    apiKey: config.ai.apiKey,
    ocrModel: config.ai.ocrModel,
    sttModel: config.ai.sttModel,
    agentModel: config.ai.agentModel,
    agentFallbackModel: config.ai.agentFallbackModel,
    timeoutMs: config.ai.timeoutMs,
    maxRetries: config.ai.maxRetries,
  });

  const ocrService = new OCRService({
    groqService,
    maxImageBytes: config.maxImageBytes,
  });

  const transcriptionService = new TranscriptionService({
    groqService,
    maxAudioBytes: config.maxAudioBytes,
  });

  const aiService = new AIService({ groqService });
  const pdfService = new PDFService({ storageDir: config.pdfStorageDir });

  const agentService = new AgentService({
    aiService,
    ocrService,
    transcriptionService,
    pdfService,
    storeOnly: !config.enableAiProcessing,
  });

  const whatsappService = new WhatsAppService({ config, agentService });

  const app = createApp({ config, whatsappService, groqService, pdfService });
  const server = app.listen(config.port, () => {
    console.log(
      `[HTTP] FraudSOS backend listening on port ${config.port} (${config.nodeEnv}, aiEnabled=${config.enableAiProcessing}, groqConfigured=${groqService.isConfigured()})`
    );
  });

  // Non-blocking Groq model verification (reports errors cleanly without substituting models)
  if (groqService.isConfigured()) {
    groqService.verifyModels().then((verification) => {
      if (verification.ok) {
        console.log('[Groq] Model verification:', JSON.stringify(verification.models));
      } else {
        console.warn(
          `[Groq] Model verification failed (${verification.reason}): ${verification.error || 'Check GROQ_API_KEY and model IDs.'}`
        );
      }
    });
  }

  // Start WhatsApp client after HTTP server is up so /health and /ready respond immediately
  whatsappService.start().catch((err) => {
    console.error(`[WhatsApp] Initialization failed: ${err.message}`);
  });

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n[Shutdown] Received ${signal}. Closing services gracefully...`);

    server.close(() => {
      console.log('[HTTP] Server closed.');
    });

    await Promise.allSettled([whatsappService.shutdown(), disconnectDatabase()]);
    console.log('[Shutdown] Cleanup complete.');
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

bootstrap();
