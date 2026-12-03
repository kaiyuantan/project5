import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { csrfProtection } from '../../src/middleware/csrf.js';
import { errorHandler } from '../../src/middleware/errors.js';
import { isSecureRouter } from '../../src/middleware/authz.js';
import { buildPolicy } from '../../src/permissions/policy.js';
import { createPrincipal, type Principal } from '../../src/permissions/principal.js';
import { permissions } from '../../src/modules/cases/permissions.js';
import { migrate } from '../../src/db/migrate.js';
import { createListRouter } from '../../src/modules/cases/list-routes.js';
import { router as casesModuleRouter } from '../../src/modules/cases/index.js';
import {
  createCaseQueries,
  CASE_STATUSES,
  type CaseDetail,
  type CaseQueries,
  type CaseStatus,
  type StatusChange,
} from '../../src/modules/cases/queries.js';

const policy = buildPolicy(permissions);
const ALICE = '00000000-0000-4000-8000-0000000000a1'; // level1
const BOB = '00000000-0000-4000-8000-0000000000b2'; // level1
const LEE = '00000000-0000-4000-8000-0000000000c3'; // level2
const ADMIN = '00000000-0000-4000-8000-0000000000d4'; // admin (read:all, no update:status)

const make = (id: string, roles: string[]): Principal | null =>
  createPrincipal({ id, type: 'user', displayName: 'T', roles, active: true }, policy);
const principals: Record<string, Principal | null> = {
  alice: make(ALICE, ['level1']),
  bob: make(BOB, ['level1']),
  lee: make(LEE, ['level2']),
  admin: make(ADMIN, ['admin']),
};

const CASE_A1 = 'aaaaaaaa-0000-4000-8000-000000000001'; // alice, older
const CASE_A2 = 'aaaaaaaa-0000-4000-8000-000000000002'; // alice, newer
const CASE_B1 = 'bbbbbbbb-0000-4000-8000-000000000001'; // bob
const MISSING = 'cccccccc-0000-4000-8000-000000000009';
const SHOT = 'dddddddd-0000-4000-8000-000000000001';

function makeCase(over: Partial<CaseDetail> & { id: string; createdBy: string }): CaseDetail {
  return {
    createdByName: 'Someone',
    assignedTo: null,
    assignedToName: null,
    problem: 'Printer offline',
    recentEvents: 'Moved desks',
    whatWasTried: 'Reboot',
    status: 'new',
    resolution: null,
    createdAt: new Date('2026-01-01T10:00:00Z'),
    updatedAt: new Date('2026-01-01T10:00:00Z'),
    resolvedAt: null,
    attachments: [],
    ...over,
  };
}

let cases: CaseDetail[] = [];
let changes: StatusChange[] = [];
let listCalls: Array<{ createdBy?: string; status?: CaseStatus }> = [];

const fake: CaseQueries = {
  async list(options) {
    listCalls.push(options);
    const scoped = cases.filter((c) => !options.createdBy || c.createdBy === options.createdBy);
    const counts = { new: 0, in_progress: 0, resolved: 0 };
    for (const c of scoped) counts[c.status] += 1;
    const rows = scoped
      .filter((c) => !options.status || c.status === options.status)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((c) => ({
        id: c.id,
        problem: c.problem,
        status: c.status,
        createdAt: c.createdAt,
        createdByName: c.createdByName,
        assignedToName: c.assignedToName,
      }));
    return { rows, counts };
  },
  async get(id) {
    return cases.find((c) => c.id === id) ?? null;
  },
  async changeStatus(change) {
    changes.push(change);
    return cases.some((c) => c.id === change.caseId);
  },
};

function seed() {
  cases = [
    makeCase({
      id: CASE_A1,
      createdBy: ALICE,
      problem: 'Alice old problem',
      createdAt: new Date('2026-01-01T10:00:00Z'),
      attachments: [{ id: SHOT, originalName: 'shot.png' }],
    }),
    makeCase({
      id: CASE_A2,
      createdBy: ALICE,
      problem: 'Alice new problem',
      status: 'in_progress',
      createdAt: new Date('2026-02-01T10:00:00Z'),
    }),
    makeCase({
      id: CASE_B1,
      createdBy: BOB,
      problem: 'Bob secret problem',
      recentEvents: 'Bob secret events',
      status: 'resolved',
      resolution: 'Bob fix',
      createdAt: new Date('2026-03-01T10:00:00Z'),
    }),
  ];
  changes = [];
  listCalls = [];
}

let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use((req, _res, next) => {
    const who = req.get('x-test-principal');
    if (who !== undefined) req.principal = principals[who] ?? null;
    next();
  });
  app.use(csrfProtection({ secret: 'x'.repeat(40), secureCookie: false }));
  app.use('/cases', createListRouter(fake));
  app.use(errorHandler);
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
beforeEach(seed);

const as = (who: string, extra: Record<string, string> = {}) => ({
  'x-test-principal': who,
  ...extra,
});
const get = (path: string, who: string) => fetch(`${base}${path}`, { headers: as(who) });

/** Opens a case as `who` and returns the page, CSRF token and cookie for a following post. */
async function open(id: string, who: string) {
  const res = await get(`/cases/${id}`, who);
  const html = await res.text();
  return {
    res,
    html,
    token: /name="_csrf" value="([^"]+)"/.exec(html)?.[1] ?? '',
    cookie: (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '',
  };
}

const postStatus = (
  id: string,
  who: string,
  body: Record<string, string>,
  headers: Record<string, string> = {},
) =>
  fetch(`${base}/cases/${id}/status`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...as(who), ...headers },
    body: new URLSearchParams(body).toString(),
  });

describe('2.5 wiring', () => {
  it('the module router and the list router are secureRouters', () => {
    expect(isSecureRouter(casesModuleRouter)).toBe(true);
    expect(isSecureRouter(createListRouter(fake))).toBe(true);
  });

  it('declares the permissions the routes use', () => {
    expect(policy.grantsFor(['level1']).has('case:read:own')).toBe(true);
    expect(policy.grantsFor(['level1']).has('case:read:all')).toBe(false);
    expect(policy.grantsFor(['level1']).has('case:update:status')).toBe(false);
    expect(policy.grantsFor(['level2']).has('case:read:all')).toBe(true);
    expect(policy.grantsFor(['level2']).has('case:update:status')).toBe(true);
  });

  it('anonymous: 401 on the list, a case, and the status post', async () => {
    expect((await fetch(`${base}/cases`)).status).toBe(401);
    expect((await fetch(`${base}/cases/${CASE_A1}`)).status).toBe(401);
    expect((await fetch(`${base}/cases/assets/case-list.css`)).status).toBe(401);
    expect([401, 403]).toContain((await postStatus(CASE_A1, 'nobody', {})).status);
    expect(changes).toEqual([]);
  });
});

describe('2.5 Level 1', () => {
  it('lists only their own cases, newest first, and counts only those', async () => {
    const res = await get('/cases', 'alice');
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(listCalls[0]).toEqual({ createdBy: ALICE });
    expect(html).toContain('<h1>My cases</h1>');
    expect(html).toContain('You have logged 2 cases');
    expect(html).not.toContain('Bob secret problem');
    expect(html.indexOf('Alice new problem')).toBeGreaterThan(-1);
    expect(html.indexOf('Alice new problem')).toBeLessThan(html.indexOf('Alice old problem'));
    expect(html).toContain(`href="/cases/${CASE_A2}"`);
    expect(html).not.toContain(CASE_B1);
  });

  it('cannot widen the list through the status filter or query tricks', async () => {
    const html = await (await get('/cases?status=resolved', 'alice')).text();
    expect(html).not.toContain('Bob secret problem');
    expect(listCalls[0]).toEqual({ createdBy: ALICE, status: 'resolved' });
    await get('/cases?createdBy=' + BOB, 'alice');
    expect(listCalls[1]).toEqual({ createdBy: ALICE });
  });

  it('opens their own case with the four details and the screenshot route', async () => {
    const { res, html } = await open(CASE_A1, 'alice');
    expect(res.status).toBe(200);
    expect(html).toContain('Alice old problem');
    expect(html).toContain('Moved desks');
    expect(html).toContain('Reboot');
    expect(html).toContain(`src="/cases/${CASE_A1}/attachments/${SHOT}"`);
    expect(html).toContain('alt="Screenshot attached to this case (shot.png)"');
  });

  it("another person's case is the same 404 as a missing one", async () => {
    const other = await get(`/cases/${CASE_B1}`, 'alice');
    const missing = await get(`/cases/${MISSING}`, 'alice');
    const junk = await get('/cases/not-a-uuid', 'alice');
    expect(other.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(junk.status).toBe(404);
    const otherBody = await other.text();
    expect(otherBody).toBe(await missing.text());
    expect(otherBody).not.toContain('Bob');
  });

  it('shows no status form, and cannot change status (403, nothing written)', async () => {
    const { html, token, cookie } = await open(CASE_A1, 'alice');
    expect(html).not.toContain('Change status');
    expect(html).not.toContain('/status"');
    const res = await postStatus(
      CASE_A1,
      'alice',
      { status: 'resolved', resolution: 'x', _csrf: token },
      { cookie },
    );
    expect(res.status).toBe(403);
    // Not even on someone else's case: the permission check comes before the lookup.
    const other = await postStatus(CASE_B1, 'alice', { status: 'new', _csrf: token }, { cookie });
    expect(other.status).toBe(403);
    expect(changes).toEqual([]);
  });
});

describe('2.5 Level 2', () => {
  it('lists every case with the total count and per-status counts', async () => {
    const html = await (await get('/cases', 'lee')).text();
    expect(listCalls[0]).toEqual({});
    expect(html).toContain('<h1>All cases</h1>');
    expect(html).toContain('3 cases in total');
    for (const text of ['Alice old problem', 'Alice new problem', 'Bob secret problem']) {
      expect(html).toContain(text);
    }
    expect(html).toContain('All (3)');
    expect(html).toContain('New (1)');
    expect(html).toContain('In progress (1)');
    expect(html).toContain('Resolved (1)');
    expect(html).toContain('<th scope="col">Problem</th>');
    expect(html).toContain('<caption class="visually-hidden">');
  });

  it('filters by status and ignores an unknown status', async () => {
    const html = await (await get('/cases?status=resolved', 'lee')).text();
    expect(html).toContain('Bob secret problem');
    expect(html).not.toContain('Alice new problem');
    expect(html).toContain('3 cases in total'); // the count is for the whole scope
    await get('/cases?status=bogus', 'lee');
    expect(listCalls[1]).toEqual({});
  });

  it('opens any case, with screenshot, and shows the status form with a CSRF token', async () => {
    const { res, html, token } = await open(CASE_A1, 'lee');
    expect(res.status).toBe(200);
    expect(html).toContain(`src="/cases/${CASE_A1}/attachments/${SHOT}"`);
    expect(html).toContain('Change status');
    expect(html).toContain(`action="/cases/${CASE_A1}/status"`);
    expect(token.length).toBeGreaterThan(10);
    for (const s of CASE_STATUSES) expect(html).toContain(`<option value="${s}"`);
    expect((await open(CASE_B1, 'lee')).res.status).toBe(200);
    expect((await get(`/cases/${MISSING}`, 'lee')).status).toBe(404);
  });

  it('a read-only role (admin) can read all but gets no form and cannot change status', async () => {
    const { res, html, token, cookie } = await open(CASE_A1, 'admin');
    expect(res.status).toBe(200);
    expect(html).not.toContain('Change status');
    const post = await postStatus(CASE_A1, 'admin', { status: 'new', _csrf: token }, { cookie });
    expect(post.status).toBe(403);
    expect(changes).toEqual([]);
  });

  it('changes status to in_progress and can assign to themselves', async () => {
    const { token, cookie } = await open(CASE_A1, 'lee');
    const res = await postStatus(
      CASE_A1,
      'lee',
      { status: 'in_progress', resolution: '', assign_to_me: '1', _csrf: token },
      { cookie },
    );
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(`/cases/${CASE_A1}?updated=1`);
    expect(changes).toEqual([
      { caseId: CASE_A1, status: 'in_progress', resolution: null, assignTo: LEE },
    ]);
  });

  it('resolving needs the "what fixed it" text', async () => {
    const { token, cookie } = await open(CASE_A1, 'lee');
    const refused = await postStatus(
      CASE_A1,
      'lee',
      { status: 'resolved', resolution: '   ', _csrf: token },
      { cookie },
    );
    const html = await refused.text();
    expect(refused.status).toBe(400);
    expect(html).toContain('Please say what fixed it');
    expect(changes).toEqual([]);

    const ok = await postStatus(
      CASE_A1,
      'lee',
      { status: 'resolved', resolution: '  Replaced toner  ', _csrf: token },
      { cookie },
    );
    expect(ok.status).toBe(303);
    expect(changes).toEqual([
      { caseId: CASE_A1, status: 'resolved', resolution: 'Replaced toner', assignTo: null },
    ]);
  });

  it('refuses an unknown status and a missing case', async () => {
    const { token, cookie } = await open(CASE_A1, 'lee');
    expect(
      (await postStatus(CASE_A1, 'lee', { status: 'closed', _csrf: token }, { cookie })).status,
    ).toBe(400);
    expect(
      (await postStatus(MISSING, 'lee', { status: 'new', _csrf: token }, { cookie })).status,
    ).toBe(404);
    expect(changes).toEqual([]);
  });

  it('a status post without a CSRF token is 403 and writes nothing', async () => {
    const { cookie } = await open(CASE_A1, 'lee');
    const noToken = await postStatus(CASE_A1, 'lee', { status: 'in_progress' }, { cookie });
    const badToken = await postStatus(
      CASE_A1,
      'lee',
      { status: 'in_progress', _csrf: 'forged' },
      { cookie },
    );
    expect(noToken.status).toBe(403);
    expect(badToken.status).toBe(403);
    expect(changes).toEqual([]);
  });
});

describe('2.5 escaping', () => {
  it('escapes case text in the list and the detail page', async () => {
    const evil = '<script>alert(1)</script><img src=x onerror=alert(2)>';
    cases[0] = makeCase({
      id: CASE_A1,
      createdBy: ALICE,
      problem: evil,
      recentEvents: evil,
      whatWasTried: evil,
      resolution: evil,
      status: 'resolved',
      createdByName: evil,
      assignedTo: LEE,
      assignedToName: evil,
      attachments: [{ id: SHOT, originalName: '"><script>x</script>.png' }],
    });
    const list = await (await get('/cases', 'lee')).text();
    const { html } = await open(CASE_A1, 'lee');
    for (const page of [list, html]) {
      expect(page).not.toContain('<script>alert');
      expect(page).not.toContain('<img src=x');
      expect(page).not.toContain('"><script>');
      expect(page).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    }
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)/i); // only the external script file
    expect(html).not.toMatch(/\sstyle=/i);
  });
});

describe('2.5 the module as mounted', () => {
  it('does not shadow /new, and serves its CSS to readers', async () => {
    const app = express();
    app.use((req, _res, next) => {
      const who = req.get('x-test-principal');
      if (who !== undefined) req.principal = principals[who] ?? null;
      next();
    });
    app.use('/cases', casesModuleRouter);
    app.use(errorHandler);
    const srv = app.listen(0);
    await new Promise<void>((resolve) => srv.once('listening', resolve));
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    try {
      const form = await fetch(`${url}/cases/new`, { headers: as('alice') });
      expect(form.status).toBe(200);
      expect(await form.text()).toContain('Log a case');
      // Level 2 has no case:create, so /new stays a 403 rather than falling through to :caseId.
      expect((await fetch(`${url}/cases/new`, { headers: as('lee') })).status).toBe(403);
      for (const who of ['alice', 'lee']) {
        const css = await fetch(`${url}/cases/assets/case-list.css`, { headers: as(who) });
        expect(css.status).toBe(200);
        expect(css.headers.get('content-type')).toMatch(/css/);
      }
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });
});

// The SQL itself runs against Postgres: set TEST_DATABASE_URL to run, otherwise skipped.
const dbUrl = process.env.TEST_DATABASE_URL;
(dbUrl ? describe : describe.skip)('2.5 queries (needs TEST_DATABASE_URL)', () => {
  const SCHEMA = 'test_2_5_case_lists';
  let pool: pg.Pool;
  let admin: pg.Client;
  const q = () => createCaseQueries(() => pool);
  const ids = { a: '', b: '', l2: '' };

  beforeAll(async () => {
    const u = new URL(dbUrl as string);
    u.searchParams.set('options', `-c search_path=${SCHEMA},public`);
    admin = new pg.Client({ connectionString: dbUrl as string });
    await admin.connect();
    await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await admin.query(`CREATE SCHEMA ${SCHEMA}`);
    pool = new pg.Pool({ connectionString: u.toString(), max: 1 });
    await migrate({ connectionString: u.toString() });
    const p = async (name: string) =>
      (
        await pool.query<{ id: string }>(
          `INSERT INTO principals (type, display_name) VALUES ('user', $1) RETURNING id`,
          [name],
        )
      ).rows[0]!.id;
    ids.a = await p('Test A');
    ids.b = await p('Test B');
    ids.l2 = await p('Test L2');
  });
  afterAll(async () => {
    await pool.end();
    await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await admin.end();
  });

  const insert = async (by: string, problem: string) =>
    (
      await pool.query<{ id: string }>(
        `INSERT INTO cases (created_by, problem, recent_events, what_was_tried)
         VALUES ($1, $2, 'e', 't') RETURNING id`,
        [by, problem],
      )
    ).rows[0]!.id;

  it('lists only the owner cases, newest first, with counts', async () => {
    const first = await insert(ids.a, 'first');
    const second = await insert(ids.a, 'second');
    await insert(ids.b, 'not mine');
    const mine = await q().list({ createdBy: ids.a });
    expect(mine.rows.map((r) => r.id)).toEqual([second, first]);
    expect(mine.counts.new).toBe(2);
    const all = await q().list({});
    expect(all.rows.length).toBeGreaterThanOrEqual(3);
    // Reporter and assignee come from principals.display_name.
    expect(mine.rows[0]?.createdByName).toBe('Test A');
    expect(mine.rows[0]?.assignedToName).toBeNull();
  });

  it('resolves with text, sets resolved_at, and clears it when reopened', async () => {
    const id = await insert(ids.a, 'to resolve');
    expect(
      await q().changeStatus({
        caseId: id,
        status: 'resolved',
        resolution: 'Fixed',
        assignTo: ids.l2,
      }),
    ).toBe(true);
    let c = await q().get(id);
    expect(c?.status).toBe('resolved');
    expect(c?.resolution).toBe('Fixed');
    expect(c?.resolvedAt).toBeInstanceOf(Date);
    expect(c?.assignedTo).toBe(ids.l2);
    await q().changeStatus({ caseId: id, status: 'in_progress', resolution: null, assignTo: null });
    c = await q().get(id);
    expect(c?.resolvedAt).toBeNull();
    expect(c?.assignedTo).toBe(ids.l2);
  });

  it('the database refuses resolved without a resolution', async () => {
    const id = await insert(ids.a, 'no text');
    await expect(
      q().changeStatus({ caseId: id, status: 'resolved', resolution: null, assignTo: null }),
    ).rejects.toThrow(/resolved_needs_resolution/);
  });

  it('returns null / false for a missing case', async () => {
    expect(await q().get(MISSING)).toBeNull();
    expect(
      await q().changeStatus({ caseId: MISSING, status: 'new', resolution: null, assignTo: null }),
    ).toBe(false);
  });
});
