import argon2 from 'argon2';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../src/db/migrate.js';
import { seedAuthUsers } from '../../src/db/seeds/auth.js';

// Needs a throwaway database: set TEST_DATABASE_URL to run, otherwise these are skipped.
const base = process.env.TEST_DATABASE_URL;
const run = base ? describe : describe.skip;

// Own schema, so this file never races the other DB tests.
const SCHEMA = 'test_1_2_seed_auth';

function inSchema(url: string): string {
  const u = new URL(url);
  u.searchParams.set('options', `-c search_path=${SCHEMA},public`);
  return u.toString();
}

const env = {
  SEED_LEVEL1_EMAIL: 'l1@example.test',
  SEED_LEVEL1_PASSWORD: 'level-one-password',
  SEED_LEVEL2_EMAIL: 'l2@example.test',
  SEED_LEVEL2_PASSWORD: 'level-two-password',
  SEED_ADMIN_EMAIL: 'admin@example.test',
  SEED_ADMIN_PASSWORD: 'admin-password-123',
};

run('1.2 seed auth users', () => {
  const url = base ? inSchema(base) : '';
  let db: pg.Client;

  const count = async (table: string) =>
    Number((await db.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`)).rows[0]!.n);

  beforeAll(async () => {
    db = new pg.Client({ connectionString: url });
    await db.connect();
    await db.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await db.query(`CREATE SCHEMA ${SCHEMA}`);
    await migrate({ connectionString: url });
  });
  afterAll(async () => {
    await db.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await db.end();
  });

  it('refuses short passwords and half-set pairs without writing anything', async () => {
    await expect(seedAuthUsers(db, { ...env, SEED_LEVEL2_PASSWORD: 'short' })).rejects.toThrow(
      /SEED_LEVEL2_PASSWORD must be at least 12/,
    );
    await expect(seedAuthUsers(db, { ...env, SEED_ADMIN_PASSWORD: '' })).rejects.toThrow(
      /SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD must both be set/,
    );
    expect(await count('principals')).toBe(0);
  });

  it('creates three active users with one role each, then nothing on a second run', async () => {
    const first = await seedAuthUsers(db, env);
    expect(first.map((r) => [r.roleKey, r.status])).toEqual([
      ['level1', 'created'],
      ['level2', 'created'],
      ['admin', 'created'],
    ]);

    // Second run with different passwords: must not overwrite anything.
    const second = await seedAuthUsers(db, {
      ...env,
      SEED_LEVEL1_PASSWORD: 'a-different-password',
      SEED_ADMIN_EMAIL: 'ADMIN@example.test', // citext: same user
    });
    expect(second.every((r) => r.status === 'exists')).toBe(true);

    expect(await count('principals')).toBe(3);
    expect(await count('users')).toBe(3);
    expect(await count('principal_roles')).toBe(3);

    const { rows } = await db.query<{
      email: string;
      password_hash: string;
      role_key: string;
      type: string;
      active: boolean;
    }>(
      `SELECT u.email, u.password_hash, pr.role_key, p.type, p.active
         FROM users u
         JOIN principals p ON p.id = u.principal_id
         JOIN principal_roles pr ON pr.principal_id = u.principal_id
        ORDER BY pr.role_key`,
    );
    expect(rows.map((r) => [r.role_key, r.email, r.type, r.active])).toEqual([
      ['admin', 'admin@example.test', 'user', true],
      ['level1', 'l1@example.test', 'user', true],
      ['level2', 'l2@example.test', 'user', true],
    ]);
    const passwordFor = {
      admin: env.SEED_ADMIN_PASSWORD,
      level1: env.SEED_LEVEL1_PASSWORD,
      level2: env.SEED_LEVEL2_PASSWORD,
    } as Record<string, string>;
    for (const r of rows) {
      expect(r.password_hash.startsWith('$argon2id$')).toBe(true);
      expect(await argon2.verify(r.password_hash, passwordFor[r.role_key]!)).toBe(true);
    }
  });

  it('skips a user whose email and password are both unset', async () => {
    const results = await seedAuthUsers(db, {
      ...env,
      SEED_LEVEL2_EMAIL: '',
      SEED_LEVEL2_PASSWORD: undefined,
    });
    expect(results.find((r) => r.roleKey === 'level2')?.status).toBe('skipped');
    expect(await count('users')).toBe(3);
  });
});
