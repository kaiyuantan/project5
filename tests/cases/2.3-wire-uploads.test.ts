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
import type { UploadedFile } from '../../src/modules/cases/attachments.js';

// Wiring test: the case form route reads a multipart upload (CSRF token in the header),
// checks the file before saving the case, and hands it to the screenshot saver.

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
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(32, 1),
]);

let savedCases: NewCase[] = [];
let savedShots: { caseId: string; file: UploadedFile }[] = [];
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
        savedCases.push(input);
        return ID;
      },
      async (caseId, file) => {
        savedShots.push({ caseId, file });
      },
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
  savedCases = [];
  savedShots = [];
});

const as = { 'x-test-principal': 'level1' };

async function csrf() {
  const res = await fetch(`${base}/cases/new`, { headers: as });
  const html = await res.text();
  const token = /name="_csrf" value="([^"]+)"/.exec(html)?.[1] ?? '';
  const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  return { token, cookie };
}

function multipart(file: { bytes: Buffer; name: string; type: string } | null) {
  const form = new FormData();
  form.set('problem', 'Printer on floor two shows offline for the whole team');
  form.set('recent_events', 'Desks were moved last Friday');
  form.set('what_was_tried', 'Rebooted the printer and the PC');
  if (file) {
    form.set('screenshot', new Blob([new Uint8Array(file.bytes)], { type: file.type }), file.name);
  }
  return form;
}

async function postMultipart(
  file: { bytes: Buffer; name: string; type: string } | null,
  withToken = true,
) {
  const { token, cookie } = await csrf();
  return fetch(`${base}/cases`, {
    method: 'POST',
    redirect: 'manual',
    headers: { ...as, cookie, ...(withToken ? { 'x-csrf-token': token } : {}) },
    body: multipart(file),
  });
}

describe('2.3 wiring: screenshot upload on the case form', () => {
  it('saves the case, then hands the verified file to the screenshot saver', async () => {
    const res = await postMultipart({ bytes: PNG, name: '../../evil.png', type: 'image/png' });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(`/cases/new?saved=${ID}`);
    expect(savedCases).toHaveLength(1);
    expect(savedCases[0]?.problem).toBe('Printer on floor two shows offline for the whole team');
    expect(savedShots).toHaveLength(1);
    expect(savedShots[0]?.caseId).toBe(ID);
    expect(savedShots[0]?.file.bytes.equals(PNG)).toBe(true);
  });

  it('refuses a multipart post with no CSRF header (the body is not read for the token)', async () => {
    const res = await postMultipart({ bytes: PNG, name: 's.png', type: 'image/png' }, false);
    expect(res.status).toBe(403);
    expect(savedCases).toEqual([]);
    expect(savedShots).toEqual([]);
  });

  it('rejects a file that is not really an image, before any case is saved', async () => {
    const res = await postMultipart({
      bytes: Buffer.from('<?php echo 1; ?>'),
      name: 'shot.png',
      type: 'image/png', // spoofed
    });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain('Only PNG, JPEG or WebP images are allowed.');
    expect(savedCases).toEqual([]);
    expect(savedShots).toEqual([]);
  });

  it('saves a case with no screenshot: the screenshot is optional', async () => {
    const res = await postMultipart(null);
    expect(res.status).toBe(303);
    expect(savedCases).toHaveLength(1);
    expect(savedShots).toEqual([]);
  });

  it('refuses the screenshot download without a permission', async () => {
    const anon = await fetch(`${base}/cases/${ID}/attachments/${ID}`);
    expect(anon.status).toBe(401);
  });
});
