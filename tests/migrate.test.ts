import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../src/db/migrate.js';

// Needs a throwaway database: set TEST_DATABASE_URL to run, otherwise these are skipped.
const url = process.env.TEST_DATABASE_URL;
const run = url ? describe : describe.skip;

run('migrate', () => {
  const dir = mkdtempSync(join(tmpdir(), 'migrations-'));
  const file = '20261203060001_9.9_widgets.sql';

  beforeAll(async () => {
    const c = new pg.Client({ connectionString: url });
    await c.connect();
    await c.query('DROP TABLE IF EXISTS schema_migrations, widgets');
    await c.end();
    writeFileSync(join(dir, file), 'CREATE TABLE widgets (id int PRIMARY KEY);');
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('applies a migration once and skips it next time', async () => {
    expect(await migrate({ connectionString: url!, dir })).toEqual([file]);
    expect(await migrate({ connectionString: url!, dir })).toEqual([]);
  });

  it('refuses to run when an applied migration was edited', async () => {
    writeFileSync(join(dir, file), 'CREATE TABLE widgets (id int PRIMARY KEY, extra int);');
    await expect(migrate({ connectionString: url!, dir })).rejects.toThrow(/edited/);
  });

  it('rejects badly named files', async () => {
    writeFileSync(join(dir, 'oops.sql'), 'SELECT 1;');
    await expect(migrate({ connectionString: url!, dir })).rejects.toThrow(/Bad migration file/);
    rmSync(join(dir, 'oops.sql'));
  });
});
