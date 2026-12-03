/* Triago landing page: reveal on scroll, active nav link, header edge, demo helpers. Plain JS, no dependencies. */
/* global document, window, IntersectionObserver */
(function () {
  'use strict';
  var root = document.documentElement;
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var hasIO = typeof IntersectionObserver === 'function';

  // Header gets a bottom edge once the page scrolls.
  var top = document.getElementById('top');
  function onScroll() {
    if (top) top.classList.toggle('is-stuck', window.scrollY > 8);
  }
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  // Reveal on scroll. Content stays visible without IntersectionObserver or with reduced motion.
  if (hasIO && !reduce) {
    root.classList.add('js');
    var targets = document.querySelectorAll('.reveal');
    var revealer = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (e) {
          if (e.isIntersecting) {
            e.target.classList.add('is-in');
            revealer.unobserve(e.target);
          }
        });
      },
      { threshold: 0.12, rootMargin: '0px 0px -6% 0px' },
    );
    // Stagger siblings inside a grid or list.
    targets.forEach(function (el) {
      var siblings = el.parentElement ? el.parentElement.children : [];
      var idx = Array.prototype.indexOf.call(siblings, el);
      el.style.setProperty('--i', String(Math.min(idx, 5)));
      revealer.observe(el);
    });
  }

  // Pause the hero loop when it is off screen.
  var stage = document.querySelector('.stage');
  if (stage && hasIO && !reduce) {
    new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        stage.classList.toggle('is-paused', !e.isIntersecting);
      });
    }).observe(stage);
  }

  // Mark the section in view in the nav.
  var links = document.querySelectorAll('.top-nav a');
  if (hasIO && links.length) {
    var map = {};
    links.forEach(function (a) {
      map[a.getAttribute('href').slice(1)] = a;
    });
    var spy = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (e) {
          var link = map[e.target.id];
          if (link && e.isIntersecting) {
            links.forEach(function (l) {
              l.removeAttribute('aria-current');
            });
            link.setAttribute('aria-current', 'true');
          }
        });
      },
      { rootMargin: '-45% 0px -50% 0px' },
    );
    Object.keys(map).forEach(function (id) {
      var s = document.getElementById(id);
      if (s) spy.observe(s);
    });
  }

  // Demo rating buttons: one choice at a time, purely visual.
  document.querySelectorAll('.rate').forEach(function (group) {
    var btns = group.querySelectorAll('.rate-btn');
    btns.forEach(function (b) {
      b.addEventListener('click', function () {
        var was = b.getAttribute('aria-pressed') === 'true';
        btns.forEach(function (o) {
          o.setAttribute('aria-pressed', 'false');
        });
        b.setAttribute('aria-pressed', was ? 'false' : 'true');
      });
    });
  });

  // Demo video: show a friendly message when the file is missing.
  var video = document.querySelector('.video video');
  var fallback = document.querySelector('.video-fallback');
  if (video && fallback) {
    var source = video.querySelector('source');
    var fail = function () {
      fallback.hidden = false;
      video.hidden = true;
    };
    if (source) source.addEventListener('error', fail);
    video.addEventListener('error', fail);
    // The error may have fired before this script ran (the file is local), so check the state too.
    var check = function () {
      if (video.networkState === 3) fail();
    };
    check();
    window.addEventListener('load', check);
  }
})();
