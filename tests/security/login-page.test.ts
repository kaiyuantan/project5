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

describe('login page', () => {
  it('serves the form with a CSRF token and no inline script', async () => {
    const res = await fetch(`${base}/login`);
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).toMatch(/name="_csrf" value="[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}"/);
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)/i);
    expect(html).not.toMatch(/\son\w+=|style=/i);
    expect(res.headers.get('set-cookie')).toMatch(/triago_pre/);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('serves its script and stylesheet to anonymous visitors', async () => {
    expect((await fetch(`${base}/assets/login.client.js`)).status).toBe(200);
    expect((await fetch(`${base}/assets/login.css`)).status).toBe(200);
  });

  it('sends visitors who are not signed in from / to the login page', async () => {
    const res = await fetch(`${base}/`, { redirect: 'manual' });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/login');
  });
});
