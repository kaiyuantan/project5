import type pg from 'pg';
import { getPool } from '../db/client.js';
import { getPolicy } from './catalog.js';
import type { Policy } from './policy.js';
import { createPrincipal, type Principal } from './principal.js';

/** Anything that runs a parameterised query: the shared pool, a client, a transaction. */
export interface Queryable {
  query<R extends pg.QueryResultRow>(text: string, values?: unknown[]): Promise<pg.QueryResult<R>>;
}

export interface LoadPrincipalOptions {
  /** Defaults to the shared pool. */
  db?: Queryable;
  /** Defaults to the policy built from every module's permissions.ts. */
  policy?: Policy;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Row {
  id: string;
  type: string;
  display_name: string;
  active: boolean;
  disabled_at: Date | null;
  roles: string[];
}

/**
 * Loads a principal and resolves its roles (from `principal_roles`) into permissions.
 * Returns null when the id is malformed or unknown, or the principal is disabled
 * (`active = false` or `disabled_at` set). Call it on every request, so a disabled user or
 * a removed role takes effect at once; don't store the result in the session.
 */
export async function loadPrincipal(
  id: string,
  { db, policy }: LoadPrincipalOptions = {},
): Promise<Principal | null> {
  if (typeof id !== 'string' || !UUID.test(id)) return null;

  // Follow-up (not needed for the hackathon): this is one query per authenticated request,
  // on purpose, so disabling a user takes effect at once. Under load, add a per-request
  // memo or a short TTL cache here.
  const resolvedPolicy = policy ?? (await getPolicy());
  const { rows } = await (db ?? getPool()).query<Row>(
    `SELECT p.id, p.type, p.display_name, p.active, p.disabled_at,
            COALESCE(array_agg(pr.role_key) FILTER (WHERE pr.role_key IS NOT NULL), '{}') AS roles
       FROM principals p
       LEFT JOIN principal_roles pr ON pr.principal_id = p.id
      WHERE p.id = $1
      GROUP BY p.id`,
    [id],
  );
  const row = rows[0];
  if (!row) return null;

  return createPrincipal(
    {
      id: row.id,
      type: row.type,
      displayName: row.display_name,
      active: row.active === true && row.disabled_at === null,
      roles: row.roles,
    },
    resolvedPolicy,
  );
}
