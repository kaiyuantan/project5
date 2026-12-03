/* global document, window */
// Browser script for the case pages. Plain JavaScript, no framework; loaded as a file because
// the CSP forbids inline scripts. The list and detail pages load this same file (as
// /cases/assets/page.js) for the Sign out form; the form-only parts below are skipped there.
(function () {
  var MAX_BYTES = 5242880; // same as MAX_UPLOAD_BYTES in attachments.ts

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

  function isDone(el) {
    if (el.type === 'file') return !!(el.files && el.files.length > 0);
    return el.value.trim() !== '';
  }

  // Keep the progress text in step with progressText() in case-form.ts: only the required
  // items (the three text fields) are counted; the screenshot is optional and shown apart.
  function update() {
    var done = 0;
    var required = 0;
    var inputs = form.querySelectorAll('[data-checklist]');
    for (var i = 0; i < inputs.length; i++) {
      var ok = isDone(inputs[i]);
      var li = document.querySelector(
        '[data-item="' + inputs[i].getAttribute('data-checklist') + '"]',
      );
      if (li) {
        li.classList.toggle('done', ok);
        var sr = li.querySelector('.visually-hidden');
        if (sr) sr.textContent = ok ? ' (done)' : ' (not yet)';
      }
      if (inputs[i].type !== 'file') {
        required++;
        if (ok) done++;
      }
    }
    progress.textContent = done + ' of ' + required + ' required filled in';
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
