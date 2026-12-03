/**
 * Task 2.6: Level 1 cannot open another person's case or its screenshot, and script in case
 * text is escaped. Black-box over HTTP against the real app and a real Postgres schema, using
 * the 1.8 harness (its schema-name rule needs the `test_1_8_` prefix).
 *
 * The 1.8 route matrix already checks the status code each role gets on each route. This file
 * goes further: refusals must be indistinguishable from "not there" (same status, body and
 * headers), crafted ids and query strings must not widen a Level 1 user's view, case text must
 * come back escaped on every page that shows it, and a refused status change must change nothing.
 */
import { randomUUID } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  Client,
  CSRF_FAILED,
  describeWithDb,
  multipart,
  startTestApp,
  TINY_PNG,
  VALID_CASE,
  type Reply,
  type TestApp,
  type TestUser,
} from '../security/1.8-harness.js';

type Who = 'anonymous' | 'level1' | 'otherLevel1' | 'level2' | 'admin';

interface Filed {
  caseId: string;
  attachmentId: string;
}

interface Ctx {
  t: TestApp;
  as: Record<Who, Client>;
  users: Record<Exclude<Who, 'anonymous'>, TestUser>;
  /** level1's case with a PNG screenshot. */
  mine: Filed;
  /** otherLevel1's case with a PNG screenshot; level1 must never see it. */
  theirs: Filed;
  /** otherLevel1's second case, resolved by level2, so every status filter has one of theirs. */
  theirsResolved: string;
  /** level1's case whose text (and screenshot name) carries script payloads. */
  xss: Filed;
}

/** Text only otherLevel1's cases contain, to spot a leak anywhere in a page. */
const THEIR_MARKER = 'ZEBRA-OTHER-USER-ONLY';

/**
 * Script payloads: a plain <script>, a double-quote attribute break-out into an <img onerror>,
 * a single-quote attribute break-out into an event handler, and a </textarea> break-out.
 * `n` tags which field the payload came from, so each field can be checked separately.
 */
const payload = (n: number) =>
  `<script>alert(${n})</script> "><img src=x onerror=alert(${n})> ` +
  `' onmouseover='alert(${n})' </textarea><script>alert(${n})</script>`;

/** How each payload must look once escaped (what the page should contain instead). */
const escapedPayload = (n: number) => [
  `&lt;script&gt;alert(${n})&lt;/script&gt;`,
  `&quot;&gt;&lt;img src=x onerror=alert(${n})&gt;`,
  `&#39; onmouseover=&#39;alert(${n})&#39;`,
  `&lt;/textarea&gt;&lt;script&gt;alert(${n})&lt;/script&gt;`,
];

/** Pieces of the payloads that must never appear unescaped in a page. */
const RAW_MARKERS = ['<script>alert(', '<img src=x', "' onmouseover='", '</textarea><script'];

const XSS_CASE = {
  problem: `${payload(1)} The printer on floor 3 shows error E42 and will not print.`,
  recent_events: `${payload(2)} Toner was replaced yesterday afternoon.`,
  what_was_tried: `${payload(3)} Power cycled it twice and reseated the toner.`,
};
const XSS_RESOLUTION = `${payload(4)} Replaced the fuser unit.`;
/** The screenshot's original name is shown in the img alt text. */
const XSS_FILENAME = "x' onmouseover='alert(5)' y.png";
const ESCAPED_FILENAME = 'x&#39; onmouseover=&#39;alert(5)&#39; y.png';

/**
 * Fails if `html` contains markup that came from case text: any raw payload fragment, a script
 * element that runs alert, an img that is not one of our screenshots, or an on* event handler
 * outside a double-quoted attribute value (escaped text can't close the quotes, so stripping
 * quoted values first leaves only real attributes).
 */
function expectNoInjectedMarkup(page: string, html: string): void {
  for (const raw of RAW_MARKERS) {
    expect([page, raw, html.includes(raw)]).toEqual([page, raw, false]);
  }
  for (const [tag] of html.matchAll(/<[a-zA-Z][^>]*>/g)) {
    const outsideQuotes = tag.replace(/"[^"]*"/g, '""');
    expect([page, tag, /\son[a-z]+\s*=/i.test(outsideQuotes)]).toEqual([page, tag, false]);
    if (/^<img\b/i.test(tag))
      expect([page, tag]).toEqual([
        page,
        // A screenshot, or the fixed logo in the page header (src/views/brand.ts).
        expect.stringMatching(
          /^(?:<img class="screenshot" src="\/cases\/|<img src="\/static\/brand\/logo\.svg" alt="Triago" width="136" height="34">$)/,
        ),
      ]);
  }
}

function expectEscaped(page: string, html: string, fields: number[]): void {
  for (const n of fields) {
    for (const escaped of escapedPayload(n)) {
      expect([page, escaped, html.includes(escaped)]).toEqual([page, escaped, true]);
    }
  }
}

/** The page's CSP must not let injected script run even if escaping ever failed. */
function expectStrictCsp(page: string, headers: IncomingHttpHeaders): void {
  const csp = String(headers['content-security-policy'] ?? '');
  expect([page, csp]).toEqual([page, expect.stringContaining("script-src 'self'")]);
  expect([page, csp]).toEqual([page, expect.stringContaining("script-src-attr 'none'")]);
  expect([page, /unsafe-/i.test(csp)]).toEqual([page, false]);
  expect([page, /(^|[\s;])\*(;|\s|$)/.test(csp)]).toEqual([page, false]);
}

/**
 * Everything a client can observe about a reply, apart from the clock. Two refusals with the
 * same fingerprint can't be told apart, so the refusal says nothing about whether the id exists.
 */
function fingerprint(r: Reply) {
  const headers = { ...r.headers };
  delete headers.date;
  return { status: r.status, headers, body: r.text };
}

async function post(client: Client, path: string, form: Record<string, string>): Promise<Reply> {
  const token = await client.csrfToken();
  return client.request('POST', path, { form, headers: { 'x-csrf-token': token } });
}

/** Files a case through POST /cases (multipart, as the form's script does) and returns its ids. */
async function fileCase(
  t: TestApp,
  client: Client,
  fields: Record<string, string>,
  filename = 'shot.png',
): Promise<Filed> {
  const token = await client.csrfToken();
  const { body, contentType } = multipart(fields, {
    field: 'screenshot',
    filename,
    type: 'image/png',
    bytes: TINY_PNG,
  });
  const created = await client.request('POST', '/cases', {
    body,
    headers: { 'content-type': contentType, 'x-csrf-token': token },
  });
  expect(created.status).toBe(303);
  const caseId = /^\/cases\/([0-9a-f-]{36})(?:\?logged=1)?$/.exec(
    String(created.headers.location),
  )?.[1];
  if (!caseId) throw new Error(`no case id in ${String(created.headers.location)}`);
  const { rows } = await t.db.query<{ id: string }>(
    'SELECT id FROM attachments WHERE case_id = $1',
    [caseId],
  );
  expect(rows).toHaveLength(1);
  return { caseId, attachmentId: rows[0]!.id };
}

/** Every column of every case, to prove a refused request changed nothing. */
const snapshotCases = async (t: TestApp) =>
  (await t.db.query('SELECT * FROM cases ORDER BY id')).rows;

describeWithDb('2.6 case access and escaping (real app, real database)', () => {
  let ctx: Ctx;

  beforeAll(async () => {
    const t = await startTestApp('test_1_8_t2_6_case_access');
    const otherLevel1 = await t.addUser('level1');
    const users = { ...t.users, otherLevel1 };
    // Each person browses from their own address, so the shared login limiters never interfere.
    const as = {
      anonymous: t.client('127.0.26.1'),
      level1: await t.client('127.0.26.2').signIn(users.level1),
      otherLevel1: await t.client('127.0.26.3').signIn(users.otherLevel1),
      level2: await t.client('127.0.26.4').signIn(users.level2),
      admin: await t.client('127.0.26.5').signIn(users.admin),
    };

    const mine = await fileCase(t, as.level1, VALID_CASE);
    const theirCase = {
      ...VALID_CASE,
      problem: `${THEIR_MARKER} laptop will not join the office wifi network.`,
    };
    const theirs = await fileCase(t, as.otherLevel1, theirCase);
    const second = await fileCase(t, as.otherLevel1, theirCase);
    const resolved = await post(as.level2, `/cases/${second.caseId}/status`, {
      status: 'resolved',
      resolution: `${THEIR_MARKER} reset the network adapter.`,
    });
    expect(resolved.status).toBe(303);
    const xss = await fileCase(t, as.level1, XSS_CASE, XSS_FILENAME);

    ctx = { t, as, users, mine, theirs, theirsResolved: second.caseId, xss };
  }, 60_000);

  afterAll(async () => {
    await ctx?.t.close();
  });

  describe("another person's case, a missing case and a malformed id give the same 404", () => {
    it('GET /cases/:caseId', async () => {
      const { as, theirs, theirsResolved } = ctx;
      const baseline = await as.level1.request('GET', `/cases/${randomUUID()}`);
      expect(baseline.status).toBe(404);
      expect(baseline.json()).toEqual({ error: 'Not found' });

      const probes = [
        `/cases/${theirs.caseId}`,
        `/cases/${theirsResolved}`,
        `/cases/${theirs.caseId.toUpperCase()}`, // Postgres reads uuids case-insensitively
        `/cases/${theirs.caseId}?owner=me&as=level2`,
        `/cases/${randomUUID()}`,
        '/cases/not-a-uuid',
        '/cases/12345',
        `/cases/${encodeURIComponent("' OR '1'='1")}`,
        `/cases/${theirs.caseId.slice(0, 35)}`,
      ];
      for (const path of probes) {
        const reply = await as.level1.request('GET', path);
        expect([path, fingerprint(reply)]).toEqual([path, fingerprint(baseline)]);
        expect(reply.text).not.toContain(THEIR_MARKER);
      }

      // Control: the same id really is a readable case, for its owner and for Level 2.
      expect((await as.otherLevel1.request('GET', `/cases/${theirs.caseId}`)).status).toBe(200);
      expect((await as.level2.request('GET', `/cases/${theirs.caseId}`)).status).toBe(200);
    });

    it('GET /cases/:caseId/attachments/:attachmentId', async () => {
      const { as, mine, theirs } = ctx;
      const at = (c: string, a: string) => `/cases/${c}/attachments/${a}`;
      // The same baseline as the case page: a refusal there and here look alike too.
      const baseline = await as.level1.request('GET', `/cases/${randomUUID()}`);
      expect(baseline.status).toBe(404);

      const probes = [
        at(theirs.caseId, theirs.attachmentId), // their screenshot
        at(mine.caseId, theirs.attachmentId), // my case, their screenshot
        at(theirs.caseId, mine.attachmentId), // their case, my screenshot
        at(mine.caseId, randomUUID()), // my case, no such screenshot
        at(randomUUID(), mine.attachmentId), // my screenshot under a case that does not exist
        at(randomUUID(), randomUUID()),
        at('not-a-uuid', theirs.attachmentId),
        at(theirs.caseId, 'not-a-uuid'),
        at(theirs.caseId.toUpperCase(), theirs.attachmentId.toUpperCase()),
        `${at(theirs.caseId, theirs.attachmentId)}?download=1`,
      ];
      for (const path of probes) {
        const reply = await as.level1.request('GET', path);
        expect([path, fingerprint(reply)]).toEqual([path, fingerprint(baseline)]);
      }

      // Level 2 reads every case, but a screenshot only under its own case.
      const l2Baseline = await as.level2.request('GET', `/cases/${randomUUID()}`);
      for (const path of [
        at(mine.caseId, theirs.attachmentId),
        at(theirs.caseId, mine.attachmentId),
      ]) {
        const reply = await as.level2.request('GET', path);
        expect([path, fingerprint(reply)]).toEqual([path, fingerprint(l2Baseline)]);
      }
    });
  });

  it('a screenshot is served to its owner, Level 2 and admin, and to no other Level 1', async () => {
    const { as, mine } = ctx;
    const path = `/cases/${mine.caseId}/attachments/${mine.attachmentId}`;
    const notFound = await as.otherLevel1.request('GET', `/cases/${randomUUID()}`);

    const other = await as.otherLevel1.request('GET', path);
    expect(fingerprint(other)).toEqual(fingerprint(notFound));
    expect(other.text).not.toBe(TINY_PNG.toString('utf8'));

    for (const who of ['level1', 'level2', 'admin'] as const) {
      const r = await as[who].request('GET', path);
      expect([who, r.status]).toEqual([who, 200]);
      expect(r.headers['content-type']).toBe('image/png');
      expect(r.headers['content-length']).toBe(String(TINY_PNG.length));
      expect(r.text).toBe(TINY_PNG.toString('utf8'));
      expect(r.headers['x-content-type-options']).toBe('nosniff');
      expect(r.headers['cache-control']).toMatch(/\bno-store\b/);
      expect(r.headers['cache-control']).toMatch(/\bprivate\b/);
      expect(r.headers['content-disposition']).toBe('inline; filename="screenshot.png"');
      expect(r.headers['content-security-policy']).toMatch(/default-src 'none'/);
    }

    // The client-chosen name never reaches a response header.
    const xss = await as.level1.request(
      'GET',
      `/cases/${ctx.xss.caseId}/attachments/${ctx.xss.attachmentId}`,
    );
    expect(xss.status).toBe(200);
    expect(xss.headers['content-disposition']).toBe('inline; filename="screenshot.png"');
  });

  describe('script in case text is escaped wherever it is shown', () => {
    const pages = () =>
      [
        ['level1 list', ctx.as.level1, '/cases', [1]],
        ['level1 list filtered', ctx.as.level1, '/cases?status=new', [1]],
        ['level1 detail', ctx.as.level1, `/cases/${ctx.xss.caseId}`, [1, 2, 3]],
        ['level2 list', ctx.as.level2, '/cases', [1]],
        ['level2 detail', ctx.as.level2, `/cases/${ctx.xss.caseId}`, [1, 2, 3]],
        ['admin detail', ctx.as.admin, `/cases/${ctx.xss.caseId}`, [1, 2, 3]],
      ] as const;

    it('on the Level 1 and Level 2 list and detail pages, under a strict CSP', async () => {
      for (const [page, client, path, fields] of pages()) {
        const r = await client.request('GET', path);
        expect([page, r.status]).toEqual([page, 200]);
        expect(r.headers['content-type']).toMatch(/^text\/html/);
        expectNoInjectedMarkup(page, r.text);
        if (page.includes('list')) {
          // The list shows the problem text as a title cut to 80 characters, so only the start
          // of the payload is on the page. It must still be escaped (and no raw markup, above).
          for (const n of fields) {
            expect([page, r.text.includes(escapedPayload(n)[0]!)]).toEqual([page, true]);
          }
        } else {
          expectEscaped(page, r.text, [...fields]);
        }
        if (page.includes('detail')) expect(r.text).toContain(ESCAPED_FILENAME);
        expectStrictCsp(page, r.headers);
      }
    });

    it('in a blocked submission, where the form shows the text back', async () => {
      const r = await post(ctx.as.level1, '/cases', {
        problem: XSS_CASE.problem,
        recent_events: payload(2),
        what_was_tried: '',
      });
      expect(r.status).toBe(400);
      expectNoInjectedMarkup('blocked form', r.text);
      expectEscaped('blocked form', r.text, [1, 2]);
      expectStrictCsp('blocked form', r.headers);
    });

    it('in the resolution note, on both detail pages and in a refused status form', async () => {
      const { as, xss } = ctx;
      // A refused change (no such status) shows the typed note back in the form.
      const refused = await post(as.level2, `/cases/${xss.caseId}/status`, {
        status: '"><script>alert(6)</script>',
        resolution: XSS_RESOLUTION,
      });
      expect(refused.status).toBe(400);
      expectNoInjectedMarkup('refused status form', refused.text);
      expectEscaped('refused status form', refused.text, [1, 2, 3, 4]);
      expect(refused.text).not.toContain('alert(6)</script>');
      expectStrictCsp('refused status form', refused.headers);

      const saved = await post(as.level2, `/cases/${xss.caseId}/status`, {
        status: 'resolved',
        resolution: XSS_RESOLUTION,
      });
      expect(saved.status).toBe(303);

      for (const [page, client] of [
        ['level1 detail, resolved', as.level1],
        ['level2 detail, resolved', as.level2],
      ] as const) {
        const r = await client.request('GET', `/cases/${xss.caseId}?updated=1`);
        expect([page, r.status]).toEqual([page, 200]);
        expectNoInjectedMarkup(page, r.text);
        expectEscaped(page, r.text, [1, 2, 3, 4]);
        expectStrictCsp(page, r.headers);
      }
      // Level 2's page has the note twice: shown, and in the status form's textarea.
      const l2 = await as.level2.request('GET', `/cases/${xss.caseId}`);
      expect(l2.text.split(escapedPayload(4)[0]!).length - 1).toBe(4); // 2 script tags x 2 places
    });
  });

  it("the Level 1 list never shows another person's cases, whatever the query string", async () => {
    const { as, t, users, theirs, theirsResolved } = ctx;
    const myCount = (
      await t.db.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM cases WHERE created_by = $1',
        [users.level1.id],
      )
    ).rows[0]!.n;
    const theirId = users.otherLevel1.id;

    const queries = [
      '',
      '?status=new',
      '?status=in_progress',
      '?status=resolved',
      '?status=all',
      '?status=new&status=resolved',
      '?status[]=new&status[]=resolved',
      '?status[$ne]=x',
      `?owner=${theirId}`,
      `?created_by=${theirId}`,
      `?createdBy=${theirId}`,
      `?created_by=${theirId}&status=new`,
      '?scope=all',
      '?all=1',
      '?status=new%27%20OR%20%271%27%3D%271',
      '?status=resolved%27%3B--',
      `?status=new&createdBy=&createdBy=${theirId}`,
      '?__proto__[status]=resolved',
      '?status=NEW',
    ];
    for (const q of queries) {
      const r = await as.level1.request('GET', `/cases${q}`);
      expect([q, r.status]).toEqual([q, 200]);
      expect([q, r.text.includes(THEIR_MARKER)]).toEqual([q, false]);
      expect([q, r.text.includes(theirs.caseId)]).toEqual([q, false]);
      expect([q, r.text.includes(theirsResolved)]).toEqual([q, false]);
      // The totals above the list count only the caller's own cases too.
      expect([q, r.text.includes(`You have logged ${myCount} cases`)]).toEqual([q, true]);
    }

    // Control: Level 2 does see their cases, so the marker check above can fail.
    const l2 = await as.level2.request('GET', '/cases?status=resolved');
    expect(l2.text).toContain(THEIR_MARKER);
    expect(l2.text).toContain(theirsResolved);
  });

  it('only Level 2 can change a status; a refused attempt changes nothing', async () => {
    const { as, t, mine, theirs } = ctx;
    const before = await snapshotCases(t);
    const forged = {
      status: 'resolved',
      resolution: 'forged resolution',
      assign_to_me: '1',
    };

    const attempts: [Who, string][] = [
      ['level1', mine.caseId], // even on your own case
      ['level1', theirs.caseId],
      ['level1', randomUUID()],
      ['level1', 'not-a-uuid'],
      ['otherLevel1', mine.caseId],
      ['admin', mine.caseId],
      ['admin', theirs.caseId],
      ['admin', randomUUID()],
    ];
    const denied = await post(as.level1, `/cases/${mine.caseId}/status`, forged);
    expect(denied.status).toBe(403);
    // A 403 from the permission check, not from a missing CSRF token.
    expect(denied.json()).not.toEqual(CSRF_FAILED);
    expect(denied.json()).toEqual({ error: 'You do not have permission to do that' });

    for (const [who, caseId] of attempts) {
      for (const body of [forged, { status: 'in_progress' }, { status: 'new', resolution: '' }]) {
        const r = await post(as[who], `/cases/${caseId}/status`, body);
        // Same answer whether or not the case exists or is theirs: nothing to probe.
        expect([who, caseId, fingerprint(r)]).toEqual([who, caseId, fingerprint(denied)]);
      }
    }
    expect((await post(as.anonymous, `/cases/${mine.caseId}/status`, forged)).status).toBe(401);
    expect(await snapshotCases(t)).toEqual(before);

    // Control: Level 2 can, and it shows in the database.
    const ok = await post(as.level2, `/cases/${mine.caseId}/status`, { status: 'in_progress' });
    expect(ok.status).toBe(303);
    expect(ok.headers.location).toBe(`/cases/${mine.caseId}?updated=1`);
    const { rows } = await t.db.query<{ status: string }>(
      'SELECT status FROM cases WHERE id = $1',
      [mine.caseId],
    );
    expect(rows[0]!.status).toBe('in_progress');

    // Level 2 on a case that does not exist gets the plain 404.
    const missing = await post(as.level2, `/cases/${randomUUID()}/status`, { status: 'new' });
    expect(missing.status).toBe(404);
  });
});
