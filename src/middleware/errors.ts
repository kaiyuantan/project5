import { STATUS_CODES } from 'node:http';
import type { ErrorRequestHandler, Request, RequestHandler, Response } from 'express';
import { logger } from '../config/logger.js';
import { BRAND_HEAD, logoImg } from '../views/brand.js';

/** Throw this for errors that are safe to show to the user: its message is sent as-is. */
export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * Browsers that ask for a page get a small HTML error page with a way out; API callers
 * get JSON. No inline style or script: the CSP only allows files from our own origin, so the
 * look comes from the shared stylesheets in src/public (served by src/middleware/static.ts).
 */
function sendError(req: Request, res: Response, status: number, message: string): void {
  if (req.accepts(['json', 'html']) !== 'html') {
    res.status(status).json({ error: message });
    return;
  }
  const text = escapeHtml(message);
  res
    .status(status)
    .type('html')
    .send(
      `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${status} - Triago</title>
${BRAND_HEAD}
</head>
<body>
<main class="centered">
<a class="brand-lockup" href="/">${logoImg()}</a>
<div class="card stack">
<p class="error-code">Error ${status}</p>
<h1>${text}</h1>
<p><a class="button" href="/">Back to Triago</a></p>
</div>
</main>
</body>
</html>
`,
    );
}

export const notFound: RequestHandler = (req, res) => {
  sendError(req, res, 404, 'Not found');
};

const isErrorStatus = (s: unknown): s is number =>
  typeof s === 'number' && Number.isInteger(s) && s >= 400 && s <= 599;

/** Status set by Express's own parsers (body too large, bad JSON...), if it is a 4xx. */
function clientErrorStatus(err: unknown): number | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const { status, statusCode } = err as { status?: unknown; statusCode?: unknown };
  const s = isErrorStatus(status) ? status : statusCode;
  return isErrorStatus(s) && s < 500 ? s : undefined;
}

/** Strips credentials (postgres://user:pass@host and password=... pairs) before logging. */
export function redact(text: string): string {
  return text
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^/\s:@]*:[^/\s@]*@/gi, '$1[redacted]@')
    .replace(/\b(password|passwd|pwd)(\s*=\s*)("[^"]*"|'[^']*'|[^\s&;,]+)/gi, '$1$2[redacted]');
}

/**
 * Last middleware. Never sends stack traces or internal messages to the client.
 * Logs only method, path (no query string) and the error itself, never bodies,
 * headers or cookies.
 */
export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  let status = 500;
  let message = 'Something went wrong';

  if (err instanceof HttpError && isErrorStatus(err.status)) {
    status = err.status;
    message = err.message;
  } else {
    const clientStatus = clientErrorStatus(err);
    if (clientStatus) {
      // Parser messages can echo request details: send only the standard reason phrase.
      status = clientStatus;
      message = STATUS_CODES[clientStatus] ?? 'Bad request';
      logger.warn('client error', { method: req.method, path: req.path, status });
    }
  }

  if (status >= 500) {
    logger.error('unhandled error', {
      method: req.method,
      path: req.path,
      name: err instanceof Error ? err.name : typeof err,
      code: (err as { code?: unknown } | null)?.code,
      error: redact(err instanceof Error ? err.message : String(err)),
      stack: err instanceof Error && err.stack ? redact(err.stack) : undefined,
    });
  }

  if (res.headersSent) {
    // Too late for a clean response. Close the connection ourselves rather than calling
    // next(err): Express's fallback handler would print the unredacted stack.
    res.destroy();
    return;
  }
  sendError(req, res, status, message);
};
