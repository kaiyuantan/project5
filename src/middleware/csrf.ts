import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Request, RequestHandler, Response } from 'express';
import { logger } from '../config/logger.js';
import { HttpError } from './errors.js';

/**
 * CSRF protection: OWASP "signed double-submit / HMAC token" bound to the session,
 * plus a Fetch Metadata check as defence in depth.
 *
 * Usage (in app.ts, after the body parsers and after sessions, before the modules):
 *
 *   app.use(csrfProtection({ secret: config.SESSION_SECRET, sessionId: (req) => req.session?.id }));
 *
 * Views put `res.locals.csrfToken` in a hidden `_csrf` form field; JavaScript sends it
 * in the `X-CSRF-Token` header. Every method except GET, HEAD and OPTIONS must carry a
 * valid token or it is rejected with 403. Multipart forms must send the header,
 * because the body is not parsed yet when this middleware runs.
 */

/**
 * Returns a value that is secret, server-side and changes with every login session
 * (the session id), or undefined when the request has no session.
 * Task 1.3 plugs real sessions in here; until then everyone uses the pre-session.
 */
export type SessionIdProvider = (req: Request) => string | undefined;

export interface CsrfOptions {
  /** Server-side secret, at least 32 characters (SESSION_SECRET). */
  secret: string;
  /** Defaults to "no session", so the pre-session cookie is used for everyone. */
  sessionId?: SessionIdProvider;
  /** Secure + __Host- cookie prefix. Default true; only turn off for plain-HTTP dev setups. */
  secureCookie?: boolean;
}

export const CSRF_HEADER = 'x-csrf-token';
export const CSRF_FIELD = '_csrf';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const RANDOM_BYTES = 32;
const B64URL_32 = /^[A-Za-z0-9_-]{43}$/; // base64url of exactly 32 bytes, no padding
const PRE_SESSION_COOKIE = 'triago_pre';

/**
 * Before login there is no session, so we bind tokens to a random "pre-session" value
 * kept in an httpOnly cookie (this also stops login CSRF). With the __Host- prefix the
 * cookie can't be planted from a sibling subdomain. Real sessions take over when present.
 */
function preSessionCookieName(secure: boolean): string {
  return secure ? `__Host-${PRE_SESSION_COOKIE}` : PRE_SESSION_COOKIE;
}

function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq !== -1 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return undefined;
}

function lengthPrefixed(...fields: Buffer[]): Buffer {
  return Buffer.concat(
    fields.flatMap((f) => {
      const len = Buffer.alloc(4);
      len.writeUInt32BE(f.length);
      return [len, f];
    }),
  );
}

export function csrfProtection(options: CsrfOptions): RequestHandler {
  if (typeof options.secret !== 'string' || options.secret.length < 32) {
    throw new Error('csrfProtection: secret must be at least 32 characters');
  }
  // Separate key per purpose, so CSRF tokens can never double as session signatures.
  const key = createHmac('sha256', options.secret).update('triago:csrf:v1').digest();
  const getSessionId = options.sessionId ?? (() => undefined);
  const secure = options.secureCookie ?? true;
  const cookieName = preSessionCookieName(secure);

  const mac = (binding: string, random: Buffer): Buffer =>
    createHmac('sha256', key)
      .update(lengthPrefixed(Buffer.from(binding, 'utf8'), random))
      .digest();

  /** The value the token is bound to, or undefined if the request has none. */
  const currentBinding = (req: Request): string | undefined => {
    const sid = getSessionId(req);
    if (sid) return `s:${sid}`;
    const pre = readCookie(req, cookieName);
    return pre && B64URL_32.test(pre) ? `p:${pre}` : undefined;
  };

  const issue = (req: Request, res: Response): string => {
    let binding = currentBinding(req);
    if (!binding) {
      const pre = randomBytes(RANDOM_BYTES).toString('base64url');
      if (!res.headersSent) {
        res.cookie(cookieName, pre, { httpOnly: true, secure, sameSite: 'lax', path: '/' });
      }
      binding = `p:${pre}`;
    }
    const random = randomBytes(RANDOM_BYTES);
    return `${random.toString('base64url')}.${mac(binding, random).toString('base64url')}`;
  };

  /** Returns why the request fails, or undefined if it is valid. Never throws. */
  const rejectReason = (req: Request): string | undefined => {
    const site = req.get('sec-fetch-site');
    // Browsers that send Fetch Metadata tell us outright when a request is cross-site.
    // Sibling subdomains are not trusted either.
    if (site === 'cross-site' || site === 'same-site') return 'cross-site request';

    const submitted = submittedToken(req);
    if (!submitted) return 'missing token';
    const parts = submitted.split('.');
    if (parts.length !== 2) return 'malformed token';
    const [randomPart, macPart] = parts as [string, string];
    if (!B64URL_32.test(randomPart) || !B64URL_32.test(macPart)) return 'malformed token';

    const binding = currentBinding(req);
    if (!binding) return 'no session';
    const expected = mac(binding, Buffer.from(randomPart, 'base64url'));
    const actual = Buffer.from(macPart, 'base64url');
    // Both are 32 bytes (checked above), as timingSafeEqual requires.
    return timingSafeEqual(expected, actual) ? undefined : 'invalid token';
  };

  return (req, res, next) => {
    if (SAFE_METHODS.has(req.method)) {
      let token: string | undefined;
      // Lazy on first read. Enumerable on purpose, so res.render() passes csrfToken to
      // views: any rendered page therefore gets a token (and the pre-session cookie).
      // Known limit: two parallel first visits without a cookie each get their own
      // pre-session value and the later Set-Cookie wins, so the earlier tab's token
      // fails once (reload fixes it). Accepted for now.
      Object.defineProperty(res.locals, 'csrfToken', {
        enumerable: true,
        configurable: true,
        get: () => (token ??= issue(req, res)),
      });
      next();
      return;
    }
    const reason = rejectReason(req);
    if (reason) {
      // Never log the token or cookie values.
      logger.warn('csrf check failed', { method: req.method, path: req.path, reason });
      next(new HttpError(403, 'Invalid or missing CSRF token'));
      return;
    }
    next();
  };
}

function submittedToken(req: Request): string | undefined {
  const header = req.get(CSRF_HEADER);
  if (header) return header;
  const body: unknown = req.body;
  if (body && typeof body === 'object') {
    const field = (body as Record<string, unknown>)[CSRF_FIELD];
    if (typeof field === 'string' && field) return field;
  }
  return undefined;
}
