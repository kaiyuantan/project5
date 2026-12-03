/* global document */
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
})();
