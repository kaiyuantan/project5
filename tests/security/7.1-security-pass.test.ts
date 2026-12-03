/**
 * Task 7.1: the quick security pass. Regression tests for what the pass fixed, plus checks per
 * route class that the existing tests did not cover end to end:
 *
 * - security headers on every route class of the real app: HTML page (signed out and signed in),
 *   JSON error, public static asset, and screenshot download
 * - the routes that call the model (POST /cases screens the case, POST /suggestions/:caseId
 *   generates) are rate limited per person
 * - every router the app mounts is a secureRouter, except the public /static asset router
 * - the sign-in page's `next` redirect cannot leave the site (tab/newline trick)
 */
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import vm from 'node:vm';
import express, { type Request } from 'express';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { isSecureRouter } from '../../src/middleware/authz.js';
import { errorHandler } from '../../src/middleware/errors.js';
import { CONTENT_SECURITY_POLICY } from '../../src/middleware/headers.js';
import { aiRateLimit, byPrincipal } from '../../src/middleware/rate-limit.js';
import {
  describeWithDb,
  multipart,
  startTestApp,
  TINY_PNG,
  VALID_CASE,
  type Client,
  type Reply,
  type TestApp,
} from './1.8-harness.js';

// ---------------------------------------------------------------------------------------------
// The AI limiter on its own

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

/** POST /ai behind aiRateLimit(); the x-who header becomes req.principal (none if absent). */
function serveAi(max: number) {
  const app = express();
  app.use((req, _res, next) => {
    const who = req.get('x-who');
    if (who) req.principal = { id: who, type: 'user', displayName: who };
    next();
  });
  app.post('/ai', aiRateLimit({ max }), (_req, res) => {
    res.json({ ok: true });
  });
  app.use(errorHandler);
  const server = app.listen(0);
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return (who?: string) =>
    fetch(`${base}/ai`, { method: 'POST', headers: who ? { 'x-who': who } : {} });
}

describe('7.1 aiRateLimit', () => {
  it('counts per person, so one person over the limit does not block another', async () => {
    const call = serveAi(2);
    expect((await call('alice')).status).toBe(200);
    expect((await call('alice')).status).toBe(200);
    const blocked = await call('alice');
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await call('bob')).status).toBe(200);
  });

  it('keys by principal id, and by IP only when there is no principal', () => {
    const req = (principal: unknown, ip = '10.0.0.1') =>
      ({ principal, ip, socket: {} }) as unknown as Request;
    expect(byPrincipal(req({ id: 'p1' }))).toBe('p:p1');
    expect(byPrincipal(req({ id: 'p1' }, '10.0.0.2'))).toBe('p:p1');
    expect(byPrincipal(req(null))).toBe('ip:10.0.0.1');
    // A principal id can never collide with an IP key.
    expect(byPrincipal(req({ id: 'ip:10.0.0.1' }))).not.toBe(byPrincipal(req(null)));
  });
});

// ---------------------------------------------------------------------------------------------
// The sign-in page's redirect after login (src/modules/users/views/login.client.js)

const LOGIN_SCRIPT = readFileSync(
  new URL('../../src/modules/users/views/login.client.js', import.meta.url),
  'utf8',
);

/** Runs the sign-in script as a browser would, signs in, and returns where it navigates. */
async function landingAfterLogin(search: string): Promise<string | undefined> {
  let submit: ((event: { preventDefault(): void }) => Promise<void>) | undefined;
  let assigned: string | undefined;
  const element = {
    hidden: true,
    textContent: '',
    addEventListener: (_type: string, fn: typeof submit) => (submit = fn),
  };
  const context = {
    document: { getElementById: () => element },
    window: {
      location: {
        search,
        origin: 'https://triago.example',
        assign: (to: string) => (assigned = to),
      },
    },
    FormData: class {
      get = () => 'x';
    },
    fetch: () => Promise.resolve({ ok: true, status: 200 }),
    URL,
    URLSearchParams,
  };
  vm.runInNewContext(LOGIN_SCRIPT, context);
  await submit!({ preventDefault: () => undefined });
  return assigned;
}

describe('7.1 sign-in redirect stays on this site', () => {
  it.each([
    ['?next=%2Fcases%2Fnew', '/cases/new'],
    ['?next=%2Fcases%3Fstatus%3Dnew', '/cases?status=new'],
    ['', '/'],
  ])('goes to a same-site path (%s)', async (search, want) => {
    expect(await landingAfterLogin(search)).toBe(want);
  });

  it.each([
    '?next=%2F%2Fevil.example',
    '?next=%2F%5Cevil.example',
    // The URL parser drops tabs and newlines: these would become //evil.example.
    '?next=%2F%09%2Fevil.example',
    '?next=%2F%0A%2Fevil.example',
    '?next=%2F%0D%2Fevil.example',
    '?next=https%3A%2F%2Fevil.example',
    '?next=javascript%3Aalert(1)',
    '?next=%2Flogin',
    '?next=%2Flogin%3Fnext%3D%2F%2Fevil.example',
  ])('never leaves the site or loops to sign-in (%s)', async (search) => {
    expect(await landingAfterLogin(search)).toBe('/');
  });
});

// ---------------------------------------------------------------------------------------------
// The real app

/** The headers every response must carry, whatever produced it. */
function expectBaseHeaders(r: Reply, label: string): void {
  const h = r.headers;
  expect([label, h['x-content-type-options']]).toEqual([label, 'nosniff']);
  expect([label, h['x-frame-options']]).toEqual([label, 'DENY']);
  expect([label, h['referrer-policy']]).toEqual([label, 'no-referrer']);
  expect([label, h['cross-origin-resource-policy']]).toEqual([label, 'same-origin']);
  expect([label, h['strict-transport-security']]).toEqual([
    label,
    'max-age=31536000; includeSubDomains',
  ]);
  expect([label, h['x-powered-by']]).toEqual([label, undefined]);
  expect([label, String(h['content-security-policy'])]).not.toEqual([
    label,
    expect.stringMatching(/unsafe-/),
  ]);
}

describeWithDb('7.1 security pass on the real app', () => {
  let t: TestApp;
  let level1: Client;
  let level2: Client;
  let attachmentUrl = '';
  let caseId = '';
  let ip = 0;
  const fresh = () => t.client(`127.0.71.${++ip}`);

  beforeAll(async () => {
    t = await startTestApp('test_1_8_7_1_security_pass');
    level1 = await fresh().signIn(t.users.level1);
    level2 = await fresh().signIn(t.users.level2);
    const token = await level1.csrfToken();
    const { body, contentType } = multipart(VALID_CASE, {
      field: 'screenshot',
      filename: 'shot.png',
      type: 'image/png',
      bytes: TINY_PNG,
    });
    const created = await level1.request('POST', '/cases', {
      body,
      headers: { 'content-type': contentType, 'x-csrf-token': token },
    });
    expect(created.status).toBe(303);
    const { rows } = await t.db.query<{ caseId: string; attachmentId: string }>(
      `SELECT a.case_id AS "caseId", a.id AS "attachmentId" FROM attachments a`,
    );
    caseId = rows[0]!.caseId;
    attachmentUrl = `/cases/${caseId}/attachments/${rows[0]!.attachmentId}`;
  }, 60_000);

  afterAll(async () => {
    await t?.close();
  });

  describe('headers per route class', () => {
    it('HTML page, signed out: strict CSP, no caching of the token-bearing page', async () => {
      const r = await fresh().request('GET', '/login');
      expect(r.status).toBe(200);
      expectBaseHeaders(r, 'login');
      expect(r.headers['content-security-policy']).toBe(CONTENT_SECURITY_POLICY);
      expect(r.headers['cache-control']).toBe('no-store');
    });

    it('HTML pages, signed in: never cached', async () => {
      for (const [who, path] of [
        [level1, '/cases'],
        [level1, `/cases/${caseId}`],
        [level1, '/cases/new'],
        [level2, `/suggestions/${caseId}`],
      ] as const) {
        const r = await who.request('GET', path);
        expect([path, r.status]).toEqual([path, 200]);
        expectBaseHeaders(r, path);
        expect([path, r.headers['content-security-policy']]).toEqual([
          path,
          CONTENT_SECURITY_POLICY,
        ]);
        expect([path, r.headers['cache-control']]).toEqual([path, 'no-store']);
      }
    });

    it('JSON errors (401, 403, 404) carry the headers and leak nothing', async () => {
      const json = { accept: 'application/json' };
      const cases: [Client, string, number][] = [
        [fresh(), '/cases', 401],
        [level1, '/admin/dashboard', 403],
        [level1, '/no-such-route', 404],
      ];
      for (const [who, path, status] of cases) {
        const r = await who.request('GET', path, { headers: json });
        expect([path, r.status]).toEqual([path, status]);
        expectBaseHeaders(r, path);
        expect(r.headers['content-type']).toMatch(/^application\/json/);
        expect(Object.keys(r.json() as object)).toEqual(['error']);
      }
    });

    it('static assets: public brand files only, revalidated, same headers', async () => {
      for (const path of ['/static/css/base.css', '/static/brand/logo.svg']) {
        const r = await fresh().request('GET', path);
        expect([path, r.status]).toEqual([path, 200]);
        expectBaseHeaders(r, path);
        // An SVG opened directly still runs under the page CSP, so no script in it could run.
        expect(r.headers['content-security-policy']).toBe(CONTENT_SECURITY_POLICY);
        expect(r.headers['cache-control']).toBe('public, no-cache');
        expect(r.headers['set-cookie']).toBeUndefined();
      }
      for (const path of [
        '/static/css/../../app.ts',
        '/static/%2e%2e/app.ts',
        '/static/css/missing.js',
        '/static/brand/.hidden.svg',
        '/static/modules/cases/routes.ts',
      ]) {
        expect([path, (await fresh().request('GET', path)).status]).toEqual([path, 404]);
      }
    });

    it('screenshot download: verified type, fixed name, sandboxed, never cached', async () => {
      const r = await level1.request('GET', attachmentUrl);
      expect(r.status).toBe(200);
      expectBaseHeaders(r, 'attachment');
      expect(r.headers['content-type']).toBe('image/png');
      expect(r.headers['content-disposition']).toBe('inline; filename="screenshot.png"');
      expect(r.headers['content-security-policy']).toBe("default-src 'none'; sandbox");
      expect(r.headers['cache-control']).toBe('private, no-store');
    });
  });

  it('every router the app mounts is a secureRouter, except the public /static assets', () => {
    type Layer = { rawPath?: unknown; handle?: { stack?: unknown } };
    const stack = (t.app as unknown as { router: { stack: Layer[] } }).router.stack;
    const routers = stack.filter((l) => Array.isArray(l.handle?.stack));
    const plain = routers.filter((l) => !isSecureRouter(l.handle)).map((l) => l.rawPath);
    expect(plain).toEqual(['/static']);
    expect(routers.length).toBeGreaterThan(1);
  });

  describe('the routes that call the model are rate limited per person', () => {
    const LIMIT = 20;

    it('POST /suggestions/:caseId (generation): 429 after the limit, others unaffected', async () => {
      const me = await fresh().signIn(await t.addUser('level2'));
      const token = await me.csrfToken();
      const generate = (c: Client, tok: string) =>
        c.request('POST', `/suggestions/${caseId}`, { form: {}, headers: { 'x-csrf-token': tok } });
      for (let i = 0; i < LIMIT; i++) expect((await generate(me, token)).status).toBe(303);
      const before = await t.db.query('SELECT 1 FROM suggestions');
      const blocked = await generate(me, token);
      expect(blocked.status).toBe(429);
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
      // Refused before the generator ran: nothing new stored.
      expect((await t.db.query('SELECT 1 FROM suggestions')).rowCount).toBe(before.rowCount);

      const other = await fresh().signIn(await t.addUser('level2'));
      expect((await generate(other, await other.csrfToken())).status).toBe(303);
    });

    it('POST /cases (screening): 429 after the limit and the case is not saved', async () => {
      const user = await t.addUser('level1');
      const me = await fresh().signIn(user);
      const token = await me.csrfToken();
      const submit = () =>
        me.request('POST', '/cases', { form: VALID_CASE, headers: { 'x-csrf-token': token } });
      for (let i = 0; i < LIMIT; i++) expect((await submit()).status).toBe(303);
      expect((await submit()).status).toBe(429);
      const { rows } = await t.db.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM cases WHERE created_by = $1',
        [user.id],
      );
      expect(rows[0]!.n).toBe(LIMIT);
    });
  });
});
