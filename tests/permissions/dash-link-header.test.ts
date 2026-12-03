/**
 * The "Dashboard" link on the case pages, decided by report:read (never by role name):
 * admin's case list and case detail pages carry it, Level 1 and Level 2 pages never do, and
 * aria-current="page" sits on the Dashboard link only on the dashboard itself (never on the case
 * pages). Follows case-thumbs-admin-link.test.ts: the real-app checks need TEST_DATABASE_URL,
 * the router and view checks need no database.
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
import { renderCaseList } from '../../src/modules/cases/views/case-list.js';
import { renderCaseDetail } from '../../src/modules/cases/views/case-detail.js';
import {
  Client,
  describeWithDb,
  startTestApp,
  VALID_CASE,
  type TestApp,
} from '../security/1.8-harness.js';

const DASHBOARD_LINK = '<a href="/admin/dashboard"';
const DASHBOARD_CURRENT = `${DASHBOARD_LINK} aria-current="page">`;

describeWithDb('Dashboard link on the case pages (real app)', () => {
  let t: TestApp;
  let ip = 0;
  const fresh = () => t.client(`127.0.78.${++ip}`);
  let level1: Client;
  let level2: Client;
  let admin: Client;
  let caseId = '';

  beforeAll(async () => {
    t = await startTestApp('test_1_8_dash_link');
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

  it('admin (report:read) gets the Dashboard link on the case list and case detail', async () => {
    for (const path of ['/cases', `/cases/${caseId}`]) {
      const r = await admin.request('GET', path);
      expect([path, r.status]).toEqual([path, 200]);
      expect(r.text).toContain(`${DASHBOARD_LINK}>Dashboard</a>`);
      expect(r.text).not.toContain(DASHBOARD_CURRENT);
    }
  });

  it('Level 1 and Level 2 get no Dashboard link on any case page', async () => {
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

  it('the dashboard still works for admin and links back to the case list', async () => {
    const r = await admin.request('GET', '/admin/dashboard');
    expect(r.status).toBe(200);
    expect(r.text).toContain('href="/cases"');
    expect((await level1.request('GET', '/admin/dashboard')).status).toBe(403);
    expect((await level2.request('GET', '/admin/dashboard')).status).toBe(403);
  });
});

describe('Dashboard link: list router decides by permission', () => {
  const policy = buildPolicy([...casePermissions, ...ragPermissions, ...reportPermissions]);
  const CASE = 'aaaaaaaa-0000-4000-8000-000000000078';
  const OWNER = '00000000-0000-4000-8000-0000000000a1';
  const person = (id: string, role: string): Principal => {
    const p = createPrincipal(
      { id, type: 'user', displayName: role, roles: [role], active: true },
      policy,
    );
    if (!p) throw new Error(`no principal for ${role}`);
    return p;
  };
  const people: Record<string, Principal> = {
    level1: person(OWNER, 'level1'),
    level2: person('00000000-0000-4000-8000-0000000000b2', 'level2'),
    admin: person('00000000-0000-4000-8000-0000000000c3', 'admin'),
  };
  const detail: CaseDetail = {
    id: CASE,
    createdBy: OWNER,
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
  let server: Server;
  let base = '';

  beforeAll(async () => {
    const app = express();
    app.use((req, _res, next) => {
      req.principal = people[String(req.headers['x-test-as'])] ?? null;
      next();
    });
    app.use(csrfProtection({ secret: 'x'.repeat(40), secureCookie: false }));
    app.use(
      '/cases',
      createListRouter(
        queries,
        async () => null,
        async () => ({ up: 0, down: 0, total: 0, percent: null }),
        async () => null,
      ),
    );
    app.use(errorHandler);
    server = app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const page = async (as: string, path: string) => {
    const res = await fetch(`${base}${path}`, { headers: { 'x-test-as': as } });
    expect([as, path, res.status]).toEqual([as, path, 200]);
    return res.text();
  };

  it('admin sees it on the list and the detail page, not marked as current', async () => {
    for (const path of ['/cases', `/cases/${CASE}`]) {
      const html = await page('admin', path);
      expect(html).toContain(`${DASHBOARD_LINK}>Dashboard</a>`);
      expect(html).not.toContain(DASHBOARD_CURRENT);
    }
  });

  it('Level 1 and Level 2 never see it', async () => {
    for (const as of ['level1', 'level2']) {
      for (const path of ['/cases', `/cases/${CASE}`]) {
        expect(await page(as, path)).not.toContain(DASHBOARD_LINK);
      }
    }
  });
});

describe('Dashboard link: case views', () => {
  const NASTY = '"><script>alert(1)</script>';
  const detail: CaseDetail = {
    id: 'aaaaaaaa-0000-4000-8000-000000000079',
    createdBy: '00000000-0000-4000-8000-0000000000a1',
    createdByName: NASTY,
    assignedTo: null,
    assignedToName: null,
    problem: NASTY,
    recentEvents: NASTY,
    whatWasTried: NASTY,
    status: 'new',
    resolution: null,
    createdAt: new Date('2026-01-01T10:00:00Z'),
    updatedAt: new Date('2026-01-01T10:00:00Z'),
    resolvedAt: null,
    attachments: [],
  };

  it('leaves the link out unless canViewDashboard is set', () => {
    const base = {
      scope: 'all' as const,
      list: { rows: [], counts: { new: 0, in_progress: 0, resolved: 0 } },
      canCreate: false,
      canUpdateStatus: false,
      csrfToken: 't',
    };
    expect(renderCaseList(base)).not.toContain(DASHBOARD_LINK);
    expect(renderCaseList({ ...base, canViewDashboard: false })).not.toContain(DASHBOARD_LINK);
    expect(renderCaseList({ ...base, canViewDashboard: true })).toContain(DASHBOARD_LINK);
  });

  it('escapes the page text and token around the link', () => {
    const html = renderCaseDetail({
      detail,
      csrfToken: NASTY,
      canUpdateStatus: false,
      backLabel: 'All cases',
      viewerId: '00000000-0000-4000-8000-0000000000c3',
      canCreate: false,
      canViewDashboard: true,
    });
    expect(html).toContain(`${DASHBOARD_LINK}>Dashboard</a>`);
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain(DASHBOARD_CURRENT);
  });
});
