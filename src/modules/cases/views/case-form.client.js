/* global document, window */
// Live checklist for the case form. Plain JavaScript, no framework; loaded as a file
// because the CSP forbids inline scripts. Keep the "done" rule in step with buildChecklist()
// in case-form.ts: an item is done when something non-blank is entered (or a file chosen).
(function () {
  var form = document.getElementById('case-form');
  var list = document.getElementById('checklist-items');
  var progress = document.getElementById('checklist-progress');
  if (!form || !list || !progress) return;

  function isDone(el) {
    if (el.type === 'file') return !!(el.files && el.files.length > 0);
    return el.value.trim() !== '';
  }

  function update() {
    var done = 0;
    var inputs = form.querySelectorAll('[data-checklist]');
    for (var i = 0; i < inputs.length; i++) {
      var ok = isDone(inputs[i]);
      if (ok) done++;
      var li = list.querySelector('[data-item="' + inputs[i].getAttribute('data-checklist') + '"]');
      if (!li) continue;
      li.classList.toggle('done', ok);
      var sr = li.querySelector('.visually-hidden');
      if (sr) sr.textContent = ok ? ' (done)' : ' (not yet)';
    }
    progress.textContent = done + ' of 4 filled in';
  }

  form.addEventListener('input', update);
  form.addEventListener('change', update);
  update();

  // With a screenshot chosen, send the form as multipart. The CSRF middleware cannot read a
  // multipart body, so the token goes in the X-CSRF-Token header. With no file (or no fetch
  // support) the form posts normally, urlencoded, with the hidden _csrf field.
  form.addEventListener('submit', function (event) {
    var fileInput = form.querySelector('input[type="file"]');
    var tokenInput = form.querySelector('input[name="_csrf"]');
    if (!window.fetch || !window.FormData || !fileInput || !tokenInput) return;
    if (!fileInput.files || fileInput.files.length === 0) return;
    event.preventDefault();
    window
      .fetch(form.action, {
        method: 'POST',
        body: new window.FormData(form),
        headers: { 'X-CSRF-Token': tokenInput.value },
        credentials: 'same-origin',
      })
      .then(function (res) {
        if (res.redirected) {
          window.location.assign(res.url);
          return undefined;
        }
        // Validation errors come back as the form page again: show it.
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
