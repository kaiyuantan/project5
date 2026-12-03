import type { RequestHandler } from 'express';

/**
 * Security response headers: the same set helmet sends by default, written out here so
 * we need no dependency, with a stricter Content Security Policy.
 *
 * The CSP allows scripts, styles, images, fonts and fetches from our own origin only.
 * No inline <script>, no inline event handlers (onclick=...), no inline style
 * attributes or <style> blocks, no eval, and no 'unsafe-*' keyword anywhere. Put
 * JavaScript and CSS in files under src/public/ and attach handlers with
 * addEventListener.
 *
 * Usage (first middleware in app.ts, so even error responses carry the headers):
 *   app.use(securityHeaders());
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "base-uri 'self'",
  "script-src 'self'",
  "script-src-attr 'none'",
  "style-src 'self'",
  "img-src 'self'",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
].join('; ');

const HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy': CONTENT_SECURITY_POLICY,
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Origin-Agent-Cluster': '?1',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'X-DNS-Prefetch-Control': 'off',
  'X-Download-Options': 'noopen',
  'X-Permitted-Cross-Domain-Policies': 'none',
  // The old XSS auditor causes more harm than good; helmet also turns it off.
  'X-XSS-Protection': '0',
};

export function securityHeaders(): RequestHandler {
  return (_req, res, next) => {
    res.set(HEADERS);
    res.removeHeader('X-Powered-By');
    next();
  };
}
