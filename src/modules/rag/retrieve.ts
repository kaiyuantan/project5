/**
 * Task 4.3: retrieve the most similar past cases with Postgres full-text search (no embeddings).
 *
 * Plain data in, plain data out: this module never builds a prompt. Everything it returns is
 * untrusted text for later prompts (4.4). Case text only ever reaches SQL as a bound parameter.
 * `documents` is the shared corpus (docs/SCHEMA.md "4.2 retrieval and suggestions"); callers
 * must check `suggestion:read` before calling, as the route in 4.5 does.
 */
import { getPool } from '../../db/client.js';

/** The part of pg's Pool that retrieval needs (lets tests pass a fake). */
export interface RetrieveDb {
  query(sql: string, params?: unknown[]): Promise<{ rows: unknown[] }>;
}

/** The case text to search with. Only these three fields are read. */
export interface CaseText {
  problem: string;
  recent_events: string;
  what_was_tried: string;
}

export interface RetrievedDocument {
  id: string;
  title: string;
  body: string;
  resolution: string;
  /** ts_rank_cd with normalisation 32, so 0 to 1 (rank / (rank + 1)). Higher is more similar. */
  score: number;
}

export interface RetrieveOptions {
  /** Default and maximum 5. */
  limit?: number;
  /** Override the cutoff (tests only). Defaults to MIN_RELEVANCE_SCORE. */
  minScore?: number;
}

/** Most documents ever returned. */
export const MAX_RESULTS = 5;

/** Most distinct terms in the OR query, so a long case still gives a cheap, focused query. */
export const MAX_QUERY_TERMS = 20;

/**
 * Relevance cutoff on the normalised ts_rank_cd score. Documents scoring below it are dropped,
 * and an empty list means "no good match" (4.4).
 *
 * With the OR query, a document that shares only one weak, generic term with the case scores
 * about 0.09 (a single unweighted hit gives a raw rank of 0.1, and 0.1 / 1.1 is 0.09). Two or
 * more query terms close together score clearly higher. 0.12 sits just above the single-hit
 * level. Chosen by reasoning about the ranking function, then checked by the DB-backed tests in
 * tests/rag/4.3-retrieve.test.ts against the 10 seed cases; if the corpus grows, re-check there
 * before changing it.
 */
export const MIN_RELEVANCE_SCORE = 0.12;

/**
 * Words that carry no meaning for matching: ordinary English stop words, plus the labels the
 * case form and the seed corpus put in every case ("problem", "recent events", "tried"), plus
 * filler every help desk ticket has ("issue", "user", "working"). Postgres drops its own stop
 * words too; this list keeps them out of the term cap.
 */
const STOP_WORDS: ReadonlySet<string> = new Set(
  (
    'a about above after again all also am an and any are as at be because been before being below ' +
    'between both but by can cannot could did do does doing down during each few for from further ' +
    'get got had has have having he her here hers him his how i if in into is it its just me more ' +
    'most my no nor not now of off on once only or other our out over own same she should so some ' +
    'such than that the their them then there these they this those through to too under until up ' +
    'very was we were what when where which while who whom why will with would you your yours ' +
    'problem problems recent recently event events tried try trying tries issue issues user users ' +
    'case ticket please thanks thank hello working work works change changes changed ' +
    'still keeps keep seems seem happened happen since yesterday today last ago'
  ).split(' '),
);

/** Lower-case words made only of letters and digits. Everything else is a separator. */
function words(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/**
 * Turns free case text into at most MAX_QUERY_TERMS distinct, meaningful words, most frequent
 * first (ties: first seen). Output contains only letters and digits, so it cannot carry any
 * tsquery operator. Pure, no DB.
 */
export function extractTerms(text: string, max: number = MAX_QUERY_TERMS): string[] {
  const seen = new Map<string, { count: number; first: number }>();
  words(text).forEach((w, i) => {
    if (w.length < 3 || w.length > 40 || STOP_WORDS.has(w)) return;
    const hit = seen.get(w);
    if (hit) hit.count += 1;
    else seen.set(w, { count: 1, first: i });
  });
  return [...seen.entries()]
    .sort((a, b) => b[1].count - a[1].count || a[1].first - b[1].first)
    .slice(0, max)
    .map(([w]) => w);
}

/**
 * The string handed to websearch_to_tsquery: terms joined by the word `or`, so any one term
 * matches and ranking sorts out which documents match best. Returns '' when there is nothing
 * to search for. websearch_to_tsquery never raises a syntax error, and the terms hold only
 * letters and digits, so quotes, `&`, `|`, `!`, `:` and brackets cannot reach it.
 */
export function buildQueryString(caseText: CaseText): string {
  const all = [caseText.problem, caseText.recent_events, caseText.what_was_tried]
    .map((s) => (typeof s === 'string' ? s : ''))
    .join(' ');
  return extractTerms(all).join(' or ');
}

/** Fixed SQL. The only inputs are bound parameters: $1 query string, $2 cutoff, $3 limit. */
export const RETRIEVE_SQL = `
  SELECT id, title, body, resolution, score
    FROM (
      SELECT d.id, d.title, d.body, d.resolution, d.created_at,
             ts_rank_cd(d.search, q.query, 32) AS score
        FROM documents d, websearch_to_tsquery('english', $1) AS q(query)
       WHERE d.search @@ q.query
    ) ranked
   WHERE score >= $2
   ORDER BY score DESC, created_at ASC, id ASC
   LIMIT $3`;

/** Drops rows below the cutoff, orders them, caps the count and shapes plain data. Pure. */
export function shapeResults(
  rows: readonly unknown[],
  minScore: number = MIN_RELEVANCE_SCORE,
  limit: number = MAX_RESULTS,
): RetrievedDocument[] {
  return rows
    .map((r) => {
      const row = r as Record<string, unknown>;
      return {
        id: String(row.id),
        title: String(row.title),
        body: String(row.body),
        resolution: String(row.resolution),
        score: Number(row.score),
      };
    })
    .filter((d) => Number.isFinite(d.score) && d.score >= minScore)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/**
 * Up to 5 similar documents, best first, each at or above the relevance cutoff. Returns [] when
 * nothing matches well enough. The corpus is shared, so there is no per-user filter here: the
 * caller's permission check is the gate.
 */
export async function retrieveSimilar(
  db: RetrieveDb | (() => RetrieveDb),
  caseText: CaseText,
  opts: RetrieveOptions = {},
): Promise<RetrievedDocument[]> {
  const q = buildQueryString(caseText);
  if (q === '') return [];
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? MAX_RESULTS), 1), MAX_RESULTS);
  const minScore = opts.minScore ?? MIN_RELEVANCE_SCORE;
  const conn = typeof db === 'function' ? db() : db;
  const res = await conn.query(RETRIEVE_SQL, [q, minScore, limit]);
  return shapeResults(res.rows, minScore, limit);
}

/** Convenience for the app: retrieval against the shared pool. */
export function retrieveSimilarFromPool(
  caseText: CaseText,
  opts?: RetrieveOptions,
): Promise<RetrievedDocument[]> {
  return retrieveSimilar(getPool(), caseText, opts);
}
