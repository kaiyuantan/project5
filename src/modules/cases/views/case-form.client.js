/* global document, window */
// Browser script for the case pages. Plain JavaScript, no framework; loaded as a file because
// the CSP forbids inline scripts. The list and detail pages load this same file (as
// /cases/assets/page.js) for the Sign out form; the form-only parts below are skipped there.
(function () {
  var MAX_BYTES = 5242880; // same as MAX_UPLOAD_BYTES in attachments.ts

  // The checklist applies the server's screening rules (assessDetail in screening/rules.ts).
  // The thresholds and filler answers are not copied here: the server renders them as data
  // attributes (data-min-chars, data-min-words, data-filler), so rules.ts stays the one source
  // of truth. These pure functions mirror assessDetail() and detailStatus() in case-form.ts;
  // a test runs both on the same inputs and compares.
  function normalise(text) {
    return text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}/\s]/gu, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function assess(text, minChars, minWords, filler) {
    var trimmed = text.trim();
    var normal = normalise(trimmed);
    var chars = trimmed.length;
    var words =
      normal === ''
        ? 0
        : normal.split(' ').filter(function (w) {
            return w !== '';
          }).length;
    var state = 'ok';
    if (chars === 0) state = 'empty';
    else if (chars < minChars) state = 'short';
    else if (filler.indexOf(normal) >= 0) state = 'filler';
    else if (words < minWords) state = 'few_words';
    return { state: state, chars: chars, words: words };
  }

  function statusText(a, minChars, minWords) {
    if (a.state === 'empty') return 'Not filled in yet (at least ' + minChars + ' characters)';
    if (a.state === 'short') {
      return 'Needs a bit more detail (' + a.chars + ' of ' + minChars + ' characters)';
    }
    if (a.state === 'filler') return 'Reads as "no answer": please describe it';
    if (a.state === 'few_words') {
      return 'Needs a few more words (' + a.words + ' of ' + minWords + ' words)';
    }
    return 'Enough detail';
  }

  var FLAGGED_STATUS = 'Needs more detail: see the message under this field';

  function progressText(done, required) {
    return done + ' of ' + required + ' required details ready';
  }

  // For the parity test only; nothing else reads this.
  window.TriagoChecklist = {
    assess: assess,
    statusText: statusText,
    progressText: progressText,
    FLAGGED_STATUS: FLAGGED_STATUS,
  };

  // Sign out: POST /logout answers 204 (no page), so go to the login page ourselves.
  // Without JavaScript the form still posts and the session ends.
  var signout = document.querySelector('form[data-signout]');
  if (signout && window.fetch) {
    signout.addEventListener('submit', function (event) {
      var token = signout.querySelector('input[name="_csrf"]');
      event.preventDefault();
      window
        .fetch('/logout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: '_csrf=' + encodeURIComponent(token ? token.value : ''),
          credentials: 'same-origin',
        })
        .then(function () {
          window.location.assign('/login');
        })
        .catch(function () {
          signout.submit();
        });
    });
  }

  var form = document.getElementById('case-form');
  var list = document.getElementById('checklist-items');
  var progress = document.getElementById('checklist-progress');
  if (!form || !list || !progress) return;

  // After a blocked submit the browser shows /cases. Put the address back to the form's own,
  // so a reload gives a fresh form, and move focus to the message so it is announced.
  if (window.history && window.history.replaceState && window.location.pathname === '/cases') {
    window.history.replaceState(null, '', '/cases/new');
  }
  function focusSummary() {
    var summary = document.getElementById('error-summary');
    if (summary) summary.focus();
  }
  focusSummary();

  var minWords = Number(form.getAttribute('data-min-words'));
  var filler = [];
  try {
    filler = JSON.parse(form.getAttribute('data-filler') || '[]');
  } catch {
    filler = [];
  }

  function setText(el, text) {
    if (el && el.textContent !== text) el.textContent = text;
  }

  // Where one item stands. A text field the server blocked on the last submit (data-flagged)
  // stays "not ready" while it is unchanged, even if the rules pass: the model may have asked
  // a follow-up question. Once edited, the rules decide; the "Flagged" label stays as a record.
  function judge(el, li) {
    if (el.type === 'file') {
      var chosen = !!(el.files && el.files.length > 0);
      return {
        state: chosen ? 'attached' : 'not_attached',
        done: chosen,
        status: chosen ? 'File chosen' : 'Not added (you can submit without it)',
      };
    }
    var min = Number(el.getAttribute('data-min-chars'));
    // Browsers send line breaks as CRLF, so count them the way the server will see them.
    var a = assess(el.value.replace(/\r?\n/g, '\r\n'), min, minWords, filler);
    var flaggedAsIs = li.getAttribute('data-flagged') === 'true' && el.value === el.defaultValue;
    if (flaggedAsIs && a.state === 'ok') {
      return { state: 'flagged', done: false, status: FLAGGED_STATUS };
    }
    return { state: a.state, done: a.state === 'ok', status: statusText(a, min, minWords) };
  }

  // Keep the progress text in step with progressText() in case-form.ts: only the required
  // items (the three text fields) are counted; the screenshot is recommended and shown apart.
  function update() {
    var done = 0;
    var required = 0;
    var inputs = form.querySelectorAll('[data-checklist]');
    for (var i = 0; i < inputs.length; i++) {
      var li = document.querySelector(
        '[data-item="' + inputs[i].getAttribute('data-checklist') + '"]',
      );
      if (!li) continue;
      var r = judge(inputs[i], li);
      var classes = ['state-' + r.state.replace(/_/g, '-')];
      if (r.done) classes.push('done');
      if (li.getAttribute('data-flagged') === 'true') classes.push('flagged');
      var className = classes.join(' ');
      if (li.className !== className) li.className = className;
      setText(li.querySelector('.item-status'), r.status);
      if (inputs[i].type !== 'file') {
        required++;
        if (r.done) done++;
      }
    }
    // Only when it changes, so screen readers are not told the same thing on every key.
    setText(progress, progressText(done, required));
  }

  form.addEventListener('input', update);
  form.addEventListener('change', update);
  update();

  // Shows a message under the screenshot field without touching what was typed.
  function showScreenshotError(fileInput, message) {
    var p = document.getElementById('screenshot-error');
    if (!p) {
      p = document.createElement('p');
      p.className = 'error';
      p.id = 'screenshot-error';
      p.setAttribute('role', 'alert');
      p.setAttribute('tabindex', '-1');
      fileInput.parentNode.appendChild(p);
    }
    p.textContent = message;
    fileInput.setAttribute('aria-invalid', 'true');
    var described = fileInput.getAttribute('aria-describedby') || '';
    if (described.split(' ').indexOf('screenshot-error') < 0) {
      fileInput.setAttribute('aria-describedby', (described + ' screenshot-error').trim());
    }
    p.focus();
  }

  // With a screenshot chosen, send the form as multipart. The CSRF middleware cannot read a
  // multipart body, so the token goes in the X-CSRF-Token header. With no file (or no fetch
  // support) the form posts normally, urlencoded, with the hidden _csrf field.
  form.addEventListener('submit', function (event) {
    var fileInput = form.querySelector('input[type="file"]');
    var tokenInput = form.querySelector('input[name="_csrf"]');
    if (!window.fetch || !window.FormData || !fileInput || !tokenInput) return;
    if (!fileInput.files || fileInput.files.length === 0) return;
    // Too big: say so here and keep everything typed, instead of sending it all for a refusal.
    if (fileInput.files[0].size > MAX_BYTES) {
      event.preventDefault();
      showScreenshotError(
        fileInput,
        'The file is too large (5 MB maximum). Choose a smaller screenshot, or leave it out.',
      );
      return;
    }
    event.preventDefault();
    window
      .fetch(form.action, {
        method: 'POST',
        body: new window.FormData(form),
        headers: { 'X-CSRF-Token': tokenInput.value, Accept: 'text/html' },
        credentials: 'same-origin',
      })
      .then(function (res) {
        if (res.redirected) {
          window.location.assign(res.url);
          return undefined;
        }
        if (res.status === 413) {
          // Refused before the body was read: keep the page and what was typed.
          showScreenshotError(
            fileInput,
            'The file is too large (5 MB maximum). Choose a smaller screenshot, or leave it out.',
          );
          return undefined;
        }
        // Validation errors come back as the form page again: show it. Its script runs again
        // and moves focus to the message. The screenshot choice is not kept; the page says so.
        return res.text().then(function (html) {
          document.open();
          document.write(html);
          document.close();
        });
      })
      .catch(function () {
        progress.textContent = 'Could not send the case. Check your connection and try again.';
      });
  });
})();
