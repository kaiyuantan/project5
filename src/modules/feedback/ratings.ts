/**
 * Task 5.1: Level 2 rates a suggestion thumbs up or down, with an optional reason.
 *
 * - One rating per person per suggestion (the UNIQUE constraint from docs/SCHEMA.md). Rating
 *   again replaces the old rating and reason in the same row (an upsert), so there is never a
 *   second row. `created_at` then records when the current rating was given.
 * - The suggestion must exist and sit on a case the rater may read. Both checks and the write are
 *   one statement, so there is no window between "check" and "insert".
 * - Reasons are free text from a person: stored as given (minus control characters), escaped by
 *   the view, and never logged.
 *
 * Callers must check `suggestion:rate` first (declared by the rag module; Level 2 only).
 */
import { z } from 'zod';
import { getPool } from '../../db/client.js';
import { can, type Principal } from '../../permissions/index.js';

/** The part of pg's Pool that this module needs (lets tests pass a fake). */
export interface Queryable {
  query(sql: string, params?: unknown[]): Promise<{ rows: unknown[] }>;
}

export const RATE_PERMISSION = 'suggestion:rate';
export const MAX_REASON_CHARS = 500;

export type Rating = 1 | -1;

export interface CurrentRating {
  rating: Rating;
  reason: string | null;
}

/** Control characters other than tab and newline (Postgres also rejects NUL in text). */
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/** The form body: `rating` is "up" or "down"; `reason` is optional and blank means none. */
export const rateInputSchema = z.object({
  rating: z.enum(['up', 'down']),
  reason: z
    .string()
    .optional()
    .transform((r) => (r ?? '').replace(CONTROL_CHARS, '').trim())
    .refine((r) => [...r].length <= MAX_REASON_CHARS, {
      message: `Reason must be at most ${MAX_REASON_CHARS} characters`,
    })
    .transform((r) => (r === '' ? null : r)),
});

export interface RateInput {
  suggestionId: string;
  principalId: string;
  rating: Rating;
  reason: string | null;
  /** case:read:all. Otherwise only suggestions on the rater's own cases can be rated. */
  readAll: boolean;
}

export const RATE_SQL = `
  WITH target AS (
    SELECT s.id, s.case_id
      FROM suggestions s
      JOIN cases c ON c.id = s.case_id
     WHERE s.id = $1 AND ($5::boolean OR c.created_by = $2)
  ), saved AS (
    INSERT INTO feedback (suggestion_id, principal_id, rating, reason)
    SELECT id, $2, $3, $4 FROM target
    ON CONFLICT (suggestion_id, principal_id)
    DO UPDATE SET rating = EXCLUDED.rating, reason = EXCLUDED.reason, created_at = now()
    RETURNING suggestion_id
  )
  SELECT t.case_id AS "caseId" FROM target t JOIN saved ON saved.suggestion_id = t.id`;

/**
 * Saves (or replaces) this person's rating. Returns the suggestion's case id, or null when the
 * suggestion does not exist or is on a case the rater may not read (nothing is written then).
 */
export async function rateSuggestion(
  input: RateInput,
  db: Queryable = getPool(),
): Promise<{ caseId: string } | null> {
  const { rows } = await db.query(RATE_SQL, [
    input.suggestionId,
    input.principalId,
    input.rating,
    input.reason,
    input.readAll,
  ]);
  const row = rows[0] as { caseId: string } | undefined;
  return row ? { caseId: row.caseId } : null;
}

export const MY_RATING_SQL = `
  SELECT rating, reason FROM feedback WHERE suggestion_id = $1 AND principal_id = $2`;

/** This person's current rating of a suggestion, or null if they have not rated it. */
export async function getMyRating(
  suggestionId: string,
  principalId: string,
  db: Queryable = getPool(),
): Promise<CurrentRating | null> {
  const { rows } = await db.query(MY_RATING_SQL, [suggestionId, principalId]);
  const row = rows[0] as { rating: number; reason: string | null } | undefined;
  if (!row) return null;
  return { rating: row.rating === 1 ? 1 : -1, reason: row.reason };
}

/**
 * What the suggestion panel needs to show the thumbs buttons: undefined when this person may not
 * rate (Level 1 never gets here; admin can read suggestions but not rate them).
 */
export async function panelRatingFor(
  principal: Principal | null | undefined,
  suggestionId: string,
  lookup: (suggestionId: string, principalId: string) => Promise<CurrentRating | null> = (s, p) =>
    getMyRating(s, p),
): Promise<{ current: CurrentRating | null } | undefined> {
  if (!principal || !can(principal, RATE_PERMISSION)) return undefined;
  return { current: await lookup(suggestionId, principal.id) };
}
