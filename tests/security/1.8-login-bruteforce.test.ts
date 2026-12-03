/**
 * Task 1.8: login brute force, black-box against the real app (createApp(), real Postgres
 * schema, the real per-IP and per-account limiters mounted on POST /login).
 *
 * Distinct loopback source addresses (127.x.y.z) stand in for distinct clients. The app's
 * clock is faked (Date only, timers stay real) before the app is built, so the 15-minute
 * window can be skipped instead of waited for. The limits come from the app: 10 attempts
 * per 15 minutes per IP, then per account.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { LOGIN_FAILED_MESSAGE } from '../../src/auth/index.js';
import { describeWithDb, startTestApp, type Reply, type TestApp } from './1.8-harness.js';

const LIMIT = 10;
const WINDOW_MS = 15 * 60_000;
const TOO_MANY = { error: 'Too many requests, try again later' };

describeWithDb('1.8 login brute force on the real app', () => {
  let t: TestApp;
  let subnet = 0;
  /** A block of fresh client addresses that no other test uses. */
  const ips = () => {
    const net = ++subnet;
    let host = 0;
    return () => `127.0.${net}.${++host}`;
  };
  /** One login attempt from a brand-new client at `ip`. */
  const attempt = async (
    ip: string,
    email: string,
    password: string,
    headers: Record<string, string> = {},
  ) => {
    const c = t.client(ip);
    const token = await c.csrfToken();
    return c.request('POST', '/login', {
      json: { email, password },
      headers: { 'x-csrf-token': token, ...headers },
    });
  };
  const summary = (r: Reply) => ({
    status: r.status,
    body: r.text,
    retryAfter: r.headers['retry-after'],
    setsSession: (r.headers['set-cookie'] ?? []).some(
      (c) => c.includes('triago_sid=') && !c.includes('Max-Age=0'),
    ),
  });
  const expectTooMany = (r: Reply) => {
    expect(r.status).toBe(429);
    expect(r.json()).toEqual(TOO_MANY);
    const retry = Number(r.headers['retry-after']);
    expect(retry).toBeGreaterThan(0);
    expect(retry).toBeLessThanOrEqual(WINDOW_MS / 1000);
    expect(summary(r).setsSession).toBe(false);
  };
  const expectWrong = (r: Reply) => {
    expect(r.status).toBe(401);
    expect(r.json()).toEqual({ error: LOGIN_FAILED_MESSAGE });
  };

  beforeAll(async () => {
    // Only Date is faked, before the app (and its limiters and session clock) exist.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    t = await startTestApp('test_1_8_login_bruteforce');
  }, 60_000);
  afterAll(async () => {
    await t?.close();
    vi.useRealTimers();
  });

  it('a wrong password and an unknown email get the same status, body and headers', async () => {
    const next = ips();
    const known = await attempt(next(), t.users.level2.email, 'wrong-password');
    const unknown = await attempt(next(), 'nobody-here@example.test', 'wrong-password');
    expectWrong(known);
    expect(summary(unknown)).toEqual(summary(known));
    expect(unknown.headers['cache-control']).toBe(known.headers['cache-control']);
    expect(unknown.headers['content-type']).toBe(known.headers['content-type']);
  });

  it('one IP is throttled after 10 attempts, before any password is checked', async () => {
    const ip = ips()();
    // Different made-up emails, so only the per-IP limit can trip.
    for (let i = 0; i < LIMIT; i++) expectWrong(await attempt(ip, `guess${i}@example.test`, 'x'));
    // The right password for a real account still gets 429: the limiter runs first.
    const blocked = await attempt(ip, t.users.level1.email, t.users.level1.password);
    expectTooMany(blocked);
    // That account is not locked by someone else's IP being throttled.
    expect((await attempt(ips()(), t.users.level1.email, t.users.level1.password)).status).toBe(
      200,
    );
  });

  it('X-Forwarded-For does not let one client pose as many (TRUST_PROXY=0)', async () => {
    const ip = ips()();
    for (let i = 0; i < LIMIT; i++) {
      expectWrong(
        await attempt(ip, `xff${i}@example.test`, 'x', { 'x-forwarded-for': `203.0.113.${i}` }),
      );
    }
    expectTooMany(
      await attempt(ip, 'xff-last@example.test', 'x', { 'x-forwarded-for': '198.51.100.7' }),
    );
  });

  it('locks one account after 10 attempts from many IPs, including spelling variants', async () => {
    const victim = await t.addUser('level1');
    const next = ips();
    const variants = [victim.email, victim.email.toUpperCase(), `  ${victim.email}  `];
    for (let i = 0; i < LIMIT; i++)
      expectWrong(await attempt(next(), variants[i % 3]!, `wrong-${i}`));
    // Fresh IPs, right password, every spelling: still locked.
    for (const email of variants) expectTooMany(await attempt(next(), email, victim.password));
    // Other accounts are unaffected.
    expect((await attempt(next(), t.users.admin.email, t.users.admin.password)).status).toBe(200);
  });

  it('the limiter does not reveal whether an account exists', async () => {
    const real = await t.addUser('level2');
    const run = async (email: string) => {
      const next = ips();
      const out = [];
      for (let i = 0; i <= LIMIT + 1; i++)
        out.push(summary(await attempt(next(), email, `wrong-${i}`)));
      return out;
    };
    const forReal = await run(real.email);
    const forMadeUp = await run('made-up-account@example.test');
    expect(forReal.map((r) => r.status)).toEqual([...Array(LIMIT).fill(401), 429, 429]);
    expect(forMadeUp).toEqual(forReal);
  });

  it('a correct login works again once the window has passed', async () => {
    const victim = await t.addUser('level1');
    const next = ips();
    const ip = next();
    for (let i = 0; i < LIMIT; i++) expectWrong(await attempt(ip, victim.email, `wrong-${i}`));
    expectTooMany(await attempt(ip, victim.email, victim.password));
    expectTooMany(await attempt(next(), victim.email, victim.password)); // account locked too

    // Just before the window ends: still blocked.
    vi.setSystemTime(Date.now() + WINDOW_MS - 2_000);
    expectTooMany(await attempt(next(), victim.email, victim.password));

    vi.setSystemTime(Date.now() + 3_000);
    const ok = await attempt(ip, victim.email, victim.password);
    expect(ok.status).toBe(200);
    expect(summary(ok).setsSession).toBe(true);
  });
});
