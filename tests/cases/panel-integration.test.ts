import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { csrfProtection } from '../../src/middleware/csrf.js';
import { errorHandler } from '../../src/middleware/errors.js';
import { buildPolicy } from '../../src/permissions/policy.js';
import { createPrincipal, type Principal } from '../../src/permissions/principal.js';
import { permissions as casePermissions } from '../../src/modules/cases/permissions.js';
import { permissions as ragPermissions } from '../../src/modules/rag/permissions.js';
import { createListRouter } from '../../src/modules/cases/list-routes.js';
import type { CaseDetail, CaseQueries } from '../../src/modules/cases/queries.js';
import type { PanelSuggestion } from '../../src/modules/rag/views/suggestion-types.js';

// The suggestion panel on the case detail page (4.5 integration): Level 2 and admin get it,
// Level 1 never does and the lookup is not even called for them.

const policy = buildPolicy([...casePermissions, ...ragPermissions]);
const CASE = 'aaaaaaaa-0000-4000-8000-000000000001';
const make = (id: string, roles: string[]): Principal | null =>
  createPrincipal({ id, type: 'user', displayName: 'T', roles, active: true }, policy);
const ALICE = '00000000-0000-4000-8000-0000000000a1';
const principals: Record<string, Principal | null> = {
  alice: make(ALICE, ['level1']),
  lee: make('00000000-0000-4000-8000-0000000000c3', ['level2']),
  admin: make('00000000-0000-4000-8000-0000000000d4', ['admin']),
};

const theCase: CaseDetail = {
  id: CASE,
  createdBy: ALICE,
  createdByName: 'Alice',
  assignedTo: null,
  assignedToName: null,
  problem: 'Outlook folder pane has disappeared',
  recentEvents: 'Windows update overnight',
  whatWasTried: 'Restarted Outlook',
  status: 'new',
  resolution: null,
  createdAt: new Date('2026-01-01T10:00:00Z'),
  updatedAt: new Date('2026-01-01T10:00:00Z'),
  resolvedAt: null,
  attachments: [],
};
const fakeQueries: CaseQueries = {
  async list() {
    return { rows: [], counts: { new: 0, in_progress: 0, resolved: 0 } };
  },
  async get(id) {
    return id === CASE ? theCase : null;
  },
  async changeStatus() {
    return true;
  },
};

const SUGGESTION: PanelSuggestion = {
  id: 'bbbbbbbb-0000-4000-8000-000000000001',
  caseId: CASE,
  body: '1. Reset the navigation pane\n2. Restart Outlook',
  cited: [{ id: 'cccccccc-0000-4000-8000-000000000001', title: 'Outlook navigation pane missing' }],
  noGoodMatch: false,
  model: null,
  createdAt: new Date('2026-01-02T10:00:00Z'),
};

let calls: string[] = [];
let lookup: (id: string) => Promise<PanelSuggestion | null>;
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
  app.use(
    '/cases',
    createListRouter(fakeQueries, (id) => {
      calls.push(id);
      return lookup(id);
    }),
  );
  app.use(errorHandler);
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
beforeEach(() => {
  calls = [];
  lookup = async () => SUGGESTION;
});

const page = async (who: string) => {
  const res = await fetch(`${base}/cases/${CASE}`, { headers: { 'x-test-principal': who } });
  return { res, html: await res.text() };
};

describe('suggestion panel on the case page', () => {
  it('Level 2 sees the panel with the stored suggestion, its citations and its stylesheet', async () => {
    const { res, html } = await page('lee');
    expect(res.status).toBe(200);
    expect(calls).toEqual([CASE]);
    expect(html).toContain('Suggested next steps');
    expect(html).toContain('Reset the navigation pane');
    expect(html).toContain('Based on: Outlook navigation pane missing');
    expect(html).toContain('href="/suggestions/assets/suggestions.css"');
    expect(html).toContain(`action="/suggestions/${CASE}"`);
  });

  it('shows the panel before the status form', async () => {
    const { html } = await page('lee');
    expect(html.indexOf('Suggested next steps')).toBeGreaterThan(-1);
    expect(html.indexOf('Suggested next steps')).toBeLessThan(html.indexOf('Change status'));
  });

  it('admin (suggestion:read) sees it too', async () => {
    const { html } = await page('admin');
    expect(html).toContain('Suggested next steps');
  });

  it('Level 1 never sees the panel, and the lookup is not called for them', async () => {
    const { res, html } = await page('alice');
    expect(res.status).toBe(200);
    expect(calls).toEqual([]);
    expect(html).not.toContain('Suggested next steps');
    expect(html).not.toContain('/suggestions/');
    expect(html).not.toContain('Reset the navigation pane');
  });

  it('shows an empty state with a Get suggestions button when nothing is stored yet', async () => {
    lookup = async () => null;
    const { html } = await page('lee');
    expect(html).toContain('No suggestions yet for this case.');
    expect(html).toContain('Get suggestions');
  });

  it('escapes model text and cited titles', async () => {
    lookup = async () => ({
      ...SUGGESTION,
      body: '1. <script>alert(1)</script>',
      cited: [{ id: SUGGESTION.cited[0]!.id, title: '"><img src=x onerror=alert(2)>' }],
    });
    const { html } = await page('lee');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).not.toContain('<img src=x onerror=alert(2)>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('the case page still works, without the panel, if the lookup fails', async () => {
    lookup = async () => {
      throw new Error('database is down');
    };
    const { res, html } = await page('lee');
    expect(res.status).toBe(200);
    expect(html).toContain('Outlook folder pane has disappeared');
    expect(html).not.toContain('Suggested next steps');
    expect(html).not.toContain('database is down');
  });

  it('keeps the panel when a refused status change re-shows the page', async () => {
    const { html, res } = await page('lee');
    const token = /name="_csrf" value="([^"]+)"/.exec(html)?.[1] ?? '';
    const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const refused = await fetch(`${base}/cases/${CASE}/status`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-test-principal': 'lee',
        cookie,
      },
      body: new URLSearchParams({ status: 'resolved', resolution: '', _csrf: token }).toString(),
    });
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain('Suggested next steps');
  });
});
