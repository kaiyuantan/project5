/**
 * Task 5.2: who sees the helpfulness figure, black-box over HTTP against the real app and a real
 * Postgres schema (the 1.8 harness). The figure sits in the suggestion panel, on the Level 2 case
 * page (/cases/:id) and on the panel route (/suggestions/:id). Level 2 and admin
 * (suggestion:read) see it; Level 1 never does, not even on their own case. The figure carries
 * counts only: no reasons, no names, no case text.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  Client,
  describeWithDb,
  startTestApp,
  VALID_CASE,
  type TestApp,
} from '../security/1.8-harness.js';

const REASON = 'SECRET-REASON-TEXT';
const FIGURE = 'class="suggestion-helpfulness"';

describeWithDb('5.2 helpfulness figure access (real app, real database)', () => {
  let t: TestApp;
  let ip = 0;
  const fresh = (): Client => t.client(`127.0.53.${++ip}`);
  let level1: Client;
  let level2: Client;
  let admin: Client;
  let caseId = '';
  let suggestionId = '';
  const raterNames: string[] = [];

  /** The figure's sentence on a page, or undefined when it is not there. */
  const figureOf = (html: string) =>
    /<p class="suggestion-helpfulness"[^>]*>([^<]*)<\/p>/.exec(html)?.[1];

  beforeAll(async () => {
    t = await startTestApp('test_1_8_helpfulness_access_5_2');
    level1 = await fresh().signIn(t.users.level1);
    level2 = await fresh().signIn(t.users.level2);
    admin = await fresh().signIn(t.users.admin);
    const created = await level1.request('POST', '/cases', {
      form: VALID_CASE,
      headers: { 'x-csrf-token': await level1.csrfToken() },
    });
    caseId = /^\/cases\/([0-9a-f-]{36})/.exec(String(created.headers.location))?.[1] ?? '';
    expect(caseId).not.toBe('');
    suggestionId = (
      await t.db.query<{ id: string }>(
        `INSERT INTO suggestions (case_id, body) VALUES ($1, 'Restart the print spooler') RETURNING id`,
        [caseId],
      )
    ).rows[0]!.id;
  }, 60_000);
  afterAll(async () => {
    await t?.close();
  });

  const seed = async (ratings: (1 | -1)[]) => {
    for (const rating of ratings) {
      const rater = await t.addUser('level2');
      raterNames.push(
        (
          await t.db.query<{ n: string }>(
            'SELECT display_name AS n FROM principals WHERE id = $1',
            [rater.id],
          )
        ).rows[0]!.n,
      );
      await t.db.query(
        'INSERT INTO feedback (suggestion_id, principal_id, rating, reason) VALUES ($1, $2, $3, $4)',
        [suggestionId, rater.id, rating, REASON],
      );
    }
  };

  it('empty state: Level 2 sees "no ratings yet" on the case page and the panel', async () => {
    for (const path of [`/cases/${caseId}`, `/suggestions/${caseId}`]) {
      const r = await level2.request('GET', path);
      expect([path, r.status]).toEqual([path, 200]);
      expect(figureOf(r.text)).toBe('Suggestions overall: No ratings yet.');
    }
  });

  it('below 5 ratings: "too few ratings yet", no percentage', async () => {
    await seed([1, -1]);
    const r = await level2.request('GET', `/cases/${caseId}`);
    expect(figureOf(r.text)).toMatch(/^Suggestions overall: Too few ratings yet \(2 so far\)/);
    expect(figureOf(r.text)).not.toMatch(/\d%/);
  });

  it('Level 2 sees the exact percentage on the case page and the panel route', async () => {
    await seed([1, 1, 1, 1]); // 5 up, 1 down
    for (const path of [`/cases/${caseId}`, `/suggestions/${caseId}`]) {
      const r = await level2.request('GET', path);
      expect(figureOf(r.text)).toBe('Suggestions overall: 83% helpful, from 6 ratings.');
    }
  });

  it('admin (suggestion:read) sees it too', async () => {
    for (const path of [`/cases/${caseId}`, `/suggestions/${caseId}`]) {
      const r = await admin.request('GET', path);
      expect([path, r.status]).toEqual([path, 200]);
      expect(figureOf(r.text)).toBe('Suggestions overall: 83% helpful, from 6 ratings.');
    }
  });

  it('Level 1 never sees it: absent from their own case page, the panel route is 403', async () => {
    const page = await level1.request('GET', `/cases/${caseId}`);
    expect(page.status).toBe(200);
    expect(page.text).not.toContain(FIGURE);
    expect(page.text).not.toMatch(/helpful/i);
    const list = await level1.request('GET', '/cases');
    expect(list.status).toBe(200);
    expect(list.text).not.toContain(FIGURE);
    const panel = await level1.request('GET', `/suggestions/${caseId}`);
    expect(panel.status).toBe(403);
    expect(panel.text).not.toContain(FIGURE);
  });

  it('anonymous gets no figure', async () => {
    for (const path of [`/cases/${caseId}`, `/suggestions/${caseId}`]) {
      const r = await fresh().request('GET', path);
      expect(r.status).not.toBe(200);
      expect(r.text).not.toContain(FIGURE);
    }
  });

  it('the figure carries counts only: no reasons and no rater names', async () => {
    const r = await level2.request('GET', `/cases/${caseId}`);
    expect(r.text).toContain(FIGURE);
    expect(r.text).not.toContain(REASON);
    for (const name of raterNames) expect(figureOf(r.text)).not.toContain(name);
  });
});
