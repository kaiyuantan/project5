import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { csrfProtection } from '../../src/middleware/csrf.js';
import { errorHandler } from '../../src/middleware/errors.js';
import { buildPolicy } from '../../src/permissions/policy.js';
import { createPrincipal } from '../../src/permissions/principal.js';
import { permissions } from '../../src/modules/cases/permissions.js';
import { createCasesRouter, type NewCase } from '../../src/modules/cases/routes.js';
import { hardErrors, MAX_FIELD_CHARS, validateCase } from '../../src/modules/cases/validation.js';
import { screenByRules } from '../../src/modules/screening/rules.js';
import type { ScreeningOutcome } from '../../src/modules/screening/index.js';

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

const ID = '11111111-1111-4111-8111-111111111111';
const GOOD = {
  problem: 'Outlook folder pane has disappeared after the update',
  recent_events: 'Windows update installed overnight',
  what_was_tried: 'Restarted Outlook and the PC',
};
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(32, 1),
]);
const outcome = (v: typeof GOOD): ScreeningOutcome => ({
  ...screenByRules(v),
  method: 'rules',
  model: null,
});

describe('2.4 validateCase', () => {
  it('lets a detailed case through, with or without a screenshot', () => {
    expect(validateCase(GOOD, undefined, outcome(GOOD)).errors).toEqual({});
    const file = { bytes: PNG, originalName: 's.png' };
    expect(validateCase(GOOD, file, outcome(GOOD)).errors).toEqual({});
  });

  it('blocks a thin case, with a banner and one follow-up question per missing item', () => {
    const thin = { ...GOOD, what_was_tried: 'nothing', recent_events: '' };
    const v = validateCase(thin, undefined, outcome(thin));
    expect(v.summary).toBe('Please provide more information');
    expect(Object.keys(v.errors).sort()).toEqual(['recent_events', 'what_was_tried']);
    expect(v.errors.what_was_tried).toContain('What have you already tried');
  });

  it('enforces the hard limits whatever screening says', () => {
    const long = { ...GOOD, problem: 'a b c '.repeat(MAX_FIELD_CHARS) };
    expect(hardErrors(long, undefined).problem).toContain('5000');
    expect(
      hardErrors(GOOD, { bytes: Buffer.from('MZ not an image'), originalName: 'a.png' }),
    ).toEqual({
      screenshot: 'Only PNG, JPEG or WebP images are allowed.',
    });
    expect(
      hardErrors(GOOD, { bytes: Buffer.alloc(5_242_881), originalName: 'a.png' }).screenshot,
    ).toContain('5 MB');
  });
});

describe('2.4 posting a case', () => {
  let saved: NewCase[] = [];
  let recorded: { createdBy: string; complete: boolean; caseId: string | null }[] = [];
  let server: Server;
  let base: string;

  beforeAll(async () => {
    const app = express();
    app.use(express.urlencoded({ extended: false }));
    app.use((req, _res, next) => {
      if (req.get('x-test-principal') === 'level1') req.principal = level1;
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
        async (createdBy, o, caseId) => {
          recorded.push({ createdBy, complete: o.complete, caseId });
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
    saved = [];
    recorded = [];
  });

  async function post(body: Record<string, string>) {
    const form = await fetch(`${base}/cases/new`, { headers: { 'x-test-principal': 'level1' } });
    const html = await form.text();
    const token = /name="_csrf" value="([^"]+)"/.exec(html)?.[1] ?? '';
    const cookie = (form.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    return fetch(`${base}/cases`, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-test-principal': 'level1',
        cookie,
      },
      body: new URLSearchParams({ ...body, _csrf: token }).toString(),
    });
  }

  it('saves a detailed case with no screenshot, and records a complete screening', async () => {
    const res = await post(GOOD);
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(`/cases/${ID}?logged=1`);
    expect(saved).toHaveLength(1);
    expect(recorded).toEqual([{ createdBy: level1!.id, complete: true, caseId: ID }]);
  });

  it('blocks a thin case: not saved, "Please provide more information", attempt recorded', async () => {
    const res = await post({ ...GOOD, what_was_tried: 'nothing' });
    expect(res.status).toBe(400);
    const html = await res.text();
    expect(html).toContain('Please provide more information');
    expect(html).toContain('What have you already tried');
    expect(html).toContain('Outlook folder pane'); // keeps what was typed
    expect(saved).toEqual([]);
    expect(recorded).toEqual([{ createdBy: level1!.id, complete: false, caseId: null }]);
  });

  it('shows every missing item at once', async () => {
    const html = await (await post({ problem: '', recent_events: '', what_was_tried: '' })).text();
    for (const q of [
      'What exactly is not working',
      'What changed shortly before',
      'What have you already tried',
    ]) {
      expect(html).toContain(q);
    }
  });

  it('escapes what the user typed when it re-shows the form', async () => {
    const html = await (
      await post({ ...GOOD, what_was_tried: '<script>alert(1)</script>' })
    ).text();
    expect(html).not.toContain('<script>alert(1)</script>');
  });
});
