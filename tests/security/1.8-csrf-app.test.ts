/**
 * Task 1.8: CSRF, black-box against the real app (createApp(), real Postgres schema).
 * Unit-level behaviour of the middleware is in 1.5-csrf.test.ts; this file checks that the
 * app as wired protects every state-changing route it actually mounts.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  Client,
  CSRF_FAILED,
  describeWithDb,
  mountedRoutes,
  multipart,
  PRE_SESSION_COOKIE,
  SESSION_COOKIE,
  startTestApp,
  VALID_CASE,
  type Reply,
  type RequestOptions,
  type TestApp,
} from './1.8-harness.js';

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * A well-formed request body for each state-changing route, and what a level1 user gets when
 * it passes CSRF. A new POST/PUT/PATCH/DELETE route must be added here (a test checks).
 */
const STATE_CHANGING: Record<string, { body: () => RequestOptions; passes: number }> = {
  // Wrong password: passes CSRF and reaches the password check (401), not a 403.
  'POST /login': {
    body: () => ({ json: { email: 'nobody@example.test', password: 'x' } }),
    passes: 401,
  },
  'POST /logout': { body: () => ({}), passes: 204 },
  'POST /cases': { body: () => ({ form: VALID_CASE }), passes: 303 },
};

const routeOf = (key: string) => key.split(' ') as [string, string];

describeWithDb('1.8 CSRF on the real app', () => {
  let t: TestApp;
  let ip = 0;
  /** Each client gets its own source address, so the login limiters never get in the way. */
  const fresh = () => t.client(`127.0.9.${++ip}`);
  // A new level1 user each time: the per-account login limit counts successful logins too.
  const signedIn = async () => fresh().signIn(await t.addUser('level1'));
  const caseCount = async () =>
    Number((await t.db.query<{ n: string }>('SELECT count(*) AS n FROM cases')).rows[0]!.n);
  const send = (c: Client, key: string, extra: RequestOptions = {}): Promise<Reply> => {
    const [method, path] = routeOf(key);
    const base = STATE_CHANGING[key]!.body();
    return c.request(method, path, {
      ...base,
      ...extra,
      headers: { ...base.headers, ...extra.headers },
    });
  };
  const expectRefused = (r: Reply, label: string) => {
    expect([label, r.status]).toEqual([label, 403]);
    expect(r.json()).toEqual(CSRF_FAILED);
  };

  beforeAll(async () => {
    t = await startTestApp('test_1_8_csrf_app');
  }, 60_000);
  afterAll(async () => {
    await t?.close();
  });

  it('knows every state-changing route the app mounts', () => {
    const mounted = mountedRoutes(t.app).filter((r) => !SAFE.has(routeOf(r)[0]));
    expect(mounted).toEqual(Object.keys(STATE_CHANGING).sort());
  });

  it('refuses every state-changing route without a token, signed in or not', async () => {
    for (const key of Object.keys(STATE_CHANGING)) {
      const anon = fresh();
      await anon.csrfToken(); // has the pre-session cookie, just doesn't send the token
      expectRefused(await send(anon, key), `anonymous ${key}`);
      // The session cookie alone (what a cross-site form would carry) is not enough.
      const user = await signedIn();
      expectRefused(await send(user, key), `signed in ${key}`);
      expectRefused(
        await send(user, key, { headers: { 'x-csrf-token': 'not-a-token' } }),
        `garbage ${key}`,
      );
    }
  });

  it('accepts every state-changing route with a token fetched like a browser', async () => {
    for (const key of Object.keys(STATE_CHANGING)) {
      const user = await signedIn();
      const token = await user.csrfToken();
      const r = await send(user, key, { headers: { 'x-csrf-token': token } });
      expect([key, r.status]).toEqual([key, STATE_CHANGING[key]!.passes]);
    }
  });

  it('accepts the token in the hidden _csrf form field too (no-JavaScript form post)', async () => {
    const user = await signedIn();
    const token = await user.csrfToken();
    const r = await user.request('POST', '/cases', { form: { ...VALID_CASE, _csrf: token } });
    expect(r.status).toBe(303);
  });

  it('a refused request has no side effect: no case saved, no logout', async () => {
    const user = await signedIn();
    const before = await caseCount();
    expectRefused(await send(user, 'POST /cases'), 'case');
    expect(await caseCount()).toBe(before);
    // A forged logout must not end the session (logout CSRF).
    expectRefused(await send(user, 'POST /logout'), 'logout');
    expect((await user.request('GET', '/cases/new')).status).toBe(200);
  });

  it('a token fetched before login stops working after login (bound to the session)', async () => {
    const c = fresh();
    const preLogin = await c.csrfToken();
    const login = await c.request('POST', '/login', {
      json: { email: t.users.level1.email, password: t.users.level1.password },
      headers: { 'x-csrf-token': preLogin },
    });
    expect(login.status).toBe(200);
    expect(c.sessionCookie).toBeDefined();

    const before = await caseCount();
    expectRefused(
      await c.request('POST', '/cases', {
        form: VALID_CASE,
        headers: { 'x-csrf-token': preLogin },
      }),
      'pre-login token',
    );
    expect(await caseCount()).toBe(before);
    // A fresh page load gives a token for the new session.
    const r = await c.request('POST', '/cases', {
      form: VALID_CASE,
      headers: { 'x-csrf-token': await c.csrfToken() },
    });
    expect(r.status).toBe(303);
  });

  it("one session's token does not work with another session's cookie", async () => {
    const alice = await signedIn();
    const mallory = await signedIn(); // same user, different session: still must not match
    const malloryToken = await mallory.csrfToken();
    expectRefused(
      await alice.request('POST', '/cases', {
        form: VALID_CASE,
        headers: { 'x-csrf-token': malloryToken },
      }),
      'cross-session token',
    );
  });

  it('a token is useless without the cookie it is bound to', async () => {
    const victim = fresh();
    const token = await victim.csrfToken();
    // The attacker knows the token but cannot send the victim's httpOnly pre-session cookie.
    const attacker = fresh();
    await attacker.csrfToken(); // has a pre-session cookie of its own
    expectRefused(
      await send(attacker, 'POST /login', { headers: { 'x-csrf-token': token } }),
      'other cookie',
    );
    expectRefused(
      await send(victim, 'POST /login', { headers: { 'x-csrf-token': token }, noCookies: true }),
      'no cookie',
    );
  });

  it('after logout the old session token no longer works', async () => {
    const user = await signedIn();
    const token = await user.csrfToken();
    const sid = user.sessionCookie!;
    expect((await send(user, 'POST /logout', { headers: { 'x-csrf-token': token } })).status).toBe(
      204,
    );
    // Replay with the dead session cookie and its token: the session is gone, so is the binding.
    const replay = await user.request('POST', '/cases', {
      form: VALID_CASE,
      headers: {
        'x-csrf-token': token,
        cookie: `${SESSION_COOKIE}=${sid}; ${PRE_SESSION_COOKIE}=${user.cookies.get(PRE_SESSION_COOKIE) ?? ''}`,
      },
    });
    expectRefused(replay, 'dead session token');
  });

  it('refuses cross-site and same-site requests even with a valid token', async () => {
    for (const site of ['cross-site', 'same-site']) {
      for (const key of Object.keys(STATE_CHANGING)) {
        const user = await signedIn();
        const token = await user.csrfToken();
        const r = await send(user, key, {
          headers: { 'x-csrf-token': token, 'sec-fetch-site': site },
        });
        expectRefused(r, `${site} ${key}`);
        // And the session is still alive afterwards (a cross-site logout did nothing).
        expect((await user.request('GET', '/cases/new')).status).toBe(200);
      }
    }
  });

  it('allows same-origin and user-initiated (none) requests with a valid token', async () => {
    for (const site of ['same-origin', 'none']) {
      const user = await signedIn();
      const token = await user.csrfToken();
      const r = await send(user, 'POST /cases', {
        headers: { 'x-csrf-token': token, 'sec-fetch-site': site },
      });
      expect([site, r.status]).toEqual([site, 303]);
    }
  });

  it('a multipart post cannot smuggle the token in the body: only the header counts', async () => {
    const user = await signedIn();
    const token = await user.csrfToken();
    const before = await caseCount();
    const { body, contentType } = multipart({ ...VALID_CASE, _csrf: token });
    const r = await user.request('POST', '/cases', {
      body,
      headers: { 'content-type': contentType },
    });
    expectRefused(r, 'multipart body token');
    expect(await caseCount()).toBe(before);
  });

  it('other methods on existing paths are refused before anything else runs', async () => {
    const user = await signedIn();
    for (const method of ['PUT', 'PATCH', 'DELETE']) {
      for (const path of ['/cases', '/login', '/logout', '/cases/new']) {
        expectRefused(await user.request(method, path), `${method} ${path}`);
      }
    }
  });
});
