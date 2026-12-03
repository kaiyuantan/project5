/**
 * Task 5.2: the helpfulness figure. Pure parts first (percentage, wording, small-number honesty,
 * the query with a fake database), then the real query against a real Postgres schema (the 1.8
 * harness): empty, below 5, an exact percentage from seeded ratings, and a person who changed
 * their rating counted once.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  getHelpfulness,
  HELPFULNESS_SQL,
  helpfulnessFor,
  helpfulnessText,
  helpfulPercent,
  MIN_RATINGS,
  renderHelpfulness,
  toHelpfulness,
} from '../../src/modules/reports/helpfulness.js';
import { buildPolicy } from '../../src/permissions/policy.js';
import { createPrincipal } from '../../src/permissions/principal.js';
import { permissions as ragPermissions } from '../../src/modules/rag/permissions.js';
import { permissions as casePermissions } from '../../src/modules/cases/permissions.js';
import {
  Client,
  describeWithDb,
  startTestApp,
  VALID_CASE,
  type TestApp,
} from '../security/1.8-harness.js';

describe('helpfulPercent', () => {
  it('is up / total as a whole percentage', () => {
    expect(helpfulPercent(4, 5)).toBe(80);
    expect(helpfulPercent(2, 3)).toBe(67);
    expect(helpfulPercent(1, 3)).toBe(33);
    expect(helpfulPercent(5, 5)).toBe(100);
    expect(helpfulPercent(0, 5)).toBe(0);
  });

  it('is null when there are no ratings (never divides by zero)', () => {
    expect(helpfulPercent(0, 0)).toBeNull();
    expect(helpfulPercent(0, -1)).toBeNull();
    expect(helpfulPercent(0, Number.NaN)).toBeNull();
  });

  it('never rounds to 100% with a thumbs down, or to 0% with a thumbs up', () => {
    expect(helpfulPercent(199, 200)).toBe(99);
    expect(helpfulPercent(1, 200)).toBe(1);
  });
});

describe('toHelpfulness', () => {
  it('adds up and down into the total', () => {
    expect(toHelpfulness(3, 1)).toEqual({ up: 3, down: 1, total: 4, percent: 75 });
    expect(toHelpfulness(0, 0)).toEqual({ up: 0, down: 0, total: 0, percent: null });
  });
});

describe('wording', () => {
  it('empty: no ratings yet, no percentage', () => {
    const text = helpfulnessText(toHelpfulness(0, 0));
    expect(text).toBe('No ratings yet.');
    expect(text).not.toContain('%');
  });

  it(`below ${MIN_RATINGS} ratings: too few ratings yet, no percentage`, () => {
    for (const [up, down] of [
      [1, 0],
      [3, 1],
      [0, 4],
    ] as const) {
      const text = helpfulnessText(toHelpfulness(up, down));
      expect(text).toMatch(/^Too few ratings yet/);
      expect(text).toContain(`(${up + down} so far)`);
      expect(text).not.toMatch(/\d%/);
    }
  });

  it(`from ${MIN_RATINGS} ratings: "NN% helpful, from N ratings"`, () => {
    expect(helpfulnessText(toHelpfulness(4, 1))).toBe('80% helpful, from 5 ratings.');
    expect(helpfulnessText(toHelpfulness(0, 7))).toBe('0% helpful, from 7 ratings.');
  });

  it('renders a small block with the sentence', () => {
    expect(renderHelpfulness(toHelpfulness(9, 3))).toBe(
      '<p class="suggestion-helpfulness" role="note">Suggestions overall: 75% helpful, from 12 ratings.</p>',
    );
  });
});

describe('getHelpfulness with a fake database', () => {
  it('runs the one read-only, parameter-free aggregate', async () => {
    const seen: { sql: string; params: unknown[] | undefined }[] = [];
    const db = {
      async query(sql: string, params?: unknown[]) {
        seen.push({ sql, params });
        return { rows: [{ up: 6, down: 2 }] };
      },
    };
    expect(await getHelpfulness(db)).toEqual({ up: 6, down: 2, total: 8, percent: 75 });
    expect(seen).toEqual([{ sql: HELPFULNESS_SQL, params: undefined }]);
    expect(HELPFULNESS_SQL).toMatch(/^\s*SELECT\b/);
    expect(HELPFULNESS_SQL).not.toMatch(/\b(INSERT|UPDATE|DELETE|reason|principal_id)\b/i);
  });

  it('treats a missing or odd row as no ratings', async () => {
    const empty = { query: async () => ({ rows: [] as unknown[] }) };
    expect(await getHelpfulness(empty)).toEqual({ up: 0, down: 0, total: 0, percent: null });
    const odd = { query: async () => ({ rows: [{ up: null, down: 'x' }] as unknown[] }) };
    expect(await getHelpfulness(odd)).toEqual({ up: 0, down: 0, total: 0, percent: null });
  });
});

describe('helpfulnessFor', () => {
  const policy = buildPolicy([...casePermissions, ...ragPermissions]);
  const who = (roles: string[]) =>
    createPrincipal(
      {
        id: '00000000-0000-4000-8000-0000000000e5',
        type: 'user',
        displayName: 'T',
        roles,
        active: true,
      },
      policy,
    );
  const figure = toHelpfulness(4, 1);

  it('Level 2 and admin (suggestion:read) get the figure', async () => {
    expect(await helpfulnessFor(who(['level2']), async () => figure)).toEqual(figure);
    expect(await helpfulnessFor(who(['admin']), async () => figure)).toEqual(figure);
  });

  it('Level 1 and nobody get nothing, and the lookup is not even called', async () => {
    let calls = 0;
    const lookup = async () => {
      calls++;
      return figure;
    };
    expect(await helpfulnessFor(who(['level1']), lookup)).toBeUndefined();
    expect(await helpfulnessFor(null, lookup)).toBeUndefined();
    expect(await helpfulnessFor(undefined, lookup)).toBeUndefined();
    expect(calls).toBe(0);
  });

  it('a failing lookup gives no figure instead of an error', async () => {
    const failing = async () => {
      throw new Error('database down');
    };
    expect(await helpfulnessFor(who(['level2']), failing)).toBeUndefined();
  });
});

describeWithDb('5.2 helpfulness from real ratings (real database)', () => {
  let t: TestApp;
  let ip = 0;
  const fresh = (): Client => t.client(`127.0.52.${++ip}`);
  let caseId = '';
  const suggestions: string[] = [];

  const query = () => getHelpfulness(t.db);
  /** Ratings straight into the table, one new Level 2 person each. */
  const seed = async (suggestionId: string, ratings: (1 | -1)[]) => {
    for (const rating of ratings) {
      const rater = await t.addUser('level2');
      await t.db.query(
        'INSERT INTO feedback (suggestion_id, principal_id, rating, reason) VALUES ($1, $2, $3, $4)',
        [suggestionId, rater.id, rating, 'SECRET-REASON-TEXT'],
      );
    }
  };

  beforeAll(async () => {
    t = await startTestApp('test_1_8_helpfulness_5_2');
    const level1 = await fresh().signIn(t.users.level1);
    const created = await level1.request('POST', '/cases', {
      form: VALID_CASE,
      headers: { 'x-csrf-token': await level1.csrfToken() },
    });
    caseId = /^\/cases\/([0-9a-f-]{36})/.exec(String(created.headers.location))?.[1] ?? '';
    expect(caseId).not.toBe('');
    for (let i = 0; i < 2; i++) {
      const { rows } = await t.db.query<{ id: string }>(
        `INSERT INTO suggestions (case_id, body) VALUES ($1, 'Restart the print spooler') RETURNING id`,
        [caseId],
      );
      suggestions.push(rows[0]!.id);
    }
  }, 60_000);
  afterAll(async () => {
    await t?.close();
  });

  it('no ratings: total 0 and no percentage', async () => {
    const h = await query();
    expect(h).toEqual({ up: 0, down: 0, total: 0, percent: null });
    expect(helpfulnessText(h)).toBe('No ratings yet.');
  });

  it('below 5 ratings: counts, but "too few ratings yet"', async () => {
    await seed(suggestions[0]!, [1, 1, -1]);
    const h = await query();
    expect(h).toEqual({ up: 2, down: 1, total: 3, percent: 67 });
    expect(helpfulnessText(h)).toMatch(/^Too few ratings yet \(3 so far\)/);
  });

  it('exact percentage across suggestions from seeded ratings', async () => {
    await seed(suggestions[0]!, [1]); // 3 up, 1 down on the first suggestion
    await seed(suggestions[1]!, [1, 1, 1, -1]); // 3 up, 1 down on the second
    const h = await query();
    expect(h).toEqual({ up: 6, down: 2, total: 8, percent: 75 });
    expect(helpfulnessText(h)).toBe('75% helpful, from 8 ratings.');
  });

  it('a person who changes their rating counts once, with their current rating', async () => {
    const before = await query();
    const rater = await fresh().signIn(await t.addUser('level2'));
    const rate = async (rating: 'up' | 'down') =>
      (
        await rater.request('POST', `/feedback/${suggestions[1]}`, {
          form: { rating },
          headers: { 'x-csrf-token': await rater.csrfToken() },
        })
      ).status;
    expect(await rate('up')).toBe(303);
    expect(await rate('up')).toBe(303);
    expect(await rate('down')).toBe(303);
    const after = await query();
    expect(after.total).toBe(before.total + 1);
    expect(after.up).toBe(before.up);
    expect(after.down).toBe(before.down + 1);
    expect(after).toEqual({ up: 6, down: 3, total: 9, percent: 67 });
  });
});
