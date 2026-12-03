import { escapeHtml } from '../../cases/views/case-form.js';
import type { CurrentRating } from '../../feedback/ratings.js';
import { renderRatingForm } from '../../feedback/views/rating-form.js';
import { renderHelpfulness, type Helpfulness } from '../../reports/helpfulness.js';
import type { PanelSuggestion } from './suggestion-types.js';

export interface PanelOptions {
  csrfToken: string;
  caseId: string;
  /**
   * Set only when the viewer holds `suggestion:rate` (Level 2): shows the thumbs buttons (5.1)
   * with their current rating. Get it from `panelRatingFor()` in src/modules/feedback.
   */
  rating?: { current: CurrentRating | null } | undefined;
  /**
   * How helpful suggestions have been overall (5.2), counts only. Get it from `helpfulnessFor()`
   * in src/modules/reports/helpfulness.ts, which leaves it unset for anyone without suggestion:read.
   */
  helpfulness?: Helpfulness | undefined;
}

/** Splits the model text into next steps: one per non-empty line, list markers removed. */
export function splitSteps(body: string): string[] {
  return body
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim())
    .filter((line) => line.length > 0);
}

/** "Get suggestions" is the main action of an empty panel; "Refresh" is a secondary one. */
function form(opts: PanelOptions, label: string, look: 'primary' | 'secondary'): string {
  const action = `/suggestions/${encodeURIComponent(opts.caseId)}`;
  const classes =
    look === 'primary' ? 'button suggestion-button' : 'button secondary suggestion-button';
  return `<form method="post" action="${escapeHtml(action)}" class="suggestion-form">
      <input type="hidden" name="_csrf" value="${escapeHtml(opts.csrfToken)}">
      <button type="submit" class="${classes}">${label}</button>
    </form>`;
}

/**
 * The suggestion panel for the Level 2 case page. Everything that comes from the model or from
 * documents is escaped. No inline script or style (the CSP forbids both).
 * Pass null when no suggestion has been generated yet.
 */
export function renderSuggestionPanel(
  suggestion: PanelSuggestion | null,
  opts: PanelOptions,
): string {
  let content: string;
  if (!suggestion) {
    content = `<div class="empty suggestion-empty">
      <p>No suggestions yet for this case.</p>
      ${form(opts, 'Get suggestions', 'primary')}
    </div>`;
  } else {
    const steps = splitSteps(suggestion.body);
    const cited = suggestion.cited
      .map((d) => `<li>Based on: ${escapeHtml(d.title)}</li>`)
      .join('\n        ');
    const answer = suggestion.noGoodMatch
      ? `<p class="alert alert-warning suggestion-nomatch" role="status">No good match found in past cases.</p>`
      : '';
    const stepList =
      steps.length > 0
        ? `<ol class="suggestion-steps">\n        ${steps.map((s) => `<li>${escapeHtml(s)}</li>`).join('\n        ')}\n      </ol>`
        : '';
    const citedList = cited
      ? `<ul class="suggestion-cited" aria-label="Past cases and articles used">\n        ${cited}\n      </ul>`
      : '';
    content = `${answer}
    ${stepList}
    ${citedList}
    <p class="suggestion-note">AI-generated: check before use.</p>
    <div class="suggestion-rating-slot">${
      opts.rating
        ? renderRatingForm({
            suggestionId: suggestion.id,
            csrfToken: opts.csrfToken,
            current: opts.rating.current,
          })
        : ''
    }</div>
    ${form(opts, 'Refresh suggestions', 'secondary')}`;
  }
  // The page links suggestions.css in its <head> (case-detail.ts), so the panel carries no
  // stylesheet of its own.
  return `<section class="card suggestion-panel" aria-labelledby="suggestion-heading">
    <h2 id="suggestion-heading">Suggested next steps</h2>
    ${opts.helpfulness ? renderHelpfulness(opts.helpfulness) : ''}
    ${content}
  </section>`;
}
