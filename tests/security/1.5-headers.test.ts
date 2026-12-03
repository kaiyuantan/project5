import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorHandler, notFound } from '../../src/middleware/errors.js';
import { CONTENT_SECURITY_POLICY, securityHeaders } from '../../src/middleware/headers.js';

let server: Server;
let base: string;
beforeAll(() => {
  const app = express();
  app.use(securityHeaders());
  app.get('/ok', (_req, res) => {
    res.send('<p>hello</p>');
  });
  app.get('/boom', () => {
    throw new Error('boom');
  });
  app.use(notFound);
  app.use(errorHandler);
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.close();
});

function directives(csp: string): Map<string, string[]> {
  return new Map(
    csp.split(';').map((d) => {
      const [name, ...values] = d.trim().split(/\s+/);
      return [name ?? '', values];
    }),
  );
}

describe('1.5 security headers', () => {
  it.each(['/ok', '/missing', '/boom'])('are set on every response (%s)', async (path) => {
    const res = await fetch(`${base}${path}`);
    const h = res.headers;
    expect(h.get('content-security-policy')).toBe(CONTENT_SECURITY_POLICY);
    expect(h.get('strict-transport-security')).toMatch(/max-age=\d{8,}; includeSubDomains/);
    expect(h.get('x-content-type-options')).toBe('nosniff');
    expect(h.get('x-frame-options')).toBe('DENY');
    expect(h.get('referrer-policy')).toBe('no-referrer');
    expect(h.get('cross-origin-opener-policy')).toBe('same-origin');
    expect(h.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(h.get('x-permitted-cross-domain-policies')).toBe('none');
    expect(h.get('x-xss-protection')).toBe('0');
    expect(h.get('permissions-policy')).toContain('camera=()');
    expect(h.get('x-powered-by')).toBeNull();
  });
});

describe('1.5 Content Security Policy is strict', () => {
  const csp = directives(CONTENT_SECURITY_POLICY);

  it('has no unsafe-* keyword, wildcard, data: or inline allowance anywhere', () => {
    expect(CONTENT_SECURITY_POLICY).not.toMatch(/unsafe-|\*|data:|blob:|nonce-|sha256-/);
  });

  it('only allows scripts from our own origin and no inline handlers', () => {
    expect(csp.get('script-src')).toEqual(["'self'"]);
    expect(csp.get('script-src-attr')).toEqual(["'none'"]);
    expect(csp.get('style-src')).toEqual(["'self'"]);
  });

  it('defaults to self and locks down plugins, framing, base and form targets', () => {
    expect(csp.get('default-src')).toEqual(["'self'"]);
    expect(csp.get('object-src')).toEqual(["'none'"]);
    expect(csp.get('frame-ancestors')).toEqual(["'none'"]);
    expect(csp.get('base-uri')).toEqual(["'self'"]);
    expect(csp.get('form-action')).toEqual(["'self'"]);
  });
});
