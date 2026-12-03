import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { csrfProtection } from '../../src/middleware/csrf.js';
import { errorHandler } from '../../src/middleware/errors.js';

const SECRET = 'csrf-test-secret-csrf-test-secret-123456';
const COOKIE = '__Host-triago_pre';

/** Stand-in for real sessions (task 1.3): the session id comes from a test header. */
function buildApp() {
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use(express.json());
  app.use(
    csrfProtection({ secret: SECRET, sessionId: (req) => req.get('x-test-session') || undefined }),
  );
  app.get('/form', (_req, res) => {
    res.json({ token: res.locals.csrfToken as string });
  });
  app.get('/plain', (_req, res) => {
    res.json({ ok: true });
  });
  app.all('/action', (_req, res) => {
    res.json({ ok: true });
  });
  app.use(errorHandler);
  return app;
}

let server: Server;
let base: string;
beforeAll(() => {
  server = buildApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.close();
});
afterEach(() => {
  vi.restoreAllMocks();
});

/** Gets a token (and the pre-session cookie, when there is no session). */
async function getToken(session?: string): Promise<{ token: string; cookie: string }> {
  const res = await fetch(`${base}/form`, {
    headers: session ? { 'x-test-session': session } : {},
  });
  const { token } = (await res.json()) as { token: string };
  const setCookie = res.headers.get('set-cookie') ?? '';
  return { token, cookie: setCookie.split(';')[0] ?? '' };
}

function post(headers: Record<string, string>, body?: string, method = 'POST') {
  return fetch(`${base}/action`, { method, headers, ...(body === undefined ? {} : { body }) });
}

describe('1.5 CSRF: token issuing', () => {
  it('issues a token and a hardened pre-session cookie when a page asks for one', async () => {
    const res = await fetch(`${base}/form`);
    const { token } = (await res.json()) as { token: string };
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/);
    const setCookie = res.headers.get('set-cookie') ?? '';
    expect(setCookie.startsWith(`${COOKIE}=`)).toBe(true);
    expect(setCookie).toMatch(/;\s*Path=\/(;|$)/);
    expect(setCookie).toMatch(/;\s*HttpOnly/i);
    expect(setCookie).toMatch(/;\s*Secure/i);
    expect(setCookie).toMatch(/;\s*SameSite=Lax/i);
    expect(setCookie).not.toMatch(/Domain=/i);
  });

  it('does not set a cookie on responses that never use the token', async () => {
    const res = await fetch(`${base}/plain`);
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it('does not set the pre-session cookie when a session exists', async () => {
    const res = await fetch(`${base}/form`, { headers: { 'x-test-session': 'sess-1' } });
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it('refuses to start with a weak secret', () => {
    expect(() => csrfProtection({ secret: 'short' })).toThrow(/32/);
  });
});

describe('1.5 CSRF: safe methods pass without a token', () => {
  it.each(['GET', 'HEAD', 'OPTIONS'])('%s', async (method) => {
    const res = await fetch(`${base}/action`, { method });
    expect(res.status).toBe(200);
  });
});

describe('1.5 CSRF: missing or invalid tokens are rejected with 403', () => {
  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('%s with no token', async (method) => {
    const { cookie } = await getToken();
    const res = await post({ cookie }, undefined, method);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Invalid or missing CSRF token' });
  });

  it('rejects a valid token sent without its cookie (no binding)', async () => {
    const { token } = await getToken();
    expect((await post({ 'x-csrf-token': token })).status).toBe(403);
  });

  it("rejects a token that belongs to someone else's pre-session", async () => {
    const mine = await getToken();
    const theirs = await getToken();
    const res = await post({ cookie: mine.cookie, 'x-csrf-token': theirs.token });
    expect(res.status).toBe(403);
  });

  it('rejects a tampered signature', async () => {
    const { token, cookie } = await getToken();
    const [random, mac] = token.split('.') as [string, string];
    const flipped = (mac[0] === 'A' ? 'B' : 'A') + mac.slice(1);
    expect((await post({ cookie, 'x-csrf-token': `${random}.${flipped}` })).status).toBe(403);
  });

  it.each([
    ['no separator', (t: string) => t.replace('.', '')],
    ['extra part', (t: string) => `${t}.x`],
    ['short part', (t: string) => t.slice(0, -1)],
    ['bad characters', (t: string) => `${t.slice(0, -1)}+`],
    ['empty parts', () => '.'],
  ])('rejects a malformed token (%s)', async (_name, mangle) => {
    const { token, cookie } = await getToken();
    expect((await post({ cookie, 'x-csrf-token': mangle(token) })).status).toBe(403);
  });

  it('rejects a forged cookie that is not a well-formed pre-session value', async () => {
    const { token } = await getToken();
    const res = await post({ cookie: `${COOKIE}=attacker`, 'x-csrf-token': token });
    expect(res.status).toBe(403);
  });

  it('rejects cross-site and same-site requests even with a valid token', async () => {
    const { token, cookie } = await getToken();
    for (const site of ['cross-site', 'same-site']) {
      const res = await post({ cookie, 'x-csrf-token': token, 'sec-fetch-site': site });
      expect(res.status).toBe(403);
    }
  });

  it('never logs the submitted token or the cookie', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const previous = process.env.LOG_LEVEL;
    process.env.LOG_LEVEL = 'debug';
    try {
      const { token, cookie } = await getToken();
      await post({ cookie, 'x-csrf-token': `${token}x` });
      const logged = spy.mock.calls.flat().join('\n');
      expect(logged).toContain('csrf check failed');
      expect(logged).not.toContain(token);
      expect(logged).not.toContain(cookie.split('=')[1]);
    } finally {
      process.env.LOG_LEVEL = previous;
    }
  });
});

describe('1.5 CSRF: valid tokens are accepted', () => {
  it('in the X-CSRF-Token header', async () => {
    const { token, cookie } = await getToken();
    expect((await post({ cookie, 'x-csrf-token': token })).status).toBe(200);
  });

  it('in the _csrf form field', async () => {
    const { token, cookie } = await getToken();
    const res = await post(
      { cookie, 'content-type': 'application/x-www-form-urlencoded' },
      new URLSearchParams({ _csrf: token, note: 'hi' }).toString(),
    );
    expect(res.status).toBe(200);
  });

  it('from same-origin requests and user-initiated navigations', async () => {
    const { token, cookie } = await getToken();
    for (const site of ['same-origin', 'none']) {
      const res = await post({ cookie, 'x-csrf-token': token, 'sec-fetch-site': site });
      expect(res.status).toBe(200);
    }
  });

  it('many times within the same session (per-session, not single-use)', async () => {
    const { token, cookie } = await getToken();
    for (let i = 0; i < 3; i++) {
      expect((await post({ cookie, 'x-csrf-token': token })).status).toBe(200);
    }
  });
});

describe('1.5 CSRF: binding to real sessions through the SessionIdProvider', () => {
  it('accepts a token for the same session', async () => {
    const { token } = await getToken('sess-1');
    const res = await post({ 'x-test-session': 'sess-1', 'x-csrf-token': token });
    expect(res.status).toBe(200);
  });

  it('rejects a token from another session', async () => {
    const { token } = await getToken('sess-1');
    const res = await post({ 'x-test-session': 'sess-2', 'x-csrf-token': token });
    expect(res.status).toBe(403);
  });

  it('rejects a pre-login token after login (new session, new token)', async () => {
    const { token, cookie } = await getToken();
    const res = await post({ cookie, 'x-test-session': 'sess-1', 'x-csrf-token': token });
    expect(res.status).toBe(403);
  });

  it('does not reveal the session id in the token', async () => {
    const { token } = await getToken('my-session-id');
    expect(Buffer.from(token.replace('.', ''), 'base64url').toString('latin1')).not.toContain(
      'my-session-id',
    );
  });
});
