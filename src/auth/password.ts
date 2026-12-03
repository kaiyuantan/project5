import { randomBytes } from 'node:crypto';
import argon2 from 'argon2';

/**
 * argon2id with the OWASP Password Storage Cheat Sheet minimum "m=19456 (19 MiB), t=2, p=1"
 * (checked 2026-12-03). It is the cheat sheet's middle option: less memory per login than
 * m=47104/t=1, which matters on a small host, with more passes than the 12 MiB/t=3 option.
 */
export const ARGON2_OPTIONS = Object.freeze({
  type: argon2.argon2id,
  memoryCost: 19456, // KiB
  timeCost: 2,
  parallelism: 1,
});

/** Longer passwords are refused before hashing, so a huge input can't tie up the CPU. */
export const MAX_PASSWORD_LENGTH = 1024;

/** Hashes a password for storage in `users.password_hash` (PHC string, salt included). */
export function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, ARGON2_OPTIONS);
}

let dummyHash: Promise<string> | undefined;
const getDummyHash = (): Promise<string> =>
  (dummyHash ??= hashPassword(randomBytes(32).toString('base64url')));

/** Call once at startup so the first unknown-email login is not slower than the rest. */
export async function warmUpPasswordHash(): Promise<void> {
  await getDummyHash();
}

/**
 * Checks a password against a stored hash. With `storedHash` undefined (unknown email) it
 * still runs a full argon2id verify against a throwaway hash, so the response time does not
 * reveal whether the email exists. Returns false for malformed hashes instead of throwing.
 */
export async function verifyPassword(
  storedHash: string | undefined,
  password: string,
): Promise<boolean> {
  const target = storedHash ?? (await getDummyHash());
  let ok: boolean;
  try {
    ok = await argon2.verify(target, password);
  } catch {
    ok = false; // malformed stored hash: treat as a failed login, never as an error page
  }
  return storedHash !== undefined && ok;
}

/** True when a stored hash uses older or weaker parameters and should be replaced. */
export function needsRehash(storedHash: string): boolean {
  try {
    return argon2.needsRehash(storedHash, ARGON2_OPTIONS);
  } catch {
    return false;
  }
}
