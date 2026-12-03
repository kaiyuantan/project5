/**
 * Demo-rehearsal fixes, checked by permission (never by role name):
 *
 * 1. The rating thumbs (5.1) on the case page GET /cases/:id: only people with suggestion:rate
 *    (Level 2) get them, never admin (suggestion:read only) or Level 1. The current choice is
 *    marked, and rating lands back on the case page showing it.
 * 2. The "Dashboard" link in the shared header: only with report:read (admin).
 * 3. The landing page GET /: case:create -> /cases/new, else report:read -> /admin/dashboard,
 *    else /cases.
 *
 * The full flow runs against the real app and a real Postgres schema (the 1.8 harness), so it
 * needs TEST_DATABASE_URL; the header and fallback checks need no database.
 */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { csrfProtection } from '../../src/middleware/csrf.js';
import { errorHandler } from '../../src/middleware/errors.js';
import { buildPolicy } from '../../src/permissions/policy.js';
import { createPrincipal, type Principal } from '../../src/permissions/principal.js';
import { permissions as casePermissions } from '../../src/modules/cases/permissions.js';
import { permissions as ragPermissions } from '../../src/modules/rag/permissions.js';
import { permissions as reportPermissions } from '../../src/modules/reports/permissions.js';
import { createListRouter } from '../../src/modules/cases/list-routes.js';
import type { CaseDetail, CaseQueries } from '../../src/modules/cases/queries.js';
import type { PanelSuggestion } from '../../src/modules/rag/views/suggestion-types.js';
import { renderHeader } from '../../src/views/page-header.js';
import {
  Client,
  describeWithDb,
  startTestApp,
  VALID_CASE,
  type TestApp,
} from '../security/1.8-harness.js';

const THUMBS = 'Were these suggestions helpful?';
const DASHBOARD_LINK = '<a href="/admin/dashboard"';

describeWithDb('case page thumbs, Dashboard link and landing page (real app)', () => {
  let t: TestApp;
  let ip = 0;
  const fresh = () => t.client(`127.0.77.${++ip}`);
  let level1: Client;
  let level2: Client;
  let admin: Client;
  let caseId = '';
  let suggestionId = '';

  beforeAll(async () => {
    t = await startTestApp('test_1_8_case_thumbs');
    level1 = await fresh().signIn(t.users.level1);
    level2 = await fresh().signIn(t.users.level2);
    admin = await fresh().signIn(t.users.admin);
    const created = await level1.request('POST', '/cases', {
      form: VALID_CASE,
      headers: { 'x-csrf-token': await level1.csrfToken() },
    });
    caseId = /^\/cases\/([0-9a-f-]{36})/.exec(String(created.headers.location))?.[1] ?? '';
    expect(caseId).not.toBe('');
  }, 60_000);
  afterAll(async () => {
    await t?.close();
  });

  const casePage = (c: Client) => c.request('GET', `/cases/${caseId}`);

  it('before any suggestion exists, the case page shows the empty panel and no thumbs', async () => {
    const r = await casePage(level2);
    expect(r.status).toBe(200);
    expect(r.text).toContain('No suggestions yet for this case.');
    expect(r.text).not.toContain(THUMBS);
  });

  it('once a suggestion is stored, Level 2 sees the thumbs on a fresh case page load', async () => {
    // As POST /suggestions/:caseId would store it (without calling a model in a test).
    suggestionId = (
      await t.db.query<{ id: string }>(
        `INSERT INTO suggestions (case_id, body) VALUES ($1, 'Restart the print spooler') RETURNING id`,
        [caseId],
      )
    ).rows[0]!.id;
    const r = await casePage(level2);
    expect(r.status).toBe(200);
    expect(r.text).toContain(THUMBS);
    expect(r.text).toContain(`action="/feedback/${suggestionId}"`);
    expect(r.text).toContain('aria-pressed="false"');
    expect(r.text).not.toContain('aria-pressed="true"');
    expect(r.text).not.toContain('You rated this');
  });

  it('admin (suggestion:read, not suggestion:rate) sees the panel but no thumbs', async () => {
    const r = await casePage(admin);
    expect(r.status).toBe(200);
    expect(r.text).toContain('Suggested next steps');
    expect(r.text).not.toContain(THUMBS);
    expect(r.text).not.toContain('/feedback/');
  });

  it('Level 1 sees neither the panel nor the thumbs on their own case', async () => {
    const r = await casePage(level1);
    expect(r.status).toBe(200);
    expect(r.text).not.toContain('Suggested next steps');
    expect(r.text).not.toContain(THUMBS);
    expect(r.text).not.toContain('/feedback/');
  });

  it('rating from the case page lands back on it, showing and marking the choice', async () => {
    const r = await level2.request('POST', `/feedback/${suggestionId}`, {
      form: { rating: 'down', reason: 'Too vague' },
      headers: { 'x-csrf-token': await level2.csrfToken() },
    });
    expect(r.status).toBe(303);
    expect(r.headers.location).toBe(`/cases/${caseId}`);

    const page = await level2.request('GET', String(r.headers.location));
    expect(page.status).toBe(200);
    expect(page.text).toContain('You rated this not helpful.');
    expect(page.text).toMatch(/value="down"[^>]*aria-pressed="true"/);
    expect(page.text).toMatch(/value="up"[^>]*aria-pressed="false"/);
    expect(page.text).toContain('value="Too vague"');
  });

  it("another Level 2 person sees their own (empty) rating, not someone else's", async () => {
    const other = await fresh().signIn(await t.addUser('level2'));
    const r = await casePage(other);
    expect(r.text).toContain(THUMBS);
    expect(r.text).not.toContain('You rated this');
    expect(r.text).not.toContain('Too vague');
  });

  it('only admin (report:read) is sent to the dashboard; the others keep their landing page', async () => {
    expect((await admin.request('GET', '/')).headers.location).toBe('/admin/dashboard');
    expect((await level1.request('GET', '/')).headers.location).toBe('/cases/new');
    expect((await level2.request('GET', '/')).headers.location).toBe('/cases');
    expect((await fresh().request('GET', '/')).headers.location).toBe('/login');
    expect((await admin.request('GET', '/admin/dashboard')).status).toBe(200);
  });

  it('Level 1 and Level 2 never get a Dashboard link on their pages', async () => {
    for (const [c, path] of [
      [level1, '/cases'],
      [level1, `/cases/${caseId}`],
      [level1, '/cases/new'],
      [level2, '/cases'],
      [level2, `/cases/${caseId}`],
    ] as const) {
      const r = await c.request('GET', path);
      expect([path, r.status]).toEqual([path, 200]);
      expect(r.text).not.toContain(DASHBOARD_LINK);
    }
  });
});

describe('shared header: Dashboard link', () => {
  it('shows the link only when the caller says the person has report:read', () => {
    expect(renderHeader({ csrfToken: 't', canViewDashboard: true })).toContain(
      `${DASHBOARD_LINK}>Dashboard</a>`,
    );
    expect(renderHeader({ csrfToken: 't' })).not.toContain(DASHBOARD_LINK);
    expect(renderHeader({ csrfToken: 't', canViewDashboard: false })).not.toContain(DASHBOARD_LINK);
  });

  it('marks the Dashboard link as the current page when asked', () => {
    const html = renderHeader({ csrfToken: 't', canViewDashboard: true, current: 'dashboard' });
    expect(html).toContain(`${DASHBOARD_LINK} aria-current="page">Dashboard</a>`);
    expect(html).not.toContain('href="/cases" aria-current');
  });
});

describe('case page panel when the rating lookup fails', () => {
  const policy = buildPolicy([...casePermissions, ...ragPermissions, ...reportPermissions]);
  const CASE = 'aaaaaaaa-0000-4000-8000-000000000077';
  const lee: Principal | null = createPrincipal(
    {
      id: '00000000-0000-4000-8000-0000000000c3',
      type: 'user',
      displayName: 'L',
      roles: ['level2'],
      active: true,
    },
    policy,
  );
  const detail: CaseDetail = {
    id: CASE,
    createdBy: '00000000-0000-4000-8000-0000000000a1',
    createdByName: 'Alice',
    assignedTo: null,
    assignedToName: null,
    problem: 'Printer offline',
    recentEvents: 'Moved desks',
    whatWasTried: 'Restarted it',
    status: 'new',
    resolution: null,
    createdAt: new Date('2026-01-01T10:00:00Z'),
    updatedAt: new Date('2026-01-01T10:00:00Z'),
    resolvedAt: null,
    attachments: [],
  };
  const queries: CaseQueries = {
    list: async () => ({ rows: [], counts: { new: 0, in_progress: 0, resolved: 0 } }),
    get: async (id) => (id === CASE ? detail : null),
    changeStatus: async () => true,
  };
  const suggestion: PanelSuggestion = {
    id: 'bbbbbbbb-0000-4000-8000-000000000077',
    caseId: CASE,
    body: 'Check the network cable',
    cited: [],
    noGoodMatch: false,
    model: null,
    createdAt: new Date('2026-01-02T10:00:00Z'),
  };
  let server: Server;
  let base = '';

  beforeAll(async () => {
    const app = express();
    app.use((req, _res, next) => {
      req.principal = lee;
      next();
    });
    app.use(csrfProtection({ secret: 'x'.repeat(40), secureCookie: false }));
    app.use(
      '/cases',
      createListRouter(
        queries,
        async () => suggestion,
        async () => ({ up: 0, down: 0, total: 0, percent: null }),
        async () => {
          throw new Error('db down');
        },
      ),
    );
    app.use(errorHandler);
    server = app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it('still shows the suggestion, without the thumbs', async () => {
    const res = await fetch(`${base}/cases/${CASE}`);
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).toContain('Check the network cable');
    expect(html).not.toContain(THUMBS);
  });
});
