import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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
import {
  createCasesRouter,
  createInsertCase,
  type NewCase,
} from '../../src/modules/cases/routes.js';
import {
  buildChecklist,
  escapeHtml,
  renderCaseForm,
} from '../../src/modules/cases/views/case-form.js';

const policy = buildPolicy(permissions);
const make = (roles: string[]): Principal | null =>
  createPrincipal(
    {
      id: '00000000-0000-4000-8000-00000000000a',
      type: 'user',
      displayName: 'T',
      roles,
      active: true,
    },
    policy,
  );
const principals: Record<string, Principal | null> = {
  level1: make(['level1']),
  level2: make(['level2']),
};

const ID = '11111111-1111-4111-8111-111111111111';
let saved: NewCase[] = [];
let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  // Stand-in for the session middleware (task 1.3): who is calling, by header.
  app.use((req, _res, next) => {
    const who = req.get('x-test-principal');
    if (who !== undefined) req.principal = principals[who] ?? null;
    next();
  });
  app.use(csrfProtection({ secret: 'x'.repeat(40), secureCookie: false }));
  app.use(
    '/cases',
    createCasesRouter(
      async (input) => {
        saved.push(input);
        return ID;
      },
      async () => {},
      async () => {}, // screening recorder: no database in these tests
    ),
  );
  app.use(errorHandler);
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
beforeEach(() => {
  saved = [];
});

const as = (who: string, extra: Record<string, string> = {}) => ({
  'x-test-principal': who,
  ...extra,
});

/** Opens the form as level1 and returns the CSRF token and the cookie that goes with it. */
async function openForm(who = 'level1') {
  const res = await fetch(`${base}/cases/new`, { headers: as(who) });
  const html = await res.text();
  const token = /name="_csrf" value="([^"]+)"/.exec(html)?.[1] ?? '';
  const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  return { res, html, token, cookie };
}

const post = (body: Record<string, string>, headers: Record<string, string>) =>
  fetch(`${base}/cases`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams(body).toString(),
  });

const GOOD = {
  problem: 'Printer on floor two shows offline for the whole team',
  recent_events: 'Desks were moved last Friday',
  what_was_tried: 'Rebooted the printer and the PC',
};

describe('2.2 permissions', () => {
  it('declares case:create for level1 only, and the module router is a secureRouter', () => {
    expect(isSecureRouter(createCasesRouter())).toBe(true);
    expect(policy.grantsFor(['level1']).has('case:create')).toBe(true);
    expect(policy.grantsFor(['level2']).has('case:create')).toBe(false);
  });

  it('anonymous: 401 on the form, the post and the assets', async () => {
    for (const path of [
      '/cases/new',
      '/cases/assets/cases.css',
      '/cases/assets/case-form.client.js',
    ]) {
      expect((await fetch(`${base}${path}`)).status).toBe(401);
    }
    // The CSRF check runs first in the app, so an anonymous post is refused either way.
    expect([401, 403]).toContain((await post(GOOD, {})).status);
    expect(saved).toEqual([]);
  });

  it('level2 (no case:create): 403 on the form and on the post', async () => {
    expect((await fetch(`${base}/cases/new`, { headers: as('level2') })).status).toBe(403);
    expect((await post(GOOD, as('level2'))).status).toBe(403);
    expect(saved).toEqual([]);
  });
});

describe('2.2 the form page', () => {
  it('shows the four fields and a four-item checklist to level1', async () => {
    const { res, html } = await openForm();
    expect(res.status).toBe(200);
    for (const name of ['problem', 'recent_events', 'what_was_tried']) {
      expect(html).toContain(`<textarea id="${name}" name="${name}"`);
    }
    expect(html).toContain('type="file" id="screenshot" name="screenshot"');
    expect(html).toContain('width=device-width, initial-scale=1');
    expect(html).toContain('<a href="/cases">My cases</a>');
    expect(html.match(/<li data-item=/g)).toHaveLength(4);
    expect(html).toContain('0 of 3 required details ready');
  });

  it('serves its CSS and script to level1', async () => {
    const css = await fetch(`${base}/cases/assets/cases.css`, { headers: as('level1') });
    expect(css.status).toBe(200);
    expect(await css.text()).toContain('@media (min-width');
    const js = await fetch(`${base}/cases/assets/case-form.client.js`, { headers: as('level1') });
    expect(js.status).toBe(200);
  });

  it('uses no inline script, style or event handler (the CSP forbids them)', async () => {
    const { html } = await openForm();
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)/i);
    expect(html).not.toMatch(/<style/i);
    expect(html).not.toMatch(/\sstyle=/i);
    expect(html).not.toMatch(/\son[a-z]+=/i);
  });

  it('escapes what it prints', () => {
    const html = renderCaseForm({
      csrfToken: '"><script>x</script>',
      values: { problem: '</textarea><img src=x>', recent_events: '', what_was_tried: '' },
      errors: { problem: '<b>' },
    });
    expect(html).not.toContain('<img src=x>');
    expect(html).not.toContain('<script>x');
    expect(html).not.toContain('<b>');
    expect(escapeHtml(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&#39;');
  });
});

describe('2.2 live checklist', () => {
  const empty = { problem: '', recent_events: '', what_was_tried: '' };

  it('ticks an item only when the screening rules would accept it', () => {
    expect(buildChecklist(empty, false).every((i) => !i.done)).toBe(true);
    // One character, or whitespace, is not enough detail: the server would block it.
    const some = buildChecklist({ ...empty, problem: 'x', what_was_tried: '   ' }, true);
    expect(some.filter((i) => i.done).map((i) => i.id)).toEqual(['screenshot']);
    expect(buildChecklist({ ...GOOD }, true).every((i) => i.done)).toBe(true);
    expect(buildChecklist(empty, false).map((i) => i.id)).toEqual([
      'problem',
      'screenshot',
      'recent_events',
      'what_was_tried',
    ]);
  });

  it('is rendered from the current values when the form comes back', () => {
    const html = renderCaseForm({ csrfToken: 't', values: { ...empty, problem: GOOD.problem } });
    expect(html).toContain('1 of 3 required details ready');
    expect(html).toMatch(/<li data-item="problem" class="state-ok done">/);
  });

  it('the client script updates the same items (smoke check on its source)', () => {
    const js = readFileSync(
      join(process.cwd(), 'src/modules/cases/views/case-form.client.js'),
      'utf8',
    );
    expect(js).toContain('[data-checklist]');
    expect(js).toContain("addEventListener('input'");
    expect(js).toContain("addEventListener('change'");
  });
});

describe('2.2 posting a case', () => {
  it('rejects a post without a CSRF token (403), and saves nothing', async () => {
    const { cookie } = await openForm();
    expect((await post(GOOD, as('level1', { cookie }))).status).toBe(403);
    expect(saved).toEqual([]);
  });

  it('rejects a token that does not match the cookie', async () => {
    const { token } = await openForm();
    const other = await openForm();
    const res = await post({ ...GOOD, _csrf: token }, as('level1', { cookie: other.cookie }));
    expect(res.status).toBe(403);
    expect(saved).toEqual([]);
  });

  it('saves with a valid token, as the signed-in principal, then redirects', async () => {
    const { token, cookie } = await openForm();
    const res = await post(
      { ...GOOD, _csrf: token, created_by: 'someone-else' },
      as('level1', { cookie }),
    );
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(`/cases/${ID}?logged=1`);
    expect(saved).toEqual([
      {
        createdBy: '00000000-0000-4000-8000-00000000000a',
        problem: GOOD.problem,
        recentEvents: GOOD.recent_events,
        whatWasTried: GOOD.what_was_tried,
      },
    ]);
  });

  it('re-shows the form with messages when a field is blank, keeping what was typed', async () => {
    const { token, cookie } = await openForm();
    const res = await post(
      { ...GOOD, recent_events: '   ', _csrf: token },
      as('level1', { cookie }),
    );
    expect(res.status).toBe(400);
    const html = await res.text();
    expect(html).toContain('Please provide more information');
    expect(html).toContain('What changed shortly before this started');
    expect(html).toContain('Printer on floor two');
    expect(saved).toEqual([]);
  });

  it('shows the saved banner only for a well-formed id', async () => {
    const ok = await (
      await fetch(`${base}/cases/new?saved=${ID}`, { headers: as('level1') })
    ).text();
    expect(ok).toContain('Case saved');
    const bad = await (
      await fetch(`${base}/cases/new?saved=%3Cscript%3E`, { headers: as('level1') })
    ).text();
    expect(bad).not.toContain('Case saved');
  });
});

// The insert itself runs against Postgres: set TEST_DATABASE_URL to run, otherwise skipped.
const dbUrl = process.env.TEST_DATABASE_URL;
(dbUrl ? describe : describe.skip)('2.2 insert into cases (needs TEST_DATABASE_URL)', () => {
  it('writes a row with status new, passing values as parameters', async () => {
    const schema = 'test_2_2_case_form';
    const u = new URL(dbUrl as string);
    u.searchParams.set('options', `-c search_path=${schema},public`);
    const db = new pg.Client({ connectionString: u.toString() });
    await db.connect();
    await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await db.query(`CREATE SCHEMA ${schema}`);
    try {
      await migrate({ connectionString: u.toString() });
      const who = (
        await db.query<{ id: string }>(
          `INSERT INTO principals (type, display_name) VALUES ('user', 'T') RETURNING id`,
        )
      ).rows[0]!.id;
      const id = await createInsertCase(() => db)({
        createdBy: who,
        problem: "p'; DROP TABLE cases; --",
        recentEvents: 'r',
        whatWasTried: 't',
      });
      const row = (await db.query('SELECT * FROM cases WHERE id = $1', [id])).rows[0];
      expect(row.status).toBe('new');
      expect(row.problem).toBe("p'; DROP TABLE cases; --");
      expect(row.created_by).toBe(who);
    } finally {
      await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await db.end();
    }
  });
});
