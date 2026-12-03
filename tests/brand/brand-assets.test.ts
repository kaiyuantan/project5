import { readdirSync, readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { CONTENT_SECURITY_POLICY } from '../../src/middleware/headers.js';

let server: Server;
let base: string;
beforeAll(async () => {
  server = (await createApp()).listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.close();
});

const BRAND_FILES = [
  ['/static/brand/favicon.svg', 'image/svg+xml'],
  ['/static/brand/mark.svg', 'image/svg+xml'],
  ['/static/brand/logo.svg', 'image/svg+xml'],
  ['/static/brand/logo-on-dark.svg', 'image/svg+xml'],
  ['/static/brand/wordmark.svg', 'image/svg+xml'],
  ['/static/brand/wordmark-on-dark.svg', 'image/svg+xml'],
  ['/static/css/base.css', 'text/css'],
  ['/static/css/components.css', 'text/css'],
] as const;

describe('brand assets are served from our own origin', () => {
  it.each(BRAND_FILES)('%s is public with type %s', async (path, type) => {
    const res = await fetch(`${base}${path}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain(type);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-security-policy')).toBe(CONTENT_SECURITY_POLICY);
  });

  it('serves only stylesheets and brand files', async () => {
    for (const path of [
      '/static/css/cases.css.map',
      '/static/css/nope.css',
      '/static/../app.ts',
      '/static/%2e%2e/app.ts',
      '/static/brand/',
      '/static/package.json',
    ]) {
      const res = await fetch(`${base}${path}`, { headers: { accept: 'application/json' } });
      expect(res.status, path).toBe(404);
    }
  });
});

describe('pages use the brand', () => {
  it('the login page links the base styles, the favicon and the logo', async () => {
    const html = await (await fetch(`${base}/login`)).text();
    expect(html).toContain('href="/static/css/base.css"');
    expect(html).toContain('href="/static/css/components.css"');
    expect(html).toContain('href="/static/brand/favicon.svg"');
    expect(html).toContain('src="/static/brand/logo.svg"');
    expect(html).toContain('srcset="/static/brand/logo-on-dark.svg"');
  });

  it('error pages carry the same brand', async () => {
    const res = await fetch(`${base}/no-such-page`, { headers: { accept: 'text/html' } });
    const html = await res.text();
    expect(res.status).toBe(404);
    expect(html).toContain('href="/static/css/base.css"');
    expect(html).toContain('src="/static/brand/logo.svg"');
    expect(html).toContain('Back to Triago');
    expect(html).not.toMatch(/<script|<style|\sstyle=|\son\w+=/i);
  });

  it('the Content Security Policy still allows only our own origin', () => {
    expect(CONTENT_SECURITY_POLICY).toContain("style-src 'self'");
    expect(CONTENT_SECURITY_POLICY).toContain("script-src 'self'");
    expect(CONTENT_SECURITY_POLICY).not.toMatch(/unsafe-|https?:|\*|data:/);
  });
});

describe('nothing references an external host or inline style', () => {
  const publicDir = join(process.cwd(), 'src/public');
  const files = ['css', 'brand'].flatMap((dir) =>
    readdirSync(join(publicDir, dir)).map((f) => join(publicDir, dir, f)),
  );

  it.each(files)('%s', (file) => {
    const text = readFileSync(file, 'utf8');
    // The only URL allowed is the SVG namespace, which is an identifier, not a request.
    const urls = text.match(/(https?:)?\/\/[^\s"')]+/g) ?? [];
    const external = urls.filter((u) => u !== 'http://www.w3.org/2000/svg');
    expect(external).toEqual([]);
    expect(text).not.toMatch(/@import|url\(\s*['"]?data:|<script|<style|\sstyle=/i);
  });
});
