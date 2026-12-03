/* global document, window, location, MediaRecorder, requestAnimationFrame, cancelAnimationFrame */
// Player for the deterministic scene timeline in scene.js.
//   index.html              play / pause / replay / seek; "Record WebM" saves a recording
//   index.html?t=12.5       paused at 12.5 s (used to render single frames)
//   index.html?record=1     records the whole timeline to WebM and POSTs it to /save (render.mjs)
(function () {
  var V = window.TriagoVideo;
  var canvas = document.getElementById('stage');
  var ctx = canvas.getContext('2d');
  var $ = function (id) {
    return document.getElementById(id);
  };
  var q = new URLSearchParams(location.search);
  var t = 0;
  var playing = false;
  var last = 0;
  var raf = 0;
  var recorder = null;
  var chunks = [];

  function fmt(s) {
    var m = Math.floor(s / 60);
    var r = Math.floor(s % 60);
    return m + ':' + (r < 10 ? '0' : '') + r;
  }
  function draw() {
    V.render(ctx, t);
    $('scrub').value = String(t);
    $('clock').textContent = fmt(t) + ' / ' + fmt(V.DURATION);
  }
  // Used by render.mjs to render exact frames.
  window.renderFrame = function (sec) {
    t = sec;
    draw();
  };
  function tickFrame(now) {
    if (!playing) return;
    t += (now - last) / 1000;
    last = now;
    if (t >= V.DURATION) {
      t = V.DURATION;
      draw();
      playing = false;
      $('play').textContent = 'Play';
      if (recorder) finishRecording();
      return;
    }
    draw();
    raf = requestAnimationFrame(tickFrame);
  }
  function play() {
    if (t >= V.DURATION) t = 0;
    playing = true;
    last = performance.now();
    $('play').textContent = 'Pause';
    raf = requestAnimationFrame(tickFrame);
  }
  function pause() {
    playing = false;
    cancelAnimationFrame(raf);
    $('play').textContent = 'Play';
  }

  function startRecording(auto) {
    var type = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].filter(
      function (m) {
        return MediaRecorder.isTypeSupported(m);
      },
    )[0];
    var stream = canvas.captureStream(30);
    recorder = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 1800000 });
    chunks = [];
    recorder.ondataavailable = function (e) {
      if (e.data.size) chunks.push(e.data);
    };
    recorder.onstop = function () {
      var blob = new Blob(chunks, { type: 'video/webm' });
      recorder = null;
      if (auto) {
        fetch('/save', { method: 'POST', body: blob }).then(function () {
          document.title = 'saved';
        });
      } else {
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'triago-demo.webm';
        a.click();
      }
    };
    t = 0;
    draw();
    recorder.start(1000);
    $('rec').textContent = 'Recording...';
    play();
  }
  function finishRecording() {
    setTimeout(function () {
      if (recorder) recorder.stop();
      $('rec').textContent = 'Record WebM';
    }, 600);
  }

  $('play').addEventListener('click', function () {
    if (playing) pause();
    else play();
  });
  $('replay').addEventListener('click', function () {
    t = 0;
    draw();
    play();
  });
  $('scrub').addEventListener('input', function (e) {
    t = parseFloat(e.target.value);
    draw();
  });
  $('rec').addEventListener('click', function () {
    if (!recorder) startRecording(false);
  });
  $('note').textContent =
    'Scenes are drawn from a seekable timeline, so the same time always gives the same frame. "Record WebM" plays the video once and downloads it.';

  V.load().then(function () {
    if (q.has('record')) {
      document.body.classList.add('recording');
      startRecording(true);
    } else if (q.has('t')) {
      t = parseFloat(q.get('t')) || 0;
      draw();
      document.title = 'ready';
    } else {
      draw();
      document.title = 'Triago demo video';
      play();
    }
  });
})();
