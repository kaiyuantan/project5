/**
 * The case form page, rendered as an escaped template string (no view engine yet).
 * TODO(2.7): wrap the body in src/views/layout.* once it exists; this file carries its own shell.
 *
 * The page works without JavaScript (the checklist is rendered from the current values and
 * the form posts normally). `case-form.client.js` makes the checklist update as people type.
 * The CSP allows no inline script or style, so both live in files.
 */

export const CASE_FIELDS = ['problem', 'recent_events', 'what_was_tried'] as const;
export type CaseField = (typeof CASE_FIELDS)[number];

export type CaseFormValues = Record<CaseField, string>;

export interface ChecklistItem {
  id: CaseField | 'screenshot';
  label: string;
  done: boolean;
}

/** The four items from the product brief. "Done" here only means "something was entered". */
export function buildChecklist(values: CaseFormValues, hasScreenshot: boolean): ChecklistItem[] {
  return [
    { id: 'problem', label: 'What the problem is', done: values.problem.trim() !== '' },
    { id: 'screenshot', label: 'A screenshot', done: hasScreenshot },
    {
      id: 'recent_events',
      label: 'What happened recently',
      done: values.recent_events.trim() !== '',
    },
    {
      id: 'what_was_tried',
      label: 'What has been tried',
      done: values.what_was_tried.trim() !== '',
    },
  ];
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

export function renderCaseForm(view: CaseFormView): string {
  // Without JavaScript the file input is not tracked, so it starts unticked.
  const items = buildChecklist(view.values, false);
  const doneCount = items.filter((i) => i.done).length;
  const shotError = view.errors?.screenshot;
  const summary = view.summary
    ? `<p class="error-summary" role="alert">${escapeHtml(view.summary)}. Each item below says what is missing.</p>`
    : '';

  const checklist = items
    .map(
      (i) =>
        `<li data-item="${i.id}" class="${i.done ? 'done' : ''}"><span class="mark" aria-hidden="true"></span>${escapeHtml(i.label)}<span class="visually-hidden"> ${i.done ? '(done)' : '(not yet)'}</span></li>`,
    )
    .join('\n          ');

  const saved = view.savedId
    ? `<p class="notice" role="status">Case saved (reference ${escapeHtml(view.savedId)}).</p>`
    : '';
  const shotErrorHtml = shotError
    ? `\n          <p class="error">${escapeHtml(shotError)}</p>`
    : '';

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
  <main class="case-page">
    <h1>Log a case</h1>
    <p><a href="/cases">View my cases</a></p>
    ${saved}
    ${summary}
    <div class="case-layout">
      <form method="post" action="/cases" class="case-form" id="case-form" novalidate>
        <input type="hidden" name="_csrf" value="${escapeHtml(view.csrfToken)}">
${textarea('problem', view)}
        <div class="field">
          <label for="screenshot">Screenshot (optional)</label>
          <p class="hint" id="screenshot-hint">Optional. A picture of the problem on screen (PNG, JPEG or WebP).</p>
          <input type="file" id="screenshot" name="screenshot" accept="image/png,image/jpeg,image/webp" aria-describedby="screenshot-hint" data-checklist="screenshot">${shotErrorHtml}
          <!-- TODO(2.3): real upload handling (type check, size cap, storage) lives in attachments.ts. -->
        </div>
${textarea('recent_events', view)}
${textarea('what_was_tried', view)}
        <button type="submit" class="primary">Submit case</button>
      </form>
      <aside class="checklist" aria-labelledby="checklist-title">
        <h2 id="checklist-title">Checklist</h2>
        <p class="progress" id="checklist-progress" role="status" aria-live="polite">${doneCount} of 4 filled in</p>
        <ul id="checklist-items">
          ${checklist}
        </ul>
      </aside>
    </div>
  </main>
</body>
</html>
`;
}
