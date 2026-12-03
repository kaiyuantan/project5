// The case pages use the brand foundation (docs/BRAND-MIGRATION.md): shared head and header,
// brand components, tokens instead of hard-coded colours, and a short heading on the case page.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CaseDetail } from '../../src/modules/cases/queries.js';
import { renderCaseDetail } from '../../src/modules/cases/views/case-detail.js';
import { renderCaseForm } from '../../src/modules/cases/views/case-form.js';
import { caseTitle, renderCaseList } from '../../src/modules/cases/views/case-list.js';
import { renderRatingForm } from '../../src/modules/feedback/views/rating-form.js';
import { renderSuggestionPanel } from '../../src/modules/rag/views/suggestion-panel.js';
import { BRAND_HEAD } from '../../src/views/brand.js';
import { renderHeader } from '../../src/views/page-header.js';

const NASTY = '<script>alert(1)</script> "quoted" & \'single\'';

function detail(over: Partial<CaseDetail> = {}): CaseDetail {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    createdBy: '00000000-0000-4000-8000-0000000000a1',
    createdByName: 'Alice',
    assignedTo: null,
    assignedToName: null,
    problem:
      'Outlook on the front desk PC no longer shows the folder pane. Staff cannot see their shared mailboxes.',
    recentEvents: 'Windows updates overnight',
    whatWasTried: 'Restarted Outlook twice',
    status: 'in_progress',
    resolution: null,
    createdAt: new Date('2026-01-01T10:00:00Z'),
    updatedAt: new Date('2026-01-01T10:00:00Z'),
    resolvedAt: null,
    attachments: [],
    ...over,
  };
}

const detailView = (over: Partial<CaseDetail> = {}, canUpdateStatus = false) =>
  renderCaseDetail({
    detail: detail(over),
    csrfToken: 't',
    canUpdateStatus,
    backLabel: 'My cases',
    viewerId: 'x',
    canCreate: true,
  });

const pages = {
  form: renderCaseForm({
    csrfToken: 't',
    values: { problem: '', recent_events: '', what_was_tried: '' },
  }),
  list: renderCaseList({
    scope: 'own',
    list: { rows: [], counts: { new: 0, in_progress: 0, resolved: 0 } },
    canCreate: true,
    canUpdateStatus: false,
    csrfToken: 't',
  }),
  detail: detailView(),
};

describe('every case page loads the brand head before its own stylesheet', () => {
  it.each(Object.entries(pages))('%s', (_name, html) => {
    const head = html.slice(0, html.indexOf('</head>'));
    expect(head).toContain(BRAND_HEAD);
    const pageCss = head.search(/href="\/cases\/assets\/[a-z-]+\.css"/);
    expect(pageCss).toBeGreaterThan(head.indexOf('/static/css/components.css'));
    expect(html).toContain('<main id="main" class="page container">');
    expect(html).not.toContain('case-page');
    expect(html).not.toMatch(/<style|\sstyle=|\son[a-z]+=/i);
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)/i);
    expect(html).not.toMatch(/(?:src|href)="(?:https?:)?\/\//i);
  });
});

describe('page header', () => {
  const html = renderHeader({ csrfToken: 't"x', canCreate: true, current: 'cases' });

  it('has a skip link, the logo and the nav list with the current page marked', () => {
    expect(html.indexOf('<a class="skip-link" href="#main">')).toBe(0);
    expect(html).toContain('<header class="site-header">');
    expect(html).toContain('<a class="brand" href="/">');
    expect(html).toContain('src="/static/brand/logo.svg" alt="Triago"');
    expect(html).toContain('<ul class="site-nav">');
    expect(html).toContain('<a href="/cases" aria-current="page">My cases</a>');
    expect(html).toContain('<a href="/cases/new">Log a case</a>');
  });

  it('keeps Sign out as a POST form with the escaped CSRF token', () => {
    expect(html).toMatch(
      /<form method="post" action="\/logout" class="signout" data-signout>\s*<input type="hidden" name="_csrf" value="t&quot;x">\s*<button type="submit">Sign out<\/button>/,
    );
  });
});

describe('case page heading', () => {
  it('uses the whole text when it is short', () => {
    expect(caseTitle('  Printer   offline  ')).toBe('Printer offline');
  });

  it('uses the first sentence when it fits', () => {
    expect(caseTitle(detail().problem)).toBe(
      'Outlook on the front desk PC no longer shows the folder pane',
    );
    // "e.g." is too short to count as a sentence.
    expect(caseTitle('e.g. ' + 'word '.repeat(30))).not.toBe('e.g');
  });

  it('else cuts at a word boundary within 70 characters, with no "..."', () => {
    const t = caseTitle(
      'Printer on floor two shows offline for the whole team and nobody can print since the move last week',
    );
    expect(t).toBe('Printer on floor two shows offline for the whole team and nobody can');
    expect(t.length).toBeLessThanOrEqual(70);
    expect(caseTitle('x'.repeat(200))).toHaveLength(70);
  });

  it('shows the short title as the h1 and the whole problem text, escaped, below it', () => {
    const html = detailView({ problem: `${NASTY} ${'and more words '.repeat(10)}` });
    expect(html).not.toContain('<script>alert');
    expect(html).toMatch(
      /<h1>&lt;script&gt;alert\(1\)&lt;\/script&gt; &quot;quoted&quot;[^<]*<\/h1>/,
    );
    expect(html).not.toMatch(/<h1>[^<]*\.\.\.<\/h1>/);
    expect(html).toMatch(
      /<h2>Problem<\/h2>\s*<p class="prose">&lt;script&gt;[^<]*more words <\/p>/,
    );
  });

  it('shows the status badge under the heading, labelled for screen readers', () => {
    expect(pages.detail).toContain(
      '<p class="case-status"><span class="visually-hidden">Status: </span><span class="status status-in_progress">In progress</span></p>',
    );
  });

  it('puts the details and text blocks in cards', () => {
    expect(pages.detail).toContain('<dl class="meta">');
    expect(pages.detail).toContain('<section class="card detail-block">');
  });
});

describe('case list', () => {
  it('uses the brand table, page title and empty state', () => {
    expect(pages.list).toContain('<div class="page-title">');
    expect(pages.list).toContain('<div class="empty">');
    expect(pages.list).toContain('<a class="button" href="/cases/new">Log a case</a>');
  });

  it('has no "Log a case" button for people who cannot create cases', () => {
    const html = renderCaseList({
      scope: 'all',
      list: { rows: [], counts: { new: 0, in_progress: 0, resolved: 0 } },
      canCreate: false,
      canUpdateStatus: true,
      csrfToken: 't',
    });
    expect(html).not.toContain('class="button" href="/cases/new"');
  });
});

describe('case form', () => {
  it('uses brand cards and a full-width primary button, and keeps the checklist hooks', () => {
    expect(pages.form).toContain('class="card case-form form-stack" id="case-form"');
    expect(pages.form).toContain('<aside class="card checklist"');
    expect(pages.form).toContain(
      '<button type="submit" class="button primary block">Submit case</button>',
    );
    expect(pages.form).toMatch(/data-checklist="problem" data-min-chars="\d+"/);
  });
});

describe('suggestion panel and rating', () => {
  const opts = { csrfToken: 't', caseId: '11111111-1111-4111-8111-111111111111' };

  it('is a card with brand buttons and carries no stylesheet of its own', () => {
    const empty = renderSuggestionPanel(null, opts);
    expect(empty).toContain('<section class="card suggestion-panel"');
    expect(empty).toContain('<div class="empty suggestion-empty">');
    expect(empty).toContain('class="button suggestion-button">Get suggestions</button>');
    expect(empty).not.toContain('<link');
  });

  it('marks "no good match" as a warning alert', () => {
    const html = renderSuggestionPanel(
      {
        id: 's',
        caseId: opts.caseId,
        body: 'Try this',
        cited: [],
        noGoodMatch: true,
        model: null,
        createdAt: new Date(),
      },
      opts,
    );
    expect(html).toContain('class="alert alert-warning suggestion-nomatch" role="status"');
  });

  it('rating buttons are 44px brand buttons that show the pressed state', () => {
    const html = renderRatingForm({
      suggestionId: 's',
      csrfToken: 't',
      current: { rating: 1, reason: null },
    });
    expect(html).toContain('class="button secondary rating-up" aria-pressed="true"');
    expect(html).toContain('class="button secondary rating-down" aria-pressed="false"');
  });
});

describe('page stylesheets use tokens only', () => {
  const files = ['cases.css', 'case-list.css', 'case-checklist.css', 'suggestions.css'];
  it.each(files)('%s has no hard-coded colours and no rules the foundation provides', (file) => {
    const css = readFileSync(join(process.cwd(), 'src/public/css', file), 'utf8');
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(css).not.toMatch(/\brgba?\(|\bhsla?\(/i);
    expect(css).not.toMatch(/:root\s*\{/);
    expect(css).not.toMatch(/(^|\n)\s*body\s*\{/);
    expect(css).not.toMatch(/\.site-header|\.case-page|button\.primary\s*\{/);
  });
});
