/**
 * Admin dashboard: known rows in, known figures out; only report:read (admin) may open it; the
 * page carries counts and never case text or reporter details. Black-box over HTTP against the
 * real app and a real Postgres schema, using the 1.8 harness.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeWithDb, startTestApp, type Reply, type TestApp } from '../security/1.8-harness.js';

const SECRET = {
  problem: 'ZEBRA-PROBLEM-TEXT printer on floor 3 is dead',
  recent: 'ZEBRA-RECENT-TEXT toner replaced',
  tried: 'ZEBRA-TRIED-TEXT power cycled',
  resolution: 'ZEBRA-RESOLUTION-TEXT replaced the fuser',
};

let t: TestApp;
let level2Name: string;

/** Reads the text of a figure card: its label (dt) then its value (dd) and note. */
function card(html: string, label: string): { value: string; note: string } {
  const re = new RegExp(`<dt>${label}</dt>\\s*<dd>([^<]*)</dd>\\s*<dd class="note">([^<]*)</dd>`);
  const m = re.exec(html);
  if (!m) throw new Error(`no card "${label}" in the page`);
  return { value: m[1]!, note: m[2]! };
}

describeWithDb('admin dashboard', () => {
  beforeAll(async () => {
    t = await startTestApp('test_1_8_dashboard');
    const l1 = t.users.level1.id;
    const l2 = t.users.level2.id;
    level2Name = (
      await t.db.query<{ n: string }>('SELECT display_name AS n FROM principals WHERE id = $1', [
        l2,
      ])
    ).rows[0]!.n;

    // status, age in days, hours to resolve, assignee
    const rows: [string, number, number | null, string | null][] = [
      ['new', 1, null, null], //           in the last 7 days, unassigned
      ['new', 10, null, null], //          previous 7 days, unassigned
      ['in_progress', 3, null, l2], //     last 7 days
      ['resolved', 5, 2, l2], //           last 7 days, took 2 hours
      ['resolved', 20, 6, l2], //          older than 14 days, took 6 hours
      ['in_progress', 12, null, l2], //    previous 7 days, the oldest open case
    ];
    for (const [status, days, hours, assignee] of rows) {
      await t.db.query(
        `INSERT INTO cases (created_by, assigned_to, problem, recent_events, what_was_tried,
                            status, resolution, created_at, resolved_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7,
                 now() - make_interval(days => $8),
                 CASE WHEN $9::int IS NULL THEN NULL
                      ELSE now() - make_interval(days => $8) + make_interval(hours => $9::int) END)`,
        [
          l1,
          assignee,
          SECRET.problem,
          SECRET.recent,
          SECRET.tried,
          status,
          status === 'resolved' ? SECRET.resolution : null,
          days,
          hours,
        ],
      );
    }
    // Three screening checks, two passed. One was blocked (no case saved).
    for (const complete of [true, true, false]) {
      await t.db.query(
        `INSERT INTO screening_results (created_by, complete, method) VALUES ($1, $2, 'rules')`,
        [l1, complete],
      );
    }
  });

  afterAll(async () => {
    await t?.close();
  });

  const fetchAs = async (who: 'anonymous' | 'level1' | 'level2' | 'admin'): Promise<Reply> => {
    const client = t.client('127.0.9.1');
    if (who !== 'anonymous') await client.signIn(t.users[who]);
    return client.request('GET', '/admin/dashboard');
  };

  it('admin sees the right numbers for the known rows', async () => {
    const r = await fetchAs('admin');
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toMatch(/text\/html/);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.text).toContain('<span class="big-n">6</span> cases logged in total');
    expect(r.text).toContain('4 open, 2 resolved (33% resolved).');
    expect(r.text).toMatch(/New<\/span> <strong>2<\/strong>/);
    expect(r.text).toMatch(/In progress<\/span> <strong>2<\/strong>/);
    expect(r.text).toMatch(/Resolved<\/span> <strong>2<\/strong>/);

    expect(card(r.text, 'Logged in the last 7 days')).toEqual({
      value: '3',
      note: '1 more than the week before (2)',
    });
    expect(card(r.text, 'Open and unassigned').value).toBe('2');
    expect(card(r.text, 'Oldest open case').value).toBe('12 days');
    expect(card(r.text, 'Median time to resolve')).toEqual({
      value: '4 hours',
      note: 'Average 4 hours',
    });
    expect(card(r.text, 'Passed screening')).toEqual({
      value: '67%',
      note: '2 of 3 checks, blocked attempts included',
    });
  });

  it('charts the last 14 days (5 of the 6 cases fall inside) and lists who holds what', async () => {
    const r = await fetchAs('admin');
    expect(r.text.match(/<rect class="bar/g)).toHaveLength(14);
    expect(r.text).toContain('5 cases between');
    const rows = [
      ...r.text.matchAll(/<tr><th scope="row">(\d{4}-\d{2}-\d{2})<\/th><td>(\d+)<\/td><\/tr>/g),
    ];
    expect(rows).toHaveLength(14);
    expect(rows.reduce((s, m) => s + Number(m[2]), 0)).toBe(5);
    // Level 2 holds two open and two resolved cases.
    expect(r.text).toContain(
      `<tr><th scope="row">${level2Name}</th><td data-label="Open">2</td><td data-label="Resolved">2</td></tr>`,
    );
  });

  it('is aggregates only: no case text, no reporter email or name, no screenshot links', async () => {
    const r = await fetchAs('admin');
    for (const text of Object.values(SECRET)) expect(r.text).not.toContain(text);
    expect(r.text).not.toContain(t.users.level1.email);
    expect(r.text).not.toContain(t.users.level1.id);
    expect(r.text).not.toContain('Level 1 (seed)');
    expect(r.text).not.toMatch(/attachments|<img/);
    expect(r.text).not.toMatch(/\bstyle=|<script|\son[a-z]+=/i);
    const csp = String(r.headers['content-security-policy']);
    expect(csp).toContain("style-src 'self'");
  });

  it('serves its stylesheet to admin only', async () => {
    for (const who of ['level1', 'level2'] as const) {
      const c = t.client('127.0.9.2');
      await c.signIn(t.users[who]);
      expect((await c.request('GET', '/admin/assets/dashboard.css')).status).toBe(403);
    }
    const admin = t.client('127.0.9.3');
    await admin.signIn(t.users.admin);
    const css = await admin.request('GET', '/admin/assets/dashboard.css');
    expect(css.status).toBe(200);
    expect(css.headers['content-type']).toMatch(/text\/css/);
  });

  it.each(['level1', 'level2'] as const)('%s gets 403 and no figures', async (who) => {
    const r = await fetchAs(who);
    expect(r.status).toBe(403);
    expect(r.text).not.toMatch(/cases logged in total|big-n/);
  });

  it('anonymous gets 401 and no figures', async () => {
    const r = await fetchAs('anonymous');
    expect(r.status).toBe(401);
    expect(r.text).not.toMatch(/cases logged in total|big-n/);
  });

  it('report:read is held by the admin role only (checked by permission, not role name)', async () => {
    const { can } = await import('../../src/permissions/index.js');
    const { loadPrincipal } = await import('../../src/permissions/index.js');
    const grant = async (who: 'level1' | 'level2' | 'admin') =>
      can((await loadPrincipal(t.users[who].id))!, 'report:read');
    expect([await grant('level1'), await grant('level2'), await grant('admin')]).toEqual([
      false,
      false,
      true,
    ]);
  });
});

describe('dashboard schema doc', () => {
  it('docs/SCHEMA.md lists report:read for admin only', async () => {
    const { readFileSync } = await import('node:fs');
    const doc = readFileSync('docs/SCHEMA.md', 'utf8');
    expect(doc).toMatch(/\| `report:read` \|[^|]*\| \| \| yes \|/);
  });
});
