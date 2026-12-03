import { Router, type RequestHandler } from 'express';
import { getAuth, type Auth } from '../../auth/index.js';

/** Routes are `/login` and `/logout` at the site root. */
export const mountPath = '/';

export interface UsersRouterOptions {
  /**
   * Run before the login handler, in order. Pass the per-IP and per-account limiters here.
   * The request body is already parsed, so an account key can read `req.body.email`.
   */
  loginLimiters?: RequestHandler[];
}

export function createUsersRouter(auth: Auth, { loginLimiters = [] }: UsersRouterOptions = {}) {
  const router = Router();
  router.post('/login', ...loginLimiters, auth.login);
  router.post('/logout', auth.logout);
  return router;
}

/*
 * INTEGRATION POINT (task 1.5, PR #8): login throttling per IP and per account.
 * `loginRateLimit()` is not on main yet. Once it is, replace `loginLimiters` below with:
 *
 *   import { loginRateLimit } from '../../middleware/rate-limit.js';
 *   const accountKey = (req: Request) =>
 *     'acct:' + String((req.body as { email?: unknown } | undefined)?.email ?? '').trim().toLowerCase();
 *   const loginLimiters = [loginRateLimit(), loginRateLimit({ key: accountKey })];
 *
 * Until then, login is NOT throttled. Do not deploy without it.
 */
const loginLimiters: RequestHandler[] = [];

export const router = createUsersRouter(getAuth(), { loginLimiters });
