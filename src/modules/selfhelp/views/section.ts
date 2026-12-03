/**
 * The self-help section for the Level 1 case form. Hidden until selfhelp.client.js reveals it,
 * so the form without JavaScript is unchanged. The CSP forbids inline script and style.
 * All text here is fixed (nothing user-supplied is rendered).
 */

/** `<link>` and `<script>` tags for the page head. */
export function renderSelfHelpHead(): string {
  return `<link rel="stylesheet" href="/self-help/assets/selfhelp.css">
  <script src="/self-help/assets/selfhelp.client.js" defer></script>`;
}

/** Drop this between the "What have you tried?" field and the Submit button. */
export function renderSelfHelpSection(): string {
  return `
        <section id="selfhelp" class="selfhelp" aria-labelledby="selfhelp-title" hidden>
          <h2 id="selfhelp-title">Suggested solutions to try</h2>
          <p class="hint" id="selfhelp-hint">Based on how similar cases were fixed. Optional: you can submit your case at any time.</p>
          <button type="button" id="selfhelp-suggest" class="selfhelp-button" aria-describedby="selfhelp-hint">Suggest solutions</button>
          <div id="selfhelp-result" class="selfhelp-result" role="status" aria-live="polite" tabindex="-1"></div>
          <div id="selfhelp-feedback" class="selfhelp-feedback" hidden>
            <p id="selfhelp-feedback-title">Did this solve it?</p>
            <div class="selfhelp-buttons">
              <button type="button" id="selfhelp-worked" class="selfhelp-button" aria-describedby="selfhelp-feedback-title">It worked</button>
              <button type="button" id="selfhelp-didnt" class="selfhelp-button" aria-describedby="selfhelp-feedback-title">It did not work</button>
            </div>
          </div>
          <input type="hidden" name="self_help_attempt_id" id="selfhelp-attempt" value="">
        </section>`;
}
