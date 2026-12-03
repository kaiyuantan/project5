import pg from 'pg';
import { getConfig } from '../config/index.js';

let pool: pg.Pool | undefined;

/** One shared connection pool. Always use parameterised queries: `pool.query(sql, [values])`. */
export function getPool(): pg.Pool {
  pool ??= new pg.Pool({ connectionString: getConfig().DATABASE_URL, max: 10 });
  return pool;
}

export async function closePool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = undefined;
  }
}
