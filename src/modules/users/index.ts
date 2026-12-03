import type { Request, RequestHandler, Router } from 'express';
import { getAuth, type Auth } from '../../auth/index.js';
import { allowAnonymous, secureRouter } from '../../middleware/authz.js';
import { loginRateLimit } from '../../middleware/rate-limit.js';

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
