/**
 * Admin dashboard figures. Aggregates only: every statement returns counts, durations or
 * dates, never case text, screenshots, reporter emails or reporter names. The only name that
 * appears is the display name of a staff member holding assigned cases (workload).
 * Table and column names are copied from docs/SCHEMA.md (2.1). Read-only, parameter-free SQL.
 */
import type { QueryResultRow } from 'pg';
import { getPool } from '../../db/client.js';

export interface DayCount {
  /** UTC calendar day, YYYY-MM-DD. */
  day: string;
  count: number;
}

export interface AssigneeLoad {
  name: string;
  open: number;
  resolved: number;
}

export interface DashboardData {
  generatedAt: Date;
  total: number;
  byStatus: { new: number; in_progress: number; resolved: number };
  /** Cases created in the last 7 days, and in the 7 days before that. */
  createdLast7: number;
  createdPrev7: number;
  /** Open cases (new or in progress) nobody has picked up. */
  unassignedOpen: number;
  /** Seconds between creation and resolution, over resolved cases; null if there are none. */
  medianResolveSeconds: number | null;
  averageResolveSeconds: number | null;
  /** Age in seconds of the oldest open case; null if nothing is open. */
  oldestOpenSeconds: number | null;
  /** Screening checks that passed, out of all checks (blocked submissions included). */
  screening: { checks: number; passed: number };
  /** The last 14 UTC days, oldest first, zero-filled. */
  perDay: DayCount[];
  /** Staff with at least one assigned case, busiest first. */
  workload: AssigneeLoad[];
}

export interface ReportQueries {
  dashboard(): Promise<DashboardData>;
}

const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

const SUMMARY_SQL = `
  SELECT now() AS generated_at,
         count(*)::int AS total,
         (count(*) FILTER (WHERE status = 'new'))::int AS n_new,
         (count(*) FILTER (WHERE status = 'in_progress'))::int AS n_in_progress,
         (count(*) FILTER (WHERE status = 'resolved'))::int AS n_resolved,
         (count(*) FILTER (WHERE created_at >= now() - interval '7 days'))::int AS created_last7,
         (count(*) FILTER (WHERE created_at >= now() - interval '14 days'
                             AND created_at <  now() - interval '7 days'))::int AS created_prev7,
         (count(*) FILTER (WHERE status <> 'resolved' AND assigned_to IS NULL))::int AS unassigned_open,
         extract(epoch FROM avg(resolved_at - created_at)
                   FILTER (WHERE status = 'resolved' AND resolved_at IS NOT NULL))::float8 AS avg_secs,
         extract(epoch FROM percentile_cont(0.5) WITHIN GROUP (ORDER BY resolved_at - created_at)
                   FILTER (WHERE status = 'resolved' AND resolved_at IS NOT NULL))::float8 AS median_secs,
         extract(epoch FROM now() - min(created_at)
                   FILTER (WHERE status <> 'resolved'))::float8 AS oldest_open_secs
    FROM cases`;

// Integer series, not a date series: no time zone surprises. Days are UTC calendar days.
const PER_DAY_SQL = `
  WITH today AS (SELECT (now() AT TIME ZONE 'UTC')::date AS d)
  SELECT to_char(today.d - g.n, 'YYYY-MM-DD') AS day,
         (SELECT count(*)::int FROM cases c
           WHERE (c.created_at AT TIME ZONE 'UTC')::date = today.d - g.n) AS n
    FROM today, generate_series(0, 13) AS g(n)
   ORDER BY today.d - g.n`;

const SCREENING_SQL = `
  SELECT count(*)::int AS checks,
         (count(*) FILTER (WHERE complete))::int AS passed
    FROM screening_results`;

const WORKLOAD_SQL = `
  SELECT p.display_name AS name,
         (count(*) FILTER (WHERE c.status <> 'resolved'))::int AS open,
         (count(*) FILTER (WHERE c.status = 'resolved'))::int AS resolved
    FROM cases c
    JOIN principals p ON p.id = c.assigned_to
   GROUP BY p.id, p.display_name
   ORDER BY open DESC, resolved DESC, p.display_name
   LIMIT 20`;

type Db = { query: (sql: string) => Promise<{ rows: QueryResultRow[] }> };

export function createReportQueries(db: () => Db = getPool): ReportQueries {
  return {
    async dashboard() {
      const [summary, perDay, screening, workload] = await Promise.all([
        db().query(SUMMARY_SQL),
        db().query(PER_DAY_SQL),
        db().query(SCREENING_SQL),
        db().query(WORKLOAD_SQL),
      ]);
      const s = summary.rows[0] ?? {};
      const sc = screening.rows[0] ?? {};
      return {
        generatedAt: s.generated_at instanceof Date ? s.generated_at : new Date(),
        total: num(s.total),
        byStatus: {
          new: num(s.n_new),
          in_progress: num(s.n_in_progress),
          resolved: num(s.n_resolved),
        },
        createdLast7: num(s.created_last7),
        createdPrev7: num(s.created_prev7),
        unassignedOpen: num(s.unassigned_open),
        medianResolveSeconds: numOrNull(s.median_secs),
        averageResolveSeconds: numOrNull(s.avg_secs),
        oldestOpenSeconds: numOrNull(s.oldest_open_secs),
        screening: { checks: num(sc.checks), passed: num(sc.passed) },
        perDay: perDay.rows.map((r) => ({ day: String(r.day), count: num(r.n) })),
        workload: workload.rows.map((r) => ({
          name: String(r.name),
          open: num(r.open),
          resolved: num(r.resolved),
        })),
      };
    },
  };
}

export const reportQueries = createReportQueries();
