/**
 * Task 2.5: reading cases for the list and detail pages, and changing their status.
 * Table and column names are copied from docs/SCHEMA.md (2.1). Every statement is
 * parameterised. Route tests swap `CaseQueries` for a fake, so they need no database.
 */
import type { QueryResult, QueryResultRow } from 'pg';
import { getPool } from '../../db/client.js';

export const CASE_STATUSES = ['new', 'in_progress', 'resolved'] as const;
export type CaseStatus = (typeof CASE_STATUSES)[number];

export function isCaseStatus(value: unknown): value is CaseStatus {
  return typeof value === 'string' && (CASE_STATUSES as readonly string[]).includes(value);
}

/** Most rows one list page shows. The counts above the list are always the full totals. */
export const LIST_LIMIT = 200;

export interface CaseSummary {
  id: string;
  problem: string;
  status: CaseStatus;
  createdAt: Date;
  /** principals.display_name of the person who logged it, and of the assignee if any. */
  createdByName: string;
  assignedToName: string | null;
}

export interface CaseListResult {
  rows: CaseSummary[];
  /** Cases per status for the same scope (own cases, or all), ignoring the status filter. */
  counts: Record<CaseStatus, number>;
}

export interface CaseAttachmentRef {
  id: string;
  originalName: string;
}

export interface CaseDetail {
  id: string;
  createdBy: string;
  createdByName: string;
  assignedTo: string | null;
  assignedToName: string | null;
  problem: string;
  recentEvents: string;
  whatWasTried: string;
  status: CaseStatus;
  resolution: string | null;
  createdAt: Date;
  updatedAt: Date;
  resolvedAt: Date | null;
  attachments: CaseAttachmentRef[];
}

export interface StatusChange {
  caseId: string;
  status: CaseStatus;
  /** Required (already checked) when status is 'resolved'. Null leaves the stored text alone. */
  resolution: string | null;
  /** Set when "assign to me" was ticked. Null leaves assigned_to alone. */
  assignTo: string | null;
}

export interface CaseQueries {
  /** `createdBy` limits the list to one person's cases (Level 1). Omit for every case. */
  list(options: { createdBy?: string; status?: CaseStatus }): Promise<CaseListResult>;
  get(caseId: string): Promise<CaseDetail | null>;
  /** False when there is no such case. */
  changeStatus(change: StatusChange): Promise<boolean>;
}

export interface Queryable {
  query<R extends QueryResultRow>(text: string, values: unknown[]): Promise<QueryResult<R>>;
}

export function createCaseQueries(db: () => Queryable): CaseQueries {
  return {
    async list({ createdBy, status }) {
      const owner = createdBy ?? null;
      const counted = await db().query<{ status: CaseStatus; n: number }>(
        `SELECT status, count(*)::int AS n
           FROM cases
          WHERE ($1::uuid IS NULL OR created_by = $1)
          GROUP BY status`,
        [owner],
      );
      const counts: Record<CaseStatus, number> = { new: 0, in_progress: 0, resolved: 0 };
      for (const row of counted.rows) if (isCaseStatus(row.status)) counts[row.status] = row.n;

      const listed = await db().query<{
        id: string;
        problem: string;
        status: CaseStatus;
        created_at: Date;
        created_by_name: string;
        assigned_to_name: string | null;
      }>(
        `SELECT c.id, c.problem, c.status, c.created_at,
                cp.display_name AS created_by_name, ap.display_name AS assigned_to_name
           FROM cases c
           JOIN principals cp ON cp.id = c.created_by
           LEFT JOIN principals ap ON ap.id = c.assigned_to
          WHERE ($1::uuid IS NULL OR c.created_by = $1)
            AND ($2::text IS NULL OR c.status = $2)
          ORDER BY c.created_at DESC, c.id DESC
          LIMIT $3`,
        [owner, status ?? null, LIST_LIMIT],
      );
      return {
        counts,
        rows: listed.rows.map((r) => ({
          id: r.id,
          problem: r.problem,
          status: r.status,
          createdAt: r.created_at,
          createdByName: r.created_by_name,
          assignedToName: r.assigned_to_name,
        })),
      };
    },

    async get(caseId) {
      const found = await db().query<{
        id: string;
        created_by: string;
        created_by_name: string;
        assigned_to: string | null;
        assigned_to_name: string | null;
        problem: string;
        recent_events: string;
        what_was_tried: string;
        status: CaseStatus;
        resolution: string | null;
        created_at: Date;
        updated_at: Date;
        resolved_at: Date | null;
      }>(
        `SELECT c.id, c.created_by, cp.display_name AS created_by_name,
                c.assigned_to, ap.display_name AS assigned_to_name,
                c.problem, c.recent_events, c.what_was_tried, c.status, c.resolution,
                c.created_at, c.updated_at, c.resolved_at
           FROM cases c
           JOIN principals cp ON cp.id = c.created_by
           LEFT JOIN principals ap ON ap.id = c.assigned_to
          WHERE c.id = $1`,
        [caseId],
      );
      const c = found.rows[0];
      if (!c) return null;
      const files = await db().query<{ id: string; original_name: string }>(
        `SELECT id, original_name FROM attachments WHERE case_id = $1 ORDER BY created_at, id`,
        [caseId],
      );
      return {
        id: c.id,
        createdBy: c.created_by,
        createdByName: c.created_by_name,
        assignedTo: c.assigned_to,
        assignedToName: c.assigned_to_name,
        problem: c.problem,
        recentEvents: c.recent_events,
        whatWasTried: c.what_was_tried,
        status: c.status,
        resolution: c.resolution,
        createdAt: c.created_at,
        updatedAt: c.updated_at,
        resolvedAt: c.resolved_at,
        attachments: files.rows.map((f) => ({ id: f.id, originalName: f.original_name })),
      };
    },

    async changeStatus({ caseId, status, resolution, assignTo }) {
      const result = await db().query(
        `UPDATE cases
            SET status      = $2,
                resolution  = COALESCE($3, resolution),
                assigned_to = COALESCE($4::uuid, assigned_to),
                resolved_at = CASE WHEN $2 = 'resolved' THEN COALESCE(resolved_at, now()) ELSE NULL END,
                updated_at  = now()
          WHERE id = $1`,
        [caseId, status, resolution, assignTo],
      );
      return (result.rowCount ?? 0) > 0;
    },
  };
}

export const caseQueries: CaseQueries = createCaseQueries(getPool);
