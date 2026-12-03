import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  handOff,
  overlaps,
  parseClaims,
  parseOwnership,
  parseTasks,
  planWave,
  type Manifest,
  type TaskInfo,
} from '../scripts/plan-wave.js';

const task = (id: string, lane: TaskInfo['lane'], done = false): TaskInfo => ({
  id,
  title: `task ${id}`,
  done,
  lane,
});
const manifest = (id: string, writes: string[], after: string[] = []): Manifest => ({
  id,
  writes,
  after,
  afterAll: false,
});
const ids = (p: ReturnType<typeof planWave>) => p.wave.map((w) => w.id);
const reason = (p: ReturnType<typeof planWave>, id: string) =>
  p.skipped.find((s) => s.id === id)?.reason ?? '';

describe('overlaps', () => {
  it('treats a folder and a file inside it as the same place', () => {
    expect(overlaps('src/modules/cases/', 'src/modules/cases/routes.ts')).toBe(true);
    expect(overlaps('src/auth', 'src/auth/')).toBe(true);
    expect(overlaps('src/auth', 'src/authz/x.ts')).toBe(false);
  });
});

describe('planWave', () => {
  const base = {
    tasks: [task('1.1', 'A'), task('1.2', 'A'), task('2.1', 'B'), task('2.2', 'B')],
    manifests: [
      manifest('1.1', ['src/db/migrations/a_1.1.sql']),
      manifest('1.2', ['src/db/seeds/auth.ts'], ['1.1']),
      manifest('2.1', ['src/db/migrations/b_2.1.sql']),
      manifest('2.2', ['src/modules/cases/'], ['2.1']),
    ],
    claims: [],
    max: 3,
  };

  it('only picks tasks from the person lane whose dependencies are done', () => {
    const p = planWave({ ...base, person: 'A' });
    expect(ids(p)).toEqual(['1.1']);
    expect(reason(p, '1.2')).toMatch(/waiting for 1\.1/);
  });

  it('unlocks the next task once its dependency is ticked', () => {
    const tasks = base.tasks.map((t) => (t.id === '1.1' ? { ...t, done: true } : t));
    expect(ids(planWave({ ...base, tasks, person: 'A' }))).toEqual(['1.2']);
  });

  it('honours --assume-done', () => {
    expect(ids(planWave({ ...base, person: 'A', assumeDone: ['1.1'] }))).toEqual(
      ['1.1', '1.2'].slice(1),
    );
  });

  it('refuses a task whose files the other person already holds', () => {
    const claims = [{ task: '9.9', person: 'A', path: 'src/modules/cases/routes.ts' }];
    const p = planWave({ ...base, claims, person: 'B', assumeDone: ['2.1'] });
    expect(ids(p)).toEqual([]);
    expect(reason(p, '2.2')).toMatch(/held by task 9\.9 \(A\)/);
  });

  it('does not put two tasks that share files into the same wave', () => {
    const tasks = [task('3.1', 'B'), task('3.2', 'B')];
    const manifests = [
      manifest('3.1', ['src/modules/screening/']),
      manifest('3.2', ['src/modules/screening/llm.ts']),
    ];
    const p = planWave({ tasks, manifests, claims: [], person: 'B', max: 3 });
    expect(ids(p)).toEqual(['3.1']);
    expect(reason(p, '3.2')).toMatch(/shares files with task 3\.1/);
  });

  it('caps the wave size', () => {
    const tasks = ['4.1', '4.2', '4.3'].map((id) => task(id, 'B'));
    const manifests = ['4.1', '4.2', '4.3'].map((id) => manifest(id, [`src/x/${id}.ts`]));
    const p = planWave({ tasks, manifests, claims: [], person: 'B', max: 2 });
    expect(ids(p)).toEqual(['4.1', '4.2']);
    expect(reason(p, '4.3')).toMatch(/full/);
  });

  it('skips tasks with no write set and tasks that need both people', () => {
    const tasks = [task('0.1', 'Both'), task('5.5', 'B')];
    const p = planWave({ tasks, manifests: [], claims: [], person: 'B', max: 3 });
    expect(ids(p)).toEqual([]);
    expect(reason(p, '0.1')).toMatch(/both people/);
    expect(reason(p, '5.5')).toMatch(/no write set/);
  });

  it('does not re-assign a task that is already claimed', () => {
    const claims = [{ task: '1.1', person: 'A', path: 'src/db/migrations/a_1.1.sql' }];
    expect(reason(planWave({ ...base, claims, person: 'A' }), '1.1')).toMatch(/already claimed/);
  });
});

describe('parsers', () => {
  it('reads lanes, overrides and done flags from TASKS.md', () => {
    const md = [
      '## Phase 4: RAG (B, with A on permissions)',
      '- [x] 4.1 Decide the provider',
      '- [ ] 4.6 (A) Permission tests',
      '## Later',
      '- [ ] L.1 Service account',
    ].join('\n');
    const t = parseTasks(md);
    expect(t.find((x) => x.id === '4.1')).toMatchObject({ lane: 'B', done: true });
    expect(t.find((x) => x.id === '4.6')).toMatchObject({ lane: 'A', title: 'Permission tests' });
  });

  it('reads write sets and ignores append-only entries', () => {
    const md = [
      '| Task | Writes | After |',
      '|---|---|---|',
      '| 1.2 seed | `src/db/seeds/auth.ts`, `.env.example` (append) | 1.1 |',
    ].join('\n');
    expect(parseOwnership(md)).toEqual([
      { id: '1.2', writes: ['src/db/seeds/auth.ts'], after: ['1.1'], afterAll: false },
    ]);
  });

  it('reads the claim list', () => {
    const out =
      'TASK PERSON PATH SINCE\n2.2      A       src/modules/cases   2026-12-03T04:24:04Z\n';
    expect(parseClaims(out)).toEqual([{ task: '2.2', person: 'A', path: 'src/modules/cases' }]);
    expect(parseClaims('no active claims')).toEqual([]);
  });

  it('can read the real docs and finds a write set for the main tasks', () => {
    const manifests = parseOwnership(readFileSync('docs/OWNERSHIP.md', 'utf8'));
    const tasks = parseTasks(readFileSync('docs/TASKS.md', 'utf8'));
    expect(tasks.length).toBeGreaterThan(30);
    for (const id of ['1.3', '2.2', '3.2', '4.4']) {
      expect(manifests.find((m) => m.id === id)?.writes.length).toBeGreaterThan(0);
    }
  });
});

describe('"after all" tasks', () => {
  it('ignore tasks that are not in the build, and wait for ones that are', () => {
    const tasks = [task('1.1', 'A'), task('7.1', 'A'), task('9.1', '?')];
    const manifests: Manifest[] = [
      manifest('1.1', ['src/a.ts']),
      { id: '7.1', writes: ['tests/security/'], after: [], afterAll: true },
    ];
    const waiting = planWave({ tasks, manifests, claims: [], person: 'A', max: 3 });
    expect(reason(waiting, '7.1')).toMatch(/waiting for 1\.1/);
    const ready = planWave({
      tasks: tasks.map((t) => (t.id === '1.1' ? { ...t, done: true } : t)),
      manifests,
      claims: [],
      person: 'A',
      max: 3,
    });
    expect(ids(ready)).toEqual(['7.1']);
  });

  it('lets a single task be marked Both', () => {
    const t = parseTasks('## Phase 7 (A, then Both)\n- [ ] 7.5 (Both) README');
    expect(t[0]).toMatchObject({ lane: 'Both', title: 'README' });
  });
});

describe('handOff', () => {
  it('quotes paths so the shell cannot expand wildcards', () => {
    const text = handOff(
      { id: '2.1', title: 'Tables: cases', writes: ['src/db/migrations/*_2.1_*.sql'] },
      'B',
    );
    expect(text).toContain(
      "scripts/worktree.sh create 2.1 tables-cases B 'src/db/migrations/*_2.1_*.sql'",
    );
  });
});
