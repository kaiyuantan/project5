/**
 * Task 1.8: every role against every route, black-box over HTTP against the real app
 * (createApp() on a random port, real Postgres schema, users from seedAuthUsers).
 *
 * The expected status per role follows docs/SCHEMA.md "Roles and permissions". Statuses are
 * compared exactly, so a route that answers 200 to a role that should get 401/403/404 fails.
 * The route list is cross-checked against the mounted app: a new route that is not in
 * MATRIX below fails the "every mounted route is in the matrix" test until someone adds it.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  Client,
  describeWithDb,
  mountedRoutes,
  multipart,
  startTestApp,
  TINY_PNG,
  VALID_CASE,
  type Reply,
  type TestApp,
  type TestUser,
} from '../security/1.8-harness.js';

const ROLES = ['anonymous', 'level1', 'otherLevel1', 'level2', 'admin'] as const;
type Role = (typeof ROLES)[number];

/** The status each role must get. */
type Expected = Record<Role, number>;

interface Ctx {
  t: TestApp;
  /** A signed-in client per role (anonymous has no session). */
  as: Record<Role, Client>;
  users: Record<Exclude<Role, 'anonymous'>, TestUser>;
  /** A screenshot uploaded by level1 through POST /cases (its case is level1's case). */
  attachment: { caseId: string; attachmentId: string };
  /** A case filed by otherLevel1, which level1 must never see. */
  otherCaseId: string;
  /** A stored suggestion on level1's case, for the rating route (5.1). */
  suggestionId: string;
  /** An unanswered self-help attempt made by level1 (8.1). */
  attemptId: string;
}

interface RouteSpec {
  /** Why this row expects what it does (the permission from docs/SCHEMA.md). */
  rule: string;
  expect: Expected;
  /** Sends the request as `role`. Defaults to a plain request to the route's own path. */
  send?: (ctx: Ctx, role: Role) => Promise<Reply>;
  /** Extra checks on a reply, run right after each role's request. */
  check?: (reply: Reply, role: Role, ctx: Ctx) => void | Promise<void>;
  /** Checks side effects after every role has been tried. */
  after?: (ctx: Ctx) => Promise<void>;
}

const ALL = (status: number): Expected => ({
  anonymous: status,
  level1: status,
  otherLevel1: status,
  level2: status,
  admin: status,
});

/** case:create is level1 only. */
const CASE_CREATE: Expected = {
  anonymous: 401,
  level1: 200,
  otherLevel1: 200,
  level2: 403,
  admin: 403,
};

/** suggestion:read: level2 and admin. Level 1 never sees suggestions. */
const SUGGESTION_READ: Expected = {
  anonymous: 401,
  level1: 403,
  otherLevel1: 403,
  level2: 200,
  admin: 200,
};

/** selfhelp:use (8.1): level1 only. */
const SELFHELP: Expected = {
  anonymous: 401,
  level1: 200,
  otherLevel1: 200,
  level2: 403,
  admin: 403,
};

/** case:read:own or case:read:all: every signed-in role. */
const CASE_READ: Expected = { ...ALL(200), anonymous: 401 };

const caseStatus = async (ctx: Ctx, id: string) =>
  (await ctx.t.db.query<{ status: string }>('SELECT status FROM cases WHERE id = $1', [id]))
    .rows[0]!.status;

/** A state-changing request with a CSRF token fetched like a browser (GET /login page). */
async function post(client: Client, path: string, form: Record<string, string>): Promise<Reply> {
  const token = await client.csrfToken();
  return client.request('POST', path, { form, headers: { 'x-csrf-token': token } });
}

const MATRIX: Record<string, RouteSpec> = {
  'GET /health': { rule: 'public liveness check', expect: ALL(200) },
  'GET /': {
    rule: 'public; lands by permission (case:create -> form, else report:read -> dashboard)',
    expect: ALL(302),
    check: (r, role) => {
      const to = {
        anonymous: '/login',
        level1: '/cases/new',
        otherLevel1: '/cases/new',
        admin: '/admin/dashboard',
      };
      expect(r.headers.location).toBe(to[role as keyof typeof to] ?? '/cases');
    },
  },
  'GET /login': { rule: 'public sign-in page', expect: ALL(200) },
  'GET /assets/login.client.js': { rule: 'public sign-in asset', expect: ALL(200) },
  'GET /assets/login.css': { rule: 'public sign-in asset', expect: ALL(200) },
  'POST /login': {
    // Empty credentials: proves the request passes CSRF and the gate and reaches validation.
    rule: 'public; with a valid CSRF token and no credentials it is a 400',
    expect: ALL(400),
    send: (ctx, role) =>
      ctx.as[role]
        .csrfToken()
        .then((token) =>
          ctx.as[role].request('POST', '/login', { json: {}, headers: { 'x-csrf-token': token } }),
        ),
  },
  'POST /logout': {
    rule: 'public; always 204',
    expect: ALL(204),
    // A throwaway session of the same user, so the role's main session survives the matrix.
    send: async (ctx, role) => {
      const c = ctx.t.client('127.0.8.' + (ROLES.indexOf(role) + 1));
      if (role !== 'anonymous') await c.signIn(ctx.users[role]);
      return post(c, '/logout', {});
    },
  },
  'GET /cases/new': { rule: 'case:create', expect: CASE_CREATE },
  'POST /cases': {
    rule: 'case:create (level1 saves and is redirected; nobody else can create)',
    expect: { ...CASE_CREATE, level1: 303, otherLevel1: 303 },
    send: (ctx, role) => post(ctx.as[role], '/cases', VALID_CASE),
    after: async (ctx) => {
      // One case each for the two level1 users (plus one each from setup), none for anyone else.
      const { rows } = await ctx.t.db.query<{ created_by: string; n: number }>(
        'SELECT created_by, count(*)::int AS n FROM cases GROUP BY created_by',
      );
      expect(Object.fromEntries(rows.map((r) => [r.created_by, r.n]))).toEqual({
        [ctx.users.level1.id]: 2,
        [ctx.users.otherLevel1.id]: 2,
      });
    },
  },
  'GET /cases/:caseId/attachments/:attachmentId': {
    // level1 owns the screenshot. Another level1 gets the same 404 as a missing file.
    rule: 'case:read:own (own cases only) or case:read:all',
    expect: { anonymous: 401, level1: 200, otherLevel1: 404, level2: 200, admin: 200 },
    send: (ctx, role) =>
      ctx.as[role].request(
        'GET',
        `/cases/${ctx.attachment.caseId}/attachments/${ctx.attachment.attachmentId}`,
      ),
    check: (r) => {
      if (r.status === 200) expect(r.headers['content-type']).toBe('image/png');
      else expect(r.headers['content-type'] ?? '').not.toContain('image');
    },
  },
  'GET /cases': {
    rule: 'case:read:own lists only your cases; case:read:all lists every case',
    expect: CASE_READ,
    check: (r, role, ctx) => {
      if (r.status !== 200) return;
      const mine = ctx.attachment.caseId; // level1's
      const theirs = ctx.otherCaseId; // otherLevel1's
      const shown = { mine: r.text.includes(mine), theirs: r.text.includes(theirs) };
      const want =
        role === 'level1'
          ? { mine: true, theirs: false }
          : role === 'otherLevel1'
            ? { mine: false, theirs: true }
            : { mine: true, theirs: true };
      expect([role, shown]).toEqual([role, want]);
    },
  },
  'GET /cases/:caseId': {
    // level1's case. Another level1 gets the same 404 as a case that does not exist.
    rule: 'case:read:own (own cases only) or case:read:all',
    expect: { anonymous: 401, level1: 200, otherLevel1: 404, level2: 200, admin: 200 },
    send: (ctx, role) => ctx.as[role].request('GET', `/cases/${ctx.attachment.caseId}`),
    check: (r) => {
      expect(r.text.includes(VALID_CASE.problem)).toBe(r.status === 200);
    },
  },
  'POST /cases/:caseId/status': {
    rule: 'case:update:status (level2 only)',
    expect: { anonymous: 401, level1: 403, otherLevel1: 403, level2: 303, admin: 403 },
    // Everyone else tries to resolve the case; level2 moves it to in_progress.
    send: (ctx, role) =>
      post(
        ctx.as[role],
        `/cases/${ctx.attachment.caseId}/status`,
        role === 'level2'
          ? { status: 'in_progress' }
          : { status: 'resolved', resolution: `forged by ${role}` },
      ),
    check: async (_r, role, ctx) => {
      const expected = ROLES.indexOf(role) < ROLES.indexOf('level2') ? 'new' : 'in_progress';
      expect([role, await caseStatus(ctx, ctx.attachment.caseId)]).toEqual([role, expected]);
    },
  },
  'GET /admin/dashboard': {
    rule: 'report:read (admin only)',
    expect: { anonymous: 401, level1: 403, otherLevel1: 403, level2: 403, admin: 200 },
  },
  'GET /admin/assets/dashboard.css': {
    rule: 'report:read (admin only)',
    expect: { anonymous: 401, level1: 403, otherLevel1: 403, level2: 403, admin: 200 },
  },
  'GET /cases/assets/case-list.css': { rule: 'case:read:own or case:read:all', expect: CASE_READ },
  'GET /cases/assets/page.js': { rule: 'case:read:own or case:read:all', expect: CASE_READ },
  'GET /cases/assets/cases.css': { rule: 'case:create', expect: CASE_CREATE },
  'GET /cases/assets/case-form.client.js': { rule: 'case:create', expect: CASE_CREATE },
  // Level 1 self-help (8.1): selfhelp:use is level1 only; steps only, no case data.
  'POST /self-help': {
    rule: 'selfhelp:use (level1 only)',
    expect: SELFHELP,
    send: (ctx, role) =>
      ctx.as[role].csrfToken().then((token) =>
        ctx.as[role].request('POST', '/self-help', {
          json: VALID_CASE,
          headers: { 'x-csrf-token': token },
        }),
      ),
    check: (r) => {
      if (r.status !== 200) return;
      expect(Object.keys(r.json() as object).sort()).toEqual(['attemptId', 'noGoodMatch', 'steps']);
    },
  },
  'POST /self-help/:attemptId/outcome': {
    // level1's own attempt: answered once (200). otherLevel1 asking for the same id gets 404.
    rule: 'selfhelp:use (level1 only; only the creator may answer)',
    expect: { anonymous: 401, level1: 200, otherLevel1: 404, level2: 403, admin: 403 },
    send: async (ctx, role) => {
      const token = await ctx.as[role].csrfToken();
      return ctx.as[role].request('POST', `/self-help/${ctx.attemptId}/outcome`, {
        json: { outcome: 'worked' },
        headers: { 'x-csrf-token': token },
      });
    },
  },
  'GET /self-help/assets/selfhelp.client.js': { rule: 'selfhelp:use', expect: SELFHELP },
  'GET /self-help/assets/selfhelp.css': { rule: 'selfhelp:use', expect: SELFHELP },
  // The suggestion panel (4.5): suggestion:read is granted to level2 and admin, never level1.
  'GET /suggestions/:caseId': {
    rule: 'suggestion:read (level2 and admin)',
    expect: SUGGESTION_READ,
    send: (ctx, role) => ctx.as[role].request('GET', `/suggestions/${ctx.attachment.caseId}`),
  },
  'GET /suggestions/assets/suggestions.css': {
    rule: 'suggestion:read (level2 and admin)',
    expect: SUGGESTION_READ,
  },
  'POST /suggestions/:caseId': {
    rule: 'suggestion:read (level2 and admin)',
    // 303 back to the case page once a suggestion is stored (no model key: rules or no match).
    expect: { anonymous: 401, level1: 403, otherLevel1: 403, level2: 303, admin: 303 },
    send: (ctx, role) => post(ctx.as[role], `/suggestions/${ctx.attachment.caseId}`, {}),
  },
  // Ratings (5.1): suggestion:rate is level2 only (admin may read suggestions, not rate them).
  'POST /feedback/:suggestionId': {
    rule: 'suggestion:rate (level2 only)',
    expect: { anonymous: 401, level1: 403, otherLevel1: 403, level2: 303, admin: 403 },
    send: (ctx, role) => post(ctx.as[role], `/feedback/${ctx.suggestionId}`, { rating: 'up' }),
    after: async (ctx) => {
      const { rows } = await ctx.t.db.query<{ principal_id: string }>(
        'SELECT principal_id FROM feedback',
      );
      expect(rows.map((r) => r.principal_id)).toEqual([ctx.users.level2.id]);
    },
  },
};

describeWithDb('1.8 every role against every route (real app, real database)', () => {
  let ctx: Ctx;

  beforeAll(async () => {
    const t = await startTestApp('test_1_8_route_matrix');
    const otherLevel1 = await t.addUser('level1');
    const users = { ...t.users, otherLevel1 };
    // Each role browses from its own address, so the shared login limiters never interfere.
    const as = {
      anonymous: t.client('127.0.7.1'),
      level1: await t.client('127.0.7.2').signIn(users.level1),
      otherLevel1: await t.client('127.0.7.3').signIn(users.otherLevel1),
      level2: await t.client('127.0.7.4').signIn(users.level2),
      admin: await t.client('127.0.7.5').signIn(users.admin),
    };

    // level1 files a case with a screenshot, the way the form's script does (multipart,
    // token in the header), then we look up what was stored.
    const token = await as.level1.csrfToken();
    const { body, contentType } = multipart(VALID_CASE, {
      field: 'screenshot',
      filename: 'shot.png',
      type: 'image/png',
      bytes: TINY_PNG,
    });
    const created = await as.level1.request('POST', '/cases', {
      body,
      headers: { 'content-type': contentType, 'x-csrf-token': token },
    });
    expect(created.status).toBe(303);
    const { rows } = await t.db.query<{ caseId: string; attachmentId: string }>(
      `SELECT c.id AS "caseId", a.id AS "attachmentId"
         FROM attachments a JOIN cases c ON c.id = a.case_id WHERE c.created_by = $1`,
      [users.level1.id],
    );
    expect(rows).toHaveLength(1);

    const other = await post(as.otherLevel1, '/cases', VALID_CASE);
    expect(other.status).toBe(303);
    const otherCaseId = /^\/cases\/([0-9a-f-]{36})(?:\?logged=1)?$/.exec(
      String(other.headers.location),
    )?.[1];
    expect(otherCaseId).toBeDefined();
    const suggestion = await t.db.query<{ id: string }>(
      `INSERT INTO suggestions (case_id, body) VALUES ($1, 'Check the cable') RETURNING id`,
      [rows[0]!.caseId],
    );
    const attempt = await t.db.query<{ id: string }>(
      `INSERT INTO self_help_attempts (created_by, problem, recent_events, what_was_tried, steps)
       VALUES ($1, 'p', 'e', 't', 's') RETURNING id`,
      [users.level1.id],
    );
    ctx = {
      t,
      attemptId: attempt.rows[0]!.id,
      as,
      users,
      attachment: rows[0]!,
      otherCaseId: otherCaseId!,
      suggestionId: suggestion.rows[0]!.id,
    };
  }, 60_000);

  afterAll(async () => {
    await ctx?.t.close();
  });

  it('every mounted route is in the matrix, and every matrix row is mounted', () => {
    // If this fails after adding a route: add a row to MATRIX with the status each role
    // should get (per docs/SCHEMA.md), so the new route is tested against every role.
    expect(mountedRoutes(ctx.t.app)).toEqual(Object.keys(MATRIX).sort());
  });

  for (const [route, spec] of Object.entries(MATRIX)) {
    it(`${route} (${spec.rule})`, async () => {
      const [method, path] = route.split(' ') as [string, string];
      const got: Partial<Record<Role, number>> = {};
      for (const role of ROLES) {
        const reply = spec.send
          ? await spec.send(ctx, role)
          : await ctx.as[role].request(method, path);
        got[role] = reply.status;
        await spec.check?.(reply, role, ctx);
      }
      // One assertion for the whole row, so a failure shows every role at once.
      expect(got).toEqual(spec.expect);
      await spec.after?.(ctx);
    });
  }

  it('HEAD gives the same answer as GET for every GET route (no gate bypass by method)', async () => {
    for (const [route, spec] of Object.entries(MATRIX)) {
      const [method, path] = route.split(' ') as [string, string];
      if (method !== 'GET') continue;
      const concrete = path
        .replace(':caseId', ctx.attachment.caseId)
        .replace(':attachmentId', ctx.attachment.attachmentId);
      for (const role of ROLES) {
        const reply = await ctx.as[role].request('HEAD', concrete);
        expect([route, role, reply.status]).toEqual([route, role, spec.expect[role]]);
      }
    }
  });

  it('a signed-out browser asking for a gated page is sent to sign in, never served', async () => {
    for (const [route, spec] of Object.entries(MATRIX)) {
      const [method, path] = route.split(' ') as [string, string];
      if (method !== 'GET' || spec.expect.anonymous !== 401) continue;
      const concrete = path
        .replace(':caseId', ctx.attachment.caseId)
        .replace(':attachmentId', ctx.attachment.attachmentId);
      const r = await ctx.as.anonymous.request('GET', concrete, {
        headers: { accept: 'text/html,application/xhtml+xml' },
      });
      expect([route, r.status, r.headers.location]).toEqual([
        route,
        302,
        `/login?next=${encodeURIComponent(concrete)}`,
      ]);
    }
  });

  it('gated routes stay gated under path tricks (case, trailing slash, encoding)', async () => {
    for (const path of ['/CASES/NEW', '/cases/new/', '/cases/%6eew', '/cases//new']) {
      const anon = await ctx.as.anonymous.request('GET', path);
      expect([path, anon.status]).not.toEqual([path, 200]);
      const l2 = await ctx.as.level2.request('GET', path);
      expect([path, l2.status]).not.toEqual([path, 200]);
    }
  });

  it('unknown routes are 404 for everyone, never a 200', async () => {
    for (const role of ROLES) {
      for (const path of ['/admin', '/users', '/cases/assets/../routes.ts', '/cases/a/b/c']) {
        const reply = await ctx.as[role].request('GET', path);
        expect([role, path, reply.status]).toEqual([role, path, 404]);
      }
    }
  });
});
