/**
 * Case list page (task 2.5), an escaped template string like case-form.ts.
 * TODO(2.7): wrap the body in src/views/layout.* once it exists; this file carries its own shell.
 * The CSP allows no inline script or style, so the styles live in public/css/case-list.css.
 */
import { CASE_STATUSES, type CaseListResult, type CaseStatus } from '../queries.js';
import { escapeHtml } from './case-form.js';

export const STATUS_LABELS: Record<CaseStatus, string> = {
  new: 'New',
  in_progress: 'In progress',
  resolved: 'Resolved',
};

/** The page frame shared by the list and detail pages. `nav` is trusted, already-escaped HTML. */
export function renderShell(title: string, body: string, nav: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)} - Triago</title>
  <link rel="stylesheet" href="/cases/assets/case-list.css">
</head>
<body>
  <main class="case-page">
    <nav class="case-nav" aria-label="Cases">${nav}</nav>
    ${body}
  </main>
</body>
</html>
`;
}

export function formatDate(date: Date): string {
  const iso = date.toISOString();
  return `<time datetime="${iso}">${iso.slice(0, 16).replace('T', ' ')} UTC</time>`;
}

export function statusBadge(status: CaseStatus): string {
  return `<span class="status status-${status}">${escapeHtml(STATUS_LABELS[status])}</span>`;
}

const EXCERPT_CHARS = 140;
function excerpt(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > EXCERPT_CHARS ? `${flat.slice(0, EXCERPT_CHARS)}...` : flat;
}

export interface CaseListView {
  /** Level 2 sees every case; Level 1 only their own. Changes the wording, not the data. */
  scope: 'own' | 'all';
  list: CaseListResult;
  filter?: CaseStatus | undefined;
  canCreate: boolean;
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
          <tr><th scope="col">Problem</th><th scope="col">Status</th><th scope="col">Logged</th></tr>
        </thead>
        <tbody>${rows}
        </tbody>
      </table>`;

  const create = view.canCreate ? `<a class="button" href="/cases/new">Log a case</a>` : '';
  const body = `<h1>${escapeHtml(heading)}</h1>
    <p class="case-count" role="status">${escapeHtml(summary)}</p>
    <nav aria-label="Filter by status">
      <ul class="filters">
        ${filters}
      </ul>
    </nav>
    ${table}`;
  return renderShell(heading, body, create);
}
