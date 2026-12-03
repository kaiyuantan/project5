/**
 * Reads one cookie from a `Cookie` request header. Returns the first value for that exact
 * name, or undefined. No URL decoding: our session token is base64url, and anything else is
 * rejected by the caller's format check.
 */
export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    let value = part.slice(eq + 1).trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1);
    }
    return value;
  }
  return undefined;
}

export interface SessionCookieOptions {
  /** `Secure` plus the `__Host-` prefix. Only off in development over plain HTTP. */
  secure: boolean;
  /** Seconds. 0 clears the cookie. */
  maxAge: number;
}

/** Cookie name: `__Host-` needs Secure, Path=/ and no Domain, which we always meet when secure. */
export function sessionCookieName(secure: boolean): string {
  return secure ? '__Host-triago_sid' : 'triago_sid';
}

/** Builds the `Set-Cookie` value for the session cookie. Never has a Domain attribute. */
export function serializeSessionCookie(value: string, { secure, maxAge }: SessionCookieOptions) {
  const parts = [
    `${sessionCookieName(secure)}=${value}`,
    'Path=/',
    `Max-Age=${Math.max(0, Math.floor(maxAge))}`,
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}
