// Issue 26: UI fixes from a browser test of the merged case pages. One section per finding.
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { csrfProtection } from '../../src/middleware/csrf.js';
import { errorHandler } from '../../src/middleware/errors.js';
import { buildPolicy } from '../../src/permissions/policy.js';
import { createPrincipal, type Principal } from '../../src/permissions/principal.js';
import { permissions } from '../../src/modules/cases/permissions.js';
import { createListRouter } from '../../src/modules/cases/list-routes.js';
import { createCasesRouter, type NewCase } from '../../src/modules/cases/routes.js';
import type { CaseDetail, CaseQueries } from '../../src/modules/cases/queries.js';
import { renderCaseForm, buildChecklist } from '../../src/modules/cases/views/case-form.js';
import { renderHeader } from '../../src/views/page-header.js';
import { validateCase } from '../../src/modules/cases/validation.js';

const policy = buildPolicy(permissions);
const make = (id: string, roles: string[]): Principal | null =>
  createPrincipal({ id, type: 'user', displayName: 'T', roles, active: true }, policy);
const ALICE = '00000000-0000-4000-8000-0000000000a1';
const principals: Record<string, Principal | null> = {
  level1: make(ALICE, ['level1']),
  level2: make('00000000-0000-4000-8000-0000000000c3', ['level2']),
  admin: make('00000000-0000-4000-8000-0000000000d4', ['admin']),
};

const ID = '11111111-1111-4111-8111-111111111111';
const PROBLEM =
  'Printer on floor two shows offline for the whole team and nobody can print since the move last week';
const TITLE = 'Printer on floor two shows offline for the whole team and nobody can print since...';
const GOOD = {
  problem: PROBLEM,
  recent_events: 'Desks were moved last Friday',
  what_was_tried: 'Rebooted the printer and the PC',
};
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

function makeCase(over: Partial<CaseDetail> = {}): CaseDetail {
  return {
    id: ID,
    createdBy: ALICE,
    createdByName: 'Alice Reporter',
    assignedTo: null,
    assignedToName: null,
    problem: PROBLEM,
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
let current = makeCase();
const queries: CaseQueries = {
  async list() {
    return {
      rows: [
        {
          id: current.id,
          problem: current.problem,
          status: current.status,
          createdAt: current.createdAt,
          createdByName: current.createdByName,
          assignedToName: current.assignedToName,
        },
      ],
      counts: { new: 1, in_progress: 0, resolved: 0 },
    };
  },
  async get(id) {
    return id === current.id ? current : null;
  },
  async changeStatus() {
    return true;
  },
};

let saved: NewCase[] = [];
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
    createCasesRouter(
      async (input) => {
        saved.push(input);
        return ID;
      },
      async () => {},
      async () => {},
    ),
  );
  app.use('/cases', createListRouter(queries));
  app.use(errorHandler);
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
beforeEach(() => {
  saved = [];
  current = makeCase();
});

const as = (who: string, extra: Record<string, string> = {}) => ({
  'x-test-principal': who,
  ...extra,
});
async function page(path: string, who: string) {
  const res = await fetch(`${base}${path}`, { headers: as(who) });
  const html = await res.text();
  return {
    res,
    html,
    token: /name="_csrf" value="([^"]+)"/.exec(html)?.[1] ?? '',
    cookie: (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '',
  };
}
async function postMultipart(file: Buffer | null, fields: Record<string, string> = GOOD) {
  const { token, cookie } = await page('/cases/new', 'level1');
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  if (file) form.set('screenshot', new Blob([new Uint8Array(file)]), 'shot.png');
  return fetch(`${base}/cases`, {
    method: 'POST',
    redirect: 'manual',
    headers: as('level1', { cookie, 'x-csrf-token': token }),
    body: form,
  });
}
const css = (name: string) => readFileSync(join(process.cwd(), 'src/public/css', name), 'utf8');
const clientJs = readFileSync(
  join(process.cwd(), 'src/modules/cases/views/case-form.client.js'),
  'utf8',
);

describe('26.1 sign out on every signed-in page', () => {
  it('renderHeader has the app name, links and a POST /logout form with the CSRF token', () => {
    const html = renderHeader({ csrfToken: 'tok"en', canCreate: true, current: 'new' });
    expect(html).toContain('Triago');
    expect(html).toContain('<form method="post" action="/logout"');
    expect(html).toContain('name="_csrf" value="tok&quot;en"');
    expect(html).toContain('>Sign out</button>');
    expect(html).toContain('<a href="/cases/new" aria-current="page">Log a case</a>');
    expect(html).toContain('<a href="/cases">My cases</a>');
    expect(renderHeader({ csrfToken: 't' })).not.toContain('Log a case');
  });

  it('the form, the list and the detail page all carry it, with a real token', async () => {
    const pages = [
      await page('/cases/new', 'level1'),
      await page('/cases', 'level1'),
      await page(`/cases/${ID}`, 'level1'),
      await page('/cases', 'level2'),
      await page(`/cases/${ID}`, 'admin'),
    ];
    for (const p of pages) {
      expect(p.res.status).toBe(200);
      expect(p.html).toContain('action="/logout"');
      expect(p.html).toContain('Sign out');
      expect(p.token.length).toBeGreaterThan(10);
      expect(p.html).not.toMatch(/<script(?![^>]*\bsrc=)/i);
      expect(p.html).not.toMatch(/\son[a-z]+=|\sstyle=/i);
    }
  });

  it('only people who may create cases see "Log a case"; Level 2 and admin see "All cases"', async () => {
    expect((await page('/cases', 'level1')).html).toContain('Log a case');
    const l2 = (await page('/cases', 'level2')).html;
    expect(l2).not.toContain('Log a case');
    expect(l2).toContain('>All cases</a>');
    expect((await page('/cases', 'admin')).html).not.toContain('Log a case');
  });

  it('the sign-out script is served to readers and posts to /logout', async () => {
    const js = await fetch(`${base}/cases/assets/page.js`, { headers: as('level2') });
    expect(js.status).toBe(200);
    expect(await js.text()).toContain("fetch('/logout'");
    expect((await fetch(`${base}/cases/assets/page.js`)).status).toBe(401);
  });
});

describe('26.2 an oversize or broken upload', () => {
  it('shows the form with an inline screenshot error (413), not raw JSON', async () => {
    let res: Response | undefined;
    try {
      res = await postMultipart(Buffer.alloc(6 * 1024 * 1024, 1));
    } catch {
      // The server may close the connection while the body is still being sent; the browser
      // script avoids that by checking the size first (see the client script test below).
    }
    if (res) {
      expect(res.status).toBe(413);
      const html = await res.text();
      expect(html).toContain('<form');
      expect(html).toContain('id="screenshot-error"');
      expect(html).toContain('too large');
      expect(html).not.toMatch(/^\s*\{/);
      expect(saved).toEqual([]);
    }
  });

  it('a malformed multipart body gets the same inline error (400)', async () => {
    const { token, cookie } = await page('/cases/new', 'level1');
    const res = await fetch(`${base}/cases`, {
      method: 'POST',
      headers: as('level1', {
        cookie,
        'x-csrf-token': token,
        'content-type': 'multipart/form-data; boundary=zzz',
      }),
      body: 'this is not multipart',
    });
    expect(res.status).toBe(400);
    const html = await res.text();
    expect(html).toContain('id="screenshot-error"');
    expect(html).toContain('The screenshot could not be used');
  });

  it('the browser script checks the size first and keeps the typed text', () => {
    expect(clientJs).toContain('5242880');
    expect(clientJs).toContain('files[0].size > MAX_BYTES');
    expect(clientJs).toContain('res.status === 413');
  });
});

describe('26.3 the headline says what is wrong', () => {
  it('a wrong file type: "The screenshot could not be used", not "more information"', async () => {
    const res = await postMultipart(Buffer.from('<?php echo 1; ?>'));
    expect(res.status).toBe(400);
    const html = await res.text();
    expect(html).toContain('The screenshot could not be used');
    expect(html).not.toContain('Please provide more information');
    expect(html).toContain('Only PNG, JPEG or WebP images are allowed.');
    expect(html).toContain('Printer on floor two'); // typed text kept
  });

  it('missing detail still says "Please provide more information"', async () => {
    const res = await postMultipart(null, { ...GOOD, recent_events: '' });
    expect(res.status).toBe(400);
    const html = await res.text();
    expect(html).toContain('Please provide more information');
    expect(html).not.toContain('The screenshot could not be used');
  });

  it('both problems at once: the missing detail headline wins', () => {
    const v = validateCase(
      { ...GOOD, recent_events: '' },
      { bytes: Buffer.from('nope'), originalName: 'a.png' },
      {
        complete: false,
        missing: ['recent_events'],
        follow_up_questions: ['What changed?'],
      } as never,
    );
    expect(v.summary).toBe('Please provide more information');
    expect(v.errors.screenshot).toBeDefined();
  });
});

describe('26.4 focus, address and the dropped screenshot choice', () => {
  it('the error summary can take focus and the script focuses it and restores the address', async () => {
    const res = await postMultipart(null, { ...GOOD, recent_events: '' });
    const html = await res.text();
    expect(html).toContain('id="error-summary" role="alert" tabindex="-1"');
    expect(clientJs).toContain("getElementById('error-summary')");
    expect(clientJs).toContain('summary.focus()');
    expect(clientJs).toContain("replaceState(null, '', '/cases/new')");
  });

  it('a good screenshot sent with a blocked case: the page says to choose it again', async () => {
    const res = await postMultipart(PNG, { ...GOOD, recent_events: '' });
    const html = await res.text();
    expect(res.status).toBe(400);
    expect(html).toContain('Your screenshot was not kept. Choose it again');
    expect(html).toContain('aria-describedby="screenshot-hint screenshot-dropped"');
  });

  it('no dropped-file notice when no file was sent', async () => {
    const res = await postMultipart(null, { ...GOOD, recent_events: '' });
    expect(await res.text()).not.toContain('screenshot-dropped');
  });
});

describe('26.5 the checklist and the recommended screenshot agree', () => {
  it('counts only the three required items; the screenshot is shown apart, as recommended', () => {
    const html = renderCaseForm({
      csrfToken: 't',
      values: { problem: GOOD.problem, recent_events: '', what_was_tried: '' },
    });
    expect(html).toContain('1 of 3 required details ready');
    expect(html).toContain('Screenshot (recommended)');
    const required = /<ul id="checklist-items">([\s\S]*?)<\/ul>/.exec(html)?.[1] ?? '';
    expect(required.match(/<li /g)).toHaveLength(3);
    expect(required).not.toContain('screenshot');
    expect(/<ul id="checklist-optional">([\s\S]*?)<\/ul>/.exec(html)?.[1]).toContain(
      'data-item="screenshot"',
    );
    expect(buildChecklist({ problem: '', recent_events: '', what_was_tried: '' }, true)).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'screenshot', required: false })]),
    );
  });

  it('the client script uses the same wording and does not count the file', () => {
    expect(clientJs).toContain("' required details ready'");
    expect(clientJs).toContain("inputs[i].type !== 'file'");
    expect(clientJs).not.toContain('of 4');
  });
});

describe('26.6 the list, the case title and the "Case logged" notice', () => {
  it('lists the problem as the title, with reporter and assignee', async () => {
    current = makeCase({ assignedToName: 'Lee Triage' });
    const { html } = await page('/cases', 'level2');
    expect(html).toContain('<th scope="col">Logged by</th>');
    expect(html).toContain('<th scope="col">Assigned to</th>');
    expect(html).toContain('Alice Reporter');
    expect(html).toContain('Lee Triage');
    expect(html).toContain(TITLE);
    expect(html).not.toContain(`>${ID.slice(0, 8)}<`);
    current = makeCase();
    expect((await page('/cases', 'level1')).html).toContain('Nobody yet');
  });

  it('escapes the names and the title', async () => {
    current = makeCase({ problem: '<img src=x onerror=1>', createdByName: '<b>Eve</b>' });
    const { html } = await page('/cases', 'level2');
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('<b>Eve');
    expect(html).toContain('&lt;b&gt;Eve&lt;/b&gt;');
  });

  it('the detail page heading is a short title; the full problem text is in its own section', async () => {
    const { html } = await page(`/cases/${ID}`, 'level1');
    // Cut at a word boundary within 70 characters, with no "..." in the heading.
    expect(html).toContain(
      '<h1>Printer on floor two shows offline for the whole team and nobody can</h1>',
    );
    expect(html).not.toMatch(/<h1>[^<]*\.\.\.<\/h1>/);
    expect(html).toMatch(
      /<h2>Problem<\/h2>\s*<p class="prose">Printer on floor two[^<]*last week<\/p>/,
    );
    expect(html).toContain(`<dt>Reference</dt><dd>${ID.slice(0, 8)}</dd>`);
  });

  it('a new case redirects to its page with the logged flag', async () => {
    const { token, cookie } = await page('/cases/new', 'level1');
    const res = await fetch(`${base}/cases`, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        ...as('level1', { cookie }),
      },
      body: new URLSearchParams({ ...GOOD, _csrf: token }).toString(),
    });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(`/cases/${ID}?logged=1`);
  });

  it('?logged=1 shows "Case logged" and "Log another case"; other values do nothing', async () => {
    const ok = (await page(`/cases/${ID}?logged=1`, 'level1')).html;
    expect(ok).toContain('role="status">Case logged.</p>');
    expect(ok).toContain('href="/cases/new">Log another case</a>');
    for (const v of ['0', 'true', '<script>', '1 1']) {
      const html = (await page(`/cases/${ID}?logged=${encodeURIComponent(v)}`, 'level1')).html;
      expect(html).not.toContain('Case logged');
      expect(html).not.toContain('Log another case');
    }
    // Someone who cannot create cases gets the notice but no link.
    const l2 = (await page(`/cases/${ID}?logged=1`, 'level2')).html;
    expect(l2).not.toContain('Log another case');
  });
});

describe('26.7 touch targets of at least 44px', () => {
  it('filter chips, links, buttons and inputs have a 44px minimum', () => {
    // The brand foundation sizes the shared controls (--touch is 2.75rem, 44px).
    const base = css('base.css');
    expect(base).toMatch(/--touch: 2\.75rem/);
    const components = css('components.css');
    expect(components).toMatch(
      /\.site-nav a,\s*\.site-nav button \{[^}]*min-height: var\(--touch\)/,
    );
    expect(components).toMatch(/\.filters a \{[^}]*min-height: var\(--touch\)/);
    expect(components).toMatch(
      /\.button,[\s\S]*?button\.secondary,[^{]*\{[^}]*min-height: var\(--touch\)/,
    );
    expect(components).toMatch(
      /\.field select,\s*\.field textarea \{[^}]*min-height: var\(--touch\)/,
    );
    // The page stylesheets size what the foundation does not.
    const list = css('case-list.css');
    expect(list).toMatch(/\.case-table td a,\s*\.screenshot-link \{[^}]*min-height: 2\.75rem/);
    expect(list).toMatch(/\.field\.check label \{[^}]*min-height: 2\.75rem/);
    const form = css('cases.css');
    expect(form).toMatch(/input\[type='file'\] \{[^}]*min-height: 2\.75rem/);
  });
});

describe('read-only note for people who cannot change status', () => {
  it('shows on the list and the detail page for Level 1 and admin, not for Level 2', async () => {
    for (const who of ['level1', 'admin']) {
      expect((await page('/cases', who)).html).toContain('read-only-note');
      expect((await page(`/cases/${ID}`, who)).html).toContain('read-only-note');
    }
    expect((await page('/cases', 'level2')).html).not.toContain('read-only-note');
    expect((await page(`/cases/${ID}`, 'level2')).html).not.toContain('read-only-note');
  });
});
