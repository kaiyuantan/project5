import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { csrfProtection } from '../src/middleware/csrf.js';
import { errorHandler, HttpError, notFound } from '../src/middleware/errors.js';

const SECRET = 'ui-fixes-secret-ui-fixes-secret-123456';
let server: Server;
let base: string;

beforeAll(() => {
  const app = express();
  app.use(express.json());
  app.use(csrfProtection({ secret: SECRET }));
  app.get('/form', (_req, res) => {
    res.json({ token: res.locals.csrfToken as string });
  });
  // A form handler that re-renders after a problem, like the case form does.
  app.post('/form', (_req, res) => {
    res.status(400).json({ token: res.locals.csrfToken as string });
  });
  app.get('/boom', () => {
    throw new HttpError(403, 'You do <b>not</b> have permission');
  });
  app.use(notFound);
  app.use(errorHandler);
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.close();
});

describe('a form re-rendered after a failed POST', () => {
  it('still gets a working CSRF token, and that token can be used to resubmit', async () => {
    const first = await fetch(`${base}/form`);
    const cookie = (first.headers.get('set-cookie') ?? '').split(';')[0]!;
    const { token } = (await first.json()) as { token: string };

    const failed = await fetch(`${base}/form`, {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': token, 'content-type': 'application/json' },
      body: '{}',
    });
    expect(failed.status).toBe(400);
    const { token: again } = (await failed.json()) as { token: string };
    expect(again).toMatch(/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/);

    const retry = await fetch(`${base}/form`, {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': again, 'content-type': 'application/json' },
      body: '{}',
    });
    expect(retry.status).toBe(400); // reached the handler, not a CSRF 403
  });
});

describe('error pages', () => {
  const html = { accept: 'text/html,application/xhtml+xml' };

  it('give browsers an HTML page with a way back, with the message escaped', async () => {
    const res = await fetch(`${base}/boom`, { headers: html });
    const body = await res.text();
    expect(res.status).toBe(403);
    expect(res.headers.get('content-type')).toMatch(/text\/html/);
    expect(body).toContain('href="/"');
    expect(body).toContain('&#60;b&#62;not&#60;/b&#62;');
    expect(body).not.toContain('<b>not</b>');
    expect(body).not.toMatch(/<script|style=/i);
  });

  it('give an HTML 404 to browsers and JSON to API callers', async () => {
    const page = await fetch(`${base}/missing`, { headers: html });
    expect(page.status).toBe(404);
    expect(page.headers.get('content-type')).toMatch(/text\/html/);
    const api = await fetch(`${base}/missing`);
    expect(api.status).toBe(404);
    expect(await api.json()).toEqual({ error: 'Not found' });
  });
});
