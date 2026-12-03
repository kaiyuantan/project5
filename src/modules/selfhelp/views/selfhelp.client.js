/* global document, window */
/* Level 1 self-help suggestions on the case form. Plain JavaScript, no framework.
   Everything from the server is shown with textContent / createElement, never HTML strings.
   The Submit button is never disabled: suggestions are optional help. */
(function () {
  'use strict';

  var section = document.getElementById('selfhelp');
  if (!section || !window.fetch) return; // without JavaScript the section stays hidden

  var form = section.closest('form');
  var tokenInput = form ? form.querySelector('input[name="_csrf"]') : null;
  var suggestButton = document.getElementById('selfhelp-suggest');
  var result = document.getElementById('selfhelp-result');
  var feedback = document.getElementById('selfhelp-feedback');
  var workedButton = document.getElementById('selfhelp-worked');
  var didntButton = document.getElementById('selfhelp-didnt');
  var attemptInput = document.getElementById('selfhelp-attempt');
  if (!form || !tokenInput || !suggestButton || !result || !feedback || !attemptInput) return;

  var attemptId = '';
  var busy = false;

  function field(name) {
    var el = form.querySelector('[name="' + name + '"]');
    return el ? el.value : '';
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function say(text) {
    clear(result);
    var p = document.createElement('p');
    p.textContent = text;
    result.appendChild(p);
  }

  function list(tag, items, className) {
    var el = document.createElement(tag);
    if (className) el.className = className;
    items.forEach(function (text) {
      var li = document.createElement('li');
      li.textContent = String(text);
      el.appendChild(li);
    });
    return el;
  }

  function post(url, payload) {
    return window
      .fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-CSRF-Token': tokenInput.value,
        },
        credentials: 'same-origin',
        body: JSON.stringify(payload),
      })
      .then(function (res) {
        return res.json().then(
          function (data) {
            return { status: res.status, data: data || {} };
          },
          function () {
            return { status: res.status, data: {} };
          },
        );
      });
  }

  function reset() {
    attemptId = '';
    attemptInput.value = '';
    feedback.hidden = true;
    workedButton.disabled = false;
    didntButton.disabled = false;
  }

  function showSteps(data) {
    clear(result);
    if (data.noGoodMatch || !Array.isArray(data.steps) || data.steps.length === 0) {
      say(
        'We could not find a close match. You can submit your case below and the Level 2 team will help.',
      );
    } else {
      var intro = document.createElement('p');
      intro.textContent = 'Try these steps, in order:';
      result.appendChild(intro);
      result.appendChild(list('ol', data.steps, 'selfhelp-steps'));
    }
    if (typeof data.attemptId === 'string' && data.attemptId) {
      attemptId = data.attemptId;
      attemptInput.value = attemptId;
      if (!data.noGoodMatch && data.steps && data.steps.length > 0) feedback.hidden = false;
    }
  }

  function showQuestions(questions) {
    clear(result);
    var intro = document.createElement('p');
    intro.textContent = 'Add a little more detail to your answers above, then try again:';
    result.appendChild(intro);
    if (Array.isArray(questions) && questions.length > 0) {
      result.appendChild(list('ul', questions, 'selfhelp-questions'));
    }
  }

  suggestButton.addEventListener('click', function () {
    if (busy) return;
    busy = true;
    suggestButton.setAttribute('aria-busy', 'true');
    reset();
    say('Looking for solutions...');
    post('/self-help', {
      problem: field('problem'),
      recent_events: field('recent_events'),
      what_was_tried: field('what_was_tried'),
    })
      .then(function (r) {
        if (r.status === 200) showSteps(r.data);
        else if (r.status === 400 && r.data.error === 'more_information')
          showQuestions(r.data.questions);
        else if (r.status === 429)
          say(
            'You have asked for suggestions a lot recently. Please try again later, or submit your case below.',
          );
        else say('Suggestions are not available right now. You can still submit your case below.');
      })
      .catch(function () {
        say('We could not reach the server. Check your connection, or submit your case below.');
      })
      .then(function () {
        busy = false;
        suggestButton.removeAttribute('aria-busy');
      });
  });

  function answer(outcome) {
    if (!attemptId || busy) return;
    busy = true;
    workedButton.disabled = true;
    didntButton.disabled = true;
    post('/self-help/' + encodeURIComponent(attemptId) + '/outcome', { outcome: outcome })
      .then(function (r) {
        if (r.status !== 200 && r.status !== 409) throw new Error('failed');
        feedback.hidden = true;
        if (outcome === 'worked') {
          say('Glad that worked. You do not need to submit a case.');
          result.focus();
        } else {
          say('Thanks. Please submit your case below so the Level 2 team can help.');
          var submit = form.querySelector('button[type="submit"]');
          if (submit) submit.focus();
        }
      })
      .catch(function () {
        workedButton.disabled = false;
        didntButton.disabled = false;
        say('We could not save your answer. You can still submit your case below.');
      })
      .then(function () {
        busy = false;
      });
  }

  workedButton.addEventListener('click', function () {
    answer('worked');
  });
  didntButton.addEventListener('click', function () {
    answer('did_not_work');
  });

  section.hidden = false;
})();
