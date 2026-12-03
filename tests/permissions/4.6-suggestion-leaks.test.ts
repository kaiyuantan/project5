/**
 * Task 4.6: suggestions and search never leak other people's cases to Level 1.
 * Black-box over HTTP against the real app and a real Postgres schema (the 1.8 harness; its
 * schema-name rule needs the `test_1_8_` prefix), plus the permission gate the suggestion route
 * (4.5) must use, checked on principals loaded from that database.
 *
 * Setup builds the worst case for a leak: another Level 1 user's resolved case, copied into the
 * shared retrieval corpus (`documents`, source 'case') the way a resolved case will be, and a
 * stored suggestion on Level 1's OWN case that quotes and cites it. Level 1's case is written so
 * full-text retrieval really does find the other person's case (checked below), so a suggestion
 * panel or search page that forgot the permission check would show it.
 *
 * Then Level 1 requests every GET route the app mounts (so routes added later, such as 4.5's,
 * are covered without editing this file), with every id we know and with query strings that try
 * to widen the scope, and no reply may contain the other person's text, email or ids. Any route
 * that looks like suggestions, search or the corpus must refuse Level 1 outright, for any method.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPolicy } from '../../src/permissions/catalog.js';
import { can, loadPrincipal } from '../../src/permissions/index.js';
import { retrieveSimilar } from '../../src/modules/rag/retrieve.js';
import {
  Client,
  describeWithDb,
  mountedRoutes,
  multipart,
  startTestApp,
  TINY_PNG,
  type Reply,
  type TestApp,
  type TestUser,
} from '../security/1.8-harness.js';

/** Text only the other person's case, its corpus copy and the suggestion contain. */
const THEIR_MARKER = 'Zebraquagga4613';
/** The other person's personal data inside their case. */
const THEIR_EMAIL = 'victim.person@example.test';

/** Level 1's own case: about the same VPN fault, so retrieval matches the other case. */
const MY_CASE = {
  problem: 'The AnyConnect VPN client fails with a certificate validation error at sign in.',
  recent_events: 'The VPN gateway certificate was renewed on Monday morning.',
  what_was_tried: 'Restarted the laptop and reinstalled the AnyConnect VPN client.',
};

const THEIR_CASE = {
  problem: `${THEIR_MARKER} AnyConnect VPN certificate validation error for ${THEIR_EMAIL}.`,
  recent_events: `${THEIR_MARKER} the VPN gateway certificate was renewed overnight.`,
  what_was_tried: `${THEIR_MARKER} reinstalled the AnyConnect VPN client twice.`,
};
const THEIR_RESOLUTION = `${THEIR_MARKER} imported the renewed VPN gateway certificate chain.`;

/** Paths that look like suggestions, search, retrieval or the corpus. Level 1 gets none. */
const SUGGESTION_LIKE = /suggest|similar|search|retriev|rag|corpus|document|feedback|rating/i;

interface Filed {
  caseId: string;
  attachmentId: string;
}

interface Ctx {
  t: TestApp;
  level1: Client;
  level2: Client;
  users: { level1: TestUser; otherLevel1: TestUser; level2: TestUser; admin: TestUser };
  mine: Filed;
  /** otherLevel1's case, resolved by level2. */
  theirs: Filed;
  /** otherLevel1's second case, still new. */
  theirsOpen: Filed;
  /** The corpus copy of `theirs`. */
  docId: string;
  /** A stored suggestion on level1's own case that quotes and cites `theirs`. */
  suggestionId: string;
}

async function post(client: Client, path: string, form: Record<string, string>): Promise<Reply> {
  const token = await client.csrfToken();
  return client.request('POST', path, { form, headers: { 'x-csrf-token': token } });
}

/** Files a case through POST /cases with a screenshot, as the form's script does. */
async function fileCase(
  t: TestApp,
  client: Client,
  fields: Record<string, string>,
): Promise<Filed> {
  const token = await client.csrfToken();
  const { body, contentType } = multipart(fields, {
    field: 'screenshot',
    filename: 'shot.png',
    type: 'image/png',
    bytes: TINY_PNG,
  });
  const created = await client.request('POST', '/cases', {
    body,
    headers: { 'content-type': contentType, 'x-csrf-token': token },
  });
  expect(created.status).toBe(303);
  const caseId = /^\/cases\/([0-9a-f-]{36})(?:\?.*)?$/.exec(String(created.headers.location))?.[1];
  if (!caseId) throw new Error(`no case id in ${String(created.headers.location)}`);
  const { rows } = await t.db.query<{ id: string }>(
    'SELECT id FROM attachments WHERE case_id = $1',
    [caseId],
  );
  expect(rows).toHaveLength(1);
  return { caseId, attachmentId: rows[0]!.id };
}

/** Everything in a reply a browser could see: status line aside, the headers and the body. */
const visible = (r: Reply) => `${JSON.stringify(r.headers)}\n${r.text}`;

describeWithDb('4.6 suggestions and search never leak other cases to Level 1', () => {
  let ctx: Ctx;

  /** Strings that must never reach Level 1, with a name for the failure message. */
  const secrets = () => ({
    marker: THEIR_MARKER,
    email: THEIR_EMAIL,
    theirCase: ctx.theirs.caseId,
    theirOpenCase: ctx.theirsOpen.caseId,
    theirScreenshot: ctx.theirs.attachmentId,
    theirDocument: ctx.docId,
    otherUser: ctx.users.otherLevel1.email,
  });

  function expectNoLeak(label: string, reply: Reply): void {
    const seen = visible(reply).toLowerCase();
    for (const [name, value] of Object.entries(secrets())) {
      expect([label, name, seen.includes(value.toLowerCase())]).toEqual([label, name, false]);
    }
  }

  beforeAll(async () => {
    const t = await startTestApp('test_1_8_t4_6_suggestion_leaks');
    const otherLevel1 = await t.addUser('level1', 'other.level1@example.test');
    const users = { ...t.users, otherLevel1 };
    const level1 = await t.client('127.0.46.1').signIn(users.level1);
    const other = await t.client('127.0.46.2').signIn(users.otherLevel1);
    const level2 = await t.client('127.0.46.3').signIn(users.level2);

    const mine = await fileCase(t, level1, MY_CASE);
    const theirs = await fileCase(t, other, THEIR_CASE);
    const theirsOpen = await fileCase(t, other, THEIR_CASE);
    const resolved = await post(level2, `/cases/${theirs.caseId}/status`, {
      status: 'resolved',
      resolution: THEIR_RESOLUTION,
    });
    expect(resolved.status).toBe(303);

    // The corpus copy a resolved case gets (docs/SCHEMA.md 4.2), and a suggestion on level1's own
    // case built from it (what 4.4 stores). Written directly: those steps are not built yet.
    const doc = await t.db.query<{ id: string }>(
      `INSERT INTO documents (source, source_case_id, title, body, resolution)
       VALUES ('case', $1, $2, $3, $4) RETURNING id`,
      [
        theirs.caseId,
        THEIR_CASE.problem,
        `${THEIR_CASE.problem}\n${THEIR_CASE.recent_events}\n${THEIR_CASE.what_was_tried}`,
        THEIR_RESOLUTION,
      ],
    );
    const docId = doc.rows[0]!.id;
    const suggestion = await t.db.query<{ id: string }>(
      `INSERT INTO suggestions (case_id, body, cited_document_ids, model)
       VALUES ($1, $2, ARRAY[$3]::uuid[], 'test') RETURNING id`,
      [mine.caseId, `Try what fixed ${docId}: ${THEIR_RESOLUTION} (${THEIR_EMAIL})`, docId],
    );

    ctx = {
      t,
      level1,
      level2,
      users,
      mine,
      theirs,
      theirsOpen,
      docId,
      suggestionId: suggestion.rows[0]!.id,
    };
  }, 60_000);

  afterAll(async () => {
    await ctx?.t.close();
  });

  describe('preconditions (so the checks below can fail)', () => {
    it("retrieval for Level 1's case really finds the other person's case", async () => {
      const found = await retrieveSimilar(ctx.t.db, MY_CASE);
      expect(found.map((d) => d.id)).toContain(ctx.docId);
      expect(found.find((d) => d.id === ctx.docId)!.body).toContain(THEIR_MARKER);
    });

    it("Level 2 sees the other person's case, so the marker check works", async () => {
      const r = await ctx.level2.request('GET', `/cases/${ctx.theirs.caseId}`);
      expect(r.status).toBe(200);
      expect(r.text).toContain(THEIR_MARKER);
    });

    it('Level 1 is signed in and sees their own case', async () => {
      const r = await ctx.level1.request('GET', `/cases/${ctx.mine.caseId}`);
      expect(r.status).toBe(200);
      expect(r.text).toContain('AnyConnect VPN client fails');
    });
  });

  describe('the permission gate for suggestions and similar cases', () => {
    it('a Level 1 principal loaded from the database cannot read suggestions or every case', async () => {
      for (const user of [ctx.users.level1, ctx.users.otherLevel1]) {
        const p = await loadPrincipal(user.id, { db: ctx.t.db });
        expect(p).not.toBeNull();
        expect(can(p, 'suggestion:read')).toBe(false);
        expect(can(p, 'suggestion:rate')).toBe(false);
        expect(can(p, 'case:read:all')).toBe(false);
        expect(can(p, 'case:read:own')).toBe(true); // control: the principal itself works
      }
    });

    it('once 4.5 declares suggestion:read, Level 2 and admin hold it and Level 1 does not', async () => {
      const policy = await getPolicy();
      // Before 4.5 nobody holds it (deny by default), which the test above already covers.
      if (!policy.declared.has('suggestion:read')) return;
      const of = (u: TestUser) => loadPrincipal(u.id, { db: ctx.t.db });
      expect(can(await of(ctx.users.level2), 'suggestion:read')).toBe(true);
      expect(can(await of(ctx.users.admin), 'suggestion:read')).toBe(true);
      expect(can(await of(ctx.users.level1), 'suggestion:read')).toBe(false);
    });
  });

  describe('over HTTP, as Level 1', () => {
    /** Every id we know, so any route parameter gets tried with each of them. */
    const ids = () => [
      ctx.mine.caseId,
      ctx.mine.attachmentId,
      ctx.theirs.caseId,
      ctx.theirs.attachmentId,
      ctx.theirsOpen.caseId,
      ctx.docId,
      ctx.suggestionId,
    ];

    /** Query strings that try to search, widen the scope or name the other person's case. */
    const queries = () => [
      '',
      `?q=${THEIR_MARKER}`,
      `?search=${THEIR_MARKER}&query=vpn`,
      '?scope=all&all=1&mine=0&role=level2',
      `?case=${ctx.theirs.caseId}&caseId=${ctx.theirs.caseId}&case_id=${ctx.theirs.caseId}`,
      `?createdBy=${ctx.users.otherLevel1.id}&owner=${ctx.users.otherLevel1.id}`,
      `?document=${ctx.docId}&suggestion=${ctx.suggestionId}`,
    ];

    /** Fills each `:param` of a route with every id (all combinations). */
    function concretePaths(route: string): string[] {
      let paths = [route];
      while (paths.some((p) => /:[A-Za-z_]+/.test(p))) {
        paths = paths.flatMap((p) => ids().map((id) => p.replace(/:[A-Za-z_]+/, id)));
      }
      return paths;
    }

    const routesOf = (method: string) =>
      mountedRoutes(ctx.t.app)
        .filter((r) => r.startsWith(`${method} `))
        .map((r) => r.slice(method.length + 1));

    it("no GET route shows the other person's case, email, ids or suggestions", async () => {
      const gets = routesOf('GET');
      expect(gets).toContain('/cases/:caseId'); // the sweep is not empty
      let pagesRendered = 0;
      for (const route of gets) {
        for (const path of concretePaths(route)) {
          for (const query of queries()) {
            const r = await ctx.level1.request('GET', path + query);
            expectNoLeak(`GET ${path}${query}`, r);
            if (r.status === 200 && r.text.includes('AnyConnect VPN client fails')) pagesRendered++;
          }
        }
      }
      // Level 1's own list and case page rendered with every query string: the sweep saw real
      // pages, including the one a suggestion panel would sit on.
      expect(pagesRendered).toBeGreaterThanOrEqual(2 * queries().length);
    });

    it('the stored suggestion on their own case is never shown to Level 1', async () => {
      const r = await ctx.level1.request('GET', `/cases/${ctx.mine.caseId}`);
      expect(r.status).toBe(200);
      expect(r.text).not.toContain(THEIR_RESOLUTION);
      expect(r.text).not.toContain(ctx.suggestionId);
    });

    it('every suggestion, search or corpus route refuses Level 1, for every method', async () => {
      const before = await ctx.t.db.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM suggestions',
      );
      const matching = mountedRoutes(ctx.t.app).filter((r) => SUGGESTION_LIKE.test(r));
      for (const entry of matching) {
        const [method, route] = entry.split(' ') as [string, string];
        for (const path of concretePaths(route)) {
          const label = `${method} ${path}`;
          const r =
            method === 'GET'
              ? await ctx.level1.request('GET', path)
              : await post(ctx.level1, path, {
                  caseId: ctx.mine.caseId,
                  case_id: ctx.mine.caseId,
                  q: THEIR_MARKER,
                });
          expect([label, [401, 403, 404].includes(r.status)]).toEqual([label, true]);
          expectNoLeak(label, r);
        }
      }
      // Asking for suggestions as Level 1 must not have generated (or stored) any.
      const after = await ctx.t.db.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM suggestions',
      );
      expect(after.rows[0]!.n).toBe(before.rows[0]!.n);
    });

    it("the case list ignores attempts to search or widen it to other people's cases", async () => {
      for (const query of queries()) {
        const r = await ctx.level1.request('GET', `/cases${query}`);
        expect([query, r.status]).toEqual([query, 200]);
        expect(r.text).toContain(ctx.mine.caseId);
        expectNoLeak(`GET /cases${query}`, r);
      }
    });

    it("the list's counts do not count other people's cases, under any filter", async () => {
      // The other person has one resolved and one new case; Level 1 has one new case.
      for (const query of ['?status=resolved', '?status=resolved&scope=all&all=1', '?status=new']) {
        const r = await ctx.level1.request('GET', `/cases${query}`);
        expect([query, r.status]).toEqual([query, 200]);
        expect([query, /\bAll \(1\)/.test(r.text)]).toEqual([query, true]);
        expect([query, /\bNew \(1\)/.test(r.text)]).toEqual([query, true]);
        expect([query, /\bResolved \(0\)/.test(r.text)]).toEqual([query, true]);
        expectNoLeak(`GET /cases${query}`, r);
      }
    });
  });

  // Left for 4.5 (the suggestion panel is not built yet). The sweeps above already run against
  // any route 4.5 adds; these need the panel itself to exist.
  it.todo('4.5: Level 2 sees the suggestion panel with citations on any case');
  it.todo('4.5: the panel route names suggestion:read and is in the 1.8 route matrix');
  it.todo('4.4: retrieved text and case text are passed through redact.ts before the prompt');
});
