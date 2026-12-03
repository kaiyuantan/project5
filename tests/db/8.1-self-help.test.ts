import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../src/db/migrate.js';
import { createStore } from '../../src/modules/selfhelp/store.js';

// Needs a throwaway database: set TEST_DATABASE_URL to run, otherwise these are skipped.
const base = process.env.TEST_DATABASE_URL;
const run = base ? describe : describe.skip;

const SCHEMA = 'test_8_1_self_help';

function inSchema(url: string): string {
  const u = new URL(url);
  u.searchParams.set('options', `-c search_path=${SCHEMA},public`);
  return u.toString();
}

run('8.1 self_help_attempts migration and store', () => {
  const url = base ? inSchema(base) : '';
  let db: pg.Client;
  let me: string;
  let other: string;

  const code = (sql: string, params: unknown[] = []) =>
    db.query(sql, params).then(
      () => 'ok',
      (e: { code?: string }) => e.code,
    );
  const principal = async (name: string) =>
    (
      await db.query<{ id: string }>(
        `INSERT INTO principals (type, display_name) VALUES ('user', $1) RETURNING id`,
        [name],
      )
    ).rows[0]!.id;
  const insert = (createdBy: string) =>
    createStoreFor().insertAttempt({
      createdBy,
      problem: 'p',
      recentEvents: 'e',
      whatWasTried: 't',
      steps: 'Try this',
      citedDocumentIds: [],
      noGoodMatch: false,
      model: null,
    });
  const createStoreFor = () => createStore(() => db as never);

  beforeAll(async () => {
    db = new pg.Client({ connectionString: url });
    await db.connect();
    await db.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await db.query(`CREATE SCHEMA ${SCHEMA}`);
    const applied = await migrate({ connectionString: url });
    expect(applied).toContain('20261203160000_8.1_self-help.sql');
    me = await principal('Me');
    other = await principal('Other');
  });
  afterAll(async () => {
    await db.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await db.end();
  });

  it('has the defaults from docs/SCHEMA.md', async () => {
    const id = await insert(me);
    const { rows } = await db.query(`SELECT * FROM self_help_attempts WHERE id = $1`, [id]);
    expect(rows[0]).toMatchObject({
      cited_document_ids: [],
      no_good_match: false,
      outcome: null,
      case_id: null,
      answered_at: null,
    });
    expect(rows[0].created_at).toBeInstanceOf(Date);
  });

  it('requires a real principal and the text columns', async () => {
    expect(
      await code(
        `INSERT INTO self_help_attempts (created_by, problem, recent_events, what_was_tried, steps)
         VALUES ('00000000-0000-4000-8000-000000000000', 'p', 'e', 't', 's')`,
      ),
    ).toBe('23503');
    expect(
      await code(
        `INSERT INTO self_help_attempts (created_by, problem, recent_events, what_was_tried)
         VALUES ($1, 'p', 'e', 't')`,
        [me],
      ),
    ).toBe('23502');
  });

  it('pairs outcome with answered_at and limits outcome values', async () => {
    const id = await insert(me);
    expect(await code(`UPDATE self_help_attempts SET outcome = 'worked' WHERE id = $1`, [id])).toBe(
      '23514',
    );
    expect(
      await code(`UPDATE self_help_attempts SET answered_at = now() WHERE id = $1`, [id]),
    ).toBe('23514');
    expect(
      await code(
        `UPDATE self_help_attempts SET outcome = 'maybe', answered_at = now() WHERE id = $1`,
        [id],
      ),
    ).toBe('23514');
    expect(
      await code(
        `UPDATE self_help_attempts SET outcome = 'worked', answered_at = now() WHERE id = $1`,
        [id],
      ),
    ).toBe('ok');
  });

  it('case_id must be a real case', async () => {
    const id = await insert(me);
    expect(
      await code(`UPDATE self_help_attempts SET case_id = gen_random_uuid() WHERE id = $1`, [id]),
    ).toBe('23503');
  });

  it('store: only the creator answers, and only once', async () => {
    const store = createStoreFor();
    const id = await insert(me);
    expect(await store.findOwn(id, other)).toBeNull();
    expect(await store.recordOutcome(id, other, 'worked')).toBe(false);
    expect(await store.findOwn(id, me)).toEqual({ answered: false });
    expect(await store.recordOutcome(id, me, 'did_not_work')).toBe(true);
    expect(await store.recordOutcome(id, me, 'worked')).toBe(false);
    expect(await store.findOwn(id, me)).toEqual({ answered: true });
    const { rows } = await db.query(
      `SELECT outcome, answered_at FROM self_help_attempts WHERE id = $1`,
      [id],
    );
    expect(rows[0].outcome).toBe('did_not_work');
    expect(rows[0].answered_at).toBeInstanceOf(Date);
  });

  it('store: linkToCase only for the creator, and only once', async () => {
    const store = createStoreFor();
    const mk = async (who: string) =>
      (
        await db.query<{ id: string }>(
          `INSERT INTO cases (created_by, problem, recent_events, what_was_tried)
           VALUES ($1, 'p', 'e', 't') RETURNING id`,
          [who],
        )
      ).rows[0]!.id;
    const case1 = await mk(me);
    const case2 = await mk(me);
    const id = await insert(me);
    expect(await store.linkToCase(id, other, case1)).toBe(false);
    expect(await store.linkToCase(id, me, case1)).toBe(true);
    expect(await store.linkToCase(id, me, case2)).toBe(false);
    const { rows } = await db.query(`SELECT case_id FROM self_help_attempts WHERE id = $1`, [id]);
    expect(rows[0].case_id).toBe(case1);
  });

  it('store: countRecent counts only the person and only since the cut-off', async () => {
    const store = createStoreFor();
    const lonely = await principal('Lonely');
    await insert(lonely);
    await insert(lonely);
    await db.query(
      `UPDATE self_help_attempts SET created_at = now() - interval '2 hours'
        WHERE id = (SELECT id FROM self_help_attempts WHERE created_by = $1 LIMIT 1)`,
      [lonely],
    );
    expect(await store.countRecent(lonely, new Date(Date.now() - 3600_000))).toBe(1);
    expect(await store.countRecent(lonely, new Date(Date.now() - 3 * 3600_000))).toBe(2);
  });

  it('store: uses parameterised SQL only (no values in the text)', async () => {
    const seen: string[] = [];
    const spy = createStore(() => ({
      query: ((text: string, values: unknown[]) => {
        seen.push(text);
        return db.query(text, values);
      }) as never,
    }));
    const evil = "x'; DROP TABLE self_help_attempts; --";
    await spy.insertAttempt({
      createdBy: me,
      problem: evil,
      recentEvents: evil,
      whatWasTried: evil,
      steps: evil,
      citedDocumentIds: [],
      noGoodMatch: true,
      model: evil,
    });
    expect(seen.join(' ')).not.toContain('DROP');
    expect((await db.query(`SELECT 1 FROM self_help_attempts LIMIT 1`)).rowCount).toBe(1);
  });
});
