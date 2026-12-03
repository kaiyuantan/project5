/**
 * The case form page, rendered as an escaped template string (no view engine yet).
 * The look comes from the brand foundation (BRAND_HEAD, see docs/BRAND.md); cases.css and
 * case-checklist.css only add the form layout and the checklist.
 *
 * The page works without JavaScript (the checklist is rendered from the current values and
 * the form posts normally). `case-form.client.js` makes the checklist update as people type.
 * The CSP allows no inline script or style, so both live in files.
 */
import { BRAND_HEAD } from '../../../views/brand.js';
import { renderHeader } from '../../../views/page-header.js';
import { renderSelfHelpHead, renderSelfHelpSection } from '../../selfhelp/views/section.js';
import {
  assessDetail,
  FILLER_ANSWERS,
  MIN_CHARS,
  MIN_WORDS,
  type DetailAssessment,
  type DetailState,
} from '../../screening/rules.js';

export const CASE_FIELDS = ['problem', 'recent_events', 'what_was_tried'] as const;
export type CaseField = (typeof CASE_FIELDS)[number];

export type CaseFormValues = Record<CaseField, string>;

/**
 * Where an item stands. The text states come from the screening rules (assessDetail);
 * "flagged" means the rules pass but the server still blocked the field when it was submitted
 * (the model asked a follow-up question, or the text is too long) and it has not changed since.
 */
export type ChecklistState = DetailState | 'flagged' | 'attached' | 'not_attached';

export interface ChecklistItem {
  id: CaseField | 'screenshot';
  label: string;
  /** True when the server would accept this item as it stands. */
  done: boolean;
  /** The screenshot is recommended, not required, so it is not counted in the progress text. */
  required: boolean;
  state: ChecklistState;
  /** Visible status text, e.g. "Needs a bit more detail (12 of 20 characters)". */
  status: string;
  /** The server found this item thin (or wrong) on the last submit. */
  flagged: boolean;
}

/** Shown on an item the server blocked on the last submit (text, not just colour). */
export const FLAG_TEXT = 'Flagged when you submitted';
export const SCREENSHOT_LABEL = 'Screenshot (recommended)';

const ITEM_LABELS: Record<CaseField, string> = {
  problem: 'What the problem is',
  recent_events: 'What happened recently',
  what_was_tried: 'What has been tried',
};

/**
 * Status text for one text field, from the same checks the server runs. Keep the wording in
 * step with statusText() in case-form.client.js (a test runs both and compares).
 */
export function detailStatus(a: DetailAssessment, minChars: number): string {
  switch (a.state) {
    case 'empty':
      return `Not filled in yet (at least ${minChars} characters)`;
    case 'short':
      return `Needs a bit more detail (${a.chars} of ${minChars} characters)`;
    case 'filler':
      return 'Reads as "no answer": please describe it';
    case 'few_words':
      return `Needs a few more words (${a.words} of ${MIN_WORDS} words)`;
    case 'ok':
      return 'Enough detail';
  }
}

export const FLAGGED_STATUS = 'Needs more detail: see the message under this field';

/**
 * The four items from the product brief, judged by the server's own screening rules
 * (MIN_CHARS, MIN_WORDS, filler answers). `flagged` lists the fields the server blocked on
 * the last submit; those stay "not ready" until the user changes them (the browser script
 * clears the flag on edit).
 */
export function buildChecklist(
  values: CaseFormValues,
  hasScreenshot: boolean,
  flagged: readonly CaseField[] = [],
): ChecklistItem[] {
  const text = (id: CaseField): ChecklistItem => {
    const min = MIN_CHARS[id];
    const a = assessDetail(values[id], min);
    const isFlagged = flagged.includes(id);
    const state: ChecklistState = isFlagged && a.state === 'ok' ? 'flagged' : a.state;
    return {
      id,
      label: ITEM_LABELS[id],
      done: state === 'ok',
      required: true,
      state,
      status: state === 'flagged' ? FLAGGED_STATUS : detailStatus(a, min),
      flagged: isFlagged,
    };
  };
  return [
    text('problem'),
    {
      id: 'screenshot',
      label: SCREENSHOT_LABEL,
      done: hasScreenshot,
      required: false,
      state: hasScreenshot ? 'attached' : 'not_attached',
      status: hasScreenshot ? 'File chosen' : 'Not added (you can submit without it)',
      flagged: false,
    },
    text('recent_events'),
    text('what_was_tried'),
  ];
}

/** Progress text for the required items only. Keep in step with case-form.client.js. */
export function progressText(items: ChecklistItem[]): string {
  const required = items.filter((i) => i.required);
  return `${required.filter((i) => i.done).length} of ${required.length} required details ready`;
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
      <textarea id="${name}" name="${name}" rows="4" required aria-describedby="${describedBy}"${invalid} data-checklist="${name}" data-min-chars="${MIN_CHARS[name]}">${escapeHtml(view.values[name])}</textarea>${errorHtml}
    </div>`;
}

function checklistItem(i: ChecklistItem): string {
  const classes = [`state-${i.state.replace(/_/g, '-')}`]
    .concat(i.done ? ['done'] : [], i.flagged ? ['flagged'] : [])
    .join(' ');
  const flag = i.flagged ? `<span class="item-flag">${escapeHtml(FLAG_TEXT)}</span>` : '';
  return `<li data-item="${i.id}" class="${classes}"${i.flagged ? ' data-flagged="true"' : ''}><span class="mark" aria-hidden="true"></span><span class="item-text"><span class="item-label">${escapeHtml(i.label)}</span>${flag}<span class="item-status">${escapeHtml(i.status)}</span></span></li>`;
}

export function renderCaseForm(view: CaseFormView): string {
  // Without JavaScript the file input is not tracked, so it starts unticked. Fields with an
  // error message are the ones the server blocked on this submit.
  const flagged = CASE_FIELDS.filter((f) => view.errors?.[f] !== undefined);
  const items = buildChecklist(view.values, false, flagged);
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
  ${BRAND_HEAD}
  <link rel="stylesheet" href="/cases/assets/cases.css">
  <link rel="stylesheet" href="/static/css/case-checklist.css">
  <script src="/cases/assets/case-form.client.js" defer></script>
  ${renderSelfHelpHead()}
</head>
<body>
  ${renderHeader({ csrfToken: view.csrfToken, canCreate: true, current: 'new' })}
  <main id="main" class="page container">
    <div class="page-title">
      <div>
        <h1>Log a case</h1>
        <p>Describe it so Level 2 can act without coming back to you. The checklist shows what is still missing.</p>
      </div>
    </div>
    <div class="stack">
    ${saved}
    ${summary}
    <div class="case-layout">
      <form method="post" action="/cases" class="card case-form form-stack" id="case-form" novalidate data-min-words="${MIN_WORDS}" data-filler="${escapeHtml(JSON.stringify(FILLER_ANSWERS))}">
        <input type="hidden" name="_csrf" value="${escapeHtml(view.csrfToken)}">
${textarea('problem', view)}
        <div class="field">
          <label for="screenshot">${SCREENSHOT_LABEL}</label>
          <p class="hint" id="screenshot-hint">Recommended, not required. A picture of the problem on screen (PNG, JPEG or WebP, 5 MB at most).</p>${droppedHtml}
          <input type="file" id="screenshot" name="screenshot" accept="image/png,image/jpeg,image/webp" aria-describedby="${shotDescribedBy}"${shotInvalid} data-checklist="screenshot">${shotErrorHtml}
        </div>
${textarea('recent_events', view)}
${textarea('what_was_tried', view)}
        ${renderSelfHelpSection()}
        <button type="submit" class="button primary block">Submit case</button>
      </form>
      <aside class="card checklist" aria-labelledby="checklist-title">
        <h2 id="checklist-title">Checklist</h2>
        <p class="progress" id="checklist-progress" role="status" aria-live="polite">${progressText(items)}</p>
        <ul id="checklist-items">
          ${required}
        </ul>
        <p class="optional-title">Recommended</p>
        <ul id="checklist-optional">
          ${optional}
        </ul>
      </aside>
    </div>
    </div>
  </main>
</body>
</html>
`;
}
