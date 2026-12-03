import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorHandler } from '../src/middleware/errors.js';
import { requirePermission, secureRouter } from '../src/middleware/authz.js';

let server: Server;
let base: string;
beforeAll(() => {
  const router = secureRouter();
  router.get('/page', requirePermission('case:create'), (_req, res) => res.send('ok'));
  router.post('/act', requirePermission('case:create'), (_req, res) => res.send('ok'));
  const app = express();
  app.use(router);
  app.use(errorHandler);
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.close();
});

describe('signed-out requests to a gated route', () => {
  it('send a browser page request to the sign-in page', async () => {
    const res = await fetch(`${base}/page`, {
      headers: { accept: 'text/html,application/xhtml+xml' },
      redirect: 'manual',
    });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/login?next=%2Fpage');
  });

  it('still give API callers a JSON 401', async () => {
    const res = await fetch(`${base}/page`, { headers: { accept: 'application/json' } });
    expect(res.status).toBe(401);
  });

  it('never redirect a state-changing request', async () => {
    const res = await fetch(`${base}/act`, {
      method: 'POST',
      headers: { accept: 'text/html' },
      redirect: 'manual',
    });
    expect(res.status).toBe(401);
  });
});
