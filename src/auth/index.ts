import { createHash, randomBytes } from 'node:crypto';
import type { Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import { getConfig } from '../config/index.js';
import { logger } from '../config/logger.js';
import { getPool } from '../db/client.js';
import { HttpError } from '../middleware/errors.js';
import { loadPrincipal, type Principal } from '../permissions/index.js';
import { readCookie, serializeSessionCookie, sessionCookieName } from './cookies.js';
import { MAX_PASSWORD_LENGTH, hashPassword, needsRehash, verifyPassword } from './password.js';
import { createPgAuthStore, type AuthStore } from './store.js';

export type { AuthStore } from './store.js';
export { hashPassword } from './password.js';

/** OWASP Session Management: 15 to 30 min idle for low-risk apps, 4 to 8 h absolute for a work day. */
export const DEFAULT_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
export const DEFAULT_ABSOLUTE_TIMEOUT_MS = 8 * 60 * 60 * 1000;
/** `last_seen_at` is written at most this often per session, not on every request. */
const TOUCH_INTERVAL_MS = 60 * 1000;

export const LOGIN_FAILED_MESSAGE = 'Invalid email or password';

export interface AuthOptions {
  store?: AuthStore;
  /** Secure cookie with the `__Host-` prefix. Defaults to true unless NODE_ENV is development. */
  secureCookies?: boolean;
  idleTimeoutMs?: number;
  absoluteTimeoutMs?: number;
  /**
   * Loads the principal and its permissions on every request. Defaults to `loadPrincipal`
   * from src/permissions (task 1.4). Null means unknown or disabled: the session is ended.
   */
  loadPrincipal?: (principalId: string) => Promise<Principal | null>;
  /** Clock, for tests. */
  now?: () => number;
}

export interface Auth {
  /**
   * App-wide middleware: sets `req.principal` (via 1.4's `loadPrincipal`) from a valid session
   * cookie, else leaves it unset. Runs before CSRF and the module routers.
   */
  session: RequestHandler;
  /**
   * The current session's stable id for `csrfProtection({ sessionId })`, or undefined when
   * logged out. It is the stored hash, never the cookie value. Needs `session` to run first.
   */
  sessionId: (req: Request) => string | undefined;
  /** `POST` handler. Body: `{ email, password }`. 200 `{ ok: true }` or 401 with a fixed message. */
  login: RequestHandler;
  /** `POST` handler. Deletes the session row and clears the cookie. Always 204. */
  logout: RequestHandler;
}

const credentials = z.object({
  // Postgres rejects NUL in text; refuse it here as a 400 instead of a database error.
  email: z
    .string()
    .trim()
    .min(1)
    .max(254)
    .refine((s) => !s.includes('\0')),
  password: z.string().min(1).max(MAX_PASSWORD_LENGTH),
});

/** 32 random bytes as base64url: 256 bits, so 43 characters. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function hashToken(token: string): string {
  // The token is 256 random bits, so a fast hash is enough: there is nothing to brute-force.
  return createHash('sha256').update(token).digest('hex');
}

export function createAuth(options: AuthOptions = {}): Auth {
  const store = options.store ?? createPgAuthStore(getPool);
  const secure = options.secureCookies ?? getConfig().NODE_ENV !== 'development';
  const idleMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const absoluteMs = options.absoluteTimeoutMs ?? DEFAULT_ABSOLUTE_TIMEOUT_MS;
  const now = options.now ?? Date.now;
  const load = options.loadPrincipal ?? ((id: string) => loadPrincipal(id));
  const cookieName = sessionCookieName(secure);
  const sessionIds = new WeakMap<Request, string>();

  function readToken(req: Request): string | undefined {
    const value = readCookie(req.headers.cookie, cookieName);
    return value !== undefined && TOKEN_PATTERN.test(value) ? value : undefined;
  }
  function setCookie(res: Response, token: string): void {
    res.append('Set-Cookie', serializeSessionCookie(token, { secure, maxAge: absoluteMs / 1000 }));
  }
  function clearCookie(res: Response): void {
    res.append('Set-Cookie', serializeSessionCookie('', { secure, maxAge: 0 }));
  }

  const session: RequestHandler = async (req, res, next) => {
    const hasCookie = readCookie(req.headers.cookie, cookieName) !== undefined;
    const token = readToken(req);
    if (!token) {
      if (hasCookie) clearCookie(res); // malformed value
      next();
      return;
    }
    const idHash = hashToken(token);
    const found = await store.findSession(idHash);
    const t = now();
    const live =
      found !== undefined &&
      found.expiresAt.getTime() > t &&
      found.lastSeenAt.getTime() + idleMs > t;
    // Loaded fresh on every request, so disabling someone or removing a role applies at once.
    const principal = live ? await load(found.principalId) : null;
    if (!found || !principal) {
      if (found) await store.deleteSession(idHash);
      clearCookie(res);
      next();
      return;
    }
    if (t - found.lastSeenAt.getTime() >= TOUCH_INTERVAL_MS) {
      await store.touchSession(idHash, new Date(t));
    }
    req.principal = principal;
    sessionIds.set(req, idHash);
    next();
  };

  const login: RequestHandler = async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const parsed = credentials.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, 'Email and password are required');
    const { email, password } = parsed.data;

    const record = await store.findLogin(email);
    // Always one full argon2id verify, even for unknown emails (constant-time path).
    const passwordOk = await verifyPassword(record?.passwordHash, password);
    if (!record || !passwordOk || !record.active) {
      logger.warn('login failed', {
        principalId: record?.principalId,
        reason: !record ? 'unknown_email' : !passwordOk ? 'bad_password' : 'disabled',
      });
      res.status(401).json({ error: LOGIN_FAILED_MESSAGE });
      return;
    }

    if (needsRehash(record.passwordHash)) {
      // Best effort: an old hash still verifies, so a failed upgrade must not block the login.
      try {
        await store.updatePasswordHash(record.principalId, await hashPassword(password));
      } catch {
        logger.warn('password rehash failed', { principalId: record.principalId });
      }
    }

    // Session fixation: never reuse a session the browser brought with it.
    const previous = readToken(req);
    if (previous) await store.deleteSession(hashToken(previous));

    const token = randomBytes(32).toString('base64url');
    const createdAt = new Date(now());
    await store.createSession({
      idHash: hashToken(token),
      principalId: record.principalId,
      createdAt,
      expiresAt: new Date(createdAt.getTime() + absoluteMs),
      userAgent: req.get('user-agent')?.slice(0, 512),
    });
    setCookie(res, token);
    logger.info('login succeeded', { principalId: record.principalId });
    res.status(200).json({ ok: true });
  };

  const logout: RequestHandler = async (req, res) => {
    const token = readToken(req);
    if (token) await store.deleteSession(hashToken(token));
    clearCookie(res);
    res.set('Cache-Control', 'no-store').status(204).end();
  };

  return { session, sessionId: (req) => sessionIds.get(req), login, logout };
}

let shared: Auth | undefined;

/** The app's auth instance (Postgres store, config-driven cookies). Use this in app.ts and modules. */
export function getAuth(): Auth {
  shared ??= createAuth();
  return shared;
}
