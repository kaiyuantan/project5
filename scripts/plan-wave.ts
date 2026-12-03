/**
 * Picks the next batch ("wave") of tasks that can run in parallel without editing the same files.
 * Reads docs/TASKS.md (done and lane), docs/OWNERSHIP.md (write sets and dependencies) and the
 * live claims on the `claims` branch. See docs/WORKFLOW.md and .claude/skills/assign-wave.
 *
 *   npm run plan-wave -- --person A [--max 3] [--assume-done 0.3,0.4] [--no-claims]
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export type Lane = 'A' | 'B' | 'Both' | '?';
export interface TaskInfo {
  id: string;
  title: string;
  done: boolean;
  lane: Lane;
}
export interface Manifest {
  id: string;
  writes: string[];
  after: string[];
  afterAll: boolean;
}
export interface Claim {
  task: string;
  person: string;
  path: string;
}
export interface WaveEntry {
  id: string;
  title: string;
  writes: string[];
}
export interface Plan {
  wave: WaveEntry[];
  skipped: { id: string; reason: string }[];
}
export interface PlanInput {
  tasks: TaskInfo[];
  manifests: Manifest[];
  claims: Claim[];
  person: 'A' | 'B';
  max: number;
  assumeDone?: string[];
}

const ID = /^(\d+|L)\.\d+/;

/** Two paths overlap if they are equal or one is a folder containing the other. */
export function overlaps(a: string, b: string): boolean {
  const x = a.replace(/\/$/, '');
  const y = b.replace(/\/$/, '');
  return x === y || x.startsWith(`${y}/`) || y.startsWith(`${x}/`);
}

export function parseTasks(md: string): TaskInfo[] {
  const tasks: TaskInfo[] = [];
  let phaseLane: Lane = '?';
  for (const line of md.split('\n')) {
    if (line.startsWith('## ')) {
      const m = /\((A|B|Both)\b/.exec(line);
      phaseLane = (m?.[1] as Lane | undefined) ?? '?';
      continue;
    }
    const t = /^- \[( |x)\] (\d+\.\d+|L\.\d+)\s+(.*)$/.exec(line);
    if (!t) continue;
    let title = t[3] ?? '';
    let lane = phaseLane;
    const override = /^\((A|B|Both)\)\s*/.exec(title);
    if (override) {
      lane = override[1] as Lane;
      title = title.slice(override[0].length);
    }
    tasks.push({ id: t[2] ?? '', title, done: t[1] === 'x', lane });
  }
  return tasks;
}

/** Reads every table in OWNERSHIP.md that has a "Writes" column. Paths marked "(append)" are ignored. */
export function parseOwnership(md: string): Manifest[] {
  const out: Manifest[] = [];
  const lines = md.split('\n');
  const cells = (l: string) =>
    l
      .split('|')
      .slice(1, -1)
      .map((c) => c.trim());
  for (let i = 0; i < lines.length - 1; i++) {
    const head = lines[i] ?? '';
    if (!head.startsWith('|') || !/^\|[\s:|-]+\|$/.test(lines[i + 1] ?? '')) continue;
    const names = cells(head).map((c) => c.toLowerCase());
    const col = (n: string) => names.findIndex((x) => x === n);
    const [cTask, cWrites, cAfter] = [col('task'), col('writes'), col('after')];
    if (cTask < 0 || cWrites < 0) continue;
    for (let j = i + 2; j < lines.length && (lines[j] ?? '').startsWith('|'); j++) {
      const row = cells(lines[j] ?? '');
      const id = ID.exec(row[cTask] ?? '')?.[0];
      if (!id) continue;
      const writes: string[] = [];
      for (const m of (row[cWrites] ?? '').matchAll(/`([^`]+)`(\s*\(append\))?/g)) {
        if (!m[2] && m[1]) writes.push(m[1]);
      }
      const afterText = (cAfter >= 0 ? row[cAfter] : '') ?? '';
      out.push({
        id,
        writes,
        after: afterText.match(/\d+\.\d+/g) ?? [],
        afterAll: /\ball\b/i.test(afterText),
      });
    }
  }
  return out;
}

/** Parses the table printed by `scripts/claim.sh list`. */
export function parseClaims(text: string): Claim[] {
  return text
    .split('\n')
    .map((l) => l.trim().split(/\s+/))
    .filter((p) => p.length >= 3 && /^\d+\.\d+$|^L\.\d+$/.test(p[0] ?? ''))
    .map((p) => ({ task: p[0] ?? '', person: p[1] ?? '', path: p[2] ?? '' }));
}

const num = (id: string) => id.split('.').map(Number);
const byId = (a: string, b: string) => {
  const [a1 = 0, a2 = 0] = num(a);
  const [b1 = 0, b2 = 0] = num(b);
  return a1 - b1 || a2 - b2;
};

export function planWave(input: PlanInput): Plan {
  const { tasks, manifests, claims, person, max } = input;
  const done = new Set(tasks.filter((t) => t.done).map((t) => t.id));
  for (const id of input.assumeDone ?? []) done.add(id);
  const manifestOf = new Map(manifests.map((m) => [m.id, m]));
  const plan: Plan = { wave: [], skipped: [] };
  const skip = (id: string, reason: string) => plan.skipped.push({ id, reason });

  for (const task of [...tasks].sort((a, b) => byId(a.id, b.id))) {
    if (done.has(task.id) || task.id.startsWith('L.')) continue;
    if (task.lane === 'Both') {
      skip(task.id, 'needs both people (a decision), not an agent task');
      continue;
    }
    if (task.lane !== person) continue; // the other person's lane
    const m = manifestOf.get(task.id);
    if (!m || m.writes.length === 0) {
      skip(task.id, 'no write set in docs/OWNERSHIP.md: add one before assigning it');
      continue;
    }
    const held = claims.find((c) => c.task === task.id);
    if (held) {
      skip(task.id, `already claimed by ${held.person}`);
      continue;
    }
    const waiting = m.afterAll
      ? tasks.filter(
          (t) => t.id !== task.id && t.lane !== '?' && !t.id.startsWith('7.') && !done.has(t.id),
        )
      : m.after.filter((a) => !done.has(a)).map((id) => ({ id }));
    if (waiting.length > 0) {
      skip(task.id, `waiting for ${waiting.map((w) => w.id).join(', ')}`);
      continue;
    }
    const blocker =
      claims
        .filter((c) => c.task !== task.id)
        .find((c) => m.writes.some((w) => overlaps(w, c.path))) ?? undefined;
    if (blocker) {
      skip(task.id, `files held by task ${blocker.task} (${blocker.person}): ${blocker.path}`);
      continue;
    }
    const clash = plan.wave.find((w) => w.writes.some((x) => m.writes.some((y) => overlaps(x, y))));
    if (clash) {
      skip(task.id, `shares files with task ${clash.id} in this wave: run it in a later wave`);
      continue;
    }
    if (plan.wave.length >= max) {
      skip(task.id, `wave is full (${max})`);
      continue;
    }
    plan.wave.push({ id: task.id, title: task.title, writes: m.writes });
  }
  return plan;
}

export function handOff(e: WaveEntry, person: string): string {
  const slug = e.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 24)
    .replace(/-$/g, '');
  return [
    `Task ${e.id}: ${e.title}   You are person ${person}'s agent.`,
    'Read: CLAUDE.md, docs/PLAN.md, docs/OWNERSHIP.md, docs/WORKFLOW.md.',
    `Done when: the task's done condition in docs/TASKS.md is met and its tests pass.`,
    `Files you may write (claim them): ${e.writes.join(', ')}`,
    `Create your worktree first: scripts/worktree.sh create ${e.id} ${slug} ${person} ${e.writes.map((w) => `'${w}'`).join(' ')}`,
    'Do not edit any other file. If you need one, stop and report it.',
    `Finish by: rebase on main, run npm run check, open a PR into main titled "${e.id}: ${e.title}".`,
  ].join('\n');
}

function main(): void {
  const args = process.argv.slice(2);
  const opt = (name: string) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const person = opt('person');
  if (person !== 'A' && person !== 'B') {
    console.error('usage: plan-wave --person A|B [--max 3] [--assume-done 0.3,0.4] [--no-claims]');
    process.exit(2);
  }
  let claims: Claim[] = [];
  if (!args.includes('--no-claims')) {
    try {
      claims = parseClaims(
        execFileSync('bash', ['scripts/claim.sh', 'list'], { encoding: 'utf8' }),
      );
    } catch {
      console.error(
        'Could not read claims. Fix that, or pass --no-claims if you are sure none exist.',
      );
      process.exit(1);
    }
  }
  const plan = planWave({
    tasks: parseTasks(readFileSync('docs/TASKS.md', 'utf8')),
    manifests: parseOwnership(readFileSync('docs/OWNERSHIP.md', 'utf8')),
    claims,
    person,
    max: Number(opt('max') ?? 3),
    assumeDone: opt('assume-done')?.split(',').filter(Boolean) ?? [],
  });
  console.log(
    `LIVE CLAIMS: ${claims.length ? [...new Set(claims.map((c) => c.task))].join(', ') : 'none'}\n`,
  );
  console.log(
    `WAVE FOR PERSON ${person} (${plan.wave.length} task${plan.wave.length === 1 ? '' : 's'})\n`,
  );
  for (const e of plan.wave) console.log(`${handOff(e, person)}\n`);
  if (plan.wave.length === 0) console.log('Nothing can start right now.\n');
  if (plan.skipped.length > 0) {
    console.log('NOT IN THIS WAVE');
    for (const s of plan.skipped) console.log(`  ${s.id}: ${s.reason}`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
