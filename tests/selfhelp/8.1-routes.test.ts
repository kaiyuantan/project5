import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { csrfProtection } from '../../src/middleware/csrf.js';
import { errorHandler } from '../../src/middleware/errors.js';
import { buildPolicy } from '../../src/permissions/policy.js';
import { createPrincipal } from '../../src/permissions/principal.js';
import { permissions as selfhelpPermissions } from '../../src/modules/selfhelp/permissions.js';
import {
  createSelfHelpRouter,
  MAX_ATTEMPTS_PER_HOUR,
  type Suggester,
} from '../../src/modules/selfhelp/index.js';
import type { NewAttempt, SelfHelpStore } from '../../src/modules/selfhelp/store.js';

const policy = buildPolicy(selfhelpPermissions);
const principal = (id: string, role: string) =>
  createPrincipal({ id, type: 'user', displayName: role, roles: [role], active: true }, policy);

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const people: Record<string, ReturnType<typeof principal>> = {
  level1: principal(A, 'level1'),
  other: principal(B, 'level1'),
  level2: principal('00000000-0000-4000-8000-0000000000c2', 'level2'),
  admin: principal('00000000-0000-4000-8000-0000000000ad', 'admin'),
};

const GOOD = {
  problem: 'Printer on floor two shows offline for the whole team',
  recent_events: 'Desks were moved last Friday',
  what_was_tried: 'Rebooted the printer and the PC',
};

interface Row extends NewAttempt {
  id: string;
  outcome: string | null;
  createdAt: Date;
}

let rows: Row[] = [];
let now = new Date('2026-12-03T10:00:00Z');
const store: SelfHelpStore = {
  async insertAttempt(input) {
    const id = `10000000-0000-4000-8000-${String(rows.length + 1).padStart(12, '0')}`;
    rows.push({ ...input, id, outcome: null, createdAt: now });
    return id;
  },
  async findOwn(id, pid) {
    const r = rows.find((x) => x.id === id && x.createdBy === pid);
    return r ? { answered: r.outcome !== null } : null;
  },
  async recordOutcome(id, pid, outcome) {
    const r = rows.find((x) => x.id === id && x.createdBy === pid && x.outcome === null);
    if (!r) return false;
    r.outcome = outcome;
    return true;
  },
  async linkToCase() {
    return false;
  },
  async countRecent(pid, since) {
    return rows.filter((x) => x.createdBy === pid && x.createdAt >= since).length;
  },
};

// A suggester that returns more than the route may pass on, to prove the route filters it.
const suggester = vi.fn<Suggester>(async () => ({
  steps: ['Restart the print spooler', 'Check the cable'],
  noGoodMatch: false,
  citedDocumentIds: ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'],
  model: 'secret-model-name',
}));

let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json({ limit: '100kb' }));
  app.use((req, _res, next) => {
    const who = req.get('x-test-principal');
    if (who && people[who]) req.principal = people[who];
    next();
  });
  app.use(csrfProtection({ secret: 'x'.repeat(40), secureCookie: false }));
  app.get('/token', (_req, res) => {
    res.json({ token: res.locals.csrfToken });
  });
  app.use(
    '/self-help',
    createSelfHelpRouter({
      store,
      suggester,
      clock: () => now,
      rateLimit: (_req, _res, next) => next(),
    }),
  );
  app.use(errorHandler);
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
beforeEach(() => {
  rows = [];
  now = new Date('2026-12-03T10:00:00Z');
  suggester.mockClear();
});

async function call(
  who: string | null,
  method: string,
  path: string,
  json?: unknown,
  withToken = true,
) {
  const headers: Record<string, string> = who ? { 'x-test-principal': who } : {};
  const t = await fetch(`${base}/token`, { headers });
  const token = ((await t.json()) as { token: string }).token;
  headers.cookie = (t.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  if (withToken) headers['x-csrf-token'] = token;
  if (json !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${base}/self-help${path}`, {
    method,
    headers,
    ...(json !== undefined ? { body: JSON.stringify(json) } : {}),
  });
  const text = await res.text();
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    /* not JSON (assets) */
  }
  return { status: res.status, body, text };
}

describe('8.1 POST /self-help', () => {
  it('level 1 gets steps, an attempt id and nothing else', async () => {
    const r = await call('level1', 'POST', '', GOOD);
    expect(r.status).toBe(200);
    const body = r.body as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['attemptId', 'noGoodMatch', 'steps']);
    expect(body.steps).toEqual(['Restart the print spooler', 'Check the cable']);
    expect(body.noGoodMatch).toBe(false);
    expect(r.text).not.toMatch(/secret-model-name|aaaaaaaa-aaaa|score|title|cited/i);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      createdBy: A,
      steps: 'Restart the print spooler\nCheck the cable',
      model: 'secret-model-name',
    });
    expect(rows[0]!.citedDocumentIds).toEqual(['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa']);
  });

  it('passes through no good match with empty steps', async () => {
    suggester.mockResolvedValueOnce({
      steps: [],
      noGoodMatch: true,
      citedDocumentIds: [],
      model: null,
    });
    const r = await call('level1', 'POST', '', GOOD);
    expect(r.body).toMatchObject({ steps: [], noGoodMatch: true });
  });

  it('anonymous 401; level 2 and admin 403; nothing stored, model not called', async () => {
    expect((await call(null, 'POST', '', GOOD)).status).toBe(401);
    expect((await call('level2', 'POST', '', GOOD)).status).toBe(403);
    expect((await call('admin', 'POST', '', GOOD)).status).toBe(403);
    expect(rows).toEqual([]);
    expect(suggester).not.toHaveBeenCalled();
  });

  it('refuses a request without the CSRF header', async () => {
    const r = await call('level1', 'POST', '', GOOD, false);
    expect(r.status).toBe(403);
    expect(rows).toEqual([]);
  });

  it('a thin case is a 400 with follow-up questions and nothing is stored', async () => {
    const r = await call('level1', 'POST', '', { ...GOOD, problem: 'broken' });
    expect(r.status).toBe(400);
    const body = r.body as { error: string; questions: string[] };
    expect(body.error).toBe('more_information');
    expect(body.questions.length).toBeGreaterThan(0);
    expect(rows).toEqual([]);
    expect(suggester).not.toHaveBeenCalled();
  });

  it('rejects missing, non-string and over-long fields', async () => {
    expect((await call('level1', 'POST', '', { problem: 'x' })).status).toBe(400);
    expect((await call('level1', 'POST', '', { ...GOOD, problem: 5 })).status).toBe(400);
    expect((await call('level1', 'POST', '', { ...GOOD, problem: 'a'.repeat(5001) })).status).toBe(
      400,
    );
    expect(rows).toEqual([]);
  });

  it('caps attempts per rolling hour per person with a 429', async () => {
    for (let i = 0; i < MAX_ATTEMPTS_PER_HOUR; i++) {
      expect((await call('level1', 'POST', '', GOOD)).status).toBe(200);
    }
    const blocked = await call('level1', 'POST', '', GOOD);
    expect(blocked.status).toBe(429);
    expect(rows).toHaveLength(MAX_ATTEMPTS_PER_HOUR);
    // Someone else is not affected, and an hour later the first person can ask again.
    expect((await call('other', 'POST', '', GOOD)).status).toBe(200);
    now = new Date(now.getTime() + 61 * 60 * 1000);
    expect((await call('level1', 'POST', '', GOOD)).status).toBe(200);
  });
});

describe('8.1 POST /self-help/:attemptId/outcome', () => {
  const make = async () =>
    ((await call('level1', 'POST', '', GOOD)).body as { attemptId: string }).attemptId;

  it('the creator records an outcome once; a second answer is 409', async () => {
    const id = await make();
    const ok = await call('level1', 'POST', `/${id}/outcome`, { outcome: 'worked' });
    expect(ok).toMatchObject({ status: 200, body: { ok: true } });
    expect(rows[0]!.outcome).toBe('worked');
    const again = await call('level1', 'POST', `/${id}/outcome`, { outcome: 'did_not_work' });
    expect(again.status).toBe(409);
    expect(rows[0]!.outcome).toBe('worked');
  });

  it("another user's attempt and an unknown one are the same 404", async () => {
    const id = await make();
    const theirs = await call('other', 'POST', `/${id}/outcome`, { outcome: 'worked' });
    const unknown = await call(
      'other',
      'POST',
      `/${'f'.repeat(8)}-ffff-4fff-8fff-ffffffffffff/outcome`,
      {
        outcome: 'worked',
      },
    );
    expect(theirs.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(theirs.text).toBe(unknown.text);
    expect(rows[0]!.outcome).toBeNull();
  });

  it('validates the id and the outcome', async () => {
    const id = await make();
    expect(
      (await call('level1', 'POST', '/not-a-uuid/outcome', { outcome: 'worked' })).status,
    ).toBe(404);
    expect((await call('level1', 'POST', `/${id}/outcome`, { outcome: 'maybe' })).status).toBe(400);
    expect((await call('level1', 'POST', `/${id}/outcome`, {})).status).toBe(400);
  });

  it('anonymous 401, level 2 and admin 403, no CSRF header 403', async () => {
    const id = await make();
    const body = { outcome: 'worked' };
    expect((await call(null, 'POST', `/${id}/outcome`, body)).status).toBe(401);
    expect((await call('level2', 'POST', `/${id}/outcome`, body)).status).toBe(403);
    expect((await call('admin', 'POST', `/${id}/outcome`, body)).status).toBe(403);
    expect((await call('level1', 'POST', `/${id}/outcome`, body, false)).status).toBe(403);
    expect(rows[0]!.outcome).toBeNull();
  });
});

describe('8.1 assets', () => {
  for (const [path, type] of [
    ['/assets/selfhelp.client.js', /javascript/],
    ['/assets/selfhelp.css', /css/],
  ] as const) {
    it(`${path}: level 1 only`, async () => {
      expect((await call('level1', 'GET', path)).status).toBe(200);
      expect((await call(null, 'GET', path)).status).toBe(401);
      expect((await call('level2', 'GET', path)).status).toBe(403);
      expect((await call('admin', 'GET', path)).status).toBe(403);
      const res = await fetch(`${base}/self-help${path}`, {
        headers: { 'x-test-principal': 'level1' },
      });
      expect(res.headers.get('content-type') ?? '').toMatch(type);
    });
  }
});
