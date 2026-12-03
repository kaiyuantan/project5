/**
 * Task 5.1 unit tests (no database): the migration copies docs/SCHEMA.md, the form input rules,
 * the rating form's escaping, and who sees the thumbs buttons on the suggestion panel.
 * The black-box tests against the real app are in tests/permissions/5.1-feedback-access.test.ts.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isSecureRouter } from '../../src/middleware/authz.js';
import { buildPolicy } from '../../src/permissions/policy.js';
import { createPrincipal, type Principal } from '../../src/permissions/principal.js';
import { permissions as casePermissions } from '../../src/modules/cases/permissions.js';
import { permissions as ragPermissions } from '../../src/modules/rag/permissions.js';
import { mountPath, router } from '../../src/modules/feedback/index.js';
import {
  MAX_REASON_CHARS,
  panelRatingFor,
  rateInputSchema,
  rateSuggestion,
  RATE_SQL,
} from '../../src/modules/feedback/ratings.js';
import { renderRatingForm } from '../../src/modules/feedback/views/rating-form.js';
import { renderSuggestionPanel } from '../../src/modules/rag/views/index.js';

const SUGGESTION = '33333333-3333-4333-8333-333333333333';
const XSS = '<script>alert(1)</script>"\'&';

const policy = buildPolicy([...casePermissions, ...ragPermissions]);
const make = (roles: string[]): Principal | null =>
  createPrincipal(
    {
      id: '00000000-0000-4000-8000-00000000000a',
      type: 'user',
      displayName: 'T',
      roles,
      active: true,
    },
    policy,
  );

describe('5.1 migration and module layout', () => {
  it('copies the feedback table SQL from docs/SCHEMA.md exactly', () => {
    const schema = readFileSync(join(process.cwd(), 'docs/SCHEMA.md'), 'utf8');
    const block = /## 5\.1 ratings[^\n]*\n```sql\n([\s\S]*?)```/.exec(schema)?.[1];
    expect(block).toContain('CREATE TABLE feedback');
    const files = readdirSync('src/db/migrations').filter((f) => /_5\.1_/.test(f));
    expect(files).toEqual(['20261203150000_5.1_feedback.sql']);
    const sql = readFileSync(join('src/db/migrations', files[0]!), 'utf8');
    expect(sql).toContain(block!.trim());
    // Later than every earlier migration, so it runs after 4.2 (suggestions).
    const all = readdirSync('src/db/migrations').sort();
    const rag = all.find((f) => /_4.2_/.test(f));
    expect(rag).toBeDefined();
    expect(all.indexOf(files[0]!)).toBeGreaterThan(all.indexOf(rag!));
  });

  it('declares no permissions of its own: suggestion:rate comes from the rag module', () => {
    expect(existsSync('src/modules/feedback/permissions.ts')).toBe(false);
    expect(ragPermissions.find((p) => p.key === 'suggestion:rate')?.grantedTo).toEqual(['level2']);
  });

  it('mounts a secure router at /feedback', () => {
    expect(mountPath).toBe('/feedback');
    expect(isSecureRouter(router)).toBe(true);
  });
});

describe('5.1 input rules', () => {
  const ok = (body: unknown) => rateInputSchema.safeParse(body).success;

  it('accepts up or down, with or without a reason; blank reason is none', () => {
    expect(rateInputSchema.parse({ rating: 'up' })).toEqual({ rating: 'up', reason: null });
    expect(rateInputSchema.parse({ rating: 'down', reason: '   ' })).toEqual({
      rating: 'down',
      reason: null,
    });
    expect(rateInputSchema.parse({ rating: 'down', reason: '  too vague \u0000' })).toEqual({
      rating: 'down',
      reason: 'too vague',
    });
  });

  it('rejects a missing, unknown or repeated rating and a non-text reason', () => {
    expect(ok({})).toBe(false);
    expect(ok({ rating: '1' })).toBe(false);
    expect(ok({ rating: 'sideways' })).toBe(false);
    expect(ok({ rating: ['up', 'down'] })).toBe(false);
    expect(ok({ rating: 'up', reason: ['a', 'b'] })).toBe(false);
    expect(ok({ rating: 'up', reason: 5 })).toBe(false);
  });

  it(`caps the reason at ${MAX_REASON_CHARS} characters`, () => {
    expect(ok({ rating: 'up', reason: 'x'.repeat(MAX_REASON_CHARS) })).toBe(true);
    expect(ok({ rating: 'up', reason: 'x'.repeat(MAX_REASON_CHARS + 1) })).toBe(false);
  });
});

describe('5.1 data access', () => {
  it('is one parameterised upsert that only writes for a readable suggestion', async () => {
    const calls: { sql: string; params: unknown[] | undefined }[] = [];
    const db = {
      query: async (sql: string, params?: unknown[]) => {
        calls.push({ sql, params });
        return { rows: [] };
      },
    };
    const input = {
      suggestionId: SUGGESTION,
      principalId: 'p',
      rating: -1 as const,
      reason: XSS,
      readAll: true,
    };
    expect(await rateSuggestion(input, db)).toBeNull();
    expect(calls).toEqual([{ sql: RATE_SQL, params: [SUGGESTION, 'p', -1, XSS, true] }]);
    expect(RATE_SQL).toMatch(/ON CONFLICT \(suggestion_id, principal_id\)\s+DO UPDATE/);
    expect(RATE_SQL).not.toContain(XSS);
  });
});

describe('5.1 rating form and panel', () => {
  it('escapes the reason, the token and marks the current choice', () => {
    const html = renderRatingForm({
      suggestionId: SUGGESTION,
      csrfToken: 'tok"en',
      current: { rating: -1, reason: XSS },
    });
    expect(html).not.toContain('<script');
    expect(html).toContain('value="&lt;script&gt;alert(1)&lt;/script&gt;&quot;&#39;&amp;"');
    expect(html).toContain('value="tok&quot;en"');
    expect(html).toContain(`action="/feedback/${SUGGESTION}"`);
    expect(html).toMatch(/value="down"[^>]*aria-pressed="true"/);
    expect(html).toMatch(/value="up"[^>]*aria-pressed="false"/);
    expect(html).toContain('You rated this not helpful.');
    expect(html).not.toMatch(/\sstyle=|\son\w+=/i);
  });

  it('shows no current choice before rating', () => {
    const html = renderRatingForm({ suggestionId: SUGGESTION, csrfToken: 't', current: null });
    expect(html).not.toContain('aria-pressed="true"');
    expect(html).not.toContain('You rated');
    expect(html).toContain('maxlength="500"');
  });

  it('only people with suggestion:rate get the thumbs (level2 yes; admin, level1, anonymous no)', async () => {
    const lookups: string[] = [];
    const lookup = async (s: string, p: string) => {
      lookups.push(`${s}/${p}`);
      return { rating: 1 as const, reason: null };
    };
    expect(await panelRatingFor(make(['level2']), SUGGESTION, lookup)).toEqual({
      current: { rating: 1, reason: null },
    });
    expect(await panelRatingFor(make(['admin']), SUGGESTION, lookup)).toBeUndefined();
    expect(await panelRatingFor(make(['level1']), SUGGESTION, lookup)).toBeUndefined();
    expect(await panelRatingFor(null, SUGGESTION, lookup)).toBeUndefined();
    expect(lookups).toHaveLength(1);
  });

  it('the panel shows the rating form only when given a rating', () => {
    const suggestion = {
      id: SUGGESTION,
      caseId: '11111111-1111-4111-8111-111111111111',
      body: 'Restart it',
      cited: [],
      noGoodMatch: false,
      model: null,
      createdAt: new Date(),
    };
    const opts = { csrfToken: 't', caseId: suggestion.caseId };
    expect(renderSuggestionPanel(suggestion, opts)).not.toContain('/feedback/');
    const rated = renderSuggestionPanel(suggestion, {
      ...opts,
      rating: { current: { rating: 1, reason: XSS } },
    });
    expect(rated).toContain(`action="/feedback/${SUGGESTION}"`);
    expect(rated).not.toContain('<script');
    expect(renderSuggestionPanel(null, { ...opts, rating: { current: null } })).not.toContain(
      '/feedback/',
    );
  });
});
