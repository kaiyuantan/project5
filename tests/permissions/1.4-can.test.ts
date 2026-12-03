import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../src/db/migrate.js';
import { loadModulePermissions } from '../../src/permissions/catalog.js';
import { can, loadPrincipal, type Principal } from '../../src/permissions/index.js';
import {
  buildPolicy,
  ROLE_KEYS,
  type PermissionDefinition,
  type RoleKey,
} from '../../src/permissions/policy.js';
import { createPrincipal } from '../../src/permissions/principal.js';

/** The "Roles and permissions" table in docs/SCHEMA.md, read from the doc itself. */
function schemaMatrix(): { roles: string[]; permissions: PermissionDefinition[] } {
  const lines = readFileSync(join(process.cwd(), 'docs/SCHEMA.md'), 'utf8').split(/\r?\n/);
  const start = lines.findIndex((l) => l.startsWith('| Permission |'));
  if (start < 0) throw new Error('permission table not found in docs/SCHEMA.md');
  const cells = (line: string) =>
    line
      .split('|')
      .slice(1, -1)
      .map((c) => c.trim());

  const roles = cells(lines[start]!).slice(2);
  const permissions: PermissionDefinition[] = [];
  for (const line of lines.slice(start + 2)) {
    if (!line.startsWith('|')) break;
    const [key, description, ...grants] = cells(line);
    permissions.push({
      key: key!.replace(/`/g, ''),
      description: description!,
      grantedTo: roles.filter((_, i) => grants[i] === 'yes') as RoleKey[],
    });
  }
  return { roles, permissions };
}

const schema = schemaMatrix();
const policy = buildPolicy(schema.permissions);

function principal(roles: string[], active = true): Principal | null {
  return createPrincipal(
    { id: '00000000-0000-4000-8000-000000000001', type: 'user', displayName: 'T', active, roles },
    policy,
  );
}

describe('1.4 docs/SCHEMA.md permission table', () => {
  it('parses: the role columns are the role keys, and the known permissions are there', () => {
    expect(schema.roles).toEqual([...ROLE_KEYS]);
    expect(schema.permissions.map((p) => p.key)).toEqual(
      expect.arrayContaining([
        'case:create',
        'case:read:own',
        'case:read:all',
        'case:update:status',
        'suggestion:read',
        'suggestion:rate',
        'user:manage',
      ]),
    );
  });
});

describe('1.4 can(): every role against every permission in docs/SCHEMA.md', () => {
  for (const role of ROLE_KEYS) {
    for (const { key, grantedTo } of schema.permissions) {
      const expected = grantedTo.includes(role);
      it(`${role} ${expected ? 'can' : 'cannot'} ${key}`, () => {
        expect(can(principal([role]), key)).toBe(expected);
      });
    }
  }

  it('level1 can only touch its own cases, never all cases or suggestions', () => {
    const l1 = principal(['level1']);
    expect(can(l1, 'case:read:own')).toBe(true);
    expect(can(l1, 'case:read:all')).toBe(false);
    expect(can(l1, 'suggestion:read')).toBe(false);
  });

  it('a principal with several roles gets the union of their permissions', () => {
    const both = principal(['level1', 'level2']);
    expect(can(both, 'case:create')).toBe(true);
    expect(can(both, 'case:read:all')).toBe(true);
    expect(can(both, 'user:manage')).toBe(false);
  });
});

describe('1.4 can(): deny by default', () => {
  const everyone = principal(['level1', 'level2', 'admin']);

  it('denies a permission nobody declared, even to a principal holding every role', () => {
    for (const unknown of [
      'case:delete',
      'case:read',
      'CASE:READ:ALL',
      'case:read:all ',
      '*',
      '',
    ]) {
      expect(can(everyone, unknown)).toBe(false);
    }
  });

  it('denies when there is no principal', () => {
    expect(can(null, 'case:create')).toBe(false);
    expect(can(undefined, 'case:create')).toBe(false);
  });

  it('denies a disabled principal: it does not exist as a principal at all', () => {
    expect(principal(['level2'], false)).toBeNull();
    expect(can(principal(['level2'], false), 'case:read:all')).toBe(false);
  });

  it('denies a principal with no roles, or only roles the code does not know', () => {
    for (const key of policy.declared) {
      expect(can(principal([]), key)).toBe(false);
      expect(can(principal(['superuser', 'Level2']), key)).toBe(false);
    }
  });

  it('denies a hand-made principal object that did not come from the loader', () => {
    const forged = { id: 'x', type: 'user', displayName: 'x' } as const satisfies Principal;
    expect(can(forged, 'case:read:all')).toBe(false);
  });

  it('denies an unknown principal type', () => {
    const robot = createPrincipal(
      { id: 'x', type: 'robot', displayName: 'x', active: true, roles: ['level2'] },
      policy,
    );
    expect(robot).toBeNull();
  });

  it('exposes no role names on the principal', () => {
    expect(Object.keys(principal(['level2'])!).sort()).toEqual(['displayName', 'id', 'type']);
    expect(Object.isFrozen(principal(['level2']))).toBe(true);
  });
});

describe('1.4 buildPolicy(): malformed permission files fail closed', () => {
  const ok = { key: 'case:create', description: 'Submit a case', grantedTo: ['level1'] as const };

  it.each([
    ['a duplicate key', [ok, ok]],
    ['an unknown role', [{ ...ok, grantedTo: ['superuser'] }]],
    ['a bad key', [{ ...ok, key: 'Case Create' }]],
    ['a one-part key', [{ ...ok, key: 'case' }]],
    ['no description', [{ ...ok, description: ' ' }]],
    ['no grantedTo', [{ key: ok.key, description: ok.description }]],
  ])('rejects %s', (_name, defs) => {
    expect(() => buildPolicy(defs as unknown as PermissionDefinition[])).toThrow();
  });

  it('accepts a permission granted to nobody', () => {
    const p = buildPolicy([{ ...ok, grantedTo: [] }]);
    expect(p.declared.has('case:create')).toBe(true);
    expect(p.grantsFor([...ROLE_KEYS]).size).toBe(0);
  });
});

describe('1.4 module permission files agree with docs/SCHEMA.md', () => {
  // Modules add src/modules/<module>/permissions.ts as they are built (cases in 2.2, rag in 4.5...).
  it('declares only permissions from the table, granted exactly as the table says', async () => {
    const declared = await loadModulePermissions();
    const real = buildPolicy(declared); // also rejects duplicates across modules
    const bySchema = new Map(schema.permissions.map((p) => [p.key, p]));

    for (const def of declared) {
      const row = bySchema.get(def.key);
      expect(row, `${def.key} is not in docs/SCHEMA.md`).toBeDefined();
      expect([...def.grantedTo].sort()).toEqual([...row!.grantedTo].sort());
    }
    // Anything not declared yet is denied to every role.
    for (const row of schema.permissions) {
      if (real.declared.has(row.key)) continue;
      expect(real.grantsFor([...ROLE_KEYS]).has(row.key)).toBe(false);
    }
  });
});

describe('1.4 loadModulePermissions(): gathers every module permissions file', () => {
  let dir: string;
  const write = (module: string, body: string) => {
    mkdirSync(join(dir, module), { recursive: true });
    writeFileSync(join(dir, module, 'permissions.ts'), body);
  };

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'triago-1.4-'));
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('collects each module file in folder order and skips folders without one', async () => {
    write(
      'cases',
      `export const permissions = [{ key: 'case:create', description: 'd', grantedTo: ['level1'] }];`,
    );
    write(
      'rag',
      `export const permissions = [{ key: 'suggestion:read', description: 'd', grantedTo: ['level2'] }];`,
    );
    mkdirSync(join(dir, 'empty'));
    const defs = await loadModulePermissions(dir);
    expect(defs.map((d) => d.key)).toEqual(['case:create', 'suggestion:read']);
    expect(buildPolicy(defs).grantsFor(['level2'])).toEqual(new Set(['suggestion:read']));
  });

  it('fails when a module file has no permissions array', async () => {
    write('broken', `export const perms = [];`);
    await expect(loadModulePermissions(dir)).rejects.toThrow(/"broken"/);
  });
});

// Needs a throwaway database: set TEST_DATABASE_URL to run, otherwise these are skipped.
const base = process.env.TEST_DATABASE_URL;
const run = base ? describe : describe.skip;
const SCHEMA = 'test_1_4_permissions';

function inSchema(url: string): string {
  const u = new URL(url);
  u.searchParams.set('options', `-c search_path=${SCHEMA},public`);
  return u.toString();
}

run('1.4 loadPrincipal (database)', () => {
  const url = base ? inSchema(base) : '';
  let db: pg.Client;

  async function newPrincipal(roles: string[], extra = ''): Promise<string> {
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO principals (type, display_name) VALUES ('user', 'Test') RETURNING id`,
    );
    const id = rows[0]!.id;
    for (const role of roles) {
      await db.query('INSERT INTO principal_roles (principal_id, role_key) VALUES ($1, $2)', [
        id,
        role,
      ]);
    }
    if (extra) await db.query(`UPDATE principals SET ${extra} WHERE id = $1`, [id]);
    return id;
  }
  const load = (id: string) => loadPrincipal(id, { db, policy });

  beforeAll(async () => {
    db = new pg.Client({ connectionString: url });
    await db.connect();
    await db.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await db.query(`CREATE SCHEMA ${SCHEMA}`);
    await migrate({ connectionString: url });
  });
  afterAll(async () => {
    await db.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await db.end();
  });

  it('the roles table holds exactly the role keys the code knows', async () => {
    const { rows } = await db.query<{ key: string }>('SELECT key FROM roles ORDER BY key');
    expect(rows.map((r) => r.key)).toEqual([...ROLE_KEYS].sort());
  });

  it('resolves roles from principal_roles into permissions, for every role', async () => {
    for (const role of ROLE_KEYS) {
      const p = await load(await newPrincipal([role]));
      expect(p).not.toBeNull();
      for (const { key, grantedTo } of schema.permissions) {
        expect(can(p, key), `${role} ${key}`).toBe(grantedTo.includes(role));
      }
    }
  });

  it('returns the principal fields, and the union of several roles', async () => {
    const id = await newPrincipal(['level1', 'level2']);
    const p = await load(id);
    expect(p).toEqual({ id, type: 'user', displayName: 'Test' });
    expect(can(p, 'case:create')).toBe(true);
    expect(can(p, 'case:read:all')).toBe(true);
  });

  it('a principal with no roles loads but can do nothing', async () => {
    const p = await load(await newPrincipal([]));
    expect(p).not.toBeNull();
    for (const { key } of schema.permissions) expect(can(p, key)).toBe(false);
  });

  it('returns null for a disabled principal (active = false or disabled_at set)', async () => {
    expect(await load(await newPrincipal(['level2'], 'active = false'))).toBeNull();
    expect(await load(await newPrincipal(['level2'], 'disabled_at = now()'))).toBeNull();
  });

  it('returns null for an unknown or malformed id without a database error', async () => {
    expect(await load('00000000-0000-4000-8000-000000000000')).toBeNull();
    expect(await load('not-a-uuid')).toBeNull();
    expect(await load("' OR 1=1 --")).toBeNull();
  });
});
