/**
 * Storage for `self_help_attempts` (docs/SCHEMA.md "8.1 self-help"). Parameterised SQL only.
 * Every read and write is scoped to the person who created the attempt.
 */
import type { QueryResult, QueryResultRow } from 'pg';
import { getPool } from '../../db/client.js';

export interface Queryable {
  query<R extends QueryResultRow>(text: string, values: unknown[]): Promise<QueryResult<R>>;
}

export type Outcome = 'worked' | 'did_not_work';

export interface NewAttempt {
  createdBy: string;
  problem: string;
  recentEvents: string;
  whatWasTried: string;
  /** The plain-text steps shown (empty when there was no good match). */
  steps: string;
  citedDocumentIds: string[];
  noGoodMatch: boolean;
  model: string | null;
}

export interface SelfHelpStore {
  insertAttempt(input: NewAttempt): Promise<string>;
  /** The creator's own attempt, or null (someone else's and unknown look the same). */
  findOwn(attemptId: string, principalId: string): Promise<{ answered: boolean } | null>;
  /** Only the creator, only while unanswered. False when nothing was updated. */
  recordOutcome(attemptId: string, principalId: string, outcome: Outcome): Promise<boolean>;
  /** Only the creator's own attempt, only while it has no case. False when nothing changed. */
  linkToCase(attemptId: string, principalId: string, caseId: string): Promise<boolean>;
  countRecent(principalId: string, since: Date): Promise<number>;
}

export function createStore(db: () => Queryable = getPool): SelfHelpStore {
  return {
    async insertAttempt(input) {
      const res = await db().query<{ id: string }>(
        `INSERT INTO self_help_attempts
           (created_by, problem, recent_events, what_was_tried, steps,
            cited_document_ids, no_good_match, model)
         VALUES ($1, $2, $3, $4, $5, $6::uuid[], $7, $8)
         RETURNING id`,
        [
          input.createdBy,
          input.problem,
          input.recentEvents,
          input.whatWasTried,
          input.steps,
          input.citedDocumentIds,
          input.noGoodMatch,
          input.model,
        ],
      );
      const row = res.rows[0];
      if (!row) throw new Error('Self-help insert returned no row');
      return row.id;
    },

    async findOwn(attemptId, principalId) {
      const res = await db().query<{ outcome: string | null }>(
        'SELECT outcome FROM self_help_attempts WHERE id = $1 AND created_by = $2',
        [attemptId, principalId],
      );
      const row = res.rows[0];
      return row ? { answered: row.outcome !== null } : null;
    },

    async recordOutcome(attemptId, principalId, outcome) {
      const res = await db().query(
        `UPDATE self_help_attempts
            SET outcome = $3, answered_at = now()
          WHERE id = $1 AND created_by = $2 AND outcome IS NULL`,
        [attemptId, principalId, outcome],
      );
      return (res.rowCount ?? 0) > 0;
    },

    async linkToCase(attemptId, principalId, caseId) {
      const res = await db().query(
        `UPDATE self_help_attempts
            SET case_id = $3
          WHERE id = $1 AND created_by = $2 AND case_id IS NULL`,
        [attemptId, principalId, caseId],
      );
      return (res.rowCount ?? 0) > 0;
    },

    async countRecent(principalId, since) {
      const res = await db().query<{ n: number }>(
        `SELECT count(*)::int AS n FROM self_help_attempts
          WHERE created_by = $1 AND created_at >= $2`,
        [principalId, since],
      );
      return res.rows[0]?.n ?? 0;
    },
  };
}

export const defaultStore: SelfHelpStore = createStore();

/** For the case form route: link an attempt to the case that was just saved. */
export const linkAttemptToCase = (
  attemptId: string,
  principalId: string,
  caseId: string,
): Promise<boolean> => defaultStore.linkToCase(attemptId, principalId, caseId);
