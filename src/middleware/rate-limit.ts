import type { Request, RequestHandler } from 'express';
import { logger } from '../config/logger.js';
import { HttpError } from './errors.js';

/**
 * In-memory fixed-window rate limiter. Fine for a single app process; swap the store
 * for Postgres or Redis if we ever run more than one.
 *
 * Login (task 1.3) mounts it on the POST route only:
 *
 *   import { loginRateLimit } from '../../middleware/rate-limit.js';
 *   router.post('/login', loginRateLimit(), handler);
 *
 * Each call to a factory creates its own counters, so create the limiter once at module
 * load, not per request. Requests over the limit get 429 with a Retry-After header.
 * The key is the client IP, which is only right if TRUST_PROXY matches the deployment.
 */
export interface RateLimitOptions {
  /** Length of the window in milliseconds. */
  windowMs: number;
  /** Requests allowed per key per window. */
  max: number;
  /** What to count by. Default: client IP. */
  key?: (req: Request) => string;
  /** Clock, for tests. */
  now?: () => number;
  /** Upper bound on tracked keys, so an attacker can't exhaust memory. */
  maxKeys?: number;
}

interface Window {
  count: number;
  resetAt: number;
}

const byIp = (req: Request): string => req.ip ?? req.socket.remoteAddress ?? 'unknown';

export function createRateLimiter(options: RateLimitOptions): RequestHandler {
  const { windowMs, max } = options;
  if (!Number.isInteger(windowMs) || windowMs <= 0) throw new Error('windowMs must be > 0');
  if (!Number.isInteger(max) || max <= 0) throw new Error('max must be > 0');
  const keyOf = options.key ?? byIp;
  const now = options.now ?? Date.now;
  const maxKeys = options.maxKeys ?? 10_000;
  if (!Number.isInteger(maxKeys) || maxKeys <= 0) throw new Error('maxKeys must be > 0');
  const windows = new Map<string, Window>();

  // Only expired windows are dropped. Live counters are never evicted: otherwise a flood
  // of new keys could reset a blocked key's count. If the table is still full, new keys
  // are refused (fail closed) until some window expires.
  const sweep = (t: number): void => {
    for (const [k, w] of windows) if (w.resetAt <= t) windows.delete(k);
  };

  return (req, res, next) => {
    const t = now();
    const k = keyOf(req);
    let w = windows.get(k);
    if (!w || w.resetAt <= t) {
      if (!w && windows.size >= maxKeys) sweep(t);
      if (!w && windows.size >= maxKeys) {
        logger.warn('rate limit table full', { method: req.method, path: req.path });
        res.set('Retry-After', String(Math.ceil(windowMs / 1000)));
        next(new HttpError(429, 'Too many requests, try again later'));
        return;
      }
      w = { count: 0, resetAt: t + windowMs };
      windows.delete(k); // re-insert so insertion order tracks the newest window
      windows.set(k, w);
    }
    w.count += 1;
    if (w.count > max) {
      res.set('Retry-After', String(Math.ceil((w.resetAt - t) / 1000)));
      // The key may be an IP or email: don't log it.
      logger.warn('rate limit exceeded', { method: req.method, path: req.path });
      next(new HttpError(429, 'Too many requests, try again later'));
      return;
    }
    next();
  };
}

/** Login: 10 attempts per IP per 15 minutes. Pass overrides for tests or a per-account key. */
export function loginRateLimit(overrides: Partial<RateLimitOptions> = {}): RequestHandler {
  return createRateLimiter({ windowMs: 15 * 60_000, max: 10, ...overrides });
}

/** Counts per signed-in person; falls back to the IP if a route forgot its permission gate. */
export const byPrincipal = (req: Request): string =>
  req.principal ? `p:${req.principal.id}` : `ip:${byIp(req)}`;

/**
 * Routes that call the model (screening on case submit, suggestion generation): 20 requests
 * per person per 10 minutes. Each call costs money and time, so one account (or a stolen
 * session) can't run up the bill or tie up the model. Mount it after the permission gate, so
 * the principal is known:
 *
 *   router.post('/:caseId', requirePermission('suggestion:read'), aiRateLimit(), handler);
 */
export function aiRateLimit(overrides: Partial<RateLimitOptions> = {}): RequestHandler {
  return createRateLimiter({ windowMs: 10 * 60_000, max: 20, key: byPrincipal, ...overrides });
}
