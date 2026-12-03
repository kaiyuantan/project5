import { fileURLToPath } from 'node:url';
import express, { Router } from 'express';

/** Where the design foundation and brand files live (src/public, copied to dist/public on build). */
const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));

/** Brand and design files: stylesheets and SVGs in two folders only. Anything else is a 404. */
const ALLOWED = /^\/(css|brand)\/[a-z0-9][a-z0-9._-]*\.(css|svg)$/;

/**
 * Serves the shared stylesheets and brand files at /static from our own origin (the CSP allows
 * nothing else). They are public by design: the sign-in and error pages need them before
 * anyone is signed in, and they hold no data. Mount before the session middleware so asset
 * requests never touch the database. `no-cache` means browsers revalidate with the ETag.
 */
export function staticAssets(): Router {
  const router = Router();
  router.use((req, _res, next) => {
    // Not ours: skip the static handler and let the request fall through to the app.
    if ((req.method !== 'GET' && req.method !== 'HEAD') || !ALLOWED.test(req.path)) next('router');
    else next();
  });
  router.use(
    express.static(PUBLIC_DIR, {
      dotfiles: 'deny',
      index: false,
      redirect: false,
      fallthrough: true,
      setHeaders: (res) => res.setHeader('Cache-Control', 'public, no-cache'),
    }),
  );
  return router;
}
