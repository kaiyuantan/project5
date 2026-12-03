import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express, { Router, type RequestHandler } from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  allowAnonymous,
  isSecureRouter,
  principalOf,
  requireAnyPermission,
  requirePermission,
  secureRouter,
} from '../../src/middleware/authz.js';
import { errorHandler, HttpError } from '../../src/middleware/errors.js';
import type { Principal } from '../../src/permissions/index.js';
import { buildPolicy } from '../../src/permissions/policy.js';
import { createPrincipal } from '../../src/permissions/principal.js';

const policy = buildPolicy([
  { key: 'case:create', description: 'Submit', grantedTo: ['level1'] },
  { key: 'case:read:own', description: 'Own', grantedTo: ['level1'] },
  { key: 'case:read:all', description: 'All', grantedTo: ['level2', 'admin'] },
]);

function make(roles: string[], active = true): Principal | null {
  return createPrincipal(
    { id: '00000000-0000-4000-8000-00000000000a', type: 'user', displayName: 'T', active, roles },
    policy,
  );
}

/** Who the stand-in session middleware puts on the request, by header. */
const principals: Record<string, Principal | null> = {
  level1: make(['level1']),
  level2: make(['level2']),
  disabled: make(['level2'], false), // loadPrincipal returns null for these
  forged: { id: 'x', type: 'user', displayName: 'x' },
};

let reached: string[] = [];
const handler =
  (name: string): RequestHandler =>
  (req, res) => {
    reached.push(name);
    res.json({ ok: name, who: principalOf(req).id });
  };

let server: Server;
let base: string;

beforeAll(async () => {
  const router = secureRouter();
  router.get('/all', requirePermission('case:read:all'), handler('all'));
  router.post('/create', requirePermission('case:create'), handler('create'));
  router.get('/typo', requirePermission('case:read:everything'), handler('typo'));
  router.get('/case', requireAnyPermission('case:read:own', 'case:read:all'), handler('case'));
  router.get('/public', allowAnonymous(), (_req, res) => {
    reached.push('public');
    res.json({ ok: 'public' });
  });
  router
    .route('/chained')
    .get(requirePermission('case:read:own'), handler('chained-get'))
    .post([requirePermission('case:create'), handler('chained-post')]);

  const nested = secureRouter();
  nested.use(requirePermission('case:read:all'));
  nested.get('/inner', requirePermission('case:read:all'), handler('inner'));
  router.use('/nested', nested);

  const app = express();
  app.use((req, _res, next) => {
    const who = req.get('x-test-principal');
    if (who !== undefined) req.principal = principals[who] ?? null;
    next();
  });
  app.use(router);
  app.use(errorHandler);

  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.close();
});
beforeEach(() => {
  reached = [];
});

async function call(path: string, who?: string, method = 'GET') {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: who === undefined ? {} : { 'x-test-principal': who },
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe('1.4 requirePermission', () => {
  it('lets a principal with the permission through', async () => {
    expect(await call('/all', 'level2')).toEqual({
      status: 200,
      body: { ok: 'all', who: principals.level2!.id },
    });
    expect((await call('/create', 'level1', 'POST')).status).toBe(200);
  });

  it('401 when nobody is signed in, and the handler never runs', async () => {
    expect(await call('/all')).toEqual({ status: 401, body: { error: 'Sign in to continue' } });
    expect((await call('/create', undefined, 'POST')).status).toBe(401);
    expect(reached).toEqual([]);
  });

  it('401 for a disabled principal (the loader gives null)', async () => {
    expect((await call('/all', 'disabled')).status).toBe(401);
    expect(reached).toEqual([]);
  });

  it('403 when signed in without the permission, and the handler never runs', async () => {
    expect(await call('/all', 'level1')).toEqual({
      status: 403,
      body: { error: 'You do not have permission to do that' },
    });
    expect((await call('/create', 'level2', 'POST')).status).toBe(403);
    expect(reached).toEqual([]);
  });

  it('403 for a permission nobody declared', async () => {
    expect((await call('/typo', 'level1')).status).toBe(403);
    expect((await call('/typo', 'level2')).status).toBe(403);
  });

  it('403 for a principal object that did not come from the loader', async () => {
    expect((await call('/all', 'forged')).status).toBe(403);
    expect(reached).toEqual([]);
  });

  it('applies to chained routes and nested secure routers', async () => {
    expect((await call('/chained', 'level1')).status).toBe(200);
    expect((await call('/chained', 'level2')).status).toBe(403);
    expect((await call('/chained', 'level2', 'POST')).status).toBe(403);
    expect((await call('/nested/inner', 'level2')).status).toBe(200);
    expect((await call('/nested/inner', 'level1')).status).toBe(403);
    expect((await call('/nested/inner')).status).toBe(401);
    expect(reached).toEqual(['chained-get', 'inner']);
  });

  it('refuses invalid permission names when the route is built', () => {
    expect(() => requirePermission('')).toThrow();
    expect(() => requirePermission('Case Read')).toThrow();
    expect(() => requirePermission(undefined as unknown as string)).toThrow();
  });
});

describe('1.4 requireAnyPermission and allowAnonymous', () => {
  it('passes with any one of the permissions, and denies with none', async () => {
    expect((await call('/case', 'level1')).status).toBe(200);
    expect((await call('/case', 'level2')).status).toBe(200);
    expect((await call('/case', 'forged')).status).toBe(403);
    expect((await call('/case')).status).toBe(401);
  });

  it('allowAnonymous is the only way to a public route', async () => {
    expect((await call('/public')).status).toBe(200);
    expect(reached).toEqual(['public']);
  });
});

describe('1.4 secureRouter: an unannotated route fails closed', () => {
  const plain: RequestHandler = (_req, res) => {
    res.json({ leaked: true });
  };

  it('refuses a route with no permission, for every method style', () => {
    const r = secureRouter();
    expect(() => r.get('/x', plain)).toThrow(/first handler/);
    expect(() => r.post('/x', [plain])).toThrow(/first handler/);
    expect(() => r.delete('/x', plain, requirePermission('case:create'))).toThrow(/first handler/);
    expect(() => r.all('/x', plain)).toThrow(/first handler/);
    expect(() => r.route('/x').get(plain)).toThrow(/first handler/);
    expect(() => r.route('/x').patch(requirePermission('case:create')).put(plain)).toThrow(
      /first handler/,
    );
    expect(() => r.get('/x')).toThrow(/first handler/);
  });

  it('refuses a refused route at registration, so it can never serve a request', async () => {
    const r = secureRouter();
    expect(() => r.get('/leak', plain)).toThrow();
    const app = express().use(r).use(errorHandler);
    const s = app.listen(0);
    await new Promise<void>((resolve) => s.once('listening', resolve));
    const res = await fetch(`http://127.0.0.1:${(s.address() as AddressInfo).port}/leak`);
    s.close();
    expect(res.status).toBe(404);
  });

  it('use() accepts only gates and secure routers', () => {
    const r = secureRouter();
    expect(() => r.use(plain)).toThrow(/use\(\)/);
    expect(() => r.use('/sub', Router())).toThrow(/use\(\)/);
    expect(() => r.use('/sub', [requirePermission('case:create'), plain])).toThrow(/use\(\)/);
    expect(() => r.use(requirePermission('case:create'))).not.toThrow();
    expect(() => r.use('/sub', secureRouter())).not.toThrow();
  });

  it('param() is refused: it would run before the permission check', () => {
    expect(() => secureRouter().param('id', (_req, _res, next) => next())).toThrow(/param/);
  });

  it('isSecureRouter tells secure routers from plain ones', () => {
    expect(isSecureRouter(secureRouter())).toBe(true);
    expect(isSecureRouter(Router())).toBe(false);
    expect(isSecureRouter(plain)).toBe(false);
    expect(isSecureRouter(requirePermission('case:create'))).toBe(false);
  });
});

describe('1.4 principalOf', () => {
  it('throws a 401 HttpError when there is no principal', () => {
    for (const principal of [undefined, null]) {
      const req = { principal } as unknown as Parameters<typeof principalOf>[0];
      expect(() => principalOf(req)).toThrow(HttpError);
      try {
        principalOf(req);
      } catch (e) {
        expect((e as HttpError).status).toBe(401);
      }
    }
  });
});
