/**
 * Case list page (task 2.5), an escaped template string like case-form.ts.
 * The look comes from the brand foundation (BRAND_HEAD: base.css and components.css, see
 * docs/BRAND.md); public/css/case-list.css only adds what is specific to the list and case pages.
 * The CSP allows no inline script or style, so the styles live in files.
 */
import { CASE_STATUSES, type CaseListResult, type CaseStatus } from '../queries.js';
import { BRAND_HEAD } from '../../../views/brand.js';
import { renderHeader } from '../../../views/page-header.js';
import { escapeHtml } from './case-form.js';

export const STATUS_LABELS: Record<CaseStatus, string> = {
  new: 'New',
  in_progress: 'In progress',
  resolved: 'Resolved',
};

/** Shown to anyone who can read cases but not change their status (no permission is added). */
export const READ_ONLY_NOTE =
  'You can read cases here but not change their status. Only support staff who can triage cases have that control.';

/** What the header needs to show the right links. */
export interface HeaderView {
  csrfToken: string;
  /** "All cases" for people who can read every case, else "My cases". */
  casesLabel: string;
  canCreate: boolean;
  /** Shows the "Dashboard" link. Decided by can(principal, 'report:read'). */
  canViewDashboard?: boolean;
}

/** The page frame shared by the list and detail pages: header with Sign out, then the body. */
export function renderShell(
  title: string,
  body: string,
  header: HeaderView,
  current?: 'cases' | 'new',
  /** Extra tags for the head (fixed strings from our own code, never user text). */
  extraHead = '',
): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)} - Triago</title>
  ${BRAND_HEAD}
  <link rel="stylesheet" href="/cases/assets/case-list.css">${extraHead}
  <script src="/cases/assets/page.js" defer></script>
</head>
<body>
  ${renderHeader({ ...header, ...(current ? { current } : {}) })}
  <main id="main" class="page container">
    ${body}
  </main>
</body>
</html>
`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * A short UTC date such as "3 Dec 2026, 07:43 UTC" that fits one line in a narrow column.
 * The exact ISO value stays in the datetime attribute and the tooltip.
 */
export function formatDate(date: Date): string {
  const iso = date.toISOString();
  const text = `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}, ${iso.slice(11, 16)} UTC`;
  return `<time datetime="${iso}" title="${iso}">${text}</time>`;
}

export function statusBadge(status: CaseStatus): string {
  return `<span class="status status-${status}">${escapeHtml(STATUS_LABELS[status])}</span>`;
}

/** The problem text on one line, cut to `max` characters. Used as the link text in the list. */
export function excerpt(text: string, max = 80): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max).trimEnd()}...` : flat;
}

/**
 * A short heading for the case page, made from the problem text (not escaped: escape it where
 * it is used). The whole text if it is short; else its first sentence if that fits; else the
 * words that fit in `max` characters, cut at a space and without "...", because the full
 * problem text is shown in its own section right below the heading.
 */
export function caseTitle(text: string, max = 70): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  // A sentence of at least 20 characters, so "e.g." or "No." does not end it, and a little
  // over `max` is fine: a whole sentence reads better than a cut one.
  const sentence = /^(.{20,}?[.!?])(?=\s)/.exec(flat)?.[1];
  if (sentence && sentence.length <= max + 20) return sentence.replace(/\.$/, '');
  const cut = flat.slice(0, max + 1);
  const space = cut.lastIndexOf(' ');
  // One very long word (a path, a URL): cut it rather than return almost nothing.
  const words = space > max / 2 ? cut.slice(0, space) : flat.slice(0, max);
  return words.replace(/[\s,;:(\-–—]+$/, '');
}

export interface CaseListView {
  /** Level 2 sees every case; Level 1 only their own. Changes the wording, not the data. */
  scope: 'own' | 'all';
  list: CaseListResult;
  filter?: CaseStatus | undefined;
  canCreate: boolean;
  /** Shows the read-only note when false. Decided by can(principal, 'case:update:status'). */
  canUpdateStatus: boolean;
  /** Shows the "Dashboard" link in the header. Decided by can(principal, 'report:read'). */
  canViewDashboard?: boolean;
  csrfToken: string;
}

export function renderCaseList(view: CaseListView): string {
  const { list, filter } = view;
  const total = CASE_STATUSES.reduce((sum, s) => sum + list.counts[s], 0);
  const heading = view.scope === 'all' ? 'All cases' : 'My cases';
  const noun = total === 1 ? 'case' : 'cases';
  const summary =
    view.scope === 'all' ? `${total} ${noun} in total` : `You have logged ${total} ${noun}`;

  const current = (on: boolean) => (on ? ' aria-current="true"' : '');
  const filters = [
    `<li><a href="/cases"${current(!filter)}>All (${total})</a></li>`,
    ...CASE_STATUSES.map(
      (s) =>
        `<li><a href="/cases?status=${s}"${current(filter === s)}>${escapeHtml(STATUS_LABELS[s])} (${list.counts[s]})</a></li>`,
    ),
  ].join('\n        ');

  const rows = list.rows
    .map(
      (c) => `
          <tr>
            <td data-label="Problem"><a href="/cases/${escapeHtml(c.id)}">${escapeHtml(excerpt(c.problem))}</a></td>
            <td data-label="Logged by">${escapeHtml(c.createdByName)}</td>
            <td data-label="Assigned to">${c.assignedToName ? escapeHtml(c.assignedToName) : '<span class="text-muted">Nobody yet</span>'}</td>
            <td data-label="Status">${statusBadge(c.status)}</td>
            <td data-label="Logged">${formatDate(c.createdAt)}</td>
          </tr>`,
    )
    .join('');

  const emptyText = filter
    ? 'No cases have this status. Choose All to see every case.'
    : view.scope === 'all'
      ? 'There are no cases yet. New cases appear here as soon as they are logged.'
      : 'You have not logged any cases yet. Log one when something needs Level 2.';
  // The one "Log a case" button: in the empty state when there is nothing to list, else in the
  // title row. Only for people who may create cases.
  const logButton = '<a class="button" href="/cases/new">Log a case</a>';
  const emptyAction = view.canCreate && !filter ? `\n        ${logButton}` : '';
  const table =
    list.rows.length === 0
      ? `<div class="empty">
        <h2>${filter ? 'No cases with this status' : 'No cases yet'}</h2>
        <p role="status">${emptyText}</p>${emptyAction}
      </div>`
      : `<table class="table case-table">
        <caption class="visually-hidden">${escapeHtml(heading)}, newest first</caption>
        <thead>
          <tr><th scope="col">Problem</th><th scope="col">Logged by</th><th scope="col">Assigned to</th><th scope="col">Status</th><th scope="col">Logged</th></tr>
        </thead>
        <tbody>${rows}
        </tbody>
      </table>`;

  const readOnly = view.canUpdateStatus
    ? ''
    : `<p class="hint read-only-note">${READ_ONLY_NOTE}</p>`;
  const action = view.canCreate && list.rows.length > 0 ? `\n      ${logButton}` : '';
  const body = `<div class="page-title">
      <div>
        <h1>${escapeHtml(heading)}</h1>
        <p class="case-count" role="status">${escapeHtml(summary)}</p>
      </div>${action}
    </div>
    ${readOnly}
    <nav aria-label="Filter by status" class="case-filters">
      <ul class="filters">
        ${filters}
      </ul>
    </nav>
    ${table}`;
  return renderShell(
    heading,
    body,
    {
      csrfToken: view.csrfToken,
      casesLabel: heading,
      canCreate: view.canCreate,
      canViewDashboard: view.canViewDashboard ?? false,
    },
    'cases',
  );
}
