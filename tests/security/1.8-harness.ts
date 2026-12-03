/**
 * Task 1.8 test harness (not a test file itself): boots the real app with createApp() on a
 * random port, backed by a real Postgres schema of the caller's own, and offers a tiny
 * browser-like HTTP client (cookie jar, CSRF token fetched from the login page, and a
 * chosen loopback source address so per-IP rate limits can be exercised from "many clients").
 *
 * The app reads DATABASE_URL and UPLOAD_DIR through getConfig() the first time createApp()
 * runs, and every vitest file gets its own module graph, so setting them here before the
 * dynamic import points this file's app (shared pool, auth, uploads) at this file's schema.
 */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import http, { type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Express } from 'express';
import pg from 'pg';
import { describe } from 'vitest';

/** Needs a throwaway database: set TEST_DATABASE_URL to run, otherwise these are skipped. */
export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
export const describeWithDb = TEST_DATABASE_URL ? describe : describe.skip;

export const CSRF_FAILED = { error: 'Invalid or missing CSRF token' };
export const SESSION_COOKIE = '__Host-triago_sid'; // NODE_ENV=test: Secure cookies, __Host- prefix
export const PRE_SESSION_COOKIE = '__Host-triago_pre';

export type SeedRole = 'level1' | 'level2' | 'admin';

export interface TestUser {
  id: string;
  email: string;
  password: string;
}

export interface TestApp {
  app: Express;
  port: number;
  /** A direct connection to the same schema, for setup and for checking side effects. */
  db: pg.Client;
  users: Record<SeedRole, TestUser>;
  /** Creates one more user with this role through seedAuthUsers. */
  addUser(role: SeedRole, email?: string): Promise<TestUser>;
  /** A fresh client; `ip` is the loopback source address the app will see as req.ip. */
  client(ip?: string): Client;
  close(): Promise<void>;
}

function inSchema(url: string, schema: string): string {
  const u = new URL(url);
  u.searchParams.set('options', `-c search_path=${schema},public`);
  return u.toString();
}

/** A password nobody has to keep secret: random per run, long enough for the seed rules. */
const newPassword = () => `pw-${randomBytes(12).toString('hex')}`;

const SEED_PREFIX: Record<SeedRole, string> = {
  level1: 'SEED_LEVEL1',
  level2: 'SEED_LEVEL2',
  admin: 'SEED_ADMIN',
};

/**
 * Creates `schema` from scratch, migrates it, seeds one user per role, and starts the app.
 * Call from beforeAll; call close() from afterAll.
 */
export async function startTestApp(schema: string): Promise<TestApp> {
  if (!TEST_DATABASE_URL) throw new Error('TEST_DATABASE_URL is not set');
  if (!/^test_1_8_[a-z0-9_]+$/.test(schema)) throw new Error(`Bad test schema name: ${schema}`);
  const url = inSchema(TEST_DATABASE_URL, schema);
  const uploadDir = mkdtempSync(join(tmpdir(), 'triago-1.8-'));

  // Before anything calls getConfig(): the app, its pool and the upload store use these.
  // Restored in close(). The app also caches its config, so vitest's per-file isolation
  // (the default) must stay on for these tests.
  const keys = ['DATABASE_URL', 'UPLOAD_DIR', 'TRUST_PROXY'] as const;
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  process.env.DATABASE_URL = url;
  process.env.UPLOAD_DIR = uploadDir;
  process.env.TRUST_PROXY = '0'; // the default: X-Forwarded-For must not be believed

  const db = new pg.Client({ connectionString: url });
  await db.connect();
  await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await db.query(`CREATE SCHEMA ${schema}`);
  const { migrate } = await import('../../src/db/migrate.js');
  await migrate({ connectionString: url });

  const { seedAuthUsers } = await import('../../src/db/seeds/auth.js');
  const idOf = async (email: string) =>
    (
      await db.query<{ id: string }>('SELECT principal_id AS id FROM users WHERE email = $1', [
        email,
      ])
    ).rows[0]!.id;

  const addUser = async (
    role: SeedRole,
    email = `${role}-${randomBytes(4).toString('hex')}@example.test`,
  ) => {
    const password = newPassword();
    const results = await seedAuthUsers(db, {
      [`${SEED_PREFIX[role]}_EMAIL`]: email,
      [`${SEED_PREFIX[role]}_PASSWORD`]: password,
    });
    if (!results.some((r) => r.roleKey === role && r.status === 'created')) {
      throw new Error(`seedAuthUsers did not create ${email}`);
    }
    return { id: await idOf(email), email, password };
  };

  const users = {
    level1: await addUser('level1', 'level1@example.test'),
    level2: await addUser('level2', 'level2@example.test'),
    admin: await addUser('admin', 'admin@example.test'),
  };

  const { createApp } = await import('../../src/app.js');
  const app = await createApp();
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = (server.address() as AddressInfo).port;

  return {
    app,
    port,
    db,
    users,
    addUser,
    client: (ip = '127.0.0.1') => new Client(port, ip),
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      const { closePool } = await import('../../src/db/client.js');
      await closePool();
      await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => undefined);
      await db.end();
      rmSync(uploadDir, { recursive: true, force: true });
      for (const k of keys) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    },
  };
}

export interface Reply {
  status: number;
  headers: IncomingHttpHeaders;
  text: string;
  json(): unknown;
}

export interface RequestOptions {
  headers?: Record<string, string>;
  /** Sent as application/json. */
  json?: unknown;
  /** Sent as application/x-www-form-urlencoded. */
  form?: Record<string, string>;
  /** Raw body; set content-type yourself in headers. */
  body?: Buffer;
  /** Send no cookies from the jar for this request. */
  noCookies?: boolean;
}

/** One "browser": a cookie jar and a fixed source IP. Cookies are kept by name only. */
export class Client {
  readonly cookies = new Map<string, string>();

  constructor(
    readonly port: number,
    readonly ip: string,
  ) {}

  cookieHeader(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  request(method: string, path: string, opts: RequestOptions = {}): Promise<Reply> {
    const headers: Record<string, string> = { ...opts.headers };
    let body: Buffer | undefined = opts.body;
    if (opts.json !== undefined) {
      body = Buffer.from(JSON.stringify(opts.json));
      headers['content-type'] = 'application/json';
    } else if (opts.form) {
      body = Buffer.from(new URLSearchParams(opts.form).toString());
      headers['content-type'] = 'application/x-www-form-urlencoded';
    }
    if (body) headers['content-length'] = String(body.length);
    if (!opts.noCookies && this.cookies.size > 0 && !('cookie' in headers)) {
      headers.cookie = this.cookieHeader();
    }
    return new Promise((resolve, reject) => {
      const req = http.request(
        { host: '127.0.0.1', port: this.port, localAddress: this.ip, method, path, headers },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            this.store(res.headers['set-cookie']);
            const text = Buffer.concat(chunks).toString('utf8');
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              text,
              json: () => JSON.parse(text) as unknown,
            });
          });
          res.on('error', reject);
        },
      );
      req.on('error', reject);
      req.end(body);
    });
  }

  private store(setCookie: string[] | undefined): void {
    for (const line of setCookie ?? []) {
      const [pair, ...attrs] = line.split(';');
      const eq = pair!.indexOf('=');
      const name = pair!.slice(0, eq).trim();
      const value = pair!.slice(eq + 1).trim();
      const expired = attrs.some((a) => /^\s*max-age=0\s*$/i.test(a));
      if (expired || value === '') this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  /** Like a browser: load the sign-in page and read the hidden `_csrf` field (sets cookies too). */
  async csrfToken(): Promise<string> {
    const page = await this.request('GET', '/login');
    const token = /name="_csrf" value="([^"]+)"/.exec(page.text)?.[1];
    if (page.status !== 200 || !token) throw new Error(`no CSRF token on /login (${page.status})`);
    return token;
  }

  /** POST /login as the sign-in page's script would. Returns the reply (200, 401, 429...). */
  async login(email: string, password: string): Promise<Reply> {
    const token = await this.csrfToken();
    return this.request('POST', '/login', {
      json: { email, password },
      headers: { 'x-csrf-token': token },
    });
  }

  /** Signs in and fails loudly if that did not work. */
  async signIn(user: TestUser): Promise<this> {
    const res = await this.login(user.email, user.password);
    if (res.status !== 200) throw new Error(`login failed for ${user.email}: ${res.status}`);
    return this;
  }

  get sessionCookie(): string | undefined {
    return this.cookies.get(SESSION_COOKIE);
  }
}

/** A real 1x1 PNG, so the upload path accepts it. */
export const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

/** A multipart body with text fields and an optional file, as a browser's FormData would send. */
export function multipart(
  fields: Record<string, string>,
  file?: { field: string; filename: string; type: string; bytes: Buffer },
): { body: Buffer; contentType: string } {
  const boundary = `----triago18${randomBytes(8).toString('hex')}`;
  const parts: Buffer[] = [];
  for (const [name, value] of Object.entries(fields)) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
      ),
    );
  }
  if (file) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${file.field}"; ` +
          `filename="${file.filename}"\r\nContent-Type: ${file.type}\r\n\r\n`,
      ),
      file.bytes,
      Buffer.from('\r\n'),
    );
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}

export const VALID_CASE = {
  problem: 'Printer on floor 3 shows error E42 and will not print.',
  recent_events: 'Toner was replaced yesterday afternoon.',
  what_was_tried: 'Power cycled it twice and reseated the toner.',
};

/**
 * Every route the mounted app serves, as "METHOD /full/path", found by walking the Express
 * router stack (module routers are mounted with their path in `rawPath`).
 */
export function mountedRoutes(app: Express): string[] {
  type Layer = {
    rawPath?: unknown;
    route?: { path: unknown; methods: Record<string, boolean> };
    handle?: { stack?: Layer[] };
  };
  const join = (...parts: string[]) => {
    const p = ('/' + parts.join('/')).replace(/\/+/g, '/');
    return p.length > 1 ? p.replace(/\/$/, '') : p;
  };
  const out: string[] = [];
  const walk = (stack: Layer[], prefix: string) => {
    for (const layer of stack) {
      if (layer.route) {
        if (typeof layer.route.path !== 'string') {
          throw new Error(`Route with a non-string path under ${prefix}: add it to the matrix`);
        }
        for (const [method, on] of Object.entries(layer.route.methods)) {
          if (on)
            out.push(
              `${method === '_all' ? 'ALL' : method.toUpperCase()} ${join(prefix, layer.route.path)}`,
            );
        }
      } else if (Array.isArray(layer.handle?.stack)) {
        if (typeof layer.rawPath !== 'string') {
          throw new Error(`Router mounted with a non-string path under ${prefix}`);
        }
        walk(layer.handle.stack, join(prefix, layer.rawPath));
      }
    }
  };
  walk((app as unknown as { router: { stack: Layer[] } }).router.stack, '/');
  return out.sort();
}
