import { readFileSync } from 'node:fs';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../src/db/migrate.js';
import { loadSeedCases, seedCases } from '../../src/db/seeds/rag.js';

// Needs a throwaway database: set TEST_DATABASE_URL to run, otherwise these are skipped.
const base = process.env.TEST_DATABASE_URL;
const run = base ? describe : describe.skip;

const SCHEMA = 'test_4_2_rag_tables';

function inSchema(url: string): string {
  const u = new URL(url);
  u.searchParams.set('options', `-c search_path=${SCHEMA},public`);
  return u.toString();
}

// These run without a database.
describe('4.2 seed data and migration file', () => {
  it('has unique, complete seed cases', () => {
    expect(seedCases.length).toBeGreaterThan(0);
    expect(new Set(seedCases.map((c) => c.title)).size).toBe(seedCases.length);
    for (const c of seedCases) {
      expect(c.title.trim()).not.toBe('');
      expect(c.body.trim()).not.toBe('');
      expect(c.resolution.trim()).not.toBe('');
    }
  });

  it('rejects duplicate titles before touching the database', async () => {
    const db = { query: () => Promise.reject(new Error('must not be called')) };
    const dup = [seedCases[0]!, seedCases[0]!];
    await expect(loadSeedCases(db as unknown as pg.ClientBase, dup)).rejects.toThrow(/unique/);
  });

  it('keeps the generated column and index from docs/SCHEMA.md, and no feedback table', () => {
    const sql = readFileSync('src/db/migrations/20261203110000_4.2_rag_tables.sql', 'utf8');
    expect(sql).toContain("to_tsvector('english', title || ' ' || body || ' ' || resolution)");
    expect(sql).toContain('USING gin (search)');
    expect(sql).not.toMatch(/CREATE TABLE feedback/);
  });
});

run('4.2 documents and suggestions migration', () => {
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

  const count = async (where = 'true'): Promise<number> =>
    Number(
      (await db.query<{ n: string }>(`SELECT count(*) AS n FROM documents WHERE ${where}`)).rows[0]!
        .n,
    );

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

  it('applies after the cases migration, then nothing on a second run', async () => {
    const applied = await migrate({ connectionString: url });
    const file = '20261203110000_4.2_rag_tables.sql';
    expect(applied).toContain(file);
    expect(applied.indexOf('20261203100000_2.1_cases.sql')).toBeLessThan(applied.indexOf(file));
    expect(await migrate({ connectionString: url })).toEqual([]);

    userId = (
      await db.query<{ id: string }>(
        `INSERT INTO principals (type, display_name) VALUES ('user', 'Ada') RETURNING id`,
      )
    ).rows[0]!.id;
  });

  it('only allows source seed or case, and checks the case reference', async () => {
    const insert = `INSERT INTO documents (source, source_case_id, title, body, resolution)
                    VALUES ($1, $2, 't', 'b', 'r')`;
    expect(await code(insert, ['seed', null])).toBe('ok');
    expect(await code(insert, ['manual', null])).toBe('23514');
    expect(await code(insert, ['case', await newCase()])).toBe('ok');
    expect(await code(insert, ['case', '00000000-0000-0000-0000-000000000000'])).toBe('23503');
    expect(
      await code(`INSERT INTO documents (source, title, body) VALUES ('seed', 't', 'b')`),
    ).toBe('23502'); // resolution is required
    const { rows } = await db.query<{ synthetic: boolean }>(
      `SELECT synthetic FROM documents WHERE source = 'seed' LIMIT 1`,
    );
    expect(rows[0]!.synthetic).toBe(false); // default
    await db.query('DELETE FROM documents');
  });

  it('suggestions default no_good_match and cited_document_ids, and need a real case', async () => {
    const caseId = await newCase();
    await db.query(`INSERT INTO suggestions (case_id, body) VALUES ($1, 'Try X')`, [caseId]);
    const { rows } = await db.query<{
      no_good_match: boolean;
      cited_document_ids: string[];
      model: string | null;
    }>('SELECT no_good_match, cited_document_ids, model FROM suggestions WHERE case_id = $1', [
      caseId,
    ]);
    expect(rows[0]).toEqual({ no_good_match: false, cited_document_ids: [], model: null });
    expect(
      await code(`INSERT INTO suggestions (case_id, body) VALUES ($1, 'x')`, [
        '00000000-0000-0000-0000-000000000000',
      ]),
    ).toBe('23503');
    expect(await code(`INSERT INTO suggestions (case_id) VALUES ($1)`, [caseId])).toBe('23502');
  });

  it('loads the seed cases as synthetic seed documents, and again changes nothing', async () => {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      const first = await loadSeedCases(client);
      expect(first).toEqual({ inserted: seedCases.length, updated: 0 });
      expect(await count(`source = 'seed' AND synthetic = true`)).toBe(seedCases.length);

      const ids = (await db.query<{ id: string }>('SELECT id FROM documents ORDER BY id')).rows;
      const second = await loadSeedCases(client);
      expect(second).toEqual({ inserted: 0, updated: 0 });
      expect(await count()).toBe(seedCases.length);
      expect((await db.query<{ id: string }>('SELECT id FROM documents ORDER BY id')).rows).toEqual(
        ids,
      );

      // An edited seed case is updated in place; real-case documents are untouched.
      await db.query(
        `INSERT INTO documents (source, source_case_id, title, body, resolution)
         VALUES ('case', $1, $2, 'b', 'r')`,
        [await newCase(), seedCases[0]!.title],
      );
      const edited = [{ ...seedCases[0]!, resolution: 'Edited fix' }, ...seedCases.slice(1)];
      expect(await loadSeedCases(client, edited)).toEqual({ inserted: 0, updated: 1 });
      expect(await count(`source = 'case'`)).toBe(1);
      expect(await count(`source = 'seed'`)).toBe(seedCases.length);
    } finally {
      await client.end();
    }
  });

  it('full-text search finds a seed case by a keyword and ranks the best match first', async () => {
    const q = `websearch_to_tsquery('english', $1)`;
    const { rows } = await db.query<{ title: string; rank: number }>(
      `SELECT title, ts_rank(search, ${q}) AS rank FROM documents
        WHERE source = 'seed' AND search @@ ${q} ORDER BY rank DESC`,
      ['navigation pane Outlook'],
    );
    expect(rows.length).toBeGreaterThan(1);
    expect(rows[0]!.title).toMatch(/Outlook/);
    for (let i = 1; i < rows.length; i++) {
      expect(rows[i - 1]!.rank).toBeGreaterThanOrEqual(rows[i]!.rank);
    }

    const onenote = await db.query<{ title: string }>(
      `SELECT title FROM documents WHERE source = 'seed' AND search @@ ${q}`,
      ['onenote notebook sync'],
    );
    expect(onenote.rows.some((r) => /OneNote/.test(r.title))).toBe(true);

    const idx = await db.query<{ indexdef: string }>(
      `SELECT indexdef FROM pg_indexes WHERE schemaname = $1 AND indexname = 'documents_search_idx'`,
      [SCHEMA],
    );
    expect(idx.rows[0]!.indexdef).toMatch(/USING gin \(search\)/);
  });
});
