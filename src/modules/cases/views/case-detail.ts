/** Case detail page (task 2.5): the four details, the screenshot, and (Level 2) the status form. */
import { CASE_STATUSES, type CaseDetail } from '../queries.js';
import { escapeHtml } from './case-form.js';
import {
  caseTitle,
  formatDate,
  READ_ONLY_NOTE,
  renderShell,
  statusBadge,
  STATUS_LABELS,
} from './case-list.js';

export interface CaseDetailView {
  detail: CaseDetail;
  csrfToken: string;
  /** Shows the status form. Decided by can(principal, 'case:update:status'). */
  canUpdateStatus: boolean;
  /** Text for the "back" link, and the viewer's own id (to show "assigned to you"). */
  backLabel: string;
  viewerId: string;
  notice?: string | undefined;
  /** Just logged by this person: shows a "Log another case" link (if they may create cases). */
  logged?: boolean | undefined;
  canCreate: boolean;
  /** Shows the "Dashboard" link in the header. Decided by can(principal, 'report:read'). */
  canViewDashboard?: boolean;
  /** Message and form values after a refused status change. */
  error?: string | undefined;
  draft?: { status: string; resolution: string } | undefined;
  /**
   * The suggestion panel (4.5), already rendered and escaped by the rag module. Only set for
   * viewers with suggestion:read, so Level 1 pages never carry it.
   */
  suggestionPanel?: string | undefined;
}

/** Stylesheet for the suggestion panel, served by the rag module behind suggestion:read. */
const SUGGESTION_CSS = '\n  <link rel="stylesheet" href="/suggestions/assets/suggestions.css">';

function section(title: string, text: string): string {
  return `<section class="card detail-block">
      <h2>${escapeHtml(title)}</h2>
      <p class="prose">${escapeHtml(text)}</p>
    </section>`;
}

function statusForm(view: CaseDetailView): string {
  const { detail } = view;
  const current = view.draft?.status ?? detail.status;
  const resolution = view.draft?.resolution ?? detail.resolution ?? '';
  const options = CASE_STATUSES.map(
    (s) =>
      `<option value="${s}"${s === current ? ' selected' : ''}>${escapeHtml(STATUS_LABELS[s])}</option>`,
  ).join('');
  const error = view.error
    ? `<p class="alert alert-error" id="status-error" role="alert">${escapeHtml(view.error)}</p>`
    : '';
  const describedBy = `resolution-hint${view.error ? ' status-error' : ''}`;
  const assign =
    detail.assignedTo === view.viewerId
      ? '<p class="hint">Assigned to you.</p>'
      : `<div class="field check">
          <input type="checkbox" id="assign_to_me" name="assign_to_me" value="1">
          <label for="assign_to_me">Assign this case to me</label>
        </div>`;
  return `<section class="card detail-block" aria-labelledby="status-title">
      <h2 id="status-title">Change status</h2>
      ${error}
      <form method="post" action="/cases/${escapeHtml(detail.id)}/status" class="status-form form-stack" novalidate>
        <input type="hidden" name="_csrf" value="${escapeHtml(view.csrfToken)}">
        <div class="field">
          <label for="status">Status</label>
          <select id="status" name="status" required>${options}</select>
        </div>
        <div class="field">
          <label for="resolution">What fixed it</label>
          <p class="hint" id="resolution-hint">Required when the status is Resolved. It is saved on the case so anyone opening it can see what fixed it.</p>
          <textarea id="resolution" name="resolution" rows="4" aria-describedby="${describedBy}"${view.error ? ' aria-invalid="true"' : ''}>${escapeHtml(resolution)}</textarea>
        </div>
        ${assign}
        <div><button type="submit" class="primary">Save</button></div>
      </form>
    </section>`;
}

export function renderCaseDetail(view: CaseDetailView): string {
  const { detail } = view;
  const id = escapeHtml(detail.id);
  const notice = view.notice
    ? `<p class="notice" role="status">${escapeHtml(view.notice)}</p>`
    : '';

  const screenshots =
    detail.attachments.length === 0
      ? '<p class="hint">No screenshot was attached.</p>'
      : detail.attachments
          .map((a) => {
            const src = `/cases/${id}/attachments/${escapeHtml(a.id)}`;
            return `<a class="screenshot-link" href="${src}"><img class="screenshot" src="${src}" alt="Screenshot attached to this case (${escapeHtml(a.originalName)})"></a>`;
          })
          .join('\n      ');

  const resolution = detail.resolution
    ? section('What fixed it', detail.resolution)
    : detail.status === 'resolved'
      ? section('What fixed it', '(none recorded)')
      : '';
  const resolvedAt = detail.resolvedAt
    ? `<dt>Resolved</dt><dd>${formatDate(detail.resolvedAt)}</dd>`
    : '';

  const another =
    view.logged && view.canCreate
      ? '<p><a class="button secondary" href="/cases/new">Log another case</a></p>'
      : '';
  const readOnly = view.canUpdateStatus
    ? ''
    : `<p class="hint read-only-note">${READ_ONLY_NOTE}</p>`;

  // The heading is a short title; the whole problem text is the first section, so nothing is
  // cut off. The status badge sits under the heading, labelled for screen readers.
  const body = `<div class="case-title">
      <h1>${escapeHtml(caseTitle(detail.problem))}</h1>
      <p class="case-status"><span class="visually-hidden">Status: </span>${statusBadge(detail.status)}</p>
    </div>
    <div class="stack">
    ${notice}
    ${another}
    ${readOnly}
    ${section('Problem', detail.problem)}
    <section class="card detail-block" aria-labelledby="details-title">
      <h2 id="details-title">Details</h2>
      <dl class="meta">
        <dt>Reference</dt><dd>${escapeHtml(detail.id.slice(0, 8))}</dd>
        <dt>Logged by</dt><dd>${escapeHtml(detail.createdByName)}</dd>
        <dt>Logged</dt><dd>${formatDate(detail.createdAt)}</dd>
        <dt>Assigned to</dt><dd>${detail.assignedToName ? escapeHtml(detail.assignedToName) : '<span class="text-muted">Nobody yet</span>'}</dd>
        <dt>Last updated</dt><dd>${formatDate(detail.updatedAt)}</dd>
        ${resolvedAt}
      </dl>
    </section>
    <section class="card detail-block">
      <h2>Screenshot</h2>
      ${screenshots}
    </section>
    ${section('What happened recently?', detail.recentEvents)}
    ${section('What has been tried?', detail.whatWasTried)}
    ${resolution}
    ${view.suggestionPanel ?? ''}
    ${view.canUpdateStatus ? statusForm(view) : ''}
    </div>`;
  return renderShell(
    caseTitle(detail.problem, 50),
    body,
    {
      csrfToken: view.csrfToken,
      casesLabel: view.backLabel,
      canCreate: view.canCreate,
      canViewDashboard: view.canViewDashboard ?? false,
    },
    undefined,
    view.suggestionPanel ? SUGGESTION_CSS : '',
  );
}
