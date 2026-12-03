/**
 * Task 5.2: how helpful Level 2 finds the AI suggestions, as one figure.
 *
 * Aggregates only: three counts over the 5.1 `feedback` table (docs/SCHEMA.md). No case text,
 * no reasons, no names and nothing per person ever leaves this module.
 *
 * Each person's current rating counts once: `feedback` has UNIQUE (suggestion_id, principal_id)
 * and 5.1 replaces the row when someone changes their mind (an upsert), so a plain count over the
 * table is "one current rating per person per suggestion".
 *
 * Who may see it: anyone with `suggestion:read` (Level 2 and admin). Level 1 never does;
 * `helpfulnessFor()` checks this so callers cannot forget.
 */
import { getPool } from '../../db/client.js';
import { logger } from '../../config/logger.js';
import { can, type Principal } from '../../permissions/index.js';

export const READ_PERMISSION = 'suggestion:read';

/** Below this many ratings a percentage says more than the data does, so none is shown. */
export const MIN_RATINGS = 5;

export interface Helpfulness {
  up: number;
  down: number;
  total: number;
  /** Whole-number share of thumbs up, 0 to 100; null when there are no ratings. */
  percent: number | null;
}

/** Read-only and parameter-free. */
export const HELPFULNESS_SQL = `
  SELECT (count(*) FILTER (WHERE rating = 1))::int  AS up,
         (count(*) FILTER (WHERE rating = -1))::int AS down
    FROM feedback`;

/** The part of pg's Pool that this module needs (lets tests pass a fake). */
export interface Queryable {
  query(sql: string, params?: unknown[]): Promise<{ rows: unknown[] }>;
}

const count = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
};

/**
 * up / total as a whole percentage, or null when total is 0 (never divides by zero). Rounding
 * never claims 100% while a thumbs down exists, or 0% while a thumbs up exists.
 */
export function helpfulPercent(up: number, total: number): number | null {
  if (!(total > 0)) return null;
  const p = Math.round((up / total) * 100);
  if (p >= 100 && up < total) return 99;
  if (p <= 0 && up > 0) return 1;
  return Math.min(100, Math.max(0, p));
}

export function toHelpfulness(up: number, down: number): Helpfulness {
  const u = count(up);
  const d = count(down);
  const total = u + d;
  return { up: u, down: d, total, percent: helpfulPercent(u, total) };
}

/** The figure, straight from the database. */
export async function getHelpfulness(db: Queryable = getPool()): Promise<Helpfulness> {
  const { rows } = await db.query(HELPFULNESS_SQL);
  const row = (rows[0] ?? {}) as { up?: unknown; down?: unknown };
  return toHelpfulness(count(row.up), count(row.down));
}

export type HelpfulnessLookup = () => Promise<Helpfulness>;

/**
 * The figure for a page: undefined when the viewer lacks `suggestion:read` (the lookup is not
 * even called), or when the lookup fails (the page still works, just without the figure).
 */
export async function helpfulnessFor(
  principal: Principal | null | undefined,
  lookup: HelpfulnessLookup = () => getHelpfulness(),
): Promise<Helpfulness | undefined> {
  if (!principal || !can(principal, READ_PERMISSION)) return undefined;
  try {
    return await lookup();
  } catch (err) {
    logger.warn('helpfulness figure unavailable', {
      reason: err instanceof Error ? err.name : 'unknown',
    });
    return undefined;
  }
}

/** The sentence: "80% helpful, from 12 ratings", or why there is no percentage yet. */
export function helpfulnessText(h: Helpfulness): string {
  if (h.total === 0 || h.percent === null) return 'No ratings yet.';
  if (h.total < MIN_RATINGS) {
    return `Too few ratings yet (${h.total} so far) to show a percentage.`;
  }
  return `${h.percent}% helpful, from ${h.total} ratings.`;
}

/** A small block for a page. Numbers only, so nothing here needs escaping. */
export function renderHelpfulness(h: Helpfulness): string {
  return `<p class="suggestion-helpfulness" role="note">Suggestions overall: ${helpfulnessText(h)}</p>`;
}
