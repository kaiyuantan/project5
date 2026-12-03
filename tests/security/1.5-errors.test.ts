import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { errorHandler, HttpError, notFound, redact } from '../../src/middleware/errors.js';

const INTERNAL = 'relation "secret_table" does not exist at postgres://app:hunter2@db:5432/x';

let server: Server;
let base: string;
beforeAll(() => {
  const app = express();
  app.use(express.json({ limit: '1kb' }));
  app.get('/throw', () => {
    throw new Error(INTERNAL);
  });
  app.get('/reject', async () => {
    await Promise.resolve();
    throw new Error(INTERNAL);
  });
  app.get('/throw-string', () => {
    throw 'raw string with postgres://u:p4ss@h/db';
  });
  app.get('/http-error', () => {
    throw new HttpError(409, 'Case already closed');
  });
  app.get('/bad-status', () => {
    throw new HttpError(200, 'not an error status');
  });
  app.get('/leaky-status', () => {
    throw Object.assign(new Error(INTERNAL), { status: 503 });
  });
  app.get('/after-headers', (_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.write('partial');
    throw new Error(INTERNAL);
  });
  app.post('/json', (_req, res) => {
    res.json({ ok: true });
  });
  app.use(notFound);
  app.use(errorHandler);
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.close();
});

let logs: ReturnType<typeof vi.spyOn>;
beforeAll(() => undefined);
afterEach(() => {
  vi.restoreAllMocks();
});
function captureLogs() {
  logs = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  return () => logs.mock.calls.flat().join('\n');
}

async function expectGeneric500(res: Response) {
  expect(res.status).toBe(500);
  const text = await res.text();
  expect(JSON.parse(text)).toEqual({ error: 'Something went wrong' });
  expect(text).not.toMatch(/secret_table|hunter2|at .*\.ts|Error:/);
}

describe('1.5 error handler hides internals from clients', () => {
  it('thrown errors become a generic 500', async () => {
    captureLogs();
    await expectGeneric500(await fetch(`${base}/throw`));
  });

  it('async rejections become a generic 500', async () => {
    captureLogs();
    await expectGeneric500(await fetch(`${base}/reject`));
  });

  it('non-Error throws become a generic 500', async () => {
    captureLogs();
    await expectGeneric500(await fetch(`${base}/throw-string`));
  });

  it('a 5xx status on an ordinary error still hides its message', async () => {
    captureLogs();
    await expectGeneric500(await fetch(`${base}/leaky-status`));
  });

  it('HttpError messages are shown, because they are written for users', async () => {
    const res = await fetch(`${base}/http-error`);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'Case already closed' });
  });

  it('an HttpError with a non-error status is treated as a 500', async () => {
    captureLogs();
    await expectGeneric500(await fetch(`${base}/bad-status`));
  });

  it('body parser errors keep their status but not their message', async () => {
    const tooBig = await fetch(`${base}/json`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ x: 'a'.repeat(5000) }),
    });
    expect(tooBig.status).toBe(413);
    expect(await tooBig.json()).toEqual({ error: 'Payload Too Large' });

    const badJson = await fetch(`${base}/json`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"x": secret_value',
    });
    expect(badJson.status).toBe(400);
    const text = await badJson.text();
    expect(JSON.parse(text)).toEqual({ error: 'Bad Request' });
    expect(text).not.toContain('secret_value');
  });

  it('closes the connection if the response had already started', async () => {
    captureLogs();
    // The client sees a broken response, never a stack trace appended to the body.
    await expect(fetch(`${base}/after-headers`).then((r) => r.text())).rejects.toThrow();
    // The server is still healthy afterwards.
    expect((await fetch(`${base}/http-error`)).status).toBe(409);
  });

  it('unknown routes get a plain 404', async () => {
    const res = await fetch(`${base}/nope`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Not found' });
  });
});

describe('1.5 error handler logs usefully, without secrets', () => {
  it('logs the error for operators, with credentials redacted', async () => {
    const read = captureLogs();
    await fetch(`${base}/throw?token=query-secret`);
    const logged = read();
    expect(logged).toContain('unhandled error');
    expect(logged).toContain('secret_table'); // operators need the real cause
    expect(logged).toContain('"path":"/throw"');
    expect(logged).not.toContain('hunter2');
    expect(logged).not.toContain('query-secret');
  });

  it('redacts credentials in URLs of any scheme', () => {
    expect(redact('postgres://app:hunter2@db/x and redis://:pw@cache')).toBe(
      'postgres://[redacted]@db/x and redis://[redacted]@cache',
    );
    expect(redact('https://example.com/path')).toBe('https://example.com/path');
  });

  it('redacts password=... pairs', () => {
    expect(redact('host=db password=postgres user=app')).toBe(
      'host=db password=[redacted] user=app',
    );
    expect(redact(`PWD = 'p w'; passwd="x y"`)).toBe('PWD = [redacted]; passwd=[redacted]');
  });
});
