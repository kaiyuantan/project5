import express, { type Express } from 'express';
import { getConfig } from './config/index.js';
import { errorHandler, notFound } from './middleware/errors.js';
import { registerModules } from './modules/register.js';

/**
 * Builds the Express app. Security middleware (headers, CSRF, sessions, rate limits)
 * is added by Phase 1 tasks 1.3 and 1.5, before the modules are mounted.
 */
export async function createApp(): Promise<Express> {
  const config = getConfig();
  const app = express();

  app.disable('x-powered-by');
  // Must match the number of proxies in front of the app, or rate limiting sees one client.
  app.set('trust proxy', config.TRUST_PROXY);

  app.use(express.json({ limit: '100kb' }));
  app.use(express.urlencoded({ extended: false, limit: '100kb' }));

  await registerModules(app);

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
