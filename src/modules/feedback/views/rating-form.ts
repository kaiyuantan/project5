import { escapeHtml } from '../../cases/views/case-form.js';
import { MAX_REASON_CHARS, type CurrentRating } from '../ratings.js';

export interface RatingFormOptions {
  suggestionId: string;
  csrfToken: string;
  /** This person's current rating, or null if they have not rated the suggestion yet. */
  current: CurrentRating | null;
}

function button(value: 'up' | 'down', label: string, pressed: boolean): string {
  return `<button type="submit" name="rating" value="${value}" class="button secondary rating-${value}" aria-pressed="${pressed ? 'true' : 'false'}">${label}</button>`;
}

/**
 * Thumbs up/down for one suggestion (task 5.1). A plain form: works without JavaScript, and the
 * button pressed sends `rating`. The reason is user text, so it is escaped. No inline script or
 * style (the CSP forbids both).
 */
export function renderRatingForm(opts: RatingFormOptions): string {
  const action = `/feedback/${encodeURIComponent(opts.suggestionId)}`;
  const fieldId = `rating-reason-${encodeURIComponent(opts.suggestionId)}`;
  const current = opts.current;
  const status = current
    ? `<p class="rating-status" role="status">You rated this ${current.rating === 1 ? 'helpful' : 'not helpful'}.</p>`
    : '';
  return `<form method="post" action="${escapeHtml(action)}" class="suggestion-rating">
      <input type="hidden" name="_csrf" value="${escapeHtml(opts.csrfToken)}">
      <fieldset>
        <legend>Were these suggestions helpful?</legend>
        <div class="field">
          <label for="${escapeHtml(fieldId)}">Reason (optional)</label>
          <input type="text" id="${escapeHtml(fieldId)}" name="reason" maxlength="${MAX_REASON_CHARS}" value="${escapeHtml(current?.reason ?? '')}">
        </div>
        <div class="rating-buttons">
          ${button('up', 'Thumbs up', current?.rating === 1)}
          ${button('down', 'Thumbs down', current?.rating === -1)}
        </div>
      </fieldset>
      ${status}
    </form>`;
}
