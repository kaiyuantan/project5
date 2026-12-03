/**
 * The case form page, rendered as an escaped template string (no view engine yet).
 * TODO(2.7): wrap the body in src/views/layout.* once it exists; this file carries its own shell.
 *
 * The page works without JavaScript (the checklist is rendered from the current values and
 * the form posts normally). `case-form.client.js` makes the checklist update as people type.
 * The CSP allows no inline script or style, so both live in files.
 */
import { renderHeader } from '../../../views/page-header.js';

export const CASE_FIELDS = ['problem', 'recent_events', 'what_was_tried'] as const;
export type CaseField = (typeof CASE_FIELDS)[number];

export type CaseFormValues = Record<CaseField, string>;

export interface ChecklistItem {
  id: CaseField | 'screenshot';
  label: string;
  done: boolean;
  /** The screenshot is optional, so it is shown apart and is not counted in the progress text. */
  required: boolean;
}

/** The four items from the product brief. "Done" here only means "something was entered". */
export function buildChecklist(values: CaseFormValues, hasScreenshot: boolean): ChecklistItem[] {
  return [
    {
      id: 'problem',
      label: 'What the problem is',
      done: values.problem.trim() !== '',
      required: true,
    },
    { id: 'screenshot', label: 'A screenshot (optional)', done: hasScreenshot, required: false },
    {
      id: 'recent_events',
      label: 'What happened recently',
      done: values.recent_events.trim() !== '',
      required: true,
    },
    {
      id: 'what_was_tried',
      label: 'What has been tried',
      done: values.what_was_tried.trim() !== '',
      required: true,
    },
  ];
}

/** Progress text for the required items only. Keep in step with case-form.client.js. */
export function progressText(items: ChecklistItem[]): string {
  const required = items.filter((i) => i.required);
  return `${required.filter((i) => i.done).length} of ${required.length} required filled in`;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface CaseFormView {
  csrfToken: string;
  values: CaseFormValues;
  /** Field-level messages, keyed by field name or "screenshot". */
  errors?: Partial<Record<CaseField | 'screenshot', string>>;
  /** Banner shown when the case was blocked, e.g. "Please provide more information". */
  summary?: string;
  /** One more sentence under the banner. */
  summaryDetail?: string;
  /** A valid screenshot was sent but the case was blocked, so the file was not kept. */
  screenshotDropped?: boolean;
  /** Id of a case just saved, to show a confirmation. */
  savedId?: string;
}

const FIELD_COPY: Record<CaseField, { label: string; hint: string }> = {
  problem: {
    label: 'What is the problem?',
    hint: 'What is not working, and for whom? Include any error message you can see.',
  },
  recent_events: {
    label: 'What happened recently?',
    hint: 'Anything that changed before it started: updates, moves, new software, power cuts.',
  },
  what_was_tried: {
    label: 'What have you tried?',
    hint: 'Steps already taken and what happened each time.',
  },
};

function textarea(name: CaseField, view: CaseFormView): string {
  const copy = FIELD_COPY[name];
  const error = view.errors?.[name];
  const hintId = `${name}-hint`;
  const errId = `${name}-error`;
  const describedBy = error ? `${hintId} ${errId}` : hintId;
  const invalid = error ? ' aria-invalid="true"' : '';
  const errorHtml = error ? `\n      <p class="error" id="${errId}">${escapeHtml(error)}</p>` : '';
  return `
    <div class="field">
      <label for="${name}">${escapeHtml(copy.label)}</label>
      <p class="hint" id="${hintId}">${escapeHtml(copy.hint)}</p>
      <textarea id="${name}" name="${name}" rows="4" required aria-describedby="${describedBy}"${invalid} data-checklist="${name}">${escapeHtml(view.values[name])}</textarea>${errorHtml}
    </div>`;
}

function checklistItem(i: ChecklistItem): string {
  return `<li data-item="${i.id}" class="${i.done ? 'done' : ''}"><span class="mark" aria-hidden="true"></span>${escapeHtml(i.label)}<span class="visually-hidden"> ${i.done ? '(done)' : '(not yet)'}</span></li>`;
}

export function renderCaseForm(view: CaseFormView): string {
  // Without JavaScript the file input is not tracked, so it starts unticked.
  const items = buildChecklist(view.values, false);
  const shotError = view.errors?.screenshot;
  const summary = view.summary
    ? `<p class="error-summary" id="error-summary" role="alert" tabindex="-1">${escapeHtml(view.summary)}.${view.summaryDetail ? ` ${escapeHtml(view.summaryDetail)}` : ''}</p>`
    : '';

  const required = items
    .filter((i) => i.required)
    .map(checklistItem)
    .join('\n          ');
  const optional = items
    .filter((i) => !i.required)
    .map(checklistItem)
    .join('\n          ');

  const saved = view.savedId
    ? `<p class="notice" role="status">Case saved (reference ${escapeHtml(view.savedId)}).</p>`
    : '';
  const shotErrorHtml = shotError
    ? `\n          <p class="error" id="screenshot-error">${escapeHtml(shotError)}</p>`
    : '';
  const droppedHtml =
    view.screenshotDropped && !shotError
      ? `\n          <p class="hint" id="screenshot-dropped">Your screenshot was not kept. Choose it again if you still want to attach it.</p>`
      : '';
  const shotDescribedBy = ['screenshot-hint']
    .concat(shotError ? ['screenshot-error'] : [], droppedHtml ? ['screenshot-dropped'] : [])
    .join(' ');
  const shotInvalid = shotError ? ' aria-invalid="true"' : '';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Log a case - Triago</title>
  <link rel="stylesheet" href="/cases/assets/cases.css">
  <script src="/cases/assets/case-form.client.js" defer></script>
</head>
<body>
  ${renderHeader({ csrfToken: view.csrfToken, canCreate: true, current: 'new' })}
  <main class="case-page">
    <h1>Log a case</h1>
    ${saved}
    ${summary}
    <div class="case-layout">
      <form method="post" action="/cases" class="case-form" id="case-form" novalidate>
        <input type="hidden" name="_csrf" value="${escapeHtml(view.csrfToken)}">
${textarea('problem', view)}
        <div class="field">
          <label for="screenshot">Screenshot (optional)</label>
          <p class="hint" id="screenshot-hint">Optional. A picture of the problem on screen (PNG, JPEG or WebP, 5 MB at most).</p>${droppedHtml}
          <input type="file" id="screenshot" name="screenshot" accept="image/png,image/jpeg,image/webp" aria-describedby="${shotDescribedBy}"${shotInvalid} data-checklist="screenshot">${shotErrorHtml}
        </div>
${textarea('recent_events', view)}
${textarea('what_was_tried', view)}
        <button type="submit" class="primary">Submit case</button>
      </form>
      <aside class="checklist" aria-labelledby="checklist-title">
        <h2 id="checklist-title">Checklist</h2>
        <p class="progress" id="checklist-progress" role="status" aria-live="polite">${progressText(items)}</p>
        <ul id="checklist-items">
          ${required}
        </ul>
        <p class="optional-title">Optional</p>
        <ul id="checklist-optional">
          ${optional}
        </ul>
      </aside>
    </div>
  </main>
</body>
</html>
`;
}
