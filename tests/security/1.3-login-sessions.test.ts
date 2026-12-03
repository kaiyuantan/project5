import { createHash } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import argon2 from 'argon2';
import express, { type RequestHandler } from 'express';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createAuth,
  DEFAULT_ABSOLUTE_TIMEOUT_MS,
  DEFAULT_IDLE_TIMEOUT_MS,
  hashPassword,
  LOGIN_FAILED_MESSAGE,
  type Auth,
  type AuthStore,
} from '../../src/auth/index.js';
import { createPgAuthStore, type NewSession } from '../../src/auth/store.js';
import { migrate } from '../../src/db/migrate.js';
import { csrfProtection } from '../../src/middleware/csrf.js';
import { errorHandler, notFound } from '../../src/middleware/errors.js';
import { isSecureRouter } from '../../src/middleware/authz.js';
import {
  createLoginLimiters,
  createUsersRouter,
  router as usersRouter,
} from '../../src/modules/users/index.js';
import { can, loadPrincipal, type Principal } from '../../src/permissions/index.js';
import { buildPolicy } from '../../src/permissions/policy.js';
import { createPrincipal } from '../../src/permissions/principal.js';

const COOKIE = '__Host-triago_sid';
const PASSWORD = 'correct horse battery staple';
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** A small stand-in for the module permissions, so the tests don't depend on other modules. */
const policy = buildPolicy([
  { key: 'case:create', description: 'Submit a new case', grantedTo: ['level1'] },
  { key: 'case:read:all', description: 'See every case', grantedTo: ['level2', 'admin'] },
  { key: 'user:manage', description: 'Reserved', grantedTo: ['admin'] },
]);
const PERMS = [...policy.declared];

/** What each backing store must offer the shared suite. */
interface Fixture {
  store: AuthStore;
  loadPrincipal(id: string): Promise<Principal | null>;
  addUser(
    email: string,
    opts?: { password?: string; passwordHash?: string; roles?: string[]; active?: boolean },
  ): Promise<string>;
  setActive(principalId: string, active: boolean): Promise<void>;
  sessionRows(): Promise<{ idHash: string; principalId: string; userAgent: string | null }[]>;
  passwordHashOf(principalId: string): Promise<string>;
  reset(): Promise<void>;
  close(): Promise<void>;
}

// ---------- in-memory store (mirrors the Postgres semantics, citext included) ----------
function memoryFixture(): Fixture {
  type U = {
    principalId: string;
    email: string;
    passwordHash: string;
    active: boolean;
    roles: string[];
    lastLoginAt?: Date;
  };
  let users: U[] = [];
  let sessions = new Map<string, NewSession & { lastSeenAt: Date }>();
  let seq = 0;
  const byId = (id: string) => users.find((u) => u.principalId === id);

  const store: AuthStore = {
    async findLogin(email) {
      const u = users.find((x) => x.email.toLowerCase() === email.toLowerCase());
      return u && { principalId: u.principalId, passwordHash: u.passwordHash, active: u.active };
    },
    async createSession(s) {
      sessions.set(s.idHash, { ...s, lastSeenAt: s.createdAt });
      byId(s.principalId)!.lastLoginAt = s.createdAt;
    },
    async findSession(idHash) {
      const s = sessions.get(idHash);
      const u = s && byId(s.principalId);
      if (!s || !u) return undefined;
      return { principalId: s.principalId, lastSeenAt: s.lastSeenAt, expiresAt: s.expiresAt };
    },
    async touchSession(idHash, at) {
      const s = sessions.get(idHash);
      if (s) s.lastSeenAt = at;
    },
    async deleteSession(idHash) {
      sessions.delete(idHash);
    },
    async updatePasswordHash(principalId, passwordHash) {
      byId(principalId)!.passwordHash = passwordHash;
    },
  };

  return {
    store,
    async loadPrincipal(id) {
      const u = byId(id);
      if (!u) return null;
      return createPrincipal(
        { id, type: 'user', displayName: u.email, active: u.active, roles: u.roles },
        policy,
      );
    },
    async addUser(email, opts = {}) {
      const principalId = `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
      users.push({
        principalId,
        email,
        passwordHash: opts.passwordHash ?? (await hashPassword(opts.password ?? PASSWORD)),
        active: opts.active ?? true,
        roles: opts.roles ?? ['level1'],
      });
      return principalId;
    },
    async setActive(id, active) {
      byId(id)!.active = active;
    },
    async sessionRows() {
      return [...sessions.values()].map((s) => ({
        idHash: s.idHash,
        principalId: s.principalId,
        userAgent: s.userAgent ?? null,
      }));
    },
    async passwordHashOf(id) {
      return byId(id)!.passwordHash;
    },
    async reset() {
      users = [];
      sessions = new Map();
    },
    async close() {},
  };
}

// ---------- Postgres store (only with TEST_DATABASE_URL) ----------
const SCHEMA = 'test_1_3_auth';
function inSchema(url: string): string {
  const u = new URL(url);
  u.searchParams.set('options', `-c search_path=${SCHEMA},public`);
  return u.toString();
}

async function pgFixture(base: string): Promise<Fixture> {
  const admin = new pg.Client({ connectionString: base });
  await admin.connect();
  await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await admin.query(`CREATE SCHEMA ${SCHEMA}`);
  await admin.end();
  const url = inSchema(base);
  await migrate({ connectionString: url });
  const pool = new pg.Pool({ connectionString: url, max: 4 });

  return {
    store: createPgAuthStore(() => pool),
    loadPrincipal: (id) => loadPrincipal(id, { db: pool, policy }),
    async addUser(email, opts = {}) {
      const { rows } = await pool.query<{ id: string }>(
        `INSERT INTO principals (type, display_name, active) VALUES ('user', $1, $2) RETURNING id`,
        [email, opts.active ?? true],
      );
      const id = rows[0]!.id;
      await pool.query(
        'INSERT INTO users (principal_id, email, password_hash) VALUES ($1, $2, $3)',
        [id, email, opts.passwordHash ?? (await hashPassword(opts.password ?? PASSWORD))],
      );
      for (const role of opts.roles ?? ['level1']) {
        await pool.query('INSERT INTO principal_roles (principal_id, role_key) VALUES ($1, $2)', [
          id,
          role,
        ]);
      }
      return id;
    },
    async setActive(id, active) {
      await pool.query('UPDATE principals SET active = $2 WHERE id = $1', [id, active]);
    },
    async sessionRows() {
      const { rows } = await pool.query<{
        idHash: string;
        principalId: string;
        userAgent: string | null;
      }>(
        `SELECT id_hash AS "idHash", principal_id AS "principalId", user_agent AS "userAgent"
           FROM sessions`,
      );
      return rows;
    },
    async passwordHashOf(id) {
      const { rows } = await pool.query<{ h: string }>(
        'SELECT password_hash AS h FROM users WHERE principal_id = $1',
        [id],
      );
      return rows[0]!.h;
    },
    async reset() {
      await pool.query('DELETE FROM sessions');
      await pool.query('DELETE FROM principal_roles');
      await pool.query('DELETE FROM users');
      await pool.query('DELETE FROM principals');
    },
    async close() {
      await pool.end();
      const c = new pg.Client({ connectionString: base });
      await c.connect();
      await c.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
      await c.end();
    },
  };
}

// ---------- the shared suite ----------
function sessionCookieFrom(res: Response): string | undefined {
  const line = res.headers.getSetCookie().find((c) => c.startsWith(`${COOKIE}=`));
  return line;
}
function tokenFrom(res: Response): string {
  const line = sessionCookieFrom(res);
  if (!line) throw new Error('no session cookie set');
  return line.slice(COOKIE.length + 1).split(';')[0]!;
}

function defineSuite(name: string, makeFixture: () => Promise<Fixture>, skip = false) {
  describe.skipIf(skip)(`1.3 login and sessions (${name} store)`, () => {
    let fx: Fixture;
    let server: Server;
    let base: string;
    let clock: number;
    let auth: Auth;
    let limiterCalls: number;
    let blockLogin: boolean;

    const stubLimiter: RequestHandler = (_req, res, next) => {
      limiterCalls++;
      if (blockLogin) res.status(429).json({ error: 'Too many attempts' });
      else next();
    };

    beforeAll(async () => {
      fx = await makeFixture();
      auth = createAuth({ store: fx.store, loadPrincipal: fx.loadPrincipal, now: () => clock });
      const app = express();
      app.use(express.json({ limit: '100kb' }));
      app.use(express.urlencoded({ extended: false, limit: '100kb' }));
      app.use(auth.session);
      app.use(createUsersRouter(auth, { loginLimiters: [stubLimiter] }));
      app.get('/me', (req, res) => {
        res.json({
          principal: req.principal ?? null,
          sessionId: auth.sessionId(req) ?? null,
          perms: PERMS.filter((p) => can(req.principal, p)).sort(),
        });
      });
      app.use(notFound);
      app.use(errorHandler);
      server = app.listen(0);
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    afterAll(async () => {
      server?.close();
      await fx?.close();
    });
    beforeEach(async () => {
      clock = Date.parse('2026-12-03T09:00:00Z');
      limiterCalls = 0;
      blockLogin = false;
      await fx.reset();
    });

    const login = (body: unknown, cookie?: string) =>
      fetch(`${base}/login`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'user-agent': 'vitest-agent',
          ...(cookie ? { cookie: `${COOKIE}=${cookie}` } : {}),
        },
        body: JSON.stringify(body),
      });
    const me = async (token?: string) => {
      const res = await fetch(`${base}/me`, {
        headers: token !== undefined ? { cookie: `other=1; ${COOKIE}=${token}` } : {},
      });
      return {
        res,
        body: (await res.json()) as {
          principal: { id: string; displayName: string; type: string } | null;
          perms: string[];
          sessionId: string | null;
        },
      };
    };
    const logout = (token?: string) =>
      fetch(`${base}/logout`, {
        method: 'POST',
        headers: token ? { cookie: `${COOKIE}=${token}` } : {},
      });

    it('logs in with the right email and password and exposes req.principal with its permissions', async () => {
      const id = await fx.addUser('ada@example.test', { roles: ['level2', 'admin'] });
      const res = await login({ email: 'ada@example.test', password: PASSWORD });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
      expect(res.headers.get('cache-control')).toBe('no-store');

      const token = tokenFrom(res);
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/); // 256 random bits

      const { body } = await me(token);
      expect(body.principal).toEqual({ id, type: 'user', displayName: 'ada@example.test' });
      expect(body.perms).toEqual(['case:read:all', 'user:manage']); // from roles, via 1.4's policy
      // CSRF binding value: the stored hash, never the cookie value.
      expect(body.sessionId).toBe(sha256(token));
      expect(body.sessionId).not.toContain(token);
    });

    it('treats the email case-insensitively and ignores surrounding spaces', async () => {
      await fx.addUser('bob@example.test');
      const res = await login({ email: '  BOB@Example.TEST ', password: PASSWORD });
      expect(res.status).toBe(200);
    });

    it('stores only a SHA-256 hash of the session id, plus the user agent', async () => {
      const id = await fx.addUser('ada@example.test');
      const token = tokenFrom(await login({ email: 'ada@example.test', password: PASSWORD }));
      const rows = await fx.sessionRows();
      expect(rows).toEqual([{ idHash: sha256(token), principalId: id, userAgent: 'vitest-agent' }]);
      expect(JSON.stringify(rows)).not.toContain(token);
    });

    it('rejects a wrong password with 401, a fixed message and no session', async () => {
      await fx.addUser('ada@example.test');
      const res = await login({ email: 'ada@example.test', password: 'wrong password' });
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: LOGIN_FAILED_MESSAGE });
      expect(sessionCookieFrom(res)).toBeUndefined();
      expect(await fx.sessionRows()).toEqual([]);
    });

    it('gives an unknown email exactly the same response as a wrong password', async () => {
      await fx.addUser('ada@example.test');
      const wrong = await login({ email: 'ada@example.test', password: 'nope' });
      const unknown = await login({ email: 'nobody@example.test', password: 'nope' });
      expect(unknown.status).toBe(wrong.status);
      expect(await unknown.text()).toBe(await wrong.text());
      expect(unknown.headers.getSetCookie()).toEqual(wrong.headers.getSetCookie());
    });

    it('runs a full argon2id verify for unknown emails (no fast path to time)', async () => {
      await fx.addUser('ada@example.test');
      await login({ email: 'warm@example.test', password: 'x' }); // builds the dummy hash once
      const median = async (email: string) => {
        const times: number[] = [];
        for (let i = 0; i < 5; i++) {
          const t0 = performance.now();
          await login({ email, password: 'nope' });
          times.push(performance.now() - t0);
        }
        return times.sort((a, b) => a - b)[2]!;
      };
      const known = await median('ada@example.test');
      const unknown = await median('nobody@example.test');
      // argon2id at 19 MiB takes tens of ms; a skipped verify would take ~1 ms.
      expect(unknown).toBeGreaterThan(known * 0.4);
    });

    it('rejects missing, non-string and oversized credentials with 400', async () => {
      for (const body of [
        {},
        { email: 'a@b.c' },
        { email: 'a@b.c', password: '' },
        { email: ['a@b.c'], password: 'x' },
        { email: 'a\u0000@b.c', password: 'x' },
        { email: 'a@b.c', password: 'x'.repeat(1025) },
      ]) {
        const res = await login(body);
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({ error: 'Email and password are required' });
      }
    });

    it('refuses a disabled principal even with the right password, with the same message', async () => {
      await fx.addUser('off@example.test', { active: false });
      const res = await login({ email: 'off@example.test', password: PASSWORD });
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: LOGIN_FAILED_MESSAGE });
      expect(await fx.sessionRows()).toEqual([]);
    });

    it('ends an existing session once its principal is disabled', async () => {
      const id = await fx.addUser('ada@example.test');
      const token = tokenFrom(await login({ email: 'ada@example.test', password: PASSWORD }));
      expect((await me(token)).body.principal?.id).toBe(id);

      await fx.setActive(id, false);
      const { res, body } = await me(token);
      expect(body).toEqual({ principal: null, sessionId: null, perms: [] });
      expect(sessionCookieFrom(res)).toMatch(/Max-Age=0/);
      expect(await fx.sessionRows()).toEqual([]);
    });

    it('issues a new session id on every login and discards a planted one (no fixation)', async () => {
      await fx.addUser('attacker@example.test');
      const victimId = await fx.addUser('victim@example.test');

      // The attacker's own valid session, planted in the victim's browser.
      const planted = tokenFrom(
        await login({ email: 'attacker@example.test', password: PASSWORD }),
      );
      const res = await login({ email: 'victim@example.test', password: PASSWORD }, planted);
      const fresh = tokenFrom(res);
      expect(fresh).not.toBe(planted);
      expect((await me(fresh)).body.principal?.id).toBe(victimId);
      // The planted id is dead, so it can't ride on the victim's login.
      expect((await me(planted)).body.principal).toBeNull();

      // A made-up value is never adopted either.
      const madeUp = 'A'.repeat(43);
      const again = tokenFrom(
        await login({ email: 'victim@example.test', password: PASSWORD }, madeUp),
      );
      expect(again).not.toBe(madeUp);
      expect(again).not.toBe(fresh);
    });

    it('logout deletes the session row, clears the cookie and kills the old id', async () => {
      await fx.addUser('ada@example.test');
      const token = tokenFrom(await login({ email: 'ada@example.test', password: PASSWORD }));
      const res = await logout(token);
      expect(res.status).toBe(204);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(sessionCookieFrom(res)).toBe(
        `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax; Secure`,
      );
      expect(await fx.sessionRows()).toEqual([]);
      expect((await me(token)).body.principal).toBeNull();
    });

    it('logout without a session still answers 204 and clears the cookie', async () => {
      const res = await logout();
      expect(res.status).toBe(204);
      expect(sessionCookieFrom(res)).toMatch(/Max-Age=0/);
    });

    it('expires a session after the idle timeout', async () => {
      await fx.addUser('ada@example.test');
      const token = tokenFrom(await login({ email: 'ada@example.test', password: PASSWORD }));
      clock += DEFAULT_IDLE_TIMEOUT_MS - 1000;
      expect((await me(token)).body.principal).not.toBeNull(); // activity refreshes last_seen_at
      clock += DEFAULT_IDLE_TIMEOUT_MS - 1000;
      expect((await me(token)).body.principal).not.toBeNull();
      clock += DEFAULT_IDLE_TIMEOUT_MS;
      const { res, body } = await me(token);
      expect(body.principal).toBeNull();
      expect(sessionCookieFrom(res)).toMatch(/Max-Age=0/);
      expect(await fx.sessionRows()).toEqual([]);
    });

    it('expires a session at the absolute timeout even when it stays active', async () => {
      await fx.addUser('ada@example.test');
      const token = tokenFrom(await login({ email: 'ada@example.test', password: PASSWORD }));
      const step = DEFAULT_IDLE_TIMEOUT_MS / 2;
      for (let t = step; t < DEFAULT_ABSOLUTE_TIMEOUT_MS; t += step) {
        clock += step;
        expect((await me(token)).body.principal).not.toBeNull();
      }
      clock = Date.parse('2026-12-03T09:00:00Z') + DEFAULT_ABSOLUTE_TIMEOUT_MS;
      expect((await me(token)).body.principal).toBeNull();
      expect(await fx.sessionRows()).toEqual([]);
    });

    it('ignores unknown or malformed session cookies and clears them', async () => {
      for (const value of ['B'.repeat(43), 'short', 'x'.repeat(43) + '!', '']) {
        const { res, body } = await me(value);
        expect(body.principal).toBeNull();
        expect(sessionCookieFrom(res)).toMatch(/Max-Age=0/);
      }
      const { res } = await me();
      expect(res.headers.getSetCookie()).toEqual([]); // no cookie, nothing to clear
    });

    it('sets the session cookie with __Host-, Secure, HttpOnly, SameSite=Lax and a max age', async () => {
      await fx.addUser('ada@example.test');
      const line = sessionCookieFrom(
        await login({ email: 'ada@example.test', password: PASSWORD }),
      );
      expect(line).toMatch(
        new RegExp(
          `^${COOKIE}=[A-Za-z0-9_-]{43}; Path=/; Max-Age=${DEFAULT_ABSOLUTE_TIMEOUT_MS / 1000}; HttpOnly; SameSite=Lax; Secure$`,
        ),
      );
      expect(line).not.toMatch(/domain/i);
    });

    it('runs the login limiters before checking any password', async () => {
      await fx.addUser('ada@example.test');
      const findLogin = vi.spyOn(fx.store, 'findLogin');
      blockLogin = true;
      const res = await login({ email: 'ada@example.test', password: PASSWORD });
      expect(res.status).toBe(429);
      expect(limiterCalls).toBe(1);
      expect(findLogin).not.toHaveBeenCalled();
      findLogin.mockRestore();
    });

    it('upgrades a hash made with weaker argon2 parameters on successful login', async () => {
      const weak = await argon2.hash(PASSWORD, {
        type: argon2.argon2id,
        memoryCost: 8192,
        timeCost: 1,
      });
      const id = await fx.addUser('old@example.test', { passwordHash: weak });
      expect((await login({ email: 'old@example.test', password: PASSWORD })).status).toBe(200);
      expect(await fx.passwordHashOf(id)).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    });

    describe('logging', () => {
      let lines: string[];
      let level: string | undefined;
      beforeEach(() => {
        lines = [];
        level = process.env.LOG_LEVEL;
        process.env.LOG_LEVEL = 'debug';
        const capture = (...args: unknown[]) => void lines.push(args.map(String).join(' '));
        vi.spyOn(console, 'log').mockImplementation(capture);
        vi.spyOn(console, 'error').mockImplementation(capture);
      });
      afterEach(() => {
        process.env.LOG_LEVEL = level;
        vi.restoreAllMocks();
      });

      it('never logs passwords, password hashes, session ids, their hashes or cookies', async () => {
        const id = await fx.addUser('ada@example.test');
        const storedHash = await fx.passwordHashOf(id);
        await login({ email: 'ada@example.test', password: 'Wr0ng-Guess-123' });
        await login({ email: 'nobody@example.test', password: 'Wr0ng-Guess-456' });
        const ok = await login({ email: 'ada@example.test', password: PASSWORD });
        const token = tokenFrom(ok);
        await me(token);
        await logout(token);

        const all = lines.join('\n');
        expect(all).toContain('login failed'); // proves logs were captured
        expect(all).toContain('login succeeded');
        for (const secret of [
          PASSWORD,
          'Wr0ng-Guess-123',
          'Wr0ng-Guess-456',
          storedHash,
          token,
          sha256(token),
          COOKIE,
        ]) {
          expect(all).not.toContain(secret);
        }
      });
    });
  });
}

defineSuite('in-memory', async () => memoryFixture());

const dbUrl = process.env.TEST_DATABASE_URL;
defineSuite('Postgres', () => pgFixture(dbUrl!), !dbUrl);

describe('1.3 login throttling (per IP and per account)', () => {
  let server: Server;
  let base: string;

  beforeEach(async () => {
    const fx = memoryFixture();
    await fx.addUser('ada@example.test');
    await fx.addUser('bob@example.test');
    const app = express();
    app.set('trust proxy', 1); // lets each test pick its client IP via X-Forwarded-For
    app.use(express.json());
    app.use(
      createUsersRouter(createAuth({ store: fx.store, loadPrincipal: fx.loadPrincipal }), {
        loginLimiters: createLoginLimiters(),
      }),
    );
    app.use(errorHandler);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(() => {
    server.close();
  });

  const attempt = (ip: string, email: string, password = 'wrong') =>
    fetch(`${base}/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
      body: JSON.stringify({ email, password }),
    });

  it('locks an account after 10 attempts, even from many IPs and spelling variants', async () => {
    const variants = ['ada@example.test', 'ADA@example.test', ' ada@Example.Test '];
    for (let i = 0; i < 10; i++) {
      expect((await attempt(`10.0.0.${i + 1}`, variants[i % 3]!)).status).toBe(401);
    }
    const blocked = await attempt('10.0.1.1', 'ada@example.test', PASSWORD);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
    // Another account is unaffected.
    expect((await attempt('10.0.1.2', 'bob@example.test', PASSWORD)).status).toBe(200);
  });

  it('throttles one IP after 10 attempts across different accounts', async () => {
    for (let i = 0; i < 10; i++) {
      expect((await attempt('10.9.9.9', `user${i}@example.test`)).status).toBe(401);
    }
    expect((await attempt('10.9.9.9', 'bob@example.test', PASSWORD)).status).toBe(429);
    expect((await attempt('10.9.9.8', 'bob@example.test', PASSWORD)).status).toBe(200);
  });
});

describe('1.3 sessionId plugs into csrfProtection (1.5)', () => {
  it('binds CSRF tokens to the new session, so a pre-login token stops working', async () => {
    const fx = memoryFixture();
    await fx.addUser('ada@example.test');
    const auth = createAuth({ store: fx.store, loadPrincipal: fx.loadPrincipal });
    const app = express();
    app.use(express.json());
    app.use(auth.session);
    app.use(csrfProtection({ secret: 'x'.repeat(40), sessionId: auth.sessionId }));
    app.get('/csrf', (_req, res) => {
      res.json({ token: res.locals.csrfToken as string });
    });
    app.use(createUsersRouter(auth));
    app.use(errorHandler);
    const server = app.listen(0);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const jar = new Map<string, string>();
    const keep = (res: Response) => {
      for (const c of res.headers.getSetCookie()) {
        const [pair] = c.split(';');
        const eq = pair!.indexOf('=');
        jar.set(pair!.slice(0, eq), pair!.slice(eq + 1));
      }
      return res;
    };
    const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const getToken = async () =>
      (
        (await keep(await fetch(`${base}/csrf`, { headers: { cookie: cookie() } })).json()) as {
          token: string;
        }
      ).token;
    const post = async (path: string, token: string, body?: unknown) =>
      keep(
        await fetch(`${base}${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-csrf-token': token, cookie: cookie() },
          body: JSON.stringify(body ?? {}),
        }),
      );
    try {
      const preLogin = await getToken();
      const creds = { email: 'ada@example.test', password: PASSWORD };
      expect((await post('/login', 'bad', creds)).status).toBe(403); // login CSRF blocked
      expect((await post('/login', preLogin, creds)).status).toBe(200);
      expect(jar.get(COOKIE)).toMatch(/^[A-Za-z0-9_-]{43}$/);

      expect((await post('/logout', preLogin)).status).toBe(403); // old binding is dead
      expect((await post('/logout', await getToken())).status).toBe(204);
    } finally {
      server.close();
    }
  });
});

describe('1.3 cookie security default', () => {
  it('uses a Secure __Host- cookie outside development (NODE_ENV=test here)', async () => {
    const fx = memoryFixture();
    await fx.addUser('ada@example.test');
    const auth = createAuth({ store: fx.store, loadPrincipal: fx.loadPrincipal });
    const app = express().use(express.json()).use(createUsersRouter(auth));
    const server = app.listen(0);
    try {
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'ada@example.test', password: PASSWORD }),
      });
      expect(res.headers.getSetCookie()[0]).toMatch(/^__Host-triago_sid=.*; Secure$/);
    } finally {
      server.close();
    }
  });
});

describe('1.3 users module router', () => {
  it('is a secureRouter, with login and logout explicitly public', () => {
    const auth = createAuth({ store: memoryFixture().store });
    expect(isSecureRouter(createUsersRouter(auth))).toBe(true);
    expect(isSecureRouter(usersRouter)).toBe(true); // what src/modules/register.ts mounts
  });
});
