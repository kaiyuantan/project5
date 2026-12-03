import express, { type Express } from 'express';
import { getAuth } from './auth/index.js';
import { getConfig } from './config/index.js';
import { csrfProtection } from './middleware/csrf.js';
import { errorHandler, notFound } from './middleware/errors.js';
import { securityHeaders } from './middleware/headers.js';
import { staticAssets } from './middleware/static.js';
import { registerModules } from './modules/register.js';

/**
 * Builds the Express app. Order matters: headers, body parsers, session (sets req.principal),
 * CSRF (bound to the session), then the modules. Login rate limits live on the login route.
 */
export async function createApp(): Promise<Express> {
  const config = getConfig();
  const app = express();

  app.disable('x-powered-by');
  // Must match the number of proxies in front of the app, or rate limiting sees one client.
  app.set('trust proxy', config.TRUST_PROXY);
  app.use(securityHeaders());
  // Public brand files: before body parsers and the session, so they never touch the database.
  app.use('/static', staticAssets());

  app.use(express.json({ limit: '100kb' }));
  app.use(express.urlencoded({ extended: false, limit: '100kb' }));

  const auth = getAuth();
  // /health must not depend on the database: skip the session lookup there.
  app.use((req, res, next) => (req.path === '/health' ? next() : auth.session(req, res, next)));
  // Signed-in pages must never come from a cache (Back after sign-out would show them).
  app.use((req, res, next) => {
    if (req.principal) res.set('Cache-Control', 'no-store');
    next();
  });
  app.use(
    csrfProtection({
      secret: config.SESSION_SECRET,
      sessionId: auth.sessionId,
      // Same rule as the session cookie: only plain-HTTP development drops Secure and __Host-.
      secureCookie: config.NODE_ENV !== 'development',
    }),
  );

  await registerModules(app);

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
