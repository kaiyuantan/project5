/**
 * Task 5.1: rating suggestions, black-box over HTTP against the real app and a real Postgres
 * schema (the 1.8 harness). Level 2 rates (suggestion:rate); Level 1, admin and anonymous are
 * refused and nothing is written; one row per person per suggestion; bad input and unknown
 * suggestions are rejected; the reason is escaped when the panel shows it.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  Client,
  describeWithDb,
  startTestApp,
  VALID_CASE,
  type Reply,
  type TestApp,
} from '../security/1.8-harness.js';

const XSS = '<script>alert(1)</script>"';

describeWithDb('5.1 rating suggestions (real app, real database)', () => {
  let t: TestApp;
  let ip = 0;
  /** Each client browses from its own address, so the login limiters never interfere. */
  const fresh = () => t.client(`127.0.51.${++ip}`);
  let level1: Client;
  let level2: Client;
  let admin: Client;
  let caseId = '';
  let suggestionId = '';

  const rate = async (c: Client, id: string, form: Record<string, string>): Promise<Reply> =>
    c.request('POST', `/feedback/${id}`, {
      form,
      headers: { 'x-csrf-token': await c.csrfToken() },
    });
  const rows = async (id = suggestionId) =>
    (
      await t.db.query<{ principal_id: string; rating: number; reason: string | null }>(
        'SELECT principal_id, rating, reason FROM feedback WHERE suggestion_id = $1 ORDER BY principal_id',
        [id],
      )
    ).rows;
  const count = async () =>
    (await t.db.query<{ n: number }>('SELECT count(*)::int AS n FROM feedback')).rows[0]!.n;
  const newSuggestion = async () =>
    (
      await t.db.query<{ id: string }>(
        `INSERT INTO suggestions (case_id, body) VALUES ($1, 'Restart the print spooler') RETURNING id`,
        [caseId],
      )
    ).rows[0]!.id;

  beforeAll(async () => {
    t = await startTestApp('test_1_8_feedback_5_1');
    level1 = await fresh().signIn(t.users.level1);
    level2 = await fresh().signIn(t.users.level2);
    admin = await fresh().signIn(t.users.admin);
    const created = await level1.request('POST', '/cases', {
      form: VALID_CASE,
      headers: { 'x-csrf-token': await level1.csrfToken() },
    });
    caseId = /^\/cases\/([0-9a-f-]{36})/.exec(String(created.headers.location))?.[1] ?? '';
    expect(caseId).not.toBe('');
    suggestionId = await newSuggestion();
  }, 60_000);
  afterAll(async () => {
    await t?.close();
  });

  it('Level 2 rates thumbs up and is sent back to the case page', async () => {
    const r = await rate(level2, suggestionId, { rating: 'up' });
    expect(r.status).toBe(303);
    expect(r.headers.location).toBe(`/cases/${caseId}`);
    expect(await rows()).toEqual([{ principal_id: t.users.level2.id, rating: 1, reason: null }]);
  });

  it('changing the rating replaces it; rating twice still leaves one row', async () => {
    expect((await rate(level2, suggestionId, { rating: 'down', reason: 'Too vague' })).status).toBe(
      303,
    );
    expect(await rows()).toEqual([
      { principal_id: t.users.level2.id, rating: -1, reason: 'Too vague' },
    ]);
    expect((await rate(level2, suggestionId, { rating: 'down', reason: 'Too vague' })).status).toBe(
      303,
    );
    // A blank reason clears the old one.
    expect((await rate(level2, suggestionId, { rating: 'up', reason: '' })).status).toBe(303);
    expect(await rows()).toEqual([{ principal_id: t.users.level2.id, rating: 1, reason: null }]);
  });

  it('each Level 2 person has their own rating of the same suggestion', async () => {
    const other = await t.addUser('level2');
    const c = await fresh().signIn(other);
    expect((await rate(c, suggestionId, { rating: 'down' })).status).toBe(303);
    const got = await rows();
    expect(got).toHaveLength(2);
    expect(got.find((r) => r.principal_id === other.id)?.rating).toBe(-1);
    expect(got.find((r) => r.principal_id === t.users.level2.id)?.rating).toBe(1);
  });

  it('Level 1, admin and anonymous are refused and write nothing', async () => {
    const before = await count();
    expect((await rate(level1, suggestionId, { rating: 'up' })).status).toBe(403);
    expect((await rate(admin, suggestionId, { rating: 'up' })).status).toBe(403);
    expect((await rate(fresh(), suggestionId, { rating: 'up' })).status).toBe(401);
    expect(await count()).toBe(before);
  });

  it('Level 1 can never read ratings: no read route, and the panel is refused', async () => {
    expect((await level1.request('GET', `/feedback/${suggestionId}`)).status).toBe(404);
    const panel = await level1.request('GET', `/suggestions/${caseId}`);
    expect(panel.status).toBe(403);
    expect(panel.text).not.toContain('/feedback/');
  });

  it('without a CSRF token the rating is refused and nothing is written', async () => {
    const before = await count();
    const r = await level2.request('POST', `/feedback/${suggestionId}`, {
      form: { rating: 'down' },
    });
    expect(r.status).toBe(403);
    expect(await count()).toBe(before);
  });

  it('bad input is a 400 that does not echo the reason, and changes nothing', async () => {
    const before = await rows();
    const long = 'Q'.repeat(501);
    for (const form of [
      {},
      { rating: 'sideways' },
      { rating: '1' },
      { rating: 'up', reason: long },
    ]) {
      const r = await rate(level2, suggestionId, form);
      expect([form.rating, r.status]).toEqual([form.rating, 400]);
      expect(r.text).not.toContain('QQQQ');
    }
    // Repeated field: urlencoded parsing gives an array.
    const token = await level2.csrfToken();
    const dup = await level2.request('POST', `/feedback/${suggestionId}`, {
      body: Buffer.from('rating=up&rating=down'),
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-csrf-token': token },
    });
    expect(dup.status).toBe(400);
    expect(await rows()).toEqual(before);
    // Exactly at the limit is fine.
    expect(
      (await rate(level2, suggestionId, { rating: 'up', reason: 'x'.repeat(500) })).status,
    ).toBe(303);
  });

  it('no rating on a missing suggestion or a malformed id (404, nothing written)', async () => {
    const before = await count();
    const missing = '44444444-4444-4444-8444-444444444444';
    expect((await rate(level2, missing, { rating: 'up' })).status).toBe(404);
    expect((await rate(level2, 'not-a-uuid', { rating: 'up' })).status).toBe(404);
    expect(await count()).toBe(before);
  });

  it('the panel shows Level 2 their rating with the reason escaped; admin sees no thumbs', async () => {
    const id = await newSuggestion(); // now the latest suggestion for the case
    expect((await rate(level2, id, { rating: 'down', reason: XSS })).status).toBe(303);
    expect((await rows(id))[0]?.reason).toBe(XSS); // stored as typed

    const panel = await level2.request('GET', `/suggestions/${caseId}`);
    expect(panel.status).toBe(200);
    expect(panel.text).toContain(`action="/feedback/${id}"`);
    expect(panel.text).not.toContain('<script>alert(1)');
    expect(panel.text).toContain('value="&lt;script&gt;alert(1)&lt;/script&gt;&quot;"');
    expect(panel.text).toMatch(/value="down"[^>]*aria-pressed="true"/);

    const adminPanel = await admin.request('GET', `/suggestions/${caseId}`);
    expect(adminPanel.status).toBe(200);
    expect(adminPanel.text).not.toContain('/feedback/');
  });

  it('is rate limited per person (429 after 30 ratings a minute)', async () => {
    const busy = await fresh().signIn(await t.addUser('level2'));
    const token = await busy.csrfToken();
    const statuses: number[] = [];
    for (let i = 0; i < 31; i++) {
      const r = await busy.request('POST', `/feedback/${suggestionId}`, {
        form: { rating: i % 2 ? 'up' : 'down' },
        headers: { 'x-csrf-token': token },
      });
      statuses.push(r.status);
    }
    expect(statuses.slice(0, 30).every((s) => s === 303)).toBe(true);
    expect(statuses[30]).toBe(429);
    // Someone else is not affected.
    expect((await rate(level2, suggestionId, { rating: 'up' })).status).toBe(303);
  });
});
