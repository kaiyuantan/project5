/**
 * Task 1.2: seed the three starting users (Level 1, Level 2, admin) from `.env`.
 * Run with `npm run seed`. Idempotent: an existing email is left alone (password and
 * roles are never overwritten), so running it twice changes nothing.
 * Never logs passwords or hashes.
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { hashPassword, MAX_PASSWORD_LENGTH } from '../../auth/password.js';
import { loadEnvFile } from '../../config/load-env.js';
import { logger } from '../../config/logger.js';

export const MIN_SEED_PASSWORD_LENGTH = 12;

/** Serialises seed runs so two at once cannot both create the same user. */
const LOCK_ID = 727275;

const SEED_USERS = [
  { roleKey: 'level1', prefix: 'SEED_LEVEL1', displayName: 'Level 1 (seed)' },
  { roleKey: 'level2', prefix: 'SEED_LEVEL2', displayName: 'Level 2 (seed)' },
  { roleKey: 'admin', prefix: 'SEED_ADMIN', displayName: 'Admin (seed)' },
] as const;

export type SeedRoleKey = (typeof SEED_USERS)[number]['roleKey'];

export interface SeedResult {
  roleKey: SeedRoleKey;
  status: 'created' | 'exists' | 'skipped';
  /** Why it was skipped; never contains a password. */
  reason?: string;
}

type Env = Record<string, string | undefined>;

const blank = (v: string | undefined): string | undefined => {
  const t = v?.trim();
  return t ? t : undefined;
};

/**
 * Creates each configured user as principal (type 'user') + users row + one role grant.
 * Validates every pair first and throws before writing anything if one is invalid
 * (only half a pair set, bad email, password too short or too long).
 * `db` must be a single connection (not a Pool) because each user is one transaction.
 */
export async function seedAuthUsers(db: pg.ClientBase, env: Env): Promise<SeedResult[]> {
  const problems: string[] = [];
  const planned: {
    roleKey: SeedRoleKey;
    displayName: string;
    email?: string;
    password?: string;
  }[] = [];

  for (const u of SEED_USERS) {
    const email = blank(env[`${u.prefix}_EMAIL`]);
    // Passwords are used exactly as given (no trimming), but whitespace-only counts as unset.
    const rawPassword = env[`${u.prefix}_PASSWORD`];
    const password = blank(rawPassword) ? rawPassword : undefined;
    if (!email && !password) {
      planned.push({ roleKey: u.roleKey, displayName: u.displayName });
      continue;
    }
    if (!email || !password) {
      problems.push(`${u.prefix}_EMAIL and ${u.prefix}_PASSWORD must both be set (or both empty)`);
      continue;
    }
    if (!/^[^\s@]+@[^\s@]+$/.test(email))
      problems.push(`${u.prefix}_EMAIL is not an email address`);
    if (password.length < MIN_SEED_PASSWORD_LENGTH) {
      problems.push(`${u.prefix}_PASSWORD must be at least ${MIN_SEED_PASSWORD_LENGTH} characters`);
    }
    if (password.length > MAX_PASSWORD_LENGTH) {
      problems.push(`${u.prefix}_PASSWORD must be at most ${MAX_PASSWORD_LENGTH} characters`);
    }
    planned.push({ roleKey: u.roleKey, displayName: u.displayName, email, password });
  }
  if (problems.length > 0) {
    throw new Error(`Seed refused, nothing was written:\n  ${problems.join('\n  ')}`);
  }

  const results: SeedResult[] = [];
  for (const p of planned) {
    if (!p.email || !p.password) {
      results.push({ roleKey: p.roleKey, status: 'skipped', reason: 'email and password not set' });
      continue;
    }
    results.push({
      roleKey: p.roleKey,
      status: await seedOne(db, p.roleKey, p.displayName, p.email, p.password),
    });
  }
  return results;
}

async function emailExists(db: pg.ClientBase, email: string): Promise<boolean> {
  // users.email is citext, so this match ignores case like the unique constraint does.
  const { rowCount } = await db.query('SELECT 1 FROM users WHERE email = $1', [email]);
  return (rowCount ?? 0) > 0;
}

async function seedOne(
  db: pg.ClientBase,
  roleKey: SeedRoleKey,
  displayName: string,
  email: string,
  password: string,
): Promise<'created' | 'exists'> {
  if (await emailExists(db, email)) return 'exists'; // skip the slow hash on re-runs
  const passwordHash = await hashPassword(password);

  await db.query('BEGIN');
  try {
    await db.query('SELECT pg_advisory_xact_lock($1)', [LOCK_ID]);
    if (await emailExists(db, email)) {
      await db.query('ROLLBACK');
      return 'exists'; // another run created it while we were hashing
    }
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO principals (type, display_name) VALUES ('user', $1) RETURNING id`,
      [displayName],
    );
    const principalId = rows[0]!.id;
    await db.query('INSERT INTO users (principal_id, email, password_hash) VALUES ($1, $2, $3)', [
      principalId,
      email,
      passwordHash,
    ]);
    await db.query('INSERT INTO principal_roles (principal_id, role_key) VALUES ($1, $2)', [
      principalId,
      roleKey,
    ]);
    await db.query('COMMIT');
    return 'created';
  } catch (err) {
    await db.query('ROLLBACK').catch(() => undefined);
    throw err;
  }
}

// Run directly with `npm run seed`
// Compare resolved paths (Windows drive-letter case differs between shells).
const samePath = (a: string, b: string): boolean =>
  process.platform === 'win32'
    ? resolve(a).toLowerCase() === resolve(b).toLowerCase()
    : resolve(a) === resolve(b);

if (process.argv[1] && samePath(fileURLToPath(import.meta.url), process.argv[1])) {
  loadEnvFile();
  const url = process.env.DATABASE_URL;
  if (!url) {
    logger.error('DATABASE_URL is not set');
    process.exit(1);
  }
  const client = new pg.Client({ connectionString: url });
  client
    .connect()
    .then(() => seedAuthUsers(client, process.env))
    .then((results) => {
      for (const r of results) logger.info('seed user', { ...r });
    })
    .catch((err: unknown) => {
      logger.error('seed failed', { error: err instanceof Error ? err.message : String(err) });
      process.exitCode = 1;
    })
    .finally(() => client.end().catch(() => undefined));
}
