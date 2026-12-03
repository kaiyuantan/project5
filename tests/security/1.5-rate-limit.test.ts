import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express, { type Request, type RequestHandler } from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { errorHandler } from '../../src/middleware/errors.js';
import { createRateLimiter, loginRateLimit } from '../../src/middleware/rate-limit.js';

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

/** Serves POST /login behind the limiter; returns a function that calls it. */
function serve(limiter: RequestHandler) {
  const app = express();
  app.post('/login', limiter, (_req, res) => {
    res.json({ ok: true });
  });
  app.use(errorHandler);
  const server = app.listen(0);
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return (who = 'a') => fetch(`${base}/login`, { method: 'POST', headers: { 'x-who': who } });
}

function fakeClock() {
  let t = 1_000_000;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

const byHeader = (req: Request) => req.get('x-who') ?? '';

describe('1.5 rate limiter', () => {
  it('trips after max requests, then recovers when the window ends', async () => {
    const clock = fakeClock();
    const call = serve(createRateLimiter({ windowMs: 60_000, max: 3, now: clock.now }));

    for (let i = 0; i < 3; i++) expect((await call()).status).toBe(200);

    const blocked = await call();
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('retry-after')).toBe('60');
    expect(await blocked.json()).toEqual({ error: 'Too many requests, try again later' });

    clock.advance(30_000);
    const stillBlocked = await call();
    expect(stillBlocked.status).toBe(429);
    expect(stillBlocked.headers.get('retry-after')).toBe('30');

    clock.advance(30_000);
    expect((await call()).status).toBe(200);
  });

  it('counts each key separately', async () => {
    const clock = fakeClock();
    const call = serve(
      createRateLimiter({ windowMs: 60_000, max: 1, now: clock.now, key: byHeader }),
    );
    expect((await call('a')).status).toBe(200);
    expect((await call('a')).status).toBe(429);
    expect((await call('b')).status).toBe(200);
  });

  it('keys by client IP by default', async () => {
    const call = serve(createRateLimiter({ windowMs: 60_000, max: 1 }));
    // Different spoofable headers must not reset the count: only the IP matters.
    expect((await call('a')).status).toBe(200);
    expect((await call('b')).status).toBe(429);
  });

  it('bounds memory: tracks at most maxKeys clients', async () => {
    const clock = fakeClock();
    const call = serve(
      createRateLimiter({ windowMs: 60_000, max: 1, now: clock.now, key: byHeader, maxKeys: 2 }),
    );
    expect((await call('a')).status).toBe(200);
    expect((await call('b')).status).toBe(200);
    expect((await call('c')).status).toBe(429); // full of live windows: refuse, never evict
    expect((await call('a')).status).toBe(429); // "a" keeps its count
    clock.advance(60_000);
    expect((await call('c')).status).toBe(200); // expired windows are swept
  });

  it('rejects nonsense settings', () => {
    expect(() => createRateLimiter({ windowMs: 0, max: 1 })).toThrow();
    expect(() => createRateLimiter({ windowMs: 1000, max: 0 })).toThrow();
  });
});

describe('1.5 loginRateLimit', () => {
  it('allows 10 attempts per 15 minutes, then blocks, then recovers', async () => {
    const clock = fakeClock();
    const call = serve(loginRateLimit({ now: clock.now }));
    for (let i = 0; i < 10; i++) expect((await call()).status).toBe(200);
    expect((await call()).status).toBe(429);
    clock.advance(15 * 60_000);
    expect((await call()).status).toBe(200);
  });

  it('gives each limiter its own counters', async () => {
    const clock = fakeClock();
    const first = serve(loginRateLimit({ now: clock.now, max: 1 }));
    const second = serve(loginRateLimit({ now: clock.now, max: 1 }));
    expect((await first()).status).toBe(200);
    expect((await first()).status).toBe(429);
    expect((await second()).status).toBe(200);
  });
});
