import argon2 from 'argon2';
import { describe, expect, it } from 'vitest';
import { readCookie, serializeSessionCookie, sessionCookieName } from '../../src/auth/cookies.js';
import {
  ARGON2_OPTIONS,
  hashPassword,
  needsRehash,
  verifyPassword,
} from '../../src/auth/password.js';

describe('1.3 password hashing (argon2id)', () => {
  it('uses argon2id with the OWASP minimum m=19456, t=2, p=1 and a random salt', async () => {
    const a = await hashPassword('correct horse battery staple');
    const b = await hashPassword('correct horse battery staple');
    expect(a).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(a).not.toBe(b); // salted
    expect(ARGON2_OPTIONS).toMatchObject({ memoryCost: 19456, timeCost: 2, parallelism: 1 });
  });

  it('verifies the right password and rejects a wrong one', async () => {
    const h = await hashPassword('s3cret-pass');
    expect(await verifyPassword(h, 's3cret-pass')).toBe(true);
    expect(await verifyPassword(h, 's3cret-pasS')).toBe(false);
  });

  it('returns false for an unknown user and for a malformed stored hash, without throwing', async () => {
    expect(await verifyPassword(undefined, 'anything')).toBe(false);
    expect(await verifyPassword('not-a-hash', 'anything')).toBe(false);
  });

  it('flags hashes made with weaker parameters for rehashing', async () => {
    const weak = await argon2.hash('pw', { type: argon2.argon2id, memoryCost: 8192, timeCost: 1 });
    expect(needsRehash(weak)).toBe(true);
    expect(needsRehash(await hashPassword('pw'))).toBe(false);
    expect(needsRehash('garbage')).toBe(false);
  });
});

describe('1.3 cookie helpers', () => {
  const name = '__Host-triago_sid';

  it('reads the exact cookie name from a Cookie header', () => {
    expect(readCookie(undefined, name)).toBeUndefined();
    expect(readCookie('', name)).toBeUndefined();
    expect(readCookie(`a=1; ${name}=tok; b=2`, name)).toBe('tok');
    expect(readCookie(`${name}="quoted"`, name)).toBe('quoted');
    expect(readCookie(`x${name}=evil; other=1`, name)).toBeUndefined();
    expect(readCookie(`${name}=first; ${name}=second`, name)).toBe('first');
    expect(readCookie('novalue; triago_sid=v', 'triago_sid')).toBe('v');
  });

  it('serialises a __Host- cookie: Secure, HttpOnly, SameSite=Lax, Path=/, no Domain', () => {
    const c = serializeSessionCookie('tok', { secure: true, maxAge: 28800 });
    expect(c).toBe(`${name}=tok; Path=/; Max-Age=28800; HttpOnly; SameSite=Lax; Secure`);
    expect(c).not.toMatch(/domain/i);
  });

  it('drops Secure and the __Host- prefix only when asked (development)', () => {
    expect(sessionCookieName(false)).toBe('triago_sid');
    const c = serializeSessionCookie('', { secure: false, maxAge: 0 });
    expect(c).toBe('triago_sid=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax');
  });
});
