import pg from 'pg';
import { describe, expect, it } from 'vitest';
import {
  MAX_QUERY_TERMS,
  MAX_RESULTS,
  MIN_RELEVANCE_SCORE,
  RETRIEVE_SQL,
  buildQueryString,
  extractTerms,
  retrieveSimilar,
  shapeResults,
  type CaseText,
} from '../../src/modules/rag/retrieve.js';
import { seedCases } from '../../src/db/seeds/rag.js';

const c = (problem: string, recent_events = '', what_was_tried = ''): CaseText => ({
  problem,
  recent_events,
  what_was_tried,
});

function row(n: number, score: number) {
  return { id: `id${n}`, title: `t${n}`, body: `b${n}`, resolution: `r${n}`, score };
}

describe('4.3 query building', () => {
  it('drops stop words, form labels and short words', () => {
    expect(extractTerms('The problem is that Outlook is not opening, and I tried it')).toEqual([
      'outlook',
      'opening',
    ]);
  });

  it('keeps distinct terms only, most frequent first', () => {
    expect(extractTerms('pane folder pane outlook pane folder')).toEqual([
      'pane',
      'folder',
      'outlook',
    ]);
  });

  it('caps the number of terms', () => {
    const long = Array.from({ length: 100 }, (_, i) => `word${i}x`).join(' ');
    expect(extractTerms(long)).toHaveLength(MAX_QUERY_TERMS);
    expect(extractTerms(long, 3)).toHaveLength(3);
  });

  it('joins terms with or, across all three fields', () => {
    expect(buildQueryString(c('Outlook folder pane missing', 'update', 'restart'))).toBe(
      'outlook or folder or pane or missing or update or restart',
    );
  });

  it('returns an empty query for empty or all-stop-word text', () => {
    expect(buildQueryString(c('', '', ''))).toBe('');
    expect(buildQueryString(c('it is the', 'and so', ''))).toBe('');
  });

  it('neutralises tsquery operators, quotes and SQL', () => {
    const nasty = `' & | ! : ( ) <-> * \\ "quoted" outlook'; DROP TABLE documents; --`;
    const q = buildQueryString(c(nasty));
    expect(q).toMatch(/^[\p{L}\p{N} ]*$/u);
    expect(q).toBe('quoted or outlook or drop or table or documents');
    expect(extractTerms(`a&b|c!d:e(f)`)).toEqual([]);
  });

  it('tolerates non-string fields', () => {
    const bad = { problem: 'outlook', recent_events: undefined, what_was_tried: null };
    expect(buildQueryString(bad as unknown as CaseText)).toBe('outlook');
  });
});

describe('4.3 retrieveSimilar with a fake db', () => {
  function fake(rows: unknown[]) {
    const calls: { sql: string; params: unknown[] }[] = [];
    return {
      calls,
      db: {
        async query(sql: string, params: unknown[] = []) {
          calls.push({ sql, params });
          return { rows };
        },
      },
    };
  }

  it('passes the text only as parameters, never in the SQL', async () => {
    const f = fake([row(1, 0.5)]);
    const evil = "x'); DROP TABLE documents; --";
    await retrieveSimilar(f.db, c(evil, 'outlook'));
    expect(f.calls[0]!.sql).toBe(RETRIEVE_SQL);
    expect(f.calls[0]!.sql).not.toMatch(/drop|outlook/i);
    expect(f.calls[0]!.params).toEqual([
      'drop or table or documents or outlook',
      MIN_RELEVANCE_SCORE,
      MAX_RESULTS,
    ]);
  });

  it('uses only bound parameters in the fixed SQL', () => {
    expect(RETRIEVE_SQL).toContain('websearch_to_tsquery');
    expect(RETRIEVE_SQL).toContain('$1');
    expect(RETRIEVE_SQL).toContain('$2');
    expect(RETRIEVE_SQL).toContain('$3');
  });

  it('does not query when there is nothing to search for', async () => {
    const f = fake([row(1, 0.9)]);
    expect(await retrieveSimilar(f.db, c('', '', ''))).toEqual([]);
    expect(f.calls).toHaveLength(0);
  });

  it('returns an empty list when nothing matches', async () => {
    expect(await retrieveSimilar(fake([]).db, c('espresso machine descaling'))).toEqual([]);
  });

  it('drops rows below the cutoff', async () => {
    const f = fake([row(1, 0.4), row(2, MIN_RELEVANCE_SCORE - 0.01), row(3, MIN_RELEVANCE_SCORE)]);
    const out = await retrieveSimilar(f.db, c('outlook'));
    expect(out.map((d) => d.id)).toEqual(['id1', 'id3']);
  });

  it('returns nothing when every row is below the cutoff', async () => {
    expect(await retrieveSimilar(fake([row(1, 0.05)]).db, c('outlook'))).toEqual([]);
  });

  it('orders best first and returns at most 5', async () => {
    const rows = [0.3, 0.9, 0.5, 0.7, 0.2, 0.6, 0.8].map((s, i) => row(i, s));
    const out = await retrieveSimilar(fake(rows).db, c('outlook'));
    expect(out).toHaveLength(5);
    expect(out.map((d) => d.score)).toEqual([0.9, 0.8, 0.7, 0.6, 0.5]);
  });

  it('clamps the limit to 1..5', async () => {
    const f = fake([]);
    await retrieveSimilar(f.db, c('outlook'), { limit: 50 });
    await retrieveSimilar(f.db, c('outlook'), { limit: 0 });
    expect(f.calls[0]!.params[2]).toBe(5);
    expect(f.calls[1]!.params[2]).toBe(1);
  });

  it('shapes plain data only (id, title, body, resolution, score)', () => {
    const out = shapeResults([{ ...row(1, 0.5), source: 'seed', search: "'x'" }]);
    expect(Object.keys(out[0]!).sort()).toEqual(['body', 'id', 'resolution', 'score', 'title']);
  });

  it('accepts a db factory like createScreeningRecorder', async () => {
    const f = fake([row(1, 0.5)]);
    expect(await retrieveSimilar(() => f.db, c('outlook'))).toHaveLength(1);
  });
});

// The ranking runs against Postgres: set TEST_DATABASE_URL to run, otherwise skipped.
// It uses a throwaway copy of `documents` (SQL from docs/SCHEMA.md) in its own schema. The copy
// leaves out the source_case_id foreign key to `cases`, so it does not depend on migration 4.2.
const dbUrl = process.env.TEST_DATABASE_URL;
(dbUrl ? describe : describe.skip)(
  '4.3 ranking on the seed cases (needs TEST_DATABASE_URL)',
  () => {
    const schema = 'test_4_3_retrieve';

    async function withSeededDb(fn: (db: pg.Client) => Promise<void>) {
      const db = new pg.Client({ connectionString: dbUrl as string });
      await db.connect();
      await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await db.query(`CREATE SCHEMA ${schema}`);
      try {
        await db.query(`SET search_path TO ${schema}, public`);
        await db.query(`
        CREATE TABLE documents (
          id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          source         text NOT NULL CHECK (source IN ('seed', 'case')),
          source_case_id uuid,
          synthetic      boolean NOT NULL DEFAULT false,
          title          text NOT NULL,
          body           text NOT NULL,
          resolution     text NOT NULL,
          created_at     timestamptz NOT NULL DEFAULT now(),
          search         tsvector GENERATED ALWAYS AS (
                           to_tsvector('english', title || ' ' || body || ' ' || resolution)
                         ) STORED
        );
        CREATE INDEX documents_search_idx ON documents USING gin (search);`);
        for (const s of seedCases) {
          await db.query(
            `INSERT INTO documents (source, synthetic, title, body, resolution)
           VALUES ('seed', true, $1, $2, $3)`,
            [s.title, s.body, s.resolution],
          );
        }
        await fn(db);
      } finally {
        await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        await db.end();
      }
    }

    it('finds the Outlook navigation pane case first', async () => {
      await withSeededDb(async (db) => {
        const out = await retrieveSimilar(db, c('Outlook folder pane missing'));
        expect(out.length).toBeGreaterThan(0);
        expect(out.length).toBeLessThanOrEqual(5);
        expect(out[0]!.title).toBe('Outlook navigation pane missing after update');
        expect(out.map((d) => d.score)).toEqual([...out.map((d) => d.score)].sort((a, b) => b - a));
      });
    });

    it('matches a long natural-language case that ANDing every term would miss', async () => {
      await withSeededDb(async (db) => {
        const out = await retrieveSimilar(
          db,
          c(
            'The folder list on the left side of Outlook has vanished and only the mail list shows',
            'A Windows update was installed overnight and then the navigation pane went missing',
            'I restarted Outlook and the computer but nothing changed',
          ),
        );
        expect(out[0]!.title).toMatch(/navigation pane/i);
      });
    });

    it('returns nothing for an unrelated case', async () => {
      await withSeededDb(async (db) => {
        expect(await retrieveSimilar(db, c('espresso machine descaling'))).toEqual([]);
      });
    });

    it('survives hostile text without error or injection', async () => {
      await withSeededDb(async (db) => {
        const out = await retrieveSimilar(db, c(`') OR 1=1; DROP TABLE documents; -- & | ! : ( )`));
        expect(Array.isArray(out)).toBe(true);
        const n = await db.query('SELECT count(*)::int AS n FROM documents');
        expect(n.rows[0].n).toBe(seedCases.length);
      });
    });
  },
);
