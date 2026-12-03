import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../src/db/migrate.js';

// Needs a throwaway database: set TEST_DATABASE_URL to run, otherwise these are skipped.
const base = process.env.TEST_DATABASE_URL;
const run = base ? describe : describe.skip;

// Own schema, so this file never races tests/migrate.test.ts over schema_migrations.
const SCHEMA = 'test_1_1_identity';

function inSchema(url: string): string {
  const u = new URL(url);
  u.searchParams.set('options', `-c search_path=${SCHEMA},public`);
  return u.toString();
}

run('1.1 identity migration', () => {
  const url = base ? inSchema(base) : '';
  let db: pg.Client;

  beforeAll(async () => {
    db = new pg.Client({ connectionString: url });
    await db.connect();
    await db.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await db.query(`CREATE SCHEMA ${SCHEMA}`);
  });
  afterAll(async () => {
    await db.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await db.end();
  });

  it('applies the real migrations in order, then nothing on a second run', async () => {
    const applied = await migrate({ connectionString: url });
    expect(applied).toContain('20261203090000_1.1_identity.sql');
    expect(applied.indexOf('20261203060000_0.4_extensions.sql')).toBeLessThan(
      applied.indexOf('20261203090000_1.1_identity.sql'),
    );
    expect(await migrate({ connectionString: url })).toEqual([]);
  });

  it('seeds the three roles', async () => {
    const { rows } = await db.query<{ key: string }>('SELECT key FROM roles ORDER BY key');
    expect(rows.map((r) => r.key)).toEqual(['admin', 'level1', 'level2']);
  });

  it('enforces the identity constraints', async () => {
    const code = (sql: string, params: unknown[] = []) =>
      db.query(sql, params).then(
        () => 'ok',
        (e: { code?: string }) => e.code,
      );

    expect(await code(`INSERT INTO principals (type, display_name) VALUES ('robot', 'x')`)).toBe(
      '23514', // check_violation
    );

    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO principals (type, display_name) VALUES ('user', 'Ada') RETURNING id`,
    );
    const id = rows[0]!.id;
    expect(id).toMatch(/^[0-9a-f-]{36}$/);

    const user = `INSERT INTO users (principal_id, email, password_hash) VALUES ($1, $2, 'h')`;
    expect(await code(user, [id, 'Ada@Example.test'])).toBe('ok');
    const other = (
      await db.query<{ id: string }>(
        `INSERT INTO principals (type, display_name) VALUES ('user', 'Bob') RETURNING id`,
      )
    ).rows[0]!.id;
    expect(await code(user, [other, 'ada@example.TEST'])).toBe('23505'); // citext: unique ignores case

    const grant = 'INSERT INTO principal_roles (principal_id, role_key) VALUES ($1, $2)';
    expect(await code(grant, [id, 'level1'])).toBe('ok');
    expect(await code(grant, [id, 'level1'])).toBe('23505'); // one row per principal and role
    expect(await code(grant, [id, 'superuser'])).toBe('23503'); // unknown role

    const session = `INSERT INTO sessions (id_hash, principal_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')`;
    expect(await code(session, ['h1', id])).toBe('ok');
    expect(await code(session, ['h2', '00000000-0000-0000-0000-000000000000'])).toBe('23503');

    // ON DELETE RESTRICT: principals are disabled, never deleted.
    expect(await code('DELETE FROM principals WHERE id = $1', [id])).toBe('23503');
  });
});
