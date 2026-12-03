/* global document, window, location, MediaRecorder, AudioContext, requestAnimationFrame, cancelAnimationFrame */
// Player for the deterministic scene timeline in scene.js, with the procedural music from music.js.
//   index.html              play / pause / replay / seek / mute; "Record WebM" saves a recording
//   index.html?t=12.5       paused at 12.5 s (used to render single frames)
//   index.html?record=1     records picture + music to WebM and POSTs it to /save (render.mjs)
// Browsers block sound until a click, so the page starts muted: press Unmute.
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

  // audio graph: source -> tap (recorded) and source -> gain (speakers, mutable)
  var actx = null;
  var musicBuf = null;
  var src = null;
  var speakers = null;
  var tap = null;
  var muted = true;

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
  window.renderFrame = function (sec) {
    t = sec;
    draw();
  };

  function stopMusic() {
    if (src) {
      try {
        src.stop();
      } catch {
        /* already stopped */
      }
      src.disconnect();
      src = null;
    }
  }
  function startMusic() {
    stopMusic();
    if (!actx || !musicBuf || t >= V.DURATION) return;
    src = actx.createBufferSource();
    src.buffer = musicBuf;
    src.connect(tap);
    src.connect(speakers);
    src.start(0, Math.max(0, t));
  }
  function applyMute() {
    if (speakers) speakers.gain.value = muted ? 0 : 1;
    $('mute').textContent = muted ? 'Unmute' : 'Mute';
    $('mute').setAttribute('aria-pressed', String(!muted));
  }

  function tickFrame(now) {
    if (!playing) return;
    t += (now - last) / 1000;
    last = now;
    if (t >= V.DURATION) {
      t = V.DURATION;
      draw();
      playing = false;
      stopMusic();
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
    startMusic();
    raf = requestAnimationFrame(tickFrame);
  }
  function pause() {
    playing = false;
    cancelAnimationFrame(raf);
    stopMusic();
    $('play').textContent = 'Play';
  }

  function startRecording(auto) {
    var type = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'].filter(
      function (m) {
        return MediaRecorder.isTypeSupported(m);
      },
    )[0];
    var stream = canvas.captureStream(30);
    if (tap)
      tap.stream.getAudioTracks().forEach(function (tr) {
        stream.addTrack(tr);
      });
    recorder = new MediaRecorder(stream, {
      mimeType: type,
      videoBitsPerSecond: 1600000,
      audioBitsPerSecond: 96000,
    });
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
    if (playing) startMusic();
  });
  $('mute').addEventListener('click', function () {
    muted = !muted;
    var go = actx && actx.state === 'suspended' ? actx.resume() : Promise.resolve();
    go.then(function () {
      applyMute();
      if (playing) startMusic(); // restart in sync after the context was suspended
    });
  });
  $('rec').addEventListener('click', function () {
    if (recorder) return;
    var go = actx && actx.state === 'suspended' ? actx.resume() : Promise.resolve();
    go.then(function () {
      startRecording(false);
    });
  });
  $('note').textContent =
    'Scenes are drawn from a seekable timeline, so the same time always gives the same frame. The music is composed in code. "Record WebM" plays the video once (picture and music) and downloads it.';

  function setupAudio() {
    if (q.has('t') || !window.TriagoMusic || !window.AudioContext) return Promise.resolve();
    actx = new AudioContext({ sampleRate: 44100 });
    speakers = actx.createGain();
    speakers.connect(actx.destination);
    tap = actx.createMediaStreamDestination();
    applyMute();
    return window.TriagoMusic.render(V.DURATION, V.SCENES).then(function (buf) {
      musicBuf = buf;
      window.musicStats = buf.stats;
    });
  }

  V.load()
    .then(setupAudio)
    .then(function () {
      if (q.has('record')) {
        document.body.classList.add('recording');
        muted = true;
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
