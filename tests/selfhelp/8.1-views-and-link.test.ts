import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { csrfProtection } from '../../src/middleware/csrf.js';
import { errorHandler } from '../../src/middleware/errors.js';
import { buildPolicy } from '../../src/permissions/policy.js';
import { createPrincipal } from '../../src/permissions/principal.js';
import { permissions } from '../../src/modules/cases/permissions.js';
import { createCasesRouter } from '../../src/modules/cases/routes.js';
import {
  renderSelfHelpHead,
  renderSelfHelpSection,
} from '../../src/modules/selfhelp/views/section.js';

describe('8.1 section renderer', () => {
  const html = renderSelfHelpSection();
  it('is hidden by default and has the required parts', () => {
    expect(html).toMatch(/<section id="selfhelp"[^>]*\shidden>/);
    expect(html).toContain('Suggested solutions to try');
    expect(html).toContain(
      'Based on how similar cases were fixed. Optional: you can submit your case at any time.',
    );
    expect(html).toMatch(/<button type="button"[^>]*>Suggest solutions<\/button>/);
    expect(html).toMatch(/role="status" aria-live="polite" tabindex="-1"/);
    expect(html).toContain('Did this solve it?');
    expect(html).toContain('It worked');
    expect(html).toContain('It did not work');
    expect(html).toMatch(/<input type="hidden" name="self_help_attempt_id" id="selfhelp-attempt"/);
  });
  it('has no inline script, style or event handlers (the CSP forbids them)', () => {
    for (const out of [html, renderSelfHelpHead()]) {
      expect(out).not.toMatch(/<script(?![^>]*\ssrc=)/i);
      expect(out).not.toMatch(/\sstyle=|<style/i);
      expect(out).not.toMatch(/\son[a-z]+\s*=/i);
    }
  });
  it('head links the stylesheet and a deferred script from /self-help/assets', () => {
    const head = renderSelfHelpHead();
    expect(head).toContain('href="/self-help/assets/selfhelp.css"');
    expect(head).toMatch(/<script src="\/self-help\/assets\/selfhelp\.client\.js" defer>/);
  });
});

describe('8.1 client script', () => {
  const js = readFileSync('src/modules/selfhelp/views/selfhelp.client.js', 'utf8');
  it('never writes HTML from strings', () => {
    expect(js).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(/);
  });
  it('never disables the submit button', () => {
    expect(js).not.toMatch(/submit[^;\n]*\.disabled\s*=\s*true/i);
  });
  it('sends the CSRF token in the header', () => {
    expect(js).toContain("'X-CSRF-Token'");
  });
});

describe('8.1 POST /cases links the self-help attempt', () => {
  const policy = buildPolicy(permissions);
  const level1 = createPrincipal(
    {
      id: '00000000-0000-4000-8000-00000000000a',
      type: 'user',
      displayName: 'T',
      roles: ['level1'],
      active: true,
    },
    policy,
  );
  const CASE_ID = '11111111-1111-4111-8111-111111111111';
  const ATTEMPT = '22222222-2222-4222-8222-222222222222';
  const link = vi.fn();
  let failLink = false;
  let server: Server;
  let base: string;

  beforeAll(async () => {
    const app = express();
    app.use(express.urlencoded({ extended: false }));
    app.use((req, _res, next) => {
      req.principal = level1;
      next();
    });
    app.use(csrfProtection({ secret: 'x'.repeat(40), secureCookie: false }));
    app.use(
      '/cases',
      createCasesRouter(
        async () => CASE_ID,
        async () => {},
        async () => {},
        async (a, p, c) => {
          link(a, p, c);
          if (failLink) throw new Error('db down');
          return true;
        },
      ),
    );
    app.use(errorHandler);
    server = app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
  beforeEach(() => {
    link.mockReset();
    failLink = false;
  });

  async function submit(extra: Record<string, string>) {
    const page = await fetch(`${base}/cases/new`);
    const token = /name="_csrf" value="([^"]+)"/.exec(await page.text())?.[1] ?? '';
    const cookie = (page.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    return fetch(`${base}/cases`, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        cookie,
        'x-csrf-token': token,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        problem: 'Printer on floor two shows offline for the whole team',
        recent_events: 'Desks were moved last Friday',
        what_was_tried: 'Rebooted the printer and the PC',
        ...extra,
      }).toString(),
    });
  }

  it('links a valid attempt id to the saved case for the current principal', async () => {
    const res = await submit({ self_help_attempt_id: ATTEMPT });
    expect(res.status).toBe(303);
    expect(link).toHaveBeenCalledWith(ATTEMPT, level1!.id, CASE_ID);
  });

  it('still succeeds when linking throws', async () => {
    failLink = true;
    const res = await submit({ self_help_attempt_id: ATTEMPT });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(`/cases/${CASE_ID}?logged=1`);
  });

  it('ignores a missing, empty or malformed id', async () => {
    for (const extra of [{}, { self_help_attempt_id: '' }, { self_help_attempt_id: "x'; DROP" }]) {
      expect((await submit(extra)).status).toBe(303);
    }
    expect(link).not.toHaveBeenCalled();
  });
});
