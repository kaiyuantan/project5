import { getPool } from '../../db/client.js';
import { secureRouter } from '../../middleware/authz.js';
import { screenByRules, type ScreeningInput, type ScreeningResult } from './rules.js';

/**
 * The module loader mounts every module folder and needs a secure router. Screening has no
 * routes of its own: the case form calls it directly, so nothing here is reachable by URL.
 */
export const router = secureRouter();

export {
  screenByRules,
  SCREENING_ITEMS,
  type ScreeningInput,
  type ScreeningItem,
  type ScreeningResult,
} from './rules.js';

/** TODO(3.1/3.2): try the LLM first and fall back to the rules. Until then it is rules only. */
export type ScreeningMethod = 'rules' | 'llm';

export interface ScreeningOutcome extends ScreeningResult {
  method: ScreeningMethod;
  model: string | null;
}

export async function screenCase(input: ScreeningInput): Promise<ScreeningOutcome> {
  return { ...screenByRules(input), method: 'rules', model: null };
}

/** The part of pg's Pool that recording needs (lets tests pass a fake). */
export interface Queryable {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}

/**
 * One row per screening attempt (docs/SCHEMA.md `screening_results`). `caseId` is null when the
 * case was blocked and not saved. Parameterised SQL.
 */
export type ScreeningRecorder = (
  createdBy: string,
  outcome: ScreeningOutcome,
  caseId: string | null,
) => Promise<void>;

export function createScreeningRecorder(db: () => Queryable = getPool): ScreeningRecorder {
  return async (createdBy, outcome, caseId) => {
    await db().query(
      `INSERT INTO screening_results
         (case_id, created_by, complete, missing, follow_up_questions, method, model)
       VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7)`,
      [
        caseId,
        createdBy,
        outcome.complete,
        JSON.stringify(outcome.missing),
        JSON.stringify(outcome.follow_up_questions),
        outcome.method,
        outcome.model,
      ],
    );
  };
}

export const recordScreening: ScreeningRecorder = createScreeningRecorder();
