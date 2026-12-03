import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../src/db/migrate.js';

// Needs a throwaway database: set TEST_DATABASE_URL to run, otherwise these are skipped.
const base = process.env.TEST_DATABASE_URL;
const run = base ? describe : describe.skip;

// Own schema, so this file never races other migration tests over schema_migrations.
const SCHEMA = 'test_2_1_cases';

function inSchema(url: string): string {
  const u = new URL(url);
  u.searchParams.set('options', `-c search_path=${SCHEMA},public`);
  return u.toString();
}

run('2.1 cases migration', () => {
  const url = base ? inSchema(base) : '';
  let db: pg.Client;
  let userId: string;

  const code = (sql: string, params: unknown[] = []) =>
    db.query(sql, params).then(
      () => 'ok',
      (e: { code?: string }) => e.code,
    );

  const newCase = async (): Promise<string> =>
    (
      await db.query<{ id: string }>(
        `INSERT INTO cases (created_by, problem, recent_events, what_was_tried)
         VALUES ($1, 'p', 'e', 't') RETURNING id`,
        [userId],
      )
    ).rows[0]!.id;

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

  it('applies after the identity migration, then nothing on a second run', async () => {
    const applied = await migrate({ connectionString: url });
    expect(applied).toContain('20261203100000_2.1_cases.sql');
    expect(applied.indexOf('20261203090000_1.1_identity.sql')).toBeLessThan(
      applied.indexOf('20261203100000_2.1_cases.sql'),
    );
    expect(await migrate({ connectionString: url })).toEqual([]);

    userId = (
      await db.query<{ id: string }>(
        `INSERT INTO principals (type, display_name) VALUES ('user', 'Ada') RETURNING id`,
      )
    ).rows[0]!.id;
  });

  it('defaults a new case to status new and requires the principal to exist', async () => {
    const id = await newCase();
    const { rows } = await db.query<{ status: string }>('SELECT status FROM cases WHERE id = $1', [
      id,
    ]);
    expect(rows[0]!.status).toBe('new');

    const insert = `INSERT INTO cases (created_by, problem, recent_events, what_was_tried) VALUES ($1, 'p', 'e', 't')`;
    expect(await code(insert, ['00000000-0000-0000-0000-000000000000'])).toBe('23503');
    expect(
      await code(`INSERT INTO cases (created_by, problem, recent_events) VALUES ($1, 'p', 'e')`, [
        userId,
      ]),
    ).toBe('23502'); // what_was_tried is required
  });

  it('only allows the three statuses, and a resolved case needs its resolution', async () => {
    const id = await newCase();
    expect(await code(`UPDATE cases SET status = 'closed' WHERE id = $1`, [id])).toBe('23514');
    expect(await code(`UPDATE cases SET status = 'resolved' WHERE id = $1`, [id])).toBe('23514');
    expect(
      await code(
        `UPDATE cases SET status = 'resolved', resolution = 'Rebuilt profile' WHERE id = $1`,
        [id],
      ),
    ).toBe('ok');
  });

  it('limits attachments to images up to 5 MB with unique stored names', async () => {
    const id = await newCase();
    const insert = `INSERT INTO attachments (case_id, stored_name, original_name, content_type, size_bytes)
                    VALUES ($1, $2, 'shot.png', $3, $4)`;
    expect(await code(insert, [id, 'a1', 'image/png', 1000])).toBe('ok');
    expect(await code(insert, [id, 'a1', 'image/png', 1000])).toBe('23505'); // unique stored_name
    expect(await code(insert, [id, 'a2', 'application/pdf', 1000])).toBe('23514');
    expect(await code(insert, [id, 'a3', 'image/jpeg', 0])).toBe('23514');
    expect(await code(insert, [id, 'a4', 'image/webp', 5242881])).toBe('23514');
    expect(await code(insert, [id, 'a5', 'image/webp', 5242880])).toBe('ok');
    expect(
      await code(insert, ['00000000-0000-0000-0000-000000000000', 'a6', 'image/png', 1000]),
    ).toBe('23503');
  });

  it('records screening attempts, with or without a saved case', async () => {
    const insert = `INSERT INTO screening_results (case_id, created_by, complete, method)
                    VALUES ($1, $2, false, $3)`;
    expect(await code(insert, [null, userId, 'rules'])).toBe('ok'); // blocked, not saved
    expect(await code(insert, [await newCase(), userId, 'llm'])).toBe('ok');
    expect(await code(insert, [null, userId, 'magic'])).toBe('23514');

    const { rows } = await db.query<{ missing: unknown; follow_up_questions: unknown }>(
      'SELECT missing, follow_up_questions FROM screening_results LIMIT 1',
    );
    expect(rows[0]).toEqual({ missing: [], follow_up_questions: [] });
  });
});
