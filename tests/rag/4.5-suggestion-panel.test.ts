import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { csrfProtection } from '../../src/middleware/csrf.js';
import { errorHandler } from '../../src/middleware/errors.js';
import { isSecureRouter } from '../../src/middleware/authz.js';
import { buildPolicy } from '../../src/permissions/policy.js';
import { createPrincipal, type Principal } from '../../src/permissions/principal.js';
import { permissions as casePermissions } from '../../src/modules/cases/permissions.js';
import { permissions } from '../../src/modules/rag/permissions.js';
import {
  createRagRouter,
  mountPath,
  router as defaultRouter,
  type SuggestionService,
} from '../../src/modules/rag/index.js';
import { renderSuggestionPanel } from '../../src/modules/rag/views/index.js';
import type { PanelSuggestion } from '../../src/modules/rag/views/index.js';

const policy = buildPolicy([...casePermissions, ...permissions]);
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
  admin: make(['admin']),
};

const CASE = '11111111-1111-4111-8111-111111111111';
const UNKNOWN = '22222222-2222-4222-8222-222222222222';

const suggestion = (over: Partial<PanelSuggestion> = {}): PanelSuggestion => ({
  id: '33333333-3333-4333-8333-333333333333',
  caseId: CASE,
  body: '1. Restart the print spooler\n2. Check the cable',
  cited: [{ id: 'd1', title: 'Printer offline after desk move' }],
  noGoodMatch: false,
  model: null,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  ...over,
});

let latest: PanelSuggestion | null;
let generated: string[];
let server: Server;
let base: string;

const service: SuggestionService = {
  async getLatest() {
    return latest;
  },
  async generate(caseId) {
    if (caseId === UNKNOWN) {
      const err = new Error('Case not found');
      err.name = 'NotFoundError';
      throw err;
    }
    generated.push(caseId);
    return suggestion();
  },
};

beforeAll(async () => {
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use((req, _res, next) => {
    const who = req.get('x-test-principal');
    if (who !== undefined) req.principal = principals[who] ?? null;
    next();
  });
  app.use(csrfProtection({ secret: 'x'.repeat(40), secureCookie: false }));
  app.use(mountPath, createRagRouter(service));
  app.use(errorHandler);
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
beforeEach(() => {
  latest = null;
  generated = [];
});

const as = (who: string, extra: Record<string, string> = {}) => ({
  'x-test-principal': who,
  ...extra,
});

async function openPanel(who = 'level2', id = CASE) {
  const res = await fetch(`${base}/suggestions/${id}`, { headers: as(who) });
  const html = await res.text();
  const token = /name="_csrf" value="([^"]+)"/.exec(html)?.[1] ?? '';
  const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  return { res, html, token, cookie };
}

const post = (id: string, body: Record<string, string>, headers: Record<string, string>) =>
  fetch(`${base}/suggestions/${id}`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams(body).toString(),
  });

describe('4.5 permissions', () => {
  it('declares suggestion:read for level2 and admin, suggestion:rate for level2 (docs/SCHEMA.md)', () => {
    expect(isSecureRouter(defaultRouter)).toBe(true);
    expect(mountPath).toBe('/suggestions');
    const sch = readFileSync(join(process.cwd(), 'docs/SCHEMA.md'), 'utf8');
    expect(sch).toMatch(/`suggestion:read`[^\n]*\| *\| yes \| yes \|/);
    expect(sch).toMatch(/`suggestion:rate`[^\n]*\| *\| yes \| *\|/);
    expect([...policy.grantsFor(['level1'])].filter((p) => p.startsWith('suggestion'))).toEqual([]);
    expect(policy.grantsFor(['level2']).has('suggestion:read')).toBe(true);
    expect(policy.grantsFor(['level2']).has('suggestion:rate')).toBe(true);
    expect(policy.grantsFor(['admin']).has('suggestion:read')).toBe(true);
    expect(policy.grantsFor(['admin']).has('suggestion:rate')).toBe(false);
  });

  it('anonymous: 401 on the panel, the stylesheet and the post', async () => {
    const asJson = { accept: 'application/json' };
    expect((await fetch(`${base}/suggestions/${CASE}`, { headers: asJson })).status).toBe(401);
    expect(
      (await fetch(`${base}/suggestions/assets/suggestions.css`, { headers: asJson })).status,
    ).toBe(401);
    expect([401, 403]).toContain((await post(CASE, {}, {})).status);
    expect(generated).toEqual([]);
  });

  it('level1: 403 on the panel, the stylesheet and the post; nothing generated', async () => {
    latest = suggestion();
    const res = await fetch(`${base}/suggestions/${CASE}`, { headers: as('level1') });
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain('Restart the print spooler');
    expect(
      (await fetch(`${base}/suggestions/assets/suggestions.css`, { headers: as('level1') })).status,
    ).toBe(403);
    expect((await post(CASE, {}, as('level1'))).status).toBe(403);
    expect(generated).toEqual([]);
  });
});

describe('4.5 routes (level2)', () => {
  it('shows an empty state with a Get suggestions button', async () => {
    const { res, html, token } = await openPanel();
    expect(res.status).toBe(200);
    expect(html).toContain('Get suggestions');
    expect(html).toContain(`action="/suggestions/${CASE}"`);
    expect(token.length).toBeGreaterThan(10);
  });

  it('admin can read the panel', async () => {
    expect((await openPanel('admin')).res.status).toBe(200);
  });

  it('shows steps, citations, the AI note and a Refresh button', async () => {
    latest = suggestion();
    const { html } = await openPanel();
    expect(html).toContain('<li>Restart the print spooler</li>');
    expect(html).toContain('<li>Based on: Printer offline after desk move</li>');
    expect(html).toContain('AI-generated: check before use');
    expect(html).toContain('Refresh suggestions');
    expect(html).not.toContain('No good match');
  });

  it('serves the stylesheet to level2', async () => {
    const res = await fetch(`${base}/suggestions/assets/suggestions.css`, {
      headers: as('level2'),
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('.suggestion-panel');
  });

  it('post without a CSRF token is refused and generates nothing', async () => {
    const res = await post(CASE, {}, as('level2'));
    expect(res.status).toBe(403);
    expect(generated).toEqual([]);
  });

  it('post with a valid token generates and redirects 303 to the case page', async () => {
    const { token, cookie } = await openPanel();
    const res = await post(CASE, { _csrf: token }, as('level2', { cookie }));
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(`/cases/${CASE}`);
    expect(generated).toEqual([CASE]);
  });

  it('unknown case on post is 404; malformed id is 404 on get and post', async () => {
    const { token, cookie } = await openPanel();
    expect((await post(UNKNOWN, { _csrf: token }, as('level2', { cookie }))).status).toBe(404);
    expect((await post('not-a-uuid', { _csrf: token }, as('level2', { cookie }))).status).toBe(404);
    expect((await openPanel('level2', 'not-a-uuid')).res.status).toBe(404);
    expect(generated).toEqual([]);
  });
});

describe('4.5 panel rendering', () => {
  const opts = { csrfToken: 'tok"en', caseId: CASE };
  const XSS = '<script>alert(1)</script>';

  it('escapes script in the body and in cited titles', () => {
    const html = renderSuggestionPanel(
      suggestion({
        body: `- ${XSS}\n- <img src=x onerror=alert(2)>`,
        cited: [{ id: 'd', title: `${XSS} "quoted"` }],
      }),
      opts,
    );
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&quot;quoted&quot;');
    expect(html).toContain('value="tok&quot;en"');
  });

  it('shows a clear no-good-match state', () => {
    const html = renderSuggestionPanel(
      suggestion({ noGoodMatch: true, body: 'Ask the user for more detail', cited: [] }),
      opts,
    );
    expect(html).toContain('No good match found in past cases');
    expect(html).toContain('AI-generated: check before use');
    expect(html).not.toContain('Based on:');
  });

  it('uses no inline script or style, and the button is a labelled submit', () => {
    const html = renderSuggestionPanel(suggestion(), opts);
    expect(html).not.toMatch(/<script|\sstyle=|\son\w+=/i);
    expect(html).toMatch(
      /<button type="submit" class="button secondary suggestion-button">Refresh suggestions<\/button>/,
    );
    expect(html).toContain('aria-labelledby="suggestion-heading"');
    const css = readFileSync(join(process.cwd(), 'src/public/css/suggestions.css'), 'utf8');
    expect(css).toContain('min-height: 44px');
  });
});
