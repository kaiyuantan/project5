import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';

let server: Server;
let base: string;

beforeAll(async () => {
  server = (await createApp()).listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.close();
});

describe('app wiring: security middleware is on', () => {
  it('sends security headers, including a CSP, on every response', async () => {
    for (const path of ['/health', '/nope']) {
      const res = await fetch(`${base}${path}`);
      expect(res.headers.get('content-security-policy')).toContain("default-src 'self'");
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    }
  });

  it('rejects a state-changing request without a CSRF token before it reaches the route', async () => {
    const res = await fetch(`${base}/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'a@example.test', password: 'x' }),
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Invalid or missing CSRF token' });
  });

  it('does not treat a garbage session cookie as signed in', async () => {
    const res = await fetch(`${base}/health`, {
      headers: { cookie: '__Host-triago_sid=not-a-real-token; triago_sid=not-a-real-token' },
    });
    expect(res.status).toBe(200);
    // Proof the session middleware ran: the malformed cookie is cleared.
    expect(res.headers.get('set-cookie') ?? '').toMatch(/triago_sid=;.*Max-Age=0/);
  });
});
