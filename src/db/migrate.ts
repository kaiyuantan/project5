import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { loadEnvFile } from '../config/load-env.js';
import { logger } from '../config/logger.js';

/** Migration files: `<UTC timestamp>_<task-id>_<name>.sql`, e.g. `20261203060000_0.4_extensions.sql`. */
const FILE_PATTERN = /^\d{14}_\d+\.\d+_[a-z0-9-]+\.sql$/;
const LOCK_ID = 727274; // arbitrary number: stops two migrate runs happening at once

export interface MigrateOptions {
  connectionString: string;
  dir?: string;
}

/**
 * Applies new migrations in file-name order, each in its own transaction.
 * Applied migrations are never edited: a changed file is an error, not a re-run.
 */
export async function migrate({
  connectionString,
  dir = join(process.cwd(), 'src/db/migrations'),
}: MigrateOptions): Promise<string[]> {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  for (const f of files) {
    if (!FILE_PATTERN.test(f)) throw new Error(`Bad migration file name: ${f}`);
  }

  const client = new pg.Client({ connectionString });
  await client.connect();
  const applied: string[] = [];
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_ID]);
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      id text PRIMARY KEY,
      checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    const rows = (
      await client.query<{ id: string; checksum: string }>(
        'SELECT id, checksum FROM schema_migrations',
      )
    ).rows;
    const done = new Map<string, string>(rows.map((r) => [r.id, r.checksum]));

    for (const file of files) {
      const sql = readFileSync(join(dir, file), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const previous = done.get(file);
      if (previous !== undefined) {
        if (previous !== checksum) {
          throw new Error(`Migration ${file} was edited after it was applied. Add a new one.`);
        }
        continue;
      }
      try {
        await client.query('BEGIN');
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (id, checksum) VALUES ($1, $2)', [
          file,
          checksum,
        ]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${file} failed: ${err instanceof Error ? err.message : err}`, {
          cause: err,
        });
      }
      applied.push(file);
      logger.info('migration applied', { file });
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_ID]).catch(() => undefined);
    await client.end();
  }
  return applied;
}

// Run directly with `npm run migrate`
// Compare resolved paths (Windows drive-letter case differs between shells).
const samePath = (a: string, b: string): boolean =>
  process.platform === 'win32'
    ? resolve(a).toLowerCase() === resolve(b).toLowerCase()
    : resolve(a) === resolve(b);

if (process.argv[1] && samePath(fileURLToPath(import.meta.url), process.argv[1])) {
  loadEnvFile();
  const url = process.env.DATABASE_URL;
  if (!url) {
    logger.error('DATABASE_URL is not set');
    process.exit(1);
  }
  migrate({ connectionString: url })
    .then((applied) => logger.info('migrations done', { applied: applied.length }))
    .catch((err: unknown) => {
      logger.error('migration failed', { error: err instanceof Error ? err.message : String(err) });
      process.exit(1);
    });
}
