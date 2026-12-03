/* global OfflineAudioContext */
// Procedural background music, composed in code (WebAudio only: no samples, no downloads).
//   TriagoMusic.render(duration, scenes) -> Promise<AudioBuffer>   (stereo, 44.1 kHz)
// Key: C major / A minor, 96 BPM, one chord per bar (2.5 s). The arrangement follows the
// storyboard: soft intro for the title, sparse and minor for the problem, a pulse and arpeggio
// for the solution scenes, brighter for the explainer, full for the dashboard, then a resolved
// ending with a fade-out over the last 3 s. The result is deterministic (seeded noise) and is
// normalised to about -19 dBFS RMS with a peak ceiling, then passed through a compressor and
// limiter, so it stays a quiet bed under the captions and never clips.
(function (root) {
  'use strict';

  const SR = 44100;
  const BPM = 96;
  const BEAT = 60 / BPM;
  const BAR = BEAT * 4;
  const hz = (m) => 440 * Math.pow(2, (m - 69) / 12);

  const CH = {
    Cmaj7: { bass: 36, notes: [60, 64, 67, 71] },
    C: { bass: 36, notes: [60, 64, 67] },
    G: { bass: 43, notes: [59, 62, 67] },
    Am: { bass: 45, notes: [60, 64, 69] },
    Am9: { bass: 45, notes: [60, 64, 67, 71] },
    F: { bass: 41, notes: [57, 60, 65] },
    Fmaj7: { bass: 41, notes: [57, 60, 64, 65] },
    Em: { bass: 40, notes: [59, 64, 67] },
    E7: { bass: 40, notes: [56, 62, 64] },
  };
  const PROG = {
    intro: ['Cmaj7', 'Fmaj7', 'Cmaj7'],
    tense: ['Am9', 'F', 'Am', 'E7', 'Am9', 'F', 'Em', 'E7'],
    drive: ['C', 'G', 'Am', 'F'],
    resolve: ['F', 'G', 'C', 'C', 'C'],
  };
  // level: how much of each layer plays in a section
  const SECTION = {
    intro: { prog: 'intro', pad: 1, pluck: 0.5, bass: 0, kick: 0, hat: 0, arp: 'slow', lp: 800 },
    tense: {
      prog: 'tense',
      pad: 0.9,
      pluck: 0.55,
      bass: 0.6,
      kick: 0.45,
      hat: 0,
      arp: 'slow',
      lp: 650,
    },
    build: {
      prog: 'drive',
      pad: 0.9,
      pluck: 0.9,
      bass: 0.9,
      kick: 0.8,
      hat: 0.4,
      arp: 'eighth',
      lp: 1200,
    },
    bright: {
      prog: 'drive',
      pad: 1,
      pluck: 1.1,
      bass: 1,
      kick: 0.9,
      hat: 0.8,
      arp: 'eighth',
      lp: 1500,
    },
    full: {
      prog: 'drive',
      pad: 1,
      pluck: 1.2,
      bass: 1.1,
      kick: 1,
      hat: 1,
      arp: 'eighth',
      lp: 1700,
    },
    resolve: {
      prog: 'resolve',
      pad: 1.1,
      pluck: 0.7,
      bass: 0.8,
      kick: 0.3,
      hat: 0,
      arp: 'quarter',
      lp: 1100,
    },
  };
  const SCENE_SECTION = {
    title: 'intro',
    problem: 'tense',
    intake: 'build',
    triage: 'build',
    rag: 'bright',
    panel: 'bright',
    dashboard: 'full',
    close: 'resolve',
  };

  function sectionAt(t, scenes) {
    const s = scenes.find((x) => t >= x.start && t < x.start + x.dur) || scenes[scenes.length - 1];
    return { id: SCENE_SECTION[s.id], start: s.start };
  }

  function render(duration, scenes) {
    const off = new OfflineAudioContext(2, Math.ceil(SR * duration), SR);

    // seeded noise
    let seed = 1234567;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const noiseBuf = off.createBuffer(1, SR * 2, SR);
    const nd = noiseBuf.getChannelData(0);
    for (let i = 0; i < nd.length; i++) nd[i] = rnd() * 2 - 1;

    // master chain: bus -> compressor -> gain -> limiter -> fade -> out
    const bus = off.createGain();
    const comp = off.createDynamicsCompressor();
    comp.threshold.value = -20;
    comp.knee.value = 12;
    comp.ratio.value = 3;
    comp.attack.value = 0.01;
    comp.release.value = 0.25;
    const post = off.createGain();
    post.gain.value = 0.8;
    const lim = off.createDynamicsCompressor();
    lim.threshold.value = -4;
    lim.knee.value = 0;
    lim.ratio.value = 20;
    lim.attack.value = 0.003;
    lim.release.value = 0.1;
    const fade = off.createGain();
    fade.gain.setValueAtTime(0, 0);
    fade.gain.linearRampToValueAtTime(1, 2.5);
    fade.gain.setValueAtTime(1, duration - 3.2);
    fade.gain.linearRampToValueAtTime(0, duration - 0.1);
    bus.connect(comp);
    comp.connect(post);
    post.connect(lim);
    lim.connect(fade);
    fade.connect(off.destination);

    // dotted-eighth delay for the plucks
    const delay = off.createDelay(1);
    delay.delayTime.value = BEAT * 0.75;
    const fb = off.createGain();
    fb.gain.value = 0.32;
    const dlp = off.createBiquadFilter();
    dlp.type = 'lowpass';
    dlp.frequency.value = 2200;
    const dsend = off.createGain();
    dsend.gain.value = 0.3;
    dsend.connect(delay);
    delay.connect(dlp);
    dlp.connect(fb);
    fb.connect(delay);
    dlp.connect(bus);

    function env(g, t0, a, peak, rel, hold) {
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(peak, t0 + a);
      g.gain.setValueAtTime(peak, t0 + a + hold);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + a + hold + rel);
    }
    function pad(midi, t0, len, level, lp) {
      const f = off.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = lp;
      const g = off.createGain();
      env(g, t0, 0.6, 0.02 * level, 0.9, Math.max(0.1, len - 0.6));
      f.connect(g);
      g.connect(bus);
      for (const det of [-7, 7]) {
        const o = off.createOscillator();
        o.type = 'sawtooth';
        o.frequency.value = hz(midi);
        o.detune.value = det;
        o.connect(f);
        o.start(t0);
        o.stop(t0 + len + 1.2);
      }
    }
    function pluck(midi, t0, level) {
      const o = off.createOscillator();
      o.type = 'triangle';
      o.frequency.value = hz(midi);
      const o2 = off.createOscillator();
      o2.type = 'sine';
      o2.frequency.value = hz(midi + 12);
      const f = off.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.setValueAtTime(3200, t0);
      f.frequency.exponentialRampToValueAtTime(900, t0 + 0.3);
      const g = off.createGain();
      env(g, t0, 0.006, 0.075 * level, 0.42, 0.01);
      const g2 = off.createGain();
      g2.gain.value = 0.3;
      o.connect(f);
      o2.connect(g2);
      g2.connect(f);
      f.connect(g);
      g.connect(bus);
      g.connect(dsend);
      o.start(t0);
      o2.start(t0);
      o.stop(t0 + 0.6);
      o2.stop(t0 + 0.6);
    }
    function bass(midi, t0, len, level) {
      const o = off.createOscillator();
      o.type = 'sine';
      o.frequency.value = hz(midi);
      const o2 = off.createOscillator();
      o2.type = 'triangle';
      o2.frequency.value = hz(midi);
      const g = off.createGain();
      env(g, t0, 0.012, 0.2 * level, 0.25, len);
      const g2 = off.createGain();
      g2.gain.value = 0.35;
      o.connect(g);
      o2.connect(g2);
      g2.connect(g);
      g.connect(bus);
      o.start(t0);
      o2.start(t0);
      o.stop(t0 + len + 0.4);
      o2.stop(t0 + len + 0.4);
    }
    function kick(t0, level) {
      const o = off.createOscillator();
      o.frequency.setValueAtTime(130, t0);
      o.frequency.exponentialRampToValueAtTime(45, t0 + 0.14);
      const g = off.createGain();
      env(g, t0, 0.004, 0.32 * level, 0.18, 0.02);
      o.connect(g);
      g.connect(bus);
      o.start(t0);
      o.stop(t0 + 0.4);
    }
    function hat(t0, level, long) {
      const s = off.createBufferSource();
      s.buffer = noiseBuf;
      const f = off.createBiquadFilter();
      f.type = 'highpass';
      f.frequency.value = long ? 5000 : 7500;
      const g = off.createGain();
      env(g, t0, 0.004, (long ? 0.05 : 0.03) * level, long ? 0.9 : 0.05, 0.005);
      s.connect(f);
      f.connect(g);
      g.connect(bus);
      s.start(t0);
      s.stop(t0 + (long ? 1.2 : 0.15));
    }

    const bars = Math.ceil(duration / BAR);
    let prev = null;
    let barInSection = 0;
    for (let k = 0; k < bars; k++) {
      const t0 = k * BAR;
      const sec = sectionAt(t0 + BAR / 2, scenes);
      const S = SECTION[sec.id];
      if (!prev || prev !== sec.start) barInSection = 0;
      const prog = PROG[S.prog];
      const chord = CH[prog[barInSection % prog.length]];
      const resolveHold = S.prog === 'resolve' && barInSection >= prog.length - 1;
      barInSection++;
      if (prev !== null && prev !== sec.start) hat(t0, 1, true); // soft swell at a section change
      prev = sec.start;

      for (const n of chord.notes) pad(n, t0, BAR + (resolveHold ? 6 : 0), S.pad, S.lp);
      if (S.bass) {
        bass(chord.bass, t0, BEAT * 1.6, S.bass);
        if (S.arp === 'eighth') bass(chord.bass, t0 + BEAT * 2, BEAT * 1.2, S.bass * 0.8);
      }
      // arpeggio
      const ns = chord.notes;
      if (S.arp === 'eighth') {
        const pat = [0, 1, 2, 1, 2, 3 % ns.length, 2, 1];
        for (let i = 0; i < 8; i++) {
          pluck(ns[pat[i] % ns.length] + 12, t0 + i * BEAT * 0.5, S.pluck * (i % 2 ? 0.8 : 1));
        }
      } else if (S.arp === 'quarter') {
        for (let i = 0; i < 4; i++) pluck(ns[i % ns.length] + 12, t0 + i * BEAT, S.pluck);
      } else {
        // sparse: two soft notes a bar
        pluck(ns[1 % ns.length] + (sec.id === 'tense' ? 0 : 12), t0 + BEAT, S.pluck);
        pluck(ns[2 % ns.length] + (sec.id === 'tense' ? 0 : 12), t0 + BEAT * 2.5, S.pluck * 0.8);
      }
      // pulse
      if (S.kick) {
        kick(t0, S.kick);
        if (sec.id !== 'tense') kick(t0 + BEAT * 2, S.kick * 0.9);
        if (sec.id === 'full') kick(t0 + BEAT * 2.5, S.kick * 0.5);
      }
      if (S.hat) for (let i = 0; i < 4; i++) hat(t0 + BEAT * (i + 0.5), S.hat, false);
    }

    return off.startRendering().then((buf) => {
      // normalise to about -19 dBFS RMS, with a -1 dBFS peak ceiling
      let sum = 0;
      let peak = 0;
      let n = 0;
      for (let c = 0; c < buf.numberOfChannels; c++) {
        const d = buf.getChannelData(c);
        for (let i = 0; i < d.length; i++) {
          sum += d[i] * d[i];
          const a = Math.abs(d[i]);
          if (a > peak) peak = a;
          n++;
        }
      }
      const rms = Math.sqrt(sum / n) || 1e-6;
      const gain = Math.min(Math.pow(10, -19 / 20) / rms, 0.89 / (peak || 1));
      for (let c = 0; c < buf.numberOfChannels; c++) {
        const d = buf.getChannelData(c);
        for (let i = 0; i < d.length; i++) d[i] *= gain;
      }
      buf.stats = { rmsDb: 20 * Math.log10(rms * gain), peakDb: 20 * Math.log10(peak * gain) };
      return buf;
    });
  }

  root.TriagoMusic = { render, BPM };
})(globalThis);
