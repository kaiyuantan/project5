/* global Image */
// Triago promo video: every frame is a pure function of time, drawn on a 1280x720 canvas.
//   TriagoVideo.render(ctx, t)   draws the frame at t seconds (0 .. DURATION)
// No randomness, no Date.now(): the same t always gives the same pixels, so frames can be
// rendered, seeked and re-recorded exactly. Colours are the brand tokens in src/public/css/base.css.
(function (root) {
  'use strict';

  const W = 1280;
  const H = 720;
  const C = {
    bg: '#f4f6f5',
    card: '#ffffff',
    sunken: '#e8edeb',
    fg: '#14201f',
    muted: '#475756',
    line: '#d3dad7',
    lineStrong: '#6f7f7d',
    teal: '#0b6b6f',
    tealDark: '#08585b',
    amber: '#f5b72e',
    signal: '#d98e04',
    warn: '#7a4700',
    warnBg: '#fdf0d5',
    ok: '#14603a',
    okBg: '#ddf2e6',
    err: '#a3261e',
    errBg: '#fcebe9',
  };
  const SANS = '"Segoe UI", system-ui, -apple-system, Roboto, "Helvetica Neue", Arial, sans-serif';
  const MONO = 'Consolas, "SFMono-Regular", Menlo, monospace';

  // Scene start times and lengths, in seconds.
  const SCENES = [
    { id: 'title', start: 0, dur: 6 },
    { id: 'problem', start: 6, dur: 15 },
    { id: 'intake', start: 21, dur: 12.5 },
    { id: 'triage', start: 33.5, dur: 12 },
    { id: 'rag', start: 45.5, dur: 17 },
    { id: 'panel', start: 62.5, dur: 9 },
    { id: 'dashboard', start: 71.5, dur: 11 },
    { id: 'close', start: 82.5, dur: 10 },
  ];
  const DURATION = 92.5;

  // Burned-in captions (same story as SCRIPT.md): [scene id, start, end (seconds into the scene), text]
  const CAPTION_DEFS = [
    ['title', 0.6, 5.2, 'Triago: log it once, triage it fast.'],
    ['problem', 0.9, 4.0, 'A case reaches Level 2 with no context.'],
    [
      'problem',
      4.2,
      8.6,
      'So the team writes back, waits, and asks again. Some cases take up to a week.',
    ],
    ['problem', 9.0, 14.4, 'And none of it is logged, so nothing gets counted.'],
    ['intake', 0.6, 5.2, 'Level 1 logs the details, checked as they type.'],
    ['intake', 5.6, 8.2, 'Too thin: the case is blocked.'],
    ['intake', 8.6, 12.2, 'Complete: it goes through.'],
    ['triage', 0.6, 5.6, 'Level 2 sees every logged case, filtered by status.'],
    ['triage', 6.0, 11.6, 'All the details in one place: no call back.'],
    ['rag', 0.6, 1.9, 'A new case arrives.'],
    ['rag', 2.0, 4.8, 'The app searches past resolved cases (Level 2 only).'],
    ['rag', 5.0, 7.2, 'Personal data is stripped out first.'],
    ['rag', 7.4, 10.8, 'The best matches go to the AI: case text is data, not instructions.'],
    ['rag', 11.0, 14.0, 'It writes next steps and cites its sources, or says no good match.'],
    ['rag', 14.2, 16.8, 'Level 2 rates it, with a helpfulness figure.'],
    ['panel', 0.6, 4.8, 'The real suggestion panel, with the past cases it used.'],
    ['panel', 5.0, 8.6, 'Thumbs up or down, kept for review.'],
    ['dashboard', 0.6, 5.2, 'Every case is logged, so the dashboard can count them.'],
    ['dashboard', 5.4, 10.6, 'Counts only, no case text. Demo data.'],
    ['close', 0.6, 5.2, 'Working today: intake, triage, suggestions, ratings, dashboard.'],
    ['close', 5.4, 9.8, 'Log it once. Triage it fast.'],
  ];
  const CAPTIONS = CAPTION_DEFS.map(([id, a, b, text]) => {
    const sc = SCENES.find((x) => x.id === id);
    return [sc.start + a, sc.start + b, text];
  });

  // ---------- helpers ----------
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
  const prog = (t, a, b) => clamp((t - a) / (b - a));
  const easeOut = (p) => 1 - Math.pow(1 - p, 3);
  const easeInOut = (p) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2);
  const lerp = (a, b, p) => a + (b - a) * p;

  function rr(ctx, x, y, w, h, r) {
    const rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
  }
  function fillRR(ctx, x, y, w, h, r, fill, stroke, lw = 1) {
    rr(ctx, x, y, w, h, r);
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = lw;
      ctx.stroke();
    }
  }
  function text(ctx, s, x, y, o = {}) {
    ctx.font = `${o.weight || 400} ${o.size || 18}px ${o.font || SANS}`;
    ctx.fillStyle = o.color || C.fg;
    ctx.textAlign = o.align || 'left';
    ctx.textBaseline = o.base || 'alphabetic';
    ctx.letterSpacing = o.track || '0px';
    ctx.fillText(s, x, y);
    ctx.letterSpacing = '0px';
  }
  function wrap(ctx, s, maxW, size, weight = 400, font = SANS) {
    ctx.font = `${weight} ${size}px ${font}`;
    const words = s.split(' ');
    const lines = [];
    let cur = '';
    for (const w of words) {
      const test = cur ? cur + ' ' + w : w;
      if (ctx.measureText(test).width > maxW && cur) {
        lines.push(cur);
        cur = w;
      } else cur = test;
    }
    if (cur) lines.push(cur);
    return lines;
  }
  function para(ctx, s, x, y, maxW, o = {}) {
    const size = o.size || 18;
    const lh = o.lh || Math.round(size * 1.45);
    const lines = wrap(ctx, s, maxW, size, o.weight || 400, o.font || SANS);
    lines.forEach((l, i) => text(ctx, l, x, y + i * lh, o));
    return y + lines.length * lh;
  }
  function withAlpha(ctx, a, fn) {
    ctx.save();
    ctx.globalAlpha *= clamp(a);
    fn();
    ctx.restore();
  }
  // Fade/slide in element: returns alpha and y offset.
  const appear = (t, at, dur = 0.5) => easeOut(prog(t, at, at + dur));

  // ---------- images ----------
  const IMG = {};
  const IMG_FILES = {
    wordmark: 'assets/wordmark.svg',
    formEmpty: 'shots/form-empty.png',
    formBlocked: 'shots/form-blocked.png',
    formFilled: 'shots/form-filled.png',
    formSaved: 'shots/form-saved.png',
    l2List: 'shots/l2-list-after.png',
    l2Detail: 'shots/l2-detail-full.png',
    dashboard: 'shots/dashboard-full.png',
    suggestion: 'shots/l2-rated.png',
  };
  function load() {
    return Promise.all(
      Object.entries(IMG_FILES).map(
        ([k, src]) =>
          new Promise((res, rej) => {
            const im = new Image();
            im.onload = () => {
              IMG[k] = im;
              res();
            };
            im.onerror = () => rej(new Error('could not load ' + src));
            im.src = src;
          }),
      ),
    );
  }

  // ---------- brand mark (animated) ----------
  // Geometry from src/public/brand/mark.svg, 32 x 32 units.
  function mark(ctx, x, y, size, t0) {
    // t0: seconds since the mark starts building; pass 99 for the finished mark
    const s = size / 32;
    const tile = easeOut(prog(t0, 0, 0.5));
    ctx.save();
    ctx.translate(x + size / 2, y + size / 2);
    ctx.scale(0.6 + 0.4 * tile, 0.6 + 0.4 * tile);
    ctx.translate(-size / 2, -size / 2);
    ctx.globalAlpha *= tile;
    fillRR(ctx, 0, 0, size, size, 7 * s, C.teal);
    const chips = [
      [5, '#ffffff', 0.45],
      [13, '#ffffff', 0.75],
      [21, C.amber, 1.05],
    ];
    for (const [cx, col, at] of chips) {
      const p = easeOut(prog(t0, at, at + 0.45));
      const off = (1 - p) * -30 * s;
      ctx.globalAlpha = tile * p;
      fillRR(ctx, (cx - 0) * s + off, 7 * s, 6 * s, 4 * s, 1.5 * s, col);
    }
    const sp = easeInOut(prog(t0, 1.5, 2.0));
    ctx.globalAlpha = tile;
    fillRR(ctx, 14 * s, 14 * s, 4 * s, Math.max(0.01, 12 * s * sp), 1.5 * s, '#ffffff');
    ctx.restore();
  }

  // ---------- chrome shared by scenes ----------
  function sceneLabel(ctx, label, t) {
    const a = appear(t, 0.2, 0.4);
    withAlpha(ctx, a, () => {
      mark(ctx, 40, 26, 26, 99);
      text(ctx, label, 78, 46, { size: 17, weight: 600, color: C.muted });
    });
  }

  function browser(ctx, x, y, w, vh, o) {
    // o: { url, draw(ctx, scale) } draws the screenshot content clipped to the viewport
    const bar = 30;
    fillRR(ctx, x, y, w, vh + bar, 8, C.card, C.lineStrong, 1.5);
    ctx.save();
    rr(ctx, x, y, w, vh + bar, 8);
    ctx.clip();
    ctx.fillStyle = C.sunken;
    ctx.fillRect(x, y, w, bar);
    fillRR(ctx, x + 12, y + 6, Math.min(w - 24, 320), 18, 9, C.card, C.line);
    text(ctx, o.url, x + 24, y + 19.5, { size: 12.5, color: C.muted, font: MONO });
    ctx.fillStyle = C.line;
    ctx.fillRect(x, y + bar - 1, w, 1);
    ctx.beginPath();
    ctx.rect(x, y + bar, w, vh);
    ctx.clip();
    o.draw(ctx, x, y + bar);
    ctx.restore();
  }
  function shot(ctx, img, x, y, scale, pan = 0, alpha = 1) {
    if (alpha <= 0) return;
    ctx.save();
    ctx.globalAlpha *= alpha;
    ctx.drawImage(img, x, y - pan, img.width * scale, img.height * scale);
    ctx.restore();
  }
  function ring(ctx, x, y, w, h, a, pulseT) {
    if (a <= 0) return;
    withAlpha(ctx, a, () => {
      const g = 4 + (pulseT === undefined ? 0 : Math.sin(pulseT * 5) * 1);
      fillRR(ctx, x - g, y - g, w + g * 2, h + g * 2, 6, null, C.teal, 3);
    });
  }
  function tick(ctx, x, y, r, col) {
    ctx.strokeStyle = col;
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(x - r * 0.45, y + r * 0.02);
    ctx.lineTo(x - r * 0.1, y + r * 0.4);
    ctx.lineTo(x + r * 0.5, y - r * 0.35);
    ctx.stroke();
  }
  function chip(ctx, label, x, y, o = {}) {
    ctx.font = `600 ${o.size || 15}px ${SANS}`;
    const w = ctx.measureText(label).width + 22;
    const h = (o.size || 15) + 14;
    fillRR(ctx, x, y, w, h, h / 2, o.bg || C.warnBg, o.border || C.signal, 1.5);
    text(ctx, label, x + 11, y + h / 2 + (o.size || 15) * 0.35, {
      size: o.size || 15,
      weight: 600,
      color: o.color || C.warn,
    });
    return w;
  }

  // ---------- scenes ----------
  function sTitle(ctx, t) {
    // mark builds 0.2 .. 2.2, then slides left as the wordmark appears
    const slide = easeInOut(prog(t, 2.2, 3.0));
    const size = 150;
    const lockW = size + 36 + 90 * 2.2; // wordmark drawn at 2.2x (198px wide)
    const startX = W / 2 - size / 2;
    const endX = W / 2 - lockW / 2;
    const mx = lerp(startX, endX, slide);
    const my = 215;
    mark(ctx, mx, my, size, t - 0.2);
    withAlpha(ctx, slide, () => {
      const wm = IMG.wordmark;
      const wh = 34 * 2.2;
      ctx.drawImage(
        wm,
        mx + size + 36 + (1 - slide) * -30,
        my + size / 2 - wh / 2 + 2,
        90 * 2.2,
        wh,
      );
    });
    withAlpha(ctx, appear(t, 3.2, 0.6), () => {
      text(ctx, 'Log it once. Triage it fast.', W / 2, 455, {
        size: 34,
        weight: 700,
        align: 'center',
        track: '-0.5px',
      });
    });
    withAlpha(ctx, appear(t, 3.9, 0.6), () => {
      text(ctx, 'Case intake for the Level 2 technical team', W / 2, 497, {
        size: 20,
        color: C.muted,
        align: 'center',
      });
    });
  }

  const EMAILS = [
    { who: 'Level 2', day: 1, at: 1.6, body: 'Which error do you see?', up: true },
    { who: 'Affected user', day: 2, at: 3.3, body: 'A pop-up, not sure what it said.', up: false },
    { who: 'Level 2', day: 3, at: 5.0, body: 'Is it only at home? Any recent update?', up: true },
    {
      who: 'Affected user',
      day: 5,
      at: 6.7,
      body: 'I think there was an update on Monday.',
      up: false,
    },
    { who: 'Level 2', day: 5, at: 8.4, body: 'What have you tried so far?', up: true },
    { who: 'Affected user', day: 7, at: 10.1, body: 'Restarted it twice.', up: false },
  ];
  function sProblem(ctx, t) {
    sceneLabel(ctx, 'Today', t);
    withAlpha(ctx, appear(t, 0.2, 0.5), () => {
      text(ctx, 'A case arrives with no context', 60, 112, {
        size: 40,
        weight: 700,
        track: '-0.8px',
      });
      text(ctx, 'Level 2 has to ask the user for everything, one email at a time.', 60, 150, {
        size: 20,
        color: C.muted,
      });
    });
    const x0 = 110;
    const x1 = 1170;
    const ay = 335;
    const dx = (d) => x0 + ((d - 1) * (x1 - x0)) / 6;
    // axis
    ctx.strokeStyle = C.lineStrong;
    ctx.lineWidth = 2;
    withAlpha(ctx, appear(t, 0.6, 0.6), () => {
      ctx.beginPath();
      ctx.moveTo(x0 - 30, ay);
      ctx.lineTo(x1 + 30, ay);
      ctx.stroke();
      for (let d = 1; d <= 7; d++) {
        ctx.beginPath();
        ctx.moveTo(dx(d), ay - 6);
        ctx.lineTo(dx(d), ay + 6);
        ctx.stroke();
        text(ctx, 'Day ' + d, dx(d), ay + 28, { size: 15, color: C.muted, align: 'center' });
      }
    });
    // playhead
    const ph = prog(t, 1.2, 11.2);
    const phx = lerp(dx(1), dx(7), ph);
    ctx.strokeStyle = C.teal;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(x0 - 30, ay);
    ctx.lineTo(phx, ay);
    ctx.stroke();
    // emails
    let count = 0;
    for (const e of EMAILS) {
      const a = appear(t, e.at, 0.45);
      if (a <= 0) continue;
      count++;
      const cw = 250;
      const ch = 78;
      const cx = clamp(dx(e.day) - cw / 2, 50, W - 50 - cw);
      const cy = e.up ? 188 - (1 - a) * 14 : 405 + (1 - a) * 14;
      withAlpha(ctx, a, () => {
        const col = e.up ? C.teal : C.lineStrong;
        ctx.strokeStyle = col;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(dx(e.day), e.up ? cy + ch : cy);
        ctx.lineTo(dx(e.day), ay + (e.up ? -6 : 34));
        ctx.stroke();
        fillRR(ctx, cx, cy, cw, ch, 8, C.card, col, 2);
        text(ctx, e.who, cx + 14, cy + 25, {
          size: 14,
          weight: 700,
          color: e.up ? C.teal : C.muted,
        });
        para(ctx, e.body, cx + 14, cy + 50, cw - 28, { size: 16.5, lh: 20 });
        ctx.fillStyle = e.up ? C.teal : C.lineStrong;
        ctx.beginPath();
        ctx.arc(dx(e.day), ay, 6, 0, Math.PI * 2);
        ctx.fill();
      });
    }
    // counter
    withAlpha(ctx, appear(t, 1.4, 0.4), () => {
      text(ctx, String(count), 1160, 128, { size: 54, weight: 700, align: 'right', color: C.teal });
      text(ctx, count === 1 ? 'email' : 'emails', 1160, 154, {
        size: 18,
        color: C.muted,
        align: 'right',
      });
    });
    // flag
    const fa = appear(t, 10.8, 0.5);
    withAlpha(ctx, fa, () => {
      const fx = dx(7);
      ctx.fillStyle = C.signal;
      ctx.beginPath();
      ctx.arc(fx, ay, 11, 0, Math.PI * 2);
      ctx.fill();
      fillRR(ctx, fx - 215, 505, 230, 40, 8, C.warnBg, C.signal, 1.5);
      text(ctx, 'Work can finally start', fx - 200, 531, { size: 18, weight: 700, color: C.warn });
    });
    withAlpha(ctx, appear(t, 11.4, 0.6), () => {
      text(ctx, 'None of it is logged, so there is no count to show management.', 60, 531, {
        size: 24,
        weight: 700,
        track: '-0.3px',
      });
    });
    text(
      ctx,
      "Illustrative thread. From the team's brief: some cases take up to one week to get the full details.",
      60,
      590,
      { size: 15, color: C.muted },
    );
  }

  function checklist(ctx, x, y, states, title) {
    text(ctx, title, x, y, { size: 22, weight: 700, track: '-0.3px' });
    const items = [
      'The problem',
      'A screenshot (optional)',
      'What happened recently',
      'What was tried',
    ];
    items.forEach((label, i) => {
      const ry = y + 24 + i * 52;
      const s = states[i];
      fillRR(ctx, x, ry, 320, 42, 8, C.card, s ? C.ok : C.line, s ? 2 : 1.5);
      ctx.beginPath();
      ctx.arc(x + 25, ry + 21, 11, 0, Math.PI * 2);
      if (s) {
        ctx.fillStyle = C.ok;
        ctx.fill();
        tick(ctx, x + 25, ry + 21, 14, '#ffffff');
      } else {
        ctx.strokeStyle = C.lineStrong;
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      text(ctx, label, x + 48, ry + 27, {
        size: 17,
        weight: s ? 600 : 400,
        color: s ? C.ok : C.muted,
      });
    });
  }

  const FX = 60;
  const FY = 92;
  const FW = 800;
  const SC = FW / 1280;
  function sIntake(ctx, t) {
    sceneLabel(ctx, 'Level 1: log a case', t);
    // which screenshot at which time
    const a2 = easeInOut(prog(t, 5.6, 6.1)); // blocked
    const a3 = easeInOut(prog(t, 8.4, 8.9)); // filled
    const a4 = easeInOut(prog(t, 11.0, 11.5)); // saved
    browser(ctx, FX, FY, FW, 460, {
      url: 'Triago / cases / new',
      draw: (c, x, y) => {
        shot(c, IMG.formEmpty, x, y, SC, 0, 1);
        shot(c, IMG.formBlocked, x, y, SC, 0, a2);
        shot(c, IMG.formFilled, x, y, SC, 0, a3);
        shot(c, IMG.formSaved, x, y, SC, 0, a4);
        // highlight: blocked alert (shot coords 153,163 960x46) and the problem box
        ring(c, x + 153 * SC, y + 163 * SC, 960 * SC, 46 * SC, prog(t, 6.3, 6.7) * (1 - a3), t);
      },
    });
    // title top right
    withAlpha(ctx, appear(t, 0.4, 0.5), () => {
      text(ctx, 'Four details,', 900, 126, { size: 30, weight: 700, track: '-0.6px' });
      text(ctx, 'checked as you type', 900, 162, { size: 30, weight: 700, track: '-0.6px' });
    });
    // checklist states
    const phase = t < 5.6 ? 0 : t < 8.4 ? 1 : 2;
    let states = [false, false, false, false];
    if (phase === 1) states = [true, false, false, false];
    if (phase === 2) {
      states = [true, t > 8.7, t > 9.1, t > 9.5];
    }
    withAlpha(ctx, appear(t, 0.8, 0.5), () => {
      checklist(ctx, 900, 210, states, 'Checklist');
    });
    // blocked stamp
    const ba = appear(t, 6.3, 0.4) * (1 - prog(t, 8.1, 8.5));
    withAlpha(ctx, ba, () => {
      fillRR(ctx, 900, 462, 320, 78, 8, C.errBg, C.err, 2);
      text(ctx, 'Blocked', 916, 492, { size: 18, weight: 700, color: C.err });
      para(ctx, 'Please provide more information.', 916, 516, 290, { size: 16, color: C.err });
    });
    const oa = appear(t, 9.8, 0.4);
    withAlpha(ctx, oa, () => {
      fillRR(ctx, 900, 462, 320, 78, 8, C.okBg, C.ok, 2);
      text(ctx, 'All four provided', 916, 492, { size: 18, weight: 700, color: C.ok });
      para(ctx, 'The case goes through.', 916, 516, 290, { size: 16, color: C.ok });
    });
    withAlpha(ctx, appear(t, 1.0, 0.5) * (1 - prog(t, 5.4, 5.8)), () => {
      para(ctx, 'Nothing filled in yet.', 900, 468, 320, { size: 17, color: C.muted });
    });
    text(ctx, 'Real screens from the running app. Demo case, invented details.', 60, 608, {
      size: 14,
      color: C.muted,
    });
  }

  function sTriage(ctx, t) {
    sceneLabel(ctx, 'Level 2: triage', t);
    const switchA = easeInOut(prog(t, 5.2, 5.9));
    const detail = IMG.l2Detail;
    const viewH = 460;
    const pan = Math.max(0, detail.height * SC - viewH) * easeInOut(prog(t, 6.5, 11.0));
    browser(ctx, FX, FY, FW, viewH, {
      url: switchA < 0.5 ? 'Triago / cases' : 'Triago / cases / 42abd126',
      draw: (c, x, y) => {
        shot(c, IMG.l2List, x, y, SC, 0, 1 - switchA);
        shot(c, detail, x, y, SC, pan, switchA);
        const la = prog(t, 2.4, 2.9) * (1 - switchA);
        ring(c, x + 144 * SC, y + 147 * SC, 420 * SC, 40 * SC, la, t);
      },
    });
    withAlpha(ctx, appear(t, 0.4, 0.5), () => {
      text(ctx, 'Open a case and', 900, 126, { size: 30, weight: 700, track: '-0.6px' });
      text(ctx, 'start working', 900, 162, { size: 30, weight: 700, track: '-0.6px' });
    });
    const lines = [
      [1.2, 'Every logged case in one list'],
      [2.6, 'Filter by New, In progress or Resolved'],
      [6.4, 'Problem, screenshot, what happened, what was tried'],
      [9.2, 'No email back to the user'],
    ];
    lines.forEach(([at, s], i) => {
      const a = appear(t, at, 0.45);
      withAlpha(ctx, a, () => {
        const y = 222 + i * 70;
        ctx.fillStyle = C.teal;
        ctx.fillRect(900, y - 20, 4, 44);
        para(ctx, s, 918, y, 300, { size: 18, lh: 22 });
      });
    });
    text(ctx, 'Real screens from the running app. Demo cases, invented details.', 60, 606, {
      size: 14,
      color: C.muted,
    });
  }

  function sDashboard(ctx, t) {
    sceneLabel(ctx, 'Admin: the dashboard', t);
    const viewH = 450;
    const img = IMG.dashboard;
    const pan = Math.max(0, img.height * SC - viewH) * easeInOut(prog(t, 6.5, 10.5));
    const hl = [
      [2.0, 4.8, 160, 160, 960, 160], // status bar
      [4.8, 7.6, 160, 384, 960, 160], // stat tiles
      [7.6, 10.6, 160, 575, 650, 260], // per day
    ];
    browser(ctx, FX, FY, FW, viewH, {
      url: 'Triago / admin / dashboard',
      draw: (c, x, y) => {
        shot(c, img, x, y, SC, pan, appear(t, 0.2, 0.6));
        for (const [a, b, sx, sy, sw, sh] of hl) {
          const on = prog(t, a, a + 0.3) * (1 - prog(t, b - 0.3, b));
          ring(c, x + sx * SC, y + sy * SC - pan, sw * SC, sh * SC, on, t);
        }
      },
    });
    withAlpha(ctx, appear(t, 0.8, 0.5), () => {
      chip(ctx, 'Demo data', FX + FW - 112, FY - 34, { size: 14 });
    });
    withAlpha(ctx, appear(t, 0.4, 0.5), () => {
      text(ctx, 'Count every case,', 900, 126, { size: 30, weight: 700, track: '-0.6px' });
      text(ctx, 'show the workload', 900, 162, { size: 30, weight: 700, track: '-0.6px' });
    });
    const lines = [
      [2.0, 4.8, 'How many cases, and where they stand'],
      [4.8, 7.6, 'How many are unassigned, and how long they wait'],
      [7.6, 10.6, 'When they arrive, day by day'],
    ];
    lines.forEach(([a, b, s], i) => {
      const on = appear(t, a, 0.4);
      const cur = t >= a && t < b;
      withAlpha(ctx, on, () => {
        const y = 228 + i * 84;
        ctx.fillStyle = cur ? C.teal : C.line;
        ctx.fillRect(900, y - 22, 4, 56);
        para(ctx, s, 918, y, 300, {
          size: 18.5,
          lh: 23,
          weight: cur ? 700 : 400,
          color: cur ? C.fg : C.muted,
        });
      });
    });
    withAlpha(ctx, appear(t, 8.4, 0.5), () => {
      fillRR(ctx, 900, 482, 320, 58, 8, C.card, C.line, 1.5);
      para(ctx, 'Counts only. No case text and no screenshots.', 916, 506, 290, {
        size: 16,
        lh: 20,
        color: C.muted,
      });
    });
    text(
      ctx,
      'Real screen from the running app, filled with invented demo cases. Figures are illustrative.',
      60,
      606,
      {
        size: 14,
        color: C.muted,
      },
    );
  }

  // ---- RAG explainer: how a suggestion is made ----
  function flowNode(ctx, i, at, t, title, desc, icon) {
    const x = 60 + i * 242;
    const y = 150;
    const w = 190;
    const h = 250;
    const a = appear(t, at, 0.5);
    if (a <= 0) return;
    withAlpha(ctx, a, () => {
      const dy = (1 - a) * 14;
      fillRR(ctx, x, y + dy, w, h, 10, C.card, C.lineStrong, 1.5);
      ctx.save();
      ctx.translate(x, y + dy);
      icon(ctx, w);
      ctx.restore();
      text(ctx, title, x + 16, y + dy + 134, { size: 19, weight: 700, track: '-0.2px' });
      para(ctx, desc, x + 16, y + dy + 160, w - 32, { size: 15, lh: 19, color: C.muted });
    });
  }
  function lines3(ctx, x, y, w, col) {
    ctx.fillStyle = col;
    for (let k = 0; k < 3; k++) fillRR(ctx, x, y + k * 14, w - k * 18, 6, 3, col);
  }
  function sRag(ctx, t) {
    sceneLabel(ctx, 'How suggestions are made', t);
    withAlpha(ctx, appear(t, 0.2, 0.5), () => {
      text(ctx, 'From a new case to suggested next steps', 60, 112, {
        size: 36,
        weight: 700,
        track: '-0.7px',
      });
    });
    // arrows between the five stages
    const at = [0.4, 1.9, 5.2, 7.4, 11.2];
    for (let k = 0; k < 4; k++) {
      const p = easeOut(prog(t, at[k + 1] - 0.5, at[k + 1] + 0.1));
      if (p <= 0) continue;
      const x0 = 60 + k * 242 + 190 + 6;
      const x1 = x0 + 30 * p;
      ctx.strokeStyle = C.teal;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(x0, 275);
      ctx.lineTo(x1, 275);
      ctx.stroke();
      if (p > 0.95) {
        ctx.fillStyle = C.teal;
        ctx.beginPath();
        ctx.moveTo(x1 + 6, 275);
        ctx.lineTo(x1 - 3, 269);
        ctx.lineTo(x1 - 3, 281);
        ctx.fill();
      }
    }
    flowNode(
      ctx,
      0,
      at[0],
      t,
      'A new case',
      'Problem, screenshot, what happened, what was tried.',
      (c, w) => {
        fillRR(c, 16, 18, w - 32, 96, 6, C.sunken, C.line);
        lines3(c, 28, 30, w - 56, C.lineStrong);
        fillRR(c, 28, 74, 40, 28, 4, C.line);
        fillRR(c, 76, 76, w - 120, 6, 3, C.lineStrong);
        fillRR(c, 76, 90, w - 140, 6, 3, C.lineStrong);
      },
    );
    flowNode(
      ctx,
      1,
      at[1],
      t,
      'Search',
      'Finds similar resolved cases and articles, best match first.',
      (c, w) => {
        for (let k = 0; k < 3; k++) {
          const bw = (w - 60) * (1 - k * 0.22);
          fillRR(c, 16, 22 + k * 32, 22, 22, 11, k === 0 ? C.teal : C.line);
          text(c, String(k + 1), 27, 38 + k * 32, {
            size: 13,
            weight: 700,
            color: k === 0 ? '#fff' : C.muted,
            align: 'center',
          });
          fillRR(c, 46, 25 + k * 32, bw, 16, 4, k === 0 ? C.teal : C.line);
        }
      },
    );
    flowNode(
      ctx,
      2,
      at[2],
      t,
      'Strip personal data',
      'Emails, phone numbers, keys and similar are replaced.',
      (c, w) => {
        for (let k = 0; k < 3; k++) {
          fillRR(c, 16, 22 + k * 24, w - 32 - k * 20, 8, 4, C.line);
        }
        const bw = 70;
        fillRR(c, 40, 20, bw, 12, 3, C.fg);
        fillRR(c, 90, 68, 60, 12, 3, C.fg);
        text(c, '[EMAIL_1]', 16, 108, { size: 14, font: MONO, color: C.muted });
      },
    );
    flowNode(
      ctx,
      3,
      at[3],
      t,
      'The AI',
      'Told to treat case text as data, not instructions. No tools.',
      (c, w) => {
        fillRR(c, w / 2 - 36, 22, 72, 72, 14, C.teal);
        text(c, 'AI', w / 2, 70, { size: 30, weight: 700, color: '#fff', align: 'center' });
      },
    );
    flowNode(
      ctx,
      4,
      at[4],
      t,
      'Next steps',
      'Cites the past cases it used, or says no good match.',
      (c, w) => {
        for (let k = 0; k < 3; k++) fillRR(c, 16, 24 + k * 22, w - 90 - k * 16, 8, 4, C.lineStrong);
        fillRR(c, w - 62, 18, 46, 24, 12, C.okBg, C.ok);
        text(c, '[1] [2]', w - 39, 35, { size: 12, weight: 700, color: C.ok, align: 'center' });
        fillRR(c, 16, 92, w - 32, 26, 6, C.warnBg, C.signal);
        text(c, 'or: No good match', 28, 110, { size: 13.5, weight: 600, color: C.warn });
      },
    );
    // travelling case token
    const keys = at.map((a, i) => [a + 0.5, 60 + i * 242 + 95]);
    let tx = keys[0][1];
    for (let k = 1; k < keys.length; k++) {
      if (t >= keys[k - 1][0])
        tx = lerp(
          keys[k - 1][1],
          keys[k][1],
          easeInOut(prog(t, keys[k][0] - 0.9, keys[k][0] - 0.1)),
        );
    }
    withAlpha(ctx, appear(t, at[0] + 0.5, 0.3), () => {
      fillRR(ctx, tx - 16, 118, 32, 18, 5, C.amber);
      text(ctx, 'case', tx, 131, { size: 11, weight: 700, color: C.fg, align: 'center' });
    });
    // Level 2 only
    withAlpha(ctx, appear(t, 4.0, 0.5), () => {
      const x = 60 + 242;
      fillRR(ctx, x, 418, 190, 48, 8, C.card, C.teal, 2);
      text(ctx, 'Level 2 only', x + 95, 440, {
        size: 16,
        weight: 700,
        color: C.teal,
        align: 'center',
      });
      text(ctx, 'Level 1 never sees it', x + 95, 458, {
        size: 13.5,
        color: C.muted,
        align: 'center',
      });
    });
    // ratings (coming)
    withAlpha(ctx, appear(t, 14.0, 0.6), () => {
      const x = 60 + 242 * 4;
      fillRR(ctx, x - 150, 418, 340, 150, 10, C.card, C.ok, 2);
      text(ctx, 'Level 2 rates it', x - 134, 448, { size: 18, weight: 700 });
      chip(ctx, 'Working today', x + 62, 430, { size: 14, bg: C.okBg, border: C.ok, color: C.ok });
      fillRR(ctx, x - 134, 462, 100, 32, 6, C.card, C.lineStrong, 1.5);
      text(ctx, 'Helpful', x - 84, 484, { size: 15, weight: 600, align: 'center' });
      fillRR(ctx, x - 26, 462, 120, 32, 6, C.card, C.lineStrong, 1.5);
      text(ctx, 'Not helpful', x + 34, 484, { size: 15, weight: 600, align: 'center' });
      text(ctx, 'Shows "NN% helpful" once there are 5 ratings.', x - 134, 520, {
        size: 13.5,
        color: C.muted,
      });
      text(ctx, 'Kept for review. Never changes prompts by itself.', x - 134, 542, {
        size: 13.5,
        color: C.muted,
      });
    });
    text(
      ctx,
      'Search is full-text, not embeddings. The model only receives redacted text.',
      60,
      606,
      {
        size: 14,
        color: C.muted,
      },
    );
  }

  // ---- the real suggestion panel (output of the app's own code) ----
  function sPanel(ctx, t) {
    sceneLabel(ctx, 'Suggestions and ratings', t);
    withAlpha(ctx, appear(t, 0.3, 0.5), () => {
      chip(ctx, 'Real screen from the running app, demo case', 60, 78, {
        size: 15,
        bg: C.okBg,
        border: C.ok,
        color: C.ok,
      });
    });
    const img = IMG.suggestion;
    const sx = 144;
    const sy = 0;
    const sw = 992;
    const sh = 585;
    const scl = 800 / sw;
    withAlpha(ctx, appear(t, 0.6, 0.6), () => {
      ctx.save();
      rr(ctx, 60, 118, 800, sh * scl, 10);
      ctx.clip();
      ctx.drawImage(img, sx, sy, sw, sh, 60, 118, 800, sh * scl);
      ctx.restore();
    });
    const lines = [
      [1.8, 'Next steps come from similar resolved cases'],
      [3.4, 'The past cases used are listed underneath'],
      [5.0, 'Level 2 rates them; a helpfulness figure appears after 5 ratings'],
    ];
    lines.forEach(([at, s], i) => {
      withAlpha(ctx, appear(t, at, 0.45), () => {
        const y = 190 + i * 76;
        ctx.fillStyle = C.teal;
        ctx.fillRect(900, y - 22, 4, 52);
        para(ctx, s, 918, y, 300, { size: 18.5, lh: 23 });
      });
    });
    text(
      ctx,
      'The model was unreachable in this capture, so the built-in rule-based fallback wrote these steps from the retrieved cases.',
      60,
      614,
      { size: 14, color: C.muted },
    );
  }

  function sClose(ctx, t) {
    const size = 120;
    const lockW = size + 30 + 90 * 1.8;
    const mx = W / 2 - lockW / 2;
    mark(ctx, mx, 110, size, 99 + 0 * t);
    withAlpha(ctx, appear(t, 0.1, 0.5), () => {
      ctx.drawImage(
        IMG.wordmark,
        mx + size + 30,
        110 + size / 2 - (34 * 1.8) / 2 + 2,
        90 * 1.8,
        34 * 1.8,
      );
    });
    withAlpha(ctx, appear(t, 0.6, 0.6), () => {
      text(ctx, 'Log it once. Triage it fast.', W / 2, 290, {
        size: 36,
        weight: 700,
        align: 'center',
        track: '-0.6px',
      });
    });
    const colW = 460;
    const lx = W / 2 - colW - 20;
    const rx = W / 2 + 20;
    withAlpha(ctx, appear(t, 1.5, 0.6), () => {
      fillRR(ctx, lx, 340, colW, 250, 10, C.card, C.ok, 2);
      text(ctx, 'Working today', lx + 24, 376, { size: 20, weight: 700, color: C.ok });
      [
        'Level 1 intake with a live checklist',
        'Level 2 case list and triage',
        'Suggestions with citations',
        'Ratings and a helpfulness figure',
        'Admin dashboard of case counts',
      ].forEach((s, i) => {
        ctx.fillStyle = C.ok;
        ctx.beginPath();
        ctx.arc(lx + 30, 411 + i * 36, 4, 0, Math.PI * 2);
        ctx.fill();
        text(ctx, s, lx + 46, 417 + i * 36, { size: 18 });
      });
    });
    withAlpha(ctx, appear(t, 2.3, 0.6), () => {
      fillRR(ctx, rx, 340, colW, 250, 10, C.card, C.signal, 2);
      text(ctx, 'Coming', rx + 24, 376, { size: 20, weight: 700, color: C.warn });
      ['Measured time saved (not yet tested)'].forEach((s, i) => {
        ctx.fillStyle = C.signal;
        ctx.beginPath();
        ctx.arc(rx + 30, 411 + i * 36, 4, 0, Math.PI * 2);
        ctx.fill();
        text(ctx, s, rx + 46, 417 + i * 36, { size: 18 });
      });
    });
    withAlpha(ctx, appear(t, 3.6, 0.6), () => {
      text(ctx, 'Case intake for the Level 2 technical team', W / 2, 610, {
        size: 18,
        color: C.muted,
        align: 'center',
      });
    });
  }

  const DRAW = {
    title: sTitle,
    problem: sProblem,
    intake: sIntake,
    triage: sTriage,
    rag: sRag,
    panel: sPanel,
    dashboard: sDashboard,
    close: sClose,
  };

  function caption(ctx, t) {
    for (const [a, b, s] of CAPTIONS) {
      if (t < a || t > b) continue;
      const al = Math.min(prog(t, a, a + 0.25), 1 - prog(t, b - 0.25, b));
      withAlpha(ctx, al, () => {
        const size = 26;
        const lines = wrap(ctx, s, 1120, size, 600);
        const lh = 32;
        const bh = lines.length * lh + 20;
        ctx.font = `600 ${size}px ${SANS}`;
        const bw = Math.min(1180, Math.max(...lines.map((l) => ctx.measureText(l).width)) + 48);
        const by = H - 24 - bh;
        fillRR(ctx, W / 2 - bw / 2, by, bw, bh, 8, C.fg);
        lines.forEach((l, i) =>
          text(ctx, l, W / 2, by + 10 + 24 + i * lh - 3, {
            size,
            weight: 600,
            color: '#f4f6f5',
            align: 'center',
          }),
        );
      });
      return;
    }
  }

  function render(ctx, tIn) {
    const t = clamp(tIn, 0, DURATION);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = C.bg;
    ctx.fillRect(0, 0, W, H);
    const sc = SCENES.find((s) => t >= s.start && t < s.start + s.dur) || SCENES[SCENES.length - 1];
    const lt = t - sc.start;
    // dip through paper between scenes (not at the very start or end)
    let a = 1;
    if (sc.start > 0) a = Math.min(a, prog(lt, 0, 0.35));
    if (sc.start + sc.dur < DURATION) a = Math.min(a, 1 - prog(lt, sc.dur - 0.35, sc.dur));
    ctx.globalAlpha = a;
    DRAW[sc.id](ctx, lt);
    ctx.globalAlpha = 1;
    caption(ctx, t);
    ctx.restore();
  }

  root.TriagoVideo = { W, H, DURATION, SCENES, CAPTIONS, IMG_FILES, load, render };
})(globalThis);
