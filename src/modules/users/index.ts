import { fileURLToPath } from 'node:url';
import type { Request, RequestHandler, Router } from 'express';
import { getAuth, type Auth } from '../../auth/index.js';
import { allowAnonymous, secureRouter } from '../../middleware/authz.js';
import { loginRateLimit } from '../../middleware/rate-limit.js';
import { can } from '../../permissions/index.js';
import { renderLogin } from './views/login.js';

const VIEWS_DIR = fileURLToPath(new URL('./views/', import.meta.url));

/** Routes are `/login` and `/logout` at the site root. */
export const mountPath = '/';

export interface UsersRouterOptions {
  /** Run before the login handler, in order. Defaults to none (tests pass their own). */
  loginLimiters?: RequestHandler[];
}

/** Login and logout are the only public routes: both are explicitly `allowAnonymous()`. */
export function createUsersRouter(
  auth: Auth,
  { loginLimiters = [] }: UsersRouterOptions = {},
): Router {
  const router = secureRouter();
  router.get('/', allowAnonymous(), (req, res) => {
    // Where to land depends on what the person may do, never on a role name: people who log
    // cases go to the form, people who only read reports (admin) to the dashboard, the rest
    // (Level 2) to the case list.
    const who = req.principal;
    if (!who) res.redirect('/login');
    else if (can(who, 'case:create')) res.redirect('/cases/new');
    else if (can(who, 'report:read')) res.redirect('/admin/dashboard');
    else res.redirect('/cases');
  });
  router.get('/login', allowAnonymous(), (_req, res) => {
    res.set('Cache-Control', 'no-store'); // the page carries a CSRF token
    res.type('html').send(renderLogin(String(res.locals.csrfToken ?? '')));
  });
  for (const file of ['login.client.js', 'login.css']) {
    router.get(`/assets/${file}`, allowAnonymous(), (_req, res, next) => {
      res.sendFile(file, { root: VIEWS_DIR }, (err) => err && next(err));
    });
  }
  router.post('/login', allowAnonymous(), ...loginLimiters, auth.login);
  router.post('/logout', allowAnonymous(), auth.logout);
  return router;
}

/** Same normalisation as the lookup (trimmed, case-insensitive), so `A@x` and ` a@X` share a count. */
function accountKey(req: Request): string {
  const email = (req.body as { email?: unknown } | undefined)?.email;
  return 'acct:' + (typeof email === 'string' ? email.trim().toLowerCase() : '');
}

/**
 * Login throttling: 10 attempts per 15 minutes per client IP, then per account. The IP limiter
 * runs first, so one client can't fill the per-account table with made-up emails. Each call
 * creates fresh counters.
 */
export function createLoginLimiters(): RequestHandler[] {
  return [loginRateLimit(), loginRateLimit({ key: accountKey })];
}

export const router = createUsersRouter(getAuth(), { loginLimiters: createLoginLimiters() });
