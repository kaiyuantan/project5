/**
 * Task 1.8: sessions on the real app (createApp(), real Postgres schema). A disabled user's
 * live session stops working on the very next request, and logout kills the session on the
 * server, not just in the browser.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { LOGIN_FAILED_MESSAGE } from '../../src/auth/index.js';
import { describeWithDb, SESSION_COOKIE, startTestApp, type TestApp } from './1.8-harness.js';

describeWithDb('1.8 sessions on the real app', () => {
  let t: TestApp;
  let ip = 0;
  const fresh = () => t.client(`127.0.10.${++ip}`);
  const sessionsOf = async (principalId: string) =>
    Number(
      (
        await t.db.query<{ n: string }>(
          'SELECT count(*) AS n FROM sessions WHERE principal_id = $1',
          [principalId],
        )
      ).rows[0]!.n,
    );

  beforeAll(async () => {
    t = await startTestApp('test_1_8_session_app');
  }, 60_000);
  afterAll(async () => {
    await t?.close();
  });

  for (const how of ['active = false', 'disabled_at = now()'] as const) {
    it(`a user disabled with ${how} is signed out on the next request`, async () => {
      const user = await t.addUser('level1');
      const c = await fresh().signIn(user);
      const sid = c.sessionCookie!;
      expect((await c.request('GET', '/cases/new')).status).toBe(200);

      await t.db.query(`UPDATE principals SET ${how} WHERE id = $1`, [user.id]);
      const after = await c.request('GET', '/cases/new');
      expect(after.status).toBe(401);
      // The session row is gone and the browser is told to drop the cookie.
      expect(await sessionsOf(user.id)).toBe(0);
      expect((after.headers['set-cookie'] ?? []).join('\n')).toMatch(
        new RegExp(`${SESSION_COOKIE}=;.*Max-Age=0`),
      );
      // Re-enabling does not resurrect the old session.
      await t.db.query('UPDATE principals SET active = true, disabled_at = NULL WHERE id = $1', [
        user.id,
      ]);
      const replay = await fresh().request('GET', '/cases/new', {
        headers: { cookie: `${SESSION_COOKIE}=${sid}` },
      });
      expect(replay.status).toBe(401);
    });
  }

  it('a disabled user cannot sign in again, and gets the ordinary failure message', async () => {
    const user = await t.addUser('level2');
    await t.db.query('UPDATE principals SET active = false WHERE id = $1', [user.id]);
    const res = await fresh().login(user.email, user.password);
    expect(res.status).toBe(401);
    expect(res.json()).toEqual({ error: LOGIN_FAILED_MESSAGE });
    expect(await sessionsOf(user.id)).toBe(0);
  });

  it('removing a role takes effect on the next request (permissions are not cached in the session)', async () => {
    const user = await t.addUser('level1');
    const c = await fresh().signIn(user);
    expect((await c.request('GET', '/cases/new')).status).toBe(200);
    await t.db.query('DELETE FROM principal_roles WHERE principal_id = $1', [user.id]);
    expect((await c.request('GET', '/cases/new')).status).toBe(403);
  });

  it('logout deletes the session on the server, so a copied cookie is dead', async () => {
    const user = await t.addUser('level1');
    const c = await fresh().signIn(user);
    const stolen = c.sessionCookie!;
    expect(await sessionsOf(user.id)).toBe(1);

    const token = await c.csrfToken();
    const out = await c.request('POST', '/logout', { headers: { 'x-csrf-token': token } });
    expect(out.status).toBe(204);
    expect(c.sessionCookie).toBeUndefined(); // cleared in the browser...
    expect(await sessionsOf(user.id)).toBe(0); // ...and on the server

    // Someone who copied the cookie earlier gets nothing, even with a fresh CSRF token.
    const thief = fresh();
    thief.cookies.set(SESSION_COOKIE, stolen);
    expect((await thief.request('GET', '/cases/new')).status).toBe(401);
    const thiefToken = await thief.csrfToken();
    thief.cookies.set(SESSION_COOKIE, stolen);
    const post = await thief.request('POST', '/cases', {
      form: { problem: 'p', recent_events: 'r', what_was_tried: 'w' },
      headers: { 'x-csrf-token': thiefToken },
    });
    expect(post.status).toBe(401);
  });

  it('logging out one session leaves the same user’s other sessions alone', async () => {
    const user = await t.addUser('level1');
    const laptop = await fresh().signIn(user);
    const phone = await fresh().signIn(user);
    const token = await laptop.csrfToken();
    expect(
      (await laptop.request('POST', '/logout', { headers: { 'x-csrf-token': token } })).status,
    ).toBe(204);
    expect((await laptop.request('GET', '/cases/new')).status).toBe(401);
    expect((await phone.request('GET', '/cases/new')).status).toBe(200);
  });
});
