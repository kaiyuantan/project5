/**
 * Case list page (task 2.5), an escaped template string like case-form.ts.
 * TODO(2.7): wrap the body in src/views/layout.* once it exists; this file carries its own shell.
 * The CSP allows no inline script or style, so the styles live in public/css/case-list.css.
 */
import { CASE_STATUSES, type CaseListResult, type CaseStatus } from '../queries.js';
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
  <link rel="stylesheet" href="/cases/assets/case-list.css">${extraHead}
  <script src="/cases/assets/page.js" defer></script>
</head>
<body>
  ${renderHeader({ ...header, ...(current ? { current } : {}) })}
  <main class="case-page">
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

/** The problem text on one line, cut to `max` characters. Used as the case's title. */
export function excerpt(text: string, max = 80): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max).trimEnd()}...` : flat;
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
            <td data-label="Assigned to">${c.assignedToName ? escapeHtml(c.assignedToName) : 'Nobody yet'}</td>
            <td data-label="Status">${statusBadge(c.status)}</td>
            <td data-label="Logged">${formatDate(c.createdAt)}</td>
          </tr>`,
    )
    .join('');

  const emptyText = filter
    ? 'No cases have this status.'
    : view.scope === 'all'
      ? 'There are no cases yet.'
      : 'You have not logged any cases yet.';
  const table =
    list.rows.length === 0
      ? `<p class="empty" role="status">${emptyText}</p>`
      : `<table class="case-table">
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
  const body = `<h1>${escapeHtml(heading)}</h1>
    <p class="case-count" role="status">${escapeHtml(summary)}</p>
    ${readOnly}
    <nav aria-label="Filter by status">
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
